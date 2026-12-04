package sessions_test

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/sessions"
)

func TestAntigravityScanCapsConversationsByMtime(t *testing.T) {
	fakeHome := t.TempDir()
	t.Setenv("USERPROFILE", fakeHome)
	t.Setenv("HOME", fakeHome)
	root := filepath.Join(fakeHome, ".gemini", "antigravity-cli")
	var history strings.Builder
	for i := 0; i <= 300; i++ {
		id := fmt.Sprintf("conversation-%03d", i)
		dir := filepath.Join(root, "brain", id)
		if err := os.MkdirAll(dir, 0755); err != nil {
			t.Fatal(err)
		}
		mtime := time.Unix(1764600000+int64(i), 0)
		if err := os.Chtimes(dir, mtime, mtime); err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(&history, "{\"conversationId\":%q}\n", id)
	}
	if err := os.WriteFile(filepath.Join(root, "history.jsonl"), []byte(history.String()), 0644); err != nil {
		t.Fatal(err)
	}

	res := sessions.ListAll(sessions.ListOptions{Agent: "antigravity", Limit: 301})
	if res.Scanned != 300 || len(res.Sessions) != 300 {
		t.Fatalf("expected 300 Antigravity conversations, scanned %d and returned %d", res.Scanned, len(res.Sessions))
	}
	if first, last := res.Sessions[0].ID, res.Sessions[299].ID; first != "conversation-300" || last != "conversation-001" {
		t.Fatalf("expected the newest 300 conversations, got endpoints %s and %s", first, last)
	}
}

func TestFiveAgentSessionParsers(t *testing.T) {
	fakeHome := t.TempDir()
	t.Setenv("USERPROFILE", fakeHome)
	t.Setenv("HOME", fakeHome)
	t.Setenv("LOCALAPPDATA", filepath.Join(fakeHome, "AppData", "Local"))

	// 1. Claude Code fixture
	claudeDir := filepath.Join(fakeHome, ".claude", "projects", "C--demo-proj")
	_ = os.MkdirAll(claudeDir, 0755)
	claudeFile := filepath.Join(claudeDir, "11111111-2222-3333-4444-555555555555.jsonl")
	_ = os.WriteFile(claudeFile, []byte(
		`{"type":"user","cwd":"C:\\demo\\proj","gitBranch":"main","timestamp":"2026-12-01T10:00:00Z","message":{"role":"user","content":"Refactor auth middleware"}}`+"\n"+
			`{"type":"assistant","timestamp":"2026-12-01T10:00:05Z","message":{"role":"assistant","model":"claude-opus-4-6","content":[{"type":"text","text":"Done refactoring middleware."}]}}`+"\n",
	), 0644)

	// 2. Codex fixture
	codexDir := filepath.Join(fakeHome, ".codex", "sessions", "2026", "12", "01")
	_ = os.MkdirAll(codexDir, 0755)
	codexFile := filepath.Join(codexDir, "rollout-2026-12-01T10-00-00-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jsonl")
	_ = os.WriteFile(codexFile, []byte(
		`{"type":"session_meta","payload":{"id":"aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee","cwd":"C:\\demo\\proj","timestamp":"2026-12-01T11:00:00Z","git":{"branch":"feat/codex"}}}`+"\n"+
			`{"type":"turn_context","payload":{"model":"gpt-5-codex","cwd":"C:\\demo\\proj"}}`+"\n"+
			`{"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":"<environment_context>ctx</environment_context>\nFix race condition in worker pool"}]}}`+"\n",
	), 0644)

	// 3. Antigravity fixture
	agyId := "99999999-8888-7777-6666-555555555555"
	agyRoot := filepath.Join(fakeHome, ".gemini", "antigravity-cli")
	agyLogs := filepath.Join(agyRoot, "brain", agyId, ".system_generated", "logs")
	agyAnn := filepath.Join(agyRoot, "annotations")
	_ = os.MkdirAll(agyLogs, 0755)
	_ = os.MkdirAll(agyAnn, 0755)
	_ = os.WriteFile(filepath.Join(agyRoot, "history.jsonl"), []byte(
		`{"conversationId":"`+agyId+`","workspace":"C:\\demo\\proj","display":"Build One-Herd mesh","timestamp":1764600000000}`+"\n",
	), 0644)
	_ = os.WriteFile(filepath.Join(agyAnn, agyId+".pbtxt"), []byte(`title:"One-Herd Mesh Design"  pinned:true`), 0644)
	_ = os.WriteFile(filepath.Join(agyLogs, "transcript.jsonl"), []byte(
		`{"step_index":0,"source":"user","type":"user_input","created_at":"2026-12-01T12:00:00Z","content":"<USER_REQUEST>\nBuild One-Herd mesh\n</USER_REQUEST>"}`+"\n"+
			`{"step_index":1,"source":"model","created_at":"2026-12-01T12:00:10Z","model":"gemini-2.5-pro","content":"Implemented mesh daemon."}`+"\n",
	), 0644)

	// 4. Pi Coding Agent fixture (with tree branching!)
	piDir := filepath.Join(fakeHome, ".pi", "agent", "sessions", "--demo-proj--")
	_ = os.MkdirAll(piDir, 0755)
	piFile := filepath.Join(piDir, "2026-12-01_pi-tree.jsonl")
	_ = os.WriteFile(piFile, []byte(
		`{"type":"session","version":3,"id":"pi-sess-001","timestamp":"2026-12-01T13:00:00Z","cwd":"C:\\demo\\proj"}`+"\n"+
			`{"type":"model_change","modelId":"claude-sonnet-4-5"}`+"\n"+
			`{"type":"message","id":"m1","parentId":"","message":{"role":"user","content":"Implement tree session parser"}}`+"\n"+
			`{"type":"message","id":"m2a","parentId":"m1","message":{"role":"assistant","content":"Branch A reply"}}`+"\n"+
			`{"type":"message","id":"m2b","parentId":"m1","message":{"role":"assistant","content":"Branch B reply"}}`+"\n",
	), 0644)

	// 5. OpenCode JSON storage fixture
	ocSessDir := filepath.Join(fakeHome, ".local", "share", "opencode", "storage", "session", "proj1")
	ocMsgDir := filepath.Join(fakeHome, ".local", "share", "opencode", "storage", "message", "ses_oc001")
	ocPartDir := filepath.Join(fakeHome, ".local", "share", "opencode", "storage", "part", "msg_01")
	_ = os.MkdirAll(ocSessDir, 0755)
	_ = os.MkdirAll(ocMsgDir, 0755)
	_ = os.MkdirAll(ocPartDir, 0755)
	_ = os.WriteFile(filepath.Join(ocSessDir, "ses_oc001.json"), []byte(
		`{"id":"ses_oc001","title":"OpenCode API Migration","directory":"C:\\demo\\proj","time":{"created":1764610000000,"updated":1764610500000}}`,
	), 0644)
	_ = os.WriteFile(filepath.Join(ocMsgDir, "msg_01.json"), []byte(
		`{"id":"msg_01","role":"user","time":{"created":1764610000000}}`,
	), 0644)
	_ = os.WriteFile(filepath.Join(ocPartDir, "prt_01.json"), []byte(
		`{"type":"text","text":"Migrate REST endpoints to v2"}`,
	), 0644)

	res := sessions.ListAll(sessions.ListOptions{Cwd: `C:\demo\proj`, Limit: 50})
	if len(res.Sessions) != 5 {
		t.Fatalf("expected all 5 agents' sessions in C:\\demo\\proj, got %d: %+v", len(res.Sessions), res.Sessions)
	}

	byAgent := make(map[sessions.AgentKind]sessions.SessionSummary)
	for _, s := range res.Sessions {
		byAgent[s.Agent] = s
	}
	if !byAgent[sessions.AgentPi].Branched {
		t.Fatalf("expected Pi session branch tree detection to set Branched=true")
	}
	if byAgent[sessions.AgentAntigravity].Title != "One-Herd Mesh Design" || !byAgent[sessions.AgentAntigravity].Pinned {
		t.Fatalf("unexpected Antigravity summary: %+v", byAgent[sessions.AgentAntigravity])
	}
	if byAgent[sessions.AgentCodex].Preview != "Fix race condition in worker pool" {
		t.Fatalf("expected Codex <environment_context> stripped, got %q", byAgent[sessions.AgentCodex].Preview)
	}

	// Verify transcript reading for each of the 5 agents
	for _, kind := range []sessions.AgentKind{
		sessions.AgentClaude, sessions.AgentCodex, sessions.AgentAntigravity, sessions.AgentPi, sessions.AgentOpenCode,
	} {
		s := byAgent[kind]
		detail, err := sessions.ReadTranscript(string(kind), s.ID, s.FilePath, 50)
		if err != nil || len(detail.Turns) == 0 {
			t.Fatalf("ReadTranscript(%s) failed: err=%v turns=%+v", kind, err, detail)
		}
	}

	// Verify Antigravity deletion works even when explicitPath == "" (brain dir without transcript.jsonl)!
	agyNoTranscriptID := "77777777-6666-5555-4444-333333333333"
	_ = os.MkdirAll(filepath.Join(agyRoot, "brain", agyNoTranscriptID), 0755)
	_ = os.MkdirAll(filepath.Join(agyRoot, "conversations"), 0755)
	_ = os.WriteFile(filepath.Join(agyRoot, "conversations", agyNoTranscriptID+".db"), []byte("sqlite"), 0644)
	_ = os.WriteFile(filepath.Join(agyRoot, "annotations", agyNoTranscriptID+".pbtxt"), []byte(`title:"Old Conv"`), 0644)
	if err := sessions.DeleteSession("antigravity", agyNoTranscriptID, ""); err != nil {
		t.Fatalf("DeleteSession(antigravity, empty path) failed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(agyRoot, "brain", agyNoTranscriptID)); !os.IsNotExist(err) {
		t.Fatalf("expected brain/%s directory removed", agyNoTranscriptID)
	}
	if _, err := os.Stat(filepath.Join(agyRoot, "conversations", agyNoTranscriptID+".db")); !os.IsNotExist(err) {
		t.Fatalf("expected conversations/%s.db removed", agyNoTranscriptID)
	}

	// Verify deletion across all 5 fixtures
	for _, kind := range []sessions.AgentKind{
		sessions.AgentClaude, sessions.AgentCodex, sessions.AgentAntigravity, sessions.AgentPi, sessions.AgentOpenCode,
	} {
		s := byAgent[kind]
		if err := sessions.DeleteSession(string(kind), s.ID, s.FilePath); err != nil {
			t.Fatalf("DeleteSession(%s) failed: %v", kind, err)
		}
	}
	afterDel := sessions.ListAll(sessions.ListOptions{Cwd: `C:\demo\proj`, Limit: 50})
	if len(afterDel.Sessions) != 0 {
		t.Fatalf("expected 0 sessions after deleting all 5, still got %d: %+v", len(afterDel.Sessions), afterDel.Sessions)
	}
}

func writeClaudeSession(t *testing.T, path, text string, mtime time.Time) {
	t.Helper()
	line := fmt.Sprintf(`{"type":"user","message":{"role":"user","content":%q}}`+"\n", text)
	if err := os.WriteFile(path, []byte(line), 0644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, mtime, mtime); err != nil {
		t.Fatal(err)
	}
}

func claudeSessionPath(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	t.Setenv("USERPROFILE", home)
	t.Setenv("HOME", home)
	dir := filepath.Join(home, ".claude", "projects", "test-project")
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	return filepath.Join(dir, "test-session.jsonl")
}

func TestSummaryCacheReusesUnchangedMetadata(t *testing.T) {
	path := claudeSessionPath(t)
	mtime := time.Unix(1764600000, 0)
	assertPreview := func(want string) {
		t.Helper()
		res := sessions.ListAll(sessions.ListOptions{Agent: "claude"})
		if len(res.Sessions) != 1 || res.Sessions[0].Preview != want {
			t.Fatalf("want one session with preview %q, got %+v", want, res.Sessions)
		}
	}
	writeClaudeSession(t, path, "first", mtime)
	assertPreview("first")

	writeClaudeSession(t, path, "other", mtime)
	assertPreview("first")

	mtime = mtime.Add(time.Second)
	if err := os.Chtimes(path, mtime, mtime); err != nil {
		t.Fatal(err)
	}
	assertPreview("other")

	writeClaudeSession(t, path, "longer", mtime)
	assertPreview("longer")

	writeClaudeSession(t, path, "latest", mtime)
	sessions.InvalidateCache()
	assertPreview("latest")
}

func TestReadTranscriptExplicitPathLargeJSONL(t *testing.T) {
	const firstTurn = `{"type":"user","message":{"role":"user","content":"first"}}` + "\n"
	const lastTurns = `{"type":"user","message":{"role":"user","content":"second to last"}}` + "\n" +
		`{"type":"assistant","message":{"role":"assistant","content":"last"}}` + "\n"
	metadataLine := `{"type":"metadata","data":"` + strings.Repeat("x", 50000) + `"}` + "\n"
	for _, tc := range []struct {
		name, content string
		want          []string
	}{
		// The first oversized line would stop a Scanner reading from the start.
		{"tail", strings.Repeat("x", 5*1024*1024) + "\n" + firstTurn + lastTurns, []string{"second to last", "last"}},
		{"metadata-only tail", firstTurn + strings.Repeat(metadataLine, 50), []string{"first"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "standalone.jsonl")
			if err := os.WriteFile(path, []byte(tc.content), 0644); err != nil {
				t.Fatal(err)
			}
			detail, err := sessions.ReadTranscript("claude", "standalone", path, 2)
			if err != nil {
				t.Fatal(err)
			}
			if detail.Summary.FilePath != path || len(detail.Turns) != len(tc.want) {
				t.Fatalf("unexpected transcript: %+v", detail)
			}
			for i, text := range tc.want {
				if detail.Turns[i].Text != text {
					t.Fatalf("turn %d: want %q, got %q", i, text, detail.Turns[i].Text)
				}
			}
		})
	}
}

func TestDeleteSessionEvictsCachedSummary(t *testing.T) {
	path := claudeSessionPath(t)
	mtime := time.Unix(1764600000, 0)
	writeClaudeSession(t, path, "first", mtime)
	opts := sessions.ListOptions{Agent: "claude"}
	res := sessions.ListAll(opts)
	if len(res.Sessions) != 1 {
		t.Fatalf("expected one session, got %+v", res.Sessions)
	}
	s := res.Sessions[0]
	detail, err := sessions.ReadTranscript(string(s.Agent), s.ID, "", 2)
	if err != nil || detail.Summary != s {
		t.Fatalf("expected cached transcript summary, got %+v, err=%v", detail, err)
	}
	if err := sessions.DeleteSession(string(s.Agent), s.ID, path); err != nil {
		t.Fatal(err)
	}
	if remaining := sessions.ListAll(opts).Sessions; len(remaining) != 0 {
		t.Fatalf("deleted session still listed: %+v", remaining)
	}
	// A replacement with the same path, size and timestamp must still be parsed.
	writeClaudeSession(t, path, "other", mtime)
	if replacement := sessions.ListAll(opts).Sessions; len(replacement) != 1 || replacement[0].Preview != "other" {
		t.Fatalf("expected replacement summary, got %+v", replacement)
	}
}
