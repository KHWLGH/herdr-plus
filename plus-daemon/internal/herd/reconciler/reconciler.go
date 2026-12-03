package reconciler

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/herd/identity"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/herd/peercenter"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/herd/shim"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/herd/sidecar"
	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/proc"
)

type PeerState string

const (
	StateDiscovered PeerState = "DISCOVERED"
	StateProbing    PeerState = "PROBING"
	StateMounting   PeerState = "MOUNTING"
	StateMounted    PeerState = "MOUNTED"
	StateDegraded   PeerState = "DEGRADED"
	StateOffline    PeerState = "OFFLINE"
	StateRevoked    PeerState = "REVOKED"
)

type ManagedPeer struct {
	NodeID       string    `json:"node_id"`
	Alias        string    `json:"alias"` // Registered machine name in hc: hp-<alias>
	RemoteAlias  string    `json:"remote_alias,omitempty"`
	Role         string    `json:"role"` // "desktop" | "mobile"
	OSPlatform   string    `json:"os_platform,omitempty"`
	HCVersion    string    `json:"hc_version,omitempty"`
	MountPolicy  string    `json:"mount_policy,omitempty"`
	VIP          string    `json:"vip"`
	DirectAddr   string    `json:"direct_addr,omitempty"`
	LocalSlot    int       `json:"local_slot"` // Fixed local loopback port 27501+
	State        PeerState `json:"state"`
	LinkMode     string    `json:"link_mode,omitempty"` // "LAN" | "P2P" | "Relay"
	LatencyMs    float64   `json:"lat_ms"`
	LossRate     float64   `json:"loss_rate"`
	TunnelProto  string    `json:"tunnel_proto,omitempty"`
	NATType      string    `json:"nat_type,omitempty"`
	MultiHop     bool      `json:"multi_hop,omitempty"`
	SeenStreak   int       `json:"-"`
	FailStreak   int       `json:"-"`
	RegisteredHC bool      `json:"registered_hc"`
	LastHealthy  time.Time `json:"last_healthy"`
	LastError    string    `json:"last_error,omitempty"`
}

// SidecarController abstracts EasyTier sidecar & loopback slot port-forwarding for testability.
type SidecarController interface {
	EnsureRunning(ctx context.Context) (restarted bool, err error)
	FetchMergedTopology(ctx context.Context) (peercenter.MergedSnapshot, error)
	EnsurePortForward(ctx context.Context, slotPort int, peerVIP string, directAddr string) error
	RemovePortForward(ctx context.Context, slotPort int) error
}

// HerdProbeClient abstracts Stage-3 `/api/herd/hello` Ed25519 mutual verification.
type HerdProbeClient interface {
	HelloAndVerify(ctx context.Context, slotPort int, expectedNodeID string) (*shim.HelloMeta, error)
}

// HCRunner abstracts invoking `hc machine add/ls/login/rm` so unit tests can mock `hc`.
type HCRunner interface {
	ListMachines(ctx context.Context) ([]HCMachineInfo, error)
	AddMachineVia(ctx context.Context, name, viaCmd string) error
	LoginMachine(ctx context.Context, name string) error
	RemoveMachine(ctx context.Context, name string) error
}

type HCMachineInfo struct {
	Name   string `json:"name"`
	Target string `json:"target"`
	Via    bool   `json:"via"`
	State  string `json:"state"`
	Status string `json:"status"`
}

type ExecHCRunner struct {
	HCExe string
}

func (e ExecHCRunner) hcPath() string {
	if e.HCExe != "" {
		return e.HCExe
	}
	return shim.FindHerdrBinary("hc")
}

func (e ExecHCRunner) ListMachines(ctx context.Context) ([]HCMachineInfo, error) {
	exe := e.hcPath()
	if exe == "" {
		return nil, fmt.Errorf("hc binary not found")
	}
	cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, exe, "machine", "ls", "--json")
	proc.HideWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return nil, err
	}
	// `hc machine ls --json` returns either `{"machines":[...]}` or `[...]`
	var wrapped struct {
		Machines []HCMachineInfo `json:"machines"`
	}
	if json.Unmarshal(out, &wrapped) == nil && wrapped.Machines != nil {
		return wrapped.Machines, nil
	}
	var flat []HCMachineInfo
	if err := json.Unmarshal(out, &flat); err != nil {
		return nil, err
	}
	return flat, nil
}

func (e ExecHCRunner) AddMachineVia(ctx context.Context, name, viaCmd string) error {
	exe := e.hcPath()
	if exe == "" {
		return fmt.Errorf("hc binary not found")
	}
	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, exe, "machine", "add", "--json", "--via", viaCmd, "--name", name)
	proc.HideWindow(cmd)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("hc machine add %s failed: %w (%s)", name, err, strings.TrimSpace(string(out)))
	}
	return nil
}

func (e ExecHCRunner) LoginMachine(ctx context.Context, name string) error {
	exe := e.hcPath()
	if exe == "" {
		return fmt.Errorf("hc binary not found")
	}
	cctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, exe, "machine", "login", name)
	proc.HideWindow(cmd)
	return cmd.Run()
}

func (e ExecHCRunner) RemoveMachine(ctx context.Context, name string) error {
	exe := e.hcPath()
	if exe == "" {
		return fmt.Errorf("hc binary not found")
	}
	cctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, exe, "machine", "rm", name)
	proc.HideWindow(cmd)
	return cmd.Run()
}

// Reconciler implements the 6-state anti-flap hysteresis loop and idempotent `hc machine` orchestration.
type Reconciler struct {
	reconcileMu sync.Mutex // Serialize startup and ticks.
	effectsMu   sync.Mutex // Order forward and registration changes against revocation cleanup.
	mu          sync.Mutex // Protect peer state and persistence.

	stateDir          string
	cfg               *identity.HerdConfig
	daemonExe         string
	peers             map[string]*ManagedPeer
	mobilePeers       []peercenter.Candidate
	sidecar           SidecarController
	probeClient       HerdProbeClient
	hc                HCRunner
	crl               *identity.RevocationStore
	onRevokePeer      func(nodeID string)
	peersDirty        bool
	lastPersistedJSON []byte
}

func NewReconciler(
	stateDir string,
	cfg *identity.HerdConfig,
	daemonExe string,
	sc SidecarController,
	probe HerdProbeClient,
	hc HCRunner,
	crl *identity.RevocationStore,
	onRevokePeer func(nodeID string),
) *Reconciler {
	r := &Reconciler{
		stateDir:     stateDir,
		cfg:          cfg,
		daemonExe:    daemonExe,
		peers:        make(map[string]*ManagedPeer),
		sidecar:      sc,
		probeClient:  probe,
		hc:           hc,
		crl:          crl,
		onRevokePeer: onRevokePeer,
	}
	r.loadPersistedPeers()
	return r
}

func (r *Reconciler) peersFile() string {
	return filepath.Join(r.stateDir, "peers.json")
}

func (r *Reconciler) loadPersistedPeers() {
	b, err := os.ReadFile(r.peersFile())
	if err != nil {
		return
	}
	var saved map[string]*ManagedPeer
	if json.Unmarshal(b, &saved) == nil && saved != nil {
		r.peers = saved
		r.lastPersistedJSON = b
	}
}

func (r *Reconciler) persistPeersLocked() error {
	if r.stateDir == "" || !r.peersDirty {
		return nil
	}
	b, err := json.MarshalIndent(r.peers, "", "  ")
	if err != nil {
		return err
	}
	if bytes.Equal(b, r.lastPersistedJSON) {
		r.peersDirty = false
		return nil
	}
	if err := os.MkdirAll(r.stateDir, 0700); err != nil {
		return err
	}
	tmp := r.peersFile() + ".tmp"
	if err := os.WriteFile(tmp, b, 0600); err != nil {
		return err
	}
	if err := os.Rename(tmp, r.peersFile()); err != nil {
		return err
	}
	r.lastPersistedJSON = b
	r.peersDirty = false
	return nil
}

func (r *Reconciler) updatePeerLocked(p *ManagedPeer, next ManagedPeer) {
	previous := *p
	previous.SeenStreak, previous.FailStreak = next.SeenStreak, next.FailStreak
	r.peersDirty = r.peersDirty || previous != next
	*p = next
}

// StartupReconcile aligns `peers.json` with `hc machine ls --json` and restores local port forwards.
func (r *Reconciler) StartupReconcile(ctx context.Context) {
	r.reconcileMu.Lock()
	defer r.reconcileMu.Unlock()

	machines, err := r.hc.ListMachines(ctx)
	hcByName := make(map[string]HCMachineInfo)
	if err == nil {
		for _, m := range machines {
			hcByName[m.Name] = m
		}
	}

	var revoked, forwards []ManagedPeer
	r.mu.Lock()
	for nodeID, p := range r.peers {
		if p.State == StateRevoked {
			continue
		}
		if r.crl != nil && r.crl.IsRevoked(nodeID) {
			revoked = append(revoked, r.markRevokedPeerLocked(nodeID))
			continue
		}
		next := *p
		if next.Alias != "" {
			_, next.RegisteredHC = hcByName[next.Alias]
		}
		if next.State == StateMounted || next.State == StateMounting || next.State == StateProbing {
			next.State = StateDegraded
		}
		r.updatePeerLocked(p, next)
	}
	forwards = r.portForwardsLocked()
	r.mu.Unlock()

	for _, p := range revoked {
		r.removeRevokedPeer(ctx, p)
	}
	for _, p := range forwards {
		r.ensurePortForward(ctx, p)
	}
	r.mu.Lock()
	_ = r.persistPeersLocked()
	r.mu.Unlock()
}

// IsSteady returns true when all known non-revoked peers are stably MOUNTED or OFFLINE,
// allowing the outer ticker to relax from 2s active polling to 5s steady-state polling.
func (r *Reconciler) IsSteady() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, p := range r.peers {
		if p.State == StateDiscovered || p.State == StateProbing || p.State == StateMounting || p.State == StateDegraded {
			return false
		}
	}
	return true
}

func (r *Reconciler) SnapshotPeers() (desktop []ManagedPeer, mobile []peercenter.Candidate) {
	r.mu.Lock()
	for _, p := range r.peers {
		desktop = append(desktop, *p)
	}
	mobile = append([]peercenter.Candidate(nil), r.mobilePeers...)
	r.mu.Unlock()
	sort.Slice(desktop, func(i, j int) bool { return desktop[i].NodeID < desktop[j].NodeID })
	return
}

// HandleExternalCRL immediately purges newly revoked nodes discovered via `:17501` gossip.
func (r *Reconciler) HandleExternalCRL(ctx context.Context, nodeIDs []string) {
	revoked := make([]ManagedPeer, 0, len(nodeIDs))
	r.mu.Lock()
	for _, id := range nodeIDs {
		revoked = append(revoked, r.markRevokedPeerLocked(id))
	}
	r.mu.Unlock()
	for _, p := range revoked {
		r.removeRevokedPeer(ctx, p)
	}
	r.mu.Lock()
	_ = r.persistPeersLocked()
	r.mu.Unlock()
}

// ReconcileTick runs every 2s..5s to synchronize PeerCenter topology, probe health, and hc machines.
func (r *Reconciler) ReconcileTick(ctx context.Context) error {
	r.reconcileMu.Lock()
	defer r.reconcileMu.Unlock()

	restarted, sidecarErr := r.sidecar.EnsureRunning(ctx)
	if restarted {
		r.mu.Lock()
		forwards := r.portForwardsLocked()
		r.mu.Unlock()
		for _, p := range forwards {
			r.ensurePortForward(ctx, p)
		}
	}

	snapshot, err := r.sidecar.FetchMergedTopology(ctx)
	if err != nil {
		return err
	}

	var revoked, online []ManagedPeer
	r.mu.Lock()
	r.mobilePeers = append(r.mobilePeers[:0], snapshot.MobilePeers...)

	seenNow := make(map[string]bool, len(snapshot.DesktopCandidates))
	for _, cand := range snapshot.DesktopCandidates {
		if cand.NodeID == r.cfg.NodeID {
			continue
		}
		if r.crl != nil && r.crl.IsRevoked(cand.NodeID) {
			if _, known := r.peers[cand.NodeID]; !known {
				revoked = append(revoked, ManagedPeer{NodeID: cand.NodeID})
			}
			continue
		}
		// Stage-2 policy check: server-only hosts never initiate outbound `hc machine add`
		if r.cfg.Cert.MountPolicy == identity.PolicyServerOnly {
			continue
		}
		seenNow[cand.NodeID] = true
		p := r.updateCandidateLocked(cand)
		if p.State != StateRevoked {
			online = append(online, *p)
		}
	}

	// Down Hysteresis: degrade after 3 missed cycles (~6s), offline after 15 (~30s).
	// NEVER call `hc machine rm` on transient network loss!
	for nodeID, p := range r.peers {
		if p.State == StateRevoked {
			continue
		}
		if r.crl != nil && r.crl.IsRevoked(nodeID) {
			revoked = append(revoked, r.markRevokedPeerLocked(nodeID))
			continue
		}
		if seenNow[nodeID] {
			continue
		}
		next := *p
		next.SeenStreak = 0
		next.FailStreak++
		if next.FailStreak >= 15 {
			next.State = StateOffline
		} else if next.FailStreak >= 3 && next.State == StateMounted {
			next.State = StateDegraded
		}
		r.updatePeerLocked(p, next)
	}
	r.mu.Unlock()

	for _, p := range revoked {
		r.removeRevokedPeer(ctx, p)
	}
	for _, p := range online {
		// Require two consecutive sightings before probing a newly discovered peer.
		if r.ensurePortForward(ctx, p) && (p.State != StateDiscovered || p.SeenStreak >= 2) {
			r.advanceOnlinePeer(ctx, p)
		}
	}

	r.mu.Lock()
	_ = r.persistPeersLocked()
	r.mu.Unlock()
	return sidecarErr
}

func (r *Reconciler) portForwardsLocked() []ManagedPeer {
	var forwards []ManagedPeer
	for _, p := range r.peers {
		if p.State != StateRevoked && p.LocalSlot > 0 && (p.VIP != "" || p.DirectAddr != "") {
			forwards = append(forwards, *p)
		}
	}
	return forwards
}

func (r *Reconciler) ensurePortForward(ctx context.Context, p ManagedPeer) bool {
	r.effectsMu.Lock()
	defer r.effectsMu.Unlock()
	r.mu.Lock()
	active := r.peerActiveLocked(p.NodeID)
	r.mu.Unlock()
	if active {
		_ = r.sidecar.EnsurePortForward(ctx, p.LocalSlot, p.VIP, p.DirectAddr)
	}
	return active
}

func (r *Reconciler) peerActiveLocked(nodeID string) bool {
	p := r.peers[nodeID]
	return p != nil && p.State != StateRevoked && (r.crl == nil || !r.crl.IsRevoked(nodeID))
}

func (r *Reconciler) nextFreeSlotLocked() int {
	used := make(map[int]bool, len(r.peers))
	for _, p := range r.peers {
		if p.LocalSlot > 0 {
			used[p.LocalSlot] = true
		}
	}
	for port := sidecar.SlotPortBase; port <= sidecar.SlotPortMax; port++ {
		if !used[port] {
			return port
		}
	}
	return sidecar.SlotPortBase
}

func (r *Reconciler) updateCandidateLocked(cand peercenter.Candidate) *ManagedPeer {
	p, ok := r.peers[cand.NodeID]
	if !ok {
		p = &ManagedPeer{
			NodeID:    cand.NodeID,
			Role:      cand.Role,
			VIP:       cand.VIP,
			LocalSlot: r.nextFreeSlotLocked(),
			State:     StateDiscovered,
		}
		r.peers[cand.NodeID] = p
		r.peersDirty = true
	}
	if p.State != StateRevoked {
		next := *p
		next.VIP = cand.VIP
		next.DirectAddr = cand.DirectAddr
		next.LinkMode = cand.LinkMode
		next.LatencyMs = cand.LatencyMs
		next.LossRate = cand.LossRate
		next.TunnelProto = cand.TunnelProto
		next.NATType = cand.NATType
		next.MultiHop = cand.MultiHop
		next.SeenStreak++
		r.updatePeerLocked(p, next)
	}
	return p
}

func (r *Reconciler) advanceOnlinePeer(ctx context.Context, p ManagedPeer) {
	if p.State != StateMounted {
		p.State = StateProbing
	}

	pctx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
	meta, err := r.probeClient.HelloAndVerify(pctx, p.LocalSlot, p.NodeID)
	cancel()
	if err != nil {
		p.FailStreak++
		p.LastError = err.Error()
		if p.FailStreak >= 3 && p.RegisteredHC {
			p.State = StateDegraded
		} else if !p.RegisteredHC {
			p.State = StateProbing
		}
	} else {
		p.FailStreak = 0
		p.LastError = ""
		p.LastHealthy = time.Now()
		p.RemoteAlias = meta.SuggestedAlias
		p.OSPlatform = meta.OSPlatform
		p.HCVersion = meta.HCVersion
		p.MountPolicy = meta.MountPolicy
		if meta.MountPolicy != identity.PolicyControllerOnly {
			if !p.RegisteredHC {
				r.registerOnlinePeer(ctx, p)
				return
			}
			p.State = StateMounted
		}
	}
	r.applyPeerOutcome(p)
}

func (r *Reconciler) applyPeerOutcome(next ManagedPeer) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.peerActiveLocked(next.NodeID) {
		return false
	}
	p := r.peers[next.NodeID]
	wasOffline := p.State == StateOffline || p.State == StateDegraded
	r.updatePeerLocked(p, next)

	if wasOffline && next.State == StateMounted && next.Alias != "" {
		go r.BoostReconnectIfNeeded(next.Alias)
	}
	return true
}

// BuildViaArg strictly satisfies `herdr-core` Issue #128 / #304 cross-platform `--via` rules:
// - Windows: `CommandLineToArgvW` split (no shell), double-quoted `.exe` path.
// - Unix/macOS: `sh -c` evaluation, single-quoted binary path.
func (r *Reconciler) BuildViaArg(nodeID string) string {
	if runtime.GOOS == "windows" {
		return fmt.Sprintf(`"%s" dial %s`, r.daemonExe, nodeID)
	}
	escaped := strings.ReplaceAll(r.daemonExe, `'`, `'\''`)
	return fmt.Sprintf(`'%s' dial %s`, escaped, nodeID)
}

func (r *Reconciler) uniqueMachineNameLocked(rawAlias, nodeID string, existing []HCMachineInfo) string {
	base := "hp-" + identity.SanitizeAlias(rawAlias, nodeID)
	taken := func(candidate string) bool {
		for otherID, op := range r.peers {
			if otherID != nodeID && op.Alias == candidate {
				return true
			}
		}
		for _, m := range existing {
			if m.Name == candidate && !strings.Contains(m.Target, nodeID) {
				return true
			}
		}
		return false
	}
	if !taken(base) {
		return base
	}
	shortID := nodeID
	if len(shortID) > 4 {
		shortID = shortID[:4]
	}
	return fmt.Sprintf("%s-%s", base, shortID)
}

func (r *Reconciler) registerOnlinePeer(ctx context.Context, p ManagedPeer) {
	r.mu.Lock()
	active := r.peerActiveLocked(p.NodeID)
	r.mu.Unlock()
	if !active {
		return
	}

	existing, _ := r.hc.ListMachines(ctx)
	machineName := p.Alias
	// Check if already registered under `dial <nodeID>`
	alreadyRegistered := false
	for _, m := range existing {
		if m.Via && strings.Contains(m.Target, p.NodeID) {
			machineName = m.Name
			alreadyRegistered = true
			break
		}
	}
	r.effectsMu.Lock()
	defer r.effectsMu.Unlock()
	r.mu.Lock()
	active = r.peerActiveLocked(p.NodeID)
	if active && machineName == "" {
		machineName = r.uniqueMachineNameLocked(p.RemoteAlias, p.NodeID, existing)
	}
	r.mu.Unlock()
	if !active {
		return
	}
	if !alreadyRegistered {
		if err := r.hc.AddMachineVia(ctx, machineName, r.BuildViaArg(p.NodeID)); err != nil {
			p.LastError = err.Error()
			p.State = StateDegraded
			r.applyPeerOutcome(p)
			return
		}
	}
	p.Alias = machineName
	p.RegisteredHC = true
	p.State = StateMounted
	if !r.applyPeerOutcome(p) {
		// Revocation raced with registration and could not see this machine name.
		_ = r.hc.RemoveMachine(ctx, machineName)
	}
}

// BoostReconnectIfNeeded checks `hc machine ls --json` and calls `hc machine login` if stuck in backoff.
func (r *Reconciler) BoostReconnectIfNeeded(machineName string) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	machines, err := r.hc.ListMachines(ctx)
	if err != nil {
		return
	}
	for _, m := range machines {
		st := m.State
		if st == "" {
			st = m.Status
		}
		if m.Name == machineName && (st == "needs_login" || st == "offline" || st == "unreachable" || st == "asleep") {
			_ = r.hc.LoginMachine(ctx, machineName)
			return
		}
	}
}

// markRevokedPeerLocked is only called after a signed RevokeCert is verified.
func (r *Reconciler) markRevokedPeerLocked(nodeID string) ManagedPeer {
	p, ok := r.peers[nodeID]
	if !ok || p.State == StateRevoked {
		return ManagedPeer{NodeID: nodeID}
	}
	previous := *p
	p.RegisteredHC = false
	p.State = StateRevoked
	r.peersDirty = true
	return previous
}

func (r *Reconciler) removeRevokedPeer(ctx context.Context, p ManagedPeer) {
	if r.onRevokePeer != nil {
		r.onRevokePeer(p.NodeID)
	}
	if p.LocalSlot <= 0 && !p.RegisteredHC {
		return
	}
	r.effectsMu.Lock()
	defer r.effectsMu.Unlock()
	if p.LocalSlot > 0 {
		_ = r.sidecar.RemovePortForward(ctx, p.LocalSlot)
	}
	if p.RegisteredHC && p.Alias != "" {
		_ = r.hc.RemoveMachine(ctx, p.Alias)
	}
}
