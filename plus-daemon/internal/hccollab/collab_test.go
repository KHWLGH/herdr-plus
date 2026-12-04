package hccollab

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/hcreview"
)

type fakeHCBridge struct {
	terms       map[string]hcreview.TerminalInfo
	lastRun     map[string]any
	lastKeys    []string
	lastKeysFor string
}

func newFakeHCBridge() *fakeHCBridge {
	return &fakeHCBridge{
		terms: make(map[string]hcreview.TerminalInfo),
	}
}

func (f *fakeHCBridge) HCGet(_ context.Context, addr string) (hcreview.TerminalInfo, error) {
	t, ok := f.terms[addr]
	if !ok {
		return hcreview.TerminalInfo{}, os.ErrNotExist
	}
	return t, nil
}

func (f *fakeHCBridge) HCList(_ context.Context, _ bool) ([]hcreview.TerminalInfo, error) {
	out := make([]hcreview.TerminalInfo, 0, len(f.terms))
	for _, t := range f.terms {
		out = append(out, t)
	}
	return out, nil
}

func (f *fakeHCBridge) HCRead(_ context.Context, addr string, _ int) (string, error) {
	return "\x1b[32m✓\x1b[0m output from " + addr + "\n[hc] noisy line\nfinal summary ready", nil
}

func (f *fakeHCBridge) HCSend(_ context.Context, _ string, _ string) (*bool, string, error) {
	started := true
	return &started, "working", nil
}

func (f *fakeHCBridge) HCKeys(_ context.Context, addr string, keys []string) error {
	f.lastKeysFor = addr
	f.lastKeys = append([]string(nil), keys...)
	return nil
}

func (f *fakeHCBridge) HCRun(_ context.Context, params map[string]any) (map[string]any, error) {
	f.lastRun = params
	name, _ := params["name"].(string)
	return map[string]any{
		"address": "t99",
		"name":    name,
		"first_message": map[string]any{
			"started": false,
		},
	}, nil
}

func TestIsPlannerTerminal(t *testing.T) {
	cases := []struct {
		name        string
		term        hcreview.TerminalInfo
		hasChildren bool
		want        bool
	}{
		{
			name: "explicit planner role label",
			term: hcreview.TerminalInfo{Address: "t1", State: "live", Labels: map[string]string{"role": "planner"}},
			want: true,
		},
		{
			name: "planner tab where label zh",
			term: hcreview.TerminalInfo{Address: "t2", State: "live", Labels: map[string]string{"where": "repo / 规划 · Antigravity"}},
			want: true,
		},
		{
			name: "planner tab where label en",
			term: hcreview.TerminalInfo{Address: "t3", State: "live", Labels: map[string]string{"where": "repo / Planner · Claude"}},
			want: true,
		},
		{
			name: "planner bootstrap argv marker",
			term: hcreview.TerminalInfo{Address: "t4", State: "live", Argv: []string{"agy", "-i", "[Herdr Multi-CLI Planner Mode]\n..."}},
			want: true,
		},
		{
			name:        "normal terminal with active children",
			term:        hcreview.TerminalInfo{Address: "t5", State: "live"},
			hasChildren: true,
			want:        true,
		},
		{
			name: "normal standalone terminal",
			term: hcreview.TerminalInfo{Address: "t6", State: "live", Labels: map[string]string{"where": "repo / Claude"}},
			want: false,
		},
		{
			name: "subagent with parent",
			term: hcreview.TerminalInfo{Address: "t7", State: "live", Parent: "t1", Labels: map[string]string{"role": "planner"}},
			want: false,
		},
		{
			name: "executor role label without parent",
			term: hcreview.TerminalInfo{Address: "t8", State: "live", Labels: map[string]string{"role": "executor"}},
			want: false,
		},
		{
			name: "finished planner terminal",
			term: hcreview.TerminalInfo{Address: "t9", State: "finished", Labels: map[string]string{"role": "planner"}},
			want: false,
		},
	}
	for _, tc := range cases {
		if got := IsPlannerTerminal(tc.term, tc.hasChildren); got != tc.want {
			t.Errorf("%s: IsPlannerTerminal() = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestEvaluateHookGatingAndTriggers(t *testing.T) {
	stateDir := t.TempDir()
	hc := newFakeHCBridge()
	hc.terms["p1"] = hcreview.TerminalInfo{
		Address: "p1",
		State:   "live",
		Labels:  map[string]string{"where": "herdr-plus / 规划 · Antigravity"},
	}
	hc.terms["normal"] = hcreview.TerminalInfo{
		Address: "normal",
		State:   "live",
		Labels:  map[string]string{"where": "herdr-plus / Claude"},
	}
	hc.terms["child1"] = hcreview.TerminalInfo{
		Address: "child1",
		Name:    "worker-a",
		State:   "live",
		Parent:  "p1",
		Labels:  map[string]string{"role": "executor"},
		Status:  "working",
	}

	svc := NewService(stateDir, hc, `C:\Users\demo\.herdr\bin\plus-daemon.exe`)
	cur := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	svc.nowFn = func() time.Time { return cur }

	ctx := context.Background()

	// 1. Missing HC_TERMINAL_ID -> silent
	if res := svc.EvaluateHook(ctx, HookRequest{CLI: "agy", InvocationNum: 1, InitialNumSteps: 30}); res.Inject {
		t.Fatalf("expected no inject when HC_TERMINAL_ID is empty, got %+v", res)
	}

	// 2. Non-planner terminal -> silent
	if res := svc.EvaluateHook(ctx, HookRequest{CLI: "claude", Event: "UserPromptSubmit", TerminalID: "normal"}); res.Inject {
		t.Fatalf("expected no inject for normal non-planner terminal, got %+v", res)
	}

	// 3. Agy mid-tool-loop (InvocationNum > 1) -> silent even with large step count
	if res := svc.EvaluateHook(ctx, HookRequest{CLI: "agy", TerminalID: "p1", InvocationNum: 2, InitialNumSteps: 50}); res.Inject {
		t.Fatalf("expected no inject during mid-tool-loop InvocationNum=2, got %+v", res)
	}

	// Remove child temporarily to test short-context silence
	delete(hc.terms, "child1")
	if res := svc.EvaluateHook(ctx, HookRequest{CLI: "agy", TerminalID: "p1", InvocationNum: 1, InitialNumSteps: 4}); res.Inject {
		t.Fatalf("expected silence on short context (steps=4 < 14), got %+v", res)
	}

	// 4. Long context step stride trigger (steps=20 >= 14)
	res := svc.EvaluateHook(ctx, HookRequest{CLI: "agy", TerminalID: "p1", InvocationNum: 1, InitialNumSteps: 20})
	if !res.Inject || !strings.Contains(res.Text, "[Herdr Planner Context]") {
		t.Fatalf("expected anchor injection at steps=20, got %+v", res)
	}

	// 5. Cooldown suppresses immediate subsequent injection
	cur = cur.Add(20 * time.Second)
	if res2 := svc.EvaluateHook(ctx, HookRequest{CLI: "agy", TerminalID: "p1", InvocationNum: 1, InitialNumSteps: 40}); res2.Inject {
		t.Fatalf("expected cooldown to suppress injection at +20s, got %+v", res2)
	}

	// 6. Native compact event bypasses cooldown and uses Post-Compaction Anchor heading
	cur = cur.Add(5 * time.Second)
	resCompact := svc.EvaluateHook(ctx, HookRequest{CLI: "claude", Event: "SessionStart", Source: "compact", TerminalID: "p1"})
	if !resCompact.Inject || !resCompact.Compacted || !strings.Contains(resCompact.Text, "[Herdr Planner Post-Compaction Anchor]") {
		t.Fatalf("expected immediate post-compaction anchor, got %+v", resCompact)
	}

	// 7. Transcript shrink (>35%) triggers compaction anchor even without Source="compact"
	transcript := filepath.Join(t.TempDir(), "transcript.jsonl")
	_ = os.WriteFile(transcript, make([]byte, 30000), 0644)
	cur = cur.Add(200 * time.Second)
	_ = svc.EvaluateHook(ctx, HookRequest{CLI: "codex", Event: "UserPromptSubmit", TerminalID: "p1", TranscriptPath: transcript})
	// Now shrink transcript from 30000 -> 6000 bytes (80% reduction)
	_ = os.WriteFile(transcript, make([]byte, 6000), 0644)
	cur = cur.Add(5 * time.Second) // Within cooldown, yet compaction must fire
	resShrink := svc.EvaluateHook(ctx, HookRequest{CLI: "codex", Event: "UserPromptSubmit", TerminalID: "p1", TranscriptPath: transcript})
	if !resShrink.Inject || !resShrink.Compacted {
		t.Fatalf("expected transcript shrink to trigger compaction anchor, got %+v", resShrink)
	}

	// 8. Active children change triggers after cooldown
	hc.terms["child1"] = hcreview.TerminalInfo{
		Address: "child1",
		Name:    "worker-a",
		State:   "live",
		Parent:  "p1",
		Labels:  map[string]string{"role": "executor"},
		Status:  "done",
	}
	cur = cur.Add(100 * time.Second)
	resChild := svc.EvaluateHook(ctx, HookRequest{CLI: "agy", TerminalID: "p1", InvocationNum: 1, InitialNumSteps: 22})
	if !resChild.Inject || !strings.Contains(resChild.Text, "worker-a[child1]:done") {
		t.Fatalf("expected active children status in brief, got %+v", resChild)
	}
}

func TestFormatHookOutputSchemas(t *testing.T) {
	agyOut := FormatHookOutput("agy", "", "hello anchor")
	rawAgy, _ := json.Marshal(agyOut)
	if !strings.Contains(string(rawAgy), `"injectSteps"`) || !strings.Contains(string(rawAgy), `"systemMessage":{"systemMessage":"hello anchor"}`) {
		t.Fatalf("unexpected agy hook schema: %s", string(rawAgy))
	}

	claudeOut := FormatHookOutput("claude", "SessionStart", "hello claude")
	rawClaude, _ := json.Marshal(claudeOut)
	if !strings.Contains(string(rawClaude), `"hookEventName":"SessionStart"`) || !strings.Contains(string(rawClaude), `"additionalContext":"hello claude"`) {
		t.Fatalf("unexpected claude hook schema: %s", string(rawClaude))
	}

	codexOut := FormatHookOutput("codex", "", "hello codex")
	rawCodex, _ := json.Marshal(codexOut)
	if !strings.Contains(string(rawCodex), `"hookEventName":"UserPromptSubmit"`) || !strings.Contains(string(rawCodex), `"additionalContext":"hello codex"`) {
		t.Fatalf("unexpected codex hook schema: %s", string(rawCodex))
	}

	if empty := FormatHookOutput("agy", "", ""); len(empty) != 0 {
		t.Fatalf("expected empty map for empty text, got %+v", empty)
	}
}

func TestHooksSurgicalSyncAndRemove(t *testing.T) {
	fakeHome := t.TempDir()
	stateDir := t.TempDir()
	origHome := userHomeDir
	userHomeDir = func() (string, error) { return fakeHome, nil }
	defer func() { userHomeDir = origHome }()

	// Pre-populate existing user hooks for both agy and codex
	agyPath := filepath.Join(fakeHome, ".gemini", "config", "hooks.json")
	_ = os.MkdirAll(filepath.Dir(agyPath), 0755)
	_ = os.WriteFile(agyPath, []byte(`{"user-lint":{"PostToolUse":[{"matcher":"run_command","hooks":[{"type":"command","command":"echo lint"}]}]}}`), 0644)

	codexPath := filepath.Join(fakeHome, ".codex", "hooks.json")
	_ = os.MkdirAll(filepath.Dir(codexPath), 0755)
	_ = os.WriteFile(codexPath, []byte(`{"hooks":{"UserPromptSubmit":[{"hooks":[{"type":"command","command":"echo user-hook"}]}]}}`), 0644)

	exe := filepath.Join(fakeHome, ".herdr", "bin", "plus-daemon.exe")
	st, err := SyncHooks(stateDir, exe, nil)
	if err != nil {
		t.Fatalf("SyncHooks error: %v", err)
	}
	if !st.ClaudeSessionReady || !st.AgyInstalled || !st.CodexInstalled {
		t.Fatalf("expected all hooks installed, got %+v", st)
	}

	// Verify user hooks are preserved intact
	agyRaw, _ := os.ReadFile(agyPath)
	if !strings.Contains(string(agyRaw), `"user-lint"`) || !strings.Contains(string(agyRaw), `"`+AgyHookKey+`"`) {
		t.Fatalf("agy hooks.json missing user or managed key:\n%s", string(agyRaw))
	}
	codexRaw, _ := os.ReadFile(codexPath)
	if !strings.Contains(string(codexRaw), `echo user-hook`) || !strings.Contains(string(codexRaw), `hook codex --event UserPromptSubmit`) {
		t.Fatalf("codex hooks.json missing user or managed hook:\n%s", string(codexRaw))
	}

	// Remove managed hooks and verify user hooks remain untouched
	stAfter, err := RemoveHooks(stateDir, []string{"agy", "codex"})
	if err != nil {
		t.Fatalf("RemoveHooks error: %v", err)
	}
	if stAfter.AgyInstalled || stAfter.CodexInstalled {
		t.Fatalf("expected agy/codex hooks removed, got %+v", stAfter)
	}
	agyAfter, _ := os.ReadFile(agyPath)
	if !strings.Contains(string(agyAfter), `"user-lint"`) || strings.Contains(string(agyAfter), AgyHookKey) {
		t.Fatalf("agy hooks.json damaged on remove:\n%s", string(agyAfter))
	}
	codexAfter, _ := os.ReadFile(codexPath)
	if !strings.Contains(string(codexAfter), `echo user-hook`) || strings.Contains(string(codexAfter), `hook codex`) {
		t.Fatalf("codex hooks.json damaged on remove:\n%s", string(codexAfter))
	}
}

func TestSpawnRoleAutoSpecOffload(t *testing.T) {
	stateDir := t.TempDir()
	hc := newFakeHCBridge()
	svc := NewService(stateDir, hc, "")
	svc.UpdateConfig(Config{
		Planner:  RoleBinding{CLI: "antigravity"},
		Executor: RoleBinding{CLI: "codex", Model: "gpt-6.2", Effort: "xhigh", Mode: "review"},
		Reviewer: RoleBinding{CLI: "claude", Model: "sonnet", Effort: "low", Mode: "decision"},
		ReviewerEnabled: true,
		Anchor:          DefaultConfig().Anchor,
	})

	longTask := "Implement feature X\n" + strings.Repeat("details ", 60)
	res, err := svc.SpawnRole(context.Background(), SpawnRequest{
		Role:   "executor",
		Name:   "Feat X",
		Task:   longTask,
		Cwd:    stateDir,
		Parent: "t1",
	})
	if err != nil {
		t.Fatalf("SpawnRole failed: %v", err)
	}
	specPath, _ := res["spec_file"].(string)
	if specPath == "" {
		t.Fatalf("expected multiline/long task to offload to spec_file, got %+v", res)
	}
	defer os.Remove(specPath)

	argv, _ := hc.lastRun["argv"].([]string)
	joined := strings.Join(argv, " ")
	if !strings.Contains(joined, "codex --no-daemon -m gpt-6.2 -c model_reasoning_effort=xhigh -s workspace-write -a on-request") {
		t.Fatalf("unexpected resolved codex argv: %v", argv)
	}
	if !strings.Contains(joined, specPath) {
		t.Fatalf("expected specPath %s in launch argv: %v", specPath, argv)
	}
	if hc.lastKeysFor != "t99" || len(hc.lastKeys) != 1 || hc.lastKeys[0] != "enter" {
		t.Fatalf("expected draft recovery enter key when started=false, got for=%q keys=%v", hc.lastKeysFor, hc.lastKeys)
	}
}
