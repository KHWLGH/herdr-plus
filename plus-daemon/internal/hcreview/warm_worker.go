package hcreview

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/proc"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/sessions"
)

const (
	MaxTurnsPerWorker  = 16
	MaxTokensPerWorker = 60000
	MaxCharsPerWorker  = 28000
	WorkerIdleTTL      = 10 * time.Minute
)

// WorkerStatus reports the runtime state of the persistent warm reviewer process.
type WorkerStatus struct {
	Running        bool   `json:"running"`
	CLI            string `json:"cli,omitempty"`
	Model          string `json:"model,omitempty"`
	Effort         string `json:"effort,omitempty"`
	Turns          int    `json:"turns"`
	Tokens         int    `json:"tokens"`
	Chars          int    `json:"chars"`
	ConversationID string `json:"conversation_id,omitempty"`
	LastUsedAt     int64  `json:"last_used_at,omitempty"`
	IdleTTLSeconds int    `json:"idle_ttl_seconds"`
}

// EphemeralTracker persists active internal reviewer conversation IDs (for CLI tools that write
// conversations to disk, such as `agy`) so they are rotated, hidden, and deleted cleanly.
type EphemeralTracker struct {
	mu   sync.Mutex
	path string
}

type trackerDoc struct {
	IDs map[string]int64 `json:"ids"`
}

func NewEphemeralTracker(stateDir string) *EphemeralTracker {
	p := ""
	if strings.TrimSpace(stateDir) != "" {
		p = filepath.Join(stateDir, "reviewer_sessions.json")
	}
	return &EphemeralTracker{path: p}
}

func (t *EphemeralTracker) loadLocked() trackerDoc {
	doc := trackerDoc{IDs: make(map[string]int64)}
	if t.path == "" {
		return doc
	}
	raw, err := os.ReadFile(t.path)
	if err != nil {
		return doc
	}
	if json.Unmarshal(raw, &doc) != nil || doc.IDs == nil {
		doc.IDs = make(map[string]int64)
	}
	return doc
}

func (t *EphemeralTracker) saveLocked(doc trackerDoc) {
	if t.path == "" {
		return
	}
	_ = os.MkdirAll(filepath.Dir(t.path), 0700)
	b, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return
	}
	tmp := t.path + ".tmp"
	if os.WriteFile(tmp, b, 0600) == nil {
		_ = os.Rename(tmp, t.path)
	}
}

func (t *EphemeralTracker) Add(convID string) {
	convID = strings.TrimSpace(convID)
	if convID == "" {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	doc := t.loadLocked()
	doc.IDs[convID] = time.Now().UnixMilli()
	t.saveLocked(doc)
}

func (t *EphemeralTracker) Remove(convID string) {
	convID = strings.TrimSpace(convID)
	if convID == "" {
		return
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	doc := t.loadLocked()
	if _, ok := doc.IDs[convID]; ok {
		delete(doc.IDs, convID)
		t.saveLocked(doc)
	}
}

func (t *EphemeralTracker) CleanupID(convID string) {
	convID = strings.TrimSpace(convID)
	if convID == "" {
		return
	}
	_ = sessions.DeleteSession("antigravity", convID, "")
	t.Remove(convID)
}

// CleanupAll deletes all tracked internal reviewer conversations left on disk (e.g. from previous runs).
func (t *EphemeralTracker) CleanupAll() {
	t.mu.Lock()
	doc := t.loadLocked()
	ids := make([]string, 0, len(doc.IDs))
	for id := range doc.IDs {
		ids = append(ids, id)
	}
	t.mu.Unlock()

	for _, id := range ids {
		_ = sessions.DeleteSession("antigravity", id, "")
		t.Remove(id)
	}
}

type warmWorker struct {
	cliKey   string
	model    string
	effort   string
	cmd      *exec.Cmd
	stdin    io.WriteCloser
	linesCh  chan string
	doneCh   chan error
	errTail  *bytes.Buffer
	errMu    sync.Mutex
	convID   string
	turns    int
	tokens   int
	chars    int
	lastUsed time.Time
}

func (w *warmWorker) close(tracker *EphemeralTracker) {
	if w == nil {
		return
	}
	if w.stdin != nil {
		_ = w.stdin.Close()
	}
	if w.cmd != nil {
		select {
		case <-w.doneCh:
		case <-time.After(350 * time.Millisecond):
			proc.KillTree(w.cmd)
			select {
			case <-w.doneCh:
			case <-time.After(800 * time.Millisecond):
			}
		}
	}
	if w.cliKey == "antigravity" && w.convID != "" && tracker != nil {
		tracker.CleanupID(w.convID)
	}
}

func (w *warmWorker) isAlive() bool {
	if w == nil || w.cmd == nil {
		return false
	}
	select {
	case <-w.doneCh:
		return false
	default:
		return true
	}
}

func (w *warmWorker) needsRotation() bool {
	if w == nil {
		return false
	}
	if w.turns >= MaxTurnsPerWorker || w.tokens >= MaxTokensPerWorker || w.chars >= MaxCharsPerWorker {
		return true
	}
	if !w.lastUsed.IsZero() && time.Since(w.lastUsed) >= WorkerIdleTTL {
		return true
	}
	return false
}

// WarmPool maintains a single warm persistent reviewer CLI process (for `agy` or `claude`)
// with automatic rotation to prevent context overflow and zero session bloat, plus ephemeral
// one-shot support for `codex`, `opencode`, and `pi`.
type WarmPool struct {
	invokeMu     sync.Mutex
	metaMu       sync.Mutex
	tracker      *EphemeralTracker
	worker       *warmWorker
	statusSnap   WorkerStatus
	activeCancel context.CancelFunc
}

func NewWarmPool(stateDir string) *WarmPool {
	return &WarmPool{
		tracker:    NewEphemeralTracker(stateDir),
		statusSnap: WorkerStatus{IdleTTLSeconds: int(WorkerIdleTTL / time.Second)},
	}
}

func (p *WarmPool) Tracker() *EphemeralTracker {
	return p.tracker
}

func (p *WarmPool) publishStatusLocked(w *warmWorker) {
	st := WorkerStatus{IdleTTLSeconds: int(WorkerIdleTTL / time.Second)}
	if w != nil && w.isAlive() {
		st.Running = true
		st.CLI = w.cliKey
		st.Model = w.model
		st.Effort = w.effort
		st.Turns = w.turns
		st.Tokens = w.tokens
		st.Chars = w.chars
		st.ConversationID = w.convID
		if !w.lastUsed.IsZero() {
			st.LastUsedAt = w.lastUsed.UnixMilli()
		}
	}
	p.statusSnap = st
}

// Close shuts down any active warm worker and cleans up tracked internal sessions.
func (p *WarmPool) Close() {
	p.metaMu.Lock()
	cancel := p.activeCancel
	p.metaMu.Unlock()
	if cancel != nil {
		cancel()
	}

	p.invokeMu.Lock()
	w := p.worker
	p.worker = nil
	p.metaMu.Lock()
	p.publishStatusLocked(nil)
	p.metaMu.Unlock()
	p.invokeMu.Unlock()

	if w != nil {
		w.close(p.tracker)
	}
	p.tracker.CleanupAll()
}

// Reset cancels any active turn, terminates the current warm worker, and cleans its ephemeral session.
func (p *WarmPool) Reset() {
	p.metaMu.Lock()
	cancel := p.activeCancel
	p.metaMu.Unlock()
	if cancel != nil {
		cancel()
	}

	p.invokeMu.Lock()
	w := p.worker
	p.worker = nil
	p.metaMu.Lock()
	p.publishStatusLocked(nil)
	p.metaMu.Unlock()
	p.invokeMu.Unlock()

	if w != nil {
		w.close(p.tracker)
	}
}

// ReapIdle closes the warm worker if it has been idle longer than WorkerIdleTTL.
func (p *WarmPool) ReapIdle() {
	if !p.invokeMu.TryLock() {
		return
	}
	w := p.worker
	if w == nil || (!w.needsRotation() && w.isAlive()) {
		p.invokeMu.Unlock()
		return
	}
	p.worker = nil
	p.metaMu.Lock()
	p.publishStatusLocked(nil)
	p.metaMu.Unlock()
	p.invokeMu.Unlock()
	w.close(p.tracker)
}

// Status returns a lock-free/non-blocking snapshot of the active warm worker.
func (p *WarmPool) Status() WorkerStatus {
	p.metaMu.Lock()
	defer p.metaMu.Unlock()
	return p.statusSnap
}

// effectiveReviewerEffort normalizes and maps effort levels to the target CLI's supported range.
func effectiveReviewerEffort(cliKey, rawEffort string) string {
	eff := NormalizeEffort(rawEffort)
	if eff == "" {
		return ""
	}
	if cliKey == "claude" || cliKey == "antigravity" {
		switch eff {
		case "minimal":
			return "low"
		case "ultra":
			return "max"
		}
	}
	return eff
}

// Prewarm starts the persistent warm reviewer worker proactively in the background if supported and not busy.
func (p *WarmPool) Prewarm(cliKey, model, effort, cwd string) error {
	cliKey = NormalizeCLIKey(cliKey)
	if cliKey != "antigravity" && cliKey != "claude" {
		return nil
	}
	model = strings.TrimSpace(model)
	eff := effectiveReviewerEffort(cliKey, effort)
	if !p.invokeMu.TryLock() {
		return nil
	}
	defer p.invokeMu.Unlock()

	if p.worker != nil && p.worker.isAlive() && p.worker.cliKey == cliKey && p.worker.model == model && p.worker.effort == eff && !p.worker.needsRotation() {
		return nil
	}
	if p.worker != nil {
		old := p.worker
		p.worker = nil
		p.metaMu.Lock()
		p.publishStatusLocked(nil)
		p.metaMu.Unlock()
		old.close(p.tracker)
	}
	w, err := p.startWarmWorker(cliKey, model, eff, cwd)
	if err != nil {
		return err
	}
	p.worker = w
	p.metaMu.Lock()
	p.publishStatusLocked(w)
	p.metaMu.Unlock()
	return nil
}

// Invoke runs a prompt on the requested CLI + model + effort, reusing a warm worker where supported.
func (p *WarmPool) Invoke(ctx context.Context, cliKey string, model string, effort string, cwd string, prompt string, timeoutSec int) (string, error) {
	cliKey = NormalizeCLIKey(cliKey)
	model = strings.TrimSpace(model)
	eff := effectiveReviewerEffort(cliKey, effort)

	// Reset any existing warm worker before registering activeCancel for one-shot CLIs
	// so p.Reset() does not cancel the newly created turnCtx.
	switch cliKey {
	case "codex", "opencode", "pi":
		p.Reset()
	}

	turnCtx, cancel := context.WithCancel(ctx)
	p.metaMu.Lock()
	p.activeCancel = cancel
	p.metaMu.Unlock()
	defer func() {
		cancel()
		p.metaMu.Lock()
		p.activeCancel = nil
		p.metaMu.Unlock()
	}()

	switch cliKey {
	case "antigravity", "claude":
		return p.invokeWarm(turnCtx, cliKey, model, eff, cwd, prompt)
	case "codex":
		return invokeCodexOneShot(turnCtx, model, eff, cwd, prompt)
	case "opencode":
		return invokeOpenCodeOneShot(turnCtx, model, cwd, prompt)
	case "pi":
		return invokePiOneShot(turnCtx, model, cwd, prompt)
	default:
		return "", fmt.Errorf("unsupported reviewer CLI: %s", cliKey)
	}
}

func (p *WarmPool) invokeWarm(ctx context.Context, cliKey, model, effort, cwd, prompt string) (string, error) {
	p.invokeMu.Lock()
	defer p.invokeMu.Unlock()

	if p.worker != nil {
		if !p.worker.isAlive() || p.worker.cliKey != cliKey || p.worker.model != model || p.worker.effort != effort || p.worker.needsRotation() {
			old := p.worker
			p.worker = nil
			p.metaMu.Lock()
			p.publishStatusLocked(nil)
			p.metaMu.Unlock()
			old.close(p.tracker)
		}
	}

	if p.worker == nil {
		w, err := p.startWarmWorker(cliKey, model, effort, cwd)
		if err != nil {
			return "", err
		}
		p.worker = w
		p.metaMu.Lock()
		p.publishStatusLocked(w)
		p.metaMu.Unlock()
	}

	w := p.worker
	var out string
	var tokensUsed int
	var err error

	if cliKey == "antigravity" {
		out, tokensUsed, err = p.turnAgy(ctx, w, prompt)
	} else {
		out, tokensUsed, err = p.turnClaude(ctx, w, prompt)
	}

	if err != nil {
		// Terminate unhealthy worker immediately so next turn starts fresh.
		p.worker = nil
		p.metaMu.Lock()
		p.publishStatusLocked(nil)
		p.metaMu.Unlock()
		w.close(p.tracker)
		return "", err
	}

	w.turns++
	w.chars += len(prompt) + len(out)
	if tokensUsed > w.tokens {
		w.tokens = tokensUsed
	} else {
		w.tokens += tokensUsed
	}
	w.lastUsed = time.Now()

	// Proactively rotate after returning response if context thresholds were reached.
	if w.needsRotation() {
		p.worker = nil
		p.metaMu.Lock()
		p.publishStatusLocked(nil)
		p.metaMu.Unlock()
		go w.close(p.tracker)
	} else {
		p.metaMu.Lock()
		p.publishStatusLocked(w)
		p.metaMu.Unlock()
	}
	return out, nil
}

func (p *WarmPool) startWarmWorker(cliKey, model, effort, cwd string) (*warmWorker, error) {
	workDir := localDirOrEmpty(cwd)
	var bin string
	var args []string
	var err error

	if cliKey == "antigravity" {
		bin, err = exec.LookPath("agy")
		if err != nil {
			return nil, err
		}
		args = []string{
			"--input-format", "stream-json",
			"--output-format", "stream-json",
			"--disable-slash-commands",
			"--mode", "plan",
		}
		if effort != "" {
			args = append(args, "--effort", effort)
		}
		if model != "" {
			args = append(args, "--model", model)
		}
	} else if cliKey == "claude" {
		bin, err = exec.LookPath("claude")
		if err != nil {
			return nil, err
		}
		// Omit `--bare` so OAuth/Keychain auth continues working; use `--strict-mcp-config` to skip slow MCP startups.
		// Enforce no-approval decision-only execution: no tools + dontAsk + permission-prompts none.
		args = []string{
			"-p",
			"--input-format", "stream-json",
			"--output-format", "stream-json",
			"--verbose",
			"--no-session-persistence",
			"--disable-slash-commands",
			"--strict-mcp-config",
			"--tools", "",
			"--permission-mode", "dontAsk",
			"--permission-prompts", "none",
		}
		if effort != "" {
			args = append(args, "--effort", effort)
		}
		if model != "" {
			args = append(args, "--model", model)
		}
	} else {
		return nil, fmt.Errorf("warm worker unsupported for %s", cliKey)
	}

	cmd := exec.Command(bin, args...)
	proc.HideWindow(cmd)
	if workDir != "" {
		cmd.Dir = workDir
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return nil, err
	}
	errBuf := &bytes.Buffer{}
	w := &warmWorker{
		cliKey:   cliKey,
		model:    model,
		effort:   effort,
		cmd:      cmd,
		stdin:    stdin,
		linesCh:  make(chan string, 64),
		doneCh:   make(chan error, 1),
		errTail:  errBuf,
		lastUsed: time.Now(),
	}
	cmd.Stderr = &lockedWriter{mu: &w.errMu, buf: errBuf}

	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return nil, fmt.Errorf("failed to start warm %s worker: %w", cliKey, err)
	}

	go func() {
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
		for sc.Scan() {
			w.linesCh <- sc.Text()
		}
		close(w.linesCh)
		w.doneCh <- cmd.Wait()
	}()

	return w, nil
}

type lockedWriter struct {
	mu  *sync.Mutex
	buf *bytes.Buffer
}

func (l *lockedWriter) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.buf.Len() > 8192 {
		l.buf.Reset()
	}
	return l.buf.Write(p)
}

func (w *warmWorker) stderrString() string {
	w.errMu.Lock()
	defer w.errMu.Unlock()
	return strings.TrimSpace(w.errTail.String())
}

func (p *WarmPool) turnAgy(ctx context.Context, w *warmWorker, prompt string) (string, int, error) {
	payload, err := json.Marshal(map[string]any{
		"event": "user",
		"message": map[string]any{
			"content": prompt,
		},
	})
	if err != nil {
		return "", 0, err
	}
	if _, err := w.stdin.Write(append(payload, '\n')); err != nil {
		return "", 0, fmt.Errorf("agy write failed: %w", err)
	}

	var partialText strings.Builder
	for {
		select {
		case <-ctx.Done():
			return "", 0, ctx.Err()
		case line, ok := <-w.linesCh:
			if !ok {
				errMsg := w.stderrString()
				if errMsg == "" {
					errMsg = "agy warm worker exited unexpectedly"
				}
				return "", 0, errors.New(errMsg)
			}
			line = strings.TrimSpace(line)
			if line == "" {
				continue
			}
			var env struct {
				Event          string `json:"event"`
				ConversationID string `json:"conversation_id"`
				StepUpdate     *struct {
					ConversationID string `json:"conversation_id"`
					StepType       string `json:"step_type"`
					TextDelta      string `json:"text_delta"`
				} `json:"step_update"`
				Result *struct {
					ConversationID string `json:"conversation_id"`
					Status         string `json:"status"`
					Response       string `json:"response"`
					Error          string `json:"error"`
					Usage          struct {
						InputTokens  int `json:"input_tokens"`
						OutputTokens int `json:"output_tokens"`
						TotalTokens  int `json:"total_tokens"`
					} `json:"usage"`
				} `json:"result"`
			}
			if json.Unmarshal([]byte(line), &env) != nil {
				continue
			}
			cid := env.ConversationID
			if cid == "" && env.StepUpdate != nil {
				cid = env.StepUpdate.ConversationID
			}
			if cid == "" && env.Result != nil {
				cid = env.Result.ConversationID
			}
			if cid != "" && w.convID == "" {
				w.convID = cid
				p.tracker.Add(cid)
			}
			if env.Event == "step_update" && env.StepUpdate != nil && env.StepUpdate.StepType == "agent_response" {
				partialText.WriteString(env.StepUpdate.TextDelta)
			}
			if env.Event == "result" && env.Result != nil {
				if strings.EqualFold(env.Result.Status, "ERROR") || env.Result.Error != "" {
					msg := env.Result.Error
					if msg == "" {
						msg = w.stderrString()
					}
					return "", env.Result.Usage.TotalTokens, fmt.Errorf("agy review error: %s", msg)
				}
				resp := strings.TrimSpace(env.Result.Response)
				if resp == "" {
					resp = strings.TrimSpace(partialText.String())
				}
				return resp, env.Result.Usage.TotalTokens, nil
			}
		}
	}
}

func (p *WarmPool) turnClaude(ctx context.Context, w *warmWorker, prompt string) (string, int, error) {
	payload, err := json.Marshal(map[string]any{
		"type": "user",
		"message": map[string]any{
			"role":    "user",
			"content": prompt,
		},
	})
	if err != nil {
		return "", 0, err
	}
	if _, err := w.stdin.Write(append(payload, '\n')); err != nil {
		return "", 0, fmt.Errorf("claude write failed: %w", err)
	}

	var assistantText strings.Builder
	for {
		select {
		case <-ctx.Done():
			return "", 0, ctx.Err()
		case line, ok := <-w.linesCh:
			if !ok {
				errMsg := w.stderrString()
				if errMsg == "" {
					errMsg = "claude warm worker exited unexpectedly"
				}
				return "", 0, errors.New(errMsg)
			}
			line = strings.TrimSpace(line)
			if line == "" {
				continue
			}
			var env struct {
				Type    string `json:"type"`
				IsError bool   `json:"is_error"`
				Result  string `json:"result"`
				Errors  []any  `json:"errors"`
				Message *struct {
					Content []struct {
						Type string `json:"type"`
						Text string `json:"text"`
					} `json:"content"`
				} `json:"message"`
				Usage *struct {
					InputTokens  int `json:"input_tokens"`
					OutputTokens int `json:"output_tokens"`
				} `json:"usage"`
			}
			if json.Unmarshal([]byte(line), &env) != nil {
				continue
			}
			if env.Type == "assistant" && env.Message != nil {
				for _, blk := range env.Message.Content {
					if blk.Type == "text" && blk.Text != "" {
						assistantText.WriteString(blk.Text)
					}
				}
			}
			if env.Type == "result" {
				toks := 0
				if env.Usage != nil {
					toks = env.Usage.InputTokens + env.Usage.OutputTokens
				}
				if env.IsError {
					msg := strings.TrimSpace(env.Result)
					if msg == "" {
						msg = w.stderrString()
					}
					return "", toks, fmt.Errorf("claude review error: %s", msg)
				}
				resp := strings.TrimSpace(env.Result)
				if resp == "" {
					resp = strings.TrimSpace(assistantText.String())
				}
				return resp, toks, nil
			}
		}
	}
}

func invokeCodexOneShot(ctx context.Context, model, effort, cwd, prompt string) (string, error) {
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
		"-c", "approval_policy=never",
	}
	if effort != "" {
		args = append(args, "-c", "model_reasoning_effort="+effort)
	}
	if model != "" {
		args = append(args, "-m", model)
	}
	args = append(args, "-o", tmpPath, "-")

	cmd := exec.CommandContext(ctx, bin, args...)
	proc.HideWindow(cmd)
	cmd.WaitDelay = reviewerWaitDelay
	if workDir := localDirOrEmpty(cwd); workDir != "" {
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
}

func invokeOpenCodeOneShot(ctx context.Context, model, cwd, prompt string) (string, error) {
	bin, err := exec.LookPath("opencode")
	if err != nil {
		return "", err
	}
	args := []string{"run"}
	if model != "" {
		args = append(args, "-m", model)
	}
	singleLine := strings.Join(strings.Fields(prompt), " ")
	args = append(args, singleLine)
	cmd := exec.CommandContext(ctx, bin, args...)
	proc.HideWindow(cmd)
	cmd.WaitDelay = reviewerWaitDelay
	if workDir := localDirOrEmpty(cwd); workDir != "" {
		cmd.Dir = workDir
	}
	var outBuf, errBuf bytes.Buffer
	cmd.Stdout = &outBuf
	cmd.Stderr = &errBuf
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("opencode review failed: %w (%s)", err, strings.TrimSpace(errBuf.String()))
	}
	return outBuf.String(), nil
}

func invokePiOneShot(ctx context.Context, model, cwd, prompt string) (string, error) {
	bin, err := exec.LookPath("pi")
	if err != nil {
		return "", err
	}
	args := []string{"-p", "--no-session"}
	if model != "" {
		args = append(args, "--model", model)
	}
	cmd := exec.CommandContext(ctx, bin, args...)
	proc.HideWindow(cmd)
	cmd.WaitDelay = reviewerWaitDelay
	if workDir := localDirOrEmpty(cwd); workDir != "" {
		cmd.Dir = workDir
	}
	cmd.Stdin = strings.NewReader(prompt)
	var outBuf, errBuf bytes.Buffer
	cmd.Stdout = &outBuf
	cmd.Stderr = &errBuf
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("pi review failed: %w (%s)", err, strings.TrimSpace(errBuf.String()))
	}
	return outBuf.String(), nil
}
