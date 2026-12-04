package hccollab

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/proc"
)

// MCPTargetStatus describes whether `herdr-collab` MCP is configured for a specific CLI.
type MCPTargetStatus struct {
	CLI        string `json:"cli"`
	Installed  bool   `json:"installed"`
	Configured bool   `json:"configured"`
	Endpoint   string `json:"endpoint,omitempty"`
	ConfigPath string `json:"config_path,omitempty"`
	Error      string `json:"error,omitempty"`
}

// MCPConfigStatus reports overall `herdr-collab` MCP configuration across supported CLIs.
type MCPConfigStatus struct {
	OK       bool              `json:"ok"`
	Name     string            `json:"name"`
	Endpoint string            `json:"endpoint"`
	Targets  []MCPTargetStatus `json:"targets"`
}

var (
	mcpLookPath = exec.LookPath
	mcpRunCLI   = runMCPCLI
)

func runMCPCLI(ctx context.Context, bin string, args ...string) (string, error) {
	runCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(runCtx, bin, args...)
	proc.HideWindow(cmd)
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func defaultMCPEndpoint() string {
	return "http://" + daemonAdminAddr() + "/mcp"
}

func normalizeMCPTarget(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "claude", "claude-code":
		return "claude"
	case "codex", "openai-codex":
		return "codex"
	case "agy", "antigravity", "antigravity-cli":
		return "antigravity"
	case "opencode":
		return "opencode"
	default:
		return ""
	}
}

func claudeConfigPath() string {
	home, err := userHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, ".claude.json")
}

func agyMCPConfigPath() string {
	home, err := userHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, ".gemini", "config", "mcp_config.json")
}

func codexConfigPath() string {
	home, err := userHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, ".codex", "config.toml")
}

func opencodeConfigPath() string {
	home, err := userHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, ".config", "opencode", "opencode.json")
}

func cliBinaryExists(names ...string) (string, bool) {
	for _, n := range names {
		if p, err := mcpLookPath(n); err == nil && p != "" {
			return p, true
		}
	}
	return "", false
}

func inspectClaudeMCP() MCPTargetStatus {
	p := claudeConfigPath()
	_, binOK := cliBinaryExists("claude")
	st := MCPTargetStatus{
		CLI:        "claude",
		Installed:  binOK,
		ConfigPath: p,
	}
	if p == "" {
		return st
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return st
	}
	var doc struct {
		MCPServers map[string]struct {
			URL string `json:"url"`
		} `json:"mcpServers"`
	}
	if json.Unmarshal(raw, &doc) == nil && doc.MCPServers != nil {
		if entry, ok := doc.MCPServers[mcpServerName]; ok {
			st.Configured = true
			st.Endpoint = strings.TrimSpace(entry.URL)
		}
	}
	return st
}

func inspectAgyMCP() MCPTargetStatus {
	p := agyMCPConfigPath()
	_, binOK := cliBinaryExists("agy")
	st := MCPTargetStatus{
		CLI:        "antigravity",
		Installed:  binOK,
		ConfigPath: p,
	}
	if p == "" {
		return st
	}
	doc, exists, err := readJSONObjectFile(p)
	if err != nil || !exists {
		return st
	}
	servers, ok := doc["mcpServers"].(map[string]any)
	if !ok {
		return st
	}
	if entry, ok := servers[mcpServerName].(map[string]any); ok {
		st.Configured = true
		if u, _ := entry["url"].(string); strings.TrimSpace(u) != "" {
			st.Endpoint = strings.TrimSpace(u)
		} else if u, _ := entry["serverUrl"].(string); strings.TrimSpace(u) != "" {
			st.Endpoint = strings.TrimSpace(u)
		}
	}
	return st
}

var (
	codexSectionRe = regexp.MustCompile(`^\s*\[mcp_servers\.(?:"herdr-collab"|herdr-collab)\]\s*$`)
	tomlHeaderRe   = regexp.MustCompile(`^\s*\[`)
	tomlURLRe      = regexp.MustCompile(`^\s*url\s*=\s*"([^"]*)"`)
)

func inspectCodexMCP() MCPTargetStatus {
	p := codexConfigPath()
	_, binOK := cliBinaryExists("codex")
	st := MCPTargetStatus{
		CLI:        "codex",
		Installed:  binOK,
		ConfigPath: p,
	}
	if p == "" {
		return st
	}
	raw, err := os.ReadFile(p)
	if err != nil {
		return st
	}
	lines := strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n")
	inSection := false
	for _, line := range lines {
		if codexSectionRe.MatchString(line) {
			st.Configured = true
			inSection = true
			continue
		}
		if inSection {
			if tomlHeaderRe.MatchString(line) {
				break
			}
			if m := tomlURLRe.FindStringSubmatch(line); len(m) == 2 {
				st.Endpoint = strings.TrimSpace(m[1])
			}
		}
	}
	return st
}

func inspectOpencodeMCP() MCPTargetStatus {
	p := opencodeConfigPath()
	_, binOK := cliBinaryExists("opencode")
	st := MCPTargetStatus{
		CLI:        "opencode",
		Installed:  binOK,
		ConfigPath: p,
	}
	if p == "" {
		return st
	}
	doc, exists, err := readJSONObjectFile(p)
	if err != nil || !exists {
		return st
	}
	if mcpMap, ok := doc["mcp"].(map[string]any); ok {
		if entry, ok := mcpMap[mcpServerName].(map[string]any); ok {
			st.Configured = true
			if u, _ := entry["url"].(string); strings.TrimSpace(u) != "" {
				st.Endpoint = strings.TrimSpace(u)
			}
		}
	}
	return st
}

// InspectMCPConfigs returns fast (<2ms) local configuration status for `herdr-collab` MCP across CLIs.
func InspectMCPConfigs(endpoint string) MCPConfigStatus {
	ep := strings.TrimSpace(endpoint)
	if ep == "" {
		ep = defaultMCPEndpoint()
	}
	return MCPConfigStatus{
		OK:       true,
		Name:     mcpServerName,
		Endpoint: ep,
		Targets: []MCPTargetStatus{
			inspectClaudeMCP(),
			inspectCodexMCP(),
			inspectAgyMCP(),
			inspectOpencodeMCP(),
		},
	}
}

func installClaudeMCP(ctx context.Context, endpoint string) error {
	bin, ok := cliBinaryExists("claude")
	if !ok {
		return fmt.Errorf("claude CLI not found in PATH")
	}
	// Remove existing user-scope entry first so endpoint updates are idempotent.
	_, _ = mcpRunCLI(ctx, bin, "mcp", "remove", "--scope", "user", mcpServerName)
	out, err := mcpRunCLI(ctx, bin, "mcp", "add", "--transport", "http", "--scope", "user", mcpServerName, endpoint)
	if err != nil {
		if out != "" {
			return fmt.Errorf("%v: %s", err, out)
		}
		return err
	}
	return nil
}

func removeClaudeMCP(ctx context.Context) error {
	bin, ok := cliBinaryExists("claude")
	if !ok {
		return nil
	}
	out, err := mcpRunCLI(ctx, bin, "mcp", "remove", "--scope", "user", mcpServerName)
	if err != nil && !strings.Contains(strings.ToLower(out), "not found") && !strings.Contains(strings.ToLower(out), "no mcp server") {
		if out != "" {
			return fmt.Errorf("%v: %s", err, out)
		}
		return err
	}
	return nil
}

func installCodexMCP(ctx context.Context, endpoint string) error {
	bin, ok := cliBinaryExists("codex")
	if !ok {
		return fmt.Errorf("codex CLI not found in PATH")
	}
	_, _ = mcpRunCLI(ctx, bin, "mcp", "remove", mcpServerName)
	out, err := mcpRunCLI(ctx, bin, "mcp", "add", mcpServerName, "--url", endpoint)
	if err != nil {
		if out != "" {
			return fmt.Errorf("%v: %s", err, out)
		}
		return err
	}
	return nil
}

func removeCodexMCP(ctx context.Context) error {
	bin, ok := cliBinaryExists("codex")
	if !ok {
		return nil
	}
	out, err := mcpRunCLI(ctx, bin, "mcp", "remove", mcpServerName)
	if err != nil && !strings.Contains(strings.ToLower(out), "not found") && !strings.Contains(strings.ToLower(out), "no mcp server") {
		if out != "" {
			return fmt.Errorf("%v: %s", err, out)
		}
		return err
	}
	return nil
}

func installAgyMCPFile(endpoint string) error {
	p := agyMCPConfigPath()
	if p == "" {
		return fmt.Errorf("cannot resolve user home directory")
	}
	doc, _, err := readJSONObjectFile(p)
	if err != nil {
		return err
	}
	servers, ok := doc["mcpServers"].(map[string]any)
	if !ok || servers == nil {
		servers = map[string]any{}
	}
	servers[mcpServerName] = map[string]any{
		"url": endpoint,
	}
	doc["mcpServers"] = servers
	return writeJSONAtomic(p, doc, 0644)
}

func removeAgyMCPFile() error {
	p := agyMCPConfigPath()
	if p == "" {
		return nil
	}
	doc, exists, err := readJSONObjectFile(p)
	if err != nil || !exists {
		return err
	}
	servers, ok := doc["mcpServers"].(map[string]any)
	if !ok {
		return nil
	}
	if _, found := servers[mcpServerName]; !found {
		return nil
	}
	delete(servers, mcpServerName)
	doc["mcpServers"] = servers
	return writeJSONAtomic(p, doc, 0644)
}

func installAgyMCP(ctx context.Context, endpoint string) error {
	if bin, ok := cliBinaryExists("agy"); ok {
		if _, err := mcpRunCLI(ctx, bin, "mcp", "add", "--type", "http", mcpServerName, endpoint); err == nil {
			return nil
		}
	}
	return installAgyMCPFile(endpoint)
}

func removeAgyMCP(ctx context.Context) error {
	if bin, ok := cliBinaryExists("agy"); ok {
		if _, err := mcpRunCLI(ctx, bin, "mcp", "remove", mcpServerName); err == nil {
			return nil
		}
	}
	return removeAgyMCPFile()
}

func installOpencodeMCP(endpoint string) error {
	p := opencodeConfigPath()
	if p == "" {
		return fmt.Errorf("cannot resolve user home directory")
	}
	doc, _, err := readJSONObjectFile(p)
	if err != nil {
		return err
	}
	mcpMap, ok := doc["mcp"].(map[string]any)
	if !ok || mcpMap == nil {
		mcpMap = map[string]any{}
	}
	mcpMap[mcpServerName] = map[string]any{
		"type":    "remote",
		"url":     endpoint,
		"enabled": true,
	}
	doc["mcp"] = mcpMap
	return writeJSONAtomic(p, doc, 0644)
}

func removeOpencodeMCP() error {
	p := opencodeConfigPath()
	if p == "" {
		return nil
	}
	doc, exists, err := readJSONObjectFile(p)
	if err != nil || !exists {
		return err
	}
	mcpMap, ok := doc["mcp"].(map[string]any)
	if !ok {
		return nil
	}
	if _, found := mcpMap[mcpServerName]; !found {
		return nil
	}
	delete(mcpMap, mcpServerName)
	doc["mcp"] = mcpMap
	return writeJSONAtomic(p, doc, 0644)
}

// InstallMCPConfigs registers `herdr-collab` Streamable HTTP MCP for requested targets
// (or all currently installed CLIs when targets is empty).
func InstallMCPConfigs(ctx context.Context, endpoint string, targets []string) MCPConfigStatus {
	ep := strings.TrimSpace(endpoint)
	if ep == "" {
		ep = defaultMCPEndpoint()
	}

	resolved := make([]string, 0, 4)
	seen := make(map[string]bool)
	for _, raw := range targets {
		if k := normalizeMCPTarget(raw); k != "" && !seen[k] {
			seen[k] = true
			resolved = append(resolved, k)
		}
	}
	if len(resolved) == 0 {
		cur := InspectMCPConfigs(ep)
		for _, t := range cur.Targets {
			if t.Installed {
				resolved = append(resolved, t.CLI)
			}
		}
	}

	errs := make(map[string]string)
	for _, cli := range resolved {
		var err error
		switch cli {
		case "claude":
			err = installClaudeMCP(ctx, ep)
		case "codex":
			err = installCodexMCP(ctx, ep)
		case "antigravity":
			err = installAgyMCP(ctx, ep)
		case "opencode":
			err = installOpencodeMCP(ep)
		}
		if err != nil {
			errs[cli] = err.Error()
		}
	}

	st := InspectMCPConfigs(ep)
	for i := range st.Targets {
		if msg, ok := errs[st.Targets[i].CLI]; ok {
			st.Targets[i].Error = msg
		}
	}
	return st
}

// RemoveMCPConfigs removes `herdr-collab` MCP from requested targets (or all configured targets if empty).
func RemoveMCPConfigs(ctx context.Context, endpoint string, targets []string) MCPConfigStatus {
	ep := strings.TrimSpace(endpoint)
	if ep == "" {
		ep = defaultMCPEndpoint()
	}

	resolved := make([]string, 0, 4)
	seen := make(map[string]bool)
	for _, raw := range targets {
		if k := normalizeMCPTarget(raw); k != "" && !seen[k] {
			seen[k] = true
			resolved = append(resolved, k)
		}
	}
	if len(resolved) == 0 {
		cur := InspectMCPConfigs(ep)
		for _, t := range cur.Targets {
			if t.Configured {
				resolved = append(resolved, t.CLI)
			}
		}
	}

	errs := make(map[string]string)
	for _, cli := range resolved {
		var err error
		switch cli {
		case "claude":
			err = removeClaudeMCP(ctx)
		case "codex":
			err = removeCodexMCP(ctx)
		case "antigravity":
			err = removeAgyMCP(ctx)
		case "opencode":
			err = removeOpencodeMCP()
		}
		if err != nil {
			errs[cli] = err.Error()
		}
	}

	st := InspectMCPConfigs(ep)
	for i := range st.Targets {
		if msg, ok := errs[st.Targets[i].CLI]; ok {
			st.Targets[i].Error = msg
		}
	}
	return st
}
