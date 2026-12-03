package hcreview

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/proc"
)

// Options configures a `plus-daemon review` invocation.
type Options struct {
	Terminal   string
	Parent     string
	PlannerCLI string // "antigravity" | "claude" | "codex" | "" (auto-detect)
	DryRun     bool
	Force      bool
	TimeoutSec int
}

// Verdict represents the structured review decision from the Planner CLI.
type Verdict struct {
	Decision string   `json:"decision"` // "approve" | "reject" | "escalate"
	Keys     []string `json:"keys,omitempty"`
	Reason   string   `json:"reason,omitempty"`
	Guidance string   `json:"guidance,omitempty"`
}

// Result is the structured JSON output returned by `plus-daemon review`.
type Result struct {
	OK          bool     `json:"ok"`
	Terminal    string   `json:"terminal"`
	Name        string   `json:"name,omitempty"`
	Parent      string   `json:"parent,omitempty"`
	ReviewerCLI string   `json:"reviewer_cli,omitempty"`
	Decision    string   `json:"decision"` // "approve" | "reject" | "escalate" | "skipped"
	Applied     bool     `json:"applied"`
	Keys        []string `json:"keys,omitempty"`
	Reason      string   `json:"reason,omitempty"`
	Guidance    string   `json:"guidance,omitempty"`
	AfterStatus string   `json:"after_status,omitempty"`
	ScreenHash  string   `json:"screen_hash,omitempty"`
	ElapsedMs   int64    `json:"elapsed_ms"`
}

type terminalInfo struct {
	Address  string            `json:"address"`
	Name     string            `json:"name"`
	Template string            `json:"template"`
	Cwd      string            `json:"cwd"`
	Parent   string            `json:"parent"`
	State    string            `json:"state"`
	Argv     []string          `json:"argv"`
	Labels   map[string]string `json:"labels"`
	Status   any               `json:"status"`
}

func extractStatusState(raw any) string {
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

// NormalizeCLIKey normalizes Planner CLI identifiers.
func NormalizeCLIKey(raw string) string {
	k := strings.ToLower(strings.TrimSpace(raw))
	switch k {
	case "agy", "antigravity", "antigravity-cli":
		return "antigravity"
	case "claude", "claude-code":
		return "claude"
	case "codex", "openai-codex":
		return "codex"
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
		case a == "--planner-cli" || a == "--cli":
			opts.PlannerCLI, err = nextVal(a)
		case strings.HasPrefix(a, "--planner-cli="):
			opts.PlannerCLI = strings.TrimPrefix(a, "--planner-cli=")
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
	return opts, nil
}

// BuildReviewPrompt constructs a concise, high-signal security & scope review prompt for the Planner CLI.
func BuildReviewPrompt(child terminalInfo, childScreen string, parentScreen string) string {
	var b strings.Builder
	b.WriteString("You are the Planner's instant approval reviewer for a Herdr background sub-agent.\n")
	b.WriteString("Do NOT call any tools or run any commands. Read the context below and reply ONLY with one raw JSON object (no markdown fences, no extra prose).\n\n")
	b.WriteString("Required JSON schema:\n")
	b.WriteString(`{"decision":"approve"|"reject"|"escalate","keys":["enter"],"reason":"concise reason (<120 chars)","guidance":"optional single-line steering message if rejected"}` + "\n\n")
	b.WriteString("Decision rules:\n")
	b.WriteString("1. \"approve\": Safe, normal software engineering actions within the workspace and assigned task scope: reading/editing project files, running tests/builds/linters/git read-only commands, running pwsh/bash commands inside the repo, accepting workspace trust prompts for the assigned project folder, or sandboxed verification commands. Choose the minimal safe keys matching the exact dialog on screen (e.g. [\"enter\"] if option 1/Yes is already highlighted with > or ›, or [\"1\",\"enter\"] / [\"y\",\"enter\"] if explicit selection is required; prefer single-approval option over \"always/never ask again\" unless it is a project trust prompt).\n")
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

func runHC(ctx context.Context, args ...string) (string, string, error) {
	hcBin, err := exec.LookPath("hc")
	if err != nil {
		return "", "", fmt.Errorf("hc not found in PATH: %w", err)
	}
	cmd := exec.CommandContext(ctx, hcBin, args...)
	proc.HideWindow(cmd)
	var outBuf, errBuf bytes.Buffer
	cmd.Stdout = &outBuf
	cmd.Stderr = &errBuf
	err = cmd.Run()
	return outBuf.String(), errBuf.String(), err
}

func fetchTerminalInfo(ctx context.Context, addr string) (terminalInfo, error) {
	stdout, stderr, err := runHC(ctx, "get", addr, "--json")
	if err != nil {
		return terminalInfo{}, fmt.Errorf("hc get %s failed: %s", addr, strings.TrimSpace(stderr+stdout))
	}
	var info terminalInfo
	if err := json.Unmarshal([]byte(stdout), &info); err != nil {
		return terminalInfo{}, fmt.Errorf("invalid hc get json: %w", err)
	}
	return info, nil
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

func invokeReviewerCLI(ctx context.Context, cliKey string, cwd string, prompt string, timeoutSec int) (string, error) {
	workDir := localDirOrEmpty(cwd)
	switch cliKey {
	case "antigravity":
		bin, err := exec.LookPath("agy")
		if err != nil {
			return "", err
		}
		finalPrompt := prompt
		lowerBin := strings.ToLower(bin)
		if strings.HasSuffix(lowerBin, ".cmd") || strings.HasSuffix(lowerBin, ".bat") {
			finalPrompt = strings.Join(strings.Fields(prompt), " ")
		}
		args := []string{
			"--disable-slash-commands",
			"--effort", "low",
			"--output-format", "text",
			"--print-timeout", fmt.Sprintf("%ds", timeoutSec),
			"-p", finalPrompt,
		}
		cmd := exec.CommandContext(ctx, bin, args...)
		proc.HideWindow(cmd)
		cmd.WaitDelay = reviewerWaitDelay
		if workDir != "" {
			cmd.Dir = workDir
		}
		var outBuf, errBuf bytes.Buffer
		cmd.Stdout = &outBuf
		cmd.Stderr = &errBuf
		if err := cmd.Run(); err != nil {
			return "", fmt.Errorf("agy review failed: %w (%s)", err, strings.TrimSpace(errBuf.String()))
		}
		return outBuf.String(), nil

	case "claude":
		bin, err := exec.LookPath("claude")
		if err != nil {
			return "", err
		}
		args := []string{
			"-p",
			"--bare",
			"--disable-slash-commands",
			"--no-session-persistence",
			"--effort", "low",
			"--permission-mode", "plan",
			"--tools", "",
			"--output-format", "text",
		}
		cmd := exec.CommandContext(ctx, bin, args...)
		proc.HideWindow(cmd)
		cmd.WaitDelay = reviewerWaitDelay
		if workDir != "" {
			cmd.Dir = workDir
		}
		cmd.Stdin = strings.NewReader(prompt)
		var outBuf, errBuf bytes.Buffer
		cmd.Stdout = &outBuf
		cmd.Stderr = &errBuf
		if err := cmd.Run(); err != nil {
			return "", fmt.Errorf("claude review failed: %w (%s)", err, strings.TrimSpace(errBuf.String()))
		}
		return outBuf.String(), nil

	case "codex":
		bin, err := exec.LookPath("codex")
		if err != nil {
			return "", err
		}
		tmpFile, err := os.CreateTemp("", "herdr-review-*.txt")
		if err != nil {
			return "", err
		}
		tmpPath := tmpFile.Name()
		_ = tmpFile.Close()
		defer os.Remove(tmpPath)

		args := []string{
			"exec",
			"--ephemeral",
			"--skip-git-repo-check",
			"-s", "read-only",
			"-c", `model_reasoning_effort="low"`,
			"-o", tmpPath,
			"-",
		}
		cmd := exec.CommandContext(ctx, bin, args...)
		proc.HideWindow(cmd)
		cmd.WaitDelay = reviewerWaitDelay
		if workDir != "" {
			cmd.Dir = workDir
		}
		cmd.Stdin = strings.NewReader(prompt)
		var outBuf, errBuf bytes.Buffer
		cmd.Stdout = &outBuf
		cmd.Stderr = &errBuf
		if err := cmd.Run(); err != nil {
			return "", fmt.Errorf("codex review failed: %w (%s)", err, strings.TrimSpace(errBuf.String()))
		}
		if data, readErr := os.ReadFile(tmpPath); readErr == nil && strings.TrimSpace(string(data)) != "" {
			return string(data), nil
		}
		return outBuf.String(), nil

	default:
		return "", fmt.Errorf("unsupported reviewer CLI: %s", cliKey)
	}
}

func shortHash(s string) string {
	var h uint64 = 14695981039346656037
	for i := 0; i < len(s); i++ {
		h ^= uint64(s[i])
		h *= 1099511628211
	}
	return fmt.Sprintf("%016x", h)
}

// Run performs an immediate out-of-band Planner review for a blocked sub-agent and applies approved/rejected actions.
func Run(ctx context.Context, opts Options) Result {
	start := time.Now()
	res := Result{
		Terminal: opts.Terminal,
		Parent:   opts.Parent,
	}
	timeoutSec := opts.TimeoutSec
	if timeoutSec <= 0 {
		timeoutSec = 45
	}
	runCtx, cancel := context.WithTimeout(ctx, time.Duration(timeoutSec+15)*time.Second)
	defer cancel()

	child, err := fetchTerminalInfo(runCtx, opts.Terminal)
	if err != nil {
		res.Decision = "escalate"
		res.Reason = err.Error()
		res.ElapsedMs = time.Since(start).Milliseconds()
		return res
	}
	res.Name = child.Name
	if res.Name == "" {
		res.Name = child.Template
	}
	if res.Parent == "" {
		res.Parent = child.Parent
	}

	curStatus := extractStatusState(child.Status)
	if child.State != "live" || (!opts.Force && curStatus != "blocked") {
		res.OK = true
		res.Decision = "skipped"
		res.AfterStatus = curStatus
		res.Reason = fmt.Sprintf("terminal is %s (%s), no review needed", child.State, curStatus)
		res.ElapsedMs = time.Since(start).Milliseconds()
		return res
	}

	screenOut, _, err := runHC(runCtx, "read", "--lines", "60", child.Address)
	if err != nil {
		res.Decision = "escalate"
		res.Reason = "failed to read blocked terminal screen"
		res.ElapsedMs = time.Since(start).Milliseconds()
		return res
	}
	childScreen := CompactScreen(screenOut, 55, 3600)
	res.ScreenHash = shortHash(childScreen)

	parentScreen := ""
	if res.Parent != "" {
		if pOut, _, pErr := runHC(runCtx, "read", "--lines", "35", res.Parent); pErr == nil {
			parentScreen = CompactScreen(pOut, 25, 1600)
		}
	}

	prompt := BuildReviewPrompt(child, childScreen, parentScreen)
	candidates := resolveReviewerCandidates(opts.PlannerCLI)

	var verdict Verdict
	var usedCLI string
	var lastErr error
	deadline, _ := runCtx.Deadline()
	reviewDeadline := deadline.Add(-4*time.Second - reviewerWaitDelay)
	for i, cliKey := range candidates {
		if err := runCtx.Err(); err != nil {
			lastErr = err
			break
		}
		now := time.Now()
		remaining := reviewDeadline.Sub(now)
		if remaining <= 0 || (i > 0 && remaining < 5*time.Second) {
			if lastErr == nil {
				lastErr = context.DeadlineExceeded
			}
			break
		}
		budget := min(time.Duration(timeoutSec)*time.Second, remaining)
		cliCtx, cliCancel := context.WithDeadline(runCtx, now.Add(budget))
		rawOut, invErr := invokeReviewerCLI(cliCtx, cliKey, child.Cwd, prompt, max(1, int(budget/time.Second)))
		cliCancel()
		if invErr != nil {
			lastErr = invErr
			continue
		}
		parsed, parseErr := ParseVerdict(rawOut)
		if parseErr != nil {
			lastErr = parseErr
			continue
		}
		verdict = parsed
		usedCLI = cliKey
		lastErr = nil
		break
	}

	if usedCLI == "" {
		res.OK = true
		res.Decision = "escalate"
		if lastErr != nil {
			res.Reason = fmt.Sprintf("Planner review unavailable (%v); manual confirmation required", lastErr)
		} else {
			res.Reason = "No supported Planner CLI available for instant review"
		}
		res.ElapsedMs = time.Since(start).Milliseconds()
		return res
	}

	res.OK = true
	res.ReviewerCLI = usedCLI
	res.Decision = verdict.Decision
	res.Keys = verdict.Keys
	res.Reason = strings.TrimSpace(verdict.Reason)
	res.Guidance = strings.TrimSpace(verdict.Guidance)

	if opts.DryRun || verdict.Decision == "escalate" {
		res.ElapsedMs = time.Since(start).Milliseconds()
		return res
	}

	// Re-check status right before pressing keys to avoid racing with a manual approval
	latest, checkErr := fetchTerminalInfo(runCtx, child.Address)
	if checkErr == nil {
		latestStatus := extractStatusState(latest.Status)
		if latest.State != "live" || (!opts.Force && latestStatus != "blocked") {
			res.Decision = "skipped"
			res.AfterStatus = latestStatus
			res.Reason = "already unblocked before applying review decision"
			res.ElapsedMs = time.Since(start).Milliseconds()
			return res
		}
	}

	if verdict.Decision == "approve" {
		keys := SanitizeKeys(verdict.Keys, []string{"enter"})
		res.Keys = keys
		keyArgs := append([]string{"keys", child.Address}, keys...)
		if _, stderr, kErr := runHC(runCtx, keyArgs...); kErr != nil {
			res.OK = false
			res.Reason = fmt.Sprintf("failed to send approval keys: %s", strings.TrimSpace(stderr))
			res.ElapsedMs = time.Since(start).Milliseconds()
			return res
		}
		res.Applied = true
	} else if verdict.Decision == "reject" {
		keys := SanitizeKeys(verdict.Keys, []string{"esc"})
		res.Keys = keys
		keyArgs := append([]string{"keys", child.Address}, keys...)
		if _, stderr, kErr := runHC(runCtx, keyArgs...); kErr != nil {
			res.OK = false
			res.Reason = fmt.Sprintf("failed to send reject keys: %s", strings.TrimSpace(stderr))
			res.ElapsedMs = time.Since(start).Milliseconds()
			return res
		}
		res.Applied = true
		if res.Guidance != "" {
			select {
			case <-time.After(600 * time.Millisecond):
			case <-runCtx.Done():
			}
			singleLine := strings.Join(strings.Fields(res.Guidance), " ")
			if singleLine != "" {
				sendOut, _, _ := runHC(runCtx, "send", "--json", child.Address, singleLine)
				var sendRes map[string]any
				if json.Unmarshal([]byte(sendOut), &sendRes) == nil {
					if started, ok := sendRes["started"].(bool); ok && !started {
						_, _, _ = runHC(runCtx, "keys", child.Address, "enter")
					}
				}
			}
		}
	}

	// Brief settle check to report resulting terminal status
	select {
	case <-time.After(800 * time.Millisecond):
	case <-runCtx.Done():
	}
	if after, aErr := fetchTerminalInfo(runCtx, child.Address); aErr == nil {
		res.AfterStatus = extractStatusState(after.Status)
	}
	res.ElapsedMs = time.Since(start).Milliseconds()
	return res
}
