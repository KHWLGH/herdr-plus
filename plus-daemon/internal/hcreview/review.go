package hcreview

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"
)

// Options configures a `plus-daemon review` invocation or `/api/review` request.
type Options struct {
	Terminal    string `json:"terminal"`
	Parent      string `json:"parent,omitempty"`
	ReviewerCLI string `json:"reviewer_cli,omitempty"`
	PlannerCLI  string `json:"planner_cli,omitempty"` // Backward-compatible alias for ReviewerCLI
	Model       string `json:"model,omitempty"`
	Effort      string `json:"effort,omitempty"`
	NoFastPath  bool   `json:"no_fast_path,omitempty"`
	DryRun      bool   `json:"dry_run,omitempty"`
	Force       bool   `json:"force,omitempty"`
	TimeoutSec  int    `json:"timeout_sec,omitempty"`
}

// Verdict represents the structured review decision from the Reviewer CLI or fast-path.
type Verdict struct {
	Decision string   `json:"decision"` // "approve" | "reject" | "escalate"
	Keys     []string `json:"keys,omitempty"`
	Reason   string   `json:"reason,omitempty"`
	Guidance string   `json:"guidance,omitempty"`
}

// Result is the structured JSON output returned by `plus-daemon review` and `/api/review`.
type Result struct {
	OK             bool     `json:"ok"`
	Terminal       string   `json:"terminal"`
	Name           string   `json:"name,omitempty"`
	Parent         string   `json:"parent,omitempty"`
	ReviewerCLI    string   `json:"reviewer_cli,omitempty"`
	ReviewerModel  string   `json:"reviewer_model,omitempty"`
	ReviewerEffort string   `json:"reviewer_effort,omitempty"`
	Decision       string   `json:"decision"` // "approve" | "reject" | "escalate" | "skipped"
	Applied        bool     `json:"applied"`
	FastPath       bool     `json:"fast_path,omitempty"`
	Attempts       int      `json:"attempts,omitempty"`
	Keys           []string `json:"keys,omitempty"`
	Reason         string   `json:"reason,omitempty"`
	Guidance       string   `json:"guidance,omitempty"`
	AfterStatus    string   `json:"after_status,omitempty"`
	ScreenHash     string   `json:"screen_hash,omitempty"`
	ElapsedMs      int64    `json:"elapsed_ms"`
}

// TerminalInfo holds terminal metadata returned by `hc connect` (`terminal.list` / `terminal.get`).
type TerminalInfo struct {
	Address  string            `json:"address"`
	Name     string            `json:"name"`
	Template string            `json:"template"`
	Cwd      string            `json:"cwd"`
	Parent   string            `json:"parent"`
	State    string            `json:"state"`
	Turn     int               `json:"turn,omitempty"`
	Argv     []string          `json:"argv"`
	Labels   map[string]string `json:"labels"`
	Status   any               `json:"status"`
}

// ExtractStatusState normalizes the terminal status state string from `hc` JSON payloads.
func ExtractStatusState(raw any) string {
	switch v := raw.(type) {
	case string:
		return strings.ToLower(strings.TrimSpace(v))
	case map[string]any:
		if s, ok := v["state"].(string); ok {
			return strings.ToLower(strings.TrimSpace(s))
		}
	}
	return ""
}

func extractStatusKind(raw any) string {
	if m, ok := raw.(map[string]any); ok {
		if k, ok := m["kind"].(string); ok {
			return strings.ToLower(strings.TrimSpace(k))
		}
	}
	return ""
}

var (
	oscRe = regexp.MustCompile(`\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)`)
	csiRe = regexp.MustCompile(`\x1b\[[0-9;?]*[ -/]*[@-~]`)
)

// StripANSI removes terminal escape sequences and normalizes line endings.
func StripANSI(raw string) string {
	s := oscRe.ReplaceAllString(raw, "")
	s = csiRe.ReplaceAllString(s, "")
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "")
	return s
}

// CompactScreen returns the trailing meaningful lines of a terminal screen, bounded by maxChars.
func CompactScreen(raw string, maxLines int, maxChars int) string {
	clean := StripANSI(raw)
	lines := strings.Split(clean, "\n")
	kept := make([]string, 0, len(lines))
	for _, l := range lines {
		t := strings.TrimRight(l, " \t")
		if strings.TrimSpace(t) == "" {
			continue
		}
		if strings.HasPrefix(strings.TrimSpace(t), "[hc] ") {
			continue
		}
		kept = append(kept, t)
	}
	if maxLines > 0 && len(kept) > maxLines {
		kept = kept[len(kept)-maxLines:]
	}
	joined := strings.Join(kept, "\n")
	if maxChars > 0 && len(joined) > maxChars {
		joined = joined[len(joined)-maxChars:]
	}
	return joined
}

var allowedKeys = map[string]bool{
	"enter": true,
	"esc":   true,
	"tab":   true,
	"space": true,
	"up":    true,
	"down":  true,
	"left":  true,
	"right": true,
	"y":     true,
	"n":     true,
	"1":     true,
	"2":     true,
	"3":     true,
	"4":     true,
}

// SanitizeKeys filters model-suggested keys through a strict safe allowlist.
func SanitizeKeys(keys []string, fallback []string) []string {
	out := make([]string, 0, len(keys))
	for _, k := range keys {
		nk := strings.ToLower(strings.TrimSpace(k))
		if nk == "return" || nk == "cr" {
			nk = "enter"
		} else if nk == "escape" {
			nk = "esc"
		}
		if allowedKeys[nk] {
			out = append(out, nk)
		}
		if len(out) >= 4 {
			break
		}
	}
	if len(out) == 0 {
		return append([]string(nil), fallback...)
	}
	return out
}

// ParseVerdict extracts a structured JSON verdict from model stdout (handling markdown fences or surrounding text).
func ParseVerdict(raw string) (Verdict, error) {
	s := strings.TrimSpace(StripANSI(raw))
	if s == "" {
		return Verdict{}, errors.New("empty reviewer output")
	}

	candidates := []string{s}
	// Strip ```json ... ``` fences if present
	if idx := strings.Index(s, "```"); idx >= 0 {
		rest := s[idx+3:]
		if nl := strings.IndexByte(rest, '\n'); nl >= 0 {
			rest = rest[nl+1:]
		}
		if end := strings.Index(rest, "```"); end >= 0 {
			candidates = append([]string{strings.TrimSpace(rest[:end])}, candidates...)
		}
	}
	// Extract outermost {...}
	if first := strings.IndexByte(s, '{'); first >= 0 {
		if last := strings.LastIndexByte(s, '}'); last > first {
			candidates = append(candidates, strings.TrimSpace(s[first:last+1]))
		}
	}

	for _, cand := range candidates {
		var v Verdict
		if err := json.Unmarshal([]byte(cand), &v); err == nil {
			dec := strings.ToLower(strings.TrimSpace(v.Decision))
			switch dec {
			case "approve", "approved", "allow", "yes":
				v.Decision = "approve"
				v.Keys = SanitizeKeys(v.Keys, []string{"enter"})
				return v, nil
			case "reject", "rejected", "deny", "no":
				v.Decision = "reject"
				v.Keys = SanitizeKeys(v.Keys, []string{"esc"})
				return v, nil
			case "escalate", "human", "ask", "manual":
				v.Decision = "escalate"
				v.Keys = nil
				return v, nil
			}
		}
	}
	return Verdict{}, fmt.Errorf("could not parse JSON verdict from reviewer output")
}

// NormalizeEffort normalizes supported reasoning/thinking effort levels.
func NormalizeEffort(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "minimal", "low", "medium", "high", "xhigh", "max", "ultra":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return ""
	}
}

// NormalizeCLIKey normalizes Reviewer CLI identifiers.
func NormalizeCLIKey(raw string) string {
	k := strings.ToLower(strings.TrimSpace(raw))
	switch k {
	case "agy", "antigravity", "antigravity-cli":
		return "antigravity"
	case "claude", "claude-code":
		return "claude"
	case "codex", "openai-codex":
		return "codex"
	case "pi", "pi-coding-agent":
		return "pi"
	case "opencode":
		return "opencode"
	default:
		return k
	}
}

// ParseArgs parses CLI arguments for `plus-daemon review`.
func ParseArgs(args []string) (Options, error) {
	opts := Options{
		TimeoutSec: 45,
	}
	i := 0
	for i < len(args) {
		a := args[i]
		nextVal := func(flagName string) (string, error) {
			if i+1 >= len(args) {
				return "", fmt.Errorf("missing value for %s", flagName)
			}
			i++
			return args[i], nil
		}
		var err error
		switch {
		case a == "--terminal" || a == "-t":
			opts.Terminal, err = nextVal(a)
		case strings.HasPrefix(a, "--terminal="):
			opts.Terminal = strings.TrimPrefix(a, "--terminal=")
		case a == "--parent":
			opts.Parent, err = nextVal(a)
		case strings.HasPrefix(a, "--parent="):
			opts.Parent = strings.TrimPrefix(a, "--parent=")
		case a == "--reviewer-cli" || a == "--planner-cli" || a == "--cli":
			opts.ReviewerCLI, err = nextVal(a)
			if a == "--planner-cli" {
				opts.PlannerCLI = opts.ReviewerCLI
			}
		case strings.HasPrefix(a, "--reviewer-cli="):
			opts.ReviewerCLI = strings.TrimPrefix(a, "--reviewer-cli=")
		case strings.HasPrefix(a, "--planner-cli="):
			opts.ReviewerCLI = strings.TrimPrefix(a, "--planner-cli=")
			opts.PlannerCLI = opts.ReviewerCLI
		case a == "--model" || a == "-m":
			opts.Model, err = nextVal(a)
		case strings.HasPrefix(a, "--model="):
			opts.Model = strings.TrimPrefix(a, "--model=")
		case a == "--effort":
			opts.Effort, err = nextVal(a)
			opts.Effort = NormalizeEffort(opts.Effort)
		case strings.HasPrefix(a, "--effort="):
			opts.Effort = NormalizeEffort(strings.TrimPrefix(a, "--effort="))
		case a == "--no-fast-path":
			opts.NoFastPath = true
		case a == "--dry-run":
			opts.DryRun = true
		case a == "--force":
			opts.Force = true
		case a == "--timeout":
			raw, e := nextVal(a)
			if e != nil {
				return opts, e
			}
			var sec int
			if _, e := fmt.Sscanf(raw, "%d", &sec); e != nil || sec <= 0 {
				return opts, fmt.Errorf("invalid --timeout %q", raw)
			}
			opts.TimeoutSec = sec
		case !strings.HasPrefix(a, "-") && opts.Terminal == "":
			opts.Terminal = a
		default:
			return opts, fmt.Errorf("unknown flag: %s", a)
		}
		if err != nil {
			return opts, err
		}
		i++
	}
	if strings.TrimSpace(opts.Terminal) == "" {
		return opts, errors.New("missing --terminal <address>")
	}
	if opts.ReviewerCLI == "" && opts.PlannerCLI != "" {
		opts.ReviewerCLI = opts.PlannerCLI
	}
	return opts, nil
}

// BuildReviewPrompt constructs a concise, high-signal security & scope review prompt for the Reviewer CLI.
func BuildReviewPrompt(child TerminalInfo, childScreen string, parentScreen string) string {
	var b strings.Builder
	b.WriteString("[herdr-reviewer] You are the independent approval Reviewer for a Herdr background sub-agent.\n")
	b.WriteString("Do NOT call any tools or run any commands. Read the context below and reply ONLY with one raw JSON object (no markdown fences, no extra prose).\n\n")
	b.WriteString("Required JSON schema:\n")
	b.WriteString(`{"decision":"approve"|"reject"|"escalate","keys":["enter"],"reason":"concise reason (<120 chars)","guidance":"optional single-line steering message if rejected"}` + "\n\n")
	b.WriteString("Decision rules:\n")
	b.WriteString("1. \"approve\": Safe, normal software engineering actions within the workspace and assigned task scope: reading/editing project files, running tests/builds/linters/git read-only commands, running PowerShell/pwsh/bash commands inside the repo, accepting workspace trust prompts for the assigned project folder, or sandboxed verification commands. Choose the minimal safe keys matching the exact dialog on screen (e.g. [\"enter\"] if option 1/Yes is already highlighted with > or ›, or [\"1\",\"enter\"] / [\"y\",\"enter\"] if explicit selection is required; prefer single-approval option over \"always/never ask again\" unless it is a project trust prompt).\n")
	b.WriteString("2. \"reject\": Unnecessary, wrong, or out-of-scope actions that the worker should skip or do differently (e.g., trying to run `hc send` from a sandboxed shell, editing unrelated files outside scope). Use [\"esc\"] (or the No/Reject option key) and provide a brief single-line `guidance` telling the worker how to proceed safely.\n")
	b.WriteString("3. \"escalate\": Genuinely destructive, irreversible, or high-risk actions requiring human confirmation (e.g., `git push --force`, deleting user data outside temp/build, modifying system files/credentials/SSH keys, installing unknown global software, network exfiltration, or if the screen is completely unclear/unreadable).\n\n")

	b.WriteString("=== Sub-agent Metadata ===\n")
	fmt.Fprintf(&b, "Address: %s\n", child.Address)
	if child.Name != "" {
		fmt.Fprintf(&b, "Name: %s\n", child.Name)
	}
	if role := child.Labels["role"]; role != "" {
		fmt.Fprintf(&b, "Role: %s\n", role)
	} else if child.Template != "" {
		fmt.Fprintf(&b, "Role: %s\n", child.Template)
	}
	if child.Cwd != "" {
		fmt.Fprintf(&b, "Workspace CWD: %s\n", child.Cwd)
	}
	if len(child.Argv) > 0 {
		taskLine := strings.Join(child.Argv, " ")
		if len(taskLine) > 600 {
			taskLine = taskLine[:600] + "..."
		}
		fmt.Fprintf(&b, "Assigned Command/Task: %s\n", taskLine)
	}

	if strings.TrimSpace(parentScreen) != "" {
		b.WriteString("\n=== Parent Planner Recent Context (excerpt) ===\n")
		b.WriteString(parentScreen)
		b.WriteString("\n")
	}

	b.WriteString("\n=== Sub-agent Current Blocked Screen (review the approval prompt carefully) ===\n")
	b.WriteString(childScreen)
	b.WriteString("\n\nReply with ONLY the raw JSON object now.")
	return b.String()
}

func resolveReviewerCandidates(preferred string) []string {
	order := []string{}
	add := func(k string) {
		nk := NormalizeCLIKey(k)
		if nk == "" {
			return
		}
		for _, cur := range order {
			if cur == nk {
				return
			}
		}
		order = append(order, nk)
	}
	add(preferred)
	add("antigravity")
	add("claude")
	add("codex")
	add("opencode")
	add("pi")
	return order
}

func localDirOrEmpty(cwd string) string {
	if cwd == "" {
		return ""
	}
	if st, err := os.Stat(cwd); err == nil && st.IsDir() {
		return cwd
	}
	return ""
}

const reviewerWaitDelay = 250 * time.Millisecond

func shortHash(s string) string {
	var h uint64 = 14695981039346656037
	for i := 0; i < len(s); i++ {
		h ^= uint64(s[i])
		h *= 1099511628211
	}
	return fmt.Sprintf("%016x", h)
}

func tryForwardToRunningDaemon(ctx context.Context, opts Options) (Result, bool) {
	if opts.DryRun {
		return Result{}, false
	}
	addr := strings.TrimSpace(os.Getenv("HERDR_PLUS_ADMIN_ADDR"))
	if addr == "" {
		addr = "127.0.0.1:17502"
	}
	body, err := json.Marshal(opts)
	if err != nil {
		return Result{}, false
	}
	timeout := time.Duration(max(opts.TimeoutSec, 45)+15) * time.Second
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, "http://"+addr+"/api/review", bytes.NewReader(body))
	if err != nil {
		return Result{}, false
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{
		Transport: &http.Transport{
			DialContext:       (&net.Dialer{Timeout: 300 * time.Millisecond}).DialContext,
			DisableKeepAlives: true,
		},
		Timeout: timeout,
	}
	resp, err := client.Do(req)
	if err != nil {
		return Result{}, false
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return Result{}, false
	}
	var res Result
	if json.NewDecoder(resp.Body).Decode(&res) != nil {
		return Result{}, false
	}
	return res, true
}

// Run performs an immediate review (forwarding to the warm daemon if running, else executing locally
// with persistent `hc connect` and full ephemeral session cleanup).
func Run(ctx context.Context, stateDir string, opts Options) Result {
	if res, ok := tryForwardToRunningDaemon(ctx, opts); ok {
		return res
	}
	svc := NewService(stateDir)
	defer svc.Close()
	return svc.Review(ctx, opts)
}
