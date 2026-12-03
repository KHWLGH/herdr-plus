package hcspawn

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestNormalizeAndIsLightHex(t *testing.T) {
	if got := NormalizeHex("#FFF"); got != "#ffffff" {
		t.Fatalf("NormalizeHex(#FFF) = %q, want #ffffff", got)
	}
	if got := NormalizeHex("#282C34ff"); got != "#282c34" {
		t.Fatalf("NormalizeHex(#282C34ff) = %q, want #282c34", got)
	}
	if got := NormalizeHex("invalid"); got != "" {
		t.Fatalf("NormalizeHex(invalid) = %q, want empty", got)
	}
	if light, ok := IsLightHex("#ffffff"); !ok || !light {
		t.Fatalf("IsLightHex(#ffffff) = (%v, %v), want (true, true)", light, ok)
	}
	if light, ok := IsLightHex("#282c34"); !ok || light {
		t.Fatalf("IsLightHex(#282c34) = (%v, %v), want (false, true)", light, ok)
	}
}

func TestResolveDisplayPrefersLiveFileAndOverrides(t *testing.T) {
	dir := t.TempDir()
	cfgDir := t.TempDir()
	_ = os.WriteFile(filepath.Join(cfgDir, "settings.json"), []byte(`{"theme":"graphite"}`), 0600)

	// Without display.json -> reads settings.json theme preset
	d1 := ResolveDisplay(dir, cfgDir, "", "", "")
	if d1.BG != "#18181b" || d1.Light == nil || *d1.Light {
		t.Fatalf("expected dark graphite preset from settings.json, got %+v", d1)
	}

	// With shared.json `plus.display.theme` -> overrides settings.json
	_ = os.WriteFile(filepath.Join(cfgDir, "shared.json"), []byte(`{"plus.display.theme":{"fg":"#1b1b1e","bg":"#f7f4ef","cursor":"#25272c","light":true}}`), 0600)
	dShared := ResolveDisplay(dir, cfgDir, "", "", "")
	if dShared.BG != "#f7f4ef" || dShared.FG != "#1b1b1e" || dShared.Light == nil || !*dShared.Light {
		t.Fatalf("expected light shared.json display, got %+v", dShared)
	}

	// With live data/plus-display.json -> overrides shared.json
	light := true
	_ = os.MkdirAll(filepath.Join(cfgDir, "data"), 0700)
	raw, _ := json.Marshal(DisplayInfo{FG: "#1c1917", BG: "#ffffff", Cursor: "#1c1917", Light: &light})
	_ = os.WriteFile(filepath.Join(cfgDir, "data", "plus-display.json"), raw, 0600)

	d2 := ResolveDisplay(dir, cfgDir, "", "", "")
	if d2.BG != "#ffffff" || d2.FG != "#1c1917" || d2.Light == nil || !*d2.Light {
		t.Fatalf("expected light data/plus-display.json, got %+v", d2)
	}

	// Explicit CLI override wins
	d3 := ResolveDisplay(dir, cfgDir, "#abb2bf", "#282c34", "")
	if d3.BG != "#282c34" || d3.FG != "#abb2bf" || d3.Light == nil || *d3.Light {
		t.Fatalf("expected explicit dark override, got %+v", d3)
	}
}

func TestParseArgsAndBuildRunParams(t *testing.T) {
	opts, err := ParseArgs([]string{
		"--bg",
		"--name", "worker-1",
		"--cwd", `C:\repo`,
		"--label", "role=executor",
		"--parent", "t3v",
		"--",
		"codex", "--no-daemon", "-s", "workspace-write", "-a", "on-request", "Fix tests",
	})
	if err != nil {
		t.Fatalf("ParseArgs error: %v", err)
	}
	if opts.Name != "worker-1" || opts.Cwd != `C:\repo` || opts.Parent != "t3v" || opts.Wait {
		t.Fatalf("unexpected opts: %+v", opts)
	}
	if len(opts.Argv) != 7 || opts.Argv[0] != "codex" || opts.Argv[6] != "Fix tests" {
		t.Fatalf("unexpected argv: %#v", opts.Argv)
	}

	disp := PresetDisplay("paper")
	params := BuildRunParams(opts, disp)
	dm, ok := params["display"].(map[string]any)
	if !ok || dm["bg"] != "#ffffff" || dm["fg"] != "#1c1917" {
		t.Fatalf("expected paper display colors, got %#v", params["display"])
	}
	lm, ok := params["labels"].(map[string]string)
	if !ok || lm["role"] != "executor" || lm["herdr.display_mode"] != "light" || lm["herdr.display_bg"] != "#ffffff" {
		t.Fatalf("unexpected labels: %#v", params["labels"])
	}
	if noNotify, _ := params["no_notify"].(bool); !noNotify {
		t.Fatalf("expected no_notify=true by default for executor sub-agent, got %#v", params["no_notify"])
	}

	// Explicit --notify opts back into herdr-core parent notes
	notifyOpts, err := ParseArgs([]string{
		"--bg", "--notify", "--label", "role=executor", "--label", "auto_review=reviewer", "--", "codex", "hi",
	})
	if err != nil {
		t.Fatalf("ParseArgs(--notify) error: %v", err)
	}
	notifyParams := BuildRunParams(notifyOpts, disp)
	if _, hasNoNotify := notifyParams["no_notify"]; hasNoNotify {
		t.Fatalf("expected --notify to omit no_notify, got %#v", notifyParams["no_notify"])
	}

	// Reviewer role also defaults to no_notify=true
	revOpts, err := ParseArgs([]string{
		"--bg", "--label", "role=reviewer", "--label", "auto_review=reviewer", "--", "agy", "--mode", "plan", "Review diff",
	})
	if err != nil {
		t.Fatalf("ParseArgs(reviewer) error: %v", err)
	}
	revParams := BuildRunParams(revOpts, disp)
	if noNotify, _ := revParams["no_notify"].(bool); !noNotify {
		t.Fatalf("expected no_notify=true by default for reviewer sub-agent, got %#v", revParams["no_notify"])
	}
}
