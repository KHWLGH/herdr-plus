package hccollab

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/hcreview"
)

const (
	maxLedgerConstraints = 8
	maxLedgerDecisions   = 12
	maxLedgerWorkers     = 24
	ledgerRetention      = 7 * 24 * time.Hour
)

var (
	ansiOSCRe     = regexp.MustCompile(`\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)`)
	ansiCSIRe     = regexp.MustCompile(`\x1b\[[0-9;?]*[ -/]*[@-~]`)
	tagOverrideRe = regexp.MustCompile(`(?i)</?(?:system|assistant|user|important|instructions?|prompt|tool_call|tool_response)[^>]*>`)
)

// LedgerWorker tracks one delegated sub-agent inside a Planner session's durable Collaboration Ledger.
type LedgerWorker struct {
	Name        string `json:"name"`
	Address     string `json:"address,omitempty"`
	Role        string `json:"role,omitempty"`
	CLI         string `json:"cli,omitempty"`
	Model       string `json:"model,omitempty"`
	TaskSummary string `json:"task_summary,omitempty"`
	SpecFile    string `json:"spec_file,omitempty"`
	Status      string `json:"status,omitempty"`
	LastSummary string `json:"last_summary,omitempty"`
	Closed      bool   `json:"closed,omitempty"`
	CreatedAt   int64  `json:"created_at,omitempty"`
	UpdatedAt   int64  `json:"updated_at,omitempty"`
}

// SessionLedger is the durable structured state file for a Planner collaboration session.
// Inspired by Anthropic's long-running agent progress harness and Manus externalized state recitation.
type SessionLedger struct {
	SessionID   string         `json:"session_id"`
	Cwd         string         `json:"cwd,omitempty"`
	Goal        string         `json:"goal,omitempty"`
	Constraints []string       `json:"constraints,omitempty"`
	Decisions   []string       `json:"decisions,omitempty"`
	NextStep    string         `json:"next_step,omitempty"`
	Workers     []LedgerWorker `json:"workers,omitempty"`
	Revision    int            `json:"revision"`
	UpdatedAt   int64          `json:"updated_at"`
}

// CheckpointRequest updates durable Planner state fields in the Collaboration Ledger.
type CheckpointRequest struct {
	Parent           string   `json:"parent,omitempty"`
	Cwd              string   `json:"cwd,omitempty"`
	Goal             string   `json:"goal,omitempty"`
	Constraints      []string `json:"constraints,omitempty"`
	AddConstraints   []string `json:"add_constraints,omitempty"`
	Decisions        []string `json:"decisions,omitempty"`
	AddDecisions     []string `json:"add_decisions,omitempty"`
	NextStep         string   `json:"next_step,omitempty"`
	ClearConstraints bool     `json:"clear_constraints,omitempty"`
	ClearDecisions   bool     `json:"clear_decisions,omitempty"`
}

// LedgerStore manages thread-safe, atomically persisted SessionLedgers under `<stateDir>/collab_ledger/`.
type LedgerStore struct {
	stateDir string
	nowFn    func() time.Time

	mu      sync.Mutex
	ledgers map[string]*SessionLedger
}

// NewLedgerStore creates a LedgerStore and loads non-expired ledgers from disk.
func NewLedgerStore(stateDir string, nowFn func() time.Time) *LedgerStore {
	if nowFn == nil {
		nowFn = time.Now
	}
	ls := &LedgerStore{
		stateDir: strings.TrimSpace(stateDir),
		nowFn:    nowFn,
		ledgers:  make(map[string]*SessionLedger),
	}
	ls.loadFromDisk()
	return ls
}

// SanitizeInlineText strips ANSI escape codes, control chars, and prompt-override tags,
// collapsing whitespace and bounding rune length so worker/tool text cannot poison anchors.
func SanitizeInlineText(raw string, maxRunes int) string {
	s := ansiOSCRe.ReplaceAllString(raw, "")
	s = ansiCSIRe.ReplaceAllString(s, "")
	s = tagOverrideRe.ReplaceAllString(s, " ")
	var b strings.Builder
	b.Grow(len(s))
	lastSpace := true
	for _, r := range s {
		if r == '\r' || r == '\n' || r == '\t' || unicode.IsSpace(r) {
			if !lastSpace {
				b.WriteByte(' ')
				lastSpace = true
			}
			continue
		}
		if r < 0x20 || r == 0x7f || unicode.IsControl(r) {
			continue
		}
		b.WriteRune(r)
		lastSpace = false
	}
	out := strings.TrimSpace(b.String())
	if maxRunes > 0 {
		runes := []rune(out)
		if len(runes) > maxRunes {
			if maxRunes > 1 {
				out = strings.TrimSpace(string(runes[:maxRunes-1])) + "…"
			} else {
				out = string(runes[:maxRunes])
			}
		}
	}
	return out
}

func normalizeLedgerKey(parent string) string {
	k := strings.TrimSpace(parent)
	if k == "" {
		return "default"
	}
	return k
}

func safeLedgerFileName(sessionID string) string {
	var b strings.Builder
	for _, r := range sessionID {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			b.WriteRune(r)
		} else {
			b.WriteByte('_')
		}
	}
	s := strings.Trim(b.String(), "._")
	if s == "" {
		s = "default"
	}
	if len(s) > 64 {
		s = s[:64]
	}
	return s + ".json"
}

func (ls *LedgerStore) dirPath() string {
	if ls.stateDir == "" {
		return ""
	}
	return filepath.Join(ls.stateDir, "collab_ledger")
}

func (ls *LedgerStore) loadFromDisk() {
	dir := ls.dirPath()
	if dir == "" {
		return
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	cutoff := ls.nowFn().Add(-ledgerRetention).UnixMilli()
	for _, ent := range entries {
		if ent.IsDir() || !strings.HasSuffix(ent.Name(), ".json") {
			continue
		}
		p := filepath.Join(dir, ent.Name())
		raw, rErr := os.ReadFile(p)
		if rErr != nil {
			continue
		}
		var doc SessionLedger
		if json.Unmarshal(raw, &doc) != nil {
			continue
		}
		if doc.UpdatedAt > 0 && doc.UpdatedAt < cutoff {
			_ = os.Remove(p)
			continue
		}
		key := normalizeLedgerKey(doc.SessionID)
		doc.SessionID = key
		ls.ledgers[key] = &doc
	}
}

func (ls *LedgerStore) persistLocked(doc *SessionLedger, persist bool) {
	if !persist || doc == nil {
		return
	}
	dir := ls.dirPath()
	if dir == "" {
		return
	}
	p := filepath.Join(dir, safeLedgerFileName(doc.SessionID))
	_ = writeJSONAtomic(p, doc, 0600)
}

func cloneLedger(src *SessionLedger) *SessionLedger {
	if src == nil {
		return nil
	}
	cp := *src
	if len(src.Constraints) > 0 {
		cp.Constraints = append([]string(nil), src.Constraints...)
	}
	if len(src.Decisions) > 0 {
		cp.Decisions = append([]string(nil), src.Decisions...)
	}
	if len(src.Workers) > 0 {
		cp.Workers = append([]LedgerWorker(nil), src.Workers...)
	}
	return &cp
}

func (ls *LedgerStore) getOrCreateLocked(parent string) *SessionLedger {
	key := normalizeLedgerKey(parent)
	doc := ls.ledgers[key]
	if doc == nil {
		doc = &SessionLedger{
			SessionID: key,
			UpdatedAt: ls.nowFn().UnixMilli(),
		}
		ls.ledgers[key] = doc
	}
	return doc
}

func appendUniqueBounded(existing []string, additions []string, maxLen int, maxItemRunes int) []string {
	seen := make(map[string]bool, len(existing))
	out := make([]string, 0, len(existing)+len(additions))
	for _, e := range existing {
		clean := SanitizeInlineText(e, maxItemRunes)
		if clean == "" {
			continue
		}
		low := strings.ToLower(clean)
		if seen[low] {
			continue
		}
		seen[low] = true
		out = append(out, clean)
	}
	for _, a := range additions {
		clean := SanitizeInlineText(a, maxItemRunes)
		if clean == "" {
			continue
		}
		low := strings.ToLower(clean)
		if seen[low] {
			continue
		}
		seen[low] = true
		out = append(out, clean)
	}
	if maxLen > 0 && len(out) > maxLen {
		out = out[len(out)-maxLen:]
	}
	return out
}

// Get returns a defensive copy of a session's ledger (or nil if none exists yet).
func (ls *LedgerStore) Get(parent string) *SessionLedger {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	return cloneLedger(ls.ledgers[normalizeLedgerKey(parent)])
}

// List returns defensive copies of all tracked ledgers sorted by most recent update.
func (ls *LedgerStore) List() []SessionLedger {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	out := make([]SessionLedger, 0, len(ls.ledgers))
	for _, l := range ls.ledgers {
		if cp := cloneLedger(l); cp != nil {
			out = append(out, *cp)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].UpdatedAt != out[j].UpdatedAt {
			return out[i].UpdatedAt > out[j].UpdatedAt
		}
		return out[i].SessionID < out[j].SessionID
	})
	return out
}

// Count returns how many session ledgers are currently tracked.
func (ls *LedgerStore) Count() int {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	return len(ls.ledgers)
}

// UpsertCheckpoint updates the Planner's durable goal, constraints, decisions, and next step.
func (ls *LedgerStore) UpsertCheckpoint(req CheckpointRequest, persist bool) SessionLedger {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	doc := ls.getOrCreateLocked(req.Parent)
	if cwd := strings.TrimSpace(req.Cwd); cwd != "" {
		doc.Cwd = cwd
	}
	if goal := SanitizeInlineText(req.Goal, 220); goal != "" {
		doc.Goal = goal
	}
	if req.ClearConstraints {
		doc.Constraints = nil
	}
	if len(req.Constraints) > 0 {
		doc.Constraints = appendUniqueBounded(nil, req.Constraints, maxLedgerConstraints, 160)
	}
	if len(req.AddConstraints) > 0 {
		doc.Constraints = appendUniqueBounded(doc.Constraints, req.AddConstraints, maxLedgerConstraints, 160)
	}
	if req.ClearDecisions {
		doc.Decisions = nil
	}
	if len(req.Decisions) > 0 {
		doc.Decisions = appendUniqueBounded(nil, req.Decisions, maxLedgerDecisions, 180)
	}
	if len(req.AddDecisions) > 0 {
		doc.Decisions = appendUniqueBounded(doc.Decisions, req.AddDecisions, maxLedgerDecisions, 180)
	}
	if next := SanitizeInlineText(req.NextStep, 200); next != "" {
		doc.NextStep = next
	}
	doc.Revision++
	doc.UpdatedAt = ls.nowFn().UnixMilli()
	ls.persistLocked(doc, persist)
	return *cloneLedger(doc)
}

func findLedgerWorkerIdx(workers []LedgerWorker, name, addr string) int {
	name = strings.TrimSpace(name)
	addr = strings.TrimSpace(addr)
	for i := range workers {
		if addr != "" && workers[i].Address == addr {
			return i
		}
		if name != "" && strings.EqualFold(workers[i].Name, name) && !workers[i].Closed {
			return i
		}
	}
	if name != "" {
		for i := len(workers) - 1; i >= 0; i-- {
			if strings.EqualFold(workers[i].Name, name) {
				return i
			}
		}
	}
	return -1
}

// RecordWorkerSpawn records a newly spawned sub-agent in the Planner's ledger.
func (ls *LedgerStore) RecordWorkerSpawn(parent, cwd string, w LedgerWorker, persist bool) SessionLedger {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	doc := ls.getOrCreateLocked(parent)
	now := ls.nowFn().UnixMilli()
	if strings.TrimSpace(cwd) != "" && doc.Cwd == "" {
		doc.Cwd = strings.TrimSpace(cwd)
	}
	w.Name = strings.TrimSpace(w.Name)
	w.Address = strings.TrimSpace(w.Address)
	w.TaskSummary = SanitizeInlineText(w.TaskSummary, 160)
	w.LastSummary = SanitizeInlineText(w.LastSummary, 180)
	if w.Status == "" {
		w.Status = "working"
	}
	if w.CreatedAt == 0 {
		w.CreatedAt = now
	}
	w.UpdatedAt = now

	idx := findLedgerWorkerIdx(doc.Workers, w.Name, w.Address)
	if idx >= 0 {
		doc.Workers[idx] = w
	} else {
		doc.Workers = append(doc.Workers, w)
		if len(doc.Workers) > maxLedgerWorkers {
			doc.Workers = doc.Workers[len(doc.Workers)-maxLedgerWorkers:]
		}
	}
	doc.Revision++
	doc.UpdatedAt = now
	ls.persistLocked(doc, persist)
	return *cloneLedger(doc)
}

// SyncLiveWorkers updates worker statuses in the ledger from live `hc` terminal records.
func (ls *LedgerStore) SyncLiveWorkers(parent string, liveChildren []hcreview.TerminalInfo, persist bool) *SessionLedger {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	key := normalizeLedgerKey(parent)
	doc := ls.ledgers[key]
	if doc == nil && len(liveChildren) == 0 {
		return nil
	}
	if doc == nil {
		doc = ls.getOrCreateLocked(parent)
	}

	now := ls.nowFn().UnixMilli()
	seenAddr := make(map[string]bool, len(liveChildren))
	changed := false

	for _, c := range liveChildren {
		seenAddr[c.Address] = true
		st := hcreview.ExtractStatusState(c.Status)
		if st == "" {
			st = c.State
		}
		role := strings.TrimSpace(c.Labels["role"])
		if role == "" {
			role = strings.TrimSpace(c.Template)
		}
		name := strings.TrimSpace(c.Name)
		if name == "" {
			name = c.Address
		}
		idx := findLedgerWorkerIdx(doc.Workers, name, c.Address)
		if idx >= 0 {
			w := &doc.Workers[idx]
			if w.Address == "" && c.Address != "" {
				w.Address = c.Address
				changed = true
			}
			if w.Status != st {
				w.Status = st
				w.UpdatedAt = now
				changed = true
			}
			if w.Closed && c.State == "live" {
				w.Closed = false
				changed = true
			}
		} else {
			doc.Workers = append(doc.Workers, LedgerWorker{
				Name:      name,
				Address:   c.Address,
				Role:      role,
				Status:    st,
				CreatedAt: now,
				UpdatedAt: now,
			})
			if len(doc.Workers) > maxLedgerWorkers {
				doc.Workers = doc.Workers[len(doc.Workers)-maxLedgerWorkers:]
			}
			changed = true
		}
	}

	// Mark workers that are no longer live in hc as finished (unless already closed)
	for i := range doc.Workers {
		w := &doc.Workers[i]
		if w.Closed || w.Address == "" {
			continue
		}
		if !seenAddr[w.Address] && w.Status != "finished" {
			w.Status = "finished"
			w.UpdatedAt = now
			changed = true
		}
	}

	if changed {
		doc.Revision++
		doc.UpdatedAt = now
		ls.persistLocked(doc, persist)
	}
	return cloneLedger(doc)
}

// RecordWorkerRead saves a concise sanitized excerpt from `collab read` into the matching worker entry.
func (ls *LedgerStore) RecordWorkerRead(parent, target, compactText string, persist bool) {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	key := normalizeLedgerKey(parent)
	doc := ls.ledgers[key]
	if doc == nil {
		return
	}
	idx := findLedgerWorkerIdx(doc.Workers, target, target)
	if idx < 0 {
		return
	}
	excerpt := extractConciseTailSummary(compactText, 160)
	if excerpt == "" {
		return
	}
	doc.Workers[idx].LastSummary = excerpt
	doc.Workers[idx].UpdatedAt = ls.nowFn().UnixMilli()
	doc.Revision++
	doc.UpdatedAt = ls.nowFn().UnixMilli()
	ls.persistLocked(doc, persist)
}

// RecordWorkerClosed marks a worker closed in the Planner's ledger.
func (ls *LedgerStore) RecordWorkerClosed(parent, target string, persist bool) {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	key := normalizeLedgerKey(parent)
	doc := ls.ledgers[key]
	if doc == nil {
		return
	}
	idx := findLedgerWorkerIdx(doc.Workers, target, target)
	if idx < 0 {
		return
	}
	now := ls.nowFn().UnixMilli()
	doc.Workers[idx].Closed = true
	doc.Workers[idx].Status = "closed"
	doc.Workers[idx].UpdatedAt = now
	doc.Revision++
	doc.UpdatedAt = now
	ls.persistLocked(doc, persist)
}

// Reset clears either a specific session ledger or (when parent is empty) all ledgers.
func (ls *LedgerStore) Reset(parent string) int {
	ls.mu.Lock()
	defer ls.mu.Unlock()
	dir := ls.dirPath()
	clean := strings.TrimSpace(parent)
	if clean != "" {
		key := normalizeLedgerKey(clean)
		if _, ok := ls.ledgers[key]; ok {
			delete(ls.ledgers, key)
			if dir != "" {
				_ = os.Remove(filepath.Join(dir, safeLedgerFileName(key)))
			}
			return 1
		}
		return 0
	}
	removed := len(ls.ledgers)
	ls.ledgers = make(map[string]*SessionLedger)
	if dir != "" {
		if entries, err := os.ReadDir(dir); err == nil {
			for _, ent := range entries {
				if !ent.IsDir() && strings.HasSuffix(ent.Name(), ".json") {
					_ = os.Remove(filepath.Join(dir, ent.Name()))
				}
			}
		}
	}
	return removed
}

func extractConciseTailSummary(compactText string, maxRunes int) string {
	lines := strings.Split(strings.ReplaceAll(compactText, "\r\n", "\n"), "\n")
	kept := make([]string, 0, 3)
	for i := len(lines) - 1; i >= 0 && len(kept) < 2; i-- {
		line := SanitizeInlineText(lines[i], 120)
		if line == "" {
			continue
		}
		if strings.HasPrefix(line, "[hc]") || strings.HasPrefix(line, "Tip:") || strings.HasPrefix(line, "›") {
			continue
		}
		kept = append([]string{line}, kept...)
	}
	return SanitizeInlineText(strings.Join(kept, " | "), maxRunes)
}
