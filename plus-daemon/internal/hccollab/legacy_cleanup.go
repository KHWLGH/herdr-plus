package hccollab

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const legacyAgyHookKey = "herdr-plus-collab"

var userHomeDir = os.UserHomeDir

// LegacyCleanupReport summarizes any old Herdr-managed CLI hooks that were surgically removed.
type LegacyCleanupReport struct {
	ClaudeRemoved bool `json:"claude_removed"`
	AgyRemoved    bool `json:"agy_removed"`
	CodexRemoved  bool `json:"codex_removed"`
}

func isLegacyCodexCommand(cmd string) bool {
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

func filterLegacyCodexEntries(entries []any) []any {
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
			if isLegacyCodexCommand(cmd) {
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

// CleanupLegacyHooks surgically removes any legacy Herdr Plus CLI hook entries left by earlier
// builds while strictly preserving all user-defined hooks. Never installs any hooks.
func CleanupLegacyHooks(stateDir string) LegacyCleanupReport {
	var rep LegacyCleanupReport

	if strings.TrimSpace(stateDir) != "" {
		claudePath := filepath.Join(stateDir, "hooks", "claude-planner-settings.json")
		if err := os.Remove(claudePath); err == nil {
			rep.ClaudeRemoved = true
			_ = os.Remove(filepath.Dir(claudePath)) // remove empty dir only
		}
	}

	home, err := userHomeDir()
	if err != nil || home == "" {
		return rep
	}

	// 1. Clean legacy `herdr-plus-collab` key in ~/.gemini/config/hooks.json
	agyPath := filepath.Join(home, ".gemini", "config", "hooks.json")
	if doc, exists, rErr := readJSONObjectFile(agyPath); rErr == nil && exists {
		if _, ok := doc[legacyAgyHookKey]; ok {
			delete(doc, legacyAgyHookKey)
			if len(doc) == 0 {
				_ = os.Remove(agyPath)
			} else {
				_ = writeJSONAtomic(agyPath, doc, 0644)
			}
			rep.AgyRemoved = true
		}
	}

	// 2. Clean legacy `plus-daemon ... hook codex` handlers in ~/.codex/hooks.json
	codexPath := filepath.Join(home, ".codex", "hooks.json")
	if doc, exists, rErr := readJSONObjectFile(codexPath); rErr == nil && exists {
		if hooksMap, ok := doc["hooks"].(map[string]any); ok && hooksMap != nil {
			changed := false
			for _, ev := range []string{"SessionStart", "UserPromptSubmit"} {
				raw, ok := hooksMap[ev].([]any)
				if !ok {
					continue
				}
				kept := filterLegacyCodexEntries(raw)
				if len(kept) != len(raw) {
					changed = true
					if len(kept) == 0 {
						delete(hooksMap, ev)
					} else {
						hooksMap[ev] = kept
					}
				}
			}
			if changed {
				if len(hooksMap) == 0 {
					delete(doc, "hooks")
				} else {
					doc["hooks"] = hooksMap
				}
				if len(doc) == 0 {
					_ = os.Remove(codexPath)
				} else {
					_ = writeJSONAtomic(codexPath, doc, 0644)
				}
				rep.CodexRemoved = true
			}
		}
	}

	return rep
}
