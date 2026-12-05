package sidecar

import (
	"archive/zip"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/herd/identity"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/herd/peercenter"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/proc"
)

const (
	DefaultVersion    = "v2.7.1"
	DefaultRPCPortal  = "127.0.0.1:25888"
	DefaultSocks5Port = 25889
	HerdServicePort   = 17501
	SlotPortBase      = 27501
	SlotPortMax       = 27699
)

type slotForward struct {
	slotPort   int
	targetAddr string // "<vip>:17501" or direct "host:port"
	useSocks5  bool
	listener   net.Listener
	cancel     context.CancelFunc
}

// Manager supervises the non-privileged `easytier-core` sidecar process, queries `PeerCenter`
// topology, and maintains local 127.0.0.1:<slot> -> <peer_vip>:17501 port forwards.
type Manager struct {
	mu           sync.Mutex
	cfg          *identity.HerdConfig
	rpcPortal    string
	socks5Port   int
	coreExe      string
	cliExe       string
	cmd          *exec.Cmd
	running      bool
	lastExitErr  string
	restartCount int
	slots        map[int]*slotForward
}

func NewManager(cfg *identity.HerdConfig) *Manager {
	m := &Manager{
		cfg:        cfg,
		rpcPortal:  DefaultRPCPortal,
		socks5Port: DefaultSocks5Port,
		slots:      make(map[int]*slotForward),
	}
	m.RefreshBinaries()
	return m
}

func exeName(base string) string {
	if runtime.GOOS == "windows" {
		return base + ".exe"
	}
	return base
}

func (m *Manager) RefreshBinaries() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.coreExe = findBinary("easytier-core")
	m.cliExe = findBinary("easytier-cli")
}

func findBinary(base string) string {
	name := exeName(base)
	var dirs []string
	if self, err := os.Executable(); err == nil {
		dirs = append(dirs, filepath.Dir(self))
	}
	if h, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs,
			filepath.Join(h, ".herdr", "bin"),
			filepath.Join(h, ".local", "bin"),
		)
	}
	if la := os.Getenv("LOCALAPPDATA"); la != "" {
		dirs = append(dirs, filepath.Join(la, "herdr", "bin"), filepath.Join(la, "Programs", "easytier"))
	}
	for _, d := range dirs {
		cand := filepath.Join(d, name)
		if info, err := os.Stat(cand); err == nil && !info.IsDir() {
			return cand
		}
	}
	if p, err := exec.LookPath(name); err == nil {
		return p
	}
	return ""
}

type Status struct {
	Installed    bool   `json:"installed"`
	CoreExe      string `json:"core_exe,omitempty"`
	CLIExe       string `json:"cli_exe,omitempty"`
	Running      bool   `json:"running"`
	RPCPortal    string `json:"rpc_portal"`
	Socks5Port   int    `json:"socks5_port"`
	RestartCount int    `json:"restart_count"`
	LastError    string `json:"last_error,omitempty"`
}

func (m *Manager) Status() Status {
	m.mu.Lock()
	defer m.mu.Unlock()
	return Status{
		Installed:    m.coreExe != "",
		CoreExe:      m.coreExe,
		CLIExe:       m.cliExe,
		Running:      m.running,
		RPCPortal:    m.rpcPortal,
		Socks5Port:   m.socks5Port,
		RestartCount: m.restartCount,
		LastError:    m.lastExitErr,
	}
}

// EnsureRunning implements the L2 Sidecar Watchdog: spawns `easytier-core --no-tun --use-smoltcp`
// if not running, and reports `restarted=true` when it recovers from an unexpected exit.
func (m *Manager) EnsureRunning(_ context.Context) (restarted bool, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if m.cfg == nil {
		return false, errors.New("herd not initialized")
	}
	if m.running && m.cmd != nil && m.cmd.Process != nil {
		return false, nil
	}
	if m.coreExe == "" {
		m.coreExe = findBinary("easytier-core")
		m.cliExe = findBinary("easytier-cli")
	}
	if m.coreExe == "" {
		// Allow static/direct LAN peer testing even when easytier-core is not yet installed
		if len(m.cfg.StaticPeers) > 0 {
			return false, nil
		}
		return false, errors.New("easytier-core binary not found (install to ~/.herdr/bin or run `plus-daemon sidecar install`)")
	}

	wasStartedBefore := m.restartCount > 0 || m.lastExitErr != ""
	args := []string{
		"--no-tun",
		"--use-smoltcp",
		"--latency-first",
		"--enable-udp-fec",
		"--rpc-portal", m.rpcPortal,
		"--socks5", strconv.Itoa(m.socks5Port),
		"--tcp-whitelist", strconv.Itoa(HerdServicePort),
		"--udp-whitelist", "0",
		"--ipv4", m.cfg.VIP + "/16",
		"--hostname", m.cfg.Hostname,
		"--network-name", m.cfg.NetworkName,
		"--network-secret", m.cfg.NetworkSecret,
	}
	for _, p := range m.cfg.BootstrapPeers {
		p = strings.TrimSpace(p)
		if p != "" {
			args = append(args, "-p", p)
		}
	}
	// Also pass any known port forwards on startup
	for slotPort, sf := range m.slots {
		if sf.useSocks5 && sf.listener == nil {
			args = append(args, "--port-forward", fmt.Sprintf("tcp://127.0.0.1:%d/%s", slotPort, sf.targetAddr))
		}
	}

	cmd := exec.Command(m.coreExe, args...)
	proc.HideWindow(cmd)
	if err := cmd.Start(); err != nil {
		m.lastExitErr = err.Error()
		return false, fmt.Errorf("failed to start easytier-core: %w", err)
	}
	m.cmd = cmd
	m.running = true
	if wasStartedBefore {
		m.restartCount++
	}

	go func(watched *exec.Cmd) {
		waitErr := watched.Wait()
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.cmd == watched {
			m.running = false
			if waitErr != nil {
				m.lastExitErr = waitErr.Error()
			}
		}
	}(cmd)

	if wasStartedBefore {
		time.Sleep(500 * time.Millisecond)
		return true, nil
	}
	return false, nil
}

func (m *Manager) Stop() {
	m.mu.Lock()
	defer m.mu.Unlock()
	for port, sf := range m.slots {
		if sf.cancel != nil {
			sf.cancel()
		}
		if sf.listener != nil {
			_ = sf.listener.Close()
		}
		delete(m.slots, port)
	}
	if m.cmd != nil && m.cmd.Process != nil {
		_ = m.cmd.Process.Kill()
	}
	m.running = false
}

func (m *Manager) runCLIJSON(ctx context.Context, subcmd string) ([]byte, error) {
	m.mu.Lock()
	cli := m.cliExe
	portal := m.rpcPortal
	m.mu.Unlock()
	if cli == "" {
		return nil, errors.New("easytier-cli not installed")
	}
	cctx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
	defer cancel()
	cmd := exec.CommandContext(cctx, cli, "-p", portal, "-o", "json", subcmd)
	proc.HideWindow(cmd)
	return cmd.Output()
}

// FetchMergedTopology queries `peer`, `route`, and `peer-center` from EasyTier RPC portal
// and merges them with any configured static peer overrides.
func (m *Manager) FetchMergedTopology(ctx context.Context) (peercenter.MergedSnapshot, error) {
	m.mu.Lock()
	running := m.running
	var staticPeers map[string]string
	if m.cfg != nil {
		staticPeers = m.cfg.StaticPeers
	}
	m.mu.Unlock()

	var peerOut, routeOut, pcOut []byte
	if running {
		var wg sync.WaitGroup
		wg.Add(3)
		go func() { defer wg.Done(); peerOut, _ = m.runCLIJSON(ctx, "peer") }()
		go func() { defer wg.Done(); routeOut, _ = m.runCLIJSON(ctx, "route") }()
		go func() { defer wg.Done(); pcOut, _ = m.runCLIJSON(ctx, "peer-center") }()
		wg.Wait()
	}
	return peercenter.MergeThreeTables(peerOut, routeOut, pcOut, staticPeers), nil
}

// EnsurePortForward binds `127.0.0.1:<slotPort>` and forwards TCP streams to `<peerVIP>:17501`
// (either via direct override address or via EasyTier's userspace smoltcp SOCKS5 bridge / PatchConfig).
func (m *Manager) EnsurePortForward(_ context.Context, slotPort int, peerVIP string, directAddr string) error {
	target := fmt.Sprintf("%s:%d", peerVIP, HerdServicePort)
	useSocks := true
	if directAddr != "" {
		target = directAddr
		useSocks = false
	}

	m.mu.Lock()
	if existing, ok := m.slots[slotPort]; ok {
		if existing.targetAddr == target && existing.useSocks5 == useSocks && existing.listener != nil {
			m.mu.Unlock()
			return nil
		}
		if existing.cancel != nil {
			existing.cancel()
		}
		if existing.listener != nil {
			_ = existing.listener.Close()
		}
		delete(m.slots, slotPort)
	}
	socksPort := m.socks5Port
	cli := m.cliExe
	portal := m.rpcPortal
	m.mu.Unlock()

	// Try EasyTier dynamic PatchConfig CLI first if using virtual mesh VIP
	if useSocks && cli != "" {
		cctx, cancel := context.WithTimeout(context.Background(), 1200*time.Millisecond)
		cmd := exec.CommandContext(cctx, cli, "-p", portal, "port-forward", "add", "tcp",
			fmt.Sprintf("127.0.0.1:%d", slotPort), target)
		proc.HideWindow(cmd)
		_ = cmd.Run()
		cancel()
	}

	// Bind local userspace loopback bridge if EasyTier didn't already bind `127.0.0.1:<slotPort>`
	ln, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", slotPort))
	if err != nil {
		// Port already bound by easytier-core PatchConfig forwarder — record and succeed!
		m.mu.Lock()
		m.slots[slotPort] = &slotForward{slotPort: slotPort, targetAddr: target, useSocks5: useSocks}
		m.mu.Unlock()
		return nil
	}

	ctx, cancel := context.WithCancel(context.Background())
	sf := &slotForward{
		slotPort:   slotPort,
		targetAddr: target,
		useSocks5:  useSocks,
		listener:   ln,
		cancel:     cancel,
	}
	m.mu.Lock()
	m.slots[slotPort] = sf
	m.mu.Unlock()

	go serveSlotBridge(ctx, ln, target, useSocks, socksPort)
	return nil
}

func (m *Manager) RemovePortForward(_ context.Context, slotPort int) error {
	m.mu.Lock()
	sf, ok := m.slots[slotPort]
	if ok {
		delete(m.slots, slotPort)
	}
	cli := m.cliExe
	portal := m.rpcPortal
	m.mu.Unlock()

	if ok {
		if sf.cancel != nil {
			sf.cancel()
		}
		if sf.listener != nil {
			_ = sf.listener.Close()
		}
	}
	if cli != "" && sf != nil {
		cctx, cancel := context.WithTimeout(context.Background(), 1200*time.Millisecond)
		cmd := exec.CommandContext(cctx, cli, "-p", portal, "port-forward", "remove", "tcp",
			fmt.Sprintf("127.0.0.1:%d", slotPort))
		proc.HideWindow(cmd)
		_ = cmd.Run()
		cancel()
	}
	return nil
}

func serveSlotBridge(ctx context.Context, ln net.Listener, targetAddr string, useSocks5 bool, socksPort int) {
	for {
		inConn, err := ln.Accept()
		if err != nil {
			select {
			case <-ctx.Done():
				return
			default:
				return
			}
		}
		go func(c net.Conn) {
			defer c.Close()
			var upstream net.Conn
			var dialErr error
			if useSocks5 {
				upstream, dialErr = dialViaSocks5(fmt.Sprintf("127.0.0.1:%d", socksPort), targetAddr, 3*time.Second)
			}
			if upstream == nil {
				upstream, dialErr = net.DialTimeout("tcp", targetAddr, 3*time.Second)
			}
			if dialErr != nil || upstream == nil {
				return
			}
			defer upstream.Close()

			done := make(chan struct{}, 2)
			go func() {
				buf := make([]byte, 64*1024)
				_, _ = io.CopyBuffer(upstream, c, buf)
				if tc, ok := upstream.(*net.TCPConn); ok {
					_ = tc.CloseWrite()
				}
				done <- struct{}{}
			}()
			go func() {
				buf := make([]byte, 64*1024)
				_, _ = io.CopyBuffer(c, upstream, buf)
				if tc, ok := c.(*net.TCPConn); ok {
					_ = tc.CloseWrite()
				}
				done <- struct{}{}
			}()
			<-done
			<-done
		}(inConn)
	}
}

// dialViaSocks5 performs a minimal RFC 1928 SOCKS5 CONNECT to EasyTier's local smoltcp SOCKS5 port.
func dialViaSocks5(proxyAddr, targetAddr string, timeout time.Duration) (net.Conn, error) {
	host, portStr, err := net.SplitHostPort(targetAddr)
	if err != nil {
		return nil, err
	}
	portNum, err := strconv.Atoi(portStr)
	if err != nil || portNum <= 0 || portNum > 65535 {
		return nil, errors.New("invalid port")
	}
	conn, err := net.DialTimeout("tcp", proxyAddr, timeout)
	if err != nil {
		return nil, err
	}
	_ = conn.SetDeadline(time.Now().Add(timeout))

	// Greeting: VER=5, NMETHODS=1, NO AUTH=0
	if _, err := conn.Write([]byte{0x05, 0x01, 0x00}); err != nil {
		conn.Close()
		return nil, err
	}
	var greetResp [2]byte
	if _, err := io.ReadFull(conn, greetResp[:]); err != nil || greetResp[0] != 0x05 || greetResp[1] != 0x00 {
		conn.Close()
		return nil, errors.New("socks5 auth rejected")
	}

	req := []byte{0x05, 0x01, 0x00}
	if ip := net.ParseIP(host); ip != nil && ip.To4() != nil {
		req = append(req, 0x01)
		req = append(req, ip.To4()...)
	} else {
		req = append(req, 0x03, byte(len(host)))
		req = append(req, []byte(host)...)
	}
	var portBytes [2]byte
	binary.BigEndian.PutUint16(portBytes[:], uint16(portNum))
	req = append(req, portBytes[:]...)
	if _, err := conn.Write(req); err != nil {
		conn.Close()
		return nil, err
	}

	var hdr [4]byte
	if _, err := io.ReadFull(conn, hdr[:]); err != nil || hdr[1] != 0x00 {
		conn.Close()
		return nil, fmt.Errorf("socks5 connect failed (rep=%d)", hdr[1])
	}
	var skip int
	switch hdr[3] {
	case 0x01:
		skip = 4 + 2
	case 0x04:
		skip = 16 + 2
	case 0x03:
		var l [1]byte
		if _, err := io.ReadFull(conn, l[:]); err != nil {
			conn.Close()
			return nil, err
		}
		skip = int(l[0]) + 2
	default:
		conn.Close()
		return nil, errors.New("unknown socks5 atyp")
	}
	if _, err := io.CopyN(io.Discard, conn, int64(skip)); err != nil {
		conn.Close()
		return nil, err
	}
	_ = conn.SetDeadline(time.Time{})
	return conn, nil
}

// InstallEasyTier downloads the official EasyTier release zip for the current OS/arch into ~/.herdr/bin.
func InstallEasyTier(ctx context.Context, version string) (string, error) {
	if version == "" {
		version = DefaultVersion
	}
	if !strings.HasPrefix(version, "v") {
		version = "v" + version
	}
	var assetArch string
	switch runtime.GOOS + "/" + runtime.GOARCH {
	case "windows/amd64":
		assetArch = fmt.Sprintf("easytier-windows-x86_64-%s.zip", version)
	case "windows/arm64":
		assetArch = fmt.Sprintf("easytier-windows-arm64-%s.zip", version)
	case "darwin/arm64":
		assetArch = fmt.Sprintf("easytier-macos-aarch64-%s.zip", version)
	case "darwin/amd64":
		assetArch = fmt.Sprintf("easytier-macos-x86_64-%s.zip", version)
	case "linux/amd64":
		assetArch = fmt.Sprintf("easytier-linux-x86_64-%s.zip", version)
	case "linux/arm64":
		assetArch = fmt.Sprintf("easytier-linux-aarch64-%s.zip", version)
	default:
		return "", fmt.Errorf("unsupported platform %s/%s", runtime.GOOS, runtime.GOARCH)
	}

	homeDir, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	binDir := filepath.Join(homeDir, ".herdr", "bin")
	if err := os.MkdirAll(binDir, 0755); err != nil {
		return "", err
	}

	url := fmt.Sprintf("https://github.com/EasyTier/EasyTier/releases/download/%s/%s", version, assetArch)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	client := &http.Client{Timeout: 90 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("download failed (%s): %w", url, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("download HTTP %d from %s", resp.StatusCode, url)
	}

	stage, err := os.MkdirTemp(binDir, ".easytier-install-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(stage)
	tmpZip := filepath.Join(stage, "download.zip")
	f, err := os.Create(tmpZip)
	if err != nil {
		return "", err
	}
	if _, err := io.Copy(f, resp.Body); err != nil {
		f.Close()
		_ = os.Remove(tmpZip)
		return "", err
	}
	f.Close()
	defer os.Remove(tmpZip)

	zr, err := zip.OpenReader(tmpZip)
	if err != nil {
		return "", err
	}
	defer zr.Close()

	required := []string{exeName("easytier-cli"), exeName("easytier-core")}
	if runtime.GOOS == "windows" {
		// The release executables import this userspace DLL even when --no-tun is set.
		required = append([]string{"Packet.dll"}, required...)
	}
	found := make(map[string]bool)
	for _, zf := range zr.File {
		base := filepath.Base(zf.Name)
		name := ""
		for _, want := range required {
			if strings.EqualFold(base, want) {
				name = want
				break
			}
		}
		if name == "" || zf.FileInfo().IsDir() {
			continue
		}
		rc, err := zf.Open()
		if err != nil {
			continue
		}
		dst := filepath.Join(stage, name)
		out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0755)
		if err != nil {
			rc.Close()
			return "", err
		}
		_, copyErr := io.Copy(out, rc)
		closeErr := out.Close()
		rc.Close()
		if err := errors.Join(copyErr, closeErr); err != nil {
			return "", err
		}
		found[name] = true
	}
	for _, name := range required {
		if !found[name] {
			return "", fmt.Errorf("missing %s in EasyTier release", name)
		}
	}
	for _, name := range required {
		if err := os.Rename(filepath.Join(stage, name), filepath.Join(binDir, name)); err != nil {
			return "", fmt.Errorf("install %s (stop the running sidecar before updating): %w", name, err)
		}
	}
	return binDir, nil
}
