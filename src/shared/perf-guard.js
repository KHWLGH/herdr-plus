import { layout, window as win } from "herdr";

const GUARD_SYM = Symbol.for("herdr.plus.perfGuard.v1");

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const hit = findNode(child, id);
    if (hit) return hit;
  }
  return null;
}

function getState() {
  let st = globalThis[GUARD_SYM];
  if (!st || typeof st !== "object") {
    st = {
      score: 0,
      lastDecayAt: Date.now(),
      active: new Map(),
      queue: [],
      nextToken: 1,
      timerLastAt: new Map(),
      highUntil: 0,
    };
    globalThis[GUARD_SYM] = st;
  }
  return st;
}

function decayScore(st, now) {
  const dt = now - (st.lastDecayAt || now);
  if (dt <= 0) return;
  st.lastDecayAt = now;
  // Half-life ~14s so transient load spikes recover smoothly without oscillating
  if (st.score > 0) {
    const factor = Math.pow(0.5, dt / 14000);
    st.score = st.score * factor;
    if (st.score < 0.5) st.score = 0;
  }
}

function reapStaleSlots(st, now) {
  for (const [tok, slot] of st.active) {
    if (now - slot.startedAt > slot.maxHoldMs) {
      st.active.delete(tok);
    }
  }
  // Drop stale queued entries that waited too long
  while (st.queue.length > 0 && now - st.queue[0].enqueuedAt > st.queue[0].maxWaitMs) {
    const expired = st.queue.shift();
    expired.resolve(null);
  }
}

function currentLimit(st, priority) {
  const lvl = pressureLevelFromScore(st.score, Date.now(), st.highUntil);
  if (priority === "high") return 6;
  if (lvl >= 2) return 2;
  if (lvl >= 1) return 3;
  return 4;
}

function drainQueue(st) {
  const now = Date.now();
  reapStaleSlots(st, now);
  while (st.queue.length > 0) {
    const head = st.queue[0];
    const lim = currentLimit(st, head.priority);
    if (st.active.size >= lim) break;
    st.queue.shift();
    const token = st.nextToken++;
    st.active.set(token, { startedAt: now, maxHoldMs: head.maxHoldMs, label: head.label });
    head.resolve(token);
  }
}

function pressureLevelFromScore(score, now, highUntil) {
  if (score >= 55 || now < highUntil) return 2;
  if (score >= 22) return 1;
  return 0;
}

export function isWindowVisible() {
  return win()?.visible !== false;
}

export function isWindowActive() {
  const w = win();
  if (!w) return true;
  return w.visible !== false && w.active !== false;
}

export function isPanelTabVisible(tabId) {
  const root = layout();
  const panel = findNode(root, "panel");
  if (!panel) return true;
  if (panel.hidden) return false;
  const body = findNode(root, "panel-body");
  return !body || body.active === tabId;
}

export function recordTimerTick(id, expectedMs) {
  const st = getState();
  const now = Date.now();
  decayScore(st, now);
  const prev = st.timerLastAt.get(id);
  st.timerLastAt.set(id, now);
  if (st.timerLastAt.size > 64) {
    const firstKey = st.timerLastAt.keys().next().value;
    if (firstKey !== undefined) st.timerLastAt.delete(firstKey);
  }
  if (!prev || !isWindowVisible()) return;
  const elapsed = now - prev;
  // Ignore huge gaps caused by OS sleep/hibernate/background suspension
  if (elapsed > 30000) return;
  const lag = elapsed - expectedMs;
  if (lag > Math.max(1500, expectedMs * 2)) {
    st.score = Math.min(100, st.score + Math.min(20, lag / 180));
    if (lag > 4000) st.highUntil = Math.max(st.highUntil, now + 8000);
  }
}

export function recordExecDuration(durationMs, { failed = false, timedOut = false } = {}) {
  const st = getState();
  const now = Date.now();
  decayScore(st, now);
  if (timedOut) {
    st.score = Math.min(100, st.score + 30);
    st.highUntil = Math.max(st.highUntil, now + 10000);
    return;
  }
  if (durationMs >= 4500) {
    st.score = Math.min(100, st.score + 25);
    st.highUntil = Math.max(st.highUntil, now + 8000);
  } else if (durationMs >= 2500) {
    st.score = Math.min(100, st.score + 14);
  } else if (durationMs < 400 && !failed && st.score > 0) {
    st.score = Math.max(0, st.score - 8);
  }
}

export function pressureLevel() {
  const st = getState();
  const now = Date.now();
  decayScore(st, now);
  return pressureLevelFromScore(st.score, now, st.highUntil);
}

export function backoffMultiplier() {
  const lvl = pressureLevel();
  if (lvl >= 2) return 2.5;
  if (lvl >= 1) return 1.5;
  return 1;
}

export function activeBgJobs() {
  const st = getState();
  reapStaleSlots(st, Date.now());
  return st.active.size;
}

/**
 * Runs an async background task (such as git / hc / directory scan) under a shared cross-mod
 * concurrency budget. Low-priority background polls immediately skip when the host is busy
 * rather than piling up unbounded subprocesses.
 */
export async function withBgSlot(
  fn,
  { priority = "normal", maxHoldMs = 15000, maxWaitMs = 6000, maxQueue = 8, label = "" } = {},
) {
  const st = getState();
  const now = Date.now();
  decayScore(st, now);
  reapStaleSlots(st, now);

  const lim = currentLimit(st, priority);
  let token = null;

  if (st.active.size < lim) {
    token = st.nextToken++;
    st.active.set(token, { startedAt: now, maxHoldMs, label });
  } else {
    if (priority === "low" || st.queue.length >= maxQueue) {
      return { skipped: true, value: undefined };
    }
    token = await new Promise((resolve) => {
      st.queue.push({ priority, maxHoldMs, maxWaitMs, enqueuedAt: now, label, resolve });
    });
    if (token === null) {
      return { skipped: true, value: undefined };
    }
  }

  const started = Date.now();
  let failed = false;
  let timedOut = false;
  try {
    const value = await fn();
    return { skipped: false, value };
  } catch (err) {
    failed = true;
    const msg = String(err?.message ?? err);
    if (/timed?\s*out|timeout|deadline/i.test(msg)) timedOut = true;
    throw err;
  } finally {
    const elapsed = Date.now() - started;
    recordExecDuration(elapsed, { failed, timedOut });
    st.active.delete(token);
    drainQueue(st);
  }
}

const NOISY_SEGMENTS = new Set([
  "node_modules",
  "target",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".cache",
  ".turbo",
  ".parcel-cache",
  ".gradle",
  "coverage",
  ".idea",
  ".vs",
]);

const NOISY_EXT_RE = /\.(?:tmp|temp|lock|log|swp|swo|crdownload|part|bak|pyc|pyo|o|obj|pdb|ilk|tlog)$/i;

function normPath(p) {
  let s = String(p ?? "").replace(/\\/g, "/");
  if (s.startsWith("//?/UNC/")) s = "//" + s.slice(8);
  else if (s.startsWith("//?/")) s = s.slice(4);
  if (s.length > 3) s = s.replace(/\/+$/, "");
  return s.toLowerCase();
}

export function isNoisyPath(filePath, rootPath = "") {
  const s = normPath(filePath);
  if (!s) return true;
  const nr = rootPath ? normPath(rootPath) : "";
  const rel = nr && s.startsWith(nr + "/") ? s.slice(nr.length + 1) : s;
  const check = "/" + rel.replace(/^\/+/, "");
  if (check.includes("/.git/objects/") || check.endsWith("/.git/objects")) return true;
  if (check.includes("/.git/logs/") || check.endsWith("/.git/logs")) return true;
  if (check.includes("/.git/fsmonitor")) return true;
  if (check.endsWith("/.git/index.lock") || check.endsWith("/.git/fetch_head") || check.endsWith("/.git/orig_head")) return true;
  if (NOISY_EXT_RE.test(rel) || rel.endsWith("~")) return true;
  const parts = rel.split("/");
  for (let i = 0; i < parts.length; i++) {
    if (NOISY_SEGMENTS.has(parts[i])) return true;
  }
  return false;
}

export function isOnlyNoisyPaths(paths, rootPath = "") {
  if (!Array.isArray(paths) || paths.length === 0) return true;
  const normRoot = rootPath ? normPath(rootPath) : "";
  for (const p of paths) {
    const np = normPath(p);
    // Bounded overflow signal from Herdr watchFolder returns the root itself -> must refresh
    if (normRoot && np === normRoot) return false;
    if (!isNoisyPath(np, normRoot)) return false;
  }
  return true;
}

export function isOnlyNoisyGitDirPaths(paths, gitDir = "") {
  if (!Array.isArray(paths) || paths.length === 0) return true;
  const normRoot = gitDir ? normPath(gitDir) : "";
  for (const p of paths) {
    const np = normPath(p);
    if (normRoot && np === normRoot) return false;
    const rel = normRoot && np.startsWith(normRoot + "/") ? np.slice(normRoot.length + 1) : np;
    // Only care about ref/head/worktree changes in .git for sidebar branch/ahead-behind
    if (
      rel === "head" ||
      rel === "packed-refs" ||
      rel === "commondir" ||
      rel === "refs" ||
      rel.startsWith("refs/") ||
      rel === "worktrees" ||
      rel.startsWith("worktrees/") ||
      rel === "merge_head" ||
      rel === "rebase_head" ||
      rel === "cherry_pick_head" ||
      rel === "revert_head"
    ) {
      return false;
    }
  }
  return true;
}

export function lruSet(map, key, value, maxSize = 64) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function safeMax(items, fn) {
  let best = 0;
  for (let i = 0; i < items.length; i++) {
    const v = fn(items[i]);
    if (v > best) best = v;
  }
  return best;
}
