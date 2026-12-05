package main

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/climodels"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/hccollab"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/hcreview"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/hcspawn"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/herd/identity"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/herd/peercenter"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/herd/reconciler"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/herd/shim"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/herd/sidecar"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/proc"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/sessions"
)

const (
	Version       = "0.3.1"
	AdminHTTPAddr = "127.0.0.1:17502"
)

type DaemonStatusResponse struct {
	Version       string                   `json:"version"`
	DaemonRunning bool                     `json:"daemon_running"`
	HerdJoined    bool                     `json:"herd_joined"`
	IsOwner       bool                     `json:"is_owner"`
	HerdID        string                   `json:"herd_id,omitempty"`
	NetworkName   string                   `json:"network_name,omitempty"`
	NodeID        string                   `json:"node_id,omitempty"`
	Alias         string                   `json:"alias,omitempty"`
	Role          string                   `json:"role,omitempty"`
	VIP           string                   `json:"vip,omitempty"`
	MountPolicy   string                   `json:"mount_policy,omitempty"`
	Bootstrap     []string                 `json:"bootstrap_peers,omitempty"`
	StaticPeers   map[string]string        `json:"static_peers,omitempty"`
	Sidecar       sidecar.Status           `json:"sidecar"`
	Peers         []reconciler.ManagedPeer `json:"peers"`
	MobilePeers   []peercenter.Candidate   `json:"mobile_peers"`
	Revoked       []identity.RevokeCert    `json:"revoked,omitempty"`
}

func main() {
	if len(os.Args) < 2 {
		printUsage()
		os.Exit(0)
	}

	stateDir := identity.DefaultStateDir()
	sub := os.Args[1]
	args := os.Args[2:]

	switch sub {
	case "version", "--version", "-V":
		fmt.Printf("plus-daemon %s\n", Version)

	case "dial":
		// Invoked by `herdr-core` via `--via "\"...\plus-daemon.exe\" dial <node_id>"`
		if len(args) < 1 {
			os.Exit(255)
		}
		nodeID := strings.TrimSpace(args[0])
		rawCmd := ""
		if len(args) > 1 {
			rawCmd = strings.Join(args[1:], " ")
		}
		ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		code := shim.DialNode(ctx, stateDir, nodeID, rawCmd, os.Stdin, os.Stdout, os.Stderr)
		cancel()
		os.Exit(code)

	case "serve":
		if err := runServe(stateDir, args); err != nil {
			fmt.Fprintf(os.Stderr, "plus-daemon serve error: %v\n", err)
			os.Exit(1)
		}

	case "start":
		if err := startBackgroundDaemon(stateDir, args); err != nil {
			writeJSONOrErr(err)
			os.Exit(1)
		}
		writeJSON(map[string]any{"ok": true, "status": "running"})

	case "stop":
		_ = stopBackgroundDaemon()
		writeJSON(map[string]any{"ok": true, "status": "stopped"})

	case "herd":
		if err := runHerdCmd(stateDir, args); err != nil {
			writeJSONOrErr(err)
			os.Exit(1)
		}

	case "sidecar":
		if err := runSidecarCmd(args); err != nil {
			writeJSONOrErr(err)
			os.Exit(1)
		}

	case "sessions":
		if err := runSessionsCmd(args); err != nil {
			writeJSONOrErr(err)
			os.Exit(1)
		}

	case "spawn":
		if err := runSpawnCmd(stateDir, args); err != nil {
			writeJSONOrErr(err)
			os.Exit(1)
		}

	case "models":
		if err := runModelsCmd(args); err != nil {
			writeJSONOrErr(err)
			os.Exit(1)
		}

	case "review":
		if err := runReviewCmd(stateDir, args); err != nil {
			writeJSONOrErr(err)
			os.Exit(1)
		}

	case "hook":
		// Legacy no-op shim: Herdr Plus no longer uses CLI hooks. Returning `{}` ensures any stale
		// external hook configuration never blocks or fails a CLI turn.
		hccollab.RunLegacyHookNoop()

	case "mcp":
		ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		err := hccollab.RunMCPCmd(ctx, stateDir)
		cancel()
		if err != nil {
			fmt.Fprintf(os.Stderr, "plus-daemon mcp error: %v\n", err)
			os.Exit(1)
		}

	case "collab":
		if err := hccollab.RunCollabCmd(stateDir, args); err != nil {
			writeJSONOrErr(err)
			os.Exit(1)
		}

	default:
		printUsage()
		os.Exit(1)
	}
}

func printUsage() {
	fmt.Println(`plus-daemon - Herdr Plus One-Herd mesh coordinator & multi-agent session engine

Usage:
  plus-daemon start | stop | serve [--listen 127.0.0.1:17501] [--admin 127.0.0.1:17502]
  plus-daemon dial <node_id> [remote_cmd]
  plus-daemon herd init [--alias <name>] [--policy full-mesh|server-only|controller-only]
  plus-daemon herd invite [--role desktop|mobile] [--ttl-hours 168]
  plus-daemon herd join <invite_uri_or_token> [--alias <name>] [--policy ...]
  plus-daemon herd status
  plus-daemon herd policy <full-mesh|server-only|controller-only>
  plus-daemon herd revoke <node_id> [--reason ...]
  plus-daemon herd leave
  plus-daemon sidecar status | install [--version v2.7.1]
  plus-daemon sessions list [--cwd <dir>] [--agent <id>] [--query <q>] [--include-archived] [--limit 200]
  plus-daemon sessions read --agent <id> --id <session_id> [--path <file>]
  plus-daemon sessions delete --agent <id> --id <session_id> [--path <file>]
  plus-daemon models [--cli <agy|claude|codex|opencode|pi>] [--refresh]
  plus-daemon spawn [--name <name>] [--cwd <dir>] [--on <machine>] [--parent <t>|--no-parent] [--label k=v] [--fg #hex] [--bg #hex] -- <argv...>
  plus-daemon review --terminal <t> [--parent <p>] [--reviewer-cli <agy|claude|codex|opencode|pi>] [--model <id>] [--effort <minimal|low|medium|high|xhigh|max|ultra>] [--no-fast-path] [--dry-run] [--force] [--timeout 45]
  plus-daemon collab <spawn|wait|read|send|close|checkpoint|brief|status|reset|mcp> ...
  plus-daemon mcp`)
}

func writeJSON(v any) {
	enc := json.NewEncoder(os.Stdout)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

func writeJSONOrErr(err error) {
	writeJSON(map[string]any{"ok": false, "error": err.Error()})
}

func adminAddr() string {
	if env := os.Getenv("HERDR_PLUS_ADMIN_ADDR"); env != "" {
		return env
	}
	return AdminHTTPAddr
}

func queryRunningDaemon(path string, method string, body io.Reader) ([]byte, error) {
	c := &http.Client{
		Transport: &http.Transport{
			DialContext:       (&net.Dialer{Timeout: 250 * time.Millisecond}).DialContext,
			DisableKeepAlives: true,
		},
		Timeout: 1500 * time.Millisecond,
	}
	req, err := http.NewRequest(method, "http://"+adminAddr()+path, body)
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := c.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 {
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(data)))
	}
	return data, nil
}

func startBackgroundDaemon(stateDir string, extraArgs []string) error {
	if _, err := queryRunningDaemon("/api/ping", http.MethodGet, nil); err == nil {
		_, _ = queryRunningDaemon("/api/reconcile", http.MethodPost, nil)
		return nil
	}
	selfExe, err := os.Executable()
	if err != nil {
		return err
	}
	_ = os.MkdirAll(stateDir, 0700)
	logFile, err := os.OpenFile(filepath.Join(stateDir, "daemon.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	cmdArgs := append([]string{"serve"}, extraArgs...)
	cmd := exec.Command(selfExe, cmdArgs...)
	cmd.Stdout = logFile
	cmd.Stderr = logFile
	proc.Detach(cmd)
	if err := cmd.Start(); err != nil {
		_ = logFile.Close()
		return err
	}
	_ = cmd.Process.Release()
	_ = logFile.Close()

	// Wait up to 2.5s for admin endpoint readiness
	deadline := time.Now().Add(2500 * time.Millisecond)
	for time.Now().Before(deadline) {
		if _, err := queryRunningDaemon("/api/ping", http.MethodGet, nil); err == nil {
			return nil
		}
		time.Sleep(120 * time.Millisecond)
	}
	return nil
}

func stopBackgroundDaemon() error {
	_, err := queryRunningDaemon("/api/shutdown", http.MethodPost, nil)
	return err
}

func defaultHostAlias() string {
	h, err := os.Hostname()
	if err != nil || h == "" {
		return "pc"
	}
	return h
}

func runHerdCmd(stateDir string, args []string) error {
	if len(args) == 0 {
		args = []string{"status"}
	}
	sub := args[0]
	rest := args[1:]

	switch sub {
	case "init":
		fs := flag.NewFlagSet("herd init", flag.ContinueOnError)
		alias := fs.String("alias", defaultHostAlias(), "Node alias")
		policy := fs.String("policy", identity.PolicyFullMesh, "Mount policy")
		noStart := fs.Bool("no-start", false, "Do not auto-start daemon")
		if err := fs.Parse(rest); err != nil {
			return err
		}
		cfg, err := identity.InitNewHerd(*alias, *policy, nil)
		if err != nil {
			return err
		}
		if err := identity.SaveHerdConfig(stateDir, cfg); err != nil {
			return err
		}
		// Reset old peers/crl on fresh Herd init
		_ = os.Remove(filepath.Join(stateDir, "peers.json"))
		_ = os.Remove(filepath.Join(stateDir, "crl.json"))

		inviteURI, _ := identity.CreateInviteURI(cfg, "", 7*24*time.Hour)
		if !*noStart {
			_ = stopBackgroundDaemon()
			time.Sleep(150 * time.Millisecond)
			_ = startBackgroundDaemon(stateDir, nil)
		}
		writeJSON(map[string]any{
			"ok":           true,
			"herd_id":      cfg.HerdID,
			"network_name": cfg.NetworkName,
			"node_id":      cfg.NodeID,
			"alias":        cfg.Cert.Alias,
			"vip":          cfg.VIP,
			"invite_uri":   inviteURI,
		})
		return nil

	case "invite":
		fs := flag.NewFlagSet("herd invite", flag.ContinueOnError)
		role := fs.String("role", "", "Optional role restriction (desktop|mobile)")
		ttlHours := fs.Int("ttl-hours", 168, "Invite validity in hours")
		if err := fs.Parse(rest); err != nil {
			return err
		}
		cfg, err := identity.LoadHerdConfig(stateDir)
		if err != nil {
			return errors.New("not joined to any Herd yet (run `plus-daemon herd init` first)")
		}
		uri, err := identity.CreateInviteURI(cfg, *role, time.Duration(*ttlHours)*time.Hour)
		if err != nil {
			return err
		}
		writeJSON(map[string]any{
			"ok":           true,
			"herd_id":      cfg.HerdID,
			"network_name": cfg.NetworkName,
			"invite_uri":   uri,
			"expires_in_h": *ttlHours,
		})
		return nil

	case "join":
		fs := flag.NewFlagSet("herd join", flag.ContinueOnError)
		alias := fs.String("alias", defaultHostAlias(), "Node alias")
		role := fs.String("role", identity.RoleDesktop, "Device role")
		policy := fs.String("policy", identity.PolicyFullMesh, "Mount policy")
		uriFlag := fs.String("token", "", "Invite URI or token")
		noStart := fs.Bool("no-start", false, "Do not auto-start daemon")
		// Support positional token before or after flags
		var posToken string
		var filtered []string
		for i := 0; i < len(rest); i++ {
			a := rest[i]
			if !strings.HasPrefix(a, "-") && posToken == "" {
				posToken = a
			} else {
				filtered = append(filtered, a)
				if (a == "--alias" || a == "--role" || a == "--policy" || a == "--token") && i+1 < len(rest) {
					i++
					filtered = append(filtered, rest[i])
				}
			}
		}
		if err := fs.Parse(filtered); err != nil {
			return err
		}
		rawToken := *uriFlag
		if rawToken == "" {
			rawToken = posToken
		}
		if rawToken == "" {
			return errors.New("missing invite URI or token")
		}
		cfg, err := identity.JoinFromInviteURI(rawToken, *alias, *role, *policy)
		if err != nil {
			return err
		}
		if err := identity.SaveHerdConfig(stateDir, cfg); err != nil {
			return err
		}
		_ = os.Remove(filepath.Join(stateDir, "peers.json"))
		if !*noStart {
			_ = stopBackgroundDaemon()
			time.Sleep(150 * time.Millisecond)
			_ = startBackgroundDaemon(stateDir, nil)
		}
		writeJSON(map[string]any{
			"ok":           true,
			"herd_id":      cfg.HerdID,
			"network_name": cfg.NetworkName,
			"node_id":      cfg.NodeID,
			"alias":        cfg.Cert.Alias,
			"vip":          cfg.VIP,
		})
		return nil

	case "status":
		if liveBytes, err := queryRunningDaemon("/api/status", http.MethodGet, nil); err == nil {
			_, _ = os.Stdout.Write(append(bytes.TrimSpace(liveBytes), '\n'))
			return nil
		}
		st := buildOfflineStatus(stateDir)
		writeJSON(st)
		return nil

	case "policy":
		if len(rest) < 1 {
			return errors.New("usage: plus-daemon herd policy <full-mesh|server-only|controller-only>")
		}
		cfg, err := identity.LoadHerdConfig(stateDir)
		if err != nil {
			return err
		}
		cfg.Cert.MountPolicy = identity.NormalizePolicy(rest[0])
		if err := identity.SaveHerdConfig(stateDir, cfg); err != nil {
			return err
		}
		_, _ = queryRunningDaemon("/api/reload", http.MethodPost, nil)
		writeJSON(map[string]any{"ok": true, "mount_policy": cfg.Cert.MountPolicy})
		return nil

	case "peer-add":
		if len(rest) < 2 {
			return errors.New("usage: plus-daemon herd peer-add <node_id> <host:port>")
		}
		cfg, err := identity.LoadHerdConfig(stateDir)
		if err != nil {
			return err
		}
		if cfg.StaticPeers == nil {
			cfg.StaticPeers = make(map[string]string)
		}
		cfg.StaticPeers[strings.ToLower(strings.TrimSpace(rest[0]))] = strings.TrimSpace(rest[1])
		if err := identity.SaveHerdConfig(stateDir, cfg); err != nil {
			return err
		}
		_, _ = queryRunningDaemon("/api/reload", http.MethodPost, nil)
		writeJSON(map[string]any{"ok": true, "static_peers": cfg.StaticPeers})
		return nil

	case "bootstrap-add":
		if len(rest) < 1 {
			return errors.New("usage: plus-daemon herd bootstrap-add <uri>")
		}
		cfg, err := identity.LoadHerdConfig(stateDir)
		if err != nil {
			return err
		}
		uri := strings.TrimSpace(rest[0])
		exists := false
		for _, b := range cfg.BootstrapPeers {
			if b == uri {
				exists = true
				break
			}
		}
		if !exists {
			cfg.BootstrapPeers = append(cfg.BootstrapPeers, uri)
			if err := identity.SaveHerdConfig(stateDir, cfg); err != nil {
				return err
			}
			_ = stopBackgroundDaemon()
			time.Sleep(150 * time.Millisecond)
			_ = startBackgroundDaemon(stateDir, nil)
		}
		writeJSON(map[string]any{"ok": true, "bootstrap_peers": cfg.BootstrapPeers})
		return nil

	case "revoke":
		fs := flag.NewFlagSet("herd revoke", flag.ContinueOnError)
		reason := fs.String("reason", "manual_revoke", "Revocation reason")
		var targetID string
		var rem []string
		for i := 0; i < len(rest); i++ {
			if !strings.HasPrefix(rest[i], "-") && targetID == "" {
				targetID = rest[i]
			} else {
				rem = append(rem, rest[i])
			}
		}
		_ = fs.Parse(rem)
		if targetID == "" {
			return errors.New("usage: plus-daemon herd revoke <node_id>")
		}
		cfg, err := identity.LoadHerdConfig(stateDir)
		if err != nil {
			return err
		}
		rc, err := identity.SignRevokeCert(cfg, targetID, *reason)
		if err != nil {
			return err
		}
		crl := identity.LoadRevocationStore(filepath.Join(stateDir, "crl.json"))
		crl.MergeVerified([]identity.RevokeCert{*rc}, cfg.HerdID, cfg.HerdRootPub)
		_, _ = queryRunningDaemon("/api/reload", http.MethodPost, nil)
		writeJSON(map[string]any{"ok": true, "revoked": rc})
		return nil

	case "leave":
		_ = stopBackgroundDaemon()
		// Clean up registered hp-* machines in hc on explicit leave
		if raw, err := os.ReadFile(filepath.Join(stateDir, "peers.json")); err == nil {
			var pm map[string]reconciler.ManagedPeer
			if json.Unmarshal(raw, &pm) == nil {
				hcRunner := reconciler.ExecHCRunner{}
				for _, p := range pm {
					if p.RegisteredHC && p.Alias != "" {
						_ = hcRunner.RemoveMachine(context.Background(), p.Alias)
					}
				}
			}
		}
		_ = os.Remove(filepath.Join(stateDir, "herd.json"))
		_ = os.Remove(filepath.Join(stateDir, "peers.json"))
		_ = os.Remove(filepath.Join(stateDir, "crl.json"))
		writeJSON(map[string]any{"ok": true})
		return nil

	default:
		return fmt.Errorf("unknown herd subcommand %q", sub)
	}
}

func buildOfflineStatus(stateDir string) DaemonStatusResponse {
	cfg, err := identity.LoadHerdConfig(stateDir)
	sc := sidecar.NewManager(cfg)
	resp := DaemonStatusResponse{
		Version:       Version,
		DaemonRunning: false,
		Sidecar:       sc.Status(),
		Peers:         []reconciler.ManagedPeer{},
		MobilePeers:   []peercenter.Candidate{},
	}
	if err == nil && cfg != nil {
		resp.HerdJoined = true
		resp.IsOwner = cfg.HerdRootPriv != ""
		resp.HerdID = cfg.HerdID
		resp.NetworkName = cfg.NetworkName
		resp.NodeID = cfg.NodeID
		resp.Alias = cfg.Cert.Alias
		resp.Role = cfg.Cert.Role
		resp.VIP = cfg.VIP
		resp.MountPolicy = cfg.Cert.MountPolicy
		resp.Bootstrap = cfg.BootstrapPeers
		resp.StaticPeers = cfg.StaticPeers
		crl := identity.LoadRevocationStore(filepath.Join(stateDir, "crl.json"))
		resp.Revoked = crl.List()
		if raw, pErr := os.ReadFile(filepath.Join(stateDir, "peers.json")); pErr == nil {
			var pm map[string]reconciler.ManagedPeer
			if json.Unmarshal(raw, &pm) == nil {
				for _, p := range pm {
					resp.Peers = append(resp.Peers, p)
				}
			}
		}
	}
	return resp
}

func runSidecarCmd(args []string) error {
	if len(args) == 0 || args[0] == "status" {
		m := sidecar.NewManager(nil)
		writeJSON(m.Status())
		return nil
	}
	if args[0] == "install" {
		fs := flag.NewFlagSet("sidecar install", flag.ContinueOnError)
		ver := fs.String("version", sidecar.DefaultVersion, "EasyTier release tag")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		dir, err := sidecar.InstallEasyTier(context.Background(), *ver)
		if err != nil {
			return err
		}
		_, _ = queryRunningDaemon("/api/reload", http.MethodPost, nil)
		writeJSON(map[string]any{"ok": true, "installed_dir": dir})
		return nil
	}
	return fmt.Errorf("unknown sidecar subcommand %q", args[0])
}

func runSessionsCmd(args []string) error {
	if len(args) == 0 || args[0] == "list" {
		fs := flag.NewFlagSet("sessions list", flag.ContinueOnError)
		cwd := fs.String("cwd", "", "Filter by workspace folder")
		agent := fs.String("agent", "", "Filter by agent key")
		query := fs.String("query", "", "Fuzzy search query")
		incArch := fs.Bool("include-archived", false, "Include archived sessions")
		limit := fs.Int("limit", 250, "Max results")
		_ = fs.Bool("json", true, "JSON output")
		var rem []string
		if len(args) > 0 && args[0] == "list" {
			rem = args[1:]
		} else {
			rem = args
		}
		if err := fs.Parse(rem); err != nil {
			return err
		}
		res := sessions.ListAll(sessions.ListOptions{
			Cwd:            *cwd,
			Agent:          *agent,
			Query:          *query,
			IncludeArchive: *incArch,
			Limit:          *limit,
		})
		writeJSON(res)
		return nil
	}
	switch args[0] {
	case "read":
		fs := flag.NewFlagSet("sessions read", flag.ContinueOnError)
		agent := fs.String("agent", "", "Agent key")
		id := fs.String("id", "", "Session ID")
		path := fs.String("path", "", "Optional file path")
		maxTurns := fs.Int("max-messages", 120, "Max turns")
		_ = fs.Bool("json", true, "JSON output")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		detail, err := sessions.ReadTranscript(*agent, *id, *path, *maxTurns)
		if err != nil {
			return err
		}
		writeJSON(detail)
		return nil

	case "delete":
		fs := flag.NewFlagSet("sessions delete", flag.ContinueOnError)
		agent := fs.String("agent", "", "Agent key")
		id := fs.String("id", "", "Session ID")
		path := fs.String("path", "", "Optional file path")
		_ = fs.Bool("json", true, "JSON output")
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if err := sessions.DeleteSession(*agent, *id, *path); err != nil {
			return err
		}
		writeJSON(map[string]any{"ok": true})
		return nil

	default:
		return fmt.Errorf("unknown sessions subcommand %q", args[0])
	}
}

type sessionListEntry struct {
	ready       chan struct{}
	expiresAt   time.Time
	result      sessions.ListResult
	invalidated bool
}

type sessionListCache struct {
	mu      sync.Mutex
	entries map[sessions.ListOptions]*sessionListEntry
}

func (c *sessionListCache) invalidateAll() {
	c.mu.Lock()
	defer c.mu.Unlock()
	for key, entry := range c.entries {
		if entry.expiresAt.IsZero() {
			entry.invalidated = true
		} else {
			delete(c.entries, key)
		}
	}
}

func (c *sessionListCache) list(ctx context.Context, opts sessions.ListOptions, fresh bool) (sessions.ListResult, bool) {
	const maxEntries = 8
	for ctx.Err() == nil {
		c.mu.Lock()
		if entry := c.entries[opts]; entry != nil {
			if entry.expiresAt.IsZero() {
				c.mu.Unlock()
				select {
				case <-entry.ready:
					if entry.invalidated {
						fresh = false // Join or reuse the scan started after invalidation.
						continue
					}
					return entry.result, true
				case <-ctx.Done():
					return sessions.ListResult{}, false
				}
			}
			if !fresh && time.Now().Before(entry.expiresAt) {
				c.mu.Unlock()
				return entry.result, true
			}
			delete(c.entries, opts)
		}
		if len(c.entries) >= maxEntries {
			var oldestKey sessions.ListOptions
			var oldestExpiry time.Time
			var pending <-chan struct{}
			for key, entry := range c.entries {
				if entry.expiresAt.IsZero() {
					pending = entry.ready
				} else if oldestExpiry.IsZero() || entry.expiresAt.Before(oldestExpiry) {
					oldestKey, oldestExpiry = key, entry.expiresAt
				}
			}
			if oldestExpiry.IsZero() {
				// Wait for capacity without evicting a scan that other requests may join.
				c.mu.Unlock()
				select {
				case <-pending:
					continue
				case <-ctx.Done():
					return sessions.ListResult{}, false
				}
			}
			delete(c.entries, oldestKey)
		}

		entry := &sessionListEntry{ready: make(chan struct{})}
		c.entries[opts] = entry
		c.mu.Unlock()

		result := sessions.ListAll(opts)
		c.mu.Lock()
		entry.result = result
		entry.expiresAt = time.Now().Add(800 * time.Millisecond)
		invalidated := entry.invalidated
		if invalidated {
			delete(c.entries, opts)
		}
		close(entry.ready)
		c.mu.Unlock()
		if invalidated {
			fresh = false
			continue
		}
		return result, true
	}
	return sessions.ListResult{}, false
}

func adminJSONError(w http.ResponseWriter, status int, message string) {
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": message})
}

func localAdminRoute(method string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		remote, _, _ := net.SplitHostPort(r.RemoteAddr)
		host := r.Host
		if name, _, err := net.SplitHostPort(host); err == nil {
			host = name
		}
		origin := r.Header.Get("Origin")
		if !net.ParseIP(remote).IsLoopback() ||
			(!strings.EqualFold(host, "localhost") && !net.ParseIP(strings.Trim(host, "[]")).IsLoopback()) ||
			(origin != "" && origin != "http://"+r.Host) {
			adminJSONError(w, http.StatusForbidden, "local admin request required")
			return
		}
		if r.Method != method {
			w.Header().Set("Allow", method)
			adminJSONError(w, http.StatusMethodNotAllowed, method+" required")
			return
		}
		next(w, r)
	}
}

func directoryRequest(w http.ResponseWriter, r *http.Request, defaultLimit, maxLimit int) (string, int, []os.DirEntry, bool) {
	q := r.URL.Query()
	path := q.Get("path")
	if strings.TrimSpace(path) == "" {
		adminJSONError(w, http.StatusBadRequest, "missing path")
		return "", 0, nil, false
	}
	limit, err := strconv.Atoi(q.Get("limit"))
	if err != nil || limit <= 0 {
		limit = defaultLimit
	}
	entries, err := os.ReadDir(path)
	if err != nil {
		adminJSONError(w, http.StatusNotFound, err.Error())
		return "", 0, nil, false
	}
	return path, min(limit, maxLimit), entries, true
}

func handleFSDir(w http.ResponseWriter, r *http.Request) {
	path, limit, entries, ok := directoryRequest(w, r, 501, 5000)
	if !ok {
		return
	}
	type dirEntry struct {
		Name string `json:"name"`
		Dir  bool   `json:"dir"`
	}
	result := make([]dirEntry, 0, min(limit, len(entries)))
	for _, entry := range entries {
		name := entry.Name()
		if name == ".git" {
			continue
		}
		isDir := entry.IsDir()
		if entry.Type()&os.ModeSymlink != 0 {
			info, err := os.Stat(filepath.Join(path, name))
			isDir = err == nil && info.IsDir()
		}
		result = append(result, dirEntry{Name: name, Dir: isDir})
		if len(result) == limit {
			break
		}
	}
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "entries": result})
}

func handleFSIndex(w http.ResponseWriter, r *http.Request) {
	path, limit, entries, ok := directoryRequest(w, r, 3000, 10000)
	if !ok {
		return
	}
	files := make([]string, 0, limit)
	queue := []string{""}
	for i := 0; i < len(queue) && len(files) < limit && r.Context().Err() == nil; i++ {
		dir := queue[i]
		if dir != "" {
			var err error
			entries, err = os.ReadDir(filepath.Join(path, dir))
			if err != nil {
				continue
			}
		}
		for _, entry := range entries {
			if entry.Type()&os.ModeSymlink != 0 {
				continue
			}
			name := entry.Name()
			rel := filepath.Join(dir, name)
			if entry.IsDir() {
				switch name {
				case ".git", "node_modules", "target", "dist", "build", ".venv", "__pycache__", ".next", ".cache":
				default:
					queue = append(queue, rel)
				}
				continue
			}
			if !entry.Type().IsRegular() {
				continue
			}
			files = append(files, filepath.ToSlash(rel))
			if len(files) == limit {
				break
			}
		}
	}
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "files": files})
}

func runServe(stateDir string, args []string) error {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	listenAddr := fs.String("listen", "127.0.0.1:17501", "Herd service listen address")
	admAddr := fs.String("admin", adminAddr(), "Local admin HTTP listen address")
	discoveryPort := fs.Int("discovery-port", sidecar.DiscoveryPort, "LAN discovery UDP port (0 disables it)")
	rpcPortal := fs.String("rpc-portal", sidecar.DefaultRPCPortal, "EasyTier RPC portal")
	_ = rpcPortal
	if err := fs.Parse(args); err != nil {
		return err
	}

	ctx, stopSig := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopSig()

	selfExe, err := os.Executable()
	if err != nil {
		return err
	}

	adminLn, err := net.Listen("tcp", *admAddr)
	if err != nil {
		return fmt.Errorf("admin port %s already in use (daemon already running?): %w", *admAddr, err)
	}
	defer adminLn.Close()

	type components struct {
		cfg     *identity.HerdConfig
		crl     *identity.RevocationStore
		scMgr   *sidecar.Manager
		shimSrv *shim.Server
		rec     *reconciler.Reconciler
		lan     *net.UDPConn
	}
	var (
		compMu       sync.RWMutex // Publish and read complete component sets.
		lifecycleMu  sync.RWMutex // Keep reload and shutdown from stopping components in use.
		current      *components
		triggerCh    = make(chan struct{}, 4)
		shutdownCh   = make(chan struct{})
		shutdownOnce sync.Once
	)
	getComponents := func() *components {
		compMu.RLock()
		defer compMu.RUnlock()
		return current
	}
	stopComponents := func(c *components) {
		if c == nil {
			return
		}
		if c.lan != nil {
			_ = c.lan.Close()
		}
		if c.shimSrv != nil {
			c.shimSrv.Stop()
		}
		c.scMgr.Stop()
	}

	initComponents := func() {
		lifecycleMu.Lock()
		defer lifecycleMu.Unlock()
		if ctx.Err() != nil {
			return
		}
		stopComponents(getComponents())

		cfg, err := identity.LoadHerdConfig(stateDir)
		if err != nil {
			cfg = nil
		}
		next := &components{cfg: cfg, scMgr: sidecar.NewManager(cfg)}
		if cfg != nil {
			next.crl = identity.LoadRevocationStore(filepath.Join(stateDir, "crl.json"))
			onCRL := func(revokedIDs []string) {
				lifecycleMu.RLock()
				defer lifecycleMu.RUnlock()
				if ctx.Err() == nil && getComponents() == next {
					next.rec.HandleExternalCRL(ctx, revokedIDs)
				}
			}

			next.shimSrv = shim.NewServer(cfg, next.crl, *listenAddr, onCRL)
			probe := shim.NewProbeClient(cfg, next.crl, onCRL)
			next.rec = reconciler.NewReconciler(stateDir, cfg, selfExe, next.scMgr, probe,
				reconciler.ExecHCRunner{}, next.crl, next.shimSrv.DisconnectRevoked)
			if err := next.shimSrv.Start(); err != nil {
				fmt.Fprintf(os.Stderr, "Herd control listener: %v\n", err)
			} else if *discoveryPort > 0 && cfg.Cert.Role == identity.RoleDesktop && cfg.Cert.MountPolicy != identity.PolicyControllerOnly {
				next.lan, err = sidecar.ServeLANDiscovery(cfg, next.shimSrv.Addr(), *discoveryPort)
				if err != nil {
					fmt.Fprintf(os.Stderr, "LAN discovery: %v\n", err)
				}
			}
			next.rec.StartupReconcile(ctx)
		}

		compMu.Lock()
		current = next
		compMu.Unlock()
	}

	initComponents()
	// Quietly purge any legacy Herdr-managed CLI hooks left by earlier versions (preserves user hooks).
	_ = hccollab.CleanupLegacyHooks(stateDir)
	modelCache := climodels.NewCache(5 * time.Minute)
	reviewSvc := hcreview.NewService(stateDir)
	collabSvc := hccollab.NewService(stateDir, reviewSvc, selfExe)
	mcpSrv := hccollab.NewMCPServer(collabSvc)
	go reviewSvc.StartWatcher(ctx)
	defer func() {
		stopSig()
		reviewSvc.Close()
		lifecycleMu.Lock()
		defer lifecycleMu.Unlock()
		stopComponents(getComponents())
	}()
	if ctx.Err() != nil {
		return nil
	}

	// Local Admin Loopback HTTP API (`127.0.0.1:17502`) for zero-subprocess UI queries
	mux := http.NewServeMux()
	withCORS := func(h http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
			if r.Method == http.MethodOptions {
				w.WriteHeader(http.StatusNoContent)
				return
			}
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			h(w, r)
		}
	}

	mux.HandleFunc("/api/ping", withCORS(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "version": Version})
	}))

	mux.HandleFunc("/api/status", withCORS(func(w http.ResponseWriter, _ *http.Request) {
		c := getComponents()
		resp := DaemonStatusResponse{
			Version:       Version,
			DaemonRunning: true,
			Peers:         []reconciler.ManagedPeer{},
			MobilePeers:   []peercenter.Candidate{},
		}
		resp.Sidecar = c.scMgr.Status()
		if cfg := c.cfg; cfg != nil {
			resp.HerdJoined = true
			resp.IsOwner = cfg.HerdRootPriv != ""
			resp.HerdID = cfg.HerdID
			resp.NetworkName = cfg.NetworkName
			resp.NodeID = cfg.NodeID
			resp.Alias = cfg.Cert.Alias
			resp.Role = cfg.Cert.Role
			resp.VIP = cfg.VIP
			resp.MountPolicy = cfg.Cert.MountPolicy
			resp.Bootstrap = cfg.BootstrapPeers
			resp.StaticPeers = cfg.StaticPeers
			resp.Revoked = c.crl.List()
			pList, mList := c.rec.SnapshotPeers()
			if pList != nil {
				resp.Peers = pList
			}
			resp.MobilePeers = c.shimSrv.MobilePresence(mList)
		}
		_ = json.NewEncoder(w).Encode(resp)
	}))

	mux.HandleFunc("/api/reconcile", withCORS(func(w http.ResponseWriter, _ *http.Request) {
		select {
		case triggerCh <- struct{}{}:
		default:
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
	}))

	mux.HandleFunc("/api/reload", withCORS(func(w http.ResponseWriter, _ *http.Request) {
		initComponents()
		select {
		case triggerCh <- struct{}{}:
		default:
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
	}))

	mux.HandleFunc("/api/wake", withCORS(func(w http.ResponseWriter, r *http.Request) {
		alias := r.URL.Query().Get("machine")
		if rec := getComponents().rec; alias != "" && rec != nil {
			go rec.BoostReconnectIfNeeded(alias)
		}
		select {
		case triggerCh <- struct{}{}:
		default:
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
	}))

	sessionCache := sessionListCache{entries: make(map[sessions.ListOptions]*sessionListEntry)}
	mux.HandleFunc("/api/sessions/list", withCORS(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		limit, _ := strconv.Atoi(q.Get("limit"))
		fresh := q.Get("fresh") == "1" || q.Get("fresh") == "true"
		res, ok := sessionCache.list(r.Context(), sessions.ListOptions{
			Cwd:            q.Get("cwd"),
			Agent:          q.Get("agent"),
			Query:          q.Get("query"),
			IncludeArchive: q.Get("include_archived") == "1" || q.Get("include_archived") == "true",
			Limit:          limit,
		}, fresh)
		if ok {
			_ = json.NewEncoder(w).Encode(res)
		}
	}))

	mux.HandleFunc("/api/sessions/read", withCORS(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		maxTurns, _ := strconv.Atoi(q.Get("max_messages"))
		detail, err := sessions.ReadTranscript(q.Get("agent"), q.Get("id"), q.Get("path"), maxTurns)
		if err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(detail)
	}))

	mux.HandleFunc("/api/sessions/delete", localAdminRoute(http.MethodPost, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Agent string `json:"agent"`
			ID    string `json:"id"`
			Path  string `json:"path"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
			adminJSONError(w, http.StatusBadRequest, err.Error())
			return
		}
		if err := sessions.DeleteSession(req.Agent, req.ID, req.Path); err != nil {
			adminJSONError(w, http.StatusBadRequest, err.Error())
			return
		}
		sessionCache.invalidateAll()
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
	}))
	mux.HandleFunc("/api/fs/dir", localAdminRoute(http.MethodGet, handleFSDir))
	mux.HandleFunc("/api/fs/index", localAdminRoute(http.MethodGet, handleFSIndex))

	mux.HandleFunc("/api/models", withCORS(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		refresh := q.Get("refresh") == "1" || q.Get("refresh") == "true"
		res := modelCache.Discover(r.Context(), q.Get("cli"), refresh)
		_ = json.NewEncoder(w).Encode(res)
	}))

	mux.HandleFunc("/api/reviewer/status", withCORS(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(reviewSvc.Status())
	}))

	mux.HandleFunc("/api/reviewer/config", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "POST required"})
			return
		}
		var cfg hcreview.Config
		if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&cfg); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		reviewSvc.UpdateConfig(cfg)
		_ = json.NewEncoder(w).Encode(reviewSvc.Status())
	}))

	mux.HandleFunc("/api/reviewer/reset", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "POST required"})
			return
		}
		reviewSvc.Reset()
		_ = json.NewEncoder(w).Encode(reviewSvc.Status())
	}))

	mux.HandleFunc("/api/reviewer/prewarm", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "POST required"})
			return
		}
		var req struct {
			Cwd string `json:"cwd"`
		}
		_ = json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&req)
		go reviewSvc.Prewarm(req.Cwd)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
	}))

	mux.HandleFunc("/api/spawn", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "POST required"})
			return
		}
		var opts hcspawn.Options
		if err := json.NewDecoder(io.LimitReader(r.Body, 256*1024)).Decode(&opts); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		if opts.Labels == nil {
			opts.Labels = map[string]string{}
		}
		disp := hcspawn.ResolveDisplay(stateDir, "", opts.FG, opts.BG, opts.Cursor)
		params := hcspawn.BuildRunParams(opts, disp)
		res, err := reviewSvc.HCRun(r.Context(), params)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		out := map[string]any{
			"ok":       true,
			"terminal": res,
		}
		if addr, ok := res["address"].(string); ok && addr != "" {
			out["address"] = addr
		}
		if name, ok := res["name"].(string); ok && name != "" {
			out["name"] = name
		}
		_ = json.NewEncoder(w).Encode(out)
	}))

	mux.HandleFunc("/api/hc/read", withCORS(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		term := strings.TrimSpace(q.Get("terminal"))
		if term == "" {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "missing terminal"})
			return
		}
		lines, _ := strconv.Atoi(q.Get("lines"))
		if lines <= 0 {
			lines = 80
		}
		text, err := reviewSvc.HCRead(r.Context(), term, lines)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "text": text})
	}))

	mux.HandleFunc("/api/hc/list", withCORS(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		all := q.Get("all") == "1" || q.Get("all") == "true"
		terms, err := reviewSvc.HCList(r.Context(), all)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "terminals": terms})
	}))

	mux.HandleFunc("/api/hc/send", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "POST required"})
			return
		}
		var req struct {
			Terminal string `json:"terminal"`
			Text     string `json:"text"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		if strings.TrimSpace(req.Terminal) == "" || strings.TrimSpace(req.Text) == "" {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "missing terminal or text"})
			return
		}
		started, status, err := reviewSvc.HCSend(r.Context(), req.Terminal, req.Text)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		out := map[string]any{"ok": true, "status": status}
		if started != nil {
			out["started"] = *started
		}
		_ = json.NewEncoder(w).Encode(out)
	}))

	mux.HandleFunc("/api/hc/keys", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "POST required"})
			return
		}
		var req struct {
			Terminal string   `json:"terminal"`
			Keys     []string `json:"keys"`
		}
		if err := json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		if strings.TrimSpace(req.Terminal) == "" || len(req.Keys) == 0 {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "missing terminal or keys"})
			return
		}
		if err := reviewSvc.HCKeys(r.Context(), req.Terminal, req.Keys); err != nil {
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
	}))

	mux.HandleFunc("/api/review", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "POST required"})
			return
		}
		var opts hcreview.Options
		if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&opts); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		if strings.TrimSpace(opts.Terminal) == "" {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "missing terminal"})
			return
		}
		res := reviewSvc.Review(r.Context(), opts)
		_ = json.NewEncoder(w).Encode(res)
	}))

	mux.HandleFunc("/api/collab/config", withCORS(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "config": collabSvc.Config()})
		case http.MethodPost:
			cfg := collabSvc.Config()
			if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&cfg); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
				return
			}
			updated := collabSvc.UpdateConfig(cfg)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "config": updated})
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "GET or POST required"})
		}
	}))

	mux.HandleFunc("/api/collab/spawn", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "POST required"})
			return
		}
		var req hccollab.SpawnRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, 256*1024)).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		out, err := collabSvc.SpawnRole(r.Context(), req)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(out)
	}))

	mux.HandleFunc("/api/collab/wait", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "POST required"})
			return
		}
		var req hccollab.WaitRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		timeoutSec := req.TimeoutSec
		if timeoutSec <= 0 {
			timeoutSec = 300
		}
		if timeoutSec > 1800 {
			timeoutSec = 1800
		}
		rc := http.NewResponseController(w)
		_ = rc.SetWriteDeadline(time.Now().Add(time.Duration(timeoutSec+30) * time.Second))

		out, err := collabSvc.WaitWorkers(r.Context(), req)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(out)
	}))

	mux.HandleFunc("/api/collab/read", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "GET required"})
			return
		}
		q := r.URL.Query()
		term := strings.TrimSpace(q.Get("terminal"))
		if term == "" {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "missing terminal"})
			return
		}
		lines, _ := strconv.Atoi(q.Get("lines"))
		if lines <= 0 {
			lines = 60
		}
		out, err := collabSvc.ReadWorker(r.Context(), hccollab.ReadRequest{
			Parent:   strings.TrimSpace(q.Get("parent")),
			Terminal: term,
			Lines:    lines,
		})
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(out)
	}))

	mux.HandleFunc("/api/collab/send", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "POST required"})
			return
		}
		var req hccollab.SendRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		out, err := collabSvc.SendWorker(r.Context(), req)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(out)
	}))

	mux.HandleFunc("/api/collab/close", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "POST required"})
			return
		}
		var req hccollab.CloseRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		out, err := collabSvc.CloseWorker(r.Context(), req)
		if err != nil {
			w.WriteHeader(http.StatusBadGateway)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(out)
	}))

	mux.HandleFunc("/api/collab/checkpoint", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "POST required"})
			return
		}
		var req hccollab.CheckpointRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(collabSvc.Checkpoint(r.Context(), req))
	}))

	mux.HandleFunc("/api/collab/ledger", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "GET required"})
			return
		}
		parent := strings.TrimSpace(r.URL.Query().Get("parent"))
		one, all := collabSvc.Ledger(r.Context(), parent)
		if parent != "" {
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "parent": parent, "ledger": one})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "ledgers": all})
	}))

	mux.HandleFunc("/api/collab/ledger/reset", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "POST required"})
			return
		}
		var req struct {
			Parent string `json:"parent"`
		}
		_ = json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&req)
		removed := collabSvc.ResetLedgers(req.Parent)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "removed": removed})
	}))

	mux.HandleFunc("/api/collab/status", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "GET required"})
			return
		}
		parent := strings.TrimSpace(r.URL.Query().Get("parent"))
		_ = json.NewEncoder(w).Encode(collabSvc.Status(r.Context(), parent))
	}))

	mux.HandleFunc("/api/collab/brief", withCORS(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "GET required"})
			return
		}
		q := r.URL.Query()
		parent := strings.TrimSpace(q.Get("parent"))
		compacted := q.Get("compacted") == "1" || q.Get("compacted") == "true"
		brief := collabSvc.BriefText(r.Context(), parent, compacted)
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "parent": parent, "brief": brief})
	}))

	mux.HandleFunc("/api/collab/mcp", withCORS(func(w http.ResponseWriter, r *http.Request) {
		endpoint := "http://" + *admAddr + "/mcp"
		switch r.Method {
		case http.MethodGet:
			_ = json.NewEncoder(w).Encode(hccollab.InspectMCPConfigs(endpoint))
		case http.MethodPost:
			var req struct {
				Action  string   `json:"action"`
				Targets []string `json:"targets"`
			}
			if err := json.NewDecoder(io.LimitReader(r.Body, 16*1024)).Decode(&req); err != nil {
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
				return
			}
			switch strings.ToLower(strings.TrimSpace(req.Action)) {
			case "", "install", "sync":
				_ = json.NewEncoder(w).Encode(hccollab.InstallMCPConfigs(r.Context(), endpoint, req.Targets))
			case "remove", "uninstall":
				_ = json.NewEncoder(w).Encode(hccollab.RemoveMCPConfigs(r.Context(), endpoint, req.Targets))
			default:
				w.WriteHeader(http.StatusBadRequest)
				_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "invalid action"})
			}
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "GET or POST required"})
		}
	}))

	// Standard MCP Streamable HTTP endpoint (loopback + Origin/Host protected)
	mux.HandleFunc("/mcp", mcpSrv.HandleHTTP)

	mux.HandleFunc("/api/shutdown", withCORS(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
		shutdownOnce.Do(func() { close(shutdownCh) })
	}))

	adminSrv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
		WriteTimeout:      65 * time.Second,
		IdleTimeout:       30 * time.Second,
	}
	go func() {
		_ = adminSrv.Serve(adminLn)
	}()
	go func() {
		if ctx.Err() == nil {
			sessionCache.list(ctx, sessions.ListOptions{IncludeArchive: true, Limit: 260}, false)
		}
	}()

	// Reconcile Loop: 2s active period, 5s steady period, with ±300ms random jitter
	runTick := func() {
		lifecycleMu.RLock()
		defer lifecycleMu.RUnlock()
		if rec := getComponents().rec; rec != nil && ctx.Err() == nil {
			_ = rec.ReconcileTick(ctx)
		}
	}
	nextInterval := func() time.Duration {
		base := 2000 * time.Millisecond
		if rec := getComponents().rec; rec == nil || rec.IsSteady() {
			base = 5000 * time.Millisecond
		}
		var b [2]byte
		_, _ = rand.Read(b[:])
		jitterMs := int(binary.LittleEndian.Uint16(b[:])%601) - 300
		return base + time.Duration(jitterMs)*time.Millisecond
	}

	runTick()
	timer := time.NewTimer(nextInterval())
	defer timer.Stop()

	for {
		select {
		case <-ctx.Done():
			return nil
		case <-shutdownCh:
			return nil
		case <-triggerCh:
			runTick()
			timer.Reset(nextInterval())
		case <-timer.C:
			runTick()
			timer.Reset(nextInterval())
		}
	}
}

func runSpawnCmd(stateDir string, args []string) error {
	opts, err := hcspawn.ParseArgs(args)
	if err != nil {
		return err
	}
	res, err := hcspawn.Run(context.Background(), stateDir, opts)
	if err != nil {
		return err
	}
	out := map[string]any{
		"ok":       true,
		"terminal": res,
	}
	if addr, ok := res["address"].(string); ok && addr != "" {
		out["address"] = addr
	}
	if name, ok := res["name"].(string); ok && name != "" {
		out["name"] = name
	}
	writeJSON(out)
	return nil
}

func runModelsCmd(args []string) error {
	fs := flag.NewFlagSet("models", flag.ContinueOnError)
	cli := fs.String("cli", "", "Filter by CLI key")
	refresh := fs.Bool("refresh", false, "Bypass cache")
	_ = fs.Bool("json", true, "JSON output")
	if err := fs.Parse(args); err != nil {
		return err
	}
	cache := climodels.NewCache(0)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	writeJSON(cache.Discover(ctx, *cli, *refresh))
	return nil
}

func runReviewCmd(stateDir string, args []string) error {
	opts, err := hcreview.ParseArgs(args)
	if err != nil {
		return err
	}
	res := hcreview.Run(context.Background(), stateDir, opts)
	writeJSON(res)
	return nil
}

var bytes = struct {
	TrimSpace func([]byte) []byte
}{
	TrimSpace: func(b []byte) []byte { return []byte(strings.TrimSpace(string(b))) },
}
