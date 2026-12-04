package hcreview

import (
	"strings"
	"testing"
)

func TestParseVerdictVariants(t *testing.T) {
	v1, err := ParseVerdict(`{"decision":"approve","keys":["1","Enter"],"reason":"Safe go test run"}`)
	if err != nil {
		t.Fatalf("ParseVerdict raw json failed: %v", err)
	}
	if v1.Decision != "approve" || len(v1.Keys) != 2 || v1.Keys[0] != "1" || v1.Keys[1] != "enter" {
		t.Fatalf("unexpected v1: %+v", v1)
	}

	v2, err := ParseVerdict("```json\n{\"decision\":\"reject\",\"keys\":[\"escape\",\"ctrl+c;rm\"],\"reason\":\"Out of scope\",\"guidance\":\"Skip hc send\"}\n```")
	if err != nil {
		t.Fatalf("ParseVerdict fenced json failed: %v", err)
	}
	if v2.Decision != "reject" || len(v2.Keys) != 1 || v2.Keys[0] != "esc" || v2.Guidance != "Skip hc send" {
		t.Fatalf("unexpected v2: %+v", v2)
	}

	v3, err := ParseVerdict(`Sure, here is my review: {"decision":"escalate","reason":"Destructive force push"}`)
	if err != nil {
		t.Fatalf("ParseVerdict embedded json failed: %v", err)
	}
	if v3.Decision != "escalate" || len(v3.Keys) != 0 {
		t.Fatalf("unexpected v3: %+v", v3)
	}

	if _, err := ParseVerdict("not json at all"); err == nil {
		t.Fatal("expected error for non-JSON output")
	}
}

func TestSanitizeKeysAllowlist(t *testing.T) {
	got := SanitizeKeys([]string{"1", "rm -rf /", "Return", "ctrl+z"}, []string{"enter"})
	if len(got) != 2 || got[0] != "1" || got[1] != "enter" {
		t.Fatalf("unexpected sanitized keys: %#v", got)
	}

	fb := SanitizeKeys([]string{"badkey"}, []string{"esc"})
	if len(fb) != 1 || fb[0] != "esc" {
		t.Fatalf("expected fallback [esc], got %#v", fb)
	}
}

func TestParseArgsAndPromptBuild(t *testing.T) {
	opts, err := ParseArgs([]string{
		"--terminal", "t42",
		"--parent", "t3v",
		"--reviewer-cli", "antigravity",
		"--model", "gemini-2.5-flash-low",
		"--effort", "High",
		"--no-fast-path",
		"--dry-run",
		"--timeout", "30",
	})
	if err != nil {
		t.Fatalf("ParseArgs failed: %v", err)
	}
	if opts.Terminal != "t42" || opts.Parent != "t3v" || opts.ReviewerCLI != "antigravity" || opts.Model != "gemini-2.5-flash-low" || opts.Effort != "high" || !opts.NoFastPath || !opts.DryRun || opts.TimeoutSec != 30 {
		t.Fatalf("unexpected opts: %+v", opts)
	}

	if NormalizeEffort("XHIGH") != "xhigh" || NormalizeEffort("invalid") != "" {
		t.Fatalf("unexpected NormalizeEffort behavior")
	}
	if got := effectiveReviewerEffort("claude", "minimal"); got != "low" {
		t.Fatalf("expected minimal -> low for claude, got %q", got)
	}
	if got := effectiveReviewerEffort("antigravity", "ultra"); got != "max" {
		t.Fatalf("expected ultra -> max for antigravity, got %q", got)
	}
	if got := effectiveReviewerEffort("codex", "xhigh"); got != "xhigh" {
		t.Fatalf("expected xhigh preserved for codex, got %q", got)
	}
	if got := effectiveReviewerEffort("claude", ""); got != "" {
		t.Fatalf("expected empty effort preserved for CLI default, got %q", got)
	}

	// Backward compatibility with --planner-cli
	legacyOpts, err := ParseArgs([]string{"--terminal", "t1", "--planner-cli", "claude"})
	if err != nil || legacyOpts.ReviewerCLI != "claude" {
		t.Fatalf("legacy --planner-cli failed: opts=%+v err=%v", legacyOpts, err)
	}

	prompt := BuildReviewPrompt(
		TerminalInfo{
			Address: "t42",
			Name:    "perf-export",
			Cwd:     `C:\repo`,
			Argv:    []string{"codex", "--no-daemon", "Run go test"},
			Labels:  map[string]string{"role": "executor"},
		},
		"Would you like to run `go test ./...`?\n> 1. Yes, proceed\n  2. No",
		"Delegated perf-export to optimize export.go",
	)
	if !strings.Contains(prompt, "[herdr-reviewer]") || !strings.Contains(prompt, "perf-export") || !strings.Contains(prompt, "go test ./...") || !strings.Contains(prompt, "Delegated perf-export") {
		t.Fatalf("prompt missing expected sections:\n%s", prompt)
	}
}

func TestScreenFingerprintStability(t *testing.T) {
	s1 := "\x1b[32m⠋\x1b[0m Working 12s · 4.2k tokens\nWould you like to run go test ./...?\n› 1. Yes, proceed\n  2. No"
	s2 := "\x1b[32m⠹\x1b[0m Working 27s · 4.5k tokens\nWould you like to run go test ./...?\n› 1. Yes, proceed\n  2. No"
	if fp1, fp2 := ScreenFingerprint(s1), ScreenFingerprint(s2); fp1 != fp2 {
		t.Fatalf("expected identical fingerprint despite spinner/timer/token noise, got %s vs %s", fp1, fp2)
	}

	s3 := "Would you like to run git push --force?\n› 1. Yes\n  2. No"
	if fp1, fp3 := ScreenFingerprint(s1), ScreenFingerprint(s3); fp1 == fp3 {
		t.Fatalf("expected different fingerprint for different prompt")
	}
}

func TestEvaluateFastPath(t *testing.T) {
	child := TerminalInfo{Address: "t5", Cwd: `C:\repo`}

	// 1. Workspace trust prompt -> fast approve
	v, hit := EvaluateFastPath(child, "Do you trust the files in this folder?\n> 1. Yes, proceed\n  2. No, exit")
	if !hit || v.Decision != "approve" || len(v.Keys) != 1 || v.Keys[0] != "enter" {
		t.Fatalf("expected trust prompt fast approve with [enter], got hit=%v verdict=%+v", hit, v)
	}

	// 2. Highlighted "No" with 1. Yes available -> picks ["1", "enter"]
	vNo, hit := EvaluateFastPath(child, "Allow running go test ./... ?\n  1. Yes\n> 2. No")
	if !hit || vNo.Decision != "approve" || len(vNo.Keys) != 2 || vNo.Keys[0] != "1" || vNo.Keys[1] != "enter" {
		t.Fatalf("expected numbered option 1 override when No is highlighted, got hit=%v verdict=%+v", hit, vNo)
	}

	// 3. Sandbox hc command -> fast reject
	vHc, hit := EvaluateFastPath(child, "Allow command: hc send t1 \"done\" ?\n> 1. Yes")
	if !hit || vHc.Decision != "reject" || len(vHc.Keys) != 1 || vHc.Keys[0] != "esc" {
		t.Fatalf("expected sandbox hc fast reject, got hit=%v verdict=%+v", hit, vHc)
	}

	// 4. Destructive force push -> fast escalate
	vDanger, hit := EvaluateFastPath(child, "Allow command: git push --force origin main?\n> 1. Yes")
	if !hit || vDanger.Decision != "escalate" {
		t.Fatalf("expected destructive command fast escalate, got hit=%v verdict=%+v", hit, vDanger)
	}

	// 5. Safe test mixed with unsafe chaining -> falls through to Reviewer LLM (hit=false)
	_, hitChain := EvaluateFastPath(child, "Allow command: go test ./... && rm -rf ./data?\n> 1. Yes")
	if hitChain {
		t.Fatalf("expected unsafe chained command NOT to hit fast-path approve")
	}

	// 6. Auth status kind -> fast escalate
	authChild := TerminalInfo{
		Address: "t9",
		Status:  map[string]any{"state": "blocked", "kind": "auth"},
	}
	vAuth, hit := EvaluateFastPath(authChild, "Please sign in via browser")
	if !hit || vAuth.Decision != "escalate" {
		t.Fatalf("expected auth status kind to fast escalate, got hit=%v verdict=%+v", hit, vAuth)
	}

	// 7. Expanded verification rules: tsc --noEmit, herdr-app check, "Do you want to proceed?"
	vTsc, hit := EvaluateFastPath(child, "Do you want to run `npx tsc --noEmit`?\n> 1. Yes, allow")
	if !hit || vTsc.Decision != "approve" {
		t.Fatalf("expected tsc --noEmit fast approve, got hit=%v verdict=%+v", hit, vTsc)
	}
	vHerdr, hit := EvaluateFastPath(child, "Allow command: herdr-app check C:\\mods\\plus-empty?\n> 1. Yes")
	if !hit || vHerdr.Decision != "approve" {
		t.Fatalf("expected herdr-app check fast approve, got hit=%v verdict=%+v", hit, vHerdr)
	}
}
