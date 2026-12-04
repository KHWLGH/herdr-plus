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
			DialContext:       (&net.Dialer{Timeout: 200 * time.Millisecond}).DialContext,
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

func printEmptyJSON() {
	fmt.Println("{}")
}

func writeOutJSON(v any) {
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

// RunHookCmd implements `plus-daemon hook <agy|claude|codex> [--event <name>]`.
// It is strictly fast-gated: non-Herdr sessions exit immediately with `{}` and exit code 0.
func RunHookCmd(stateDir string, args []string) error {
	if len(args) == 0 {
		printEmptyJSON()
		return nil
	}
	cli := hcreview.NormalizeCLIKey(args[0])
	fs := flag.NewFlagSet("hook", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	eventFlag := fs.String("event", "", "Hook event name")
	_ = fs.Parse(args[1:])

	termID := strings.TrimSpace(os.Getenv("HC_TERMINAL_ID"))
	if termID == "" {
		printEmptyJSON()
		return nil
	}

	rawStdin, _ := io.ReadAll(io.LimitReader(os.Stdin, 512*1024))
	var payload struct {
		HookEventName   string `json:"hookEventName"`
		HookEventSnake  string `json:"hook_event_name"`
		Source          string `json:"source"`
		TranscriptPath  string `json:"transcriptPath"`
		TranscriptSnake string `json:"transcript_path"`
		InvocationNum   int    `json:"invocationNum"`
		InitialNumSteps int    `json:"initialNumSteps"`
	}
	if len(bytes.TrimSpace(rawStdin)) > 0 {
		_ = json.Unmarshal(rawStdin, &payload)
	}

	ev := strings.TrimSpace(*eventFlag)
	if ev == "" {
		ev = strings.TrimSpace(payload.HookEventName)
	}
	if ev == "" {
		ev = strings.TrimSpace(payload.HookEventSnake)
	}
	tp := strings.TrimSpace(payload.TranscriptPath)
	if tp == "" {
		tp = strings.TrimSpace(payload.TranscriptSnake)
	}

	req := HookRequest{
		CLI:             cli,
		Event:           ev,
		TerminalID:      termID,
		Source:          strings.TrimSpace(payload.Source),
		TranscriptPath:  tp,
		InvocationNum:   payload.InvocationNum,
		InitialNumSteps: payload.InitialNumSteps,
	}

	respBytes, err := requestDaemonJSON(context.Background(), http.MethodPost, "/api/collab/hook", req, 800*time.Millisecond)
	if err != nil {
		// Never fail or block a CLI turn if the daemon is offline or slow.
		printEmptyJSON()
		return nil
	}
	trimmed := bytes.TrimSpace(respBytes)
	if len(trimmed) == 0 || !json.Valid(trimmed) {
		printEmptyJSON()
		return nil
	}
	_, _ = os.Stdout.Write(append(trimmed, '\n'))
	return nil
}

// RunCollabCmd implements `plus-daemon collab <spawn|read|status|brief|hooks> ...`.
func RunCollabCmd(stateDir string, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: plus-daemon collab <spawn|read|status|brief|hooks>")
	}
	sub := strings.ToLower(strings.TrimSpace(args[0]))
	rest := args[1:]

	switch sub {
	case "spawn":
		return runCollabSpawn(stateDir, rest)
	case "read":
		return runCollabRead(stateDir, rest)
	case "status":
		return runCollabStatus(stateDir, rest)
	case "brief":
		return runCollabBrief(stateDir, rest)
	case "hooks":
		return runCollabHooks(stateDir, rest)
	default:
		return fmt.Errorf("unknown collab subcommand %q", sub)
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

	// Offline daemon fallback using direct Service + hcreview.Service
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

func runCollabRead(stateDir string, args []string) error {
	fs := flag.NewFlagSet("collab read", flag.ContinueOnError)
	lines := fs.Int("lines", 60, "Max lines")
	jsonOut := fs.Bool("json", false, "Output JSON")
	// Support `--lines 80 <addr>` or `<addr> --lines 80`
	var addr string
	var flags []string
	for i := 0; i < len(args); i++ {
		a := args[i]
		if !strings.HasPrefix(a, "-") && addr == "" {
			addr = a
		} else {
			flags = append(flags, a)
			if a == "--lines" && i+1 < len(args) {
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

	var text string
	qs := fmt.Sprintf("/api/collab/read?terminal=%s&lines=%d", url.QueryEscape(addr), *lines)
	if respBytes, err := requestDaemonJSON(context.Background(), http.MethodGet, qs, nil, 8*time.Second); err == nil {
		var payload struct {
			OK   bool   `json:"ok"`
			Text string `json:"text"`
		}
		if json.Unmarshal(respBytes, &payload) == nil && payload.OK {
			text = payload.Text
		}
	} else {
		revSvc := hcreview.NewService(stateDir)
		defer revSvc.Close()
		exe, _ := os.Executable()
		svc := NewService(stateDir, revSvc, exe)
		t, rErr := svc.ReadCompact(context.Background(), addr, *lines)
		if rErr != nil {
			return rErr
		}
		text = t
	}

	if *jsonOut {
		writeOutJSON(map[string]any{"ok": true, "terminal": addr, "text": text})
		return nil
	}
	fmt.Println(text)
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
	compacted := fs.Bool("compacted", false, "Use post-compaction heading")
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

func runCollabHooks(stateDir string, args []string) error {
	action := "status"
	rest := args
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		action = strings.ToLower(strings.TrimSpace(args[0]))
		rest = args[1:]
	}
	fs := flag.NewFlagSet("collab hooks", flag.ContinueOnError)
	targetsRaw := fs.String("targets", "", "Comma-separated targets (claude-session,agy,codex)")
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

	exe, _ := os.Executable()
	switch action {
	case "status":
		if respBytes, err := requestDaemonJSON(context.Background(), http.MethodGet, "/api/collab/hooks", nil, 3*time.Second); err == nil {
			_, _ = os.Stdout.Write(append(bytes.TrimSpace(respBytes), '\n'))
			return nil
		}
		writeOutJSON(InspectHooks(stateDir))
		return nil
	case "sync":
		if respBytes, err := requestDaemonJSON(context.Background(), http.MethodPost, "/api/collab/hooks", map[string]any{
			"action":  "sync",
			"targets": targets,
		}, 5*time.Second); err == nil {
			_, _ = os.Stdout.Write(append(bytes.TrimSpace(respBytes), '\n'))
			return nil
		}
		st, err := SyncHooks(stateDir, exe, targets)
		if err != nil {
			return err
		}
		writeOutJSON(st)
		return nil
	case "remove":
		if respBytes, err := requestDaemonJSON(context.Background(), http.MethodPost, "/api/collab/hooks", map[string]any{
			"action":  "remove",
			"targets": targets,
		}, 5*time.Second); err == nil {
			_, _ = os.Stdout.Write(append(bytes.TrimSpace(respBytes), '\n'))
			return nil
		}
		st, err := RemoveHooks(stateDir, targets)
		if err != nil {
			return err
		}
		writeOutJSON(st)
		return nil
	default:
		return fmt.Errorf("unknown hooks action %q (expected status|sync|remove)", action)
	}
}
