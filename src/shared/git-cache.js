import { exec, shared, setShared } from "herdr";
import { backoffMultiplier, lruSet, withBgSlot } from "./perf-guard.js";
import { toSlash } from "./utils.js";

export const GIT_READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
export const GIT_DIFF_READ = [...GIT_READ, "-c", "diff.autoRefreshIndex=false"];

const { roots, rootInflight, scans } = (globalThis[Symbol.for("herdr.plus.gitCache.v1")] ??= {
  roots: new Map(),
  rootInflight: new Map(),
  scans: new Map(),
});

const cacheKey = (path, on) => JSON.stringify([on ?? null, toSlash(path || "").toLowerCase()]);

export async function resolveGitRoot(cwd, on = null, { force = false } = {}) {
  if (!cwd) return null;
  const key = cacheKey(cwd, on);
  const cached = roots.get(key);
  if (!force && cached && Date.now() < cached.expiresAt) {
    lruSet(roots, key, cached, 64);
    return cached.value;
  }
  if (!force && rootInflight.has(key)) return rootInflight.get(key);

  const pending = withBgSlot(
    () => exec("git", [...GIT_READ, "rev-parse", "--show-toplevel"], { cwd, on, timeout: 6000 }),
    { priority: "normal", maxHoldMs: 8000, label: "git.root" },
  ).catch(() => null).then((slot) => {
    const res = slot?.value;
    const found = res?.code === 0;
    if (found || /not a git repository/i.test(res?.stderr ?? "")) {
      const value = found ? toSlash(res.stdout.trim()) : null;
      if (rootInflight.get(key) === pending) {
        lruSet(roots, key, { value, expiresAt: Date.now() + (found ? 60000 : 10000) }, 64);
      }
      return value;
    }
    return (roots.get(key) ?? cached)?.value ?? null;
  }).finally(() => {
    if (rootInflight.get(key) === pending) rootInflight.delete(key);
  });
  rootInflight.set(key, pending);
  return pending;
}

const pathField = (token, fields) => {
  let index = -1;
  for (let i = 0; i < fields; i++) {
    index = token.indexOf(" ", index + 1);
    if (index === -1) return "";
  }
  return toSlash(token.slice(index + 1));
};

function parsePorcelainV2Z(stdout) {
  let oid = "";
  let branch = "";
  let upstream = "";
  let ahead = 0;
  let behind = 0;
  const entries = [];
  const ignored = [];
  const tokens = stdout.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.startsWith("# branch.oid ")) {
      const value = token.slice(13);
      oid = value === "(initial)" ? "" : value;
    } else if (token.startsWith("# branch.head ")) {
      const value = token.slice(14);
      branch = value === "(detached)" ? "" : value;
    } else if (token.startsWith("# branch.upstream ")) {
      upstream = token.slice(18);
    } else if (token.startsWith("# branch.ab ")) {
      const match = /^# branch\.ab \+(\d+) -(\d+)$/.exec(token);
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    } else if (token.startsWith("? ")) {
      entries.push({ xy: "??", path: toSlash(token.slice(2)), kind: "untracked" });
    } else if (token.startsWith("! ")) {
      const path = token.slice(2);
      ignored.push(path.endsWith("/") ? `${toSlash(path.slice(0, -1))}/` : toSlash(path));
    } else if (token[0] === "1" || token[0] === "2" || token[0] === "u") {
      const kind = token[0] === "u" ? "unmerged" : "tracked";
      const path = pathField(token, kind === "unmerged" ? 10 : token[0] === "2" ? 9 : 8);
      if (path) entries.push({ xy: token.slice(2, 4).replace(/\./g, " "), path, kind });
      if (token[0] === "2") i++;
    }
  }
  return { oid, branch, upstream, ahead, behind, entries, ignored };
}

async function scanStatus(gitRoot, on, key, entry, priority) {
  let res;
  let parsed = null;
  let error;
  let slotSkipped = false;
  let invalidated = false;
  let skipped = false;
  try {
    const slot = await withBgSlot(() => {
      if (entry.invalidated) return null;
      entry.started = Date.now();
      return exec("git", [
        ...GIT_READ, "status", "--porcelain=v2", "--branch", "-z", "--no-renames",
        "--ignored=matching", "--untracked-files=all",
      ], { cwd: gitRoot, on, timeout: 10000 });
    }, { priority, maxHoldMs: 12000, label: "git.status" });
    res = slot.value;
    slotSkipped = slot.skipped === true;
    invalidated = entry.invalidated === true;
    skipped = slotSkipped || invalidated;
    if (!skipped && res?.code === 0) parsed = parsePorcelainV2Z(res.stdout);
  } catch (err) {
    invalidated = entry.invalidated === true;
    skipped = invalidated;
    if (!skipped) error = err instanceof Error ? err : new Error(String(err));
  }

  const finished = Date.now();
  const started = entry.started ?? finished;
  const duration = finished - started;
  const delay = duration < 400 ? 0 : Math.min(15000, Math.round(2.5 * duration));
  const mult = backoffMultiplier();
  const pollAt = invalidated && !slotSkipped
    ? finished + 250
    : finished + Math.round((skipped ? 1500 : Math.max(6000, delay)) * mult);
  const watchAt = invalidated && !slotSkipped
    ? finished + 80
    : skipped ? pollAt : finished + Math.round(Math.max(120, delay * mult));
  const result = { ok: parsed !== null, parsed, started, finished, pollAt, watchAt, skipped };
  if (error) result.error = error;
  if (res && !skipped) {
    result.code = res.code;
    result.stderr = res.stderr;
  }
  if (scans.get(key) === entry) {
    if (result.ok) scans.set(key, result);
    else scans.delete(key);
  }
  return result;
}

export async function getRepoStatus(gitRoot, on = null, { after = 0, urgent = false, force = false } = {}) {
  const now = Date.now();
  if (!gitRoot) {
    return { ok: false, parsed: null, started: now, finished: now, pollAt: now + 10000, watchAt: now + 10000, skipped: false };
  }
  for (const [key, scan] of scans) {
    if (!scan.promise && scan.pollAt <= now) scans.delete(key);
  }
  const key = cacheKey(gitRoot, on);
  const existing = scans.get(key);
  if (!force && existing?.ok && now < existing.pollAt && (existing.started >= after || (!urgent && now < existing.watchAt))) {
    return existing;
  }
  if (!force && existing?.promise && (!urgent || existing.started === undefined || existing.started >= after)) {
    return existing.promise;
  }

  if (existing?.promise) existing.invalidated = true;
  const entry = { started: undefined, promise: null };
  scans.set(key, entry);
  entry.promise = scanStatus(gitRoot, on, key, entry, urgent || force ? "normal" : "low");
  return entry.promise;
}

export function getCachedRepoStatus(gitRoot, on = null, maxAgeMs = 5000) {
  if (!gitRoot) return null;
  const entry = scans.get(cacheKey(gitRoot, on));
  if (!entry?.ok || !entry.parsed || Date.now() - entry.finished > maxAgeMs) return null;
  const { parsed, started, finished } = entry;
  return { parsed, started, finished };
}

export function countStatusFiles(parsed) {
  if (!parsed?.entries?.length) return 0;
  const unique = new Set();
  for (const entry of parsed.entries) {
    if (entry?.path) unique.add(entry.path);
  }
  return unique.size;
}

export function publishSpaceChangeCount(spaceId, count) {
  if (!spaceId) return false;
  const normalized = Math.max(0, Number(count) || 0);
  const cur = shared("plus.changes.counts") ?? {};
  const hasKey = Object.prototype.hasOwnProperty.call(cur, spaceId);
  if ((hasKey && cur[spaceId] === normalized) || (!hasKey && normalized === 0)) return false;
  setShared("plus.changes.counts", { ...cur, [spaceId]: normalized });
  return true;
}

export function invalidateRepoStatus(gitRoot = null, on = null) {
  if (gitRoot) {
    const key = cacheKey(gitRoot, on);
    const entry = scans.get(key);
    if (entry?.promise) entry.invalidated = true;
    scans.delete(key);
  } else {
    for (const entry of scans.values()) if (entry.promise) entry.invalidated = true;
    scans.clear();
  }
}
