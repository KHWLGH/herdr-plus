package hccollab

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/hcreview"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/hcspawn"
)

// HCBridge abstracts the persistent `hc connect` transport provided by *hcreview.Service.
type HCBridge interface {
	HCGet(ctx context.Context, addr string) (hcreview.TerminalInfo, error)
	HCList(ctx context.Context, all bool) ([]hcreview.TerminalInfo, error)
	HCRead(ctx context.Context, addr string, lines int) (string, error)
	HCSend(ctx context.Context, addr string, text string) (*bool, string, error)
	HCKeys(ctx context.Context, addr string, keys []string) error
	HCRun(ctx context.Context, params map[string]any) (map[string]any, error)
	HCKill(ctx context.Context, addr string) error
	HCRemove(ctx context.Context, addr string) error
	HCWait(ctx context.Context, params map[string]any) (map[string]any, error)
}

// SpawnRequest configures spawning a sub-agent using live configured roles & models.
type SpawnRequest struct {
	Role     string `json:"role,omitempty"`
	Name     string `json:"name,omitempty"`
	Task     string `json:"task,omitempty"`
	SpecFile string `json:"spec_file,omitempty"`
	Cwd      string `json:"cwd,omitempty"`
	On       string `json:"on,omitempty"`
	Parent   string `json:"parent,omitempty"`
	NoParent bool   `json:"no_parent,omitempty"`
}

// WaitRequest configures event-driven waiting on children or a single worker terminal.
type WaitRequest struct {
	Parent     string `json:"parent,omitempty"`
	Terminal   string `json:"terminal,omitempty"`
	Children   string `json:"children,omitempty"` // "any" (default when terminal empty) | "all"
	TimeoutSec int    `json:"timeout_sec,omitempty"`
}

// ReadRequest configures reading bounded ANSI-stripped output from a worker terminal.
type ReadRequest struct {
	Parent   string `json:"parent,omitempty"`
	Terminal string `json:"terminal"`
	Lines    int    `json:"lines,omitempty"`
}

// SendRequest configures sending a follow-up single-line message to a worker terminal.
type SendRequest struct {
	Parent   string `json:"parent,omitempty"`
	Terminal string `json:"terminal"`
	Text     string `json:"text"`
}

// CloseRequest configures cleanly terminating and removing a finished worker terminal.
type CloseRequest struct {
	Parent   string `json:"parent,omitempty"`
	Terminal string `json:"terminal"`
}

// WorkerSummary describes a live child worker for status & context brief outputs.
type WorkerSummary struct {
	Address string `json:"address"`
	Name    string `json:"name,omitempty"`
	Role    string `json:"role,omitempty"`
	Status  string `json:"status,omitempty"`
	Cwd     string `json:"cwd,omitempty"`
}

// StatusSnapshot reports live collaboration roles, active children, durable ledger state, and MCP endpoint.
type StatusSnapshot struct {
	OK              bool            `json:"ok"`
	Parent          string          `json:"parent,omitempty"`
	Executor        RoleBinding     `json:"executor"`
	Reviewer        RoleBinding     `json:"reviewer"`
	ReviewerEnabled bool            `json:"reviewer_enabled"`
	Anchor          AnchorConfig    `json:"anchor"`
	Workers         []WorkerSummary `json:"workers"`
	Ledger          *SessionLedger  `json:"ledger,omitempty"`
	LedgersTracked  int             `json:"ledgers_tracked"`
	MCPEndpoint     string          `json:"mcp_endpoint"`
}

// Service manages live collaboration config, role-resolved spawns, closed-loop orchestration
// (`spawn|wait|read|send|close|checkpoint|brief`), durable Collaboration Ledgers, and
// tool-response anchoring.
type Service struct {
	stateDir  string
	daemonExe string
	hc        HCBridge
	ledgers   *LedgerStore

	mu    sync.Mutex
	cfg   Config
	nowFn func() time.Time
}

// NewService constructs a collaboration service backed by HCBridge and durable LedgerStore.
func NewService(stateDir string, hc HCBridge, daemonExe string) *Service {
	nowFn := time.Now
	return &Service{
		stateDir:  stateDir,
		daemonExe: strings.TrimSpace(daemonExe),
		hc:        hc,
		ledgers:   NewLedgerStore(stateDir, nowFn),
		cfg:       LoadConfig(stateDir),
		nowFn:     nowFn,
	}
}

// SetNowFunc overrides the clock for deterministic tests.
func (s *Service) SetNowFunc(fn func() time.Time) {
	if fn == nil {
		fn = time.Now
	}
	s.mu.Lock()
	s.nowFn = fn
	s.mu.Unlock()
	s.ledgers.mu.Lock()
	s.ledgers.nowFn = fn
	s.ledgers.mu.Unlock()
}

// Config returns a copy of the active collaboration configuration.
func (s *Service) Config() Config {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cfg
}

// UpdateConfig validates, stores, and atomically persists collaboration settings.
func (s *Service) UpdateConfig(next Config) Config {
	norm := next.Normalize()
	s.mu.Lock()
	s.cfg = norm
	s.mu.Unlock()
	_ = SaveConfig(s.stateDir, norm)
	return norm
}

// IsPlannerTerminal identifies live root terminals acting as Herdr Multi-CLI Planners.
func IsPlannerTerminal(t hcreview.TerminalInfo, hasChildren bool) bool {
	if t.State != "live" || strings.TrimSpace(t.Parent) != "" {
		return false
	}
	role := strings.ToLower(strings.TrimSpace(t.Labels["role"]))
	tpl := strings.ToLower(strings.TrimSpace(t.Template))
	if role == "executor" || role == "reviewer" || role == "explorer" ||
		tpl == "executor" || tpl == "reviewer" || tpl == "explorer" {
		return false
	}
	if role == "planner" || hasChildren {
		return true
	}
	where := t.Labels["where"]
	if strings.Contains(where, " / 规划 · ") ||
		strings.Contains(where, " / Planner · ") ||
		strings.HasPrefix(where, "规划 · ") ||
		strings.HasPrefix(where, "Planner · ") {
		return true
	}
	for _, a := range t.Argv {
		if strings.Contains(a, "[Herdr Multi-CLI Planner Mode]") {
			return true
		}
	}
	return false
}

func formatRoleDesc(b RoleBinding) string {
	cli := b.CLI
	if cli == "" {
		cli = "default"
	}
	if b.Model != "" {
		return fmt.Sprintf("%s(%s)", cli, b.Model)
	}
	return cli
}

func daemonInvocationHint(daemonExe string) string {
	if runtime.GOOS == "windows" {
		if strings.TrimSpace(daemonExe) != "" {
			return fmt.Sprintf(`& "%s"`, daemonExe)
		}
		return `& "$env:USERPROFILE\.herdr\bin\plus-daemon.exe"`
	}
	if strings.TrimSpace(daemonExe) != "" {
		return fmt.Sprintf(`"%s"`, daemonExe)
	}
	return `"$HOME/.herdr/bin/plus-daemon"`
}

func collectLiveChildren(terms []hcreview.TerminalInfo, parentAddr string) []hcreview.TerminalInfo {
	parentAddr = strings.TrimSpace(parentAddr)
	var kids []hcreview.TerminalInfo
	for _, t := range terms {
		if t.State != "live" {
			continue
		}
		if parentAddr != "" {
			if strings.TrimSpace(t.Parent) == parentAddr {
				kids = append(kids, t)
			}
			continue
		}
		role := strings.ToLower(strings.TrimSpace(t.Labels["role"]))
		tpl := strings.ToLower(strings.TrimSpace(t.Template))
		if t.Parent != "" || role == "executor" || role == "reviewer" || tpl == "executor" || tpl == "reviewer" {
			kids = append(kids, t)
		}
	}
	sort.Slice(kids, func(i, j int) bool { return kids[i].Address < kids[j].Address })
	return kids
}

func toWorkerSummaries(terms []hcreview.TerminalInfo) []WorkerSummary {
	out := make([]WorkerSummary, 0, len(terms))
	for _, t := range terms {
		role := strings.TrimSpace(t.Labels["role"])
		if role == "" {
			role = strings.TrimSpace(t.Template)
		}
		st := hcreview.ExtractStatusState(t.Status)
		if st == "" {
			st = t.State
		}
		out = append(out, WorkerSummary{
			Address: t.Address,
			Name:    t.Name,
			Role:    role,
			Status:  st,
			Cwd:     t.Cwd,
		})
	}
	return out
}

func formatCompactWorkerList(children []hcreview.TerminalInfo) string {
	if len(children) == 0 {
		return ""
	}
	items := make([]string, 0, len(children))
	for _, c := range children {
		name := strings.TrimSpace(c.Name)
		if name == "" {
			name = c.Address
		} else if c.Address != "" && c.Address != name {
			name = fmt.Sprintf("%s[%s]", name, c.Address)
		}
		st := hcreview.ExtractStatusState(c.Status)
		if st == "" {
			st = c.State
		}
		items = append(items, fmt.Sprintf("%s:%s", name, st))
	}
	return strings.Join(items, ", ")
}

func (s *Service) listAndSyncChildren(ctx context.Context, parentAddr string) ([]hcreview.TerminalInfo, *SessionLedger) {
	cfg := s.Config()
	var liveChildren []hcreview.TerminalInfo
	if s.hc != nil {
		if terms, err := s.hc.HCList(ctx, false); err == nil {
			liveChildren = collectLiveChildren(terms, parentAddr)
		}
	}
	ledger := s.ledgers.SyncLiveWorkers(parentAddr, liveChildren, cfg.Anchor.Enabled && cfg.Anchor.PersistLedger)
	if ledger == nil {
		ledger = s.ledgers.Get(parentAddr)
	}
	return liveChildren, ledger
}

// BuildAnchorFooter produces a concise (~40-65 token) recitation footer attached to
// `collab` tool responses so live roles, goal, and active workers stay in recent attention.
func (s *Service) BuildAnchorFooter(parentAddr string, children []hcreview.TerminalInfo, ledger *SessionLedger) string {
	cfg := s.Config()
	if !cfg.Anchor.Enabled || !cfg.Anchor.ToolResponseAnchor {
		return ""
	}
	revStatus := "OFF"
	if cfg.ReviewerEnabled {
		revStatus = "auto-gate ON"
	}
	parts := []string{
		fmt.Sprintf("[Collab State] roles: exec=%s, rev=%s(%s)", formatRoleDesc(cfg.Executor), formatRoleDesc(cfg.Reviewer), revStatus),
	}
	if ledger != nil && ledger.Goal != "" {
		parts = append(parts, "goal: "+SanitizeInlineText(ledger.Goal, 96))
	}
	if ws := formatCompactWorkerList(children); ws != "" {
		parts = append(parts, "workers: "+ws)
	} else {
		parts = append(parts, "workers: none")
	}
	if ledger != nil && ledger.NextStep != "" {
		parts = append(parts, "next: "+SanitizeInlineText(ledger.NextStep, 96))
	}
	parts = append(parts, "sync: collab brief | checkpoint: collab checkpoint")
	return strings.Join(parts, " | ")
}

// BuildBrief generates a structured, factual Collaboration Brief (~100-180 tokens) combining
// live role bindings, active/recent workers, and durable Ledger state (Goal, Constraints, Decisions, Next).
func (s *Service) BuildBrief(termAddr string, children []hcreview.TerminalInfo, ledger *SessionLedger, compacted bool) string {
	cfg := s.Config()
	header := "[Herdr Planner Context]"
	if compacted {
		header = "[Herdr Planner Recovery Brief]"
	}
	revStatus := "OFF"
	if cfg.ReviewerEnabled {
		revStatus = "auto-gate ON"
	}
	pd := daemonInvocationHint(s.daemonExe)

	var lines []string
	if strings.TrimSpace(termAddr) != "" {
		lines = append(lines, fmt.Sprintf("%s Terminal %s | Role: Planner (delegate edits/tests to executor; read-only diff audits to reviewer).", header, termAddr))
	} else {
		lines = append(lines, fmt.Sprintf("%s Role: Planner (delegate edits/tests to executor; read-only diff audits to reviewer).", header))
	}
	lines = append(lines, fmt.Sprintf("Live roles: executor=%s, reviewer=%s (%s).",
		formatRoleDesc(cfg.Executor), formatRoleDesc(cfg.Reviewer), revStatus))

	if ledger != nil {
		if ledger.Goal != "" {
			lines = append(lines, "Goal: "+ledger.Goal)
		}
		if len(ledger.Constraints) > 0 {
			lines = append(lines, "Constraints: "+strings.Join(ledger.Constraints, "; "))
		}
		if len(ledger.Decisions) > 0 {
			recent := ledger.Decisions
			if len(recent) > 5 {
				recent = recent[len(recent)-5:]
			}
			lines = append(lines, "Decisions: "+strings.Join(recent, "; "))
		}
		if ledger.NextStep != "" {
			lines = append(lines, "Next: "+ledger.NextStep)
		}
	}

	if ws := formatCompactWorkerList(children); ws != "" {
		lines = append(lines, "Active workers: "+ws+".")
	}
	if ledger != nil && len(ledger.Workers) > 0 {
		var summaries []string
		for i := len(ledger.Workers) - 1; i >= 0 && len(summaries) < 4; i-- {
			w := ledger.Workers[i]
			if w.LastSummary != "" {
				summaries = append([]string{fmt.Sprintf("%s(%s): %s", w.Name, w.Status, w.LastSummary)}, summaries...)
			}
		}
		if len(summaries) > 0 {
			lines = append(lines, "Recent outputs: "+strings.Join(summaries, " | "))
		}
	}

	lines = append(lines, fmt.Sprintf(
		`Commands: %s collab spawn executor|reviewer --name <slug> "<1-line task>" | wait: %s collab wait --children any --timeout 300 | read: %s collab read <name> | send: %s collab send <name> "<1-line>" | close: %s collab close <name> | checkpoint: %s collab checkpoint --goal "..." --decision "..." --next "..." | recovery: %s collab brief. Do not instruct sandboxed workers to run hc send.`,
		pd, pd, pd, pd, pd, pd, pd,
	))
	return strings.Join(lines, "\n")
}

var nameSeq atomic.Uint64

// SanitizeWorkerName produces a valid 1..32-char lowercase hc terminal name.
func SanitizeWorkerName(raw, prefix string) string {
	var b strings.Builder
	lastDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(raw)) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_' {
			b.WriteRune(r)
			lastDash = false
		} else if r == '-' || r == ' ' || r == '.' || r == '/' {
			if b.Len() > 0 && !lastDash {
				b.WriteByte('-')
				lastDash = true
			}
		}
		if b.Len() >= 24 {
			break
		}
	}
	clean := strings.Trim(b.String(), "-")
	if clean == "" {
		if prefix == "" {
			prefix = "exec"
		}
		n := nameSeq.Add(1)
		clean = fmt.Sprintf("%s-%x-%d", prefix, time.Now().Unix()%4096, n)
	}
	if c := clean[0]; !((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')) {
		clean = prefix + "-" + clean
	}
	if len(clean) > 32 {
		clean = clean[:32]
	}
	return clean
}

func writeSpecFile(workerName, role, content string) (string, error) {
	dir := filepath.Join(os.TempDir(), "herdr-plus-tasks")
	if err := os.MkdirAll(dir, 0755); err != nil {
		return "", err
	}
	n := nameSeq.Add(1)
	fileName := fmt.Sprintf("%s-%d-%d.md", workerName, time.Now().UnixMilli(), n)
	path := filepath.Join(dir, fileName)
	doc := fmt.Sprintf("# Task (%s)\n\n%s\n", role, strings.TrimSpace(content))
	if err := os.WriteFile(path, []byte(doc), 0644); err != nil {
		return "", err
	}
	return path, nil
}

// SpawnRole spawns an `executor` or `reviewer` worker using live config, auto-offloading
// long/multiline prompts to a temp spec file, applying Herdr's active display theme, recording
// the worker in the durable Ledger, and attaching a compact tool-response anchor.
func (s *Service) SpawnRole(ctx context.Context, req SpawnRequest) (map[string]any, error) {
	if s.hc == nil {
		return nil, errors.New("hc bridge unavailable")
	}
	role := strings.ToLower(strings.TrimSpace(req.Role))
	if role == "" {
		role = "executor"
	}
	if role != "executor" && role != "reviewer" {
		return nil, fmt.Errorf("unsupported role %q (expected executor or reviewer)", req.Role)
	}

	cfg := s.Config()
	if role == "reviewer" && !cfg.ReviewerEnabled {
		return nil, errors.New("reviewer role is currently disabled in Herdr Plus collab settings")
	}
	binding := cfg.Executor
	if role == "reviewer" {
		binding = cfg.Reviewer
	}

	rawTask := strings.TrimSpace(req.Task)
	specPath := strings.TrimSpace(req.SpecFile)
	if specPath != "" {
		if rawTask == "" {
			if b, err := os.ReadFile(specPath); err == nil {
				rawTask = strings.TrimSpace(string(b))
			}
		}
	}
	if rawTask == "" && specPath == "" {
		return nil, errors.New("missing task or spec file")
	}

	workerName := SanitizeWorkerName(req.Name, map[string]string{"reviewer": "rev", "executor": "exec"}[role])
	shellHint := ""
	if runtime.GOOS == "windows" {
		shellHint = " Use PowerShell 7 (pwsh) or Herdr terminals, never legacy powershell.exe 5.1."
	}
	roleGuard := fmt.Sprintf(
		"Stay within scope, do not spawn sub-agents, verify your changes.%s Output a concise final summary before ending your turn.",
		shellHint,
	)
	if role == "reviewer" {
		roleGuard = fmt.Sprintf(
			"Read-only review: inspect diffs, code, and test results without editing files or spawning sub-agents.%s Output concise findings with file paths and line numbers, then end your turn.",
			shellHint,
		)
	}

	var launchTask string
	if specPath != "" {
		launchTask = fmt.Sprintf("Read and execute the task spec in %s. %s", specPath, roleGuard)
	} else if len(rawTask) > 340 || strings.ContainsAny(rawTask, "\r\n") {
		writtenPath, err := writeSpecFile(workerName, role, rawTask)
		if err == nil {
			specPath = writtenPath
			launchTask = fmt.Sprintf("Read and execute the task spec in %s. %s", writtenPath, roleGuard)
		} else {
			launchTask = flattenSingleLine(rawTask) + " " + roleGuard
		}
	} else {
		launchTask = rawTask + " " + roleGuard
	}

	argv := ResolveRoleArgv(binding, role, launchTask, true)
	cwd := strings.TrimSpace(req.Cwd)
	if cwd == "" && strings.TrimSpace(req.On) == "" {
		if wd, err := os.Getwd(); err == nil {
			cwd = wd
		}
	}
	parent := strings.TrimSpace(req.Parent)
	noParent := req.NoParent || parent == ""

	opts := hcspawn.Options{
		Name:     workerName,
		Cwd:      cwd,
		On:       strings.TrimSpace(req.On),
		Parent:   parent,
		NoParent: noParent,
		NoNotify: true,
		Labels: map[string]string{
			"role":        role,
			"auto_review": "reviewer",
		},
		Argv: argv,
	}
	disp := hcspawn.ResolveDisplay(s.stateDir, "", "", "", "")
	params := hcspawn.BuildRunParams(opts, disp)

	res, err := s.hc.HCRun(ctx, params)
	if err != nil {
		return nil, err
	}

	addr, _ := res["address"].(string)
	if addr != "" {
		if fm, ok := res["first_message"].(map[string]any); ok {
			if started, ok := fm["started"].(bool); ok && !started {
				_ = s.hc.HCKeys(ctx, addr, []string{"enter"})
			}
		}
	}

	persist := cfg.Anchor.Enabled && cfg.Anchor.PersistLedger
	s.ledgers.RecordWorkerSpawn(parent, cwd, LedgerWorker{
		Name:        workerName,
		Address:     addr,
		Role:        role,
		CLI:         binding.CLI,
		Model:       binding.Model,
		TaskSummary: rawTask,
		SpecFile:    specPath,
		Status:      "working",
	}, persist)

	liveChildren, ledger := s.listAndSyncChildren(ctx, parent)
	anchor := s.BuildAnchorFooter(parent, liveChildren, ledger)

	out := map[string]any{
		"ok":       true,
		"name":     workerName,
		"address":  addr,
		"role":     role,
		"cli":      binding.CLI,
		"model":    binding.Model,
		"terminal": res,
		"workers":  toWorkerSummaries(liveChildren),
	}
	if specPath != "" {
		out["spec_file"] = specPath
	}
	if anchor != "" {
		out["anchor"] = anchor
	}
	return out, nil
}

// WaitWorkers performs an event-driven wait (`hc terminal.wait`) on children (`any` or `all`)
// or a single worker terminal, syncs the Ledger, and returns structured status + anchor.
func (s *Service) WaitWorkers(ctx context.Context, req WaitRequest) (map[string]any, error) {
	if s.hc == nil {
		return nil, errors.New("hc bridge unavailable")
	}
	parent := strings.TrimSpace(req.Parent)
	target := strings.TrimSpace(req.Terminal)
	childrenMode := strings.ToLower(strings.TrimSpace(req.Children))
	if target == "" && childrenMode == "" {
		childrenMode = "any"
	}
	if childrenMode != "" && childrenMode != "any" && childrenMode != "all" {
		return nil, fmt.Errorf("invalid children mode %q (expected any or all)", req.Children)
	}
	timeoutSec := req.TimeoutSec
	if timeoutSec <= 0 {
		timeoutSec = 300
	}
	if timeoutSec > 1800 {
		timeoutSec = 1800
	}

	params := map[string]any{
		"timeout": float64(timeoutSec),
	}
	if parent != "" {
		params["caller"] = parent
	}
	if childrenMode != "" {
		params["children"] = childrenMode
		if target != "" {
			params["terminal"] = target
		} else if parent != "" {
			params["terminal"] = parent
		}
	} else {
		params["terminal"] = target
	}

	waitCtx, cancel := context.WithTimeout(ctx, time.Duration(timeoutSec+15)*time.Second)
	defer cancel()
	waitRes, err := s.hc.HCWait(waitCtx, params)
	if err != nil {
		return nil, err
	}

	liveChildren, ledger := s.listAndSyncChildren(ctx, parent)
	anchor := s.BuildAnchorFooter(parent, liveChildren, ledger)

	out := map[string]any{
		"ok":      true,
		"parent":  parent,
		"wait":    waitRes,
		"workers": toWorkerSummaries(liveChildren),
	}
	if anchor != "" {
		out["anchor"] = anchor
	}
	return out, nil
}

// ReadCompact returns ANSI-stripped, bounded terminal output to minimize Planner context bloat,
// records a sanitized summary into the Ledger, and returns a compact tool-response anchor.
func (s *Service) ReadCompact(ctx context.Context, addr string, lines int) (string, error) {
	res, err := s.ReadWorker(ctx, ReadRequest{Terminal: addr, Lines: lines})
	if err != nil {
		return "", err
	}
	text, _ := res["text"].(string)
	return text, nil
}

// ReadWorker reads compact worker output, updates Ledger summary, and attaches the anchor footer.
func (s *Service) ReadWorker(ctx context.Context, req ReadRequest) (map[string]any, error) {
	if s.hc == nil {
		return nil, errors.New("hc bridge unavailable")
	}
	addr := strings.TrimSpace(req.Terminal)
	if addr == "" {
		return nil, errors.New("missing terminal")
	}
	lines := req.Lines
	if lines <= 0 {
		lines = 60
	}
	raw, err := s.hc.HCRead(ctx, addr, lines)
	if err != nil {
		return nil, err
	}
	compact := hcreview.CompactScreen(raw, lines, 4200)

	parent := strings.TrimSpace(req.Parent)
	if parent == "" {
		if info, gErr := s.hc.HCGet(ctx, addr); gErr == nil && strings.TrimSpace(info.Parent) != "" {
			parent = strings.TrimSpace(info.Parent)
		}
	}
	cfg := s.Config()
	persist := cfg.Anchor.Enabled && cfg.Anchor.PersistLedger
	s.ledgers.RecordWorkerRead(parent, addr, compact, persist)

	liveChildren, ledger := s.listAndSyncChildren(ctx, parent)
	anchor := s.BuildAnchorFooter(parent, liveChildren, ledger)

	out := map[string]any{
		"ok":       true,
		"terminal": addr,
		"parent":   parent,
		"text":     compact,
		"workers":  toWorkerSummaries(liveChildren),
	}
	if anchor != "" {
		out["anchor"] = anchor
	}
	return out, nil
}

// SendWorker sends a single-line follow-up to a worker with automatic `started:false` Enter recovery.
func (s *Service) SendWorker(ctx context.Context, req SendRequest) (map[string]any, error) {
	if s.hc == nil {
		return nil, errors.New("hc bridge unavailable")
	}
	addr := strings.TrimSpace(req.Terminal)
	text := flattenSingleLine(req.Text)
	if addr == "" || text == "" {
		return nil, errors.New("missing terminal or message text")
	}
	started, status, err := s.hc.HCSend(ctx, addr, text)
	if err != nil {
		return nil, err
	}
	recovered := false
	if started != nil && !*started {
		if kErr := s.hc.HCKeys(ctx, addr, []string{"enter"}); kErr == nil {
			recovered = true
		}
	}

	parent := strings.TrimSpace(req.Parent)
	if parent == "" {
		if info, gErr := s.hc.HCGet(ctx, addr); gErr == nil && strings.TrimSpace(info.Parent) != "" {
			parent = strings.TrimSpace(info.Parent)
		}
	}
	liveChildren, ledger := s.listAndSyncChildren(ctx, parent)
	anchor := s.BuildAnchorFooter(parent, liveChildren, ledger)

	out := map[string]any{
		"ok":        true,
		"terminal":  addr,
		"status":    status,
		"recovered": recovered,
		"workers":   toWorkerSummaries(liveChildren),
	}
	if started != nil {
		out["started"] = *started
	}
	if anchor != "" {
		out["anchor"] = anchor
	}
	return out, nil
}

// CloseWorker terminates and removes a finished worker cross-platform (`kill` + `rm`) and updates the Ledger.
func (s *Service) CloseWorker(ctx context.Context, req CloseRequest) (map[string]any, error) {
	if s.hc == nil {
		return nil, errors.New("hc bridge unavailable")
	}
	addr := strings.TrimSpace(req.Terminal)
	if addr == "" {
		return nil, errors.New("missing terminal")
	}
	parent := strings.TrimSpace(req.Parent)
	if parent == "" {
		if info, gErr := s.hc.HCGet(ctx, addr); gErr == nil && strings.TrimSpace(info.Parent) != "" {
			parent = strings.TrimSpace(info.Parent)
		}
	}

	killErr := s.hc.HCKill(ctx, addr)
	rmErr := s.hc.HCRemove(ctx, addr)
	if rmErr != nil && killErr == nil {
		// Brief retry once if terminal was still transitioning to finished
		select {
		case <-time.After(180 * time.Millisecond):
		case <-ctx.Done():
		}
		rmErr = s.hc.HCRemove(ctx, addr)
	}
	if killErr != nil && rmErr != nil &&
		!strings.Contains(strings.ToLower(killErr.Error()), "not_found") &&
		!strings.Contains(strings.ToLower(rmErr.Error()), "not_found") {
		return nil, fmt.Errorf("close worker failed (kill: %v; rm: %v)", killErr, rmErr)
	}

	cfg := s.Config()
	s.ledgers.RecordWorkerClosed(parent, addr, cfg.Anchor.Enabled && cfg.Anchor.PersistLedger)
	liveChildren, ledger := s.listAndSyncChildren(ctx, parent)
	anchor := s.BuildAnchorFooter(parent, liveChildren, ledger)

	out := map[string]any{
		"ok":       true,
		"terminal": addr,
		"closed":   true,
		"workers":  toWorkerSummaries(liveChildren),
	}
	if anchor != "" {
		out["anchor"] = anchor
	}
	return out, nil
}

// Checkpoint updates durable Planner state (Goal, Constraints, Decisions, NextStep) in the Ledger.
func (s *Service) Checkpoint(ctx context.Context, req CheckpointRequest) map[string]any {
	cfg := s.Config()
	persist := cfg.Anchor.Enabled && cfg.Anchor.PersistLedger
	updated := s.ledgers.UpsertCheckpoint(req, persist)
	liveChildren, synced := s.listAndSyncChildren(ctx, req.Parent)
	if synced != nil {
		updated = *synced
	}
	anchor := s.BuildAnchorFooter(req.Parent, liveChildren, &updated)
	out := map[string]any{
		"ok":      true,
		"ledger":  updated,
		"workers": toWorkerSummaries(liveChildren),
	}
	if anchor != "" {
		out["anchor"] = anchor
	}
	return out
}

// Ledger returns a specific Planner session ledger (or all ledgers when parent is empty).
func (s *Service) Ledger(ctx context.Context, parentAddr string) (*SessionLedger, []SessionLedger) {
	clean := strings.TrimSpace(parentAddr)
	if clean != "" {
		_, ledger := s.listAndSyncChildren(ctx, clean)
		return ledger, nil
	}
	return nil, s.ledgers.List()
}

// ResetLedgers clears a specific session ledger or all ledgers when parentAddr is empty.
func (s *Service) ResetLedgers(parentAddr string) int {
	return s.ledgers.Reset(parentAddr)
}

// Status returns live role bindings, active child workers, durable ledger, and MCP endpoint.
func (s *Service) Status(ctx context.Context, parentAddr string) StatusSnapshot {
	cfg := s.Config()
	cleanParent := strings.TrimSpace(parentAddr)
	liveChildren, ledger := s.listAndSyncChildren(ctx, cleanParent)
	return StatusSnapshot{
		OK:              true,
		Parent:          cleanParent,
		Executor:        cfg.Executor,
		Reviewer:        cfg.Reviewer,
		ReviewerEnabled: cfg.ReviewerEnabled,
		Anchor:          cfg.Anchor,
		Workers:         toWorkerSummaries(liveChildren),
		Ledger:          ledger,
		LedgersTracked:  s.ledgers.Count(),
		MCPEndpoint:     "http://" + daemonAdminAddr() + "/mcp",
	}
}

// BriefText returns the concise factual recovery brief for a Planner terminal.
func (s *Service) BriefText(ctx context.Context, parentAddr string, compacted bool) string {
	cleanParent := strings.TrimSpace(parentAddr)
	liveChildren, ledger := s.listAndSyncChildren(ctx, cleanParent)
	return s.BuildBrief(cleanParent, liveChildren, ledger, compacted)
}
