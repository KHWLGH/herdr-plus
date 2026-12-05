package sidecar

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net"
	"strconv"
	"strings"

	"github.com/KHWLGH/herdr-plus/plus-daemon/internal/herd/identity"
)

const DiscoveryPort = 17503

func discoveryMAC(secret, text string) []byte {
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(text))
	return mac.Sum(nil)
}

// Only members knowing the herd secret get a reply. The mobile still authenticates
// the service certificate and a fresh Ed25519 challenge before publishing a host.
func discoveryReply(cfg *identity.HerdConfig, query string, directPort int) string {
	parts := strings.Split(query, " ")
	if len(parts) != 3 || parts[0] != "HP-LAN1?" || len(parts[1]) != 32 || len(parts[2]) != 64 {
		return ""
	}
	if _, err := hex.DecodeString(parts[1]); err != nil {
		return ""
	}
	tag, err := hex.DecodeString(parts[2])
	if err != nil || !hmac.Equal(tag, discoveryMAC(cfg.NetworkSecret, parts[0]+" "+parts[1])) {
		return ""
	}
	body := strings.Join([]string{"HP-LAN1!", parts[1], cfg.NodeID, cfg.VIP, "11010", strconv.Itoa(directPort)}, " ")
	return body + " " + hex.EncodeToString(discoveryMAC(cfg.NetworkSecret, body))
}

// ServeLANDiscovery advertises the mesh listener. Advertise plain TCP control only
// when the operator explicitly selected a LAN listener for the authenticated shim.
func ServeLANDiscovery(cfg *identity.HerdConfig, listenAddr string, port int) (*net.UDPConn, error) {
	conn, err := net.ListenUDP("udp4", &net.UDPAddr{Port: port})
	if err != nil {
		return nil, err
	}
	directPort := 0
	if host, port, err := net.SplitHostPort(listenAddr); err == nil {
		if ip := net.ParseIP(host); host == "" || ip != nil && !ip.IsLoopback() {
			directPort, _ = strconv.Atoi(port)
		}
	}
	go func() {
		var buf [256]byte
		for {
			n, from, err := conn.ReadFromUDP(buf[:])
			if err != nil {
				return
			}
			if !from.IP.IsPrivate() && !from.IP.IsLoopback() && !from.IP.IsLinkLocalUnicast() {
				continue
			}
			if reply := discoveryReply(cfg, string(buf[:n]), directPort); reply != "" {
				_, _ = conn.WriteToUDP([]byte(reply), from)
			}
		}
	}()
	return conn, nil
}
