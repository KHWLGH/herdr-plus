import { exec, home } from "herdr";
import { isWindows, joinPath, toNativePath } from "./utils.js";

const ADMIN_BASE = "http://127.0.0.1:17502";
let lastHttpFailAt = 0;
let httpFailStreak = 0;
let httpProbe = null;

export function daemonExePath() {
  const h = home();
  const bin = isWindows() ? "plus-daemon.exe" : "plus-daemon";
  if (!h) return bin;
  return toNativePath(joinPath(h, `.herdr/bin/${bin}`));
}

async function fetchAdminJSON(path, method = "GET") {
  const res = await fetch(`${ADMIN_BASE}${path}`, { method });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.json();
}

async function runDaemonJSON(args, timeout = 15000) {
  const exe = daemonExePath();
  const r = await exec(exe, args, { timeout });
  const raw = (r.stdout || r.stderr || "").trim();
  let parsed = null;
  if (raw) {
    try {
      parsed = JSON.parse(raw);
    } catch {}
  }
  if (r.code !== 0) {
    throw new Error(parsed?.error || raw || `plus-daemon exited with code ${r.code}`);
  }
  return parsed ?? { ok: true };
}

export function resetHerdProbeBackoff() {
  lastHttpFailAt = 0;
  httpFailStreak = 0;
  httpProbe = null;
}

export async function getHerdStatus({ allowSubprocess = true, forceHttp = false } = {}) {
  const cooldown = Math.min(30000, 4000 * httpFailStreak);
  if (forceHttp || !httpFailStreak || Date.now() - lastHttpFailAt >= cooldown) {
    const probe = (httpProbe ??= fetchAdminJSON("/api/status"));
    try {
      const status = await probe;
      if (httpProbe === probe) resetHerdProbeBackoff();
      return status;
    } catch {
      if (httpProbe === probe) {
        httpFailStreak += 1;
        lastHttpFailAt = Date.now();
        httpProbe = null;
      }
    }
  }

  if (!allowSubprocess) return null;
  try {
    return await runDaemonJSON(["herd", "status"], 3500);
  } catch (e) {
    return {
      daemon_missing: true,
      daemon_running: false,
      herd_joined: false,
      error: String(e?.message ?? e),
      sidecar: { installed: false, running: false },
      peers: [],
      mobile_peers: [],
    };
  }
}

export async function startHerdDaemon() {
  return await runDaemonJSON(["start"], 6000).finally(resetHerdProbeBackoff);
}

export async function stopHerdDaemon() {
  try {
    return await fetchAdminJSON("/api/shutdown", "POST");
  } catch {
    return await runDaemonJSON(["stop"], 5000);
  } finally {
    resetHerdProbeBackoff();
  }
}

export async function initHerd({ alias, policy = "full-mesh" } = {}) {
  const args = ["herd", "init", "--policy", policy];
  if (alias?.trim()) args.push("--alias", alias.trim());
  return await runDaemonJSON(args, 10000).finally(resetHerdProbeBackoff);
}

export async function createHerdInvite({ role = "", ttlHours = 168 } = {}) {
  const args = ["herd", "invite", "--ttl-hours", String(ttlHours)];
  if (role) args.push("--role", role);
  return await runDaemonJSON(args, 6000);
}

export async function joinHerd({ token, alias, policy = "full-mesh" }) {
  const args = ["herd", "join", "--token", token.trim(), "--policy", policy];
  if (alias?.trim()) args.push("--alias", alias.trim());
  return await runDaemonJSON(args, 10000).finally(resetHerdProbeBackoff);
}

export async function setHerdMountPolicy(policy) {
  return await runDaemonJSON(["herd", "policy", policy], 6000);
}

export async function revokeHerdPeer(nodeId, reason = "manual_revoke") {
  return await runDaemonJSON(["herd", "revoke", nodeId, "--reason", reason], 6000);
}

export async function leaveHerd() {
  return await runDaemonJSON(["herd", "leave"], 8000).finally(resetHerdProbeBackoff);
}

export async function wakeHerdMachine(machineName) {
  try {
    return await fetchAdminJSON(`/api/wake?machine=${encodeURIComponent(machineName)}`, "POST");
  } catch {
    return { ok: false };
  } finally {
    resetHerdProbeBackoff();
  }
}

export async function triggerHerdReconcile() {
  try {
    return await fetchAdminJSON("/api/reconcile", "POST");
  } catch {
    return { ok: false };
  }
}

export async function installEasyTierSidecar(version = "v2.4.5") {
  return await runDaemonJSON(["sidecar", "install", "--version", version], 120000);
}
