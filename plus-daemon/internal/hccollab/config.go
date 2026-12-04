package hccollab

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/hcreview"
)

// RoleBinding stores the active CLI, model, reasoning effort, and run mode for a collab role.
type RoleBinding struct {
	CLI    string   `json:"cli,omitempty"`
	Model  string   `json:"model,omitempty"`
	Effort string   `json:"effort,omitempty"`
	Mode   string   `json:"mode,omitempty"`
	Run    []string `json:"run,omitempty"`
}

// AnchorConfig controls throttled, compaction-aware context anchoring for Planner sessions.
type AnchorConfig struct {
	Enabled       bool `json:"enabled"`
	MinSteps      int  `json:"min_steps"`
	StepStride    int  `json:"step_stride"`
	MinTurns      int  `json:"min_turns"`
	TurnStride    int  `json:"turn_stride"`
	CooldownSec   int  `json:"cooldown_sec"`
	CompactAnchor bool `json:"compact_anchor"`
}

// Config is the persisted live collaboration configuration shared between Herdr Plus UI and plus-daemon.
type Config struct {
	Planner         RoleBinding  `json:"planner"`
	Executor        RoleBinding  `json:"executor"`
	Reviewer        RoleBinding  `json:"reviewer"`
	ReviewerEnabled bool         `json:"reviewer_enabled"`
	Anchor          AnchorConfig `json:"anchor"`
}

// DefaultConfig returns sensible defaults matching Herdr Plus collaboration behavior.
func DefaultConfig() Config {
	return Config{
		Planner: RoleBinding{
			CLI: "claude",
		},
		Executor: RoleBinding{
			CLI:  "codex",
			Mode: "review",
		},
		Reviewer: RoleBinding{
			CLI:    "antigravity",
			Effort: "low",
			Mode:   "decision",
		},
		ReviewerEnabled: true,
		Anchor: AnchorConfig{
			Enabled:       true,
			MinSteps:      14,
			StepStride:    16,
			MinTurns:      5,
			TurnStride:    4,
			CooldownSec:   90,
			CompactAnchor: true,
		},
	}
}

func normalizeBinding(b RoleBinding, defaultCLI, defaultMode string) RoleBinding {
	b.CLI = hcreview.NormalizeCLIKey(b.CLI)
	if b.CLI == "" && len(b.Run) > 0 {
		b.CLI = hcreview.NormalizeCLIKey(b.Run[0])
	}
	if b.CLI == "" {
		b.CLI = defaultCLI
	}
	b.Model = strings.TrimSpace(b.Model)
	b.Effort = hcreview.NormalizeEffort(b.Effort)
	mode := strings.ToLower(strings.TrimSpace(b.Mode))
	switch mode {
	case "full", "bypass", "full-access", "fullaccess":
		b.Mode = "full"
	case "decision":
		b.Mode = "decision"
	case "review":
		b.Mode = "review"
	default:
		b.Mode = defaultMode
	}
	return b
}

// Normalize fills defaults and normalizes CLI identifiers, efforts, and modes.
func (c Config) Normalize() Config {
	def := DefaultConfig()
	c.Planner = normalizeBinding(c.Planner, def.Planner.CLI, "")
	c.Executor = normalizeBinding(c.Executor, def.Executor.CLI, "review")
	c.Reviewer = normalizeBinding(c.Reviewer, def.Reviewer.CLI, "decision")
	c.Reviewer.Mode = "decision"
	if c.Anchor.MinSteps <= 0 {
		c.Anchor.MinSteps = def.Anchor.MinSteps
	}
	if c.Anchor.StepStride <= 0 {
		c.Anchor.StepStride = def.Anchor.StepStride
	}
	if c.Anchor.MinTurns <= 0 {
		c.Anchor.MinTurns = def.Anchor.MinTurns
	}
	if c.Anchor.TurnStride <= 0 {
		c.Anchor.TurnStride = def.Anchor.TurnStride
	}
	if c.Anchor.CooldownSec <= 0 {
		c.Anchor.CooldownSec = def.Anchor.CooldownSec
	}
	return c
}

// ConfigPath returns the path to `collab_config.json` inside stateDir.
func ConfigPath(stateDir string) string {
	if strings.TrimSpace(stateDir) == "" {
		return ""
	}
	return filepath.Join(stateDir, "collab_config.json")
}

// LoadConfig loads `<stateDir>/collab_config.json`, or seeds from `~/.config/herdr-app/shared.json`.
func LoadConfig(stateDir string) Config {
	cfg := DefaultConfig()
	if p := ConfigPath(stateDir); p != "" {
		if raw, err := os.ReadFile(p); err == nil {
			if json.Unmarshal(raw, &cfg) == nil {
				return cfg.Normalize()
			}
			cfg = DefaultConfig()
		}
	}

	homeDir, err := userHomeDir()
	if err == nil && homeDir != "" {
		sharedPath := filepath.Join(homeDir, ".config", "herdr-app", "shared.json")
		if raw, rErr := os.ReadFile(sharedPath); rErr == nil {
			var sm map[string]json.RawMessage
			if json.Unmarshal(raw, &sm) == nil {
				if autoRaw, ok := sm["plus.collab.autoNotifyPlanner"]; ok {
					var b bool
					if json.Unmarshal(autoRaw, &b) == nil {
						cfg.ReviewerEnabled = b
					}
				}
				if rolesRaw, ok := sm["plus.collab.roles"]; ok {
					seedFromSharedRoles(&cfg, rolesRaw)
				}
			}
		}
	}
	return cfg.Normalize()
}

func seedFromSharedRoles(cfg *Config, rolesRaw json.RawMessage) {
	var obj struct {
		Planner         any               `json:"planner"`
		Executor        any               `json:"executor"`
		Reviewer        any               `json:"reviewer"`
		Models          map[string]string `json:"models"`
		Efforts         map[string]string `json:"efforts"`
		Modes           map[string]string `json:"modes"`
		ReviewerEnabled *bool             `json:"reviewerEnabled"`
		ContextAnchor   *bool             `json:"contextAnchor"`
	}
	if json.Unmarshal(rolesRaw, &obj) != nil {
		return
	}
	applyRoleField := func(v any, dst *RoleBinding) {
		switch x := v.(type) {
		case string:
			if strings.TrimSpace(x) != "" {
				dst.CLI = strings.TrimSpace(x)
			}
		case map[string]any:
			if cli, _ := x["cli"].(string); strings.TrimSpace(cli) != "" {
				dst.CLI = strings.TrimSpace(cli)
			}
			if m, _ := x["model"].(string); strings.TrimSpace(m) != "" {
				dst.Model = strings.TrimSpace(m)
			}
			if e, _ := x["effort"].(string); strings.TrimSpace(e) != "" {
				dst.Effort = strings.TrimSpace(e)
			}
			if md, _ := x["mode"].(string); strings.TrimSpace(md) != "" {
				dst.Mode = strings.TrimSpace(md)
			}
		}
	}
	applyRoleField(obj.Planner, &cfg.Planner)
	applyRoleField(obj.Executor, &cfg.Executor)
	applyRoleField(obj.Reviewer, &cfg.Reviewer)
	if revMap, ok := obj.Reviewer.(map[string]any); ok {
		if en, ok := revMap["enabled"].(bool); ok {
			cfg.ReviewerEnabled = en
		}
	}
	if obj.ReviewerEnabled != nil {
		cfg.ReviewerEnabled = *obj.ReviewerEnabled
	}
	if obj.ContextAnchor != nil {
		cfg.Anchor.Enabled = *obj.ContextAnchor
	}
	if v := strings.TrimSpace(obj.Models["planner"]); v != "" {
		cfg.Planner.Model = v
	}
	if v := strings.TrimSpace(obj.Models["executor"]); v != "" {
		cfg.Executor.Model = v
	}
	if v := strings.TrimSpace(obj.Models["reviewer"]); v != "" {
		cfg.Reviewer.Model = v
	}
	if v := strings.TrimSpace(obj.Efforts["planner"]); v != "" {
		cfg.Planner.Effort = v
	}
	if v := strings.TrimSpace(obj.Efforts["executor"]); v != "" {
		cfg.Executor.Effort = v
	}
	if v := strings.TrimSpace(obj.Efforts["reviewer"]); v != "" {
		cfg.Reviewer.Effort = v
	}
	if v := strings.TrimSpace(obj.Modes["planner"]); v != "" {
		cfg.Planner.Mode = v
	}
	if v := strings.TrimSpace(obj.Modes["executor"]); v != "" {
		cfg.Executor.Mode = v
	}
}

// SaveConfig persists cfg atomically to `<stateDir>/collab_config.json`.
func SaveConfig(stateDir string, cfg Config) error {
	p := ConfigPath(stateDir)
	if p == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(p), 0700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(cfg.Normalize(), "", "  ")
	if err != nil {
		return err
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}

func mapEffortForCLI(cliKey, rawEffort string) string {
	eff := hcreview.NormalizeEffort(rawEffort)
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

func stripConflictingFlags(argv []string, stripModel, stripEffort, stripMode bool) []string {
	out := make([]string, 0, len(argv))
	for i := 0; i < len(argv); i++ {
		a := argv[i]
		if stripModel {
			if a == "--model" || a == "-m" {
				i++
				continue
			}
			if strings.HasPrefix(a, "--model=") || strings.HasPrefix(a, "-m=") {
				continue
			}
		}
		if stripEffort {
			if a == "--effort" {
				i++
				continue
			}
			if strings.HasPrefix(a, "--effort=") {
				continue
			}
			if (a == "-c" || a == "--config") && i+1 < len(argv) {
				next := strings.TrimSpace(argv[i+1])
				if strings.HasPrefix(next, "model_reasoning_effort") && strings.Contains(next, "=") {
					i++
					continue
				}
			}
			if strings.HasPrefix(a, "-c=model_reasoning_effort=") || strings.HasPrefix(a, "--config=model_reasoning_effort=") {
				continue
			}
		}
		if stripMode {
			switch a {
			case "--permission-mode", "--allowedTools", "--allowed-tools",
				"--disallowedTools", "--disallowed-tools",
				"-s", "--sandbox", "-a", "--ask-for-approval", "--mode":
				i++
				continue
			case "--dangerously-skip-permissions",
				"--dangerously-bypass-approvals-and-sandbox",
				"--approve-for-me":
				continue
			}
			if strings.HasPrefix(a, "--permission-mode=") ||
				strings.HasPrefix(a, "--allowedTools=") ||
				strings.HasPrefix(a, "--allowed-tools=") ||
				strings.HasPrefix(a, "--disallowedTools=") ||
				strings.HasPrefix(a, "--disallowed-tools=") ||
				strings.HasPrefix(a, "-s=") ||
				strings.HasPrefix(a, "--sandbox=") ||
				strings.HasPrefix(a, "-a=") ||
				strings.HasPrefix(a, "--ask-for-approval=") ||
				strings.HasPrefix(a, "--mode=") {
				continue
			}
		}
		out = append(out, a)
	}
	return out
}

// ResolveRoleArgv builds the interactive CLI argv for a role (`executor`, `reviewer`, or `planner`)
// with optional initial prompt, mirroring `src/shared/cli-collab.js`.
func ResolveRoleArgv(binding RoleBinding, role string, task string, singleLine bool) []string {
	key := hcreview.NormalizeCLIKey(binding.CLI)
	if key == "" && len(binding.Run) > 0 {
		key = hcreview.NormalizeCLIKey(binding.Run[0])
	}
	if key == "" {
		switch role {
		case "reviewer":
			key = "antigravity"
		case "planner":
			key = "claude"
		default:
			key = "codex"
		}
	}

	var rawRun []string
	if len(binding.Run) > 0 {
		rawRun = append([]string(nil), binding.Run...)
	} else {
		switch key {
		case "antigravity":
			rawRun = []string{"agy"}
		case "codex":
			rawRun = []string{"codex", "--no-daemon"}
		default:
			rawRun = []string{key}
		}
	}

	cleanModel := strings.TrimSpace(binding.Model)
	cleanEffort := mapEffortForCLI(key, binding.Effort)
	explicitMode := strings.ToLower(strings.TrimSpace(binding.Mode))
	effMode := "review"
	if role == "reviewer" {
		effMode = "decision"
	} else if explicitMode == "full" || explicitMode == "bypass" || explicitMode == "full-access" || explicitMode == "fullaccess" {
		effMode = "full"
	}
	shouldApplyMode := role == "reviewer" || role == "executor" || (role == "planner" && explicitMode != "")

	base := stripConflictingFlags(rawRun, cleanModel != "", cleanEffort != "", shouldApplyMode)
	var out []string

	switch key {
	case "codex":
		hasNoDaemon := false
		for _, a := range base {
			if a == "--no-daemon" {
				hasNoDaemon = true
				break
			}
		}
		if hasNoDaemon {
			out = append([]string(nil), base...)
		} else {
			out = append(out, base[0], "--no-daemon")
			out = append(out, base[1:]...)
		}
		if cleanModel != "" {
			out = append(out, "-m", cleanModel)
		}
		if cleanEffort != "" {
			out = append(out, "-c", "model_reasoning_effort="+cleanEffort)
		}
		if role == "reviewer" {
			out = append(out, "-s", "read-only", "-a", "never")
		} else if shouldApplyMode {
			if effMode == "full" {
				out = append(out, "--dangerously-bypass-approvals-and-sandbox")
			} else {
				out = append(out, "-s", "workspace-write", "-a", "on-request")
			}
		}

	case "claude":
		out = append([]string(nil), base...)
		if cleanModel != "" {
			out = append(out, "--model", cleanModel)
		}
		if cleanEffort != "" {
			out = append(out, "--effort", cleanEffort)
		}
		if role == "reviewer" {
			out = append(out,
				"--permission-mode", "dontAsk",
				"--allowedTools", "Read,Glob,Grep,Bash(git status*),Bash(git diff*),Bash(git log*),Bash(git show*)",
				"--disallowedTools", "Edit,Write,NotebookEdit",
			)
		} else if shouldApplyMode {
			if effMode == "full" {
				out = append(out, "--dangerously-skip-permissions")
			} else {
				out = append(out, "--permission-mode", "acceptEdits")
			}
		}

	case "antigravity":
		out = append([]string(nil), base...)
		if cleanModel != "" {
			out = append(out, "--model", cleanModel)
		}
		if cleanEffort != "" {
			out = append(out, "--effort", cleanEffort)
		}
		if role == "reviewer" {
			out = append(out, "--mode", "plan")
		} else if shouldApplyMode {
			if effMode == "full" {
				out = append(out, "--dangerously-skip-permissions")
			} else {
				out = append(out, "--mode", "accept-edits")
			}
		}

	case "opencode":
		out = append([]string(nil), base...)
		if cleanModel != "" {
			out = append(out, "-m", cleanModel)
		}

	default:
		out = append([]string(nil), base...)
		if cleanModel != "" {
			out = append(out, "--model", cleanModel)
		}
	}

	cleanTask := strings.TrimSpace(task)
	if cleanTask == "" {
		return out
	}
	if singleLine || (runtime.GOOS == "windows" && key != "antigravity") {
		cleanTask = flattenSingleLine(cleanTask)
	}
	switch key {
	case "antigravity":
		out = append(out, "-i", cleanTask)
	case "opencode":
		out = append(out, "--prompt", cleanTask)
	default:
		out = append(out, cleanTask)
	}
	return out
}

func flattenSingleLine(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	parts := strings.Split(s, "\n")
	kept := make([]string, 0, len(parts))
	for _, p := range parts {
		if t := strings.TrimSpace(p); t != "" {
			kept = append(kept, t)
		}
	}
	return strings.Join(kept, " | ")
}
