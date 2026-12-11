import * as fs from "fs/promises";
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, focused, exec, watchFolder, theme, checking, openOverlay, shared, notify, props } from "herdr";
import {
  baseName,
  bumpGitState,
  effectiveSpaceFolder,
  execPwsh,
  isWindowsExec,
  isWslMode,
  joinPath,
  openDiffTab,
  openInExplorer,
  openViewerTabOrPane,
  sendToActiveAgent,
  shortPath,
  toNativePath,
  toSlash,
  withAlpha,
} from "./shared/utils.js";
import { tr, getLang } from "./shared/i18n.js";
import {
  backoffMultiplier,
  isOnlyNoisyPaths,
  isPanelTabVisible,
  isWindowActive,
  isWindowVisible,
  lruSet,
  recordTimerTick,
  withBgSlot,
} from "./shared/perf-guard.js";
import { countStatusFiles, getRepoStatus, invalidateRepoStatus, publishSpaceChangeCount, resolveGitRoot } from "./shared/git-cache.js";

function location() {
  const sp = spaces();
  const space = sp.find((s) => s.active);
  const f = focused();
  const ps = panes();
  const pane = f?.pane ? ps.find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const rawCwd = effectiveSpaceFolder(space, ps) || pane?.cwd || f?.cwd || "";
  return { cwd: toSlash(rawCwd), on, space: space?.id ?? null };
}

const key = () => JSON.stringify(location());
const PER_FOLDER = 500;
const TOTAL = 5000;
const INDEX_LIMIT = 3000;
const INDEX_PRUNED_DIRS = new Set([".git", "node_modules", "target", "dist", "build", ".venv", "__pycache__", ".next", ".cache"]);
const ADMIN_BASE = "http://127.0.0.1:17502";
let daemonFsDeadUntil = 0;
const WINDOWS_FILE_INDEX = String.raw`
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$root = [IO.DirectoryInfo]::new((Get-Location).ProviderPath)
$prefix = $root.FullName.TrimEnd([char[]]@('\', '/')) + '\'
$pruned = @('.git', 'node_modules', 'target', 'dist', 'build', '.venv', '__pycache__', '.next', '.cache')
$dirs = [Collections.Generic.Queue[IO.DirectoryInfo]]::new()
$dirs.Enqueue($root)
$count = 0
:scan while ($dirs.Count -gt 0) {
  $dir = $dirs.Dequeue()
  try {
    foreach ($item in $dir.EnumerateFileSystemInfos()) {
      if ($item -is [IO.DirectoryInfo]) {
        if ($item.Name -notin $pruned -and -not ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
          $dirs.Enqueue($item)
        }
      } else {
        [Console]::WriteLine($item.FullName.Substring($prefix.Length))
        if ((++$count) -ge 3000) { break scan }
      }
    }
  } catch [UnauthorizedAccessException], [IO.IOException] {}
}`;
const MARK_TIPS = {
  U: { zh: "未跟踪新文件", en: "Untracked" },
  A: { zh: "已暂存新增", en: "Staged (added)" },
  M: { zh: "已修改", en: "Modified" },
  D: { zh: "已删除", en: "Deleted" },
  R: { zh: "已重命名", en: "Renamed" },
  "!": { zh: "存在合并冲突", en: "Merge conflict" },
};
const COLOR_PRIO = { ansi1: 4, blocked: 3, ansi4: 2, ansi2: 1 };

async function daemonFs(route, path, limit, timeout, cx) {
  if (Date.now() < daemonFsDeadUntil) return null;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timer;
  try {
    let res;
    try {
      const url = `${ADMIN_BASE}/api/fs/${route}?path=${encodeURIComponent(path)}&limit=${limit}`;
      const deadline = new Promise((resolve) => {
        timer = cx.timer.after(timeout, () => {
          resolve(null);
          controller?.abort();
        });
      });
      res = await Promise.race([fetch(url, controller ? { signal: controller.signal } : undefined), deadline]);
    } catch {}
    if (!res) {
      daemonFsDeadUntil = Date.now() + 12000;
      return null;
    }
    const data = await res.json().catch(() => null);
    if (route === "dir" && data && data.ok === false) {
      throw new Error(data.error || tr("无法读取该目录", "Unable to read directory"));
    }
    if (!res.ok) {
      if (res.status === 404 && !data) daemonFsDeadUntil = Date.now() + 60000;
      return null;
    }
    return data?.ok ? data : null;
  } finally {
    timer?.cancel();
  }
}

async function directory(path, on, cx) {
  const windows = isWindowsExec(on);
  if (!on && !isWslMode()) {
    const localPath = windows ? toNativePath(path) : path;
    try {
      const dirents = await fs.readdir(localPath, { withFileTypes: true });
      const entries = [];
      for (const d of dirents) {
        if (d.name === ".git") continue;
        entries.push({ name: d.name, dir: d.isDirectory() });
        if (entries.length === PER_FOLDER + 1) break;
      }
      return entries;
    } catch {
      const data = await daemonFs("dir", localPath, PER_FOLDER + 1, 1500, cx);
      if (data) return data.entries;
    }
  }

  const windowsPowershellDir = async () => {
    const r = await execPwsh(
      [
        "-NoProfile",
        "-Command",
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" +
          path.replace(/['‘’‚‛]/g, "$&$&") +
          "'",
      ],
      { on, timeout: 8000 },
    );
    if (r.code !== 0) throw new Error(r.stderr || tr("无法读取该目录", "Unable to read directory"));
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };

  if (windows) {
    const r = await exec(
      "cmd",
      ["/d", "/c", "chcp 65001>nul & dir /b /ad . 2>nul & echo //FILES//& dir /b /a-d . 2>nul & exit /b 0"],
      { cwd: toNativePath(path), timeout: 8000 },
    );
    if (r.code !== 0) throw new Error(r.stderr || tr("无法读取该目录", "Unable to read directory"));
    const out = [];
    let inFiles = false;
    for (const raw of r.stdout.split(/\r?\n/)) {
      const name = raw.replace(/\r$/, "");
      if (!name) continue;
      if (name === "//FILES//") {
        inFiles = true;
        continue;
      }
      if (name === ".git") continue;
      out.push({ name, dir: !inFiles });
      if (out.length >= PER_FOLDER + 1) break;
    }
    return out;
  }

  const script =
    'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try {
    r = await exec("sh", ["-c", script, "files", path], { on, timeout: 8000 });
  } catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsPowershellDir();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || tr("无法读取该目录", "Unable to read directory"));
  const fields = r.stdout.split("\0");
  const out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

async function nativeFileIndex(root, windows) {
  const files = [];
  const dirs = [""];
  const rootPrefix = root.endsWith("/") ? root : `${root}/`;
  for (let i = 0; i < dirs.length; i++) {
    const rel = dirs[i];
    const path = rel ? `${rootPrefix}${rel}` : root;
    let entries;
    try {
      entries = await fs.readdir(windows ? toNativePath(path) : path, { withFileTypes: true });
    } catch (e) {
      if (!rel) throw e;
      continue;
    }
    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const child = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!INDEX_PRUNED_DIRS.has(entry.name)) dirs.push(child);
      } else {
        files.push(child);
        if (files.length === INDEX_LIMIT) return files;
      }
    }
  }
  return files;
}

function fuzzyScore(text, query) {
  const t = text.toLowerCase();
  const q = query.toLowerCase();
  if (!q) return 1;
  const idx = t.indexOf(q);
  if (idx >= 0) return 1000 - idx * 2 - t.length * 0.1;
  let ti = 0;
  let score = 100;
  for (let qi = 0; qi < q.length; qi++) {
    const pos = t.indexOf(q[qi], ti);
    if (pos < 0) return -1;
    score -= (pos - ti) * 1.5;
    ti = pos + 1;
  }
  return Math.max(1, score);
}

export default class PlusFiles extends View {
  init(_props, cx) {
    this.saved = new Map();
    this.entries = new Map();
    this.folders = new Set();
    this.pending = new Set();
    this.marks = {};
    this.folderMarks = {};
    this.changedList = [];
    this.ignoredDirs = new Set();
    this.ignoredFiles = new Set();
    this.gitRoot = null;
    this.allFiles = null;
    this.allFilesDirty = false;
    this.indexing = false;
    this.query = "";
    this.onlyChanges = false;
    this.openMode = "tab"; // "tab" | "split"
    this.hoveredPath = null;
    this.activeFile = null;
    this.context = null;
    this.root = null;
    this.on = null;
    this.spaceId = null;
    this.error = null;
    this.limited = false;
    this.loading = false;
    this.wasVisible = false;
    this.rowLimit = 400;
    this.treeRev = 0;
    this.rowCacheKey = "";
    this.cachedRows = [];
    this.lastBumpAt = shared("plus.git.bump") ?? 0;
    this.lastDiscardToken = shared("plus.files.discard")?.token ?? null;

    this.inputLang = getLang();
    this.rebuildingInput = false;
    this.searchFocused = false;
    this.searchInput = this.createSearchInput("");
    if (checking()) return;
    this.wasVisible = this.isPanelVisible() && isWindowVisible();
    this.refresh(cx);
    cx.timer.every(500, (cx) => this.refreshIfDue(cx));
  }

  createSearchInput(value = "") {
    const input = InputState.new({
      placeholder: tr("搜索文件 (支持路径模糊匹配)…", "Search files (fuzzy path match)…"),
      value,
    });
    input.on("change", (_e, cx) => {
      if (this.searchInput !== input) return;
      this.query = input.value().trim();
      this.rowLimit = 400;
      if (this.query && (!this.allFiles || this.allFilesDirty) && !this.indexing) this.loadAllFiles(cx);
      cx.notify();
    });
    input.on("focus", () => {
      if (this.searchInput === input) this.searchFocused = true;
    });
    input.on("blur", () => {
      if (this.searchInput === input) this.searchFocused = false;
    });
    return input;
  }

  isPanelVisible() {
    return isPanelTabVisible("files");
  }

  cancelWatch(context) {
    if (!context?.watch) return;
    const { pending } = context.watch;
    context.watch = null;
    pending?.cancel();
  }

  close() {
    this.cancelWatch(this.context);
    this.context = null;
  }

  saveSnapshot() {
    if (!this.context?.key) return;
    const snapshot = {
      folders: new Set(this.folders),
      entries: new Map(this.entries),
      marks: this.marks,
      folderMarks: this.folderMarks,
      changedList: this.changedList,
      ignoredDirs: new Set(this.ignoredDirs),
      ignoredFiles: new Set(this.ignoredFiles),
      gitRoot: this.context.gitRoot,
      allFiles: this.allFiles,
    };
    lruSet(this.saved, this.context.key, snapshot, 10);
  }

  consumeGitBump() {
    const bumpAt = shared("plus.git.bump") ?? 0;
    if (!bumpAt || bumpAt === this.lastBumpAt) return false;
    this.lastBumpAt = bumpAt;
    if (this.context) {
      this.context.catchUp = true;
      this.context.dirtyAt = Math.max(this.context.dirtyAt, bumpAt + 1);
    }
    return true;
  }

  refreshIfDue(cx) {
    recordTimerTick("plus-files.poll", 500);
    const context = this.context;
    if (!this.isPanelVisible() || !isWindowVisible()) {
      if (context && this.wasVisible) context.catchUp = true;
      this.wasVisible = false;
      this.cancelWatch(context);
      return;
    }
    this.wasVisible = true;
    const bumped = this.consumeGitBump();
    const active = isWindowActive();
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context || !this.current(context)) {
      this.refresh(cx);
      return;
    }
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (this.loading) return;
    const now = Date.now();
    const pollAt = context.pollAt + (backoffMultiplier() - 1) * 10000 + (active ? 0 : 6000);
    const due = bumped
      ? true
      : context.retryAt
        ? now >= context.retryAt
        : context.catchUp || (context.dirtyAt && !context.watch?.timerPending) || now >= pollAt;
    if (due) this.refresh(cx, bumped);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root || !this.isPanelVisible() || !isWindowVisible()) return;
    this.cancelWatch(context);
    const watch = { root, timerPending: false };
    context.watch = watch;
    cx.spawn(async (cx) => {
      try {
        while (this.context === context && context.watch === watch) {
          if (!this.isPanelVisible() || !isWindowVisible()) break;
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          watch.pending = null;
          if (!paths.length || context.watch !== watch || !this.isPanelVisible() || !isWindowVisible()) break;
          if (isOnlyNoisyPaths(paths, root)) continue;
          if (!this.current(context)) break;
          context.dirtyAt = Date.now() + 1;
          this.allFilesDirty = true;
          if (!watch.timerPending) {
            watch.timerPending = true;
            cx.timer.after(isWindowActive() ? 120 : 450, (cx) => {
              watch.timerPending = false;
              if (this.current(context) && context.watch === watch) this.refreshIfDue(cx);
            });
          }
        }
      } catch {} finally {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return Boolean(context) && this.context === context && key() === context.key;
  }

  async loadFolder(path, context, cx) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root.replace(/\/$/, "")}/${path}` : root, on, cx);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(
      path,
      entries
        .slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used)))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)),
    );
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  removeFolder(path) {
    const prefix = `${path}/`;
    for (const folder of this.folders) {
      if (folder === path || folder.startsWith(prefix)) this.folders.delete(folder);
    }
    for (const folder of this.entries.keys()) {
      if (folder === path || folder.startsWith(prefix)) this.entries.delete(folder);
    }
  }

  loadAllFiles(cx) {
    if (!this.root || this.indexing || !this.isPanelVisible() || !isWindowVisible()) return;
    const context = this.context;
    if (!this.current(context) || Date.now() < context.indexRetryAt) return;
    const { cwd: root, on } = context;
    this.allFilesDirty = false;
    this.indexing = true;
    cx.spawn(async (cx) => {
      try {
        const gitRoot = context.gitRoot === undefined ? await resolveGitRoot(root, on) : context.gitRoot;
        if (!this.current(context) || !this.isPanelVisible() || !isWindowVisible()) return;
        const windows = isWindowsExec(on);
        let list = null;
        if (gitRoot) {
          const g = await exec("git", ["--no-optional-locks", "ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, on, timeout: 10000 }).catch(() => null);
          if (g?.code === 0) list = g.stdout.split("\0").filter(Boolean).slice(0, TOTAL);
        } else if (!on && !isWslMode()) {
          try {
            list = await nativeFileIndex(root, windows);
          } catch {
            const data = await daemonFs("index", windows ? toNativePath(root) : root, INDEX_LIMIT, 3500, cx);
            list = data?.files ?? null;
          }
        }
        if (!list && windows) {
          const r = await execPwsh(
            ["-NoProfile", "-Command", WINDOWS_FILE_INDEX],
            { cwd: toNativePath(root), timeout: 10000 },
          );
          if (r.code === 0) list = r.stdout.split(/\r?\n/).filter(Boolean).map(toSlash);
        } else if (!list) {
          const r = await exec(
            "find",
            [".", "-maxdepth", "6", "-type", "f", "-not", "-path", "*/.git/*", "-not", "-path", "*/node_modules/*"],
            { cwd: root, on, timeout: 10000 },
          );
          if (r.code === 0) list = r.stdout.split("\n").filter(Boolean).map((p) => p.replace(/^\.\//, "")).slice(0, INDEX_LIMIT);
        }
        if (!this.current(context)) return;
        if (!list) throw new Error("Unable to index files");
        this.allFiles = list;
        this.treeRev++;
        this.saveSnapshot();
      } catch {
        if (this.current(context)) {
          this.allFilesDirty = true;
          context.indexRetryAt = Date.now() + 5000;
        }
      } finally {
        if (this.context === context) this.indexing = false;
        cx.notify();
      }
    });
  }

  refresh(cx, force = false) {
    const loc = location();
    const { cwd, on, space } = loc;
    const next = JSON.stringify(loc);
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.saveSnapshot();
      this.cancelWatch(this.context);
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, space, gitRoot: saved?.gitRoot, dirtyAt: 0 };
      this.root = cwd;
      this.on = on;
      this.spaceId = space;
      this.entries = saved ? new Map(saved.entries) : new Map();
      this.folders = saved ? new Set(saved.folders) : new Set();
      this.pending = new Set();
      this.marks = saved?.marks ?? {};
      this.folderMarks = saved?.folderMarks ?? {};
      this.changedList = saved?.changedList ?? [];
      this.ignoredDirs = saved ? new Set(saved.ignoredDirs) : new Set();
      this.ignoredFiles = saved ? new Set(saved.ignoredFiles) : new Set();
      this.gitRoot = saved?.gitRoot ?? null;
      this.allFiles = saved?.allFiles ?? null;
      this.allFilesDirty = Boolean(this.allFiles);
      this.indexing = false;
      this.error = null;
      this.limited = false;
      this.loading = false;
      this.rowLimit = 400;
      this.treeRev++;
    }
    const context = this.context;
    const now = Date.now();
    const visible = () => this.isPanelVisible() && isWindowVisible();
    if (!visible()) {
      this.cancelWatch(context);
      context.catchUp = true;
      context.pollAt = now + 10000;
      return;
    }
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.retryAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) {
      if (force) {
        context.catchUp = true;
        context.dirtyAt = now + 1;
      }
      return;
    }
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting || force ? now : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      urgent: force || visiting || context.catchUp,
    };
    const isFastLocal = !on && !isWslMode();
    const canRefresh = () => this.current(context) && visible();
    context.catchUp = false;
    context.retryAt = 0;
    context.pollAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async (cx) => {
      try {
        if (!canRefresh()) return;
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;

        // Phase 1: load root + expanded folders concurrently and paint immediately
        const targets = ["", ...this.folders];
        let cursor = 0;
        let listingSkipped = false;
        const workerCount = Math.min(isFastLocal ? 8 : 2, targets.length);
        const results = await Promise.allSettled(
          Array.from({ length: workerCount }, async () => {
            while (!listingSkipped && cursor < targets.length && canRefresh()) {
              const p = targets[cursor++];
              if (p && !this.folders.has(p)) continue;
              try {
                if (isFastLocal) {
                  await this.loadFolder(p, context, cx);
                } else {
                  const res = await withBgSlot(
                    () => canRefresh() ? this.loadFolder(p, context, cx) : null,
                    { priority: force || visiting || dirtyAtListing ? "normal" : "low", maxHoldMs: 12000, label: "files.dirs" },
                  );
                  listingSkipped ||= res.skipped;
                }
              } catch (e) {
                if (!p) throw e;
                if (this.current(context)) this.removeFolder(p);
              }
            }
          }),
        );
        const failed = results.find((result) => result.status === "rejected");
        if (failed) throw failed.reason;
        if (!canRefresh()) return;
        this.treeRev++;
        this.error = null;
        cx.notify();
        if (listingSkipped) {
          context.retryAt = Date.now() + Math.round(5000 * backoffMultiplier());
          return;
        }

        // Phase 2: load shared Git status and ignored entries.
        if (context.gitRoot === undefined || force) {
          const gitRoot = await resolveGitRoot(cwd, on, { force });
          if (!canRefresh()) return;
          context.gitRoot = gitRoot === null ? null : toSlash(gitRoot);
        }
        this.gitRoot = context.gitRoot ?? null;

        const marks = {};
        const folderMarks = {};
        const changedList = [];
        const ignoredDirs = new Set();
        const ignoredFiles = new Set();
        let covered = dirtyAtListing;

        let gitChangeCount = 0;

        if (context.gitRoot) {
          const gitRoot = context.gitRoot;
          const gitRootLow = gitRoot.toLowerCase();
          const rootSlash = toSlash(cwd).replace(/\/+$/, "");
          const rootLow = rootSlash.toLowerCase();
          const scan = await getRepoStatus(gitRoot, on, { after: request.after, urgent: request.urgent || context.dirtyAt > 0, force });
          if (!canRefresh()) return;
          const { started, pollAt } = scan;
          context.pollAt = pollAt;
          if (scan.skipped || !scan.ok || !scan.parsed) {
            context.retryAt = pollAt;
            this.saveSnapshot();
            return;
          }
          context.lastStatus = started;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          gitChangeCount = countStatusFiles(scan.parsed);

          for (const item of scan.parsed.ignored) {
            const repoRel = toSlash(item).replace(/^\/+/, "").replace(/\/+$/, "");
            if (!repoRel) continue;
            const ignAbs = `${gitRootLow}/${repoRel.toLowerCase()}`;
            ignoredDirs.add(ignAbs);
            if (!item.endsWith("/")) ignoredFiles.add(ignAbs);
          }
          for (const { xy, path } of scan.parsed.entries.slice(0, TOTAL)) {
            const repoRel = toSlash(path).replace(/^\/+/, "");

            let info;
            if (xy.includes("U") || xy === "AA" || xy === "DD") {
              info = { badge: "!", colorKey: "ansi1", staged: true, unstaged: true, untracked: false, repoRel };
            } else if (xy === "??") {
              info = { badge: "U", colorKey: "ansi2", staged: false, unstaged: false, untracked: true, repoRel };
            } else if (xy[0] === "A") {
              info = { badge: "A", colorKey: "ansi2", staged: true, unstaged: xy[1] !== " ", untracked: false, repoRel };
            } else if (xy[0] === "D" || xy[1] === "D") {
              info = { badge: "D", colorKey: "ansi1", staged: xy[0] !== " ", unstaged: xy[1] !== " ", untracked: false, repoRel };
            } else if (xy[0] === "R") {
              info = { badge: "R", colorKey: "ansi4", staged: true, unstaged: xy[1] !== " ", untracked: false, repoRel };
            } else {
              info = { badge: "M", colorKey: "blocked", staged: xy[0] !== " " && xy[0] !== "?", unstaged: xy[1] !== " ", untracked: false, repoRel };
            }

            const absLow = `${gitRootLow}/${repoRel.toLowerCase()}`;
            marks[absLow] = info;

            // Propagate change count & highest-priority color up parent directories
            const segs = repoRel.split("/");
            for (let s = 1; s < segs.length; s++) {
              const dirLow = `${gitRootLow}/${segs.slice(0, s).join("/").toLowerCase()}`;
              const existing = folderMarks[dirLow];
              if (!existing) {
                folderMarks[dirLow] = { count: 1, colorKey: info.colorKey };
              } else {
                existing.count++;
                if ((COLOR_PRIO[info.colorKey] ?? 0) > (COLOR_PRIO[existing.colorKey] ?? 0)) {
                  existing.colorKey = info.colorKey;
                }
              }
            }

            // Track changes under current workspace root for "仅看变更" filter
            const absSlash = `${gitRoot}/${repoRel}`;
            const absNormLow = absSlash.toLowerCase();
            if (absNormLow.startsWith(rootLow + "/")) {
              const relToRoot = absSlash.slice(rootSlash.length + 1);
              const slash = relToRoot.lastIndexOf("/");
              changedList.push({
                relPath: relToRoot,
                name: baseName(relToRoot),
                depth: 0,
                dir: false,
                subLabel: slash > 0 ? relToRoot.slice(0, slash) : "",
              });
            }
          }
          changedList.sort((a, b) => a.relPath.localeCompare(b.relPath));
        }

        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        publishSpaceChangeCount(context.space, gitChangeCount);
        this.marks = marks;
        this.folderMarks = folderMarks;
        this.changedList = changedList;
        this.ignoredDirs = ignoredDirs;
        this.ignoredFiles = ignoredFiles;
        this.treeRev++;
        this.error = null;
        this.saveSnapshot();
      } catch (e) {
        if (this.current(context)) {
          this.error = String(e);
          context.retryAt = context.pollAt;
        }
      } finally {
        if (this.context === context) this.loading = false;
        if (this.current(context) && (context.dirtyAt > 0 || context.catchUp) && visible()) {
          cx.timer.after(80, (cx) => {
            if (this.current(context)) this.refreshIfDue(cx);
          });
        }
        cx.notify();
      }
    });
  }

  executeFileDiscard(req, cx) {
    if (!req?.gitRoot || !req?.repoRelPath) return;
    const { gitRoot, repoRelPath, untracked, on } = req;
    const context = this.context;
    cx.spawn(async (cx) => {
      try {
        const args = untracked ? ["clean", "-f", "--", repoRelPath] : ["checkout", "--", repoRelPath];
        const r = await exec("git", args, { cwd: gitRoot, on });
        if (r.code !== 0) throw new Error(r.stderr || r.stdout || `exit ${r.code}`);
        invalidateRepoStatus(gitRoot, on);
        bumpGitState();
        notify({ title: tr("已丢弃文件更改", "Changes discarded"), body: repoRelPath, level: "success", timeout: 2000 });
        if (this.current(context)) this.refresh(cx, true);
      } catch (e) {
        notify({ title: tr("丢弃更改失败", "Failed to discard changes"), body: String(e.message ?? e), level: "error" });
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      this.removeFolder(path);
      this.treeRev++;
    } else {
      this.folders.add(path);
      this.treeRev++;
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async (cx) => {
          try {
            await this.loadFolder(path, context, cx);
            if (this.current(context)) {
              this.treeRev++;
              this.saveSnapshot();
            }
          } catch (e) {
            if (this.current(context)) this.error = String(e);
          } finally {
            if (this.context === context) this.pending.delete(path);
            cx.notify();
          }
        });
      }
    }
    cx.notify();
  }

  openFile(relPath, { splitOverride = null, forceNewTab = false } = {}) {
    this.activeFile = relPath;
    const split = splitOverride !== null ? splitOverride : this.openMode === "split";
    openViewerTabOrPane({ root: this.root, file: relPath, on: this.on, split, forceNewTab });
  }

  isIgnored(absLower) {
    if (!this.ignoredFiles.size && !this.ignoredDirs.size) return false;
    if (this.ignoredFiles.has(absLower) || this.ignoredDirs.has(absLower)) return true;
    for (const dirLow of this.ignoredDirs) {
      if (absLower.startsWith(dirLow + "/")) return true;
    }
    return false;
  }

  repoRelFor(absSlash) {
    if (!this.gitRoot) return null;
    const gLow = this.gitRoot.toLowerCase();
    const aLow = absSlash.toLowerCase();
    if (aLow === gLow) return "";
    if (aLow.startsWith(gLow + "/")) return absSlash.slice(this.gitRoot.length + 1);
    return null;
  }

  fileRow(row, t) {
    const { relPath, name, depth, dir, subLabel, absPath, dragPath, ignored, mark, folderMark, repoRel, fileIcon } = row;
    const hovered = this.hoveredPath === relPath;
    const selected = this.activeFile === relPath;

    const quick = (id, iconName, tip, fn) =>
      div()
        .id(id)
        .size(20)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .tooltip(tip)
        .hover((s) => s.bg(t.raised).text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => {
          cx.stop_propagation();
          fn();
        })
        .child(svg(`mods/plus-files/assets/${iconName}.svg`).size(12));

    const open = this.folders.has(relPath);
    const nameColor = ignored ? t.dim : mark?.badge === "D" ? t.ansi1 : t.foreground;
    const iconColor = ignored ? t.dim : row.isMd ? t.accent : row.isImg ? t.ansi5 : t.muted;

    return h_flex()
      .id(`file-${relPath}`)
      .h(28)
      .flex_none()
      .pl(8 + depth * 16)
      .pr(6)
      .gap(6)
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .when(Boolean(dragPath), (el) => el.drag_paths([dragPath], { on: this.on }))
      .on_hover((on, cx) => {
        const next = on ? relPath : this.hoveredPath === relPath ? null : this.hoveredPath;
        if (next !== this.hoveredPath) {
          this.hoveredPath = next;
          cx.notify();
        }
      })
      .on_click((e, cx) => {
        if (dir) this.toggle(relPath, cx);
        else {
          const flip = Boolean(e.modifiers?.control || e.modifiers?.alt);
          const split = (this.openMode === "split") !== flip;
          this.openFile(relPath, { splitOverride: split, forceNewTab: Boolean(e.modifiers?.shift) });
        }
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({
          mod: "plus-menu",
          kind: "popup",
          width: 248,
          height: 340,
          props: {
            tab: "file",
            target: {
              root: this.root,
              relPath,
              absPath,
              dir,
              on: this.on,
              spaceId: this.spaceId,
              gitInfo: {
                gitRoot: this.gitRoot,
                repoRel,
                ignored,
                mark: mark ?? null,
                hasFolderChanges: Boolean(folderMark),
              },
            },
          },
        });
      })
      .child(
        dir
          ? svg(`mods/plus-files/assets/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim)
          : div().w(12).flex_none(),
      )
      .child(svg(`mods/plus-files/assets/${fileIcon}.svg`).size(14).flex_none().text_color(iconColor))
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(6)
          .items_center()
          .child(div().truncate().text_color(nameColor).child(name))
          .when(Boolean(subLabel), (el) =>
            el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(subLabel)),
          ),
      )
      .when(hovered && !dir, (el) =>
        el
          .when(Boolean(mark && !ignored && mark.repoRel), (row) =>
            row.child(
              quick("f-df-" + relPath, "git-compare", tr("查看 Git 变更 (Diff)", "View Git diff"), () =>
                openDiffTab(this.spaceId, mark.repoRel, mark.staged && !mark.unstaged ? "staged" : "unstaged"),
              ),
            ),
          )
          .when(Boolean(!mark && repoRel && !ignored), (row) =>
            row.child(
              quick("f-gh-" + relPath, "clock", tr("查看文件 Git 提交历史", "View file Git history"), () =>
                openDiffTab(this.spaceId, repoRel, "history"),
              ),
            ),
          )
          .child(quick(`f-sp-${relPath}`, "split-right", tr("在右侧分屏打开", "Open in split right"), () => this.openFile(relPath, { splitOverride: true })))
          .child(quick(`f-ag-${relPath}`, "send", tr("将 @路径 发送给 Agent", "Send @path to Agent"), () => sendToActiveAgent(`@${relPath} `, this.spaceId))),
      )
      .when(hovered && dir && repoRel !== null && !ignored, (el) =>
        el.child(
          quick(`f-dh-${relPath}`, "clock", tr("查看此目录 Git 提交历史", "View folder Git history"), () =>
            openDiffTab(this.spaceId, repoRel || ".", "history"),
          ),
        ),
      )
      .when(ignored, (el) =>
        el.child(
          div()
            .px(4)
            .text_size(10.5)
            .text_color(t.dim)
            .tooltip(tr("已被 .gitignore 忽略", "Ignored by .gitignore"))
            .child("I"),
        ),
      )
      .when(!ignored && dir && Boolean(folderMark), (el) =>
        el.child(
          div()
            .px(4)
            .text_size(open ? 10 : 10.5)
            .font_medium()
            .text_color(t[folderMark.colorKey] ?? t.blocked)
            .tooltip(tr(`包含 ${folderMark.count} 个 Git 变更文件`, `${folderMark.count} changed ${folderMark.count === 1 ? "file" : "files"} in Git`))
            .child(open ? "●" : `● ${folderMark.count}`),
        ),
      )
      .when(!ignored && !dir && Boolean(mark), (el) =>
        el.child(
          div()
            .px(4)
            .text_size(11)
            .font_medium()
            .text_color(t[mark.colorKey] ?? t.blocked)
            .tooltip(MARK_TIPS[mark.badge] ? tr(MARK_TIPS[mark.badge].zh, MARK_TIPS[mark.badge].en) : tr("Git 已修改", "Git modified"))
            .child(mark.badge),
        ),
      );
  }

  treeDescriptors(prefix, depth, out) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
      out.push({ relPath, name: entry.name, depth, dir: entry.dir, subLabel: null });
      if (entry.dir && this.folders.has(relPath)) this.treeDescriptors(relPath, depth + 1, out);
    }
    return out;
  }

  searchDescriptors() {
    const q = this.query;
    const files = this.allFiles ?? [];
    const scored = [];
    for (const rel of files) {
      const name = baseName(rel);
      const ns = fuzzyScore(name, q);
      const ps = fuzzyScore(rel, q);
      const best = Math.max(ns > 0 ? ns + 200 : -1, ps);
      if (best > 0) scored.push({ rel, name, score: best });
    }
    scored.sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel));
    return scored.slice(0, 120).map((it) => {
      const idx = it.rel.lastIndexOf("/");
      const parent = idx > 0 ? it.rel.slice(0, idx) : "";
      return { relPath: it.rel, name: it.name, depth: 0, dir: false, subLabel: parent };
    });
  }

  visibleRows() {
    const cacheKey = `${this.treeRev}|${this.query}|${this.onlyChanges}|${this.allFiles?.length ?? -1}`;
    if (cacheKey === this.rowCacheKey) return this.cachedRows;
    let raw;
    if (this.query) raw = this.searchDescriptors();
    else if (this.onlyChanges) raw = this.changedList;
    else raw = this.treeDescriptors("", 0, []);

    const rootSlash = toSlash(this.root || "");
    const next = raw.map((it) => {
      const absSlash = `${rootSlash}/${it.relPath}`;
      const absKey = absSlash.toLowerCase();
      const absPath = joinPath(this.root, it.relPath);
      const dragPath = !it.dir ? (isWindowsExec(this.on) ? toNativePath(absPath) : absPath) : null;
      const ignored = this.isIgnored(absKey);
      const mark = !it.dir ? (this.marks[absKey] ?? null) : null;
      const folderMark = it.dir ? (this.folderMarks[absKey] ?? null) : null;
      const repoRel = this.repoRelFor(absSlash);
      const isMd = !it.dir && /\.(md|mdx|markdown)$/i.test(it.name);
      const isImg = !it.dir && /\.(png|apng|jpe?g|jpe|jfif|webp|gif|svg|bmp|dib|ico|cur|tiff?|avif|heic|heif|jxl|dds|tga|qoi|psd|exr|hdr|jxr|wdp|hdp|kra|ora|p[bgpn]m|pam|cr[23]|nef|arw|dng|raf|orf|rw2|pef|srw|rwl)$/i.test(it.name);
      const fileIcon = it.dir ? "folder" : isMd ? "file-text" : isImg ? "image" : "file";
      return { ...it, absPath, dragPath, ignored, mark, folderMark, repoRel, isMd, isImg, fileIcon };
    });
    this.rowCacheKey = cacheKey;
    this.cachedRows = next;
    return next;
  }

  render(cx) {
    if (this.inputLang !== getLang() && !this.rebuildingInput) {
      this.rebuildingInput = true;
      cx.spawn(async (cx) => {
        try {
          await cx.sleep(1);
          const val = this.searchInput?.value() ?? "";
          const wasFocused = this.searchFocused;
          const oldInput = this.searchInput;
          const nextInput = this.createSearchInput(val);
          this.searchInput = nextInput;
          oldInput?.release();
          if (wasFocused) nextInput.focus();
          this.inputLang = getLang();
        } finally {
          this.rebuildingInput = false;
          cx.notify();
        }
      });
    }

    const visible = this.isPanelVisible() && isWindowVisible();
    const becameVisible = visible && !this.wasVisible;
    this.wasVisible = visible;
    if (!visible) this.cancelWatch(this.context);
    if (becameVisible) this.allFilesDirty = true;

    const bumped = this.consumeGitBump();

    const disc = shared("plus.files.discard");
    if (disc?.token && disc.token !== this.lastDiscardToken) {
      this.lastDiscardToken = disc.token;
      this.executeFileDiscard(disc, cx);
    }

    const visiting = key() !== this.context?.key;
    if (visible && (becameVisible || bumped)) this.refresh(cx, true);
    else if (visiting) this.refresh(cx);
    else if (visible) this.refreshIfDue(cx);
    if (this.query && (!this.allFiles || this.allFilesDirty) && !this.indexing) this.loadAllFiles(cx);

    const t = theme();
    const toolBtn = (id, iconName, tip, fn) =>
      div()
        .id(id)
        .size(24)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(5)
        .text_color(t.muted)
        .cursor_pointer()
        .tooltip(tip)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(fn)
        .child(svg(`mods/plus-files/assets/${iconName}.svg`).size(13.5));

    const searching = Boolean(this.query);
    const rows = this.visibleRows();
    const shownRows = rows.slice(0, this.rowLimit);
    const remaining = rows.length - shownRows.length;
    const changedCount = this.changedList.length;

    const bare = props()?.bare === true;
    return v_flex()
      .id("plus-files")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .bg(t.background)
      .when(!bare, (el) => el.rounded(10).border_1().border_color(t.border))
      .text_color(t.foreground)
      .text_size(13)
      .child(
        h_flex()
          .h(bare ? 32 : 40)
          .flex_none()
          .px(12)
          .gap(6)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(div().font_semibold().child(tr("文件", "Files")))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).tooltip(this.root || "").child(shortPath(this.root || "")))
          .when(Boolean(this.gitRoot), (el) =>
            el.child(
              div()
                .id("files-git-filter")
                .px(6)
                .py(2)
                .rounded(5)
                .border_1()
                .border_color(this.onlyChanges ? t.accent : t.border)
                .bg(this.onlyChanges ? withAlpha(t.accent, "22") : t.raised)
                .text_size(10.5)
                .text_color(this.onlyChanges ? t.foreground : changedCount > 0 ? t.accent : t.muted)
                .cursor_pointer()
                .tooltip(tr("仅显示存在 Git 更改的文件", "Show only files with Git changes"))
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => {
                  this.onlyChanges = !this.onlyChanges;
                  this.rowLimit = 400;
                  cx.notify();
                })
                .child(changedCount > 0 ? tr(`变更 (${changedCount})`, `Changes (${changedCount})`) : tr("变更", "Changes")),
            ),
          )
          .child(
            div()
              .id("files-mode")
              .px(6)
              .py(2)
              .rounded(5)
              .border_1()
              .border_color(t.border)
              .bg(t.raised)
              .text_size(10.5)
              .text_color(t.muted)
              .cursor_pointer()
              .tooltip(tr("点击切换文件打开方式（新标签 / 右侧分屏）", "Toggle open mode (Tab / Split)"))
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => {
                this.openMode = this.openMode === "tab" ? "split" : "tab";
                cx.notify();
              })
              .child(this.openMode === "tab" ? tr("新标签", "Tab") : tr("分屏", "Split")),
          )
          .child(
            toolBtn("files-collapse", "collapse-all", tr("全部折叠", "Collapse all"), (_e, cx) => {
              this.folders.clear();
              this.treeRev++;
              cx.notify();
            }),
          )
          .child(
            toolBtn("files-refresh", "refresh", tr("刷新目录", "Refresh"), (_e, cx) => {
              this.allFilesDirty = true;
              if (this.context) this.context.indexRetryAt = 0;
              this.refresh(cx, true);
            }),
          )
          .when(Boolean(this.root) && !this.on, (el) =>
            el.child(toolBtn("files-explorer", "folder-open", tr("在资源管理器打开", "Open in Explorer"), () => openInExplorer(this.root, this.on))),
          ),
      )
      .child(
        h_flex()
          .h(34)
          .flex_none()
          .px(8)
          .py(4)
          .border_b(1)
          .border_color(t.border)
          .child(
            h_flex()
              .size_full()
              .px(8)
              .gap(6)
              .items_center()
              .rounded(7)
              .border_1()
              .border_color(t.border)
              .bg(t.chrome)
              .child(svg("mods/plus-files/assets/search.svg").size(12.5).text_color(t.dim))
              .child(Input.new(this.searchInput).flex_1().h_full().text_size(12).text_color(t.foreground))
              .when(searching, (el) =>
                el.child(
                  div()
                    .id("files-clear-q")
                    .px(3)
                    .cursor_pointer()
                    .text_size(11)
                    .text_color(t.dim)
                    .hover((s) => s.text_color(t.foreground))
                    .on_click((_e, cx) => {
                      this.searchInput.set_value("");
                      this.query = "";
                      cx.notify();
                    })
                    .child("×"),
                ),
              ),
          ),
      )
      .child(
        v_flex()
          .id("files-tree")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .p(6)
          .gap(1)
          .children(shownRows.map((it) => this.fileRow(it, t)))
          .when(remaining > 0, (el) =>
            el.child(
              div()
                .id("files-load-more")
                .h(28)
                .px(10)
                .flex()
                .items_center()
                .rounded(6)
                .cursor_pointer()
                .text_size(11.5)
                .text_color(t.accent)
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => {
                  this.rowLimit += 400;
                  cx.notify();
                })
                .child(tr(`显示更多（剩余 ${remaining} 项）…`, `Show more (${remaining} remaining)…`)),
            ),
          )
          .when(rows.length === 0, (el) =>
            el.child(
              div()
                .p(8)
                .text_size(12)
                .text_color(t.dim)
                .child(
                  searching
                    ? this.indexing
                      ? tr("正在索引文件…", "Indexing files…")
                      : tr("没有匹配的文件", "No matching files")
                    : this.onlyChanges
                      ? tr("当前工作区无未提交变更", "No uncommitted changes in workspace")
                      : this.error ||
                        (this.loading
                          ? tr("正在加载文件…", "Loading files…")
                          : this.root
                            ? tr("目录为空", "Empty folder")
                            : tr("未绑定目录", "No folder bound")),
                ),
            ),
          ),
      )
      .when(this.limited && !searching && !this.onlyChanges, (el) =>
        el.child(
          div()
            .px(10)
            .py(4)
            .flex_none()
            .border_t(1)
            .border_color(t.border)
            .text_size(11)
            .text_color(t.dim)
            .child(tr("文件列表已限制为单目录最多 500 项、总计 5,000 项", "List capped at 500 items per folder and 5,000 total")),
        ),
      );
  }
}
