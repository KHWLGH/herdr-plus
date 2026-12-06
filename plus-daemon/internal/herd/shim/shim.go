package shim

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha1"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/herd/identity"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/herd/peercenter"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/proc"
)

type IntentKind string

const (
	IntentEchoOK    IntentKind = "ECHO_OK"
	IntentProbe     IntentKind = "PROBE"
	IntentConnect   IntentKind = "CONNECT"
	IntentForbidden IntentKind = "FORBIDDEN"
)

type ParsedIntent struct {
	Kind        IntentKind
	ConnectArgs []string // Whitelisted args passed to `herdr-core connect`
	WantUname   bool
}

var (
	safeSessionRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,64}$`)
	sessionArgRe  = regexp.MustCompile(`--session(?:=|\s+)['"]?([A-Za-z0-9._-]{1,64})['"]?`)
)

// ParseRemoteIntent strictly classifies `herdr-core`'s trailing `--via` command into
// whitelisted intents without ever invoking `sh -c`, `cmd /c`, or `powershell`.
func ParseRemoteIntent(rawCmd string) ParsedIntent {
	cmd := strings.TrimSpace(rawCmd)
	if cmd == "" {
		return ParsedIntent{Kind: IntentConnect, ConnectArgs: []string{"connect"}}
	}

	unquoted := strings.Trim(cmd, "'\"")
	if unquoted == "echo ok" || strings.HasSuffix(unquoted, "echo ok") && len(unquoted) <= 24 {
		return ParsedIntent{Kind: IntentEchoOK}
	}

	// Reject shell metacharacters outside known herdr-core wrapper idioms
	lower := strings.ToLower(cmd)
	mentionsCore := strings.Contains(lower, "herdr-core") || strings.HasPrefix(lower, "hc ") || lower == "hc" || strings.Contains(lower, "/hc ")

	// Detect `herdr-core connect` / `exec "$p" connect` (captured from real `hc machine add --via`)
	if mentionsCore && (strings.Contains(lower, " connect") || strings.HasSuffix(lower, "\"connect\"") || strings.HasSuffix(lower, "'connect'")) {
		// Ensure no arbitrary command chaining was smuggled after `connect`
		idx := strings.LastIndex(lower, "connect")
		tail := strings.TrimSpace(cmd[idx+len("connect"):])
		tail = strings.TrimRight(tail, "'\"")
		tail = strings.TrimSpace(tail)
		if strings.ContainsAny(tail, ";|&`$><\n\r") {
			return ParsedIntent{Kind: IntentForbidden}
		}

		args := []string{"connect"}
		if strings.Contains(tail, "--json") {
			args = append(args, "--json")
		}
		if m := sessionArgRe.FindStringSubmatch(tail); len(m) == 2 && safeSessionRe.MatchString(m[1]) {
			args = append(args, "--session", m[1])
		} else if tail != "" && tail != "--json" {
			// Any unrecognized trailing argument is rejected
			cleaned := sessionArgRe.ReplaceAllString(tail, "")
			cleaned = strings.ReplaceAll(cleaned, "--json", "")
			if strings.TrimSpace(cleaned) != "" {
				return ParsedIntent{Kind: IntentForbidden}
			}
		}
		return ParsedIntent{Kind: IntentConnect, ConnectArgs: args}
	}

	// Detect version / binary availability probe (`herdr-core --version`, `uname`, `command -v herdr-core`)
	if (mentionsCore && (strings.Contains(lower, "--version") || strings.Contains(lower, "-v") || strings.Contains(lower, "command -v"))) ||
		unquoted == "uname" {
		if strings.Contains(lower, "rm ") || strings.Contains(lower, "curl ") || strings.Contains(lower, "wget ") || strings.Contains(lower, "powershell") {
			return ParsedIntent{Kind: IntentForbidden}
		}
		return ParsedIntent{
			Kind:      IntentProbe,
			WantUname: strings.Contains(lower, "uname"),
		}
	}

	return ParsedIntent{Kind: IntentForbidden}
}

func exeSuffix(base string) string {
	if runtime.GOOS == "windows" {
		return base + ".exe"
	}
	return base
}

// FindHerdrBinary locates a trusted `herdr-core` or `hc` executable on the host.
func FindHerdrBinary(base string) string {
	name := exeSuffix(base)
	var dirs []string
	if h, err := os.UserHomeDir(); err == nil {
		dirs = append(dirs,
			filepath.Join(h, ".herdr", "bin"),
			filepath.Join(h, ".local", "bin"),
		)
	}
	if la := os.Getenv("LOCALAPPDATA"); la != "" {
		dirs = append(dirs,
			filepath.Join(la, "Programs", "herdr-core"),
			filepath.Join(la, "herdr"),
			filepath.Join(la, "herdr", "bin"),
		)
	}
	if runtime.GOOS != "windows" {
		dirs = append(dirs, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin")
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

// HelloRequest is sent to `POST /api/herd/hello` over `127.0.0.1:<slot_port>`.
type HelloRequest struct {
	Cert      identity.NodeCert     `json:"cert"`
	Timestamp int64                 `json:"ts"`
	Challenge string                `json:"challenge"`
	Sig       string                `json:"sig"`
	CRL       []identity.RevokeCert `json:"crl,omitempty"`
}

func (r HelloRequest) signingPayload() []byte {
	return []byte(fmt.Sprintf("hp-hello-req/v1|%s|%d|%s", r.Cert.NodeID, r.Timestamp, r.Challenge))
}

// HelloMeta is returned by `/api/herd/hello` after mutual Ed25519 verification.
type HelloMeta struct {
	Cert           identity.NodeCert     `json:"cert"`
	Timestamp      int64                 `json:"ts"`
	Challenge      string                `json:"challenge"`
	ServerNonce    string                `json:"server_nonce"`
	OSPlatform     string                `json:"os_platform"`
	HCVersion      string                `json:"hc_version"`
	HCReady        bool                  `json:"hc_ready"`
	MountPolicy    string                `json:"mount_policy"`
	SuggestedAlias string                `json:"suggested_alias"`
	VIPBump        int                   `json:"vip_bump"`
	Sig            string                `json:"sig"`
	CRL            []identity.RevokeCert `json:"crl,omitempty"`
}

func (m HelloMeta) signingPayload() []byte {
	return []byte(fmt.Sprintf("hp-hello-resp/v1|%s|%d|%s|%s|%s|%s|%t|%s|%s",
		m.Cert.NodeID, m.Timestamp, m.Challenge, m.ServerNonce,
		m.OSPlatform, m.HCVersion, m.HCReady, m.MountPolicy, m.SuggestedAlias))
}

// DialEnvelope is the single-line handshake sent by `plus-daemon dial` on `:17501`.
type DialEnvelope struct {
	Proto  string            `json:"proto"`
	Cert   identity.NodeCert `json:"cert"`
	Ts     int64             `json:"ts"`
	Nonce  string            `json:"nonce"`
	RawCmd string            `json:"raw_cmd"`
	Sig    string            `json:"sig"`
}

func (d DialEnvelope) signingPayload() []byte {
	return []byte(fmt.Sprintf("hp-dial/v1|%s|%d|%s|%s", d.Cert.NodeID, d.Ts, d.Nonce, d.RawCmd))
}

type DialAck struct {
	OK       bool   `json:"ok"`
	Mode     string `json:"mode,omitempty"` // "stream" | "oneshot"
	Code     int    `json:"code,omitempty"`
	Error    string `json:"error,omitempty"`
	ExitCode int    `json:"exit_code,omitempty"`
	Stdout   string `json:"stdout,omitempty"`
	Stderr   string `json:"stderr,omitempty"`
}

type activeConn struct {
	nodeID string
	closer io.Closer
	isWS   bool
}

// Server multiplexes `hp-dial/v1` native binary streams and HTTP/WebSocket (`/api/herd/hello`, `/hc`)
// on a single port (`127.0.0.1:17501` by default, exposed into the EasyTier mesh via `--tcp-whitelist 17501`).
type Server struct {
	mu           sync.Mutex
	cfg          *identity.HerdConfig
	crl          *identity.RevocationStore
	hcCoreExe    string
	hcVersion    string
	listenAddr   string
	ln           net.Listener
	mobiles      map[string]mobileHeartbeat
	seenNonces   map[string]int64
	active       map[*activeConn]struct{}
	onCRLUpdated func(revokedIDs []string)
}

func NewServer(cfg *identity.HerdConfig, crl *identity.RevocationStore, listenAddr string, onCRLUpdated func([]string)) *Server {
	if listenAddr == "" {
		listenAddr = "127.0.0.1:17501"
	}
	coreExe := FindHerdrBinary("herdr-core")
	if coreExe == "" {
		coreExe = FindHerdrBinary("hc")
	}
	s := &Server{
		cfg:          cfg,
		crl:          crl,
		hcCoreExe:    coreExe,
		listenAddr:   listenAddr,
		mobiles:      make(map[string]mobileHeartbeat),
		seenNonces:   make(map[string]int64),
		active:       make(map[*activeConn]struct{}),
		onCRLUpdated: onCRLUpdated,
	}
	s.refreshHCVersion()
	return s
}

func (s *Server) refreshHCVersion() {
	if s.hcCoreExe == "" {
		s.hcCoreExe = FindHerdrBinary("herdr-core")
		if s.hcCoreExe == "" {
			s.hcCoreExe = FindHerdrBinary("hc")
		}
	}
	if s.hcCoreExe == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, s.hcCoreExe, "--version")
	proc.HideWindow(cmd)
	if out, err := cmd.Output(); err == nil {
		s.hcVersion = strings.TrimSpace(string(out))
	}
}

func (s *Server) Start() error {
	ln, err := net.Listen("tcp", s.listenAddr)
	if err != nil {
		return err
	}
	s.ln = ln
	go s.acceptLoop()
	return nil
}

func (s *Server) Addr() string {
	if s.ln != nil {
		return s.ln.Addr().String()
	}
	return s.listenAddr
}

func (s *Server) Stop() {
	if s.ln != nil {
		_ = s.ln.Close()
	}
	s.mu.Lock()
	for ac := range s.active {
		_ = ac.closer.Close()
		delete(s.active, ac)
	}
	s.mu.Unlock()
}

// DisconnectRevoked terminates any live streams or WebSockets belonging to a newly revoked node.
func (s *Server) DisconnectRevoked(nodeID string) {
	s.mu.Lock()
	var targets []*activeConn
	for ac := range s.active {
		if ac.nodeID == nodeID {
			targets = append(targets, ac)
			delete(s.active, ac)
		}
	}
	s.mu.Unlock()
	for _, ac := range targets {
		if ac.isWS {
			if wc, ok := ac.closer.(net.Conn); ok {
				writeWSCloseFrame(wc, 4401, "device revoked")
			}
		}
		_ = ac.closer.Close()
	}
}

func (s *Server) acceptLoop() {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/herd/hello", s.handleHelloHTTP)
	mux.HandleFunc("/hc", s.handleWebSocketHC)
	httpSrv := &http.Server{
		Handler:           mux,
		ReadHeaderTimeout: 5 * time.Second,
	}

	httpChan := make(chan net.Conn, 64)
	go func() {
		_ = httpSrv.Serve(&chanListener{ch: httpChan, addr: s.ln.Addr()})
	}()

	for {
		conn, err := s.ln.Accept()
		if err != nil {
			close(httpChan)
			return
		}
		if tc, ok := conn.(*net.TCPConn); ok {
			_ = tc.SetKeepAlive(true)
			_ = tc.SetKeepAlivePeriod(10 * time.Second)
		}
		go func(c net.Conn) {
			br := bufio.NewReaderSize(c, 8192)
			_ = c.SetReadDeadline(time.Now().Add(5 * time.Second))
			first, err := br.Peek(1)
			if err != nil {
				_ = c.Close()
				return
			}
			_ = c.SetReadDeadline(time.Time{})
			if first[0] == '{' {
				s.handleDialStream(c, br)
			} else {
				httpChan <- &bufferedConn{Conn: c, r: br}
			}
		}(conn)
	}
}

func (s *Server) checkReplayAndWindow(ts int64, nonce string) error {
	now := time.Now().Unix()
	if ts < now-60 || ts > now+60 {
		return errors.New("timestamp outside ±60s replay window")
	}
	if len(nonce) < 8 {
		return errors.New("nonce too short")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for k, exp := range s.seenNonces {
		if exp < now-120 {
			delete(s.seenNonces, k)
		}
	}
	if _, used := s.seenNonces[nonce]; used {
		return errors.New("replayed nonce")
	}
	s.seenNonces[nonce] = ts
	return nil
}

func (s *Server) handleHelloHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	var req HelloRequest
	if err := json.NewDecoder(io.LimitReader(r.Body, 64*1024)).Decode(&req); err != nil {
		http.Error(w, "bad json", http.StatusBadRequest)
		return
	}
	if err := s.checkReplayAndWindow(req.Timestamp, req.Challenge); err != nil {
		http.Error(w, err.Error(), http.StatusUnauthorized)
		return
	}
	if len(req.CRL) > 0 && s.crl != nil {
		added := s.crl.MergeVerified(req.CRL, s.cfg.HerdID, s.cfg.HerdRootPub)
		if len(added) > 0 && s.onCRLUpdated != nil {
			go s.onCRLUpdated(added)
		}
	}
	peerPub, err := identity.VerifyNodeCert(req.Cert, s.cfg.HerdID, s.cfg.HerdRootPub, s.crl)
	if err != nil {
		http.Error(w, "cert verify failed: "+err.Error(), http.StatusForbidden)
		return
	}
	sigBytes, err := hex.DecodeString(req.Sig)
	if err != nil || !ed25519.Verify(peerPub, req.signingPayload(), sigBytes) {
		http.Error(w, "challenge signature invalid", http.StatusForbidden)
		return
	}

	if req.Cert.Role == identity.RoleMobile {
		s.mu.Lock()
		s.mobiles[req.Cert.NodeID] = mobileHeartbeat{req.Cert, time.Now().Add(30 * time.Second)}
		s.mu.Unlock()
	}
	s.refreshHCVersion()
	serverNonceBytes := make([]byte, 12)
	_, _ = io.ReadFull(rand.Reader, serverNonceBytes)

	resp := HelloMeta{
		Cert:           s.cfg.Cert,
		Timestamp:      time.Now().Unix(),
		Challenge:      req.Challenge,
		ServerNonce:    hex.EncodeToString(serverNonceBytes),
		OSPlatform:     runtime.GOOS,
		HCVersion:      s.hcVersion,
		HCReady:        s.hcCoreExe != "",
		MountPolicy:    s.cfg.Cert.MountPolicy,
		SuggestedAlias: s.cfg.Cert.Alias,
		VIPBump:        s.cfg.VIPBump,
	}
	if s.crl != nil {
		resp.CRL = s.crl.List()
	}
	privBytes, err := hex.DecodeString(s.cfg.NodePriv)
	if err != nil || len(privBytes) != ed25519.PrivateKeySize {
		http.Error(w, "server key error", http.StatusInternalServerError)
		return
	}
	respSig := ed25519.Sign(ed25519.PrivateKey(privBytes), resp.signingPayload())
	resp.Sig = hex.EncodeToString(respSig)

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

type mobileHeartbeat struct {
	cert    identity.NodeCert
	expires time.Time
}

// Authenticated direct clients have no EasyTier route. Merge recent signed hellos
// with overlay observations without ever mounting a controller as a desktop.
func (s *Server) MobilePresence(mesh []peercenter.Candidate) []peercenter.Candidate {
	s.mu.Lock()
	defer s.mu.Unlock()
	byID := make(map[string]peercenter.Candidate)
	for _, p := range mesh {
		if s.crl == nil || !s.crl.IsRevoked(p.NodeID) {
			byID[p.NodeID] = p
		}
	}
	for id, p := range s.mobiles {
		if s.crl != nil && (s.crl.IsRevoked(id) || p.cert.Grant != nil && s.crl.IsRevoked(p.cert.Grant.GrantID)) {
			delete(byID, id)
			continue
		}
		if time.Now().After(p.expires) {
			delete(s.mobiles, id)
			continue
		}
		if _, ok := byID[id]; !ok {
			pub, _ := hex.DecodeString(p.cert.NodePub)
			byID[id] = peercenter.Candidate{NodeID: id, Role: identity.RoleMobile, Hostname: p.cert.Alias, VIP: identity.DeriveDeterministicVIP(p.cert.HerdID, pub, 0), LinkMode: "Direct"}
		}
	}
	out := make([]peercenter.Candidate, 0, len(byID))
	for _, p := range byID {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].NodeID < out[j].NodeID })
	return out
}

func (s *Server) handleDialStream(conn net.Conn, br *bufio.Reader) {
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(6 * time.Second))
	line, err := br.ReadBytes('\n')
	if err != nil {
		return
	}
	_ = conn.SetReadDeadline(time.Time{})

	writeAck := func(ack DialAck) {
		b, _ := json.Marshal(ack)
		b = append(b, '\n')
		_, _ = conn.Write(b)
	}

	var env DialEnvelope
	if err := json.Unmarshal(bytes.TrimSpace(line), &env); err != nil || env.Proto != "hp-dial/v1" {
		writeAck(DialAck{OK: false, Code: 4400, Error: "invalid hp-dial/v1 envelope"})
		return
	}
	if s.crl != nil && s.crl.IsRevoked(env.Cert.NodeID) {
		writeAck(DialAck{OK: false, Code: 4401, Error: "device revoked"})
		return
	}
	if err := s.checkReplayAndWindow(env.Ts, env.Nonce); err != nil {
		writeAck(DialAck{OK: false, Code: 4402, Error: err.Error()})
		return
	}
	peerPub, err := identity.VerifyNodeCert(env.Cert, s.cfg.HerdID, s.cfg.HerdRootPub, s.crl)
	if err != nil {
		writeAck(DialAck{OK: false, Code: 4401, Error: err.Error()})
		return
	}
	sigBytes, err := hex.DecodeString(env.Sig)
	if err != nil || !ed25519.Verify(peerPub, env.signingPayload(), sigBytes) {
		writeAck(DialAck{OK: false, Code: 4401, Error: "invalid dial signature"})
		return
	}
	if s.cfg.Cert.MountPolicy == identity.PolicyControllerOnly {
		writeAck(DialAck{OK: false, Code: 4403, Error: "target node has mount_policy=controller-only"})
		return
	}

	intent := ParseRemoteIntent(env.RawCmd)
	switch intent.Kind {
	case IntentEchoOK:
		writeAck(DialAck{OK: true, Mode: "oneshot", ExitCode: 0, Stdout: "ok\n"})
		return

	case IntentProbe:
		s.refreshHCVersion()
		if s.hcCoreExe == "" {
			writeAck(DialAck{OK: true, Mode: "oneshot", ExitCode: 127, Stderr: "herdr-core is not installed here\n"})
			return
		}
		var outBuf strings.Builder
		if intent.WantUname {
			switch runtime.GOOS {
			case "darwin":
				outBuf.WriteString("Darwin\n")
			case "windows":
				outBuf.WriteString("Windows_NT\n")
			default:
				outBuf.WriteString("Linux\n")
			}
			outBuf.WriteString(s.hcCoreExe + "\n")
		} else {
			ver := s.hcVersion
			if ver == "" {
				ver = "herdr-core"
			}
			outBuf.WriteString(ver + "\n")
		}
		writeAck(DialAck{OK: true, Mode: "oneshot", ExitCode: 0, Stdout: outBuf.String()})
		return

	case IntentConnect:
		s.refreshHCVersion()
		if s.hcCoreExe == "" {
			writeAck(DialAck{OK: false, Code: 4404, Error: "herdr-core binary not found on remote host"})
			return
		}
		cmd := exec.Command(s.hcCoreExe, intent.ConnectArgs...)
		proc.HideWindow(cmd)
		stdinPipe, err := cmd.StdinPipe()
		if err != nil {
			writeAck(DialAck{OK: false, Code: 4500, Error: err.Error()})
			return
		}
		stdoutPipe, err := cmd.StdoutPipe()
		if err != nil {
			writeAck(DialAck{OK: false, Code: 4500, Error: err.Error()})
			return
		}
		if err := cmd.Start(); err != nil {
			writeAck(DialAck{OK: false, Code: 4500, Error: err.Error()})
			return
		}

		ac := &activeConn{nodeID: env.Cert.NodeID, closer: conn, isWS: false}
		s.mu.Lock()
		s.active[ac] = struct{}{}
		s.mu.Unlock()
		defer func() {
			s.mu.Lock()
			delete(s.active, ac)
			s.mu.Unlock()
			if cmd.Process != nil {
				_ = cmd.Process.Kill()
			}
			_ = cmd.Wait()
		}()

		writeAck(DialAck{OK: true, Mode: "stream"})

		done := make(chan struct{}, 2)
		go func() {
			buf := make([]byte, 64*1024)
			_, _ = io.CopyBuffer(stdinPipe, br, buf)
			_ = stdinPipe.Close()
			done <- struct{}{}
		}()
		go func() {
			buf := make([]byte, 64*1024)
			_, _ = io.CopyBuffer(conn, stdoutPipe, buf)
			if tc, ok := conn.(*net.TCPConn); ok {
				_ = tc.CloseWrite()
			}
			done <- struct{}{}
		}()
		<-done
		return

	default:
		writeAck(DialAck{OK: false, Code: 4403, Error: "4403 Forbidden: command not in herdr-core protocol whitelist"})
	}
}

// handleWebSocketHC implements RFC 6455 WebSocket framing for Android `herdr-anywhere` mobile clients.
func (s *Server) handleWebSocketHC(w http.ResponseWriter, r *http.Request) {
	nodeID := r.URL.Query().Get("node_id")
	if nodeID != "" && s.crl != nil && s.crl.IsRevoked(nodeID) {
		http.Error(w, "device revoked", http.StatusUnauthorized)
		return
	}
	// Require signed cert header or query param
	certB64 := r.Header.Get("X-Herd-Cert")
	if certB64 == "" {
		certB64 = r.URL.Query().Get("cert")
	}
	sigHex := r.Header.Get("X-Herd-Sig")
	if sigHex == "" {
		sigHex = r.URL.Query().Get("sig")
	}
	tsStr := r.Header.Get("X-Herd-Ts")
	if tsStr == "" {
		tsStr = r.URL.Query().Get("ts")
	}
	if certB64 == "" || sigHex == "" || tsStr == "" {
		http.Error(w, "missing herd auth headers", http.StatusUnauthorized)
		return
	}
	certBytes, err := base64.RawURLEncoding.DecodeString(certB64)
	if err != nil {
		http.Error(w, "invalid cert encoding", http.StatusBadRequest)
		return
	}
	var cert identity.NodeCert
	if err := json.Unmarshal(certBytes, &cert); err != nil {
		http.Error(w, "invalid cert json", http.StatusBadRequest)
		return
	}
	peerPub, err := identity.VerifyNodeCert(cert, s.cfg.HerdID, s.cfg.HerdRootPub, s.crl)
	if err != nil {
		http.Error(w, err.Error(), http.StatusForbidden)
		return
	}
	sigBytes, err := hex.DecodeString(sigHex)
	authMsg := []byte("hp-ws/v1|" + cert.NodeID + "|" + tsStr)
	if err != nil || !ed25519.Verify(peerPub, authMsg, sigBytes) {
		http.Error(w, "invalid ws signature", http.StatusForbidden)
		return
	}

	wsKey := r.Header.Get("Sec-WebSocket-Key")
	if wsKey == "" {
		http.Error(w, "missing Sec-WebSocket-Key", http.StatusBadRequest)
		return
	}
	hj, ok := w.(http.Hijacker)
	if !ok {
		http.Error(w, "hijack unsupported", http.StatusInternalServerError)
		return
	}
	s.refreshHCVersion()
	if s.hcCoreExe == "" {
		http.Error(w, "herdr-core missing", http.StatusServiceUnavailable)
		return
	}

	conn, rw, err := hj.Hijack()
	if err != nil {
		return
	}
	acceptHash := sha1.Sum([]byte(wsKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"))
	acceptVal := base64.StdEncoding.EncodeToString(acceptHash[:])
	_, _ = rw.WriteString("HTTP/1.1 101 Switching Protocols\r\n" +
		"Upgrade: websocket\r\n" +
		"Connection: Upgrade\r\n" +
		"Sec-WebSocket-Accept: " + acceptVal + "\r\n\r\n")
	_ = rw.Flush()

	ac := &activeConn{nodeID: cert.NodeID, closer: conn, isWS: true}
	s.mu.Lock()
	s.active[ac] = struct{}{}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.active, ac)
		s.mu.Unlock()
		_ = conn.Close()
	}()

	cmd := exec.Command(s.hcCoreExe, "connect")
	proc.HideWindow(cmd)
	stdinPipe, err := cmd.StdinPipe()
	if err != nil {
		return
	}
	stdoutPipe, err := cmd.StdoutPipe()
	if err != nil {
		return
	}
	if err := cmd.Start(); err != nil {
		return
	}
	defer func() {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
		_ = cmd.Wait()
	}()

	done := make(chan struct{}, 2)
	go func() {
		defer func() { _ = stdinPipe.Close(); done <- struct{}{} }()
		for {
			op, payload, err := readWSFrame(rw.Reader)
			if err != nil || op == 0x8 {
				return
			}
			if op == 0x9 {
				writeWSFrame(conn, 0xA, payload)
				continue
			}
			if op == 0x1 || op == 0x2 {
				if _, err := stdinPipe.Write(payload); err != nil {
					return
				}
			}
		}
	}()
	go func() {
		defer func() { done <- struct{}{} }()
		buf := make([]byte, 32*1024)
		for {
			n, err := stdoutPipe.Read(buf)
			if n > 0 {
				if werr := writeWSFrame(conn, 0x2, buf[:n]); werr != nil {
					return
				}
			}
			if err != nil {
				return
			}
		}
	}()
	<-done
}

func readWSFrame(r io.Reader) (opcode byte, payload []byte, err error) {
	var hdr [2]byte
	if _, err = io.ReadFull(r, hdr[:]); err != nil {
		return 0, nil, err
	}
	opcode = hdr[0] & 0x0F
	masked := (hdr[1] & 0x80) != 0
	length := uint64(hdr[1] & 0x7F)
	switch length {
	case 126:
		var ext [2]byte
		if _, err = io.ReadFull(r, ext[:]); err != nil {
			return 0, nil, err
		}
		length = uint64(binary.BigEndian.Uint16(ext[:]))
	case 127:
		var ext [8]byte
		if _, err = io.ReadFull(r, ext[:]); err != nil {
			return 0, nil, err
		}
		length = binary.BigEndian.Uint64(ext[:])
	}
	if length > 16*1024*1024 {
		return 0, nil, errors.New("ws frame too large")
	}
	var maskKey [4]byte
	if masked {
		if _, err = io.ReadFull(r, maskKey[:]); err != nil {
			return 0, nil, err
		}
	}
	payload = make([]byte, length)
	if _, err = io.ReadFull(r, payload); err != nil {
		return 0, nil, err
	}
	if masked {
		for i := range payload {
			payload[i] ^= maskKey[i%4]
		}
	}
	return opcode, payload, nil
}

func writeWSFrame(w io.Writer, opcode byte, payload []byte) error {
	// Control replies and core output may write concurrently. Give net.Conn one
	// complete frame per Write so a pong cannot split a data header and payload.
	hdr := make([]byte, 0, 10+len(payload))
	hdr = append(hdr, 0x80|(opcode&0x0F))
	n := len(payload)
	switch {
	case n < 126:
		hdr = append(hdr, byte(n))
	case n <= 65535:
		hdr = append(hdr, 126, byte(n>>8), byte(n))
	default:
		var ext [8]byte
		binary.BigEndian.PutUint64(ext[:], uint64(n))
		hdr = append(hdr, 127)
		hdr = append(hdr, ext[:]...)
	}
	frame := append(hdr, payload...)
	written, err := w.Write(frame)
	if err == nil && written != len(frame) {
		return io.ErrShortWrite
	}
	return err
}

func writeWSCloseFrame(w io.Writer, code uint16, reason string) {
	buf := make([]byte, 2+len(reason))
	binary.BigEndian.PutUint16(buf[:2], code)
	copy(buf[2:], []byte(reason))
	_ = writeWSFrame(w, 0x8, buf)
}

// ProbeClient performs the Stage-3 mutual Ed25519 `/api/herd/hello` probe on `127.0.0.1:<slotPort>`.
type ProbeClient struct {
	cfg        *identity.HerdConfig
	crl        *identity.RevocationStore
	httpClient *http.Client
	onCRL      func([]string)
}

func NewProbeClient(cfg *identity.HerdConfig, crl *identity.RevocationStore, onCRL func([]string)) *ProbeClient {
	return &ProbeClient{
		cfg: cfg,
		crl: crl,
		httpClient: &http.Client{
			Timeout: 2500 * time.Millisecond,
		},
		onCRL: onCRL,
	}
}

func (p *ProbeClient) HelloAndVerify(ctx context.Context, slotPort int, expectedNodeID string) (*HelloMeta, error) {
	privBytes, err := hex.DecodeString(p.cfg.NodePriv)
	if err != nil || len(privBytes) != ed25519.PrivateKeySize {
		return nil, errors.New("invalid local NodePriv")
	}
	chalBytes := make([]byte, 16)
	_, _ = io.ReadFull(rand.Reader, chalBytes)

	reqPayload := HelloRequest{
		Cert:      p.cfg.Cert,
		Timestamp: time.Now().Unix(),
		Challenge: hex.EncodeToString(chalBytes),
	}
	if p.crl != nil {
		reqPayload.CRL = p.crl.List()
	}
	reqSig := ed25519.Sign(ed25519.PrivateKey(privBytes), reqPayload.signingPayload())
	reqPayload.Sig = hex.EncodeToString(reqSig)

	body, _ := json.Marshal(reqPayload)
	url := fmt.Sprintf("http://127.0.0.1:%d/api/herd/hello", slotPort)
	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	httpReq.Header.Set("Content-Type", "application/json")

	resp, err := p.httpClient.Do(httpReq)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return nil, fmt.Errorf("hello HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}

	var meta HelloMeta
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64*1024)).Decode(&meta); err != nil {
		return nil, err
	}
	if len(meta.CRL) > 0 && p.crl != nil {
		added := p.crl.MergeVerified(meta.CRL, p.cfg.HerdID, p.cfg.HerdRootPub)
		if len(added) > 0 && p.onCRL != nil {
			go p.onCRL(added)
		}
	}
	if expectedNodeID != "" && meta.Cert.NodeID != expectedNodeID {
		return nil, fmt.Errorf("node_id mismatch: expected %s, got %s", expectedNodeID, meta.Cert.NodeID)
	}
	if meta.Challenge != reqPayload.Challenge {
		return nil, errors.New("hello challenge echo mismatch")
	}
	peerPub, err := identity.VerifyNodeCert(meta.Cert, p.cfg.HerdID, p.cfg.HerdRootPub, p.crl)
	if err != nil {
		return nil, err
	}
	respSig, err := hex.DecodeString(meta.Sig)
	if err != nil || !ed25519.Verify(peerPub, meta.signingPayload(), respSig) {
		return nil, errors.New("hello response signature invalid")
	}
	if !meta.HCReady {
		return nil, errors.New("remote herdr-core is not installed or ready")
	}
	return &meta, nil
}

// PeerSlotRecord matches the subset of `peers.json` read by `plus-daemon dial <node_id>`.
type PeerSlotRecord struct {
	NodeID    string `json:"node_id"`
	LocalSlot int    `json:"local_slot"`
	State     string `json:"state"`
}

// DialNode implements `plus-daemon dial <node_id> [trailing_remote_cmd]`.
// Returns exit code 255 on network unreachability with zero stdout noise so `herdr-core`
// stays on its fast 0..30s `offline` backoff curve instead of entering `needs_login`.
func DialNode(ctx context.Context, stateDir, nodeID, rawCmd string, stdin io.Reader, stdout, stderr io.Writer) int {
	cfg, err := identity.LoadHerdConfig(stateDir)
	if err != nil {
		return 255
	}
	crl := identity.LoadRevocationStore(filepath.Join(stateDir, "crl.json"))
	if crl.IsRevoked(nodeID) {
		return 255
	}
	peersRaw, err := os.ReadFile(filepath.Join(stateDir, "peers.json"))
	if err != nil {
		return 255
	}
	var peersMap map[string]PeerSlotRecord
	if json.Unmarshal(peersRaw, &peersMap) != nil {
		// Also accept slice format
		var peersList []PeerSlotRecord
		if json.Unmarshal(peersRaw, &peersList) != nil {
			return 255
		}
		peersMap = make(map[string]PeerSlotRecord, len(peersList))
		for _, p := range peersList {
			peersMap[p.NodeID] = p
		}
	}
	rec, ok := peersMap[nodeID]
	if !ok || rec.LocalSlot <= 0 || rec.State == "REVOKED" {
		return 255
	}

	dialTimeout := 3500 * time.Millisecond
	if rec.State == "OFFLINE" {
		dialTimeout = 1200 * time.Millisecond
	}
	conn, err := net.DialTimeout("tcp", fmt.Sprintf("127.0.0.1:%d", rec.LocalSlot), dialTimeout)
	if err != nil {
		return 255
	}
	defer conn.Close()
	if tc, ok := conn.(*net.TCPConn); ok {
		_ = tc.SetKeepAlive(true)
		_ = tc.SetKeepAlivePeriod(10 * time.Second)
	}

	privBytes, err := hex.DecodeString(cfg.NodePriv)
	if err != nil || len(privBytes) != ed25519.PrivateKeySize {
		return 255
	}
	nonceBytes := make([]byte, 16)
	_, _ = io.ReadFull(rand.Reader, nonceBytes)
	env := DialEnvelope{
		Proto:  "hp-dial/v1",
		Cert:   cfg.Cert,
		Ts:     time.Now().Unix(),
		Nonce:  hex.EncodeToString(nonceBytes),
		RawCmd: rawCmd,
	}
	sig := ed25519.Sign(ed25519.PrivateKey(privBytes), env.signingPayload())
	env.Sig = hex.EncodeToString(sig)

	hdr, _ := json.Marshal(env)
	hdr = append(hdr, '\n')
	_ = conn.SetWriteDeadline(time.Now().Add(4 * time.Second))
	if _, err := conn.Write(hdr); err != nil {
		return 255
	}
	_ = conn.SetWriteDeadline(time.Time{})

	br := bufio.NewReaderSize(conn, 64*1024)
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	ackLine, err := br.ReadBytes('\n')
	if err != nil {
		return 255
	}
	_ = conn.SetReadDeadline(time.Time{})

	var ack DialAck
	if err := json.Unmarshal(bytes.TrimSpace(ackLine), &ack); err != nil {
		return 255
	}
	if !ack.OK {
		if ack.Error != "" && stderr != nil {
			_, _ = io.WriteString(stderr, ack.Error+"\n")
		}
		return 255
	}

	if ack.Mode == "oneshot" {
		if ack.Stdout != "" && stdout != nil {
			_, _ = io.WriteString(stdout, ack.Stdout)
		}
		if ack.Stderr != "" && stderr != nil {
			_, _ = io.WriteString(stderr, ack.Stderr)
		}
		return ack.ExitCode
	}

	// Stream mode: pure bidirectional 64 KiB pipe between stdin/stdout and remote `herdr-core connect`
	errCh := make(chan error, 2)
	go func() {
		buf := make([]byte, 64*1024)
		_, copyErr := io.CopyBuffer(conn, stdin, buf)
		if tc, ok := conn.(*net.TCPConn); ok {
			_ = tc.CloseWrite()
		}
		errCh <- copyErr
	}()
	go func() {
		buf := make([]byte, 64*1024)
		_, copyErr := io.CopyBuffer(stdout, br, buf)
		errCh <- copyErr
	}()

	select {
	case <-ctx.Done():
		_ = conn.Close()
		return 255
	case <-errCh:
		// Wait briefly for the opposite half-close to flush cleanly
		select {
		case <-errCh:
		case <-time.After(300 * time.Millisecond):
		}
		return 0
	}
}

type bufferedConn struct {
	net.Conn
	r *bufio.Reader
}

func (b *bufferedConn) Read(p []byte) (int, error) {
	return b.r.Read(p)
}

type chanListener struct {
	ch   <-chan net.Conn
	addr net.Addr
}

func (l *chanListener) Accept() (net.Conn, error) {
	c, ok := <-l.ch
	if !ok {
		return nil, net.ErrClosed
	}
	return c, nil
}

func (l *chanListener) Close() error   { return nil }
func (l *chanListener) Addr() net.Addr { return l.addr }
