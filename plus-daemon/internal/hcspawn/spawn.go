package hcspawn

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/proc"
)

// DisplayInfo stores the active Herdr terminal palette exported by Herdr Plus.
type DisplayInfo struct {
	FG        string `json:"fg,omitempty"`
	BG        string `json:"bg,omitempty"`
	Cursor    string `json:"cursor,omitempty"`
	Light     *bool  `json:"light,omitempty"`
	Theme     string `json:"theme,omitempty"`
	UpdatedAt int64  `json:"updated_at,omitempty"`
}

// Options configures a `plus-daemon spawn` invocation backed by `hc connect`.
type Options struct {
	Name          string            `json:"name,omitempty"`
	Cwd           string            `json:"cwd,omitempty"`
	On            string            `json:"on,omitempty"`
	Parent        string            `json:"parent,omitempty"`
	NoParent      bool              `json:"no_parent,omitempty"`
	NoNotify      bool              `json:"no_notify,omitempty"`
	ForceNotify   bool              `json:"force_notify,omitempty"`
	OutliveParent bool              `json:"outlive_parent,omitempty"`
	Rm            bool              `json:"rm,omitempty"`
	Keep          bool              `json:"keep,omitempty"`
	Wait          bool              `json:"wait,omitempty"`
	Timeout       float64           `json:"timeout,omitempty"`
	Cols          int               `json:"cols,omitempty"`
	Rows          int               `json:"rows,omitempty"`
	FG            string            `json:"fg,omitempty"`
	BG            string            `json:"bg,omitempty"`
	Cursor        string            `json:"cursor,omitempty"`
	Labels        map[string]string `json:"labels,omitempty"`
	Argv          []string          `json:"argv,omitempty"`
	Line          string            `json:"line,omitempty"`
	Caller        string            `json:"caller,omitempty"`
}

// DisplayFilePath returns the shared display.json path inside the daemon state directory.
func DisplayFilePath(stateDir string) string {
	return filepath.Join(stateDir, "display.json")
}

// NormalizeHex validates and normalizes `#rgb` / `#rrggbb` / `#rrggbbaa` into `#rrggbb`.
func NormalizeHex(raw string) string {
	s := strings.TrimSpace(raw)
	if !strings.HasPrefix(s, "#") {
		return ""
	}
	hexPart := s[1:]
	if len(hexPart) == 3 {
		hexPart = string([]byte{
			hexPart[0], hexPart[0],
			hexPart[1], hexPart[1],
			hexPart[2], hexPart[2],
		})
	} else if len(hexPart) == 8 {
		hexPart = hexPart[:6]
	}
	if len(hexPart) != 6 {
		return ""
	}
	for i := 0; i < 6; i++ {
		c := hexPart[i]
		isHex := (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F')
		if !isHex {
			return ""
		}
	}
	return "#" + strings.ToLower(hexPart)
}

// IsLightHex returns true if the given `#rrggbb` color has light perceptual luminance.
func IsLightHex(raw string) (bool, bool) {
	norm := NormalizeHex(raw)
	if norm == "" {
		return false, false
	}
	r, err1 := strconv.ParseUint(norm[1:3], 16, 8)
	g, err2 := strconv.ParseUint(norm[3:5], 16, 8)
	b, err3 := strconv.ParseUint(norm[5:7], 16, 8)
	if err1 != nil || err2 != nil || err3 != nil {
		return false, false
	}
	luma := 0.299*float64(r) + 0.587*float64(g) + 0.114*float64(b)
	return luma >= 140.0, true
}

// PresetDisplay returns default terminal fg/bg/cursor colors for Herdr's built-in themes.
func PresetDisplay(themeName string) DisplayInfo {
	switch strings.ToLower(strings.TrimSpace(themeName)) {
	case "", "paper":
		light := true
		return DisplayInfo{FG: "#1c1917", BG: "#ffffff", Cursor: "#1c1917", Light: &light, Theme: "paper"}
	case "daylight":
		light := true
		return DisplayInfo{FG: "#1c1917", BG: "#fafafa", Cursor: "#1c1917", Light: &light, Theme: "daylight"}
	case "linen":
		light := true
		return DisplayInfo{FG: "#292524", BG: "#f7f4ef", Cursor: "#292524", Light: &light, Theme: "linen"}
	case "graphite":
		light := false
		return DisplayInfo{FG: "#e5e7eb", BG: "#18181b", Cursor: "#e5e7eb", Light: &light, Theme: "graphite"}
	case "ink":
		light := false
		return DisplayInfo{FG: "#e2e8f0", BG: "#0f172a", Cursor: "#e2e8f0", Light: &light, Theme: "ink"}
	case "moss":
		light := false
		return DisplayInfo{FG: "#e2e8f0", BG: "#111a17", Cursor: "#e2e8f0", Light: &light, Theme: "moss"}
	case "atom-one-dark":
		light := false
		return DisplayInfo{FG: "#abb2bf", BG: "#282c34", Cursor: "#528bff", Light: &light, Theme: "atom-one-dark"}
	default:
		return DisplayInfo{}
	}
}

// ResolveDisplay loads the active Herdr theme palette from explicit overrides,
// ~/.config/herdr-app/data/plus-display.json, ~/.config/herdr-app/shared.json (`plus.display.theme`),
// stateDir/display.json, or ~/.config/herdr-app/settings.json (plus custom theme JSON if configured).
func ResolveDisplay(stateDir, herdrConfigDir string, fgOverride, bgOverride, cursorOverride string) DisplayInfo {
	var resolved DisplayInfo

	cfgDir := herdrConfigDir
	if cfgDir == "" {
		if h, err := os.UserHomeDir(); err == nil {
			cfgDir = filepath.Join(h, ".config", "herdr-app")
		}
	}

	applyDisplay := func(info DisplayInfo) {
		if resolved.FG == "" {
			resolved.FG = NormalizeHex(info.FG)
		}
		if resolved.BG == "" {
			resolved.BG = NormalizeHex(info.BG)
		}
		if resolved.Cursor == "" {
			resolved.Cursor = NormalizeHex(info.Cursor)
		}
		if resolved.Light == nil && info.Light != nil {
			resolved.Light = info.Light
		}
		if resolved.Theme == "" && info.Theme != "" {
			resolved.Theme = info.Theme
		}
	}

	// 1. Live file written inside Herdr's appHome by Herdr Plus (`~/.config/herdr-app/data/plus-display.json`)
	if cfgDir != "" {
		if raw, err := os.ReadFile(filepath.Join(cfgDir, "data", "plus-display.json")); err == nil {
			var info DisplayInfo
			if json.Unmarshal(raw, &info) == nil {
				applyDisplay(info)
			}
		}
	}

	// 2. Live shared state persisted atomically by Herdr App (`~/.config/herdr-app/shared.json` -> `plus.display.theme`)
	if (resolved.BG == "" || resolved.FG == "") && cfgDir != "" {
		if raw, err := os.ReadFile(filepath.Join(cfgDir, "shared.json")); err == nil {
			var sharedMap map[string]json.RawMessage
			if json.Unmarshal(raw, &sharedMap) == nil {
				if dispRaw, ok := sharedMap["plus.display.theme"]; ok {
					var info DisplayInfo
					if json.Unmarshal(dispRaw, &info) == nil {
						applyDisplay(info)
					}
				}
			}
		}
	}

	// 3. Optional display.json inside daemon stateDir
	if (resolved.BG == "" || resolved.FG == "") && stateDir != "" {
		if raw, err := os.ReadFile(DisplayFilePath(stateDir)); err == nil {
			var info DisplayInfo
			if json.Unmarshal(raw, &info) == nil {
				applyDisplay(info)
			}
		}
	}

	// 4. Fallback to ~/.config/herdr-app/settings.json & themes/<name>.json
	if resolved.BG == "" || resolved.FG == "" {
		themeName := "paper"
		if cfgDir != "" {
			if raw, err := os.ReadFile(filepath.Join(cfgDir, "settings.json")); err == nil {
				var s map[string]any
				if json.Unmarshal(raw, &s) == nil {
					if tn, ok := s["theme"].(string); ok && strings.TrimSpace(tn) != "" {
						themeName = strings.TrimSpace(tn)
					}
				}
			}
			// Check custom theme file first
			if raw, err := os.ReadFile(filepath.Join(cfgDir, "themes", themeName+".json")); err == nil {
				var tj map[string]any
				if json.Unmarshal(raw, &tj) == nil {
					if bg, ok := tj["background"].(string); ok && resolved.BG == "" {
						resolved.BG = NormalizeHex(bg)
					}
					if fg, ok := tj["foreground"].(string); ok && resolved.FG == "" {
						resolved.FG = NormalizeHex(fg)
					}
					if cur, ok := tj["cursor"].(string); ok && resolved.Cursor == "" {
						resolved.Cursor = NormalizeHex(cur)
					}
				}
			}
		}
		preset := PresetDisplay(themeName)
		applyDisplay(preset)
	}

	// 5. Apply explicit CLI overrides
	if fg := NormalizeHex(fgOverride); fg != "" {
		resolved.FG = fg
	}
	if bg := NormalizeHex(bgOverride); bg != "" {
		resolved.BG = bg
	}
	if cur := NormalizeHex(cursorOverride); cur != "" {
		resolved.Cursor = cur
	}
	if resolved.Cursor == "" && resolved.FG != "" {
		resolved.Cursor = resolved.FG
	}
	if isLight, ok := IsLightHex(resolved.BG); ok {
		resolved.Light = &isLight
	}
	return resolved
}

// ParseArgs parses CLI arguments for `plus-daemon spawn`.
func ParseArgs(args []string) (Options, error) {
	opts := Options{
		Labels: map[string]string{},
	}
	i := 0
	for i < len(args) {
		a := args[i]
		if a == "--" {
			opts.Argv = append(opts.Argv, args[i+1:]...)
			break
		}
		if !strings.HasPrefix(a, "-") {
			opts.Argv = append(opts.Argv, args[i:]...)
			break
		}
		nextVal := func(flagName string) (string, error) {
			if i+1 >= len(args) {
				return "", fmt.Errorf("missing value for %s", flagName)
			}
			i++
			return args[i], nil
		}
		var err error
		switch {
		case a == "--bg":
			// Support `--bg` as boolean flag (compatible with `hc run --bg`) OR `--bg #rrggbb`
			if i+1 < len(args) && NormalizeHex(args[i+1]) != "" {
				i++
				opts.BG = args[i]
			} else {
				opts.Wait = false
			}
		case a == "--bg-color" || a == "--background":
			opts.BG, err = nextVal(a)
		case strings.HasPrefix(a, "--bg="):
			opts.BG = strings.TrimPrefix(a, "--bg=")
		case strings.HasPrefix(a, "--bg-color="):
			opts.BG = strings.TrimPrefix(a, "--bg-color=")
		case a == "--fg" || a == "--fg-color":
			opts.FG, err = nextVal(a)
		case strings.HasPrefix(a, "--fg="):
			opts.FG = strings.TrimPrefix(a, "--fg=")
		case strings.HasPrefix(a, "--fg-color="):
			opts.FG = strings.TrimPrefix(a, "--fg-color=")
		case a == "--cursor" || a == "--cursor-color":
			opts.Cursor, err = nextVal(a)
		case strings.HasPrefix(a, "--cursor="):
			opts.Cursor = strings.TrimPrefix(a, "--cursor=")
		case strings.HasPrefix(a, "--cursor-color="):
			opts.Cursor = strings.TrimPrefix(a, "--cursor-color=")
		case a == "--name":
			opts.Name, err = nextVal(a)
		case strings.HasPrefix(a, "--name="):
			opts.Name = strings.TrimPrefix(a, "--name=")
		case a == "--cwd":
			opts.Cwd, err = nextVal(a)
		case strings.HasPrefix(a, "--cwd="):
			opts.Cwd = strings.TrimPrefix(a, "--cwd=")
		case a == "--on":
			opts.On, err = nextVal(a)
		case strings.HasPrefix(a, "--on="):
			opts.On = strings.TrimPrefix(a, "--on=")
		case a == "--parent":
			opts.Parent, err = nextVal(a)
		case strings.HasPrefix(a, "--parent="):
			opts.Parent = strings.TrimPrefix(a, "--parent=")
		case a == "--no-parent":
			opts.NoParent = true
		case a == "--no-notify":
			opts.NoNotify = true
			opts.ForceNotify = false
		case a == "--notify":
			opts.ForceNotify = true
			opts.NoNotify = false
		case a == "--outlive-parent":
			opts.OutliveParent = true
		case a == "--rm":
			opts.Rm = true
		case a == "--keep":
			opts.Keep = true
		case a == "--wait":
			opts.Wait = true
		case a == "--json":
			// JSON output is always used by plus-daemon spawn; accept for hc compatibility.
		case a == "--timeout":
			raw, e := nextVal(a)
			if e != nil {
				return opts, e
			}
			v, e := strconv.ParseFloat(raw, 64)
			if e != nil {
				return opts, fmt.Errorf("invalid --timeout %q: %w", raw, e)
			}
			opts.Timeout = v
		case a == "--cols":
			raw, e := nextVal(a)
			if e != nil {
				return opts, e
			}
			v, e := strconv.Atoi(raw)
			if e != nil || v <= 0 {
				return opts, fmt.Errorf("invalid --cols %q", raw)
			}
			opts.Cols = v
		case a == "--rows":
			raw, e := nextVal(a)
			if e != nil {
				return opts, e
			}
			v, e := strconv.Atoi(raw)
			if e != nil || v <= 0 {
				return opts, fmt.Errorf("invalid --rows %q", raw)
			}
			opts.Rows = v
		case a == "--label":
			raw, e := nextVal(a)
			if e != nil {
				return opts, e
			}
			k, v, ok := strings.Cut(raw, "=")
			if !ok || strings.TrimSpace(k) == "" {
				return opts, fmt.Errorf("invalid --label %q (expected key=value)", raw)
			}
			opts.Labels[strings.TrimSpace(k)] = v
		case strings.HasPrefix(a, "--label="):
			raw := strings.TrimPrefix(a, "--label=")
			k, v, ok := strings.Cut(raw, "=")
			if !ok || strings.TrimSpace(k) == "" {
				return opts, fmt.Errorf("invalid --label %q (expected key=value)", raw)
			}
			opts.Labels[strings.TrimSpace(k)] = v
		case a == "--line":
			opts.Line, err = nextVal(a)
		default:
			return opts, fmt.Errorf("unknown flag: %s", a)
		}
		if err != nil {
			return opts, err
		}
		i++
	}
	return opts, nil
}

// BuildRunParams constructs the `terminal.run` JSON-RPC parameter map with active display colors.
func BuildRunParams(opts Options, disp DisplayInfo) map[string]any {
	params := map[string]any{
		"wait": opts.Wait,
	}
	if len(opts.Argv) > 0 {
		params["argv"] = opts.Argv
	}
	if opts.Line != "" {
		params["line"] = opts.Line
	}
	if opts.Name != "" {
		params["name"] = opts.Name
	}
	if opts.Cwd != "" {
		params["cwd"] = opts.Cwd
	}
	if opts.On != "" {
		params["on"] = opts.On
	}
	if opts.NoParent {
		params["no_parent"] = true
	} else if opts.Parent != "" {
		params["parent"] = opts.Parent
	}
	if opts.Caller != "" {
		params["caller"] = opts.Caller
	}
	autoReview := strings.EqualFold(strings.TrimSpace(opts.Labels["auto_review"]), "reviewer") ||
		strings.EqualFold(strings.TrimSpace(opts.Labels["auto_review"]), "planner")
	role := strings.ToLower(strings.TrimSpace(opts.Labels["role"]))
	managedSubagent := autoReview || role == "executor" || role == "reviewer" || role == "explorer"
	if opts.NoNotify || (managedSubagent && !opts.ForceNotify) {
		params["no_notify"] = true
	}
	if opts.OutliveParent {
		params["outlive_parent"] = true
	}
	if opts.Rm {
		params["rm"] = true
	}
	if opts.Keep {
		params["keep"] = true
	}
	if opts.Timeout > 0 {
		params["timeout"] = opts.Timeout
	}
	if opts.Cols > 0 && opts.Rows > 0 {
		params["size"] = map[string]any{
			"cols": opts.Cols,
			"rows": opts.Rows,
		}
	}

	displayMap := map[string]any{}
	if disp.FG != "" {
		displayMap["fg"] = disp.FG
	}
	if disp.BG != "" {
		displayMap["bg"] = disp.BG
	}
	if disp.Cursor != "" {
		displayMap["cursor"] = disp.Cursor
	}
	if len(displayMap) > 0 {
		params["display"] = displayMap
	}

	labels := map[string]string{}
	for k, v := range opts.Labels {
		labels[k] = v
	}
	if disp.BG != "" {
		labels["herdr.display_bg"] = disp.BG
		if isLight, ok := IsLightHex(disp.BG); ok {
			if isLight {
				labels["herdr.display_mode"] = "light"
			} else {
				labels["herdr.display_mode"] = "dark"
			}
		}
	}
	if len(labels) > 0 {
		params["labels"] = labels
	}

	return params
}

type rpcResponse struct {
	ID     int             `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    any    `json:"data,omitempty"`
	} `json:"error"`
}

// TryForwardToDaemon forwards background spawns over localhost HTTP to the running
// `plus-daemon` service so it reuses its persistent `hc connect` pipe (~15ms vs ~300ms cold connect).
func TryForwardToDaemon(ctx context.Context, opts Options) (map[string]any, bool) {
	if opts.Wait {
		return nil, false
	}
	addr := strings.TrimSpace(os.Getenv("HERDR_PLUS_ADMIN_ADDR"))
	if addr == "" {
		addr = "127.0.0.1:17502"
	}
	body, err := json.Marshal(opts)
	if err != nil {
		return nil, false
	}
	reqCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, "http://"+addr+"/api/spawn", bytes.NewReader(body))
	if err != nil {
		return nil, false
	}
	req.Header.Set("Content-Type", "application/json")
	client := &http.Client{
		Transport: &http.Transport{
			DialContext:       (&net.Dialer{Timeout: 250 * time.Millisecond}).DialContext,
			DisableKeepAlives: true,
		},
		Timeout: 10 * time.Second,
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return nil, false
	}
	var payload struct {
		OK       bool           `json:"ok"`
		Terminal map[string]any `json:"terminal"`
	}
	if json.NewDecoder(resp.Body).Decode(&payload) != nil || !payload.OK || payload.Terminal == nil {
		return nil, false
	}
	return payload.Terminal, true
}

// Run spawns a terminal through `hc connect` JSON-RPC with display colors applied from startup.
func Run(ctx context.Context, stateDir string, opts Options) (map[string]any, error) {
	if opts.Caller == "" {
		opts.Caller = strings.TrimSpace(os.Getenv("HC_TERMINAL_ID"))
	}
	if !opts.NoParent && opts.Parent == "" && opts.Caller != "" {
		opts.Parent = opts.Caller
	}
	if opts.Cwd == "" && opts.On == "" {
		if wd, err := os.Getwd(); err == nil && wd != "" {
			opts.Cwd = wd
		}
	}

	if res, ok := TryForwardToDaemon(ctx, opts); ok {
		return res, nil
	}

	disp := ResolveDisplay(stateDir, "", opts.FG, opts.BG, opts.Cursor)
	params := BuildRunParams(opts, disp)

	timeout := 25 * time.Second
	if opts.Wait {
		if opts.Timeout > 0 {
			timeout = time.Duration(opts.Timeout+15) * time.Second
		} else {
			timeout = 210 * time.Second
		}
	}
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	hcBin, err := exec.LookPath("hc")
	if err != nil {
		return nil, fmt.Errorf("hc not found in PATH: %w", err)
	}
	cmd := exec.CommandContext(runCtx, hcBin, "connect")
	proc.HideWindow(cmd)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	var stderrBuf strings.Builder
	cmd.Stderr = &stderrBuf

	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("failed to start hc connect: %w", err)
	}
	defer func() {
		_ = stdin.Close()
		_ = cmd.Wait()
	}()

	reader := bufio.NewReaderSize(stdout, 256*1024)
	call := func(id int, method string, p any) (json.RawMessage, error) {
		req := map[string]any{
			"jsonrpc": "2.0",
			"id":      id,
			"method":  method,
			"params":  p,
		}
		line, err := json.Marshal(req)
		if err != nil {
			return nil, err
		}
		if _, err := stdin.Write(append(line, '\n')); err != nil {
			return nil, err
		}
		for {
			respLine, err := reader.ReadBytes('\n')
			if err != nil {
				if errors.Is(err, io.EOF) && stderrBuf.Len() > 0 {
					return nil, fmt.Errorf("hc connect closed: %s", strings.TrimSpace(stderrBuf.String()))
				}
				return nil, fmt.Errorf("hc connect read error: %w", err)
			}
			var resp rpcResponse
			if err := json.Unmarshal(respLine, &resp); err != nil {
				continue
			}
			if resp.ID != id {
				continue
			}
			if resp.Error != nil {
				return nil, fmt.Errorf("hc %s failed: %s", method, resp.Error.Message)
			}
			return resp.Result, nil
		}
	}

	if _, err := call(1, "hello", map[string]any{"generation": 1}); err != nil {
		return nil, err
	}
	rawResult, err := call(2, "terminal.run", params)
	if err != nil {
		return nil, err
	}

	var parsed map[string]any
	if err := json.Unmarshal(rawResult, &parsed); err != nil {
		return nil, fmt.Errorf("invalid terminal.run response: %w", err)
	}
	return parsed, nil
}
