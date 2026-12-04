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
}

// HookRequest captures normalized lifecycle hook inputs across agy, claude, and codex.
type HookRequest struct {
	CLI             string `json:"cli"`
	Event           string `json:"event,omitempty"`
	TerminalID      string `json:"terminal_id"`
	Source          string `json:"source,omitempty"`
	TranscriptPath  string `json:"transcript_path,omitempty"`
	InvocationNum   int    `json:"invocation_num,omitempty"`
	InitialNumSteps int    `json:"initial_num_steps,omitempty"`
}

// HookResult reports whether a concise context anchor should be injected for this hook turn.
type HookResult struct {
	Inject    bool   `json:"inject"`
	Reason    string `json:"reason,omitempty"`
	Text      string `json:"text,omitempty"`
	Compacted bool   `json:"compacted,omitempty"`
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

// WorkerSummary describes a live child worker for status & context brief outputs.
type WorkerSummary struct {
	Address string `json:"address"`
	Name    string `json:"name,omitempty"`
	Role    string `json:"role,omitempty"`
	Status  string `json:"status,omitempty"`
	Cwd     string `json:"cwd,omitempty"`
}

// StatusSnapshot reports live collaboration roles, active children, and anchor stats.
type StatusSnapshot struct {
	OK              bool            `json:"ok"`
	Parent          string          `json:"parent,omitempty"`
	Executor        RoleBinding     `json:"executor"`
	Reviewer        RoleBinding     `json:"reviewer"`
	ReviewerEnabled bool            `json:"reviewer_enabled"`
	Anchor          AnchorConfig    `json:"anchor"`
	Workers         []WorkerSummary `json:"workers"`
	AnchorsTracked  int             `json:"anchors_tracked"`
}

type anchorState struct {
	LastTurn            int
	LastSteps           int
	LastTranscriptBytes int64
	MaxTranscriptBytes  int64
	LastInjectAt        time.Time
	LastChildrenSig     string
	InjectCount         int
	TurnCounter         int
}

// Service manages live collaboration config, role-resolved spawns, compact reads,
// and throttled non-intrusive context anchoring for long-running Planner sessions.
type Service struct {
	stateDir  string
	daemonExe string
	hc        HCBridge

	mu      sync.Mutex
	cfg     Config
	anchors map[string]*anchorState
	nowFn   func() time.Time
}

// NewService constructs a collaboration service backed by HCBridge.
func NewService(stateDir string, hc HCBridge, daemonExe string) *Service {
	return &Service{
		stateDir:  stateDir,
		daemonExe: strings.TrimSpace(daemonExe),
		hc:        hc,
		cfg:       LoadConfig(stateDir),
		anchors:   make(map[string]*anchorState),
		nowFn:     time.Now,
	}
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
// Normal single-agent sessions and sub-agents return false unless they actively own sub-agents
// or were explicitly launched in Planner mode.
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

func cleanupCmdHint() string {
	if runtime.GOOS == "windows" {
		return "hc kill <name>; hc rm <name>"
	}
	return "hc kill <name> && hc rm <name>"
}

// BuildBrief generates a concise (~80-100 token) factual anchor reflecting live roles & active workers.
func (s *Service) BuildBrief(termAddr string, children []hcreview.TerminalInfo, compacted bool) string {
	cfg := s.Config()
	return buildBriefWithConfig(cfg, termAddr, children, compacted, s.daemonExe)
}

func buildBriefWithConfig(cfg Config, termAddr string, children []hcreview.TerminalInfo, compacted bool, daemonExe string) string {
	header := "[Herdr Planner Context]"
	if compacted {
		header = "[Herdr Planner Post-Compaction Anchor]"
	}

	revStatus := "OFF"
	if cfg.ReviewerEnabled {
		revStatus = "auto-gate ON"
	}
	pd := daemonInvocationHint(daemonExe)

	var parts []string
	if strings.TrimSpace(termAddr) != "" {
		parts = append(parts, fmt.Sprintf("%s Terminal %s | Role: Planner (delegate code edits/tests to executor; read-only diff audits to reviewer).", header, termAddr))
	} else {
		parts = append(parts, fmt.Sprintf("%s Role: Planner (delegate code edits/tests to executor; read-only diff audits to reviewer).", header))
	}
	parts = append(parts, fmt.Sprintf("Live roles: executor=%s, reviewer=%s (%s).",
		formatRoleDesc(cfg.Executor), formatRoleDesc(cfg.Reviewer), revStatus))

	if len(children) > 0 {
		wItems := make([]string, 0, len(children))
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
			wItems = append(wItems, fmt.Sprintf("%s:%s", name, st))
		}
		parts = append(parts, "Active workers: "+strings.Join(wItems, ", ")+".")
	}

	parts = append(parts, fmt.Sprintf(
		`Commands: spawn executor %s collab spawn executor --name <slug> "<1-line task>" | spawn reviewer %s collab spawn reviewer --name <slug> "<1-line task>" | wait hc wait --children any --timeout 300 | read %s collab read <name> | cleanup %s. Do not instruct sandboxed workers to run hc send.`,
		pd, pd, pd, cleanupCmdHint(),
	))
	return strings.Join(parts, " ")
}

func collectLiveChildren(terms []hcreview.TerminalInfo, parentAddr string) ([]hcreview.TerminalInfo, string) {
	if parentAddr == "" {
		return nil, ""
	}
	var kids []hcreview.TerminalInfo
	sigs := make([]string, 0)
	for _, t := range terms {
		if t.State == "live" && strings.TrimSpace(t.Parent) == parentAddr {
			kids = append(kids, t)
			st := hcreview.ExtractStatusState(t.Status)
			sigs = append(sigs, t.Address+":"+t.Name+":"+st)
		}
	}
	sort.Slice(kids, func(i, j int) bool { return kids[i].Address < kids[j].Address })
	sort.Strings(sigs)
	return kids, strings.Join(sigs, "|")
}

// EvaluateHook decides whether to emit a lightweight context anchor for an interactive CLI turn.
// Normal terminals, sub-agents, mid-tool-loop invocations, and short sessions return Inject=false.
func (s *Service) EvaluateHook(ctx context.Context, req HookRequest) HookResult {
	s.mu.Lock()
	cfg := s.cfg
	nowFn := s.nowFn
	s.mu.Unlock()

	if !cfg.Anchor.Enabled {
		return HookResult{Inject: false, Reason: "anchor_disabled"}
	}
	termID := strings.TrimSpace(req.TerminalID)
	if termID == "" {
		return HookResult{Inject: false, Reason: "missing_hc_terminal_id"}
	}
	cli := hcreview.NormalizeCLIKey(req.CLI)
	if cli == "antigravity" && req.InvocationNum > 1 {
		return HookResult{Inject: false, Reason: "mid_tool_loop"}
	}
	if s.hc == nil {
		return HookResult{Inject: false, Reason: "hc_unavailable"}
	}

	term, err := s.hc.HCGet(ctx, termID)
	if err != nil {
		return HookResult{Inject: false, Reason: "terminal_lookup_failed"}
	}
	allTerms, listErr := s.hc.HCList(ctx, false)
	var liveChildren []hcreview.TerminalInfo
	var childrenSig string
	if listErr == nil {
		liveChildren, childrenSig = collectLiveChildren(allTerms, termID)
	}
	if !IsPlannerTerminal(term, len(liveChildren) > 0) {
		return HookResult{Inject: false, Reason: "not_planner_terminal"}
	}

	var transcriptBytes int64
	if tp := strings.TrimSpace(req.TranscriptPath); tp != "" {
		if fi, sErr := os.Stat(tp); sErr == nil {
			transcriptBytes = fi.Size()
		}
	}

	now := nowFn()
	s.mu.Lock()
	st := s.anchors[termID]
	if st == nil {
		st = &anchorState{}
		s.anchors[termID] = st
	}

	compacted := strings.EqualFold(strings.TrimSpace(req.Source), "compact")
	if !compacted && transcriptBytes > 0 && st.MaxTranscriptBytes >= 16384 &&
		transcriptBytes < int64(float64(st.MaxTranscriptBytes)*0.65) {
		compacted = true
	}
	if compacted && transcriptBytes > 0 {
		// Reset baseline after compaction so subsequent compactions can still be detected.
		st.MaxTranscriptBytes = transcriptBytes
	} else if transcriptBytes > st.MaxTranscriptBytes {
		st.MaxTranscriptBytes = transcriptBytes
	}
	st.LastTranscriptBytes = transcriptBytes

	if strings.EqualFold(req.Event, "UserPromptSubmit") || (cli == "antigravity" && req.InvocationNum <= 1) {
		st.TurnCounter++
	}
	effTurns := max(term.Turn, st.TurnCounter)

	// Short-context silence gate: do not inject when context is still fresh and no workers exist.
	if !compacted && len(liveChildren) == 0 {
		if req.InitialNumSteps > 0 {
			if req.InitialNumSteps < cfg.Anchor.MinSteps {
				s.mu.Unlock()
				return HookResult{Inject: false, Reason: "short_context_steps"}
			}
		} else if effTurns < cfg.Anchor.MinTurns && transcriptBytes < 45*1024 {
			s.mu.Unlock()
			return HookResult{Inject: false, Reason: "short_context_turns"}
		}
	}

	shouldInject := false
	reason := "throttled"
	cooldown := time.Duration(cfg.Anchor.CooldownSec) * time.Second

	if compacted && cfg.Anchor.CompactAnchor {
		shouldInject = true
		reason = "compacted"
	} else if st.LastInjectAt.IsZero() || now.Sub(st.LastInjectAt) >= cooldown {
		if len(liveChildren) > 0 && childrenSig != st.LastChildrenSig {
			shouldInject = true
			reason = "children_changed"
		} else if req.InitialNumSteps > 0 {
			if st.InjectCount == 0 || req.InitialNumSteps-st.LastSteps >= cfg.Anchor.StepStride {
				shouldInject = true
				reason = "step_stride"
			}
		} else if st.InjectCount == 0 || effTurns-st.LastTurn >= cfg.Anchor.TurnStride {
			shouldInject = true
			reason = "turn_stride"
		}
	} else {
		reason = "cooldown"
	}

	if !shouldInject {
		s.mu.Unlock()
		return HookResult{Inject: false, Reason: reason}
	}

	st.LastTurn = effTurns
	st.LastSteps = req.InitialNumSteps
	st.LastInjectAt = now
	st.LastChildrenSig = childrenSig
	st.InjectCount++
	s.mu.Unlock()

	brief := buildBriefWithConfig(cfg, termID, liveChildren, compacted, s.daemonExe)
	return HookResult{
		Inject:    true,
		Reason:    reason,
		Text:      brief,
		Compacted: compacted,
	}
}

// FormatHookOutput formats an anchor string into the exact JSON payload expected by agy, claude, or codex.
func FormatHookOutput(cli, event, text string) map[string]any {
	if strings.TrimSpace(text) == "" {
		return map[string]any{}
	}
	normCLI := hcreview.NormalizeCLIKey(cli)
	switch normCLI {
	case "antigravity":
		return map[string]any{
			"injectSteps": []map[string]any{
				{
					"systemMessage": map[string]any{
						"systemMessage": text,
					},
				},
			},
		}
	case "claude", "codex":
		ev := strings.TrimSpace(event)
		if ev == "" {
			ev = "UserPromptSubmit"
		}
		return map[string]any{
			"hookSpecificOutput": map[string]any{
				"hookEventName":     ev,
				"additionalContext": text,
			},
		}
	default:
		return map[string]any{}
	}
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
// long/multiline prompts to a temp spec file, and applying Herdr's active display theme.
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

	out := map[string]any{
		"ok":       true,
		"name":     workerName,
		"address":  addr,
		"role":     role,
		"cli":      binding.CLI,
		"model":    binding.Model,
		"terminal": res,
	}
	if specPath != "" {
		out["spec_file"] = specPath
	}
	return out, nil
}

// ReadCompact returns ANSI-stripped, bounded terminal output to minimize Planner context bloat.
func (s *Service) ReadCompact(ctx context.Context, addr string, lines int) (string, error) {
	if s.hc == nil {
		return "", errors.New("hc bridge unavailable")
	}
	if lines <= 0 {
		lines = 60
	}
	raw, err := s.hc.HCRead(ctx, addr, lines)
	if err != nil {
		return "", err
	}
	return hcreview.CompactScreen(raw, lines, 4200), nil
}

// Status returns live role bindings, active child workers, and anchor tracking count.
func (s *Service) Status(ctx context.Context, parentAddr string) StatusSnapshot {
	cfg := s.Config()
	snap := StatusSnapshot{
		OK:              true,
		Parent:          strings.TrimSpace(parentAddr),
		Executor:        cfg.Executor,
		Reviewer:        cfg.Reviewer,
		ReviewerEnabled: cfg.ReviewerEnabled,
		Anchor:          cfg.Anchor,
		Workers:         []WorkerSummary{},
	}

	s.mu.Lock()
	snap.AnchorsTracked = len(s.anchors)
	s.mu.Unlock()

	if s.hc != nil {
		if terms, err := s.hc.HCList(ctx, false); err == nil {
			for _, t := range terms {
				if t.State != "live" {
					continue
				}
				if snap.Parent != "" {
					if strings.TrimSpace(t.Parent) != snap.Parent {
						continue
					}
				} else {
					role := strings.ToLower(strings.TrimSpace(t.Labels["role"]))
					tpl := strings.ToLower(strings.TrimSpace(t.Template))
					if t.Parent == "" && role != "executor" && role != "reviewer" && tpl != "executor" && tpl != "reviewer" {
						continue
					}
				}
				role := t.Labels["role"]
				if role == "" {
					role = t.Template
				}
				snap.Workers = append(snap.Workers, WorkerSummary{
					Address: t.Address,
					Name:    t.Name,
					Role:    role,
					Status:  hcreview.ExtractStatusState(t.Status),
					Cwd:     t.Cwd,
				})
			}
		}
	}
	return snap
}

// BriefText returns the concise factual context brief for a Planner terminal.
func (s *Service) BriefText(ctx context.Context, parentAddr string, compacted bool) string {
	var children []hcreview.TerminalInfo
	if s.hc != nil && strings.TrimSpace(parentAddr) != "" {
		if terms, err := s.hc.HCList(ctx, false); err == nil {
			children, _ = collectLiveChildren(terms, strings.TrimSpace(parentAddr))
		}
	}
	return s.BuildBrief(strings.TrimSpace(parentAddr), children, compacted)
}
