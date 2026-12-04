package hccollab

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/hcreview"
)

const (
	mcpServerName       = "herdr-collab"
	mcpServerVersion    = "0.4.0"
	mcpDefaultProtocol  = "2025-03-26"
	mcpLedgerResourceID = "herdr://collab/ledger"
)

type mcpRPCRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type mcpRPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type mcpRPCResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Result  any             `json:"result,omitempty"`
	Error   *mcpRPCError    `json:"error,omitempty"`
}

// MCPServer implements a zero-dependency standard Model Context Protocol (MCP) JSON-RPC 2.0 server
// over Streamable HTTP (`/mcp`) and stdio (`plus-daemon mcp`), exposing consolidated multi-agent
// collaboration tools backed by *Service.
type MCPServer struct {
	svc *Service
}

// NewMCPServer wraps *Service with an MCP JSON-RPC handler.
func NewMCPServer(svc *Service) *MCPServer {
	return &MCPServer{svc: svc}
}

func negotiateProtocolVersion(requested string) string {
	switch strings.TrimSpace(requested) {
	case "2025-06-18", "2025-03-26", "2024-11-05":
		return strings.TrimSpace(requested)
	default:
		return mcpDefaultProtocol
	}
}

func isLoopbackHostValue(hostPort string) bool {
	host := strings.TrimSpace(hostPort)
	if host == "" {
		return false
	}
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	host = strings.Trim(host, "[]")
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func isAllowedMCPRequest(r *http.Request) bool {
	remoteHost := r.RemoteAddr
	if h, _, err := net.SplitHostPort(remoteHost); err == nil {
		remoteHost = h
	}
	remoteIP := net.ParseIP(strings.Trim(remoteHost, "[]"))
	if remoteIP == nil || !remoteIP.IsLoopback() {
		return false
	}
	if !isLoopbackHostValue(r.Host) {
		return false
	}
	if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
		u, err := url.Parse(origin)
		if err != nil || !isLoopbackHostValue(u.Host) {
			return false
		}
	}
	return true
}

// HandleHTTP serves MCP Streamable HTTP (`POST /mcp`, stateless, loopback-only with DNS-rebinding protection).
func (m *MCPServer) HandleHTTP(w http.ResponseWriter, r *http.Request) {
	if !isAllowedMCPRequest(r) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusForbidden)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "loopback MCP access required"})
		return
	}

	switch r.Method {
	case http.MethodDelete:
		w.WriteHeader(http.StatusNoContent)
		return
	case http.MethodGet:
		w.Header().Set("Allow", "POST, DELETE")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	case http.MethodPost:
	default:
		w.Header().Set("Allow", "POST, DELETE")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}

	// Extend write deadline so long-running `collab_wait` calls complete cleanly.
	rc := http.NewResponseController(w)
	_ = rc.SetWriteDeadline(time.Now().Add(32 * time.Minute))

	body, err := io.ReadAll(io.LimitReader(r.Body, 2*1024*1024))
	if err != nil {
		writeMCPHTTPError(w, http.StatusBadRequest, -32700, "failed to read body")
		return
	}
	trimmed := bytes.TrimSpace(body)
	if len(trimmed) == 0 {
		writeMCPHTTPError(w, http.StatusBadRequest, -32700, "empty request body")
		return
	}

	defaultParent := strings.TrimSpace(r.Header.Get("X-Herdr-Terminal-Id"))

	// Support JSON-RPC batch arrays as well as single objects.
	if trimmed[0] == '[' {
		var batch []mcpRPCRequest
		if uErr := json.Unmarshal(trimmed, &batch); uErr != nil {
			writeMCPHTTPError(w, http.StatusBadRequest, -32700, "invalid JSON-RPC batch")
			return
		}
		responses := make([]mcpRPCResponse, 0, len(batch))
		for _, req := range batch {
			if resp, hasResp := m.handleRPC(r.Context(), req, defaultParent); hasResp {
				responses = append(responses, resp)
			}
		}
		if len(responses) == 0 {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(responses)
		return
	}

	var req mcpRPCRequest
	if uErr := json.Unmarshal(trimmed, &req); uErr != nil {
		writeMCPHTTPError(w, http.StatusBadRequest, -32700, "invalid JSON-RPC payload")
		return
	}
	resp, hasResp := m.handleRPC(r.Context(), req, defaultParent)
	if !hasResp {
		w.WriteHeader(http.StatusAccepted)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(resp)
}

func writeMCPHTTPError(w http.ResponseWriter, status int, code int, msg string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(mcpRPCResponse{
		JSONRPC: "2.0",
		Error:   &mcpRPCError{Code: code, Message: msg},
	})
}

func (m *MCPServer) handleRPC(ctx context.Context, req mcpRPCRequest, defaultParent string) (mcpRPCResponse, bool) {
	isNotification := len(bytes.TrimSpace(req.ID)) == 0 || bytes.Equal(bytes.TrimSpace(req.ID), []byte("null"))
	if strings.HasPrefix(req.Method, "notifications/") {
		return mcpRPCResponse{}, false
	}

	makeOK := func(result any) (mcpRPCResponse, bool) {
		if isNotification {
			return mcpRPCResponse{}, false
		}
		return mcpRPCResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Result:  result,
		}, true
	}
	makeErr := func(code int, msg string) (mcpRPCResponse, bool) {
		if isNotification {
			return mcpRPCResponse{}, false
		}
		return mcpRPCResponse{
			JSONRPC: "2.0",
			ID:      req.ID,
			Error:   &mcpRPCError{Code: code, Message: msg},
		}, true
	}

	switch req.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &p)
		return makeOK(map[string]any{
			"protocolVersion": negotiateProtocolVersion(p.ProtocolVersion),
			"capabilities": map[string]any{
				"tools":     map[string]any{},
				"resources": map[string]any{},
			},
			"serverInfo": map[string]any{
				"name":    mcpServerName,
				"version": mcpServerVersion,
			},
			"instructions": "Herdr Plus multi-agent collaboration server. Call collab_brief after context compaction to reload your durable Goal, Decisions, Live Roles, and Active Workers. Use collab_checkpoint to persist plan state, and collab_spawn/wait/read/send/close to orchestrate workers.",
		})

	case "ping":
		return makeOK(map[string]any{})

	case "tools/list":
		return makeOK(map[string]any{
			"tools": mcpToolDefinitions(),
		})

	case "tools/call":
		var p struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil || strings.TrimSpace(p.Name) == "" {
			return makeErr(-32602, "invalid tools/call parameters")
		}
		text, isErr := m.executeTool(ctx, strings.TrimSpace(p.Name), p.Arguments, defaultParent)
		return makeOK(map[string]any{
			"content": []map[string]any{
				{
					"type": "text",
					"text": text,
				},
			},
			"isError": isErr,
		})

	case "resources/list":
		return makeOK(map[string]any{
			"resources": []map[string]any{
				{
					"uri":         mcpLedgerResourceID,
					"name":        "Herdr Collaboration Ledger",
					"description": "Live role bindings, active sub-agent workers, and durable Planner checkpoint state.",
					"mimeType":    "application/json",
				},
			},
		})

	case "resources/read":
		var p struct {
			URI string `json:"uri"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil || strings.TrimSpace(p.URI) == "" {
			return makeErr(-32602, "missing resource uri")
		}
		uri := strings.TrimSpace(p.URI)
		if uri != mcpLedgerResourceID && !strings.HasPrefix(uri, mcpLedgerResourceID+"/") {
			return makeErr(-32002, fmt.Sprintf("unknown resource %q", uri))
		}
		parent := defaultParent
		if strings.HasPrefix(uri, mcpLedgerResourceID+"/") {
			parent = strings.TrimPrefix(uri, mcpLedgerResourceID+"/")
		}
		snap := m.svc.Status(ctx, parent)
		b, _ := json.MarshalIndent(snap, "", "  ")
		return makeOK(map[string]any{
			"contents": []map[string]any{
				{
					"uri":      uri,
					"mimeType": "application/json",
					"text":     string(b),
				},
			},
		})

	default:
		return makeErr(-32601, fmt.Sprintf("method %q not found", req.Method))
	}
}

func mcpToolDefinitions() []map[string]any {
	return []map[string]any{
		{
			"name":        "collab_brief",
			"description": "Reload live role bindings, active workers, and durable Planner checkpoint state (Goal, Constraints, Decisions, Next Step). Call first after context compaction or resume.",
			"annotations": map[string]any{"readOnlyHint": true, "idempotentHint": true},
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"parent":    map[string]any{"type": "string", "description": "Optional Planner HC_TERMINAL_ID (auto-detected when omitted)."},
					"compacted": map[string]any{"type": "boolean", "description": "Set true when recovering after context compaction."},
				},
			},
		},
		{
			"name":        "collab_checkpoint",
			"description": "Persist durable Planner goal, hard constraints, key decisions, and immediate next step to the disk-backed Collaboration Ledger so they survive context compaction.",
			"annotations": map[string]any{"idempotentHint": true},
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"parent":            map[string]any{"type": "string", "description": "Optional Planner HC_TERMINAL_ID."},
					"cwd":               map[string]any{"type": "string", "description": "Optional workspace path."},
					"goal":              map[string]any{"type": "string", "description": "Concise current objective."},
					"add_constraints":   map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Hard constraints to append."},
					"add_decisions":     map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Key decisions and rationales to append."},
					"next_step":         map[string]any{"type": "string", "description": "Immediate next action."},
					"clear_constraints": map[string]any{"type": "boolean"},
					"clear_decisions":   map[string]any{"type": "boolean"},
				},
			},
		},
		{
			"name":        "collab_spawn",
			"description": "Spawn an interactive executor or read-only reviewer sub-agent using Herdr Plus live role/model config. Auto-offloads long tasks to a spec file and returns worker address plus live state anchor.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"role":      map[string]any{"type": "string", "enum": []string{"executor", "reviewer"}, "description": "Worker role (default: executor)."},
					"name":      map[string]any{"type": "string", "description": "Short lowercase slug name for the worker."},
					"task":      map[string]any{"type": "string", "description": "Task description (multiline/long text is auto-offloaded to a spec file)."},
					"spec_file": map[string]any{"type": "string", "description": "Optional absolute path to a markdown task spec file."},
					"cwd":       map[string]any{"type": "string", "description": "Working directory for the worker."},
					"on":        map[string]any{"type": "string", "description": "Optional remote Herdr machine name."},
					"parent":    map[string]any{"type": "string", "description": "Optional Planner HC_TERMINAL_ID."},
				},
				"required": []string{"task"},
			},
		},
		{
			"name":        "collab_wait",
			"description": "Event-driven wait until any/all child workers stop working or a specific worker finishes/blocks. Returns updated worker statuses and live state anchor.",
			"annotations": map[string]any{"readOnlyHint": true},
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"children":    map[string]any{"type": "string", "enum": []string{"any", "all"}, "description": "Wait mode for child workers (default: any)."},
					"terminal":    map[string]any{"type": "string", "description": "Optional single worker name/address to wait on."},
					"parent":      map[string]any{"type": "string", "description": "Optional Planner HC_TERMINAL_ID."},
					"timeout_sec": map[string]any{"type": "integer", "description": "Timeout in seconds (default: 300)."},
				},
			},
		},
		{
			"name":        "collab_read",
			"description": "Read ANSI-stripped, bounded output from a worker terminal without flooding Planner context. Updates the Collaboration Ledger and appends a compact state anchor.",
			"annotations": map[string]any{"readOnlyHint": true},
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"terminal": map[string]any{"type": "string", "description": "Worker name or terminal address."},
					"lines":    map[string]any{"type": "integer", "description": "Max lines to read (default: 60)."},
					"parent":   map[string]any{"type": "string", "description": "Optional Planner HC_TERMINAL_ID."},
				},
				"required": []string{"terminal"},
			},
		},
		{
			"name":        "collab_send",
			"description": "Send a single-line follow-up instruction to a running worker with automatic draft-Enter recovery.",
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"terminal": map[string]any{"type": "string", "description": "Worker name or terminal address."},
					"text":     map[string]any{"type": "string", "description": "Follow-up instruction (flattened to single line)."},
					"parent":   map[string]any{"type": "string", "description": "Optional Planner HC_TERMINAL_ID."},
				},
				"required": []string{"terminal", "text"},
			},
		},
		{
			"name":        "collab_close",
			"description": "Cleanly terminate and remove a finished worker terminal cross-platform and mark it closed in the Collaboration Ledger.",
			"annotations": map[string]any{"destructiveHint": true},
			"inputSchema": map[string]any{
				"type": "object",
				"properties": map[string]any{
					"terminal": map[string]any{"type": "string", "description": "Worker name or terminal address."},
					"parent":   map[string]any{"type": "string", "description": "Optional Planner HC_TERMINAL_ID."},
				},
				"required": []string{"terminal"},
			},
		},
	}
}

func (m *MCPServer) executeTool(ctx context.Context, name string, rawArgs json.RawMessage, defaultParent string) (string, bool) {
	resolveParent := func(p string) string {
		if clean := strings.TrimSpace(p); clean != "" {
			return clean
		}
		if clean := strings.TrimSpace(defaultParent); clean != "" {
			return clean
		}
		return strings.TrimSpace(os.Getenv("HC_TERMINAL_ID"))
	}
	toJSON := func(v any) string {
		b, err := json.MarshalIndent(v, "", "  ")
		if err != nil {
			return fmt.Sprintf(`{"ok":false,"error":%q}`, err.Error())
		}
		return string(b)
	}

	switch name {
	case "collab_brief":
		var args struct {
			Parent    string `json:"parent"`
			Compacted bool   `json:"compacted"`
		}
		_ = json.Unmarshal(rawArgs, &args)
		return m.svc.BriefText(ctx, resolveParent(args.Parent), args.Compacted), false

	case "collab_checkpoint":
		var req CheckpointRequest
		if err := json.Unmarshal(rawArgs, &req); err != nil && len(bytes.TrimSpace(rawArgs)) > 0 {
			return "invalid checkpoint arguments: " + err.Error(), true
		}
		req.Parent = resolveParent(req.Parent)
		return toJSON(m.svc.Checkpoint(ctx, req)), false

	case "collab_spawn":
		var req SpawnRequest
		if err := json.Unmarshal(rawArgs, &req); err != nil {
			return "invalid spawn arguments: " + err.Error(), true
		}
		req.Parent = resolveParent(req.Parent)
		res, err := m.svc.SpawnRole(ctx, req)
		if err != nil {
			return "collab_spawn error: " + err.Error(), true
		}
		return toJSON(res), false

	case "collab_wait":
		var req WaitRequest
		if err := json.Unmarshal(rawArgs, &req); err != nil && len(bytes.TrimSpace(rawArgs)) > 0 {
			return "invalid wait arguments: " + err.Error(), true
		}
		req.Parent = resolveParent(req.Parent)
		res, err := m.svc.WaitWorkers(ctx, req)
		if err != nil {
			return "collab_wait error: " + err.Error(), true
		}
		return toJSON(res), false

	case "collab_read":
		var req ReadRequest
		if err := json.Unmarshal(rawArgs, &req); err != nil {
			return "invalid read arguments: " + err.Error(), true
		}
		req.Parent = resolveParent(req.Parent)
		res, err := m.svc.ReadWorker(ctx, req)
		if err != nil {
			return "collab_read error: " + err.Error(), true
		}
		text, _ := res["text"].(string)
		anchor, _ := res["anchor"].(string)
		if strings.TrimSpace(anchor) != "" {
			return text + "\n\n---\n" + anchor, false
		}
		return text, false

	case "collab_send":
		var req SendRequest
		if err := json.Unmarshal(rawArgs, &req); err != nil {
			return "invalid send arguments: " + err.Error(), true
		}
		req.Parent = resolveParent(req.Parent)
		res, err := m.svc.SendWorker(ctx, req)
		if err != nil {
			return "collab_send error: " + err.Error(), true
		}
		return toJSON(res), false

	case "collab_close":
		var req CloseRequest
		if err := json.Unmarshal(rawArgs, &req); err != nil {
			return "invalid close arguments: " + err.Error(), true
		}
		req.Parent = resolveParent(req.Parent)
		res, err := m.svc.CloseWorker(ctx, req)
		if err != nil {
			return "collab_close error: " + err.Error(), true
		}
		return toJSON(res), false

	default:
		return fmt.Sprintf("unknown tool %q", name), true
	}
}

// ServeStdio runs the MCP JSON-RPC 2.0 server over newline-delimited stdin/stdout.
func (m *MCPServer) ServeStdio(ctx context.Context, r io.Reader, w io.Writer, defaultParent string) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)

	for sc.Scan() {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		line := bytes.TrimSpace(sc.Bytes())
		if len(line) == 0 {
			continue
		}
		var req mcpRPCRequest
		if err := json.Unmarshal(line, &req); err != nil {
			_ = enc.Encode(mcpRPCResponse{
				JSONRPC: "2.0",
				Error:   &mcpRPCError{Code: -32700, Message: "parse error"},
			})
			continue
		}
		if resp, hasResp := m.handleRPC(ctx, req, defaultParent); hasResp {
			if err := enc.Encode(resp); err != nil {
				return err
			}
		}
	}
	return sc.Err()
}

// RunMCPCmd implements `plus-daemon mcp` stdio transport.
// When the local plus-daemon HTTP server is reachable, it transparently proxies JSON-RPC calls to
// `http://127.0.0.1:17502/mcp` so all sessions share one `hc connect` pipe & in-memory ledger;
// if the daemon is offline, it seamlessly falls back to a local in-process Service.
func RunMCPCmd(ctx context.Context, stateDir string) error {
	defaultParent := strings.TrimSpace(os.Getenv("HC_TERMINAL_ID"))
	if _, err := requestDaemonJSON(ctx, http.MethodGet, "/api/ping", nil, 500*time.Millisecond); err == nil {
		return proxyMCPStdioToDaemon(ctx, os.Stdin, os.Stdout, defaultParent)
	}
	revSvc := hcreview.NewService(stateDir)
	defer revSvc.Close()
	exe, _ := os.Executable()
	svc := NewService(stateDir, revSvc, exe)
	return NewMCPServer(svc).ServeStdio(ctx, os.Stdin, os.Stdout, defaultParent)
}

func proxyMCPStdioToDaemon(ctx context.Context, r io.Reader, w io.Writer, defaultParent string) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	client := &http.Client{
		Transport: &http.Transport{
			DialContext:       (&net.Dialer{Timeout: 400 * time.Millisecond}).DialContext,
			DisableKeepAlives: false,
		},
		Timeout: 32 * time.Minute,
	}
	endpoint := "http://" + daemonAdminAddr() + "/mcp"

	for sc.Scan() {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		line := bytes.TrimSpace(sc.Bytes())
		if len(line) == 0 {
			continue
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(line))
		if err != nil {
			continue
		}
		req.Header.Set("Content-Type", "application/json")
		if defaultParent != "" {
			req.Header.Set("X-Herdr-Terminal-Id", defaultParent)
		}
		resp, err := client.Do(req)
		if err != nil {
			var parsed mcpRPCRequest
			_ = json.Unmarshal(line, &parsed)
			if len(bytes.TrimSpace(parsed.ID)) > 0 {
				b, _ := json.Marshal(mcpRPCResponse{
					JSONRPC: "2.0",
					ID:      parsed.ID,
					Error:   &mcpRPCError{Code: -32000, Message: "plus-daemon MCP proxy failed: " + err.Error()},
				})
				_, _ = w.Write(append(b, '\n'))
			}
			continue
		}
		respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
		_ = resp.Body.Close()
		trimmed := bytes.TrimSpace(respBody)
		if resp.StatusCode == http.StatusAccepted || len(trimmed) == 0 {
			continue
		}
		_, _ = w.Write(append(trimmed, '\n'))
	}
	return sc.Err()
}
