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

async function fetchAdminJSON(path, method = "GET", body = null, timeoutMs = 8000) {
  const opts = { method };
  if (body !== null && body !== undefined) {
    opts.headers = { "Content-Type": "application/json" };
    opts.body = typeof body === "string" ? body : JSON.stringify(body);
  }
  let timer = null;
  if (typeof AbortController === "function" && timeoutMs > 0) {
    const ctrl = new AbortController();
    opts.signal = ctrl.signal;
    timer = setTimeout(() => ctrl.abort(), timeoutMs);
  }
  try {
    const res = await fetch(`${ADMIN_BASE}${path}`, opts);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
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

export async function installEasyTierSidecar(version) {
  return await runDaemonJSON(["sidecar", "install", ...(version ? ["--version", version] : [])], 120000);
}

let ensureDaemonPromise = null;

export async function ensureDaemonRunning() {
  try {
    const ping = await fetchAdminJSON("/api/ping", "GET", null, 1500);
    if (ping?.ok) return true;
  } catch {}
  if (!ensureDaemonPromise) {
    ensureDaemonPromise = runDaemonJSON(["start"], 6000)
      .then((r) => Boolean(r?.ok !== false))
      .catch(() => false)
      .finally(() => {
        ensureDaemonPromise = null;
        resetHerdProbeBackoff();
      });
  }
  return await ensureDaemonPromise;
}

export async function getCliModels({ cli = "", refresh = false } = {}) {
  const params = [];
  if (cli) params.push(`cli=${encodeURIComponent(cli)}`);
  if (refresh) params.push("refresh=1");
  const qs = params.length ? `?${params.join("&")}` : "";
  try {
    return await fetchAdminJSON(`/api/models${qs}`, "GET", null, 15000);
  } catch {
    const args = ["models"];
    if (cli) args.push("--cli", cli);
    if (refresh) args.push("--refresh");
    return await runDaemonJSON(args, 18000);
  }
}

export async function syncReviewerConfig(cfg) {
  try {
    return await fetchAdminJSON("/api/reviewer/config", "POST", cfg, 4000);
  } catch {
    return null;
  }
}

export async function getReviewerStatus() {
  try {
    return await fetchAdminJSON("/api/reviewer/status", "GET", null, 3000);
  } catch {
    return null;
  }
}

export async function resetReviewerWorker() {
  try {
    return await fetchAdminJSON("/api/reviewer/reset", "POST", {}, 5000);
  } catch {
    return null;
  }
}

export async function postDaemonReview(payload) {
  return await fetchAdminJSON("/api/review", "POST", payload, 60000);
}

export async function prewarmReviewer(cwd = "") {
  try {
    return await fetchAdminJSON("/api/reviewer/prewarm", "POST", { cwd: cwd || "" }, 2500);
  } catch {
    return null;
  }
}

export async function postDaemonSpawn(payload) {
  return await fetchAdminJSON("/api/spawn", "POST", payload, 18000);
}

export async function daemonHcRead(terminal, lines = 80) {
  const qs = `terminal=${encodeURIComponent(terminal)}&lines=${encodeURIComponent(String(lines))}`;
  return await fetchAdminJSON(`/api/hc/read?${qs}`, "GET", null, 4000);
}

export async function daemonHcList(all = true) {
  const qs = all ? "?all=1" : "";
  return await fetchAdminJSON(`/api/hc/list${qs}`, "GET", null, 4000);
}

export async function daemonHcSend(terminal, text) {
  return await fetchAdminJSON("/api/hc/send", "POST", { terminal, text }, 6000);
}

export async function daemonHcKeys(terminal, keys) {
  return await fetchAdminJSON("/api/hc/keys", "POST", { terminal, keys }, 4000);
}

export async function syncCollabConfig(cfg) {
  try {
    return await fetchAdminJSON("/api/collab/config", "POST", cfg, 4000);
  } catch {
    return null;
  }
}

export async function getCollabStatus(parent = "") {
  const qs = parent ? `?parent=${encodeURIComponent(parent)}` : "";
  try {
    return await fetchAdminJSON(`/api/collab/status${qs}`, "GET", null, 3000);
  } catch {
    return null;
  }
}

export async function getCollabLedger(parent = "") {
  const qs = parent ? `?parent=${encodeURIComponent(parent)}` : "";
  try {
    return await fetchAdminJSON(`/api/collab/ledger${qs}`, "GET", null, 3000);
  } catch {
    return null;
  }
}

export async function resetCollabLedger(parent = "") {
  try {
    return await fetchAdminJSON("/api/collab/ledger/reset", "POST", { parent: parent || "" }, 4000);
  } catch {
    return null;
  }
}

export async function getCollabMcpStatus() {
  try {
    return await fetchAdminJSON("/api/collab/mcp", "GET", null, 3000);
  } catch {
    try {
      return await runDaemonJSON(["collab", "mcp", "status"], 4000);
    } catch {
      return null;
    }
  }
}

export async function installCollabMcp(targets = []) {
  await ensureDaemonRunning().catch(() => {});
  try {
    return await fetchAdminJSON("/api/collab/mcp", "POST", { action: "install", targets }, 35000);
  } catch {
    try {
      const args = ["collab", "mcp", "install"];
      if (Array.isArray(targets) && targets.length) args.push("--targets", targets.join(","));
      return await runDaemonJSON(args, 35000);
    } catch {
      return null;
    }
  }
}

export async function removeCollabMcp(targets = []) {
  try {
    return await fetchAdminJSON("/api/collab/mcp", "POST", { action: "remove", targets }, 35000);
  } catch {
    try {
      const args = ["collab", "mcp", "remove"];
      if (Array.isArray(targets) && targets.length) args.push("--targets", targets.join(","));
      return await runDaemonJSON(args, 35000);
    } catch {
      return null;
    }
  }
}

export async function getCollabBrief(parent = "", compacted = false) {
  const params = [];
  if (parent) params.push(`parent=${encodeURIComponent(parent)}`);
  if (compacted) params.push("compacted=1");
  const qs = params.length ? `?${params.join("&")}` : "";
  try {
    return await fetchAdminJSON(`/api/collab/brief${qs}`, "GET", null, 4000);
  } catch {
    return null;
  }
}
