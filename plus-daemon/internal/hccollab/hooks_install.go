package hccollab

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const (
	// AgyHookKey is the surgical top-level key managed inside `~/.gemini/config/hooks.json`.
	AgyHookKey = "herdr-plus-collab"
)

var userHomeDir = os.UserHomeDir

// HookStatus reports whether lifecycle hooks are present for Claude session-only settings, Agy, and Codex.
type HookStatus struct {
	OK                 bool   `json:"ok"`
	ClaudeSessionPath  string `json:"claude_session_path"`
	ClaudeSessionReady bool   `json:"claude_session_ready"`
	AgyPath            string `json:"agy_path"`
	AgyInstalled       bool   `json:"agy_installed"`
	CodexPath          string `json:"codex_path"`
	CodexInstalled     bool   `json:"codex_installed"`
}

func quoteHookExe(daemonExe string) string {
	exe := strings.TrimSpace(daemonExe)
	if exe == "" {
		if p, err := os.Executable(); err == nil && p != "" {
			exe = p
		} else {
			exe = "plus-daemon"
		}
	}
	return `"` + exe + `"`
}

func claudeSessionSettingsPath(stateDir string) string {
	if strings.TrimSpace(stateDir) == "" {
		return ""
	}
	return filepath.Join(stateDir, "hooks", "claude-planner-settings.json")
}

func agyHooksPath() string {
	home, err := userHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, ".gemini", "config", "hooks.json")
}

func codexHooksPath() string {
	home, err := userHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, ".codex", "hooks.json")
}

// EnsureClaudeSessionSettings writes an isolated session-only `--settings` JSON file
// inside `stateDir/hooks/` so `~/.claude/settings.json` is never modified.
func EnsureClaudeSessionSettings(stateDir, daemonExe string) (string, error) {
	p := claudeSessionSettingsPath(stateDir)
	if p == "" {
		return "", fmt.Errorf("missing stateDir")
	}
	if err := os.MkdirAll(filepath.Dir(p), 0755); err != nil {
		return "", err
	}
	exe := quoteHookExe(daemonExe)
	doc := map[string]any{
		"hooks": map[string]any{
			"SessionStart": []map[string]any{
				{
					"matcher": "compact",
					"hooks": []map[string]any{
						{
							"type":    "command",
							"command": exe + " hook claude --event SessionStart",
							"timeout": 5,
						},
					},
				},
			},
			"UserPromptSubmit": []map[string]any{
				{
					"hooks": []map[string]any{
						{
							"type":    "command",
							"command": exe + " hook claude --event UserPromptSubmit",
							"timeout": 5,
						},
					},
				},
			},
		},
	}
	if err := writeJSONAtomic(p, doc, 0644); err != nil {
		return "", err
	}
	return p, nil
}

func isManagedCodexCommand(cmd string) bool {
	low := strings.ToLower(cmd)
	return strings.Contains(low, "plus-daemon") && strings.Contains(low, "hook codex")
}

func readJSONObjectFile(path string) (map[string]any, bool, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return map[string]any{}, false, nil
		}
		return nil, false, err
	}
	if strings.TrimSpace(string(raw)) == "" {
		return map[string]any{}, true, nil
	}
	var doc map[string]any
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, true, fmt.Errorf("invalid JSON in %s: %w", path, err)
	}
	if doc == nil {
		doc = map[string]any{}
	}
	return doc, true, nil
}

func writeJSONAtomic(path string, doc any, perm os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(doc, "", "  ")
	if err != nil {
		return err
	}
	b = append(b, '\n')
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, b, perm); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func syncAgyHooks(daemonExe string) error {
	p := agyHooksPath()
	if p == "" {
		return fmt.Errorf("cannot resolve user home directory")
	}
	doc, _, err := readJSONObjectFile(p)
	if err != nil {
		return err
	}
	exe := quoteHookExe(daemonExe)
	doc[AgyHookKey] = map[string]any{
		"PreInvocation": []map[string]any{
			{
				"type":    "command",
				"command": exe + " hook agy",
				"timeout": 5,
			},
		},
	}
	return writeJSONAtomic(p, doc, 0644)
}

func removeAgyHooks() error {
	p := agyHooksPath()
	if p == "" {
		return nil
	}
	doc, exists, err := readJSONObjectFile(p)
	if err != nil || !exists {
		return err
	}
	if _, ok := doc[AgyHookKey]; !ok {
		return nil
	}
	delete(doc, AgyHookKey)
	if len(doc) == 0 {
		return os.Remove(p)
	}
	return writeJSONAtomic(p, doc, 0644)
}

func filterCodexHookEntries(entries []any) []any {
	kept := make([]any, 0, len(entries))
	for _, entry := range entries {
		m, ok := entry.(map[string]any)
		if !ok {
			kept = append(kept, entry)
			continue
		}
		hooksRaw, hasHooks := m["hooks"].([]any)
		if !hasHooks {
			kept = append(kept, entry)
			continue
		}
		keptHandlers := make([]any, 0, len(hooksRaw))
		for _, h := range hooksRaw {
			hm, ok := h.(map[string]any)
			if !ok {
				keptHandlers = append(keptHandlers, h)
				continue
			}
			cmd, _ := hm["command"].(string)
			if isManagedCodexCommand(cmd) {
				continue
			}
			keptHandlers = append(keptHandlers, h)
		}
		if len(keptHandlers) == 0 {
			continue
		}
		cloned := make(map[string]any, len(m))
		for k, v := range m {
			cloned[k] = v
		}
		cloned["hooks"] = keptHandlers
		kept = append(kept, cloned)
	}
	return kept
}

func syncCodexHooks(daemonExe string) error {
	p := codexHooksPath()
	if p == "" {
		return fmt.Errorf("cannot resolve user home directory")
	}
	doc, _, err := readJSONObjectFile(p)
	if err != nil {
		return err
	}
	hooksMap, ok := doc["hooks"].(map[string]any)
	if !ok || hooksMap == nil {
		hooksMap = map[string]any{}
	}
	exe := quoteHookExe(daemonExe)

	var ssExisting []any
	if raw, ok := hooksMap["SessionStart"].([]any); ok {
		ssExisting = filterCodexHookEntries(raw)
	}
	ssExisting = append(ssExisting, map[string]any{
		"matcher": "compact",
		"hooks": []map[string]any{
			{
				"type":    "command",
				"command": exe + " hook codex --event SessionStart",
				"timeout": 5,
			},
		},
	})
	hooksMap["SessionStart"] = ssExisting

	var upExisting []any
	if raw, ok := hooksMap["UserPromptSubmit"].([]any); ok {
		upExisting = filterCodexHookEntries(raw)
	}
	upExisting = append(upExisting, map[string]any{
		"hooks": []map[string]any{
			{
				"type":    "command",
				"command": exe + " hook codex --event UserPromptSubmit",
				"timeout": 5,
			},
		},
	})
	hooksMap["UserPromptSubmit"] = upExisting

	doc["hooks"] = hooksMap
	return writeJSONAtomic(p, doc, 0644)
}

func removeCodexHooks() error {
	p := codexHooksPath()
	if p == "" {
		return nil
	}
	doc, exists, err := readJSONObjectFile(p)
	if err != nil || !exists {
		return err
	}
	hooksMap, ok := doc["hooks"].(map[string]any)
	if !ok || hooksMap == nil {
		return nil
	}
	changed := false
	for _, ev := range []string{"SessionStart", "UserPromptSubmit"} {
		raw, ok := hooksMap[ev].([]any)
		if !ok {
			continue
		}
		kept := filterCodexHookEntries(raw)
		if len(kept) != len(raw) {
			changed = true
			if len(kept) == 0 {
				delete(hooksMap, ev)
			} else {
				hooksMap[ev] = kept
			}
		}
	}
	if !changed {
		return nil
	}
	if len(hooksMap) == 0 {
		delete(doc, "hooks")
	} else {
		doc["hooks"] = hooksMap
	}
	if len(doc) == 0 {
		return os.Remove(p)
	}
	return writeJSONAtomic(p, doc, 0644)
}

func hasCodexManagedHook(path string) bool {
	doc, exists, err := readJSONObjectFile(path)
	if err != nil || !exists {
		return false
	}
	hooksMap, ok := doc["hooks"].(map[string]any)
	if !ok {
		return false
	}
	for _, ev := range []string{"SessionStart", "UserPromptSubmit"} {
		entries, ok := hooksMap[ev].([]any)
		if !ok {
			continue
		}
		for _, entry := range entries {
			m, ok := entry.(map[string]any)
			if !ok {
				continue
			}
			handlers, ok := m["hooks"].([]any)
			if !ok {
				continue
			}
			for _, h := range handlers {
				hm, ok := h.(map[string]any)
				if !ok {
					continue
				}
				if cmd, _ := hm["command"].(string); isManagedCodexCommand(cmd) {
					return true
				}
			}
		}
	}
	return false
}

// InspectHooks reports installation status across Claude session settings, Agy, and Codex.
func InspectHooks(stateDir string) HookStatus {
	claudePath := claudeSessionSettingsPath(stateDir)
	agyPath := agyHooksPath()
	codexPath := codexHooksPath()

	st := HookStatus{
		OK:                true,
		ClaudeSessionPath: claudePath,
		AgyPath:           agyPath,
		CodexPath:         codexPath,
	}
	if claudePath != "" {
		if info, err := os.Stat(claudePath); err == nil && !info.IsDir() && info.Size() > 0 {
			st.ClaudeSessionReady = true
		}
	}
	if agyPath != "" {
		if doc, exists, err := readJSONObjectFile(agyPath); err == nil && exists {
			_, st.AgyInstalled = doc[AgyHookKey]
		}
	}
	if codexPath != "" {
		st.CodexInstalled = hasCodexManagedHook(codexPath)
	}
	return st
}

// SyncHooks installs/updates hooks surgically for the requested targets (`claude-session`, `agy`, `codex`).
// If targets is empty, all three are synced.
func SyncHooks(stateDir, daemonExe string, targets []string) (HookStatus, error) {
	if len(targets) == 0 {
		targets = []string{"claude-session", "agy", "codex"}
	}
	for _, t := range targets {
		switch strings.ToLower(strings.TrimSpace(t)) {
		case "claude", "claude-session":
			if _, err := EnsureClaudeSessionSettings(stateDir, daemonExe); err != nil {
				return InspectHooks(stateDir), err
			}
		case "agy", "antigravity":
			if err := syncAgyHooks(daemonExe); err != nil {
				return InspectHooks(stateDir), err
			}
		case "codex":
			if err := syncCodexHooks(daemonExe); err != nil {
				return InspectHooks(stateDir), err
			}
		}
	}
	return InspectHooks(stateDir), nil
}

// RemoveHooks surgically removes Herdr Plus hooks for the requested targets while preserving all user hooks.
func RemoveHooks(stateDir string, targets []string) (HookStatus, error) {
	if len(targets) == 0 {
		targets = []string{"agy", "codex"}
	}
	for _, t := range targets {
		switch strings.ToLower(strings.TrimSpace(t)) {
		case "claude", "claude-session":
			if p := claudeSessionSettingsPath(stateDir); p != "" {
				_ = os.Remove(p)
			}
		case "agy", "antigravity":
			if err := removeAgyHooks(); err != nil {
				return InspectHooks(stateDir), err
			}
		case "codex":
			if err := removeCodexHooks(); err != nil {
				return InspectHooks(stateDir), err
			}
		}
	}
	return InspectHooks(stateDir), nil
}
