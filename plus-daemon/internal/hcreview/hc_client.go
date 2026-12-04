package hcreview

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/proc"
)

type hcRPCResponse struct {
	ID     int             `json:"id"`
	Method string          `json:"method,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Params json.RawMessage `json:"params,omitempty"`
	Error  *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
		Data    any    `json:"data,omitempty"`
	} `json:"error,omitempty"`
}

// HCClient maintains a persistent `hc connect` JSON-RPC pipe to eliminate per-call subprocess overhead.
type HCClient struct {
	mu     sync.Mutex
	cmd    *exec.Cmd
	stdin  io.WriteCloser
	reader *bufio.Reader
	nextID int
	closed bool
}

// NewHCClient creates a persistent `hc connect` JSON-RPC client (connects lazily on first call).
func NewHCClient() *HCClient {
	return &HCClient{nextID: 1}
}

func (c *HCClient) ensureConnectedLocked() error {
	if c.closed {
		return errors.New("hc client is closed")
	}
	if c.cmd != nil && c.stdin != nil && c.reader != nil {
		return nil
	}
	hcBin, err := exec.LookPath("hc")
	if err != nil {
		return fmt.Errorf("hc not found in PATH: %w", err)
	}
	cmd := exec.Command(hcBin, "connect")
	proc.HideWindow(cmd)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return err
	}
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return fmt.Errorf("failed to start hc connect: %w", err)
	}
	c.cmd = cmd
	c.stdin = stdin
	c.reader = bufio.NewReaderSize(stdout, 256*1024)

	if _, err := c.callLocked(5*time.Second, "hello", map[string]any{"generation": 1}); err != nil {
		c.resetLocked()
		return err
	}
	return nil
}

func (c *HCClient) resetLocked() {
	if c.stdin != nil {
		_ = c.stdin.Close()
		c.stdin = nil
	}
	if c.cmd != nil {
		if c.cmd.Process != nil {
			_ = c.cmd.Process.Kill()
		}
		_ = c.cmd.Wait()
		c.cmd = nil
	}
	c.reader = nil
}

// Close closes the persistent `hc connect` process.
func (c *HCClient) Close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.closed = true
	c.resetLocked()
}

func (c *HCClient) callLocked(timeout time.Duration, method string, params any) (json.RawMessage, error) {
	if c.stdin == nil || c.reader == nil {
		return nil, errors.New("hc connect not connected")
	}
	c.nextID++
	reqID := c.nextID
	req := map[string]any{
		"jsonrpc": "2.0",
		"id":      reqID,
		"method":  method,
		"params":  params,
	}
	line, err := json.Marshal(req)
	if err != nil {
		return nil, err
	}
	if _, err := c.stdin.Write(append(line, '\n')); err != nil {
		return nil, err
	}

	type readResult struct {
		raw json.RawMessage
		err error
	}
	ch := make(chan readResult, 1)
	reader := c.reader
	go func() {
		for {
			respLine, rErr := reader.ReadBytes('\n')
			if rErr != nil {
				ch <- readResult{err: rErr}
				return
			}
			var resp hcRPCResponse
			if json.Unmarshal(respLine, &resp) != nil {
				continue
			}
			if resp.ID != reqID {
				continue
			}
			if resp.Error != nil {
				ch <- readResult{err: fmt.Errorf("hc %s failed: %s", method, resp.Error.Message)}
				return
			}
			ch <- readResult{raw: resp.Result}
			return
		}
	}()

	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case res := <-ch:
		return res.raw, res.err
	case <-timer.C:
		c.resetLocked()
		return nil, fmt.Errorf("hc %s timed out after %s", method, timeout)
	}
}

// Call executes one JSON-RPC request over the persistent `hc connect` pipe, reconnecting once on failure.
func (c *HCClient) Call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	timeout := 8 * time.Second
	if dl, ok := ctx.Deadline(); ok {
		if d := time.Until(dl); d > 0 && d < timeout {
			timeout = d
		}
	}

	c.mu.Lock()
	defer c.mu.Unlock()

	for attempt := 0; attempt < 2; attempt++ {
		if err := c.ensureConnectedLocked(); err != nil {
			if attempt == 1 {
				return nil, err
			}
			c.resetLocked()
			continue
		}
		raw, err := c.callLocked(timeout, method, params)
		if err == nil {
			return raw, nil
		}
		// Do not retry non-idempotent mutations blindly if RPC actually reached server and returned JSON-RPC error.
		if strings.Contains(err.Error(), " failed: ") {
			return nil, err
		}
		c.resetLocked()
		if attempt == 1 || ctx.Err() != nil {
			return nil, err
		}
	}
	return nil, errors.New("hc call failed")
}

// TerminalList fetches all live (or all) terminals via `terminal.list`.
func (c *HCClient) TerminalList(ctx context.Context, all bool) ([]TerminalInfo, error) {
	raw, err := c.Call(ctx, "terminal.list", map[string]any{"all": all})
	if err != nil {
		return nil, err
	}
	var out struct {
		Terminals []TerminalInfo `json:"terminals"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out.Terminals, nil
}

// TerminalGet fetches metadata for a single terminal via `terminal.get`.
func (c *HCClient) TerminalGet(ctx context.Context, addr string) (TerminalInfo, error) {
	raw, err := c.Call(ctx, "terminal.get", map[string]any{"terminal": addr})
	if err != nil {
		return TerminalInfo{}, err
	}
	var info TerminalInfo
	if err := json.Unmarshal(raw, &info); err != nil {
		return TerminalInfo{}, err
	}
	return info, nil
}

// TerminalRead reads the visible screen and recent lines of a terminal via `terminal.read`.
func (c *HCClient) TerminalRead(ctx context.Context, addr string, lines int) (string, error) {
	if lines <= 0 {
		lines = 50
	}
	raw, err := c.Call(ctx, "terminal.read", map[string]any{"terminal": addr, "lines": lines})
	if err != nil {
		return "", err
	}
	var out struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return "", err
	}
	return out.Text, nil
}

// TerminalKeys sends sanitized key events via `terminal.keys`.
func (c *HCClient) TerminalKeys(ctx context.Context, addr string, keys []string) error {
	_, err := c.Call(ctx, "terminal.keys", map[string]any{
		"terminal": addr,
		"keys":     keys,
	})
	return err
}

// TerminalSend sends single-line steering text via `terminal.send`.
func (c *HCClient) TerminalSend(ctx context.Context, addr string, text string) (started *bool, status string, err error) {
	raw, err := c.Call(ctx, "terminal.send", map[string]any{
		"terminal": addr,
		"text":     text,
	})
	if err != nil {
		return nil, "", err
	}
	var out struct {
		Started *bool  `json:"started"`
		Status  string `json:"status"`
	}
	if uErr := json.Unmarshal(raw, &out); uErr != nil {
		return nil, "", uErr
	}
	return out.Started, out.Status, nil
}

// TerminalRun spawns a terminal via `terminal.run` over the persistent `hc connect` pipe.
func (c *HCClient) TerminalRun(ctx context.Context, params map[string]any) (map[string]any, error) {
	raw, err := c.Call(ctx, "terminal.run", params)
	if err != nil {
		return nil, err
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, fmt.Errorf("invalid terminal.run response: %w", err)
	}
	return out, nil
}

// TerminalKill terminates a live terminal via `terminal.kill`.
func (c *HCClient) TerminalKill(ctx context.Context, addr string) error {
	_, err := c.Call(ctx, "terminal.kill", map[string]any{
		"terminal": addr,
	})
	return err
}

// TerminalRemove removes a finished terminal record via `terminal.rm`.
func (c *HCClient) TerminalRemove(ctx context.Context, addr string) error {
	_, err := c.Call(ctx, "terminal.rm", map[string]any{
		"terminal": addr,
	})
	return err
}

// TerminalWait executes a potentially long-running `terminal.wait` over a dedicated `hc connect`
// pipe so it never blocks the shared HCClient mutex used by fast reads and Reviewer gating.
func TerminalWait(ctx context.Context, params map[string]any) (map[string]any, error) {
	hcBin, err := exec.LookPath("hc")
	if err != nil {
		return nil, fmt.Errorf("hc not found in PATH: %w", err)
	}
	cmd := exec.CommandContext(ctx, hcBin, "connect")
	proc.HideWindow(cmd)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return nil, fmt.Errorf("failed to start hc connect: %w", err)
	}
	defer func() {
		_ = stdin.Close()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
	}()

	writeReq := func(id int, method string, reqParams any) error {
		b, mErr := json.Marshal(map[string]any{
			"jsonrpc": "2.0",
			"id":      id,
			"method":  method,
			"params":  reqParams,
		})
		if mErr != nil {
			return mErr
		}
		_, wErr := stdin.Write(append(b, '\n'))
		return wErr
	}

	if err := writeReq(1, "hello", map[string]any{"generation": 1}); err != nil {
		return nil, err
	}
	if err := writeReq(2, "terminal.wait", params); err != nil {
		return nil, err
	}

	reader := bufio.NewReaderSize(stdout, 128*1024)
	for {
		line, rErr := reader.ReadBytes('\n')
		if rErr != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			return nil, rErr
		}
		var resp hcRPCResponse
		if json.Unmarshal(line, &resp) != nil {
			continue
		}
		if resp.ID == 1 {
			if resp.Error != nil {
				return nil, fmt.Errorf("hc hello failed: %s", resp.Error.Message)
			}
			continue
		}
		if resp.ID != 2 {
			continue
		}
		if resp.Error != nil {
			return nil, fmt.Errorf("hc terminal.wait failed: %s", resp.Error.Message)
		}
		var out map[string]any
		if err := json.Unmarshal(resp.Result, &out); err != nil {
			return nil, fmt.Errorf("invalid terminal.wait response: %w", err)
		}
		return out, nil
	}
}

// SubscribeEvents opens a dedicated `hc connect` connection and subscribes to `events.subscribe`.
// It invokes `onChange` on initial snapshot and every `event` / `missed` notification until ctx is canceled or EOF occurs.
func SubscribeEvents(ctx context.Context, onChange func()) error {
	hcBin, err := exec.LookPath("hc")
	if err != nil {
		return fmt.Errorf("hc not found in PATH: %w", err)
	}
	cmd := exec.CommandContext(ctx, hcBin, "connect")
	proc.HideWindow(cmd)
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		_ = stdin.Close()
		return err
	}
	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		return err
	}
	defer func() {
		_ = stdin.Close()
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
	}()

	writeReq := func(id int, method string, params any) error {
		b, mErr := json.Marshal(map[string]any{
			"jsonrpc": "2.0",
			"id":      id,
			"method":  method,
			"params":  params,
		})
		if mErr != nil {
			return mErr
		}
		_, wErr := stdin.Write(append(b, '\n'))
		return wErr
	}

	if err := writeReq(1, "hello", map[string]any{"generation": 1}); err != nil {
		return err
	}
	if err := writeReq(2, "events.subscribe", map[string]any{}); err != nil {
		return err
	}

	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for sc.Scan() {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		var msg hcRPCResponse
		if json.Unmarshal([]byte(line), &msg) != nil {
			continue
		}
		if msg.ID == 2 {
			if msg.Error != nil {
				return fmt.Errorf("events.subscribe failed: %s", msg.Error.Message)
			}
			if onChange != nil {
				onChange()
			}
			continue
		}
		if msg.Method == "event" || msg.Method == "missed" {
			if onChange != nil {
				onChange()
			}
		}
	}
	if err := sc.Err(); err != nil && ctx.Err() == nil {
		return err
	}
	return ctx.Err()
}
