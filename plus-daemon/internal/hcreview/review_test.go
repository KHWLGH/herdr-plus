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
	opts, err := ParseArgs([]string{"--terminal", "t42", "--parent", "t3v", "--planner-cli", "antigravity", "--dry-run", "--timeout", "30"})
	if err != nil {
		t.Fatalf("ParseArgs failed: %v", err)
	}
	if opts.Terminal != "t42" || opts.Parent != "t3v" || opts.PlannerCLI != "antigravity" || !opts.DryRun || opts.TimeoutSec != 30 {
		t.Fatalf("unexpected opts: %+v", opts)
	}

	prompt := BuildReviewPrompt(
		terminalInfo{
			Address: "t42",
			Name:    "perf-export",
			Cwd:     `C:\repo`,
			Argv:    []string{"codex", "--no-daemon", "Run go test"},
			Labels:  map[string]string{"role": "executor"},
		},
		"Would you like to run `go test ./...`?\n> 1. Yes, proceed\n  2. No",
		"Delegated perf-export to optimize export.go",
	)
	if !strings.Contains(prompt, "perf-export") || !strings.Contains(prompt, "go test ./...") || !strings.Contains(prompt, "Delegated perf-export") {
		t.Fatalf("prompt missing expected sections:\n%s", prompt)
	}
}
