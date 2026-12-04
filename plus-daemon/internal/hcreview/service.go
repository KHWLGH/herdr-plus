package hcreview

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	maxAttemptsPerFingerprint = 2
	maxReviewHistory          = 30
	blockedDebounce           = 220 * time.Millisecond
	retryCooldown             = 1200 * time.Millisecond
	maxConcurrentWatchReviews = 2
)

// Config configures the persistent Reviewer service inside `plus-daemon`.
type Config struct {
	Enabled  bool   `json:"enabled"`
	CLI      string `json:"cli"`
	Model    string `json:"model,omitempty"`
	Effort   string `json:"effort,omitempty"`
	FastPath bool   `json:"fast_path"`
}

// ReviewRecord captures one completed review outcome for UI notification & audit logs.
type ReviewRecord struct {
	Seq            uint64   `json:"seq"`
	At             int64    `json:"at"`
	Terminal       string   `json:"terminal"`
	Name           string   `json:"name,omitempty"`
	Parent         string   `json:"parent,omitempty"`
	ReviewerCLI    string   `json:"reviewer_cli,omitempty"`
	ReviewerModel  string   `json:"reviewer_model,omitempty"`
	ReviewerEffort string   `json:"reviewer_effort,omitempty"`
	Decision       string   `json:"decision"`
	Applied        bool     `json:"applied"`
	FastPath       bool     `json:"fast_path,omitempty"`
	Attempts       int      `json:"attempts,omitempty"`
	Keys           []string `json:"keys,omitempty"`
	Reason         string   `json:"reason,omitempty"`
	Guidance       string   `json:"guidance,omitempty"`
	AfterStatus    string   `json:"after_status,omitempty"`
	ElapsedMs      int64    `json:"elapsed_ms"`
}

// StatusSnapshot is returned by `GET /api/reviewer/status`.
type StatusSnapshot struct {
	OK            bool           `json:"ok"`
	Config        Config         `json:"config"`
	Worker        WorkerStatus   `json:"worker"`
	LatestSeq     uint64         `json:"latest_seq"`
	RecentReviews []ReviewRecord `json:"recent_reviews"`
}

type attemptState struct {
	Fingerprint string
	Count       int
	Escalated   bool
	LastAt      time.Time
}

// Service coordinates fast-path evaluation, warm reviewer invocation, convergence tracking,
// and real-time `hc connect` blocked-subagent watching inside `plus-daemon`.
type Service struct {
	stateDir string
	cfgPath  string

	hc   *HCClient
	pool *WarmPool

	mu                 sync.Mutex
	cfg                Config
	attempts           map[string]*attemptState
	inFlight           map[string]bool
	history            []ReviewRecord
	seq                uint64
	lastPrewarmAttempt time.Time
}

// NewService creates a new persistent Reviewer service and cleans up any orphaned internal sessions.
func NewService(stateDir string) *Service {
	s := &Service{
		stateDir: stateDir,
		hc:       NewHCClient(),
		pool:     NewWarmPool(stateDir),
		attempts: make(map[string]*attemptState),
		inFlight: make(map[string]bool),
		history:  make([]ReviewRecord, 0, maxReviewHistory),
	}
	if strings.TrimSpace(stateDir) != "" {
		s.cfgPath = filepath.Join(stateDir, "reviewer_config.json")
	}
	s.cfg = s.loadInitialConfig()
	s.pool.Tracker().CleanupAll()
	return s
}

func (s *Service) loadInitialConfig() Config {
	def := Config{
		Enabled:  true,
		CLI:      "antigravity",
		Effort:   "low",
		FastPath: true,
	}
	if s.cfgPath != "" {
		if raw, err := os.ReadFile(s.cfgPath); err == nil {
			var loaded Config
			if json.Unmarshal(raw, &loaded) == nil {
				loaded.CLI = NormalizeCLIKey(loaded.CLI)
				if loaded.CLI == "" {
					loaded.CLI = "antigravity"
				}
				loaded.Effort = NormalizeEffort(loaded.Effort)
				return loaded
			}
		}
	}
	// Seed initial config from ~/.config/herdr-app/shared.json if present
	if homeDir, err := os.UserHomeDir(); err == nil && homeDir != "" {
		sharedPath := filepath.Join(homeDir, ".config", "herdr-app", "shared.json")
		if raw, rErr := os.ReadFile(sharedPath); rErr == nil {
			var sm map[string]json.RawMessage
			if json.Unmarshal(raw, &sm) == nil {
				if autoRaw, ok := sm["plus.collab.autoNotifyPlanner"]; ok {
					var b bool
					if json.Unmarshal(autoRaw, &b) == nil {
						def.Enabled = b
					}
				}
				if rolesRaw, ok := sm["plus.collab.roles"]; ok {
					var rolesObj struct {
						Planner  any `json:"planner"`
						Reviewer any `json:"reviewer"`
						Models   struct {
							Reviewer string `json:"reviewer"`
						} `json:"models"`
						Efforts *struct {
							Reviewer *string `json:"reviewer"`
						} `json:"efforts"`
						ReviewerEnabled *bool `json:"reviewerEnabled"`
						FastPath        *bool `json:"fastPath"`
					}
					if json.Unmarshal(rolesRaw, &rolesObj) == nil {
						if rolesObj.ReviewerEnabled != nil {
							def.Enabled = *rolesObj.ReviewerEnabled
						}
						if rolesObj.FastPath != nil {
							def.FastPath = *rolesObj.FastPath
						}
						if revMap, ok := rolesObj.Reviewer.(map[string]any); ok {
							if cli, _ := revMap["cli"].(string); cli != "" {
								def.CLI = NormalizeCLIKey(cli)
							}
							if mod, _ := revMap["model"].(string); mod != "" {
								def.Model = strings.TrimSpace(mod)
							}
							if en, ok := revMap["enabled"].(bool); ok {
								def.Enabled = en
							}
						} else if revStr, ok := rolesObj.Reviewer.(string); ok && revStr != "" {
							def.CLI = NormalizeCLIKey(revStr)
						}
						if rolesObj.Models.Reviewer != "" {
							def.Model = strings.TrimSpace(rolesObj.Models.Reviewer)
						}
						if rolesObj.Efforts != nil && rolesObj.Efforts.Reviewer != nil {
							def.Effort = NormalizeEffort(*rolesObj.Efforts.Reviewer)
						}
					}
				}
			}
		}
	}
	return def
}

// Config returns a copy of the active Reviewer configuration.
func (s *Service) Config() Config {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.cfg
}

// UpdateConfig persists new reviewer configuration and rotates/stops the warm worker when needed.
func (s *Service) UpdateConfig(next Config) Config {
	next.CLI = NormalizeCLIKey(next.CLI)
	next.Model = strings.TrimSpace(next.Model)
	next.Effort = NormalizeEffort(next.Effort)

	s.mu.Lock()
	prev := s.cfg
	if next.CLI == "" {
		next.CLI = prev.CLI
		if next.CLI == "" {
			next.CLI = "antigravity"
		}
	}
	s.cfg = next
	cfgPath := s.cfgPath
	s.mu.Unlock()

	if cfgPath != "" {
		_ = os.MkdirAll(filepath.Dir(cfgPath), 0700)
		if b, err := json.MarshalIndent(next, "", "  "); err == nil {
			tmp := cfgPath + ".tmp"
			if os.WriteFile(tmp, b, 0600) == nil {
				_ = os.Rename(tmp, cfgPath)
			}
		}
	}

	if !next.Enabled || prev.CLI != next.CLI || prev.Model != next.Model || prev.Effort != next.Effort {
		s.pool.Reset()
	}
	return next
}

// Prewarm starts the warm persistent reviewer worker in the background when supported and idle.
func (s *Service) Prewarm(cwd string) {
	cfg := s.Config()
	if !cfg.Enabled || (cfg.CLI != "antigravity" && cfg.CLI != "claude") {
		return
	}
	if s.pool.Status().Running {
		return
	}
	s.mu.Lock()
	if time.Since(s.lastPrewarmAttempt) < 45*time.Second {
		s.mu.Unlock()
		return
	}
	s.lastPrewarmAttempt = time.Now()
	s.mu.Unlock()

	_ = s.pool.Prewarm(cfg.CLI, cfg.Model, cfg.Effort, cwd)
}

// HCRead reads terminal output via the persistent `hc connect` pipe.
func (s *Service) HCRead(ctx context.Context, addr string, lines int) (string, error) {
	return s.hc.TerminalRead(ctx, addr, lines)
}

// HCSend sends a single-line message via the persistent `hc connect` pipe.
func (s *Service) HCSend(ctx context.Context, addr string, text string) (started *bool, status string, err error) {
	return s.hc.TerminalSend(ctx, addr, text)
}

// HCKeys sends key events via the persistent `hc connect` pipe.
func (s *Service) HCKeys(ctx context.Context, addr string, keys []string) error {
	return s.hc.TerminalKeys(ctx, addr, keys)
}

// HCList lists terminals via the persistent `hc connect` pipe.
func (s *Service) HCList(ctx context.Context, all bool) ([]TerminalInfo, error) {
	return s.hc.TerminalList(ctx, all)
}

// HCGet fetches metadata for a single terminal via the persistent `hc connect` pipe.
func (s *Service) HCGet(ctx context.Context, addr string) (TerminalInfo, error) {
	return s.hc.TerminalGet(ctx, addr)
}

// HCRun spawns a terminal via `terminal.run` over the persistent `hc connect` pipe.
func (s *Service) HCRun(ctx context.Context, params map[string]any) (map[string]any, error) {
	return s.hc.TerminalRun(ctx, params)
}

// HCKill terminates a live terminal via `terminal.kill`.
func (s *Service) HCKill(ctx context.Context, addr string) error {
	return s.hc.TerminalKill(ctx, addr)
}

// HCRemove deletes a finished terminal record via `terminal.rm`.
func (s *Service) HCRemove(ctx context.Context, addr string) error {
	return s.hc.TerminalRemove(ctx, addr)
}

// HCWait waits for children or a single terminal via a dedicated non-blocking `hc connect` pipe.
func (s *Service) HCWait(ctx context.Context, params map[string]any) (map[string]any, error) {
	return TerminalWait(ctx, params)
}

// Reset tears down the warm reviewer process (freeing context/session) and clears attempt locks.
func (s *Service) Reset() {
	s.pool.Reset()
	s.mu.Lock()
	s.attempts = make(map[string]*attemptState)
	s.mu.Unlock()
}

// Close shuts down the warm worker pool, cleans ephemeral sessions, and closes `hc connect`.
func (s *Service) Close() {
	s.pool.Close()
	s.hc.Close()
}

// Status returns current config, warm worker stats, and recent review records.
func (s *Service) Status() StatusSnapshot {
	s.mu.Lock()
	cfg := s.cfg
	seq := s.seq
	hist := make([]ReviewRecord, len(s.history))
	copy(hist, s.history)
	s.mu.Unlock()

	return StatusSnapshot{
		OK:            true,
		Config:        cfg,
		Worker:        s.pool.Status(),
		LatestSeq:     seq,
		RecentReviews: hist,
	}
}

func (s *Service) recordOutcome(res Result) {
	if res.Decision == "" || res.Decision == "skipped" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.seq++
	rec := ReviewRecord{
		Seq:            s.seq,
		At:             time.Now().UnixMilli(),
		Terminal:       res.Terminal,
		Name:           res.Name,
		Parent:         res.Parent,
		ReviewerCLI:    res.ReviewerCLI,
		ReviewerModel:  res.ReviewerModel,
		ReviewerEffort: res.ReviewerEffort,
		Decision:       res.Decision,
		Applied:       res.Applied,
		FastPath:      res.FastPath,
		Attempts:      res.Attempts,
		Keys:          res.Keys,
		Reason:        res.Reason,
		Guidance:      res.Guidance,
		AfterStatus:   res.AfterStatus,
		ElapsedMs:     res.ElapsedMs,
	}
	s.history = append([]ReviewRecord{rec}, s.history...)
	if len(s.history) > maxReviewHistory {
		s.history = s.history[:maxReviewHistory]
	}
}

// Review performs an instant, convergence-bounded review of a blocked terminal.
func (s *Service) Review(ctx context.Context, opts Options) Result {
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

	child, err := s.hc.TerminalGet(runCtx, opts.Terminal)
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

	curStatus := ExtractStatusState(child.Status)
	if child.State != "live" || (!opts.Force && curStatus != "blocked") {
		s.clearAttempt(child.Address)
		res.OK = true
		res.Decision = "skipped"
		res.AfterStatus = curStatus
		res.Reason = fmt.Sprintf("terminal is %s (%s), no review needed", child.State, curStatus)
		res.ElapsedMs = time.Since(start).Milliseconds()
		return res
	}

	screenOut, err := s.hc.TerminalRead(runCtx, child.Address, 55)
	if err != nil {
		res.Decision = "escalate"
		res.Reason = "failed to read blocked terminal screen"
		res.ElapsedMs = time.Since(start).Milliseconds()
		return res
	}
	childScreen := CompactScreen(screenOut, 55, 3600)
	fp := ScreenFingerprint(childScreen)
	res.ScreenHash = fp

	// Convergence guard: avoid looping on identical prompt screens
	var attemptNum int
	s.mu.Lock()
	cfg := s.cfg
	st := s.attempts[child.Address]
	if st == nil || st.Fingerprint != fp || opts.Force {
		st = &attemptState{Fingerprint: fp}
		s.attempts[child.Address] = st
	}
	if !opts.Force && (st.Escalated || st.Count >= maxAttemptsPerFingerprint) {
		s.mu.Unlock()
		res.OK = true
		res.Decision = "skipped"
		res.Attempts = st.Count
		res.AfterStatus = curStatus
		res.Reason = "already reached review attempt limit for this prompt; awaiting manual action or prompt change"
		res.ElapsedMs = time.Since(start).Milliseconds()
		return res
	}
	st.Count++
	st.LastAt = time.Now()
	attemptNum = st.Count
	s.mu.Unlock()
	res.Attempts = attemptNum

	effectiveCLI := NormalizeCLIKey(opts.ReviewerCLI)
	if effectiveCLI == "" {
		effectiveCLI = NormalizeCLIKey(opts.PlannerCLI)
	}
	if effectiveCLI == "" {
		effectiveCLI = NormalizeCLIKey(cfg.CLI)
	}
	effectiveModel := strings.TrimSpace(opts.Model)
	if effectiveModel == "" && (opts.ReviewerCLI == "" || NormalizeCLIKey(opts.ReviewerCLI) == NormalizeCLIKey(cfg.CLI)) {
		effectiveModel = strings.TrimSpace(cfg.Model)
	}
	effectiveEffort := NormalizeEffort(opts.Effort)
	if effectiveEffort == "" && (opts.ReviewerCLI == "" || NormalizeCLIKey(opts.ReviewerCLI) == NormalizeCLIKey(cfg.CLI)) {
		effectiveEffort = NormalizeEffort(cfg.Effort)
	}

	var verdict Verdict
	var usedCLI string
	var usedModel string
	var usedEffort string

	// Layer 1: Deterministic fast-path (<20ms, zero tokens, zero sessions)
	if !opts.NoFastPath && cfg.FastPath {
		if fpVerdict, hit := EvaluateFastPath(child, childScreen); hit {
			verdict = fpVerdict
			usedCLI = "fast-path"
			res.FastPath = true
		}
	}

	// Layer 2: Warm Persistent Reviewer Worker (when fast-path does not conclusively decide)
	if usedCLI == "" {
		parentScreen := ""
		if res.Parent != "" {
			if pOut, pErr := s.hc.TerminalRead(runCtx, res.Parent, 30); pErr == nil {
				parentScreen = CompactScreen(pOut, 25, 1600)
			}
		}

		prompt := BuildReviewPrompt(child, childScreen, parentScreen)
		candidates := resolveReviewerCandidates(effectiveCLI)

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
			if i == 0 && len(candidates) > 1 && budget > 22*time.Second {
				budget = 22 * time.Second
			}
			cliCtx, cliCancel := context.WithDeadline(runCtx, now.Add(budget))
			modelArg := ""
			effortArg := ""
			if i == 0 || cliKey == effectiveCLI {
				modelArg = effectiveModel
				effortArg = effectiveEffort
			} else if cliKey == "claude" || cliKey == "antigravity" || cliKey == "codex" {
				effortArg = "low"
			}
			rawOut, invErr := s.pool.Invoke(cliCtx, cliKey, modelArg, effortArg, child.Cwd, prompt, max(1, int(budget/time.Second)))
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
			usedModel = modelArg
			usedEffort = effectiveReviewerEffort(cliKey, effortArg)
			lastErr = nil
			break
		}

		if usedCLI == "" {
			s.markEscalated(child.Address, fp)
			res.OK = true
			res.Decision = "escalate"
			if lastErr != nil {
				res.Reason = fmt.Sprintf("Reviewer CLI unavailable (%v); manual confirmation required", lastErr)
			} else {
				res.Reason = "No supported Reviewer CLI available for instant review"
			}
			res.ElapsedMs = time.Since(start).Milliseconds()
			s.recordOutcome(res)
			return res
		}
	}

	res.OK = true
	res.ReviewerCLI = usedCLI
	res.ReviewerModel = usedModel
	res.ReviewerEffort = usedEffort
	res.Decision = verdict.Decision
	res.Keys = verdict.Keys
	res.Reason = strings.TrimSpace(verdict.Reason)
	res.Guidance = strings.TrimSpace(verdict.Guidance)

	if opts.DryRun || verdict.Decision == "escalate" {
		if verdict.Decision == "escalate" && !opts.Force {
			s.markEscalated(child.Address, fp)
		}
		res.ElapsedMs = time.Since(start).Milliseconds()
		if !opts.DryRun {
			s.recordOutcome(res)
		}
		return res
	}

	// Re-check status right before pressing keys to avoid racing with a manual approval
	if latest, checkErr := s.hc.TerminalGet(runCtx, child.Address); checkErr == nil {
		latestStatus := ExtractStatusState(latest.Status)
		if latest.State != "live" || (!opts.Force && latestStatus != "blocked") {
			s.clearAttempt(child.Address)
			res.Decision = "skipped"
			res.AfterStatus = latestStatus
			res.Reason = "already unblocked before applying review decision"
			res.ElapsedMs = time.Since(start).Milliseconds()
			return res
		}
	}

	// On retry attempt #2 for approve, if attempt #1 only pressed Enter on a numbered menu, try ["1","enter"].
	if verdict.Decision == "approve" {
		keys := SanitizeKeys(verdict.Keys, []string{"enter"})
		if attemptNum >= 2 && len(keys) == 1 && keys[0] == "enter" &&
			(strings.Contains(childScreen, "1.") || strings.Contains(childScreen, "1)")) {
			keys = []string{"1", "enter"}
		}
		res.Keys = keys
		if kErr := s.hc.TerminalKeys(runCtx, child.Address, keys); kErr != nil {
			res.OK = false
			res.Reason = fmt.Sprintf("failed to send approval keys: %v", kErr)
			res.ElapsedMs = time.Since(start).Milliseconds()
			return res
		}
		res.Applied = true
	} else if verdict.Decision == "reject" {
		keys := SanitizeKeys(verdict.Keys, []string{"esc"})
		res.Keys = keys
		if kErr := s.hc.TerminalKeys(runCtx, child.Address, keys); kErr != nil {
			res.OK = false
			res.Reason = fmt.Sprintf("failed to send reject keys: %v", kErr)
			res.ElapsedMs = time.Since(start).Milliseconds()
			return res
		}
		res.Applied = true
		if res.Guidance != "" {
			select {
			case <-time.After(450 * time.Millisecond):
			case <-runCtx.Done():
			}
			singleLine := strings.Join(strings.Fields(res.Guidance), " ")
			if singleLine != "" {
				if started, _, sErr := s.hc.TerminalSend(runCtx, child.Address, singleLine); sErr == nil && started != nil && !*started {
					_ = s.hc.TerminalKeys(runCtx, child.Address, []string{"enter"})
				}
			}
		}
	}

	// Layer 3: Verify quickly with progressive delays that the terminal actually left `blocked`
	afterStatus := ""
	for _, waitDur := range []time.Duration{
		120 * time.Millisecond,
		200 * time.Millisecond,
		280 * time.Millisecond,
		350 * time.Millisecond,
	} {
		select {
		case <-time.After(waitDur):
		case <-runCtx.Done():
		}
		if after, aErr := s.hc.TerminalGet(runCtx, child.Address); aErr == nil {
			afterStatus = ExtractStatusState(after.Status)
			if after.State != "live" || afterStatus != "blocked" {
				break
			}
		}
	}
	res.AfterStatus = afterStatus

	if afterStatus != "blocked" {
		s.clearAttempt(child.Address)
	} else if !opts.Force && attemptNum >= maxAttemptsPerFingerprint {
		// Check whether screen changed after pressing keys; if unchanged after max attempts, escalate to human.
		if postOut, rErr := s.hc.TerminalRead(runCtx, child.Address, 55); rErr == nil {
			if ScreenFingerprint(CompactScreen(postOut, 55, 3600)) == fp {
				s.markEscalated(child.Address, fp)
				res.Decision = "escalate"
				res.Applied = false
				res.Reason = "Approval keys did not unblock the prompt after 2 attempts; manual inspection needed"
			}
		}
	}

	res.ElapsedMs = time.Since(start).Milliseconds()
	s.recordOutcome(res)
	return res
}

func (s *Service) clearAttempt(addr string) {
	if addr == "" {
		return
	}
	s.mu.Lock()
	delete(s.attempts, addr)
	s.mu.Unlock()
}

func (s *Service) markEscalated(addr, fp string) {
	if addr == "" {
		return
	}
	s.mu.Lock()
	st := s.attempts[addr]
	if st == nil || st.Fingerprint != fp {
		st = &attemptState{Fingerprint: fp, Count: maxAttemptsPerFingerprint}
		s.attempts[addr] = st
	}
	st.Escalated = true
	st.LastAt = time.Now()
	s.mu.Unlock()
}

func isManagedSubagent(t TerminalInfo) bool {
	if t.State != "live" {
		return false
	}
	if strings.TrimSpace(t.Parent) != "" {
		return true
	}
	role := strings.ToLower(strings.TrimSpace(t.Labels["role"]))
	tpl := strings.ToLower(strings.TrimSpace(t.Template))
	return role == "executor" || role == "reviewer" || tpl == "executor" || tpl == "reviewer"
}

// StartWatcher continuously monitors live sub-agents via `hc connect` `events.subscribe`
// (plus a lightweight 1.5s fallback scan) and runs instant reviews when blocked.
func (s *Service) StartWatcher(ctx context.Context) {
	scanCh := make(chan struct{}, 1)
	triggerScan := func() {
		select {
		case scanCh <- struct{}{}:
		default:
		}
	}

	// Event subscription loop with exponential backoff on reconnect
	go func() {
		backoff := 2 * time.Second
		for ctx.Err() == nil {
			if !s.Config().Enabled {
				select {
				case <-ctx.Done():
					return
				case <-time.After(2 * time.Second):
				}
				continue
			}
			err := SubscribeEvents(ctx, triggerScan)
			if ctx.Err() != nil {
				return
			}
			if err == nil {
				backoff = 2 * time.Second
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			if backoff < 10*time.Second {
				backoff *= 2
				if backoff > 10*time.Second {
					backoff = 10 * time.Second
				}
			}
		}
	}()

	firstBlockedAt := make(map[string]time.Time)
	scanTicker := time.NewTicker(1500 * time.Millisecond)
	reapTicker := time.NewTicker(60 * time.Second)
	defer scanTicker.Stop()
	defer reapTicker.Stop()

	scanOnce := func() {
		cfg := s.Config()
		if !cfg.Enabled {
			for k := range firstBlockedAt {
				delete(firstBlockedAt, k)
			}
			return
		}
		scanCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		terms, err := s.hc.TerminalList(scanCtx, false)
		cancel()
		if err != nil {
			return
		}

		now := time.Now()
		liveSet := make(map[string]bool, len(terms))
		blockedSet := make(map[string]bool)
		hasLiveSubagent := false
		firstSubagentCwd := ""

		for _, t := range terms {
			if t.State == "live" {
				liveSet[t.Address] = true
			}
			if !isManagedSubagent(t) {
				continue
			}
			hasLiveSubagent = true
			if firstSubagentCwd == "" && strings.TrimSpace(t.Cwd) != "" {
				firstSubagentCwd = t.Cwd
			}
			status := ExtractStatusState(t.Status)
			if status != "blocked" {
				delete(firstBlockedAt, t.Address)
				s.clearAttempt(t.Address)
				continue
			}
			blockedSet[t.Address] = true
			since, seen := firstBlockedAt[t.Address]
			if !seen {
				firstBlockedAt[t.Address] = now
				time.AfterFunc(blockedDebounce+25*time.Millisecond, triggerScan)
				continue
			}
			if now.Sub(since) < blockedDebounce {
				continue
			}

			s.mu.Lock()
			busy := s.inFlight[t.Address]
			activeCount := len(s.inFlight)
			st := s.attempts[t.Address]
			skip := busy || activeCount >= maxConcurrentWatchReviews ||
				(st != nil && (st.Escalated || st.Count >= maxAttemptsPerFingerprint || now.Sub(st.LastAt) < retryCooldown))
			if !skip {
				s.inFlight[t.Address] = true
			}
			s.mu.Unlock()

			if skip {
				continue
			}
			addr := t.Address
			parent := t.Parent
			go func() {
				defer func() {
					s.mu.Lock()
					delete(s.inFlight, addr)
					s.mu.Unlock()
					triggerScan()
				}()
				s.Review(ctx, Options{
					Terminal: addr,
					Parent:   parent,
				})
			}()
		}

		// Proactively prewarm persistent reviewer worker when managed sub-agents are live
		if hasLiveSubagent && !s.pool.Status().Running {
			go s.Prewarm(firstSubagentCwd)
		}

		// Prune dead/unblocked entries
		for addr := range firstBlockedAt {
			if !blockedSet[addr] {
				delete(firstBlockedAt, addr)
			}
		}
		s.mu.Lock()
		for addr := range s.attempts {
			if !liveSet[addr] {
				delete(s.attempts, addr)
			}
		}
		s.mu.Unlock()
	}

	for {
		select {
		case <-ctx.Done():
			return
		case <-scanCh:
			scanOnce()
		case <-scanTicker.C:
			scanOnce()
		case <-reapTicker.C:
			s.pool.ReapIdle()
		}
	}
}
