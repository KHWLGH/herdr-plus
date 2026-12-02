package peercenter

import (
	"encoding/json"
	"net"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

var herdHostRe = regexp.MustCompile(`^hp-(desktop|mobile)-([0-9a-f]{8})$`)

// Candidate represents a Herd peer discovered and merged across peer + route + peer-center tables.
type Candidate struct {
	NodeID      string  `json:"node_id"`
	Role        string  `json:"role"` // "desktop" | "mobile"
	Hostname    string  `json:"hostname"`
	VIP         string  `json:"vip"`
	LinkMode    string  `json:"link_mode"` // "LAN" | "P2P" | "Relay" | "Direct"
	Cost        string  `json:"cost"`
	LatencyMs   float64 `json:"lat_ms"`
	LossRate    float64 `json:"loss_rate"`
	TunnelProto string  `json:"tunnel_proto"`
	NATType     string  `json:"nat_type"`
	NextHopVIP  string  `json:"next_hop_vip,omitempty"`
	MultiHop    bool    `json:"multi_hop"`
	InPeerCenter bool   `json:"in_peer_center"`
	DirectAddr  string  `json:"direct_addr,omitempty"` // Optional static override host:port
}

type MergedSnapshot struct {
	DesktopCandidates []Candidate `json:"desktop_candidates"`
	MobilePeers       []Candidate `json:"mobile_peers"`
	RawPeerCount      int         `json:"raw_peer_count"`
	RawRouteCount     int         `json:"raw_route_count"`
	PublicRelaysCount int         `json:"public_relays_count"`
}

func IsHerdVIP(rawIP string) (string, bool) {
	clean := strings.TrimSpace(rawIP)
	if slash := strings.IndexByte(clean, '/'); slash >= 0 {
		clean = clean[:slash]
	}
	ip := net.ParseIP(clean)
	if ip == nil {
		return "", false
	}
	ip4 := ip.To4()
	if ip4 == nil {
		return "", false
	}
	if ip4[0] != 10 || ip4[1] != 144 {
		return "", false
	}
	if (ip4[2] == 0 && (ip4[3] == 0 || ip4[3] == 1)) || (ip4[2] == 255 && ip4[3] == 255) {
		return "", false
	}
	return ip4.String(), true
}

func ParseHerdHostname(hostname string) (role, nodeID string, ok bool) {
	m := herdHostRe.FindStringSubmatch(strings.TrimSpace(strings.ToLower(hostname)))
	if len(m) != 3 {
		return "", "", false
	}
	return m[1], m[2], true
}

func classifyLinkMode(cost, proto string, latMs float64, multiHop bool) string {
	lc := strings.ToLower(cost)
	lp := strings.ToLower(proto)
	if strings.Contains(lc, "local") || (latMs > 0 && latMs < 3.5 && !multiHop && !strings.Contains(lc, "relay")) {
		return "LAN"
	}
	if multiHop || strings.Contains(lc, "relay") || lc == "2" || lc == "3" || strings.Contains(lp, "ws") {
		if !multiHop && strings.Contains(lc, "p2p") {
			return "P2P"
		}
		if multiHop || strings.Contains(lc, "relay") {
			return "Relay"
		}
	}
	return "P2P"
}

func flexString(m map[string]any, keys ...string) string {
	for _, k := range keys {
		v, ok := m[k]
		if !ok || v == nil {
			continue
		}
		switch tv := v.(type) {
		case string:
			if tv != "" {
				return tv
			}
		case float64:
			return strconv.FormatFloat(tv, 'f', -1, 64)
		}
	}
	return ""
}

func flexFloat(m map[string]any, keys ...string) float64 {
	for _, k := range keys {
		v, ok := m[k]
		if !ok || v == nil {
			continue
		}
		switch tv := v.(type) {
		case float64:
			return tv
		case string:
			clean := strings.TrimSuffix(strings.TrimSuffix(strings.TrimSpace(tv), "ms"), "%")
			if clean == "-" || clean == "" {
				continue
			}
			if f, err := strconv.ParseFloat(clean, 64); err == nil {
				return f
			}
		}
	}
	return 0
}

// MergeThreeTables fuses `peer`, `route`, and `peer-center` JSON payloads from EasyTier
// and applies Stage-1 (subnet + hostname regex) and Stage-2 (desktop/mobile role) filtering.
func MergeThreeTables(peerJSON, routeJSON, peerCenterJSON []byte, staticPeers map[string]string) MergedSnapshot {
	var snap MergedSnapshot
	byNode := make(map[string]*Candidate)

	var peerRows []map[string]any
	_ = json.Unmarshal(peerJSON, &peerRows)
	snap.RawPeerCount = len(peerRows)

	var routeRows []map[string]any
	_ = json.Unmarshal(routeJSON, &routeRows)
	snap.RawRouteCount = len(routeRows)

	// 1. Parse route table first (captures both 1-hop and multi-hop reachable VIPs)
	for _, row := range routeRows {
		host := flexString(row, "hostname", "host_name")
		if strings.HasPrefix(host, "PublicServer") {
			snap.PublicRelaysCount++
			continue
		}
		role, nodeID, ok := ParseHerdHostname(host)
		if !ok {
			continue
		}
		rawVIP := flexString(row, "ipv4", "cidr", "dst_ipv4", "network")
		vip, vipOK := IsHerdVIP(rawVIP)
		if !vipOK {
			continue
		}
		nextHop := flexString(row, "next_hop_ipv4", "next_hop")
		cost := flexString(row, "cost")
		lat := flexFloat(row, "path_latency", "lat_ms", "latency_ms")
		multiHop := cost != "1" && cost != "Local" && !strings.EqualFold(cost, "p2p") && nextHop != "" && !strings.HasPrefix(nextHop, vip)

		byNode[nodeID] = &Candidate{
			NodeID:     nodeID,
			Role:       role,
			Hostname:   host,
			VIP:        vip,
			Cost:       cost,
			LatencyMs:  lat,
			NextHopVIP: nextHop,
			MultiHop:   multiHop,
			LinkMode:   classifyLinkMode(cost, "", lat, multiHop),
		}
	}

	// 2. Enrich or insert from direct `peer` table (link RTT, loss rate, tunnel_proto, nat_type)
	for _, row := range peerRows {
		host := flexString(row, "hostname", "host_name")
		if strings.HasPrefix(host, "PublicServer") {
			snap.PublicRelaysCount++
			continue
		}
		role, nodeID, ok := ParseHerdHostname(host)
		if !ok {
			continue
		}
		rawVIP := flexString(row, "ipv4", "cidr")
		vip, vipOK := IsHerdVIP(rawVIP)
		cost := flexString(row, "cost")
		lat := flexFloat(row, "lat_ms", "latency_ms")
		loss := flexFloat(row, "loss_rate", "loss")
		proto := flexString(row, "tunnel_proto", "proto")
		nat := flexString(row, "nat_type")

		cand, exists := byNode[nodeID]
		if !exists {
			if !vipOK {
				continue
			}
			cand = &Candidate{
				NodeID:   nodeID,
				Role:     role,
				Hostname: host,
				VIP:      vip,
			}
			byNode[nodeID] = cand
		}
		if vipOK && cand.VIP == "" {
			cand.VIP = vip
		}
		if cost != "" {
			cand.Cost = cost
		}
		if lat > 0 {
			cand.LatencyMs = lat
		}
		cand.LossRate = loss
		if proto != "" {
			cand.TunnelProto = proto
		}
		if nat != "" {
			cand.NATType = nat
		}
		cand.LinkMode = classifyLinkMode(cand.Cost, cand.TunnelProto, cand.LatencyMs, cand.MultiHop)
	}

	// 3. Parse `peer-center` (either array or map wrapper) to mark global mesh presence
	if len(peerCenterJSON) > 0 {
		text := string(peerCenterJSON)
		for nodeID, cand := range byNode {
			if strings.Contains(text, cand.Hostname) || strings.Contains(text, nodeID) {
				cand.InPeerCenter = true
			}
		}
	}

	// 4. Merge optional static direct peer overrides (used in direct LAN / local testing)
	for rawKey, addr := range staticPeers {
		key := strings.ToLower(strings.TrimSpace(rawKey))
		addr = strings.TrimSpace(addr)
		if key == "" || addr == "" {
			continue
		}
		role := "desktop"
		nodeID := key
		if r, id, ok := ParseHerdHostname(key); ok {
			role, nodeID = r, id
		}
		if len(nodeID) != 8 {
			continue
		}
		cand, exists := byNode[nodeID]
		if !exists {
			cand = &Candidate{
				NodeID:     nodeID,
				Role:       role,
				Hostname:   "hp-" + role + "-" + nodeID,
				VIP:        "10.144.254.1",
				LinkMode:   "LAN",
				Cost:       "direct",
				DirectAddr: addr,
			}
			byNode[nodeID] = cand
		} else {
			cand.DirectAddr = addr
		}
	}

	// 5. Stage-2 Role Split
	for _, cand := range byNode {
		if cand.Role == "mobile" {
			snap.MobilePeers = append(snap.MobilePeers, *cand)
		} else {
			snap.DesktopCandidates = append(snap.DesktopCandidates, *cand)
		}
	}
	sort.Slice(snap.DesktopCandidates, func(i, j int) bool {
		return snap.DesktopCandidates[i].NodeID < snap.DesktopCandidates[j].NodeID
	})
	sort.Slice(snap.MobilePeers, func(i, j int) bool {
		return snap.MobilePeers[i].NodeID < snap.MobilePeers[j].NodeID
	})
	return snap
}
