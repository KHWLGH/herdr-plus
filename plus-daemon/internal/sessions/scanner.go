package sessions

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
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/proc"
)

type AgentKind string

const (
	AgentClaude      AgentKind = "claude"
	AgentCodex       AgentKind = "codex"
	AgentAntigravity AgentKind = "antigravity"
	AgentPi          AgentKind = "pi"
	AgentOpenCode    AgentKind = "opencode"
)

type AgentAvailability struct {
	Key       string `json:"key"`
	Name      string `json:"name"`
	Binary    string `json:"binary"`
	Installed bool   `json:"installed"`
	Count     int    `json:"count"`
}

type SessionSummary struct {
	ID           string    `json:"id"`
	Agent        AgentKind `json:"agent"`
	Title        string    `json:"title"`
	Preview      string    `json:"preview,omitempty"`
	Cwd          string    `json:"cwd,omitempty"`
	Project      string    `json:"project,omitempty"`
	GitBranch    string    `json:"git_branch,omitempty"`
	Model        string    `json:"model,omitempty"`
	FilePath     string    `json:"file_path,omitempty"`
	CreatedAt    int64     `json:"created_at"` // Unix ms
	UpdatedAt    int64     `json:"updated_at"` // Unix ms
	MessageCount int       `json:"message_count"`
	Archived     bool      `json:"archived,omitempty"`
	Branched     bool      `json:"branched,omitempty"`
	Starred      bool      `json:"starred,omitempty"`
	Pinned       bool      `json:"pinned,omitempty"`
	SizeBytes    int64     `json:"size_bytes,omitempty"`
}

type TranscriptTurn struct {
	Role      string   `json:"role"` // "user" | "assistant" | "system" | "tool"
	Text      string   `json:"text"`
	Thinking  string   `json:"thinking,omitempty"`
	Tools     []string `json:"tools,omitempty"`
	Model     string   `json:"model,omitempty"`
	Timestamp int64    `json:"timestamp,omitempty"`
}

type SessionDetail struct {
	Summary SessionSummary   `json:"summary"`
	Turns   []TranscriptTurn `json:"turns"`
}

type ListOptions struct {
	Cwd            string
	Agent          string
	Query          string
	IncludeArchive bool
	Limit          int
}

type ListResult struct {
	Agents   []AgentAvailability `json:"agents"`
	Sessions []SessionSummary    `json:"sessions"`
	Scanned  int                 `json:"scanned"`
	TookMs   int64               `json:"took_ms"`
}

func normSlash(p string) string {
	s := strings.ReplaceAll(strings.TrimSpace(p), "\\", "/")
	if len(s) > 3 {
		s = strings.TrimRight(s, "/")
	}
	return s
}

func baseProjectName(cwd string) string {
	s := normSlash(cwd)
	if s == "" {
		return ""
	}
	idx := strings.LastIndexByte(s, '/')
	if idx < 0 {
		return s
	}
	return s[idx+1:]
}

func sameOrChildPath(sessionCwd, filterCwd string) bool {
	if filterCwd == "" {
		return true
	}
	a := normSlash(sessionCwd)
	b := normSlash(filterCwd)
	if a == "" {
		return false
	}
	if runtime.GOOS == "windows" {
		a = strings.ToLower(a)
		b = strings.ToLower(b)
	}
	return a == b || strings.HasPrefix(a, b+"/")
}

var envTagRe = regexp.MustCompile(`(?s)<(?:environment_context|permissions instructions|system-reminder|user_information|ADDITIONAL_METADATA)[^>]*>.*?</(?:environment_context|permissions instructions|system-reminder|user_information|ADDITIONAL_METADATA)>`)
var userReqTagRe = regexp.MustCompile(`(?s)<USER_REQUEST>\s*(.*?)\s*</USER_REQUEST>`)

func cleanPromptText(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if m := userReqTagRe.FindStringSubmatch(s); len(m) == 2 {
		s = m[1]
	}
	s = envTagRe.ReplaceAllString(s, " ")
	s = strings.ReplaceAll(s, "\r\n", "\n")
	lines := strings.Split(s, "\n")
	var kept []string
	for _, l := range lines {
		t := strings.TrimSpace(l)
		if t == "" {
			continue
		}
		kept = append(kept, t)
		if len(kept) >= 3 {
			break
		}
	}
	joined := strings.Join(kept, " ")
	runes := []rune(joined)
	if len(runes) > 140 {
		return string(runes[:140]) + "…"
	}
	return joined
}

func firstLineTitle(clean string, fallback string) string {
	s := strings.TrimSpace(clean)
	if s == "" {
		return fallback
	}
	runes := []rune(s)
	if len(runes) > 72 {
		return string(runes[:72]) + "…"
	}
	return s
}

func parseFlexibleMillis(v any) int64 {
	switch tv := v.(type) {
	case float64:
		n := int64(tv)
		if n > 0 && n < 10_000_000_000 {
			return n * 1000
		}
		return n
	case int64:
		if tv > 0 && tv < 10_000_000_000 {
			return tv * 1000
		}
		return tv
	case string:
		s := strings.TrimSpace(tv)
		if s == "" {
			return 0
		}
		if n, err := strconv.ParseInt(s, 10, 64); err == nil {
			if n > 0 && n < 10_000_000_000 {
				return n * 1000
			}
			return n
		}
		if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
			return t.UnixMilli()
		}
		if t, err := time.Parse(time.RFC3339, s); err == nil {
			return t.UnixMilli()
		}
	}
	return 0
}

type agentBinaryEntry struct {
	installed bool
	expiresAt time.Time
}

var agentBinaryCache = struct {
	sync.RWMutex
	entries map[string]agentBinaryEntry
}{entries: make(map[string]agentBinaryEntry)}

func checkAgentBinary(bin string) bool {
	agentBinaryCache.RLock()
	entry := agentBinaryCache.entries[bin]
	agentBinaryCache.RUnlock()
	if time.Now().Before(entry.expiresAt) {
		return entry.installed
	}

	agentBinaryCache.Lock()
	defer agentBinaryCache.Unlock()
	entry = agentBinaryCache.entries[bin]
	if time.Now().Before(entry.expiresAt) {
		return entry.installed
	}
	installed := findAgentBinary(bin)
	agentBinaryCache.entries[bin] = agentBinaryEntry{installed, time.Now().Add(60 * time.Second)}
	return installed
}

func findAgentBinary(bin string) bool {
	if _, err := exec.LookPath(bin); err == nil {
		return true
	}
	if runtime.GOOS == "windows" {
		for _, ext := range []string{".exe", ".cmd", ".ps1"} {
			if _, err := exec.LookPath(bin + ext); err == nil {
				return true
			}
		}
		la := os.Getenv("LOCALAPPDATA")
		ap := os.Getenv("APPDATA")
		cands := []string{
			filepath.Join(ap, "npm", bin+".cmd"),
			filepath.Join(ap, "npm", bin+".ps1"),
			filepath.Join(la, bin, "bin", bin+".exe"),
			filepath.Join(la, "Programs", bin, bin+".exe"),
		}
		for _, c := range cands {
			if st, err := os.Stat(c); err == nil && !st.IsDir() {
				return true
			}
		}
	} else {
		h, _ := os.UserHomeDir()
		for _, d := range []string{filepath.Join(h, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"} {
			if st, err := os.Stat(filepath.Join(d, bin)); err == nil && !st.IsDir() {
				return true
			}
		}
	}
	return false
}

// ListAll scans local conversation stores across Claude Code, Codex, Antigravity, Pi, and OpenCode concurrently.
func ListAll(opts ListOptions) ListResult {
	start := time.Now()
	homeDir, _ := os.UserHomeDir()
	if opts.Limit <= 0 {
		opts.Limit = 250
	}

	var (
		mu       sync.Mutex
		all      []SessionSummary
		counts   = make(map[AgentKind]int)
		wg       sync.WaitGroup
		wantKind = strings.ToLower(strings.TrimSpace(opts.Agent))
	)

	runAdapter := func(kind AgentKind, fn func(string) []SessionSummary) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			items := fn(homeDir)
			mu.Lock()
			counts[kind] = len(items)
			if wantKind == "" || wantKind == "all" || wantKind == string(kind) {
				all = append(all, items...)
			}
			mu.Unlock()
		}()
	}

	runAdapter(AgentClaude, scanClaudeSessions)
	runAdapter(AgentCodex, scanCodexSessions)
	runAdapter(AgentAntigravity, scanAntigravitySessions)
	runAdapter(AgentPi, scanPiSessions)
	runAdapter(AgentOpenCode, scanOpenCodeSessions)
	wg.Wait()

	scannedTotal := len(all)
	q := strings.ToLower(strings.TrimSpace(opts.Query))
	filtered := make([]SessionSummary, 0, len(all))
	for _, s := range all {
		if !opts.IncludeArchive && s.Archived {
			continue
		}
		if opts.Cwd != "" && !sameOrChildPath(s.Cwd, opts.Cwd) {
			continue
		}
		if q != "" {
			hay := strings.ToLower(s.Title + " " + s.Preview + " " + s.Project + " " + s.Cwd + " " + s.GitBranch + " " + s.ID + " " + string(s.Agent) + " " + s.Model)
			if !strings.Contains(hay, q) {
				continue
			}
		}
		filtered = append(filtered, s)
	}

	sort.Slice(filtered, func(i, j int) bool {
		if filtered[i].Pinned != filtered[j].Pinned {
			return filtered[i].Pinned
		}
		return filtered[i].UpdatedAt > filtered[j].UpdatedAt
	})
	if len(filtered) > opts.Limit {
		filtered = filtered[:opts.Limit]
	}

	agentsMeta := []AgentAvailability{
		{Key: string(AgentClaude), Name: "Claude Code", Binary: "claude", Installed: checkAgentBinary("claude"), Count: counts[AgentClaude]},
		{Key: string(AgentCodex), Name: "Codex", Binary: "codex", Installed: checkAgentBinary("codex"), Count: counts[AgentCodex]},
		{Key: string(AgentAntigravity), Name: "Antigravity", Binary: "agy", Installed: checkAgentBinary("agy"), Count: counts[AgentAntigravity]},
		{Key: string(AgentPi), Name: "Pi", Binary: "pi", Installed: checkAgentBinary("pi"), Count: counts[AgentPi]},
		{Key: string(AgentOpenCode), Name: "OpenCode", Binary: "opencode", Installed: checkAgentBinary("opencode"), Count: counts[AgentOpenCode]},
	}

	return ListResult{
		Agents:   agentsMeta,
		Sessions: filtered,
		Scanned:  scannedTotal,
		TookMs:   time.Since(start).Milliseconds(),
	}
}

// ============================================================================
// 1. Claude Code Adapter (~/.claude/projects/<encoded>/<uuid>.jsonl)
// ============================================================================

type claudeHistHint struct {
	project   string
	display   string
	timestamp int64
}

func scanClaudeSessions(homeDir string) []SessionSummary {
	claudeRoot := filepath.Join(homeDir, ".claude")
	projectsDir := filepath.Join(claudeRoot, "projects")
	projEntries, err := os.ReadDir(projectsDir)
	if err != nil {
		return nil
	}

	hints := make(map[string]claudeHistHint)
	if hf, err := os.Open(filepath.Join(claudeRoot, "history.jsonl")); err == nil {
		sc := bufio.NewScanner(hf)
		sc.Buffer(make([]byte, 64*1024), 512*1024)
		for sc.Scan() {
			var row struct {
				SessionID string `json:"sessionId"`
				Project   string `json:"project"`
				Display   string `json:"display"`
				Timestamp int64  `json:"timestamp"`
			}
			if json.Unmarshal(sc.Bytes(), &row) == nil && row.SessionID != "" {
				prev := hints[row.SessionID]
				if prev.project == "" && row.Project != "" {
					prev.project = row.Project
				}
				if prev.display == "" && row.Display != "" && !strings.HasPrefix(row.Display, "/") {
					prev.display = row.Display
				}
				if row.Timestamp > prev.timestamp {
					prev.timestamp = row.Timestamp
				}
				hints[row.SessionID] = prev
			}
		}
		hf.Close()
	}

	type fileJob struct {
		path  string
		mtime int64
		size  int64
	}
	var jobs []fileJob
	for _, pe := range projEntries {
		if !pe.IsDir() {
			continue
		}
		subDir := filepath.Join(projectsDir, pe.Name())
		files, err := os.ReadDir(subDir)
		if err != nil {
			continue
		}
		for _, fe := range files {
			name := fe.Name()
			if fe.IsDir() || !strings.HasSuffix(name, ".jsonl") || strings.HasPrefix(name, "agent-") {
				continue
			}
			info, err := fe.Info()
			if err != nil || info.Size() == 0 {
				continue
			}
			jobs = append(jobs, fileJob{
				path:  filepath.Join(subDir, name),
				mtime: info.ModTime().UnixMilli(),
				size:  info.Size(),
			})
		}
	}
	sort.Slice(jobs, func(i, j int) bool { return jobs[i].mtime > jobs[j].mtime })
	if len(jobs) > 300 {
		jobs = jobs[:300]
	}

	out := make([]SessionSummary, 0, len(jobs))
	for _, jb := range jobs {
		baseID := strings.TrimSuffix(filepath.Base(jb.path), ".jsonl")
		sum := parseClaudeFileSummary(jb.path, baseID, jb.mtime, jb.size, hints[baseID])
		if sum.MessageCount > 0 || sum.Title != "" {
			out = append(out, sum)
		}
	}
	return out
}

func extractClaudeMessageText(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	if raw[0] == '"' {
		var s string
		_ = json.Unmarshal(raw, &s)
		return s
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if json.Unmarshal(raw, &parts) == nil {
		var sb strings.Builder
		for _, p := range parts {
			if p.Type == "text" && p.Text != "" {
				if sb.Len() > 0 {
					sb.WriteByte(' ')
				}
				sb.WriteString(p.Text)
			}
		}
		return sb.String()
	}
	return ""
}

func parseClaudeFileSummary(path, id string, mtime, size int64, hint claudeHistHint) SessionSummary {
	sum := SessionSummary{
		ID:        id,
		Agent:     AgentClaude,
		Cwd:       hint.project,
		FilePath:  path,
		CreatedAt: mtime,
		UpdatedAt: mtime,
		SizeBytes: size,
	}
	f, err := os.Open(path)
	if err != nil {
		return sum
	}
	defer f.Close()

	const maxHeaderBytes = 96 * 1024
	r := io.LimitReader(f, maxHeaderBytes)
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 32*1024), 512*1024)
	linesRead := 0
	var customTitle string
	var firstUser string
	for sc.Scan() {
		linesRead++
		line := sc.Bytes()
		var entry struct {
			Type        string `json:"type"`
			CustomTitle string `json:"customTitle"`
			Summary     string `json:"summary"`
			Cwd         string `json:"cwd"`
			GitBranch   string `json:"gitBranch"`
			Timestamp   any    `json:"timestamp"`
			IsMeta      bool   `json:"isMeta"`
			Message     *struct {
				Role    string          `json:"role"`
				Model   string          `json:"model"`
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		}
		if json.Unmarshal(line, &entry) == nil {
			if ts := parseFlexibleMillis(entry.Timestamp); ts > 0 && (sum.CreatedAt == mtime || ts < sum.CreatedAt) {
				sum.CreatedAt = ts
			}
			if entry.Cwd != "" && sum.Cwd == "" {
				sum.Cwd = entry.Cwd
			}
			if entry.GitBranch != "" && sum.GitBranch == "" {
				sum.GitBranch = entry.GitBranch
			}
			if entry.Type == "custom-title" && entry.CustomTitle != "" {
				customTitle = entry.CustomTitle
			} else if entry.Type == "summary" && entry.Summary != "" && customTitle == "" {
				customTitle = entry.Summary
			}
			if entry.Message != nil {
				if entry.Message.Model != "" && sum.Model == "" {
					sum.Model = entry.Message.Model
				}
				if entry.Type == "user" || entry.Type == "assistant" {
					sum.MessageCount++
				}
				if entry.Type == "user" && !entry.IsMeta && firstUser == "" {
					txt := cleanPromptText(extractClaudeMessageText(entry.Message.Content))
					if txt != "" && !strings.HasPrefix(txt, "<command-name>") && !strings.HasPrefix(txt, "[Request interrupted") {
						firstUser = txt
					}
				}
			}
		}
		if linesRead >= 50 && sum.Cwd != "" && firstUser != "" && sum.Model != "" {
			break
		}
	}
	// Check tail 16 KiB for recent `/rename` custom-title if file > maxHeaderBytes
	if size > maxHeaderBytes && customTitle == "" {
		if _, err := f.Seek(size-16*1024, io.SeekStart); err == nil {
			tailBuf, _ := io.ReadAll(f)
			if bytes.Contains(tailBuf, []byte(`"custom-title"`)) {
				for _, tl := range bytes.Split(tailBuf, []byte{'\n'}) {
					if bytes.Contains(tl, []byte(`"custom-title"`)) {
						var ct struct {
							CustomTitle string `json:"customTitle"`
						}
						if json.Unmarshal(tl, &ct) == nil && ct.CustomTitle != "" {
							customTitle = ct.CustomTitle
						}
					}
				}
			}
		}
	}

	if firstUser == "" && hint.display != "" {
		firstUser = cleanPromptText(hint.display)
	}
	sum.Preview = firstUser
	if customTitle != "" {
		sum.Title = firstLineTitle(customTitle, id)
	} else {
		sum.Title = firstLineTitle(firstUser, "Claude Session "+shortID(id))
	}
	sum.Project = baseProjectName(sum.Cwd)
	return sum
}

// ============================================================================
// 2. OpenAI Codex Adapter (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl)
// ============================================================================

var codexRolloutUUIDRe = regexp.MustCompile(`([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\.jsonl$`)

func scanCodexSessions(homeDir string) []SessionSummary {
	codexRoot := filepath.Join(homeDir, ".codex")
	if st, err := os.Stat(codexRoot); err != nil || !st.IsDir() {
		return nil
	}

	indexNames := make(map[string]string)
	if idxFile, err := os.Open(filepath.Join(codexRoot, "session_index.jsonl")); err == nil {
		sc := bufio.NewScanner(idxFile)
		sc.Buffer(make([]byte, 64*1024), 512*1024)
		for sc.Scan() {
			var row struct {
				ID         string `json:"id"`
				ThreadName string `json:"thread_name"`
			}
			if json.Unmarshal(sc.Bytes(), &row) == nil && row.ID != "" && row.ThreadName != "" {
				indexNames[row.ID] = row.ThreadName
			}
		}
		idxFile.Close()
	}

	type codexFile struct {
		path     string
		mtime    int64
		size     int64
		archived bool
	}
	var files []codexFile
	collectDir := func(root string, archived bool) {
		_ = filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".jsonl") {
				return nil
			}
			info, err := d.Info()
			if err != nil || info.Size() == 0 {
				return nil
			}
			files = append(files, codexFile{
				path:     p,
				mtime:    info.ModTime().UnixMilli(),
				size:     info.Size(),
				archived: archived,
			})
			return nil
		})
	}
	collectDir(filepath.Join(codexRoot, "sessions"), false)
	collectDir(filepath.Join(codexRoot, "archived_sessions"), true)

	sort.Slice(files, func(i, j int) bool { return files[i].mtime > files[j].mtime })
	if len(files) > 300 {
		files = files[:300]
	}

	out := make([]SessionSummary, 0, len(files))
	for _, cf := range files {
		sum := parseCodexFileSummary(cf.path, cf.mtime, cf.size, cf.archived, indexNames)
		if sum.ID != "" {
			out = append(out, sum)
		}
	}
	return out
}

func parseCodexFileSummary(path string, mtime, size int64, archived bool, indexNames map[string]string) SessionSummary {
	id := ""
	if m := codexRolloutUUIDRe.FindStringSubmatch(filepath.Base(path)); len(m) == 2 {
		id = m[1]
	} else {
		id = strings.TrimSuffix(filepath.Base(path), ".jsonl")
	}

	sum := SessionSummary{
		ID:        id,
		Agent:     AgentCodex,
		FilePath:  path,
		CreatedAt: mtime,
		UpdatedAt: mtime,
		Archived:  archived,
		SizeBytes: size,
	}

	f, err := os.Open(path)
	if err != nil {
		return sum
	}
	defer f.Close()

	sc := bufio.NewScanner(io.LimitReader(f, 128*1024))
	sc.Buffer(make([]byte, 32*1024), 512*1024)
	lineNo := 0
	var firstUser string
	for sc.Scan() {
		lineNo++
		line := sc.Bytes()
		var env struct {
			Type    string          `json:"type"`
			Payload json.RawMessage `json:"payload"`
		}
		if json.Unmarshal(line, &env) != nil {
			continue
		}
		switch env.Type {
		case "session_meta":
			var meta struct {
				ID        string `json:"id"`
				SessionID string `json:"session_id"`
				Cwd       string `json:"cwd"`
				Timestamp any    `json:"timestamp"`
				Git       *struct {
					Branch string `json:"branch"`
				} `json:"git"`
			}
			if json.Unmarshal(env.Payload, &meta) == nil {
				if meta.ID != "" {
					sum.ID = meta.ID
				} else if meta.SessionID != "" {
					sum.ID = meta.SessionID
				}
				if meta.Cwd != "" {
					sum.Cwd = meta.Cwd
				}
				if ts := parseFlexibleMillis(meta.Timestamp); ts > 0 {
					sum.CreatedAt = ts
				}
				if meta.Git != nil && meta.Git.Branch != "" {
					sum.GitBranch = meta.Git.Branch
				}
			}
		case "turn_context":
			if sum.Model == "" || sum.Cwd == "" {
				var tc struct {
					Model string `json:"model"`
					Cwd   string `json:"cwd"`
				}
				if json.Unmarshal(env.Payload, &tc) == nil {
					if tc.Model != "" && sum.Model == "" {
						sum.Model = tc.Model
					}
					if tc.Cwd != "" && sum.Cwd == "" {
						sum.Cwd = tc.Cwd
					}
				}
			}
		case "response_item":
			var ri struct {
				Type    string `json:"type"`
				Role    string `json:"role"`
				Content []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			}
			if json.Unmarshal(env.Payload, &ri) == nil && ri.Type == "message" {
				if ri.Role == "user" || ri.Role == "assistant" {
					sum.MessageCount++
				}
				if ri.Role == "user" && firstUser == "" {
					var texts []string
					for _, c := range ri.Content {
						if (c.Type == "input_text" || c.Type == "text") && c.Text != "" {
							cleaned := cleanPromptText(c.Text)
							if cleaned != "" && !strings.HasPrefix(cleaned, "# AGENTS.md") {
								texts = append(texts, cleaned)
							}
						}
					}
					if len(texts) > 0 {
						firstUser = texts[len(texts)-1]
					}
				}
			}
		}
		if lineNo >= 45 && sum.Cwd != "" && firstUser != "" && sum.Model != "" {
			break
		}
	}
	if sum.MessageCount == 0 && size > 0 {
		sum.MessageCount = 1
	}

	sum.Preview = firstUser
	if named := indexNames[sum.ID]; named != "" {
		sum.Title = firstLineTitle(named, sum.ID)
	} else {
		sum.Title = firstLineTitle(firstUser, "Codex Session "+shortID(sum.ID))
	}
	sum.Project = baseProjectName(sum.Cwd)
	return sum
}

// ============================================================================
// 3. Google Antigravity Adapter (~/.gemini/antigravity-cli & ~/.gemini/antigravity)
// ============================================================================

var pbtxtTitleRe = regexp.MustCompile(`title:\s*"((?:[^"\\]|\\.)*)"`)

func unescapePbtxtString(s string) string {
	var out bytes.Buffer
	for i := 0; i < len(s); i++ {
		if s[i] != '\\' || i+1 >= len(s) {
			out.WriteByte(s[i])
			continue
		}
		i++
		switch s[i] {
		case 'n':
			out.WriteByte('\n')
		case 'r':
			out.WriteByte('\r')
		case 't':
			out.WriteByte('\t')
		case '"', '\\', '\'':
			out.WriteByte(s[i])
		case 'x':
			if i+2 < len(s) {
				if v, err := strconv.ParseUint(s[i+1:i+3], 16, 8); err == nil {
					out.WriteByte(byte(v))
					i += 2
					continue
				}
			}
			out.WriteByte(s[i])
		default:
			if s[i] >= '0' && s[i] <= '7' {
				end := i + 1
				for end < len(s) && end < i+3 && s[end] >= '0' && s[end] <= '7' {
					end++
				}
				if v, err := strconv.ParseUint(s[i:end], 8, 8); err == nil {
					out.WriteByte(byte(v))
					i = end - 1
					continue
				}
			}
			out.WriteByte(s[i])
		}
	}
	return out.String()
}

func loadHiddenReviewerSessionIDs(homeDir string) map[string]bool {
	out := make(map[string]bool)
	stateDir := strings.TrimSpace(os.Getenv("HERDR_PLUS_DAEMON_HOME"))
	if stateDir == "" && homeDir != "" {
		stateDir = filepath.Join(homeDir, ".herdr", "plus-daemon")
	}
	if stateDir == "" {
		return out
	}
	raw, err := os.ReadFile(filepath.Join(stateDir, "reviewer_sessions.json"))
	if err != nil {
		return out
	}
	var doc struct {
		IDs map[string]int64 `json:"ids"`
	}
	if json.Unmarshal(raw, &doc) == nil {
		for id := range doc.IDs {
			if id != "" {
				out[id] = true
			}
		}
	}
	return out
}

func scanAntigravitySessions(homeDir string) []SessionSummary {
	hiddenReviewerIDs := loadHiddenReviewerSessionIDs(homeDir)
	roots := []string{
		filepath.Join(homeDir, ".gemini", "antigravity-cli"),
		filepath.Join(homeDir, ".gemini", "antigravity"),
	}
	type agyHint struct {
		workspace string
		display   string
		ts        int64
	}
	type conversation struct {
		id             string
		annotationPath string
		transcriptPath string
		mtime          time.Time
		size           int64
		hint           agyHint
	}
	seen := make(map[string]bool)
	var candidates []conversation

	for _, root := range roots {
		if st, err := os.Stat(root); err != nil || !st.IsDir() {
			continue
		}

		hints := make(map[string]agyHint)
		if hf, err := os.Open(filepath.Join(root, "history.jsonl")); err == nil {
			sc := bufio.NewScanner(hf)
			sc.Buffer(make([]byte, 64*1024), 512*1024)
			for sc.Scan() {
				var row struct {
					ConversationID string `json:"conversationId"`
					Workspace      string `json:"workspace"`
					Display        string `json:"display"`
					Timestamp      any    `json:"timestamp"`
				}
				if json.Unmarshal(sc.Bytes(), &row) == nil && row.ConversationID != "" {
					h := hints[row.ConversationID]
					if row.Workspace != "" {
						h.workspace = row.Workspace
					}
					if h.display == "" && row.Display != "" {
						h.display = row.Display
					}
					if ts := parseFlexibleMillis(row.Timestamp); ts > h.ts {
						h.ts = ts
					}
					hints[row.ConversationID] = h
				}
			}
			hf.Close()
		}

		brainDir := filepath.Join(root, "brain")
		entries, err := os.ReadDir(brainDir)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if !e.IsDir() {
				continue
			}
			id := e.Name()
			if seen[id] || hiddenReviewerIDs[id] {
				continue
			}
			transcriptPath := filepath.Join(brainDir, id, ".system_generated", "logs", "transcript.jsonl")
			tInfo, err := os.Stat(transcriptPath)
			if err != nil {
				// Fallback to brain dir mtime if conversation exists in annotations/conversations
				bInfo, bErr := e.Info()
				if bErr != nil {
					continue
				}
				if _, hasHint := hints[id]; !hasHint {
					continue
				}
				tInfo = bInfo
				transcriptPath = ""
			}
			seen[id] = true
			candidates = append(candidates, conversation{
				id:             id,
				annotationPath: filepath.Join(root, "annotations", id+".pbtxt"),
				transcriptPath: transcriptPath,
				mtime:          tInfo.ModTime(),
				size:           tInfo.Size(),
				hint:           hints[id],
			})
		}
	}

	sort.SliceStable(candidates, func(i, j int) bool { return candidates[i].mtime.After(candidates[j].mtime) })
	const maxConversations = 300
	var out []SessionSummary
	for _, cand := range candidates[:min(len(candidates), maxConversations)] {
		id, transcriptPath, h := cand.id, cand.transcriptPath, cand.hint
		mtime := cand.mtime.UnixMilli()
		if h.ts > mtime {
			mtime = h.ts
		}

		sum := SessionSummary{
			ID:        id,
			Agent:     AgentAntigravity,
			Cwd:       h.workspace,
			FilePath:  transcriptPath,
			CreatedAt: mtime,
			UpdatedAt: mtime,
			SizeBytes: cand.size,
		}

		// Read annotations/<id>.pbtxt if present
		if annRaw, err := os.ReadFile(cand.annotationPath); err == nil {
			annStr := string(annRaw)
			if m := pbtxtTitleRe.FindStringSubmatch(annStr); len(m) == 2 {
				sum.Title = firstLineTitle(unescapePbtxtString(m[1]), "")
			}
			sum.Archived = strings.Contains(annStr, "archived:true") || strings.Contains(annStr, "archived: true")
			sum.Pinned = strings.Contains(annStr, "pinned:true") || strings.Contains(annStr, "pinned: true")
			sum.Starred = strings.Contains(annStr, "starred:true") || strings.Contains(annStr, "starred: true")
		}

		var firstUser string
		if transcriptPath != "" {
			if tf, err := os.Open(transcriptPath); err == nil {
				sc := bufio.NewScanner(io.LimitReader(tf, 96*1024))
				sc.Buffer(make([]byte, 32*1024), 512*1024)
				lines := 0
				for sc.Scan() {
					lines++
					b := sc.Bytes()
					var step struct {
						Source    string `json:"source"`
						Type      string `json:"type"`
						CreatedAt any    `json:"created_at"`
						Model     string `json:"model"`
						Content   string `json:"content"`
					}
					if json.Unmarshal(b, &step) == nil {
						if ts := parseFlexibleMillis(step.CreatedAt); ts > 0 && lines == 1 {
							sum.CreatedAt = ts
						}
						if step.Model != "" && sum.Model == "" {
							sum.Model = step.Model
						}
						isUser := strings.Contains(strings.ToLower(step.Source), "user") || strings.EqualFold(step.Type, "user_input")
						isModel := (strings.EqualFold(step.Source, "model") || strings.EqualFold(step.Source, "assistant")) && !strings.EqualFold(step.Type, "generic")
						if isUser || isModel {
							sum.MessageCount++
						}
						if isUser && firstUser == "" && step.Content != "" {
							firstUser = cleanPromptText(step.Content)
						}
					}
					if lines >= 25 && firstUser != "" && sum.Model != "" {
						break
					}
				}
				tf.Close()
			}
		}

		if firstUser == "" && h.display != "" {
			firstUser = cleanPromptText(h.display)
		}
		if strings.Contains(firstUser, "[herdr-reviewer]") ||
			strings.Contains(sum.Title, "[herdr-reviewer]") ||
			strings.Contains(h.display, "[herdr-reviewer]") {
			continue
		}
		sum.Preview = firstUser
		if sum.Title == "" {
			sum.Title = firstLineTitle(firstUser, "Antigravity "+shortID(id))
		}
		sum.Project = baseProjectName(sum.Cwd)
		out = append(out, sum)
	}
	return out
}

// ============================================================================
// 4. Pi Coding Agent Adapter (~/.pi/agent/sessions/<encoded-dir>/*.jsonl)
// ============================================================================

func scanPiSessions(homeDir string) []SessionSummary {
	piBase := os.Getenv("PI_CODING_AGENT_DIR")
	if piBase == "" {
		piBase = filepath.Join(homeDir, ".pi", "agent")
	}
	sessRoot := filepath.Join(piBase, "sessions")
	if st, err := os.Stat(sessRoot); err != nil || !st.IsDir() {
		return nil
	}

	var files []string
	_ = filepath.WalkDir(sessRoot, func(p string, d os.DirEntry, err error) error {
		if err == nil && !d.IsDir() && strings.HasSuffix(d.Name(), ".jsonl") {
			files = append(files, p)
		}
		return nil
	})

	var out []SessionSummary
	for _, fp := range files {
		info, err := os.Stat(fp)
		if err != nil || info.Size() == 0 {
			continue
		}
		mtime := info.ModTime().UnixMilli()
		f, err := os.Open(fp)
		if err != nil {
			continue
		}
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 64*1024), 2*1024*1024)

		sum := SessionSummary{
			ID:        strings.TrimSuffix(filepath.Base(fp), ".jsonl"),
			Agent:     AgentPi,
			FilePath:  fp,
			CreatedAt: mtime,
			UpdatedAt: mtime,
			SizeBytes: info.Size(),
		}
		parentChildren := make(map[string]int)
		var sessionName, firstUser string
		lineIdx := 0
		for sc.Scan() {
			lineIdx++
			var node struct {
				Type      string `json:"type"`
				ID        string `json:"id"`
				ParentID  string `json:"parentId"`
				Cwd       string `json:"cwd"`
				Name      string `json:"name"`
				ModelID   string `json:"modelId"`
				Timestamp any    `json:"timestamp"`
				Message   *struct {
					Role    string          `json:"role"`
					Content json.RawMessage `json:"content"`
				} `json:"message"`
			}
			if json.Unmarshal(sc.Bytes(), &node) != nil {
				continue
			}
			if node.ParentID != "" {
				parentChildren[node.ParentID]++
				if parentChildren[node.ParentID] > 1 {
					sum.Branched = true
				}
			}
			switch node.Type {
			case "session":
				if node.ID != "" {
					sum.ID = node.ID
				}
				if node.Cwd != "" {
					sum.Cwd = node.Cwd
				}
				if ts := parseFlexibleMillis(node.Timestamp); ts > 0 {
					sum.CreatedAt = ts
				}
			case "session_info":
				if node.Name != "" {
					sessionName = node.Name
				}
			case "model_change":
				if node.ModelID != "" {
					sum.Model = node.ModelID
				}
			case "message":
				if node.Message != nil {
					if node.Message.Role == "user" || node.Message.Role == "assistant" {
						sum.MessageCount++
					}
					if node.Message.Role == "user" && firstUser == "" {
						firstUser = cleanPromptText(extractClaudeMessageText(node.Message.Content))
					}
				}
			}
		}
		f.Close()

		sum.Preview = firstUser
		if sessionName != "" {
			sum.Title = firstLineTitle(sessionName, sum.ID)
		} else {
			sum.Title = firstLineTitle(firstUser, "Pi Session "+shortID(sum.ID))
		}
		sum.Project = baseProjectName(sum.Cwd)
		out = append(out, sum)
	}
	return out
}

// ============================================================================
// 5. OpenCode Adapter (`opencode.db` SQLite + legacy `storage/session/*.json`)
// ============================================================================

func openCodeDataDirs(homeDir string) []string {
	var dirs []string
	if env := os.Getenv("OPENCODE_DATA"); env != "" {
		dirs = append(dirs, env)
	}
	if xdg := os.Getenv("XDG_DATA_HOME"); xdg != "" {
		dirs = append(dirs, filepath.Join(xdg, "opencode"))
	}
	dirs = append(dirs, filepath.Join(homeDir, ".local", "share", "opencode"))
	if la := os.Getenv("LOCALAPPDATA"); la != "" {
		dirs = append(dirs, filepath.Join(la, "opencode"))
	}
	return dirs
}

func scanOpenCodeSessions(homeDir string) []SessionSummary {
	seen := make(map[string]bool)
	var out []SessionSummary

	for _, dir := range openCodeDataDirs(homeDir) {
		// A) Generation-2 SQLite `opencode.db`
		dbPath := filepath.Join(dir, "opencode.db")
		if st, err := os.Stat(dbPath); err == nil && !st.IsDir() {
			for _, item := range queryOpenCodeSQLiteSummaries(dbPath) {
				if !seen[item.ID] {
					seen[item.ID] = true
					out = append(out, item)
				}
			}
		}

		// B) Generation-1 JSON tree `storage/session/**/*.json`
		sessDir := filepath.Join(dir, "storage", "session")
		if st, err := os.Stat(sessDir); err == nil && st.IsDir() {
			_ = filepath.WalkDir(sessDir, func(p string, d os.DirEntry, err error) error {
				if err != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".json") {
					return nil
				}
				raw, err := os.ReadFile(p)
				if err != nil {
					return nil
				}
				var rec struct {
					ID        string `json:"id"`
					ParentID  string `json:"parentID"`
					Title     string `json:"title"`
					Directory string `json:"directory"`
					Time      struct {
						Created  int64 `json:"created"`
						Updated  int64 `json:"updated"`
						Archived int64 `json:"archived"`
					} `json:"time"`
				}
				if json.Unmarshal(raw, &rec) != nil || rec.ID == "" || rec.ParentID != "" || seen[rec.ID] {
					return nil
				}
				seen[rec.ID] = true
				info, _ := d.Info()
				var sz int64
				if info != nil {
					sz = info.Size()
				}
				updated := parseFlexibleMillis(rec.Time.Updated)
				created := parseFlexibleMillis(rec.Time.Created)
				if updated == 0 && info != nil {
					updated = info.ModTime().UnixMilli()
				}
				if created == 0 {
					created = updated
				}
				out = append(out, SessionSummary{
					ID:        rec.ID,
					Agent:     AgentOpenCode,
					Title:     firstLineTitle(rec.Title, "OpenCode "+shortID(rec.ID)),
					Cwd:       rec.Directory,
					Project:   baseProjectName(rec.Directory),
					FilePath:  p,
					CreatedAt: created,
					UpdatedAt: updated,
					Archived:  rec.Time.Archived > 0,
					SizeBytes: sz,
				})
				return nil
			})
		}
	}
	return out
}

func queryOpenCodeSQLiteSummaries(dbPath string) []SessionSummary {
	pyExe := findPythonBinary()
	if pyExe == "" {
		return nil
	}
	pyScript := `
import json, sqlite3, sys
db = sys.argv[1]
con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=1.5)
cur = con.cursor()
cols = {r[1] for r in cur.execute("PRAGMA table_info(session)").fetchall()}
if not cols:
    print("[]"); sys.exit(0)
sel_parent = "parent_id" if "parent_id" in cols else "NULL"
sel_arch = "time_archived" if "time_archived" in cols else "0"
sel_model = "model" if "model" in cols else "''"
q = f"""
SELECT s.id, COALESCE(s.title,''), COALESCE(s.directory,''), COALESCE({sel_model},''),
       COALESCE(s.time_created,0), COALESCE(s.time_updated,0), COALESCE({sel_arch},0),
       (SELECT COUNT(1) FROM message m WHERE m.session_id = s.id)
FROM session s
WHERE ({sel_parent} IS NULL OR {sel_parent} = '')
ORDER BY s.time_updated DESC LIMIT 200
"""
out = []
for r in cur.execute(q):
    out.append({"id":r[0],"title":r[1],"dir":r[2],"model":str(r[3]),"tc":r[4],"tu":r[5],"ta":r[6],"mc":r[7]})
print(json.dumps(out))
`
	ctx, cancel := context.WithTimeout(context.Background(), 2500*time.Millisecond)
	defer cancel()
	cmd := exec.CommandContext(ctx, pyExe, "-c", pyScript, dbPath)
	proc.HideWindow(cmd)
	raw, err := cmd.Output()
	if err != nil {
		return nil
	}
	var rows []struct {
		ID    string `json:"id"`
		Title string `json:"title"`
		Dir   string `json:"dir"`
		Model string `json:"model"`
		TC    int64  `json:"tc"`
		TU    int64  `json:"tu"`
		TA    int64  `json:"ta"`
		MC    int    `json:"mc"`
	}
	if json.Unmarshal(raw, &rows) != nil {
		return nil
	}
	out := make([]SessionSummary, 0, len(rows))
	for _, r := range rows {
		modelName := r.Model
		if strings.HasPrefix(modelName, "{") {
			var mo map[string]any
			if json.Unmarshal([]byte(modelName), &mo) == nil {
				if idStr, ok := mo["id"].(string); ok {
					modelName = idStr
				} else if mStr, ok := mo["modelID"].(string); ok {
					modelName = mStr
				}
			}
		}
		out = append(out, SessionSummary{
			ID:           r.ID,
			Agent:        AgentOpenCode,
			Title:        firstLineTitle(r.Title, "OpenCode "+shortID(r.ID)),
			Cwd:          r.Dir,
			Project:      baseProjectName(r.Dir),
			Model:        modelName,
			FilePath:     dbPath,
			CreatedAt:    parseFlexibleMillis(r.TC),
			UpdatedAt:    parseFlexibleMillis(r.TU),
			MessageCount: r.MC,
			Archived:     r.TA > 0,
		})
	}
	return out
}

func findPythonBinary() string {
	for _, name := range []string{"python3", "python"} {
		if p, err := exec.LookPath(name); err == nil {
			return p
		}
	}
	return ""
}

// ============================================================================
// Transcript Reader & Session Delete
// ============================================================================

func ReadTranscript(agentStr, sessionID, explicitPath string, maxTurns int) (*SessionDetail, error) {
	if maxTurns <= 0 {
		maxTurns = 120
	}
	// Resolve session summary first if path is omitted
	var summary SessionSummary
	res := ListAll(ListOptions{Agent: agentStr, IncludeArchive: true, Limit: 500})
	for _, s := range res.Sessions {
		if s.ID == sessionID || (explicitPath != "" && s.FilePath == explicitPath) {
			summary = s
			break
		}
	}
	if summary.ID == "" {
		summary = SessionSummary{
			ID:       sessionID,
			Agent:    AgentKind(strings.ToLower(agentStr)),
			Title:    sessionID,
			FilePath: explicitPath,
		}
	}
	targetPath := explicitPath
	if targetPath == "" {
		targetPath = summary.FilePath
	}

	var turns []TranscriptTurn
	var err error
	switch summary.Agent {
	case AgentClaude:
		turns, err = readClaudeTurns(targetPath)
	case AgentCodex:
		turns, err = readCodexTurns(targetPath)
	case AgentAntigravity:
		turns, err = readAntigravityTurns(targetPath)
	case AgentPi:
		turns, err = readPiTurns(targetPath)
	case AgentOpenCode:
		turns, err = readOpenCodeTurns(summary.ID, targetPath)
	default:
		return nil, fmt.Errorf("unsupported agent %q", summary.Agent)
	}
	if err != nil {
		return nil, err
	}
	if len(turns) > maxTurns {
		turns = turns[len(turns)-maxTurns:]
	}
	return &SessionDetail{Summary: summary, Turns: turns}, nil
}

func readClaudeTurns(path string) ([]TranscriptTurn, error) {
	if path == "" {
		return nil, errors.New("missing claude session file path")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	var turns []TranscriptTurn
	for sc.Scan() {
		var entry struct {
			Type      string `json:"type"`
			IsMeta    bool   `json:"isMeta"`
			Timestamp any    `json:"timestamp"`
			Message   *struct {
				Role    string          `json:"role"`
				Model   string          `json:"model"`
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		}
		if json.Unmarshal(sc.Bytes(), &entry) != nil || entry.Message == nil || entry.IsMeta {
			continue
		}
		if entry.Type != "user" && entry.Type != "assistant" {
			continue
		}
		turn := TranscriptTurn{
			Role:      entry.Message.Role,
			Model:     entry.Message.Model,
			Timestamp: parseFlexibleMillis(entry.Timestamp),
		}
		if len(entry.Message.Content) > 0 && entry.Message.Content[0] == '"' {
			var s string
			_ = json.Unmarshal(entry.Message.Content, &s)
			turn.Text = strings.TrimSpace(s)
		} else {
			var blocks []struct {
				Type     string `json:"type"`
				Text     string `json:"text"`
				Thinking string `json:"thinking"`
				Name     string `json:"name"`
			}
			if json.Unmarshal(entry.Message.Content, &blocks) == nil {
				var texts, thoughts []string
				for _, b := range blocks {
					switch b.Type {
					case "text":
						if strings.TrimSpace(b.Text) != "" {
							texts = append(texts, strings.TrimSpace(b.Text))
						}
					case "thinking":
						if strings.TrimSpace(b.Thinking) != "" {
							thoughts = append(thoughts, strings.TrimSpace(b.Thinking))
						}
					case "tool_use":
						if b.Name != "" {
							turn.Tools = append(turn.Tools, b.Name)
						}
					}
				}
				turn.Text = strings.Join(texts, "\n\n")
				turn.Thinking = strings.Join(thoughts, "\n")
			}
		}
		if turn.Text == "" && len(turn.Tools) == 0 {
			continue
		}
		turns = append(turns, turn)
	}
	return turns, nil
}

func readCodexTurns(path string) ([]TranscriptTurn, error) {
	if path == "" {
		return nil, errors.New("missing codex rollout path")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	var turns []TranscriptTurn
	for sc.Scan() {
		var env struct {
			Timestamp any             `json:"timestamp"`
			Type      string          `json:"type"`
			Payload   json.RawMessage `json:"payload"`
		}
		if json.Unmarshal(sc.Bytes(), &env) != nil || env.Type != "response_item" {
			continue
		}
		var ri struct {
			Type    string `json:"type"`
			Role    string `json:"role"`
			Name    string `json:"name"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		}
		if json.Unmarshal(env.Payload, &ri) != nil {
			continue
		}
		if ri.Type == "function_call" || ri.Type == "custom_tool_call" {
			if len(turns) > 0 && turns[len(turns)-1].Role == "assistant" && ri.Name != "" {
				turns[len(turns)-1].Tools = append(turns[len(turns)-1].Tools, ri.Name)
			}
			continue
		}
		if ri.Type != "message" || (ri.Role != "user" && ri.Role != "assistant") {
			continue
		}
		var parts []string
		for _, c := range ri.Content {
			if c.Text == "" {
				continue
			}
			cleaned := strings.TrimSpace(envTagRe.ReplaceAllString(c.Text, ""))
			if cleaned == "" || strings.HasPrefix(cleaned, "# AGENTS.md") {
				continue
			}
			parts = append(parts, cleaned)
		}
		if len(parts) == 0 {
			continue
		}
		turns = append(turns, TranscriptTurn{
			Role:      ri.Role,
			Text:      strings.Join(parts, "\n\n"),
			Timestamp: parseFlexibleMillis(env.Timestamp),
		})
	}
	return turns, nil
}

func readAntigravityTurns(path string) ([]TranscriptTurn, error) {
	if path == "" {
		return nil, nil
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	var turns []TranscriptTurn
	for sc.Scan() {
		var step struct {
			Source    string `json:"source"`
			Type      string `json:"type"`
			CreatedAt any    `json:"created_at"`
			Model     string `json:"model"`
			Content   string `json:"content"`
			Thinking  string `json:"thinking"`
			ToolCalls []struct {
				Name string `json:"name"`
			} `json:"tool_calls"`
		}
		if json.Unmarshal(sc.Bytes(), &step) != nil {
			continue
		}
		role := ""
		srcLow := strings.ToLower(step.Source)
		typLow := strings.ToLower(step.Type)
		if strings.Contains(srcLow, "user") || typLow == "user_input" {
			role = "user"
		} else if (srcLow == "model" || srcLow == "assistant") && typLow != "generic" {
			role = "assistant"
		}
		if role == "" {
			continue
		}
		txt := strings.TrimSpace(step.Content)
		if role == "user" {
			if m := userReqTagRe.FindStringSubmatch(txt); len(m) == 2 {
				txt = strings.TrimSpace(m[1])
			}
		}
		var tools []string
		for _, tc := range step.ToolCalls {
			if tc.Name != "" {
				tools = append(tools, tc.Name)
			}
		}
		if txt == "" && len(tools) == 0 && step.Thinking == "" {
			continue
		}
		turns = append(turns, TranscriptTurn{
			Role:      role,
			Text:      txt,
			Thinking:  strings.TrimSpace(step.Thinking),
			Tools:     tools,
			Model:     step.Model,
			Timestamp: parseFlexibleMillis(step.CreatedAt),
		})
	}
	return turns, nil
}

func readPiTurns(path string) ([]TranscriptTurn, error) {
	if path == "" {
		return nil, errors.New("missing pi session path")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	var turns []TranscriptTurn
	for sc.Scan() {
		var node struct {
			Type      string `json:"type"`
			Timestamp any    `json:"timestamp"`
			Message   *struct {
				Role    string          `json:"role"`
				Content json.RawMessage `json:"content"`
			} `json:"message"`
		}
		if json.Unmarshal(sc.Bytes(), &node) != nil || node.Type != "message" || node.Message == nil {
			continue
		}
		if node.Message.Role != "user" && node.Message.Role != "assistant" {
			continue
		}
		turn := TranscriptTurn{
			Role:      node.Message.Role,
			Timestamp: parseFlexibleMillis(node.Timestamp),
		}
		if len(node.Message.Content) > 0 && node.Message.Content[0] == '"' {
			var s string
			_ = json.Unmarshal(node.Message.Content, &s)
			turn.Text = strings.TrimSpace(s)
		} else {
			var blocks []struct {
				Type     string `json:"type"`
				Text     string `json:"text"`
				Thinking string `json:"thinking"`
				Name     string `json:"name"`
			}
			if json.Unmarshal(node.Message.Content, &blocks) == nil {
				var texts, thoughts []string
				for _, b := range blocks {
					switch b.Type {
					case "text":
						if strings.TrimSpace(b.Text) != "" {
							texts = append(texts, strings.TrimSpace(b.Text))
						}
					case "thinking":
						if strings.TrimSpace(b.Thinking) != "" {
							thoughts = append(thoughts, strings.TrimSpace(b.Thinking))
						}
					case "toolCall", "tool_use":
						if b.Name != "" {
							turn.Tools = append(turn.Tools, b.Name)
						}
					}
				}
				turn.Text = strings.Join(texts, "\n\n")
				turn.Thinking = strings.Join(thoughts, "\n")
			}
		}
		if turn.Text == "" && len(turn.Tools) == 0 {
			continue
		}
		turns = append(turns, turn)
	}
	return turns, nil
}

func readOpenCodeTurns(sessionID, path string) ([]TranscriptTurn, error) {
	if strings.HasSuffix(path, "opencode.db") {
		pyExe := findPythonBinary()
		if pyExe == "" {
			return nil, errors.New("python3 required to read opencode.db")
		}
		pyScript := `
import json, sqlite3, sys
db, sid = sys.argv[1], sys.argv[2]
con = sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=1.5)
cur = con.cursor()
msgs = cur.execute("SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created ASC LIMIT 200", (sid,)).fetchall()
parts_by_msg = {}
for mid, pdata in cur.execute("SELECT message_id, data FROM part WHERE session_id = ? ORDER BY time_created ASC", (sid,)):
    parts_by_msg.setdefault(mid, []).append(pdata)
out = []
for mid, tc, mdata in msgs:
    try: md = json.loads(mdata)
    except: md = {}
    role = md.get("role", "assistant")
    texts, thoughts, tools = [], [], []
    for pr in parts_by_msg.get(mid, []):
        try: pd = json.loads(pr)
        except: continue
        pt = pd.get("type")
        if pt == "text" and pd.get("text"): texts.append(pd["text"])
        elif pt == "reasoning" and pd.get("text"): thoughts.append(pd["text"])
        elif pt == "tool" and pd.get("tool"): tools.append(str(pd["tool"]))
    if texts or tools:
        out.append({"role": role, "text": "\n\n".join(texts), "thinking": "\n".join(thoughts), "tools": tools, "timestamp": tc or 0})
print(json.dumps(out))
`
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, pyExe, "-c", pyScript, path, sessionID)
		proc.HideWindow(cmd)
		raw, err := cmd.Output()
		if err != nil {
			return nil, err
		}
		var turns []TranscriptTurn
		_ = json.Unmarshal(raw, &turns)
		return turns, nil
	}

	// Legacy JSON storage (`storage/message/<sessionID>/*.json` + `storage/part/<msgID>/*.json`)
	if path == "" {
		return nil, nil
	}
	storageRoot := filepath.Dir(filepath.Dir(filepath.Dir(path))) // .../storage
	msgDir := filepath.Join(storageRoot, "message", sessionID)
	entries, err := os.ReadDir(msgDir)
	if err != nil {
		return nil, nil
	}
	var turns []TranscriptTurn
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		raw, err := os.ReadFile(filepath.Join(msgDir, e.Name()))
		if err != nil {
			continue
		}
		var m struct {
			ID   string `json:"id"`
			Role string `json:"role"`
			Time struct {
				Created int64 `json:"created"`
			} `json:"time"`
		}
		if json.Unmarshal(raw, &m) != nil || m.ID == "" {
			continue
		}
		partDir := filepath.Join(storageRoot, "part", m.ID)
		pEntries, _ := os.ReadDir(partDir)
		var texts, tools []string
		for _, pe := range pEntries {
			pRaw, err := os.ReadFile(filepath.Join(partDir, pe.Name()))
			if err != nil {
				continue
			}
			var pt struct {
				Type string `json:"type"`
				Text string `json:"text"`
				Tool string `json:"tool"`
			}
			if json.Unmarshal(pRaw, &pt) == nil {
				if pt.Type == "text" && pt.Text != "" {
					texts = append(texts, pt.Text)
				} else if pt.Type == "tool" && pt.Tool != "" {
					tools = append(tools, pt.Tool)
				}
			}
		}
		if len(texts) > 0 || len(tools) > 0 {
			turns = append(turns, TranscriptTurn{
				Role:      m.Role,
				Text:      strings.Join(texts, "\n\n"),
				Tools:     tools,
				Timestamp: parseFlexibleMillis(m.Time.Created),
			})
		}
	}
	sort.Slice(turns, func(i, j int) bool { return turns[i].Timestamp < turns[j].Timestamp })
	return turns, nil
}

func isSafeSessionID(id string) bool {
	if id == "" || id == "." || id == ".." {
		return false
	}
	return !strings.ContainsAny(id, `/\:`) && !strings.Contains(id, "..")
}

func pruneJSONLBySubstring(jsonlPath, needle string) {
	if needle == "" {
		return
	}
	raw, err := os.ReadFile(jsonlPath)
	if err != nil || !bytes.Contains(raw, []byte(needle)) {
		return
	}
	lines := bytes.Split(raw, []byte{'\n'})
	var out [][]byte
	changed := false
	for _, line := range lines {
		if len(bytes.TrimSpace(line)) > 0 && bytes.Contains(line, []byte(needle)) {
			changed = true
			continue
		}
		out = append(out, line)
	}
	if !changed {
		return
	}
	joined := bytes.Join(out, []byte{'\n'})
	tmp := jsonlPath + ".tmp"
	if os.WriteFile(tmp, joined, 0600) == nil {
		_ = os.Rename(tmp, jsonlPath)
	}
}

func DeleteSession(agentStr, sessionID, explicitPath string) error {
	kind := AgentKind(strings.ToLower(strings.TrimSpace(agentStr)))
	sessionID = strings.TrimSpace(sessionID)
	homeDir, _ := os.UserHomeDir()

	switch kind {
	case AgentClaude:
		removed := false
		if explicitPath != "" && strings.HasSuffix(explicitPath, ".jsonl") {
			if err := os.Remove(explicitPath); err == nil || os.IsNotExist(err) {
				removed = true
			}
			// Remove optional companion folder `<proj>/<sessionID>`
			compDir := strings.TrimSuffix(explicitPath, ".jsonl")
			_ = os.RemoveAll(compDir)
		}
		if !removed && isSafeSessionID(sessionID) {
			projRoot := filepath.Join(homeDir, ".claude", "projects")
			if entries, err := os.ReadDir(projRoot); err == nil {
				for _, e := range entries {
					if !e.IsDir() {
						continue
					}
					cand := filepath.Join(projRoot, e.Name(), sessionID+".jsonl")
					if st, err := os.Stat(cand); err == nil && !st.IsDir() {
						if os.Remove(cand) == nil {
							removed = true
						}
						_ = os.RemoveAll(filepath.Join(projRoot, e.Name(), sessionID))
					}
				}
			}
		}
		if isSafeSessionID(sessionID) {
			pruneJSONLBySubstring(filepath.Join(homeDir, ".claude", "history.jsonl"), sessionID)
		}
		if !removed {
			return errors.New("could not find Claude session file to delete")
		}
		return nil

	case AgentPi:
		if explicitPath != "" && strings.HasSuffix(explicitPath, ".jsonl") {
			if err := os.Remove(explicitPath); err == nil {
				return nil
			}
		}
		if isSafeSessionID(sessionID) {
			piRoot := filepath.Join(homeDir, ".pi", "agent", "sessions")
			var removed bool
			_ = filepath.WalkDir(piRoot, func(p string, d os.DirEntry, err error) error {
				if err == nil && !d.IsDir() && strings.HasSuffix(d.Name(), ".jsonl") && strings.Contains(d.Name(), sessionID) {
					if os.Remove(p) == nil {
						removed = true
					}
				}
				return nil
			})
			if removed {
				return nil
			}
		}
		return errors.New("could not find Pi session file to delete")

	case AgentCodex:
		removed := false
		if checkAgentBinary("codex") && isSafeSessionID(sessionID) {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			cmd := exec.CommandContext(ctx, "codex", "delete", sessionID)
			proc.HideWindow(cmd)
			if cmd.Run() == nil {
				removed = true
			}
			cancel()
		}
		if explicitPath != "" && strings.HasSuffix(explicitPath, ".jsonl") {
			if err := os.Remove(explicitPath); err == nil {
				removed = true
			}
		}
		if !removed && isSafeSessionID(sessionID) {
			for _, sub := range []string{"sessions", "archived_sessions"} {
				_ = filepath.WalkDir(filepath.Join(homeDir, ".codex", sub), func(p string, d os.DirEntry, err error) error {
					if err == nil && !d.IsDir() && strings.HasSuffix(d.Name(), ".jsonl") && strings.Contains(d.Name(), sessionID) {
						if os.Remove(p) == nil {
							removed = true
						}
					}
					return nil
				})
			}
		}
		if isSafeSessionID(sessionID) {
			pruneJSONLBySubstring(filepath.Join(homeDir, ".codex", "session_index.jsonl"), sessionID)
		}
		if !removed {
			return errors.New("could not delete Codex session")
		}
		return nil

	case AgentAntigravity:
		if !isSafeSessionID(sessionID) {
			return errors.New("invalid Antigravity conversation ID")
		}
		removedAny := false
		var lockErr error

		// 1. Invoke native `agy conversations clean -y <id>` if available
		if checkAgentBinary("agy") {
			ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
			cmd := exec.CommandContext(ctx, "agy", "conversations", "clean", "-y", sessionID)
			proc.HideWindow(cmd)
			if cmd.Run() == nil {
				removedAny = true
			}
			cancel()
		}

		// 2. Clean all local artifacts across both CLI & IDE Antigravity directories
		roots := []string{
			filepath.Join(homeDir, ".gemini", "antigravity-cli"),
			filepath.Join(homeDir, ".gemini", "antigravity"),
		}
		if explicitPath != "" {
			// explicitPath may be `<root>/brain/<id>/.system_generated/logs/transcript.jsonl`
			candConvDir := filepath.Dir(filepath.Dir(filepath.Dir(explicitPath)))
			if filepath.Base(candConvDir) == sessionID {
				candRoot := filepath.Dir(filepath.Dir(candConvDir))
				roots = append([]string{candRoot}, roots...)
			}
		}

		seenRoot := make(map[string]bool)
		for _, root := range roots {
			cleanRoot := filepath.Clean(root)
			if seenRoot[cleanRoot] {
				continue
			}
			seenRoot[cleanRoot] = true

			brainConvDir := filepath.Join(cleanRoot, "brain", sessionID)
			if _, err := os.Stat(brainConvDir); err == nil {
				if err := os.RemoveAll(brainConvDir); err != nil {
					lockErr = err
				} else {
					removedAny = true
				}
			}

			for _, ext := range []string{".db", ".db-wal", ".db-shm", ".pb"} {
				dbFile := filepath.Join(cleanRoot, "conversations", sessionID+ext)
				if _, err := os.Stat(dbFile); err == nil {
					if err := os.Remove(dbFile); err != nil {
						lockErr = err
					} else {
						removedAny = true
					}
				}
			}

			annFile := filepath.Join(cleanRoot, "annotations", sessionID+".pbtxt")
			if _, err := os.Stat(annFile); err == nil {
				if os.Remove(annFile) == nil {
					removedAny = true
				}
			}

			pruneJSONLBySubstring(filepath.Join(cleanRoot, "history.jsonl"), sessionID)
		}

		// Verify brain/<id> is actually gone; if locked on Windows by a running session, give a clear message
		for r := range seenRoot {
			if _, err := os.Stat(filepath.Join(r, "brain", sessionID)); err == nil {
				return errors.New("该会话正在当前活跃终端中运行（文件被占用），请先关闭对应终端后再删除 / Session is currently in use")
			}
		}
		if !removedAny && lockErr != nil {
			return fmt.Errorf("failed to delete Antigravity session: %w", lockErr)
		}
		return nil

	case AgentOpenCode:
		if explicitPath != "" && strings.HasSuffix(explicitPath, ".json") {
			return os.Remove(explicitPath)
		}
		if checkAgentBinary("opencode") && isSafeSessionID(sessionID) {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			cmd := exec.CommandContext(ctx, "opencode", "session", "delete", sessionID)
			proc.HideWindow(cmd)
			err := cmd.Run()
			cancel()
			if err == nil {
				return nil
			}
		}
		if strings.HasSuffix(explicitPath, "opencode.db") && isSafeSessionID(sessionID) {
			if pyExe := findPythonBinary(); pyExe != "" {
				pyDel := `import sqlite3, sys; con=sqlite3.connect(sys.argv[1], timeout=2.0); sid=sys.argv[2]; con.execute("DELETE FROM part WHERE session_id=?", (sid,)); con.execute("DELETE FROM message WHERE session_id=?", (sid,)); con.execute("DELETE FROM session WHERE id=?", (sid,)); con.commit()`
				ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
				cmd := exec.CommandContext(ctx, pyExe, "-c", pyDel, explicitPath, sessionID)
				proc.HideWindow(cmd)
				err := cmd.Run()
				cancel()
				if err == nil {
					return nil
				}
			}
		}
		return errors.New("cannot delete OpenCode session")

	default:
		return fmt.Errorf("unsupported agent %q", agentStr)
	}
}

func shortID(id string) string {
	if len(id) <= 8 {
		return id
	}
	return id[:8]
}

var _ = io.EOF
