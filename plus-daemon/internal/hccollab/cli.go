package hccollab

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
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

func daemonAdminAddr() string {
	if env := strings.TrimSpace(os.Getenv("HERDR_PLUS_ADMIN_ADDR")); env != "" {
		return env
	}
	return "127.0.0.1:17502"
}

func requestDaemonJSON(ctx context.Context, method, path string, body any, timeout time.Duration) ([]byte, error) {
	var bodyReader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		bodyReader = bytes.NewReader(b)
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, method, "http://"+daemonAdminAddr()+path, bodyReader)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	c := &http.Client{
		Transport: &http.Transport{
			DialContext:       (&net.Dialer{Timeout: 250 * time.Millisecond}).DialContext,
			DisableKeepAlives: true,
		},
		Timeout: timeout,
	}
	resp, err := c.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 2*1024*1024))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(data)))
	}
	return data, nil
}

func writeOutJSON(v any) {
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

// RunLegacyHookNoop returns `{}` with exit code 0 in <1ms without touching the daemon or network.
// Retained strictly so any stale user config referencing `plus-daemon hook` never fails a CLI turn.
func RunLegacyHookNoop() {
	fmt.Println("{}")
}

type stringListFlag []string

func (s *stringListFlag) String() string { return strings.Join(*s, "; ") }
func (s *stringListFlag) Set(v string) error {
	if clean := strings.TrimSpace(v); clean != "" {
		*s = append(*s, clean)
	}
	return nil
}

// RunCollabCmd implements `plus-daemon collab <spawn|wait|read|send|close|checkpoint|brief|status|reset|mcp> ...`.
func RunCollabCmd(stateDir string, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: plus-daemon collab <spawn|wait|read|send|close|checkpoint|brief|status|reset|mcp>")
	}
	sub := strings.ToLower(strings.TrimSpace(args[0]))
	rest := args[1:]

	switch sub {
	case "spawn":
		return runCollabSpawn(stateDir, rest)
	case "wait":
		return runCollabWait(stateDir, rest)
	case "read":
		return runCollabRead(stateDir, rest)
	case "send":
		return runCollabSend(stateDir, rest)
	case "close":
		return runCollabClose(stateDir, rest)
	case "checkpoint":
		return runCollabCheckpoint(stateDir, rest)
	case "brief":
		return runCollabBrief(stateDir, rest)
	case "status":
		return runCollabStatus(stateDir, rest)
	case "reset":
		return runCollabReset(stateDir, rest)
	case "mcp":
		return runCollabMCPConfig(rest)
	default:
		return fmt.Errorf("unknown collab subcommand %q (expected spawn|wait|read|send|close|checkpoint|brief|status|reset|mcp)", sub)
	}
}

func runCollabSpawn(stateDir string, args []string) error {
	role := "executor"
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		cand := strings.ToLower(strings.TrimSpace(args[0]))
		if cand == "executor" || cand == "reviewer" {
			role = cand
			args = args[1:]
		}
	}
	fs := flag.NewFlagSet("collab spawn", flag.ContinueOnError)
	roleFlag := fs.String("role", role, "Worker role (executor|reviewer)")
	name := fs.String("name", "", "Worker slug name")
	cwd := fs.String("cwd", "", "Working directory")
	on := fs.String("on", "", "Remote machine name")
	parent := fs.String("parent", strings.TrimSpace(os.Getenv("HC_TERMINAL_ID")), "Parent terminal")
	noParent := fs.Bool("no-parent", false, "Detach from parent")
	spec := fs.String("spec", "", "Path to markdown spec file")
	if err := fs.Parse(args); err != nil {
		return err
	}
	task := strings.TrimSpace(strings.Join(fs.Args(), " "))
	effectiveCwd := strings.TrimSpace(*cwd)
	if effectiveCwd == "" && strings.TrimSpace(*on) == "" {
		if wd, err := os.Getwd(); err == nil {
			effectiveCwd = wd
		}
	}
	req := SpawnRequest{
		Role:     *roleFlag,
		Name:     *name,
		Task:     task,
		SpecFile: *spec,
		Cwd:      effectiveCwd,
		On:       *on,
		Parent:   *parent,
		NoParent: *noParent,
	}

	if respBytes, err := requestDaemonJSON(context.Background(), http.MethodPost, "/api/collab/spawn", req, 20*time.Second); err == nil {
		_, _ = os.Stdout.Write(append(bytes.TrimSpace(respBytes), '\n'))
		return nil
	}

	revSvc := hcreview.NewService(stateDir)
	defer revSvc.Close()
	exe, _ := os.Executable()
	svc := NewService(stateDir, revSvc, exe)
	res, err := svc.SpawnRole(context.Background(), req)
	if err != nil {
		return err
	}
	writeOutJSON(res)
	return nil
}

func runCollabWait(stateDir string, args []string) error {
	fs := flag.NewFlagSet("collab wait", flag.ContinueOnError)
	children := fs.String("children", "", "Wait on children (any|all)")
	terminal := fs.String("terminal", "", "Optional target terminal")
	parent := fs.String("parent", strings.TrimSpace(os.Getenv("HC_TERMINAL_ID")), "Parent terminal")
	timeoutSec := fs.Int("timeout", 300, "Wait timeout in seconds")
	if err := fs.Parse(args); err != nil {
		return err
	}
	target := strings.TrimSpace(*terminal)
	if target == "" && len(fs.Args()) > 0 {
		target = strings.TrimSpace(fs.Args()[0])
	}
	mode := strings.TrimSpace(*children)
	if target == "" && mode == "" {
		mode = "any"
	}
	req := WaitRequest{
		Parent:     strings.TrimSpace(*parent),
		Terminal:   target,
		Children:   mode,
		TimeoutSec: *timeoutSec,
	}
	httpTimeout := time.Duration(*timeoutSec+20) * time.Second
	if httpTimeout < 30*time.Second {
		httpTimeout = 30 * time.Second
	}
	if respBytes, err := requestDaemonJSON(context.Background(), http.MethodPost, "/api/collab/wait", req, httpTimeout); err == nil {
		_, _ = os.Stdout.Write(append(bytes.TrimSpace(respBytes), '\n'))
		return nil
	}

	revSvc := hcreview.NewService(stateDir)
	defer revSvc.Close()
	exe, _ := os.Executable()
	svc := NewService(stateDir, revSvc, exe)
	res, err := svc.WaitWorkers(context.Background(), req)
	if err != nil {
		return err
	}
	writeOutJSON(res)
	return nil
}

func runCollabRead(stateDir string, args []string) error {
	fs := flag.NewFlagSet("collab read", flag.ContinueOnError)
	lines := fs.Int("lines", 60, "Max lines")
	parent := fs.String("parent", strings.TrimSpace(os.Getenv("HC_TERMINAL_ID")), "Parent terminal")
	jsonOut := fs.Bool("json", false, "Output JSON")

	var addr string
	var flags []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if !strings.HasPrefix(a, "-") && addr == "" {
			addr = a
		} else {
			flags = append(flags, a)
			if (a == "--lines" || a == "--parent") && i+1 < len(args) {
				i++
				flags = append(flags, args[i])
			}
		}
	}
	if err := fs.Parse(flags); err != nil {
		return err
	}
	if addr == "" && len(fs.Args()) > 0 {
		addr = fs.Args()[0]
	}
	if strings.TrimSpace(addr) == "" {
		return errors.New("usage: plus-daemon collab read [--lines 60] [--json] <terminal>")
	}

	q := url.Values{}
	q.Set("terminal", addr)
	q.Set("lines", fmt.Sprintf("%d", *lines))
	if strings.TrimSpace(*parent) != "" {
		q.Set("parent", strings.TrimSpace(*parent))
	}

	var payload map[string]any
	if respBytes, err := requestDaemonJSON(context.Background(), http.MethodGet, "/api/collab/read?"+q.Encode(), nil, 8*time.Second); err == nil {
		_ = json.Unmarshal(respBytes, &payload)
	}
	if payload == nil {
		revSvc := hcreview.NewService(stateDir)
		defer revSvc.Close()
		exe, _ := os.Executable()
		svc := NewService(stateDir, revSvc, exe)
		res, rErr := svc.ReadWorker(context.Background(), ReadRequest{
			Parent:   strings.TrimSpace(*parent),
			Terminal: addr,
			Lines:    *lines,
		})
		if rErr != nil {
			return rErr
		}
		payload = res
	}

	if *jsonOut {
		writeOutJSON(payload)
		return nil
	}
	text, _ := payload["text"].(string)
	anchor, _ := payload["anchor"].(string)
	fmt.Println(text)
	if strings.TrimSpace(anchor) != "" {
		fmt.Println("\n---")
		fmt.Println(anchor)
	}
	return nil
}

func runCollabSend(stateDir string, args []string) error {
	fs := flag.NewFlagSet("collab send", flag.ContinueOnError)
	parent := fs.String("parent", strings.TrimSpace(os.Getenv("HC_TERMINAL_ID")), "Parent terminal")
	if err := fs.Parse(args); err != nil {
		return err
	}
	pos := fs.Args()
	if len(pos) < 2 {
		return errors.New(`usage: plus-daemon collab send [--parent <t>] <terminal> "<single-line message>"`)
	}
	req := SendRequest{
		Parent:   strings.TrimSpace(*parent),
		Terminal: strings.TrimSpace(pos[0]),
		Text:     strings.TrimSpace(strings.Join(pos[1:], " ")),
	}
	if respBytes, err := requestDaemonJSON(context.Background(), http.MethodPost, "/api/collab/send", req, 10*time.Second); err == nil {
		_, _ = os.Stdout.Write(append(bytes.TrimSpace(respBytes), '\n'))
		return nil
	}
	revSvc := hcreview.NewService(stateDir)
	defer revSvc.Close()
	exe, _ := os.Executable()
	svc := NewService(stateDir, revSvc, exe)
	res, err := svc.SendWorker(context.Background(), req)
	if err != nil {
		return err
	}
	writeOutJSON(res)
	return nil
}

func runCollabClose(stateDir string, args []string) error {
	fs := flag.NewFlagSet("collab close", flag.ContinueOnError)
	parent := fs.String("parent", strings.TrimSpace(os.Getenv("HC_TERMINAL_ID")), "Parent terminal")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if len(fs.Args()) == 0 {
		return errors.New("usage: plus-daemon collab close [--parent <t>] <terminal>")
	}
	req := CloseRequest{
		Parent:   strings.TrimSpace(*parent),
		Terminal: strings.TrimSpace(fs.Args()[0]),
	}
	if respBytes, err := requestDaemonJSON(context.Background(), http.MethodPost, "/api/collab/close", req, 10*time.Second); err == nil {
		_, _ = os.Stdout.Write(append(bytes.TrimSpace(respBytes), '\n'))
		return nil
	}
	revSvc := hcreview.NewService(stateDir)
	defer revSvc.Close()
	exe, _ := os.Executable()
	svc := NewService(stateDir, revSvc, exe)
	res, err := svc.CloseWorker(context.Background(), req)
	if err != nil {
		return err
	}
	writeOutJSON(res)
	return nil
}

func runCollabCheckpoint(stateDir string, args []string) error {
	fs := flag.NewFlagSet("collab checkpoint", flag.ContinueOnError)
	parent := fs.String("parent", strings.TrimSpace(os.Getenv("HC_TERMINAL_ID")), "Parent terminal")
	cwd := fs.String("cwd", "", "Working directory")
	goal := fs.String("goal", "", "Current Planner objective")
	nextStep := fs.String("next", "", "Immediate next step")
	clearDecisions := fs.Bool("clear-decisions", false, "Clear prior decisions before adding")
	clearConstraints := fs.Bool("clear-constraints", false, "Clear prior constraints before adding")
	var decisions stringListFlag
	var constraints stringListFlag
	fs.Var(&decisions, "decision", "Append a durable decision rationale (repeatable)")
	fs.Var(&constraints, "constraint", "Append a hard constraint (repeatable)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	effectiveCwd := strings.TrimSpace(*cwd)
	if effectiveCwd == "" {
		if wd, err := os.Getwd(); err == nil {
			effectiveCwd = wd
		}
	}
	req := CheckpointRequest{
		Parent:           strings.TrimSpace(*parent),
		Cwd:              effectiveCwd,
		Goal:             strings.TrimSpace(*goal),
		AddConstraints:   constraints,
		AddDecisions:     decisions,
		NextStep:         strings.TrimSpace(*nextStep),
		ClearDecisions:   *clearDecisions,
		ClearConstraints: *clearConstraints,
	}
	if respBytes, err := requestDaemonJSON(context.Background(), http.MethodPost, "/api/collab/checkpoint", req, 5*time.Second); err == nil {
		_, _ = os.Stdout.Write(append(bytes.TrimSpace(respBytes), '\n'))
		return nil
	}
	revSvc := hcreview.NewService(stateDir)
	defer revSvc.Close()
	exe, _ := os.Executable()
	svc := NewService(stateDir, revSvc, exe)
	writeOutJSON(svc.Checkpoint(context.Background(), req))
	return nil
}

func runCollabStatus(stateDir string, args []string) error {
	fs := flag.NewFlagSet("collab status", flag.ContinueOnError)
	parent := fs.String("parent", strings.TrimSpace(os.Getenv("HC_TERMINAL_ID")), "Parent terminal")
	if err := fs.Parse(args); err != nil {
		return err
	}
	qs := "/api/collab/status"
	if strings.TrimSpace(*parent) != "" {
		qs += "?parent=" + url.QueryEscape(strings.TrimSpace(*parent))
	}
	if respBytes, err := requestDaemonJSON(context.Background(), http.MethodGet, qs, nil, 5*time.Second); err == nil {
		_, _ = os.Stdout.Write(append(bytes.TrimSpace(respBytes), '\n'))
		return nil
	}
	revSvc := hcreview.NewService(stateDir)
	defer revSvc.Close()
	exe, _ := os.Executable()
	svc := NewService(stateDir, revSvc, exe)
	writeOutJSON(svc.Status(context.Background(), *parent))
	return nil
}

func runCollabBrief(stateDir string, args []string) error {
	fs := flag.NewFlagSet("collab brief", flag.ContinueOnError)
	parent := fs.String("parent", strings.TrimSpace(os.Getenv("HC_TERMINAL_ID")), "Parent terminal")
	compacted := fs.Bool("compacted", false, "Use recovery heading")
	jsonOut := fs.Bool("json", false, "Output JSON")
	if err := fs.Parse(args); err != nil {
		return err
	}
	q := url.Values{}
	if strings.TrimSpace(*parent) != "" {
		q.Set("parent", strings.TrimSpace(*parent))
	}
	if *compacted {
		q.Set("compacted", "1")
	}
	qs := "/api/collab/brief"
	if encoded := q.Encode(); encoded != "" {
		qs += "?" + encoded
	}

	var brief string
	if respBytes, err := requestDaemonJSON(context.Background(), http.MethodGet, qs, nil, 5*time.Second); err == nil {
		var payload struct {
			OK    bool   `json:"ok"`
			Brief string `json:"brief"`
		}
		if json.Unmarshal(respBytes, &payload) == nil && payload.OK {
			brief = payload.Brief
		}
	}
	if brief == "" {
		revSvc := hcreview.NewService(stateDir)
		defer revSvc.Close()
		exe, _ := os.Executable()
		svc := NewService(stateDir, revSvc, exe)
		brief = svc.BriefText(context.Background(), *parent, *compacted)
	}
	if *jsonOut {
		writeOutJSON(map[string]any{"ok": true, "parent": *parent, "brief": brief})
		return nil
	}
	fmt.Println(brief)
	return nil
}

func runCollabReset(stateDir string, args []string) error {
	fs := flag.NewFlagSet("collab reset", flag.ContinueOnError)
	parent := fs.String("parent", "", "Optional specific parent terminal ID (empty clears all)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	body := map[string]any{"parent": strings.TrimSpace(*parent)}
	if respBytes, err := requestDaemonJSON(context.Background(), http.MethodPost, "/api/collab/ledger/reset", body, 5*time.Second); err == nil {
		_, _ = os.Stdout.Write(append(bytes.TrimSpace(respBytes), '\n'))
		return nil
	}
	revSvc := hcreview.NewService(stateDir)
	defer revSvc.Close()
	exe, _ := os.Executable()
	svc := NewService(stateDir, revSvc, exe)
	removed := svc.ResetLedgers(*parent)
	writeOutJSON(map[string]any{"ok": true, "removed": removed})
	return nil
}

func runCollabMCPConfig(args []string) error {
	action := "status"
	rest := args
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		action = strings.ToLower(strings.TrimSpace(args[0]))
		rest = args[1:]
	}
	fs := flag.NewFlagSet("collab mcp", flag.ContinueOnError)
	targetsRaw := fs.String("targets", "", "Comma-separated CLIs (claude,codex,antigravity,opencode)")
	if err := fs.Parse(rest); err != nil {
		return err
	}
	var targets []string
	if strings.TrimSpace(*targetsRaw) != "" {
		for _, p := range strings.Split(*targetsRaw, ",") {
			if tp := strings.TrimSpace(p); tp != "" {
				targets = append(targets, tp)
			}
		}
	}

	switch action {
	case "status":
		if respBytes, err := requestDaemonJSON(context.Background(), http.MethodGet, "/api/collab/mcp", nil, 3*time.Second); err == nil {
			_, _ = os.Stdout.Write(append(bytes.TrimSpace(respBytes), '\n'))
			return nil
		}
		writeOutJSON(InspectMCPConfigs(""))
		return nil
	case "install", "sync":
		if respBytes, err := requestDaemonJSON(context.Background(), http.MethodPost, "/api/collab/mcp", map[string]any{
			"action":  "install",
			"targets": targets,
		}, 35*time.Second); err == nil {
			_, _ = os.Stdout.Write(append(bytes.TrimSpace(respBytes), '\n'))
			return nil
		}
		writeOutJSON(InstallMCPConfigs(context.Background(), "", targets))
		return nil
	case "remove", "uninstall":
		if respBytes, err := requestDaemonJSON(context.Background(), http.MethodPost, "/api/collab/mcp", map[string]any{
			"action":  "remove",
			"targets": targets,
		}, 35*time.Second); err == nil {
			_, _ = os.Stdout.Write(append(bytes.TrimSpace(respBytes), '\n'))
			return nil
		}
		writeOutJSON(RemoveMCPConfigs(context.Background(), "", targets))
		return nil
	default:
		return fmt.Errorf("unknown mcp action %q (expected status|install|remove)", action)
	}
}
