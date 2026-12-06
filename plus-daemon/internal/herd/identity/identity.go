package identity

import (
	"bytes"
	"compress/flate"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	RoleDesktop = "desktop"
	RoleMobile  = "mobile"

	PolicyFullMesh       = "full-mesh"
	PolicyServerOnly     = "server-only"
	PolicyControllerOnly = "controller-only"
)

var DefaultBootstrapPeers = []string{"tcp://sh.akkio.cc:33355", "tcp://lax.akkio.cc:33355"}

func effectiveBootstrap(peers []string) []string {
	useDefaults := len(peers) == 0
	result := make([]string, 0, len(peers))
	seen := make(map[string]bool)
	add := func(peer string) {
		if !seen[peer] {
			result = append(result, peer)
			seen[peer] = true
		}
	}
	for _, peer := range peers {
		switch peer {
		case "tcp://public.easytier.top:11010", "tcp://public.easytier.cn:11010", "txt://srv.easytier.cn":
			useDefaults = true
		default:
			add(peer)
		}
	}
	if useDefaults {
		for _, peer := range DefaultBootstrapPeers {
			add(peer)
		}
	}
	return result
}

// EnrollGrant allows an invite token holder to sign a hardware-local NodeCert offline
// without exposing HerdRootPrivKey in the QR code, while remaining revocable by GrantID.
type EnrollGrant struct {
	GrantID   string `json:"gid"`
	HerdID    string `json:"hid"`
	EnrollPub string `json:"epub"`
	MaxRole   string `json:"role,omitempty"` // "" = any, or "desktop" / "mobile"
	IssuedAt  int64  `json:"iat"`
	ExpiresAt int64  `json:"exp"`
	RootSig   string `json:"sig"`
}

func (g EnrollGrant) signingPayload() []byte {
	return []byte(fmt.Sprintf("hp-enroll/v1|%s|%s|%s|%s|%d|%d",
		g.GrantID, g.HerdID, g.EnrollPub, g.MaxRole, g.IssuedAt, g.ExpiresAt))
}

// NodeCert is a signed node identity & role certificate within a Herd.
type NodeCert struct {
	NodeID      string       `json:"node_id"`
	HerdID      string       `json:"herd_id"`
	NodePub     string       `json:"node_pub"`
	Alias       string       `json:"alias"`
	Role        string       `json:"role"`         // "desktop" | "mobile"
	MountPolicy string       `json:"mount_policy"` // "full-mesh" | "server-only" | "controller-only"
	IssuedAt    int64        `json:"issued_at"`
	Grant       *EnrollGrant `json:"grant,omitempty"` // nil if directly signed by HerdRootKey
	Sig         string       `json:"sig"`
}

func (c NodeCert) signingPayload() []byte {
	grantID := "root"
	if c.Grant != nil {
		grantID = c.Grant.GrantID
	}
	return []byte(fmt.Sprintf("hp-cert/v1|%s|%s|%s|%s|%s|%s|%d|%s",
		c.NodeID, c.HerdID, c.NodePub, c.Alias, c.Role, c.MountPolicy, c.IssuedAt, grantID))
}

// RevokeCert is signed by HerdRootKey and propagated across all nodes via :17501 gossip.
type RevokeCert struct {
	TargetID  string `json:"target_id"` // NodeID (8 hex) or GrantID
	HerdID    string `json:"herd_id"`
	Reason    string `json:"reason,omitempty"`
	RevokedAt int64  `json:"revoked_at"`
	RootSig   string `json:"root_sig"`
}

func (r RevokeCert) signingPayload() []byte {
	return []byte(fmt.Sprintf("hp-revoke/v1|%s|%s|%s|%d",
		r.TargetID, r.HerdID, r.Reason, r.RevokedAt))
}

// HerdConfig persists a local node's Herd membership and cryptographic keys in herd.json.
type HerdConfig struct {
	Version        int               `json:"version"`
	HerdID         string            `json:"herd_id"`
	HerdRootPub    string            `json:"herd_root_pub"`
	HerdRootPriv   string            `json:"herd_root_priv,omitempty"` // Present on Herd owner node(s)
	HerdSecret     string            `json:"herd_secret"`              // Hex-encoded 32-byte entropy
	NetworkName    string            `json:"network_name"`             // "hp-" + hex(herd_id[:6])
	NetworkSecret  string            `json:"network_secret"`
	NodeID         string            `json:"node_id"`
	NodePub        string            `json:"node_pub"`
	NodePriv       string            `json:"node_priv"`
	VIP            string            `json:"vip"`
	VIPBump        int               `json:"vip_bump"`
	Hostname       string            `json:"hostname"`
	Cert           NodeCert          `json:"cert"`
	BootstrapPeers []string          `json:"bootstrap_peers"`
	StaticPeers    map[string]string `json:"static_peers,omitempty"` // Optional node_id -> host:port direct overrides
	CreatedAt      int64             `json:"created_at"`
}

// InvitePayload is compressed + Base64URL-encoded into `herdr-plus://join?v=1&t=...`.
type InvitePayload struct {
	V         int         `json:"v"`
	RootPub   string      `json:"rp"`
	Secret    string      `json:"hs"`
	EnrollSec string      `json:"es"` // 32-byte Ed25519 seed for EnrollGrant
	Grant     EnrollGrant `json:"g"`
	Bootstrap []string    `json:"b,omitempty"`
}

// DeriveNetworkCredentials derives HerdID, EasyTier network_name and network_secret via HKDF-SHA256.
func DeriveNetworkCredentials(herdRootPub ed25519.PublicKey, herdSecret []byte) (herdIDHex, networkName, networkSecret string) {
	hidBytes := HKDFSHA256(herdSecret, herdRootPub, []byte("herdr-plus/herd-id/v1"), 16)
	netSecBytes := HKDFSHA256(herdSecret, herdRootPub, []byte("herdr-plus/easytier-secret/v1"), 24)
	herdIDHex = hex.EncodeToString(hidBytes)
	networkName = "hp-" + hex.EncodeToString(hidBytes[:6])
	networkSecret = base64.RawURLEncoding.EncodeToString(netSecBytes)
	return
}

// NodeIDFromPub computes the 8-hex-char fingerprint of a node's Ed25519 public key.
func NodeIDFromPub(pub ed25519.PublicKey) string {
	sum := Blake2b256(pub)
	return hex.EncodeToString(sum[:4])
}

// DeriveDeterministicVIP maps BLAKE2b(HerdID || NodePubKey) -> 10.144.<b0>.<b1>,
// avoiding reserved addresses (.0.0, .0.1, .255.255) and supporting collision bump.
func DeriveDeterministicVIP(herdIDHex string, nodePub ed25519.PublicKey, bump int) string {
	hidBytes, _ := hex.DecodeString(herdIDHex)
	buf := make([]byte, 0, len(hidBytes)+len(nodePub))
	buf = append(buf, hidBytes...)
	buf = append(buf, nodePub...)
	sum := Blake2b256(buf)

	val := (int(sum[0]) << 8) | int(sum[1])
	if bump > 0 {
		val = (val + bump) & 0xFFFF
	}
	for {
		b0 := (val >> 8) & 0xFF
		b1 := val & 0xFF
		if !(b0 == 0 && (b1 == 0 || b1 == 1)) && !(b0 == 255 && b1 == 255) {
			return fmt.Sprintf("10.144.%d.%d", b0, b1)
		}
		val = (val + 1) & 0xFFFF
	}
}

var unsafeAliasRe = regexp.MustCompile(`[^a-z0-9-]+`)

func SanitizeAlias(raw string, fallbackNodeID string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = strings.TrimPrefix(s, "hp-")
	s = unsafeAliasRe.ReplaceAllString(s, "-")
	s = strings.Trim(s, "-")
	if len(s) > 20 {
		s = strings.Trim(s[:20], "-")
	}
	if s == "" {
		if len(fallbackNodeID) >= 6 {
			return "node-" + fallbackNodeID[:6]
		}
		return "node"
	}
	return s
}

func NormalizePolicy(p string) string {
	switch strings.ToLower(strings.TrimSpace(p)) {
	case PolicyServerOnly:
		return PolicyServerOnly
	case PolicyControllerOnly:
		return PolicyControllerOnly
	default:
		return PolicyFullMesh
	}
}

// InitNewHerd generates a fresh Herd Root identity + local desktop NodeCert.
func InitNewHerd(alias, mountPolicy string, bootstrap []string) (*HerdConfig, error) {
	rootPub, rootPriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	herdSecret := make([]byte, 32)
	if _, err := io.ReadFull(rand.Reader, herdSecret); err != nil {
		return nil, err
	}
	nodePub, nodePriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}

	herdID, netName, netSecret := DeriveNetworkCredentials(rootPub, herdSecret)
	nodeID := NodeIDFromPub(nodePub)
	cleanAlias := SanitizeAlias(alias, nodeID)
	policy := NormalizePolicy(mountPolicy)
	now := time.Now().Unix()

	cert := NodeCert{
		NodeID:      nodeID,
		HerdID:      herdID,
		NodePub:     hex.EncodeToString(nodePub),
		Alias:       cleanAlias,
		Role:        RoleDesktop,
		MountPolicy: policy,
		IssuedAt:    now,
	}
	sig := ed25519.Sign(rootPriv, cert.signingPayload())
	cert.Sig = hex.EncodeToString(sig)

	vip := DeriveDeterministicVIP(herdID, nodePub, 0)
	bootstrap = effectiveBootstrap(bootstrap)

	return &HerdConfig{
		Version:        1,
		HerdID:         herdID,
		HerdRootPub:    hex.EncodeToString(rootPub),
		HerdRootPriv:   hex.EncodeToString(rootPriv),
		HerdSecret:     hex.EncodeToString(herdSecret),
		NetworkName:    netName,
		NetworkSecret:  netSecret,
		NodeID:         nodeID,
		NodePub:        hex.EncodeToString(nodePub),
		NodePriv:       hex.EncodeToString(nodePriv),
		VIP:            vip,
		VIPBump:        0,
		Hostname:       fmt.Sprintf("hp-%s-%s", RoleDesktop, nodeID),
		Cert:           cert,
		BootstrapPeers: bootstrap,
		CreatedAt:      now,
	}, nil
}

// CreateInviteURI mints an offline-verifiable One-Herd join URI (`herdr-plus://join?v=1&t=...`).
func CreateInviteURI(cfg *HerdConfig, maxRole string, ttl time.Duration) (string, error) {
	if cfg == nil || cfg.HerdRootPriv == "" {
		return "", errors.New("this device does not hold HerdRootPrivKey; generate invite on the root desktop node")
	}
	rootPrivBytes, err := hex.DecodeString(cfg.HerdRootPriv)
	if err != nil || len(rootPrivBytes) != ed25519.PrivateKeySize {
		return "", errors.New("invalid HerdRootPrivKey")
	}
	enrollSeed := make([]byte, ed25519.SeedSize)
	if _, err := io.ReadFull(rand.Reader, enrollSeed); err != nil {
		return "", err
	}
	enrollPriv := ed25519.NewKeyFromSeed(enrollSeed)
	enrollPub := enrollPriv.Public().(ed25519.PublicKey)
	grantSum := Blake2b256(enrollPub)
	grantID := "g-" + hex.EncodeToString(grantSum[:4])

	if ttl <= 0 {
		ttl = 7 * 24 * time.Hour
	}
	now := time.Now().Unix()
	grant := EnrollGrant{
		GrantID:   grantID,
		HerdID:    cfg.HerdID,
		EnrollPub: hex.EncodeToString(enrollPub),
		MaxRole:   maxRole,
		IssuedAt:  now,
		ExpiresAt: now + int64(ttl.Seconds()),
	}
	grantSig := ed25519.Sign(ed25519.PrivateKey(rootPrivBytes), grant.signingPayload())
	grant.RootSig = hex.EncodeToString(grantSig)

	payload := InvitePayload{
		V:         1,
		RootPub:   cfg.HerdRootPub,
		Secret:    cfg.HerdSecret,
		EnrollSec: hex.EncodeToString(enrollSeed),
		Grant:     grant,
		Bootstrap: inviteBootstrap(cfg.BootstrapPeers),
	}
	rawJSON, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	var compressed bytes.Buffer
	zw, err := flate.NewWriter(&compressed, flate.BestCompression)
	if err != nil {
		return "", err
	}
	if _, err := zw.Write(rawJSON); err != nil {
		return "", err
	}
	_ = zw.Close()

	token := base64.RawURLEncoding.EncodeToString(compressed.Bytes())
	return "herdr-plus://join?v=1&t=" + token, nil
}

// Include a few actual underlay addresses in the private invitation. Global IPv6
// can reach the desktop even when public seeds fail on another network.
func inviteBootstrap(configured []string) []string {
	seeds := append([]string(nil), configured...)
	seen := make(map[string]bool)
	for _, seed := range seeds {
		seen[seed] = true
	}
	added := map[bool]int{}
	addrs, _ := net.InterfaceAddrs()
	for _, addr := range addrs {
		netAddr, ok := addr.(*net.IPNet)
		if !ok || !netAddr.IP.IsGlobalUnicast() || len(seeds) >= 64 {
			continue
		}
		ip := netAddr.IP
		v4 := ip.To4()
		if v4 != nil && v4[0] == 10 && v4[1] == 144 {
			continue // The Herd VIP is not an underlay connector.
		}
		seed := "tcp://" + net.JoinHostPort(ip.String(), "11010")
		if !seen[seed] && added[v4 != nil] < 4 {
			seeds = append(seeds, seed)
			seen[seed] = true
			added[v4 != nil]++
		}
	}
	return seeds
}

// JoinFromInviteURI decodes an invite URI or raw token and issues a local NodeCert offline.
func JoinFromInviteURI(rawURI, alias, role, mountPolicy string) (*HerdConfig, error) {
	token := strings.TrimSpace(rawURI)
	if idx := strings.Index(token, "t="); idx >= 0 {
		token = token[idx+2:]
		if amp := strings.IndexByte(token, '&'); amp >= 0 {
			token = token[:amp]
		}
	}
	token = strings.TrimPrefix(token, "hp1:")
	compBytes, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil {
		return nil, fmt.Errorf("invalid invite token encoding: %w", err)
	}
	zr := flate.NewReader(bytes.NewReader(compBytes))
	defer zr.Close()
	rawJSON, err := io.ReadAll(io.LimitReader(zr, 64*1024))
	if err != nil {
		return nil, fmt.Errorf("corrupted invite token payload: %w", err)
	}
	var inv InvitePayload
	if err := json.Unmarshal(rawJSON, &inv); err != nil {
		return nil, fmt.Errorf("malformed invite JSON: %w", err)
	}

	rootPubBytes, err := hex.DecodeString(inv.RootPub)
	if err != nil || len(rootPubBytes) != ed25519.PublicKeySize {
		return nil, errors.New("invalid root public key in invite")
	}
	herdSecret, err := hex.DecodeString(inv.Secret)
	if err != nil || len(herdSecret) < 16 {
		return nil, errors.New("invalid herd secret in invite")
	}
	enrollSeed, err := hex.DecodeString(inv.EnrollSec)
	if err != nil || len(enrollSeed) != ed25519.SeedSize {
		return nil, errors.New("invalid enrollment seed in invite")
	}
	enrollPriv := ed25519.NewKeyFromSeed(enrollSeed)
	enrollPub := enrollPriv.Public().(ed25519.PublicKey)
	if hex.EncodeToString(enrollPub) != inv.Grant.EnrollPub {
		return nil, errors.New("enrollment key mismatch in invite")
	}

	now := time.Now().Unix()
	if inv.Grant.ExpiresAt > 0 && now > inv.Grant.ExpiresAt+300 {
		return nil, errors.New("invite token has expired")
	}
	grantSig, err := hex.DecodeString(inv.Grant.RootSig)
	if err != nil || !ed25519.Verify(ed25519.PublicKey(rootPubBytes), inv.Grant.signingPayload(), grantSig) {
		return nil, errors.New("invite root signature verification failed")
	}

	herdID, netName, netSecret := DeriveNetworkCredentials(ed25519.PublicKey(rootPubBytes), herdSecret)
	if inv.Grant.HerdID != herdID {
		return nil, errors.New("herd ID mismatch in invite")
	}

	if role != RoleMobile {
		role = RoleDesktop
	}
	if inv.Grant.MaxRole != "" && inv.Grant.MaxRole != role {
		return nil, fmt.Errorf("invite is restricted to role %q", inv.Grant.MaxRole)
	}

	nodePub, nodePriv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	nodeID := NodeIDFromPub(nodePub)
	cleanAlias := SanitizeAlias(alias, nodeID)
	policy := NormalizePolicy(mountPolicy)
	grantCopy := inv.Grant

	cert := NodeCert{
		NodeID:      nodeID,
		HerdID:      herdID,
		NodePub:     hex.EncodeToString(nodePub),
		Alias:       cleanAlias,
		Role:        role,
		MountPolicy: policy,
		IssuedAt:    now,
		Grant:       &grantCopy,
	}
	sig := ed25519.Sign(enrollPriv, cert.signingPayload())
	cert.Sig = hex.EncodeToString(sig)

	vip := DeriveDeterministicVIP(herdID, nodePub, 0)
	bootstrap := inv.Bootstrap
	bootstrap = effectiveBootstrap(bootstrap)

	return &HerdConfig{
		Version:        1,
		HerdID:         herdID,
		HerdRootPub:    inv.RootPub,
		HerdSecret:     inv.Secret,
		NetworkName:    netName,
		NetworkSecret:  netSecret,
		NodeID:         nodeID,
		NodePub:        hex.EncodeToString(nodePub),
		NodePriv:       hex.EncodeToString(nodePriv),
		VIP:            vip,
		VIPBump:        0,
		Hostname:       fmt.Sprintf("hp-%s-%s", role, nodeID),
		Cert:           cert,
		BootstrapPeers: bootstrap,
		CreatedAt:      now,
	}, nil
}

// VerifyNodeCert validates a peer's NodeCert against HerdRootPub and the local CRL.
func VerifyNodeCert(cert NodeCert, herdIDHex, herdRootPubHex string, crl *RevocationStore) (ed25519.PublicKey, error) {
	if cert.HerdID != herdIDHex {
		return nil, errors.New("herd_id mismatch")
	}
	rootPubBytes, err := hex.DecodeString(herdRootPubHex)
	if err != nil || len(rootPubBytes) != ed25519.PublicKeySize {
		return nil, errors.New("invalid herd root public key")
	}
	nodePubBytes, err := hex.DecodeString(cert.NodePub)
	if err != nil || len(nodePubBytes) != ed25519.PublicKeySize {
		return nil, errors.New("invalid node public key")
	}
	if NodeIDFromPub(ed25519.PublicKey(nodePubBytes)) != cert.NodeID {
		return nil, errors.New("node_id does not match node_pub fingerprint")
	}
	if crl != nil && crl.IsRevoked(cert.NodeID) {
		return nil, errors.New("node certificate is revoked")
	}

	sigBytes, err := hex.DecodeString(cert.Sig)
	if err != nil || len(sigBytes) != ed25519.SignatureSize {
		return nil, errors.New("malformed cert signature")
	}

	if cert.Grant == nil {
		if !ed25519.Verify(ed25519.PublicKey(rootPubBytes), cert.signingPayload(), sigBytes) {
			return nil, errors.New("root node cert signature invalid")
		}
		return ed25519.PublicKey(nodePubBytes), nil
	}

	g := cert.Grant
	if g.HerdID != herdIDHex {
		return nil, errors.New("grant herd_id mismatch")
	}
	if crl != nil && crl.IsRevoked(g.GrantID) {
		return nil, errors.New("enrollment grant is revoked")
	}
	if g.MaxRole != "" && g.MaxRole != cert.Role {
		return nil, errors.New("node role violates enrollment grant")
	}
	if g.ExpiresAt > 0 && cert.IssuedAt > g.ExpiresAt+300 {
		return nil, errors.New("cert issued after grant expiration")
	}
	grantSig, err := hex.DecodeString(g.RootSig)
	if err != nil || !ed25519.Verify(ed25519.PublicKey(rootPubBytes), g.signingPayload(), grantSig) {
		return nil, errors.New("grant root signature invalid")
	}
	enrollPubBytes, err := hex.DecodeString(g.EnrollPub)
	if err != nil || len(enrollPubBytes) != ed25519.PublicKeySize {
		return nil, errors.New("invalid grant enroll_pub")
	}
	if !ed25519.Verify(ed25519.PublicKey(enrollPubBytes), cert.signingPayload(), sigBytes) {
		return nil, errors.New("delegated node cert signature invalid")
	}
	return ed25519.PublicKey(nodePubBytes), nil
}

// SignRevokeCert signs a RevokeCert using HerdRootPriv.
func SignRevokeCert(cfg *HerdConfig, targetID, reason string) (*RevokeCert, error) {
	if cfg == nil || cfg.HerdRootPriv == "" {
		return nil, errors.New("HerdRootPrivKey required to sign RevokeCert")
	}
	privBytes, err := hex.DecodeString(cfg.HerdRootPriv)
	if err != nil || len(privBytes) != ed25519.PrivateKeySize {
		return nil, errors.New("invalid HerdRootPrivKey")
	}
	rc := &RevokeCert{
		TargetID:  strings.TrimSpace(targetID),
		HerdID:    cfg.HerdID,
		Reason:    reason,
		RevokedAt: time.Now().Unix(),
	}
	sig := ed25519.Sign(ed25519.PrivateKey(privBytes), rc.signingPayload())
	rc.RootSig = hex.EncodeToString(sig)
	return rc, nil
}

// VerifyRevokeCert verifies a RevokeCert against HerdRootPub.
func VerifyRevokeCert(rc RevokeCert, herdIDHex, herdRootPubHex string) bool {
	if rc.TargetID == "" || rc.HerdID != herdIDHex {
		return false
	}
	pubBytes, err := hex.DecodeString(herdRootPubHex)
	if err != nil || len(pubBytes) != ed25519.PublicKeySize {
		return false
	}
	sigBytes, err := hex.DecodeString(rc.RootSig)
	if err != nil || len(sigBytes) != ed25519.SignatureSize {
		return false
	}
	return ed25519.Verify(ed25519.PublicKey(pubBytes), rc.signingPayload(), sigBytes)
}

// RevocationStore manages persistent Ed25519-signed revocations in crl.json.
type RevocationStore struct {
	mu      sync.RWMutex
	path    string
	entries map[string]RevokeCert
}

func LoadRevocationStore(path string) *RevocationStore {
	s := &RevocationStore{
		path:    path,
		entries: make(map[string]RevokeCert),
	}
	data, err := os.ReadFile(path)
	if err == nil {
		var list []RevokeCert
		if json.Unmarshal(data, &list) == nil {
			for _, item := range list {
				if item.TargetID != "" {
					s.entries[item.TargetID] = item
				}
			}
		}
	}
	return s
}

func (s *RevocationStore) IsRevoked(id string) bool {
	s.mu.RLock()
	defer s.mu.RUnlock()
	_, ok := s.entries[id]
	return ok
}

func (s *RevocationStore) List() []RevokeCert {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]RevokeCert, 0, len(s.entries))
	for _, v := range s.entries {
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].RevokedAt < out[j].RevokedAt })
	return out
}

// MergeVerified validates incoming RevokeCerts against HerdRootPub and persists newly discovered ones.
func (s *RevocationStore) MergeVerified(incoming []RevokeCert, herdIDHex, herdRootPubHex string) []string {
	if len(incoming) == 0 {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	var newlyRevoked []string
	for _, rc := range incoming {
		if !VerifyRevokeCert(rc, herdIDHex, herdRootPubHex) {
			continue
		}
		if _, exists := s.entries[rc.TargetID]; !exists {
			s.entries[rc.TargetID] = rc
			newlyRevoked = append(newlyRevoked, rc.TargetID)
		}
	}
	if len(newlyRevoked) > 0 && s.path != "" {
		list := make([]RevokeCert, 0, len(s.entries))
		for _, v := range s.entries {
			list = append(list, v)
		}
		sort.Slice(list, func(i, j int) bool { return list[i].TargetID < list[j].TargetID })
		if b, err := json.MarshalIndent(list, "", "  "); err == nil {
			_ = os.MkdirAll(filepath.Dir(s.path), 0700)
			_ = os.WriteFile(s.path, b, 0600)
		}
	}
	return newlyRevoked
}

// DefaultStateDir returns ~/.herdr/plus-daemon (or $HERDR_PLUS_DAEMON_HOME override).
func DefaultStateDir() string {
	if env := os.Getenv("HERDR_PLUS_DAEMON_HOME"); env != "" {
		return env
	}
	h, err := os.UserHomeDir()
	if err != nil {
		return ".plus-daemon"
	}
	return filepath.Join(h, ".herdr", "plus-daemon")
}

func SaveHerdConfig(stateDir string, cfg *HerdConfig) error {
	if err := os.MkdirAll(stateDir, 0700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(stateDir, "herd.json.tmp")
	dst := filepath.Join(stateDir, "herd.json")
	if err := os.WriteFile(tmp, b, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, dst)
}

func LoadHerdConfig(stateDir string) (*HerdConfig, error) {
	b, err := os.ReadFile(filepath.Join(stateDir, "herd.json"))
	if err != nil {
		return nil, err
	}
	var cfg HerdConfig
	if err := json.Unmarshal(b, &cfg); err != nil {
		return nil, err
	}
	cfg.BootstrapPeers = effectiveBootstrap(cfg.BootstrapPeers)
	return &cfg, nil
}
