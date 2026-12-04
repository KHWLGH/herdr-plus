package climodels

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/proc"
)

// ModelOption describes one selectable model exposed by a CLI tool.
type ModelOption struct {
	ID                     string   `json:"id"`
	Label                  string   `json:"label"`
	Description            string   `json:"description,omitempty"`
	Default                bool     `json:"default,omitempty"`
	Fast                   bool     `json:"fast,omitempty"`
	DefaultReasoningEffort string   `json:"default_reasoning_effort,omitempty"`
	ReasoningEfforts       []string `json:"reasoning_efforts,omitempty"`
}

// CLICatalog describes all models discovered for a single CLI tool.
type CLICatalog struct {
	CLI          string        `json:"cli"`
	Installed    bool          `json:"installed"`
	DefaultModel string        `json:"default_model,omitempty"`
	Models       []ModelOption `json:"models"`
	Source       string        `json:"source,omitempty"`
	Error        string        `json:"error,omitempty"`
	FetchedAt    int64         `json:"fetched_at"`
}

// DiscoveryResult is the response returned by `plus-daemon models` and `/api/models`.
type DiscoveryResult struct {
	OK       bool         `json:"ok"`
	Catalogs []CLICatalog `json:"catalogs"`
	TookMs   int64        `json:"took_ms"`
}

// Cache caches discovered CLI model catalogs with a TTL.
type Cache struct {
	mu       sync.Mutex
	ttl      time.Duration
	catalogs map[string]CLICatalog
}

// NewCache creates a model discovery cache with a 5-minute default TTL.
func NewCache(ttl time.Duration) *Cache {
	if ttl <= 0 {
		ttl = 5 * time.Minute
	}
	return &Cache{
		ttl:      ttl,
		catalogs: make(map[string]CLICatalog),
	}
}

// NormalizeCLIKey normalizes CLI aliases to canonical keys.
func NormalizeCLIKey(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "agy", "antigravity", "antigravity-cli":
		return "antigravity"
	case "claude", "claude-code":
		return "claude"
	case "codex", "openai-codex":
		return "codex"
	case "pi", "pi-coding-agent":
		return "pi"
	case "opencode":
		return "opencode"
	default:
		return strings.ToLower(strings.TrimSpace(raw))
	}
}

var supportedCLIs = []string{"antigravity", "codex", "claude", "opencode", "pi"}

// Discover returns model catalogs for the specified CLI (or all supported CLIs when cliFilter is empty).
func (c *Cache) Discover(ctx context.Context, cliFilter string, forceRefresh bool) DiscoveryResult {
	start := time.Now()
	var targets []string
	if norm := NormalizeCLIKey(cliFilter); norm != "" {
		targets = []string{norm}
	} else {
		targets = append([]string(nil), supportedCLIs...)
	}

	results := make([]CLICatalog, len(targets))
	var wg sync.WaitGroup
	now := time.Now()

	for i, cli := range targets {
		if !forceRefresh {
			c.mu.Lock()
			cached, ok := c.catalogs[cli]
			c.mu.Unlock()
			if ok && cached.FetchedAt > 0 && now.Sub(time.UnixMilli(cached.FetchedAt)) < c.ttl {
				results[i] = cached
				continue
			}
		}

		wg.Add(1)
		go func(idx int, key string) {
			defer wg.Done()
			cat := probeCLI(ctx, key)
			c.mu.Lock()
			c.catalogs[key] = cat
			c.mu.Unlock()
			results[idx] = cat
		}(i, cli)
	}
	wg.Wait()

	return DiscoveryResult{
		OK:       true,
		Catalogs: results,
		TookMs:   time.Since(start).Milliseconds(),
	}
}

func isFastModel(id, label string) bool {
	s := strings.ToLower(id + " " + label)
	tokens := strings.FieldsFunc(s, func(r rune) bool {
		return r == '-' || r == '_' || r == ' ' || r == '/' || r == '(' || r == ')' || r == '[' || r == ']' || r == ':' || r == '.'
	})
	for _, tok := range tokens {
		switch tok {
		case "low", "flash", "haiku", "mini", "nano", "lite", "fast":
			return true
		}
	}
	return false
}

func dedupAndMarkDefault(models []ModelOption, defaultModel string) ([]ModelOption, string) {
	seen := make(map[string]int, len(models))
	out := make([]ModelOption, 0, len(models))
	defTrim := strings.TrimSpace(defaultModel)
	resolvedDefault := defTrim

	for _, m := range models {
		id := strings.TrimSpace(m.ID)
		if id == "" {
			continue
		}
		label := strings.TrimSpace(m.Label)
		if label == "" {
			label = id
		}
		m.ID = id
		m.Label = label
		if !m.Fast {
			m.Fast = isFastModel(id, label)
		}
		if defTrim != "" && (strings.EqualFold(id, defTrim) || strings.EqualFold(label, defTrim)) {
			m.Default = true
			resolvedDefault = id
		}
		if idx, exists := seen[id]; exists {
			if out[idx].Label == out[idx].ID && label != id {
				out[idx].Label = label
			}
			if out[idx].Description == "" && m.Description != "" {
				out[idx].Description = m.Description
			}
			if out[idx].DefaultReasoningEffort == "" && m.DefaultReasoningEffort != "" {
				out[idx].DefaultReasoningEffort = m.DefaultReasoningEffort
			}
			if len(out[idx].ReasoningEfforts) == 0 && len(m.ReasoningEfforts) > 0 {
				out[idx].ReasoningEfforts = append([]string(nil), m.ReasoningEfforts...)
			}
			if m.Default {
				out[idx].Default = true
			}
			continue
		}
		seen[id] = len(out)
		out = append(out, m)
	}
	return out, resolvedDefault
}

func runCLIHidden(ctx context.Context, timeout time.Duration, bin string, args ...string) (string, string, error) {
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	cmd := exec.CommandContext(runCtx, bin, args...)
	proc.HideWindow(cmd)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	return stdout.String(), stderr.String(), err
}

func probeCLI(ctx context.Context, cliKey string) CLICatalog {
	homeDir, _ := os.UserHomeDir()
	nowMs := time.Now().UnixMilli()

	switch cliKey {
	case "antigravity":
		return probeAntigravity(ctx, homeDir, nowMs)
	case "codex":
		return probeCodex(ctx, homeDir, nowMs)
	case "claude":
		return probeClaude(homeDir, nowMs)
	case "opencode":
		return probeOpenCode(ctx, homeDir, nowMs)
	case "pi":
		return probePi(ctx, homeDir, nowMs)
	default:
		return CLICatalog{
			CLI:       cliKey,
			Installed: false,
			Models:    []ModelOption{},
			Error:     "unsupported CLI",
			FetchedAt: nowMs,
		}
	}
}

func probeAntigravity(ctx context.Context, homeDir string, nowMs int64) CLICatalog {
	cat := CLICatalog{CLI: "antigravity", Models: []ModelOption{}, FetchedAt: nowMs}

	var defaultModel string
	if homeDir != "" {
		cfgPath := filepath.Join(homeDir, ".gemini", "antigravity-cli", "settings.json")
		if raw, err := os.ReadFile(cfgPath); err == nil {
			var s struct {
				Model string `json:"model"`
			}
			if json.Unmarshal(raw, &s) == nil {
				defaultModel = strings.TrimSpace(s.Model)
			}
		}
	}

	bin, err := exec.LookPath("agy")
	if err != nil {
		cat.Installed = false
		return cat
	}
	cat.Installed = true
	cat.Source = "agy models"

	stdout, stderr, runErr := runCLIHidden(ctx, 8*time.Second, bin, "models")
	if runErr != nil && strings.TrimSpace(stdout) == "" {
		cat.Error = strings.TrimSpace(stderr)
		if cat.Error == "" {
			cat.Error = runErr.Error()
		}
		cat.DefaultModel = defaultModel
		return cat
	}

	parsed := ParseAgyModelsOutput(stdout)
	for i := range parsed {
		if len(parsed[i].ReasoningEfforts) == 0 {
			parsed[i].ReasoningEfforts = []string{"low", "medium", "high", "xhigh", "max"}
		}
	}
	cat.Models, cat.DefaultModel = dedupAndMarkDefault(parsed, defaultModel)
	return cat
}

// ParseAgyModelsOutput parses tabular `id\tlabel` output from `agy models`.
func ParseAgyModelsOutput(raw string) []ModelOption {
	var out []ModelOption
	sc := bufio.NewScanner(strings.NewReader(raw))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		lower := strings.ToLower(line)
		if strings.HasPrefix(lower, "fetching ") || strings.HasPrefix(lower, "available models") {
			continue
		}
		var id, label string
		if parts := strings.SplitN(line, "\t", 2); len(parts) == 2 {
			id = strings.TrimSpace(parts[0])
			label = strings.TrimSpace(parts[1])
		} else {
			fields := strings.Fields(line)
			if len(fields) == 0 {
				continue
			}
			id = fields[0]
			if len(fields) > 1 {
				label = strings.Join(fields[1:], " ")
			} else {
				label = id
			}
		}
		if id == "" || strings.ContainsAny(id, ":()") {
			continue
		}
		out = append(out, ModelOption{
			ID:    id,
			Label: label,
			Fast:  isFastModel(id, label),
		})
	}
	return out
}

func probeCodex(ctx context.Context, homeDir string, nowMs int64) CLICatalog {
	cat := CLICatalog{CLI: "codex", Models: []ModelOption{}, FetchedAt: nowMs}

	var defaultModel, customCatalogPath string
	if homeDir != "" {
		cfgPath := filepath.Join(homeDir, ".codex", "config.toml")
		if raw, err := os.ReadFile(cfgPath); err == nil {
			defaultModel, customCatalogPath = ParseCodexConfigTOML(string(raw))
		}
	}

	bin, err := exec.LookPath("codex")
	if err != nil {
		cat.Installed = false
		return cat
	}
	cat.Installed = true

	var parsed []ModelOption
	stdout, stderr, runErr := runCLIHidden(ctx, 6*time.Second, bin, "debug", "models")
	if runErr == nil && strings.TrimSpace(stdout) != "" {
		if m, pErr := ParseCodexModelsJSON([]byte(stdout)); pErr == nil {
			parsed = m
			cat.Source = "codex debug models"
		}
	}

	if len(parsed) == 0 && homeDir != "" {
		var candidates []string
		if customCatalogPath != "" {
			if filepath.IsAbs(customCatalogPath) {
				candidates = append(candidates, customCatalogPath)
			} else {
				candidates = append(candidates, filepath.Join(homeDir, ".codex", customCatalogPath))
			}
		}
		candidates = append(candidates,
			filepath.Join(homeDir, ".codex", "models_cache.json"),
		)
		if extraCatalogs, gErr := filepath.Glob(filepath.Join(homeDir, ".codex", "*-models.json")); gErr == nil {
			sort.Strings(extraCatalogs)
			candidates = append(candidates, extraCatalogs...)
		}
		for _, p := range candidates {
			if raw, rErr := os.ReadFile(p); rErr == nil {
				if m, pErr := ParseCodexModelsJSON(raw); pErr == nil && len(m) > 0 {
					parsed = m
					cat.Source = filepath.Base(p)
					break
				}
			}
		}
	}

	if len(parsed) == 0 && runErr != nil {
		cat.Error = strings.TrimSpace(stderr)
		if cat.Error == "" {
			cat.Error = runErr.Error()
		}
	}
	cat.Models, cat.DefaultModel = dedupAndMarkDefault(parsed, defaultModel)
	return cat
}

var tomlKVRe = regexp.MustCompile(`^([A-Za-z0-9_-]+)\s*=\s*(.+)$`)

// ParseCodexConfigTOML extracts top-level `model` and `model_catalog_json` from Codex config.toml.
func ParseCodexConfigTOML(raw string) (model string, catalogPath string) {
	inSection := false
	sc := bufio.NewScanner(strings.NewReader(raw))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		if strings.HasPrefix(line, "[") {
			inSection = true
			continue
		}
		if inSection {
			continue
		}
		m := tomlKVRe.FindStringSubmatch(line)
		if len(m) != 3 {
			continue
		}
		key := m[1]
		val := strings.TrimSpace(m[2])
		if idx := strings.Index(val, "#"); idx >= 0 && !strings.HasPrefix(val, "\"") && !strings.HasPrefix(val, "'") {
			val = strings.TrimSpace(val[:idx])
		}
		val = strings.Trim(val, `"'`)
		switch key {
		case "model":
			model = val
		case "model_catalog_json":
			catalogPath = val
		}
	}
	return model, catalogPath
}

// ParseCodexModelsJSON parses `codex debug models` / `models_cache.json` JSON output.
func ParseCodexModelsJSON(raw []byte) ([]ModelOption, error) {
	var payload struct {
		Models []struct {
			Slug                    string `json:"slug"`
			DisplayName             string `json:"display_name"`
			Description             string `json:"description"`
			Visibility              string `json:"visibility"`
			DefaultReasoningLevel   string `json:"default_reasoning_level"`
			SupportedReasoningLevels []struct {
				Effort string `json:"effort"`
			} `json:"supported_reasoning_levels"`
		} `json:"models"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		return nil, err
	}
	out := make([]ModelOption, 0, len(payload.Models))
	for _, item := range payload.Models {
		if strings.EqualFold(strings.TrimSpace(item.Visibility), "hide") {
			continue
		}
		slug := strings.TrimSpace(item.Slug)
		if slug == "" {
			continue
		}
		label := strings.TrimSpace(item.DisplayName)
		if label == "" {
			label = slug
		}
		var efforts []string
		seenEff := make(map[string]bool)
		for _, lvl := range item.SupportedReasoningLevels {
			e := strings.ToLower(strings.TrimSpace(lvl.Effort))
			if e == "" || seenEff[e] {
				continue
			}
			seenEff[e] = true
			efforts = append(efforts, e)
		}
		out = append(out, ModelOption{
			ID:                     slug,
			Label:                  label,
			Description:            strings.TrimSpace(item.Description),
			Fast:                   isFastModel(slug, label),
			DefaultReasoningEffort: strings.ToLower(strings.TrimSpace(item.DefaultReasoningLevel)),
			ReasoningEfforts:       efforts,
		})
	}
	return out, nil
}

func probeClaude(homeDir string, nowMs int64) CLICatalog {
	cat := CLICatalog{CLI: "claude", Models: []ModelOption{}, FetchedAt: nowMs}
	if _, err := exec.LookPath("claude"); err != nil {
		cat.Installed = false
		return cat
	}
	cat.Installed = true
	cat.Source = "~/.claude/settings.json"

	var parsed []ModelOption
	var defaultModel string

	if homeDir != "" {
		for _, fname := range []string{"settings.json", "settings.local.json"} {
			p := filepath.Join(homeDir, ".claude", fname)
			if raw, err := os.ReadFile(p); err == nil {
				opts, def := ParseClaudeSettings(raw)
				if def != "" {
					defaultModel = def
				}
				parsed = append(parsed, opts...)
			}
		}
	}

	// Standard Claude Code aliases always available as fallback/quick choices
	parsed = append(parsed,
		ModelOption{ID: "sonnet", Label: "Sonnet (default alias)"},
		ModelOption{ID: "opus", Label: "Opus (high reasoning alias)"},
		ModelOption{ID: "haiku", Label: "Haiku (fast alias)", Fast: true},
	)
	for i := range parsed {
		if len(parsed[i].ReasoningEfforts) == 0 {
			parsed[i].ReasoningEfforts = []string{"low", "medium", "high", "xhigh", "max"}
		}
	}

	cat.Models, cat.DefaultModel = dedupAndMarkDefault(parsed, defaultModel)
	return cat
}

// ParseClaudeSettings extracts `model`, `effortLevel`, `modelPicker.options`, and `modelSettings` keys from Claude settings JSON.
func ParseClaudeSettings(raw []byte) ([]ModelOption, string) {
	var cfg struct {
		Model       string `json:"model"`
		EffortLevel string `json:"effortLevel"`
		ModelPicker struct {
			Options []struct {
				Model       string `json:"model"`
				Label       string `json:"label"`
				Description string `json:"description"`
			} `json:"options"`
		} `json:"modelPicker"`
		ModelSettings map[string]struct {
			EffortLevel string `json:"effortLevel"`
		} `json:"modelSettings"`
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, ""
	}
	claudeEfforts := []string{"low", "medium", "high", "xhigh", "max"}
	globalEffort := strings.ToLower(strings.TrimSpace(cfg.EffortLevel))
	var out []ModelOption
	def := strings.TrimSpace(cfg.Model)
	if def != "" {
		out = append(out, ModelOption{
			ID:                     def,
			Label:                  def,
			Default:                true,
			Fast:                   isFastModel(def, def),
			DefaultReasoningEffort: globalEffort,
			ReasoningEfforts:       claudeEfforts,
		})
	}
	for _, opt := range cfg.ModelPicker.Options {
		id := strings.TrimSpace(opt.Model)
		if id == "" {
			continue
		}
		label := strings.TrimSpace(opt.Label)
		if label == "" {
			label = id
		}
		out = append(out, ModelOption{
			ID:                     id,
			Label:                  label,
			Description:            strings.TrimSpace(opt.Description),
			Fast:                   isFastModel(id, label),
			DefaultReasoningEffort: globalEffort,
			ReasoningEfforts:       claudeEfforts,
		})
	}
	for k, ms := range cfg.ModelSettings {
		id := strings.TrimSpace(k)
		if id == "" {
			continue
		}
		eff := strings.ToLower(strings.TrimSpace(ms.EffortLevel))
		if eff == "" {
			eff = globalEffort
		}
		out = append(out, ModelOption{
			ID:                     id,
			Label:                  id,
			Fast:                   isFastModel(id, id),
			DefaultReasoningEffort: eff,
			ReasoningEfforts:       claudeEfforts,
		})
	}
	return out, def
}

func probeOpenCode(ctx context.Context, homeDir string, nowMs int64) CLICatalog {
	cat := CLICatalog{CLI: "opencode", Models: []ModelOption{}, FetchedAt: nowMs}

	var defaultModel string
	if homeDir != "" {
		for _, p := range []string{
			filepath.Join(homeDir, ".config", "opencode", "opencode.json"),
			filepath.Join(homeDir, ".opencode.json"),
		} {
			if raw, err := os.ReadFile(p); err == nil {
				var cfg struct {
					Model string `json:"model"`
				}
				if json.Unmarshal(raw, &cfg) == nil && strings.TrimSpace(cfg.Model) != "" {
					defaultModel = strings.TrimSpace(cfg.Model)
					break
				}
			}
		}
	}

	bin, err := exec.LookPath("opencode")
	if err != nil {
		cat.Installed = false
		return cat
	}
	cat.Installed = true
	cat.Source = "opencode models"

	stdout, _, runErr := runCLIHidden(ctx, 6*time.Second, bin, "models")
	var parsed []ModelOption
	if runErr == nil {
		sc := bufio.NewScanner(strings.NewReader(stdout))
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if line == "" || strings.HasPrefix(line, "#") || strings.Contains(line, " ") {
				continue
			}
			parsed = append(parsed, ModelOption{
				ID:    line,
				Label: line,
				Fast:  isFastModel(line, line),
			})
		}
	}
	if defaultModel != "" {
		parsed = append([]ModelOption{{ID: defaultModel, Label: defaultModel}}, parsed...)
	}
	cat.Models, cat.DefaultModel = dedupAndMarkDefault(parsed, defaultModel)
	return cat
}

func probePi(ctx context.Context, homeDir string, nowMs int64) CLICatalog {
	cat := CLICatalog{CLI: "pi", Models: []ModelOption{}, FetchedAt: nowMs}
	bin, err := exec.LookPath("pi")
	if err != nil {
		cat.Installed = false
		return cat
	}
	cat.Installed = true
	cat.Source = "pi"

	var parsed []ModelOption
	if homeDir != "" {
		p := filepath.Join(homeDir, ".pi", "agent", "models.json")
		if raw, rErr := os.ReadFile(p); rErr == nil {
			var list []struct {
				ID   string `json:"id"`
				Name string `json:"name"`
			}
			if json.Unmarshal(raw, &list) == nil {
				for _, m := range list {
					if m.ID != "" {
						lbl := m.Name
						if lbl == "" {
							lbl = m.ID
						}
						parsed = append(parsed, ModelOption{ID: m.ID, Label: lbl, Fast: isFastModel(m.ID, lbl)})
					}
				}
			}
		}
	}
	if len(parsed) == 0 {
		stdout, _, runErr := runCLIHidden(ctx, 5*time.Second, bin, "--list-models")
		if runErr == nil {
			sc := bufio.NewScanner(strings.NewReader(stdout))
			for sc.Scan() {
				f := strings.Fields(strings.TrimSpace(sc.Text()))
				if len(f) >= 1 && !strings.HasPrefix(f[0], "-") {
					parsed = append(parsed, ModelOption{ID: f[0], Label: strings.Join(f, " "), Fast: isFastModel(f[0], "")})
				}
			}
		}
	}
	cat.Models, cat.DefaultModel = dedupAndMarkDefault(parsed, "")
	return cat
}
