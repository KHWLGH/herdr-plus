import * as fs from "fs/promises";
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import {
  spaces,
  panes,
  exec,
  watchFolder,
  theme,
  settings,
  props,
  shared,
  setShared,
  appHome,
  notify,
  nextCommand,
  checking,
} from "herdr";
import {
  baseName,
  bumpGitState,
  confirmIfNeeded,
  dockGitToSidebar,
  effectiveSpaceFolder,
  joinPath,
  openViewerTabOrPane,
  sendToActiveAgent,
  toSlash,
  withAlpha,
} from "./shared/utils.js";
import { readTextFileSmart } from "./shared/text-file.js";
import {
  buildHunkPatch,
  buildSideBySideRows,
  buildUnifiedRows,
  parseUnifiedDiff,
  tokenizeCodeSyntax,
} from "./shared/diff-engine.js";
import { layoutGitGraph, parseGitGraphLog } from "./shared/git-graph.js";
import { tr, getLang } from "./shared/i18n.js";
import { isOnlyNoisyPaths, isWindowActive, isWindowVisible, lruSet, withBgSlot } from "./shared/perf-guard.js";
import { countStatusFiles, GIT_DIFF_READ, getRepoStatus, invalidateRepoStatus, publishSpaceChangeCount, resolveGitRoot } from "./shared/git-cache.js";

const textOf = (v) => (v && typeof v === "object" ? tr(v.zh, v.en) : v);

const ROW_H = 22;
const SIDEBAR_PAGE_SIZE = 150;

async function readGit(args, cwd, on) {
  const { skipped, value } = await withBgSlot(
    () => exec("git", [...GIT_DIFF_READ, ...args], { cwd, on, timeout: 12000 }),
    { maxHoldMs: 13000, label: "diff.git" },
  );
  if (skipped) throw new Error(tr("Git 正忙，请重试", "Git is busy. Try again."));
  return value;
}

const toMono = (s) => (s ? String(s).replace(/ /g, "\u00A0") : "\u00A0");

function renderFilePathLabel(filePath, t, maxNameW = 135) {
  const slash = filePath.lastIndexOf("/");
  const fName = slash >= 0 ? filePath.slice(slash + 1) : filePath;
  const fDir = slash >= 0 ? filePath.slice(0, slash) : "";
  return h_flex()
    .flex_1()
    .min_w(0)
    .gap(5)
    .items_baseline()
    .child(div().max_w(maxNameW).truncate().text_size(12).text_color(t.foreground).child(fName))
    .when(Boolean(fDir), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(fDir)));
}

function parseNumstatMap(stdout) {
  const map = Object.create(null);
  for (const line of String(stdout ?? "").split("\0")) {
    const [a, d, ...parts] = line.split("\t");
    if (!parts.length) continue;
    map[toSlash(parts.join("\t"))] = { add: Number(a) || 0, del: Number(d) || 0, binary: a === "-" };
  }
  return map;
}

export default class PlusDiff extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.root = null;
    this.on = null;
    this.spaceId = null;
    this.contextKey = "";
    this.repoRequest = null;
    this.statusRequest = null;
    this.graphRequest = null;
    this.watch = null;
    this.watchDebounce = null;
    this.dirtyAt = 0;
    this.lastRefreshAt = 0;
    this.wasVisible = false;
    this.branch = "";
    this.headOid = "";
    this.ahead = 0;
    this.behind = 0;

    // Top-level mode: "working" | "graph"
    this.tab = "working";
    this.viewMode = "split"; // "split" | "unified"
    this.fullContext = false;
    this.panelWidth = 1000;

    // Working Tree state
    this.staged = [];
    this.unstaged = [];
    this.totalChanges = 0;
    this.sidebarFileLimit = SIDEBAR_PAGE_SIZE;
    this.foldStaged = false;
    this.foldUnstaged = false;
    this.workingSelection = null; // { path, section: "staged" | "unstaged" }
    this.commitMsg = "";
    this.hoveredWorkingRow = null;

    // Git Graph state
    this.graphAllBranches = true;
    this.graphFilter = "";
    this.graphCommits = [];
    this.graphLayout = [];
    this.graphHeadOid = "";
    this.graphStale = true;
    this.selectedCommit = null; // commit object
    this.commitFiles = [];
    this.selectedCommitFile = null;
    this.commitFilesCache = new Map();
    this.commitDiffCache = new Map();

    // Active Diff state
    this.hunks = [];
    this.sideRows = [];
    this.uniRows = [];
    this.rowLimit = 500;
    this.loading = false;
    this.loadingDiff = false;
    this.diffGen = 0;
    this.busy = false;
    this.error = null;
    this.diffMessage = null;
    this.lastBumpAt = shared("plus.git.bump") ?? 0;
    this.lastDiscardToken = null;
    this.lastDiscardAllToken = null;
    this.composer = null; // { key, file, side, line, codeLine }
    this.historyPath = null;

    this.inputLang = getLang();
    this.rebuildingInputs = false;
    this.commitInput = this.createCommitInput();
    this.graphSearchInput = this.createGraphSearchInput();
    this.commentInput = this.createCommentInput();

    const p = props() ?? {};
    const initReq = shared("plus.diff.request");
    this.lastReqAt =
      p.file || p.scope || p.commitSha || !initReq?.at || Date.now() - initReq.at > 5000
        ? (initReq?.at ?? 0)
        : 0;
    this.requestedCommitSha = p.commitSha ?? null;
    if (p.scope === "history") {
      this.tab = "graph";
      this.historyPath = p.file || null;
      if (p.file) this.selectedCommitFile = p.file;
    } else if (p.scope === "commit" || p.scope === "branch" || p.commitSha) {
      this.tab = "graph";
      if (p.file) this.selectedCommitFile = p.file;
    } else if (p.file) {
      this.workingSelection = { path: p.file, section: p.scope === "staged" ? "staged" : "unstaged" };
    }

    if (checking()) return;

    this.wasVisible = this.isTabVisible();
    cx.timer.every(1000, (cx) => this.pollTick(cx));

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") this.handle.focus();
        cx.notify();
      }
    });

    this.loadRepo(cx);
  }

  createCommitInput(value = "") {
    const input = InputState.new({
      placeholder: tr("输入提交说明…", "Commit message…"),
      value,
    });
    input.on("change", (_e, cx) => {
      if (this.commitInput !== input) return;
      const had = Boolean(this.commitMsg.trim());
      this.commitMsg = input.value();
      if (had !== Boolean(this.commitMsg.trim())) cx.notify();
    });
    input.on("submit", (_e, cx) => {
      if (this.commitInput !== input) return;
      this.commitChanges(cx);
    });
    return input;
  }

  createGraphSearchInput(value = "") {
    const input = InputState.new({
      placeholder: tr("搜索提交信息 / 作者 / 分支 / SHA…", "Search commits / author / branch / SHA…"),
      value,
    });
    input.on("change", (_e, cx) => {
      if (this.graphSearchInput !== input) return;
      this.graphFilter = input.value().trim().toLowerCase();
      cx.notify();
    });
    return input;
  }

  createCommentInput(value = "") {
    const input = InputState.new({
      placeholder: tr(
        "输入审查批注 (Enter 保存，Ctrl+Enter 立即发给 Agent，Esc 取消)…",
        "Write a review comment (Enter to save, Ctrl+Enter to send to Agent, Esc to cancel)…",
      ),
      value,
    });
    input.on("submit", (e, cx) => {
      if (this.commentInput !== input) return;
      this.submitComment(Boolean(e?.secondary), cx);
    });
    return input;
  }

  resolveSpace() {
    const p = props() ?? {};
    const sp = spaces();
    if (p.spaceId) {
      const exact = sp.find((s) => s.id === p.spaceId);
      if (exact) return exact;
    }
    return sp.find((s) => s.active) ?? sp[0] ?? null;
  }

  commentStorageKey() {
    return this.root ? `${this.on ?? "local"}:${toSlash(this.root)}` : "default";
  }

  allRepoComments() {
    const store = shared("plus.diff.comments") ?? {};
    return store[this.commentStorageKey()] ?? [];
  }

  saveRepoComments(list) {
    const k = this.commentStorageKey();
    const store = { ...(shared("plus.diff.comments") ?? {}) };
    store[k] = list;
    setShared("plus.diff.comments", store);
  }

  isTabVisible() {
    if (!isWindowVisible()) return false;
    const p = props() ?? {};
    const sp = spaces();
    const targetSpace = p.spaceId ? sp.find((space) => space.id === p.spaceId) : sp.find((space) => space.active);
    if (!targetSpace?.active) return false;
    const tab = targetSpace.tabs?.find((tb) => tb.active);
    return Boolean(tab && panes().some((pane) => pane.tab === tab.id && pane.mod === "plus-diff"));
  }

  consumeGitBump() {
    const bumpAt = shared("plus.git.bump") ?? 0;
    if (!bumpAt || bumpAt === this.lastBumpAt) return false;
    this.lastBumpAt = bumpAt;
    this.graphStale = true;
    this.dirtyAt = Math.max(this.dirtyAt, bumpAt + 1);
    return true;
  }

  cancelWatch() {
    const pending = this.watch?.pending;
    this.watch = null;
    this.watchDebounce = null;
    pending?.cancel();
  }

  close() {
    this.cancelWatch();
    this.repoRequest = this.statusRequest = this.graphRequest = null;
    this.diffGen++;
  }

  ensureWatch(root, cx) {
    if (this.on || !root || !this.isTabVisible()) {
      this.cancelWatch();
      return;
    }
    if (this.watch?.root === root) return;
    this.cancelWatch();
    const watch = { root, pending: watchFolder(root) };
    this.watch = watch;
    cx.spawn(async (cx) => {
      try {
        while (this.watch === watch) {
          const paths = await watch.pending;
          watch.pending = null;
          if (this.watch !== watch || !paths.length || !this.isTabVisible()) break;
          watch.pending = watchFolder(root);
          if (isOnlyNoisyPaths(paths, root)) continue;
          this.dirtyAt = Date.now() + 1;
          const debounce = {};
          this.watchDebounce = debounce;
          cx.timer.after(isWindowActive() ? 150 : 500, (cx) => {
            if (this.watchDebounce !== debounce) return;
            this.watchDebounce = null;
            this.pollTick(cx);
          });
        }
      } catch {} finally {
        if (this.watch === watch) this.cancelWatch();
      }
    });
  }

  pollTick(cx, { bumped: alreadyBumped = false } = {}) {
    const visible = this.isTabVisible();
    const becameVisible = visible && !this.wasVisible;
    this.wasVisible = visible;
    if (!visible) {
      this.cancelWatch();
      this.windowActive = false;
      return;
    }
    const bumped = this.consumeGitBump() || alreadyBumped;
    const active = isWindowActive();
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (becameVisible || refocused) this.dirtyAt = Math.max(this.dirtyAt, Date.now());
    this.ensureWatch(this.root, cx);
    if (this.busy || this.repoRequest || (!bumped && this.watchDebounce)) return;
    if (this.dirtyAt || Date.now() - this.lastRefreshAt >= 8000) this.loadRepo(cx, { silent: true });
  }

  loadRepo(cx, { silent = false, force = false } = {}) {
    const p = props() ?? {};
    const space = this.resolveSpace();
    const spaceId = space?.id ?? null;
    const on = space?.machine ?? null;
    const folder = p.root || effectiveSpaceFolder(space, panes());
    const key = JSON.stringify([spaceId, on, folder]);
    if (silent && (this.busy || this.repoRequest)) return;
    if (this.contextKey !== key) {
      this.cancelWatch();
      this.contextKey = key;
      this.root = null;
      this.headOid = this.graphHeadOid = "";
      this.graphStale = true;
      this.diffGen++;
      this.loadingDiff = false;
    }
    this.spaceId = spaceId;
    this.on = on;
    this.lastRefreshAt = Date.now();
    if (!silent) this.sidebarFileLimit = SIDEBAR_PAGE_SIZE;
    if (!folder) {
      this.repoRequest = this.statusRequest = this.graphRequest = null;
      this.loading = false;
      this.dirtyAt = 0;
      this.error = { zh: "当前工作区没有关联目录", en: "Current workspace has no linked folder" };
      if (silent) cx.notify();
      return;
    }
    if (!silent) {
      this.loading = true;
      this.error = null;
      this.graphStale = true;
      this.graphRequest = null;
    }
    const request = {};
    this.repoRequest = request;
    this.statusRequest = null;
    cx.spawn(async (cx) => {
      try {
        const root = await resolveGitRoot(folder, on, { force });
        if (this.repoRequest !== request) return;
        if (this.root !== root) {
          this.cancelWatch();
          this.root = root;
          this.headOid = this.graphHeadOid = "";
          this.graphStale = true;
          this.diffGen++;
          this.loadingDiff = false;
        }
        if (!root) {
          this.dirtyAt = 0;
          this.error = { zh: "当前目录不是 Git 仓库", en: "Current directory is not a Git repository" };
          publishSpaceChangeCount(this.spaceId, 0);
          return;
        }
        this.ensureWatch(root, cx);
        await this.refreshWorking(cx, { force, urgent: !silent || this.dirtyAt > 0 });
      } catch (e) {
        if (this.repoRequest === request && !silent) this.error = String(e.message ?? e);
      } finally {
        if (this.repoRequest === request) {
          this.repoRequest = null;
          this.loading = false;
          cx.notify();
        }
      }
    });
  }

  async refreshWorking(cx, { force = false, urgent = false, progressive = true } = {}) {
    if (!this.root) return;
    const { root, on, contextKey } = this;
    const request = {};
    this.statusRequest = request;
    const current = () => this.statusRequest === request && this.contextKey === contextKey && this.root === root;
    const git = (args) => readGit(args, root, on);

    const scan = await getRepoStatus(root, on, { after: this.dirtyAt, urgent, force });
    if (!current()) return;
    if (scan.skipped) {
      this.dirtyAt = Date.now() + 1;
      if (!force) return;
      throw new Error(tr("Git 正忙，请重试", "Git is busy. Try again."));
    }
    if (this.dirtyAt <= scan.started) this.dirtyAt = 0;
    if (!scan.ok) throw scan.error ?? new Error(scan.stderr || `Git status failed (${scan.code})`);

    const { parsed } = scan;
    const staged = [];
    const unstaged = [];

    for (const { xy, path } of parsed.entries) {
      if (xy === "??") {
        unstaged.push({ path, status: "A", fresh: true, add: 0, del: 0, binary: false });
        continue;
      }
      if (xy[0] !== " " && xy[0] !== "?") {
        staged.push({ path, status: xy[0], fresh: false, add: 0, del: 0, binary: false });
      }
      if (xy[1] !== " ") {
        unstaged.push({ path, status: xy[1], fresh: false, add: 0, del: 0, binary: false });
      }
    }

    const previousBranch = typeof this.branch === "string" ? this.branch : "";
    this.branch = parsed.branch || { zh: "(游离 HEAD)", en: "(Detached HEAD)" };
    this.ahead = parsed.ahead;
    this.behind = parsed.behind;
    this.headOid = parsed.oid;
    if (this.headOid !== this.graphHeadOid || parsed.branch !== previousBranch) this.graphStale = true;
    const totalChanges = countStatusFiles(parsed);
    this.staged = staged;
    this.unstaged = unstaged;
    this.totalChanges = totalChanges;
    this.error = null;

    publishSpaceChangeCount(this.spaceId, totalChanges);

    const previousSelection = this.workingSelection;
    if (this.workingSelection) {
      const pool = this.workingSelection.section === "staged" ? staged : unstaged;
      if (!pool.some((f) => f.path === this.workingSelection.path)) {
        this.workingSelection = null;
      }
    }
    if (!this.workingSelection) {
      if (unstaged.length) this.workingSelection = { path: unstaged[0].path, section: "unstaged" };
      else if (staged.length) this.workingSelection = { path: staged[0].path, section: "staged" };
    }
    if (progressive) cx.notify();

    const refreshDiff = async () => {
      const previousCommit = this.selectedCommit?.sha;
      const previousCommitFile = this.selectedCommitFile;
      if (this.tab === "graph") {
        if (!this.graphStale && !force) return;
        await this.refreshGraph(cx, { silent: !this.loading && !force });
      }
      const sameSelection = this.tab === "working"
        ? this.workingSelection === previousSelection
        : this.selectedCommit?.sha === previousCommit && this.selectedCommitFile === previousCommitFile;
      if (current()) await this.loadActiveDiff(cx, {
        silent: !this.loading && !force && sameSelection,
      });
    };
    const [stagedRes, unstagedRes] = await Promise.all([
      staged.length ? git(["diff", "--cached", "--numstat", "-z", "--no-renames"]).catch(() => null) : null,
      unstaged.some((f) => !f.fresh) ? git(["diff", "--numstat", "-z", "--no-renames"]).catch(() => null) : null,
      refreshDiff(),
    ]);
    if (!current()) return;
    for (const [files, res] of [[staged, stagedRes], [unstaged, unstagedRes]]) {
      if (res?.code !== 0) continue;
      const stats = parseNumstatMap(res.stdout);
      for (const file of files) if (!file.fresh && stats[file.path]) Object.assign(file, stats[file.path]);
    }
    cx.notify();
  }

  async refreshGraph(cx, { silent = false } = {}) {
    if (!this.root) return;
    const { root, on, contextKey, headOid } = this;
    const request = {};
    this.graphRequest = request;
    const args = [
      "log",
      ...(this.graphAllBranches ? ["--all"] : []),
      "--topo-order",
      "-n",
      "200",
      "--format=%H%x09%h%x09%P%x09%D%x09%an%x09%cr%x09%s",
      ...(this.historyPath && this.historyPath !== "." ? ["--", this.historyPath] : []),
    ];
    const r = await readGit(args, root, on).catch(() => null);
    if (this.graphRequest !== request || this.contextKey !== contextKey || this.root !== root) return;
    if (!r || r.code !== 0) {
      if (!silent) {
        this.graphCommits = [];
        this.graphLayout = [];
        this.selectedCommit = null;
        this.commitFiles = [];
      }
      this.graphStale = true;
      return;
    }
    const commits = parseGitGraphLog(r.stdout);
    this.graphCommits = commits;
    this.graphLayout = layoutGitGraph(commits);
    this.graphHeadOid = headOid;
    this.graphStale = this.headOid !== headOid;

    if (this.requestedCommitSha) {
      const reqMatch = commits.find((c) => c.sha === this.requestedCommitSha);
      this.requestedCommitSha = null;
      this.selectedCommit = reqMatch ?? commits[0] ?? null;
    } else if (this.selectedCommit) {
      const match = commits.find((c) => c.sha === this.selectedCommit.sha);
      this.selectedCommit = match ?? commits[0] ?? null;
    } else {
      this.selectedCommit = commits[0] ?? null;
    }
    if (this.selectedCommit) {
      await this.loadCommitFiles(this.selectedCommit.sha);
    } else {
      this.commitFiles = [];
      this.selectedCommitFile = null;
    }
  }

  async loadCommitFiles(sha) {
    if (!this.root || !sha) return;
    const { root, on, contextKey } = this;
    const key = `${root}|${sha}`;
    let files = this.commitFilesCache.get(key);
    if (files) {
      lruSet(this.commitFilesCache, key, files, 30);
    } else {
      const git = (args) => readGit(args, root, on);
      const [ns, st] = await Promise.all([
        git(["diff-tree", "--no-commit-id", "--numstat", "-z", "-r", "--root", sha]),
        git(["diff-tree", "--no-commit-id", "--name-status", "-z", "-r", "--root", sha]),
      ]);
      const stats = ns.code === 0 ? parseNumstatMap(ns.stdout) : Object.create(null);
      const toks = st.code === 0 ? st.stdout.split("\0").filter(Boolean) : [];
      files = [];
      for (let i = 0; i + 1 < toks.length; i += 2) {
        const code = toks[i][0] || "M";
        const path = toks[i + 1];
        const s = stats[toSlash(path)] ?? { add: 0, del: 0, binary: false };
        files.push({ path, status: code, fresh: false, ...s });
      }
      if (ns.code === 0 && st.code === 0) lruSet(this.commitFilesCache, key, files, 30);
    }
    if (this.contextKey !== contextKey || this.root !== root || this.selectedCommit?.sha !== sha) return;
    this.commitFiles = files;
    if (!this.selectedCommitFile || !files.some((f) => f.path === this.selectedCommitFile)) {
      const histMatch = this.historyPath
        ? files.find((f) => f.path === this.historyPath) ??
          files.find((f) => f.path.startsWith(this.historyPath + "/"))
        : null;
      this.selectedCommitFile = histMatch?.path ?? files[0]?.path ?? null;
    }
  }

  async loadActiveDiff(cx, { silent = false } = {}) {
    const gen = ++this.diffGen;
    if (!silent) {
      this.rowLimit = 500;
      this.composer = null;
    }
    try {
      if (!this.root) return;

      let targetFile = null;
      let fileObj = null;

      if (this.tab === "working") {
        if (!this.workingSelection) {
          if (this.unstaged.length) this.workingSelection = { path: this.unstaged[0].path, section: "unstaged" };
          else if (this.staged.length) this.workingSelection = { path: this.staged[0].path, section: "staged" };
        }
        if (!this.workingSelection) {
          this.hunks = [];
          this.sideRows = [];
          this.uniRows = [];
          this.diffMessage = { zh: "工作区干净，没有未提交更改", en: "Working tree clean, no uncommitted changes" };
          return;
        }
        targetFile = this.workingSelection.path;
        const pool = this.workingSelection.section === "staged" ? this.staged : this.unstaged;
        fileObj = pool.find((f) => f.path === targetFile);
        if (!fileObj) {
          const fallback = this.unstaged[0]
            ? { file: this.unstaged[0], section: "unstaged" }
            : this.staged[0]
              ? { file: this.staged[0], section: "staged" }
              : null;
          if (fallback) {
            this.workingSelection = { path: fallback.file.path, section: fallback.section };
            targetFile = fallback.file.path;
            fileObj = fallback.file;
          } else {
            this.workingSelection = null;
            this.hunks = [];
            this.sideRows = [];
            this.uniRows = [];
            this.diffMessage = { zh: "工作区干净，没有未提交更改", en: "Working tree clean, no uncommitted changes" };
            return;
          }
        }
      } else {
        if (!this.selectedCommit || !this.selectedCommitFile) {
          this.hunks = [];
          this.sideRows = [];
          this.uniRows = [];
          this.diffMessage = this.selectedCommit
            ? { zh: "该提交没有文件差异", en: "No file changes in this commit" }
            : { zh: "暂无提交记录", en: "No commits yet" };
          return;
        }
        targetFile = this.selectedCommitFile;
        fileObj = this.commitFiles.find((f) => f.path === targetFile);
      }

      if (!fileObj) {
        this.hunks = [];
        this.sideRows = [];
        this.uniRows = [];
        this.diffMessage = { zh: "未找到该文件的差异", en: "Diff not found for this file" };
        return;
      }

      if (!silent) {
        this.loadingDiff = true;
        this.diffMessage = null;
        cx.notify();
      }

      let rawDiff = "";
      let sourceTruncated = false;
      if (this.tab === "working" && fileObj.fresh) {
        const res = await readTextFileSmart(joinPath(this.root, fileObj.path), {
          on: this.on,
          maxBytes: 400000,
          maxChars: 400000,
        }).catch(() => null);
        if (this.diffGen !== gen) return;
        if (!res || !res.ok) {
          this.diffMessage = res?.status === "binary"
            ? { zh: "二进制文件 · 无文本差异", en: "Binary file · No text diff" }
            : { zh: "无法读取该文件内容", en: "Unable to read file contents" };
          this.hunks = [];
          this.sideRows = [];
          this.uniRows = [];
          return;
        }
        const text = res.text;
        sourceTruncated = Boolean(res.truncated);
        const preview = text.replace(/\r\n/g, "\n").replace(/\n$/, "");
        const lines = preview.split("\n", 6001);
        fileObj.add = lines.length < 6001 ? lines.length : preview.length - preview.replace(/\n/g, "").length + 1;
        rawDiff = `@@ -0,0 +1,${lines.length} @@\n` + lines.map((l) => `+${l}`).join("\n");
      } else {
        const flags = ["--no-ext-diff", "--no-textconv", "--no-color", this.fullContext ? "-U9999" : "-U3"];
        let args;
        let cacheKey = null;
        if (this.tab === "working") {
          args =
            this.workingSelection.section === "staged"
              ? ["diff", "--cached", ...flags, "--", targetFile]
              : ["diff", ...flags, "--", targetFile];
        } else {
          const sha = this.selectedCommit.sha;
          cacheKey = `${this.root}|${sha}|${targetFile}|${this.fullContext ? 1 : 0}`;
          args = ["diff-tree", "--no-commit-id", "-p", "--root", ...flags, sha, "--", targetFile];
        }
        const cached = cacheKey ? this.commitDiffCache.get(cacheKey) : undefined;
        if (cached === undefined) {
          const r = await readGit(args, this.root, this.on);
          if (this.diffGen !== gen) return;
          if (r.code !== 0) throw new Error(r.stderr || r.stdout);
          rawDiff = r.stdout;
        } else {
          rawDiff = cached;
        }
        if (cacheKey) lruSet(this.commitDiffCache, cacheKey, rawDiff, 30);
      }

      const hunks = parseUnifiedDiff(rawDiff);
      if (sourceTruncated) hunks.truncated = true;
      this.diffMessage = null;
      this.hunks = hunks;
      this.sideRows = null;
      this.uniRows = null;
      if (!hunks.length) {
        this.sideRows = [];
        this.uniRows = [];
        if (!hunks.truncated) {
          this.diffMessage = fileObj.binary || /^Binary files /m.test(rawDiff)
            ? { zh: "二进制文件已修改", en: "Binary file changed" }
            : { zh: "无文本差异", en: "No text diff" };
        }
      } else if (this.viewMode === "split" && this.panelWidth >= 520) {
        this.ensureSideRows();
      } else {
        this.ensureUniRows();
      }
    } catch (e) {
      if (this.diffGen !== gen || silent) return;
      this.diffMessage = { zh: `加载差异失败：${e.message ?? e}`, en: `Failed to load diff: ${e.message ?? e}` };
      this.hunks = [];
      this.sideRows = [];
      this.uniRows = [];
    } finally {
      if (this.diffGen === gen) {
        this.loadingDiff = false;
        cx.notify();
      }
    }
  }

  ensureSideRows() {
    return (this.sideRows ??= this.hunks.length ? buildSideBySideRows(this.hunks) : []);
  }

  ensureUniRows() {
    return (this.uniRows ??= this.hunks.length ? buildUnifiedRows(this.hunks) : []);
  }

  activeFilePath() {
    return this.tab === "working" ? this.workingSelection?.path ?? null : this.selectedCommitFile ?? null;
  }

  async refreshAfterGitOp(root, on, cx) {
    invalidateRepoStatus(root, on);
    bumpGitState();
    this.lastBumpAt = shared("plus.git.bump");
    if (this.root === root && this.on === on) await this.refreshWorking(cx, { force: true });
  }

  runWorkingGitOp(args, cx, { fromRender = false } = {}) {
    if (!this.root || this.busy) return;
    const { root, on } = this;
    this.busy = true;
    if (!fromRender) cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("git", args, { cwd: root, on, timeout: 20000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        await this.refreshAfterGitOp(root, on, cx);
      } catch (e) {
        notify({ title: tr("Git 操作失败", "Git operation failed"), body: String(e.message ?? e), level: "error" });
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  executeDiscardFile(payload, cx, { fromRender = false } = {}) {
    if (!this.root || this.busy) return;
    const { root, on } = this;
    this.busy = true;
    if (!fromRender) cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (payload.all) {
          const r = await exec("git", ["checkout", "--", "."], { cwd: root, on, timeout: 20000 });
          if (r.code !== 0) throw new Error(r.stderr || r.stdout);
          await exec("git", ["clean", "-fd"], { cwd: root, on, timeout: 20000 });
        } else if (payload.fresh) {
          await exec("git", ["clean", "-f", "--", payload.path], { cwd: root, on, timeout: 20000 });
        } else {
          const r = await exec("git", ["checkout", "--", payload.path], { cwd: root, on, timeout: 20000 });
          if (r.code !== 0) throw new Error(r.stderr || r.stdout);
        }
        await this.refreshAfterGitOp(root, on, cx);
      } catch (e) {
        notify({ title: tr("丢弃失败", "Discard failed"), body: String(e.message ?? e), level: "error" });
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  commitChanges(cx) {
    const msg = this.commitMsg.trim();
    if (!msg || !this.root || this.busy || (!this.staged.length && !this.unstaged.length)) return;
    const { root, on, contextKey } = this;
    const hasStaged = this.staged.length > 0;
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      let stagedAll = false;
      try {
        const steps = hasStaged ? [["commit", "-m", msg]] : [["add", "-A"], ["commit", "-m", msg]];
        for (const args of steps) {
          const r = await exec("git", args, { cwd: root, on, timeout: 20000 });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
          stagedAll = args[0] === "add";
        }
        if (this.contextKey === contextKey) {
          this.commitMsg = "";
          this.commitInput.set_value("");
          this.graphStale = true;
        }
        notify({ title: tr("Git 提交成功", "Git commit succeeded"), body: msg, level: "success", timeout: 2500 });
        await this.refreshAfterGitOp(root, on, cx);
      } catch (e) {
        if (stagedAll) await this.refreshAfterGitOp(root, on, cx).catch(() => {});
        notify({ title: tr("提交失败", "Commit failed"), body: String(e.message ?? e), level: "error" });
      } finally {
        this.busy = false;
        cx.notify();
      }
    });
  }

  applyHunkOp(hunk, op, cx, { fromRender = false } = {}) {
    const targetFile = this.workingSelection?.path;
    if (!targetFile || !this.root || this.busy || hunk.truncated) return;
    const { root, on } = this;
    this.busy = true;
    if (!fromRender) cx.notify();
    cx.spawn(async (cx) => {
      const patchDir = `${toSlash(appHome())}/data/plus-diff`;
      const patchPath = `${patchDir}/hunk-${Date.now()}.patch`;
      try {
        const patchText = buildHunkPatch(targetFile, hunk);
        await fs.mkdir(patchDir, { recursive: true });
        await fs.writeFile(patchPath, patchText);
        const args =
          op === "stage"
            ? ["apply", "--cached", "--unidiff-zero", patchPath]
            : op === "unstage"
              ? ["apply", "--cached", "-R", "--unidiff-zero", patchPath]
              : ["apply", "-R", "--unidiff-zero", patchPath];
        const r = await exec("git", args, { cwd: root, on, timeout: 20000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        await this.refreshAfterGitOp(root, on, cx);
      } catch (e) {
        notify({ title: tr("区块操作失败", "Hunk operation failed"), body: String(e.message ?? e), level: "error" });
      } finally {
        await fs.unlink(patchPath).catch(() => {});
        this.busy = false;
        cx.notify();
      }
    });
  }

  openComposer(key, side, line, codeLine, cx) {
    const file = this.activeFilePath();
    if (!file) return;
    this.composer = { key, file, side, line, codeLine };
    this.commentInput.set_value("");
    this.commentInput.focus();
    cx.notify();
  }

  submitComment(sendNow, cx) {
    if (!this.composer) return;
    const note = this.commentInput.value().trim();
    if (!note) return;
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      file: this.composer.file,
      side: this.composer.side,
      line: this.composer.line,
      codeLine: this.composer.codeLine,
      note,
    };
    this.composer = null;
    this.commentInput.set_value("");
    if (sendNow) {
      const prompt = tr(
        `请针对以下位置进行修改：\n- 文件: \`${entry.file}\` (第 ${entry.line ?? "?"} 行)\n- 代码: \`${entry.codeLine.trim()}\`\n- 意见: ${entry.note}`,
        `Please modify the code at the following location:\n- File: \`${entry.file}\` (line ${entry.line ?? "?"})\n- Code: \`${entry.codeLine.trim()}\`\n- Comment: ${entry.note}`,
      );
      sendToActiveAgent(prompt, this.spaceId, { switchFocus: true });
    } else {
      const cur = this.allRepoComments();
      this.saveRepoComments([...cur, entry]);
    }
    cx.notify();
  }

  sendReviewToAgent() {
    const comments = this.allRepoComments();
    if (comments.length > 0) {
      const lines = [
        tr("请根据以下 Git 代码审查批注逐条检查并修改代码：", "Please review and address the following Git code review comments:"),
        "",
      ];
      comments.forEach((c, i) => {
        lines.push(tr(`${i + 1}. \`${c.file}\` (第 ${c.line ?? "?"} 行):`, `${i + 1}. \`${c.file}\` (line ${c.line ?? "?"}):`));
        if (c.codeLine?.trim()) lines.push(`   > \`${c.codeLine.trim().slice(0, 140)}\``);
        lines.push(tr(`   - 批注: ${c.note}`, `   - Comment: ${c.note}`));
      });
      sendToActiveAgent(lines.join("\n"), this.spaceId, { switchFocus: true });
      return;
    }
    if (this.tab === "graph" && this.selectedCommit) {
      sendToActiveAgent(
        tr(
          `请帮我解读提交 \`${this.selectedCommit.shortSha}\` (${this.selectedCommit.subject}) 的改动，检查是否存在潜在问题。`,
          `Please explain the changes in commit \`${this.selectedCommit.shortSha}\` (${this.selectedCommit.subject}) and check for any potential issues.`,
        ),
        this.spaceId,
        { switchFocus: true },
      );
      return;
    }
    const target = this.activeFilePath();
    sendToActiveAgent(
      target
        ? tr(
            `请审查工作区对 \`${target}\` 的 git 改动，指出潜在 bug 与优化建议。`,
            `Please review the working tree git changes for \`${target}\` and point out potential bugs and improvements.`,
          )
        : tr(
            "请审查当前仓库的 git diff，指出潜在 bug 与优化建议。",
            "Please review the current repository's git diff and point out potential bugs and improvements.",
          ),
      this.spaceId,
      { switchFocus: true },
    );
  }

  stepActiveFile(delta, cx) {
    if (this.tab === "working") {
      const combined = [
        ...this.staged.map((f) => ({ path: f.path, section: "staged" })),
        ...this.unstaged.map((f) => ({ path: f.path, section: "unstaged" })),
      ];
      if (!combined.length) return;
      const idx = combined.findIndex(
        (x) => x.path === this.workingSelection?.path && x.section === this.workingSelection?.section,
      );
      this.workingSelection = combined[(idx < 0 ? 0 : idx + delta + combined.length) % combined.length];
    } else {
      if (!this.commitFiles.length) return;
      const idx = this.commitFiles.findIndex((f) => f.path === this.selectedCommitFile);
      this.selectedCommitFile = this.commitFiles[(idx < 0 ? 0 : idx + delta + this.commitFiles.length) % this.commitFiles.length].path;
    }
    cx.notify();
    cx.spawn(async (cx) => {
      await this.loadActiveDiff(cx);
    });
  }

  renderCodeLine(text, tokens, kind, t) {
    if (!text && (!tokens || !tokens.length)) {
      return div().text_color(t.dim).child("\u00A0");
    }
    if (tokens && tokens.length) {
      const hiBg = kind === "-" ? withAlpha(t.ansi1, "44") : withAlpha(t.ansi2, "44");
      return h_flex()
        .items_center()
        .whitespace_nowrap()
        .children(
          tokens.map((sp) =>
            div()
              .when(sp.changed, (el) => el.bg(hiBg).text_color(t.foreground))
              .when(!sp.changed, (el) => el.text_color(kind === "-" ? t.muted : t.foreground))
              .child(toMono(sp.text)),
          ),
        );
    }
    const spans = tokenizeCodeSyntax(text);
    return h_flex()
      .items_center()
      .whitespace_nowrap()
      .children(
        spans.map((sp) => {
          const c =
            sp.role === "keyword"
              ? t.ansi5
              : sp.role === "string"
                ? t.ansi2
                : sp.role === "comment"
                  ? t.dim
                  : sp.role === "number"
                    ? t.ansi1
                    : kind === "-"
                      ? t.muted
                      : t.foreground;
          return div().text_color(c).child(toMono(sp.text));
        }),
      );
  }

  renderCommentCards(side, line, rowKey, commentsByLine, t) {
    const matched = commentsByLine.get(`${side}:${line}`) ?? [];
    const showComposer = this.composer?.key === rowKey;
    if (!matched.length && !showComposer) return [];
    const cards = [];
    for (const c of matched) {
      cards.push(
        h_flex()
          .id(`rc-${c.id}`)
          .mx(14)
          .my(4)
          .p(9)
          .gap(9)
          .items_start()
          .rounded(8)
          .border_1()
          .border_color(withAlpha(t.accent, "66"))
          .bg(t.chrome)
          .child(svg("mods/plus-diff/assets/comment.svg").size(13.5).flex_none().mt(2).text_color(t.accent))
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(2)
              .child(
                h_flex()
                  .gap(8)
                  .items_center()
                  .child(
                    div()
                      .text_size(11)
                      .font_semibold()
                      .text_color(t.accent)
                      .child(tr(`审查批注 · 第 ${c.line ?? "?"} 行`, `Review Comment · Line ${c.line ?? "?"}`)),
                  )
                  .child(div().flex_1())
                  .child(
                    div()
                      .id(`rc-del-${c.id}`)
                      .px(5)
                      .rounded(4)
                      .text_size(10.5)
                      .text_color(t.dim)
                      .cursor_pointer()
                      .hover((s) => s.bg(t.hover).text_color(t.ansi1))
                      .on_click((_e, cx) => {
                        this.saveRepoComments(this.allRepoComments().filter((x) => x.id !== c.id));
                        cx.notify();
                      })
                      .child(tr("删除", "Delete")),
                  ),
              )
              .child(div().text_size(12).text_color(t.foreground).child(c.note)),
          ),
      );
    }
    if (showComposer) {
      cards.push(
        v_flex()
          .id(`rc-comp-${rowKey}`)
          .mx(14)
          .my(4)
          .p(9)
          .gap(7)
          .rounded(8)
          .border_1()
          .border_color(t.accent)
          .bg(t.popover)
          .on_key_down((e, cx) => {
            if (e.key === "escape") {
              this.composer = null;
              cx.stop_propagation();
              cx.notify();
            }
          })
          .child(
            h_flex()
              .h(30)
              .px(8)
              .rounded(6)
              .border_1()
              .border_color(t.border)
              .bg(t.background)
              .child(Input.new(this.commentInput).flex_1().h_full().text_size(12).text_color(t.foreground)),
          )
          .child(
            h_flex()
              .gap(8)
              .justify_end()
              .child(
                div()
                  .id("rc-cancel")
                  .px(9)
                  .py(3)
                  .rounded(5)
                  .bg(t.raised)
                  .text_size(11)
                  .text_color(t.muted)
                  .cursor_pointer()
                  .on_click((_e, cx) => { this.composer = null; cx.notify(); })
                  .child(tr("取消", "Cancel")),
              )
              .child(
                div()
                  .id("rc-save")
                  .px(9)
                  .py(3)
                  .rounded(5)
                  .bg(t.raised)
                  .border_1()
                  .border_color(t.border)
                  .text_size(11)
                  .text_color(t.foreground)
                  .cursor_pointer()
                  .on_click((_e, cx) => this.submitComment(false, cx))
                  .child(tr("保存批注", "Save Comment")),
              )
              .child(
                div()
                  .id("rc-send-now")
                  .px(9)
                  .py(3)
                  .rounded(5)
                  .bg(t.solid)
                  .text_size(11)
                  .text_color(t.solid_foreground)
                  .cursor_pointer()
                  .on_click((_e, cx) => this.submitComment(true, cx))
                  .child(tr("立即发给 Agent", "Send to Agent")),
              ),
          ),
      );
    }
    return cards;
  }

  renderHunkHeader(hunk, t) {
    const isWorking = this.tab === "working" && !hunk.truncated;
    const fileObj = isWorking
      ? (this.workingSelection?.section === "staged" ? this.staged : this.unstaged).find((f) => f.path === this.workingSelection?.path)
      : null;
    const canStage = isWorking && this.workingSelection?.section === "unstaged" && !fileObj?.fresh;
    const canUnstage = isWorking && this.workingSelection?.section === "staged";

    const hBtn = (id, label, color, onClick) =>
      div()
        .id(id)
        .px(5)
        .py(1)
        .rounded(4)
        .text_size(11)
        .text_color(color)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(onClick)
        .child(label);

    return h_flex()
      .id(`hk-${hunk.index}`)
      .w_full()
      .h(24)
      .flex_none()
      .px(10)
      .gap(6)
      .items_center()
      .bg(withAlpha(t.ansi4, "10"))
      .border_t(1)
      .border_b(1)
      .border_color(withAlpha(t.border, "55"))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.ansi4).child(hunk.header))
      .when(canStage, (el) =>
        el
          .child(
            hBtn(`hk-disc-${hunk.index}`, tr("丢弃此块", "Discard Hunk"), t.ansi1, () =>
              confirmIfNeeded({
                busy: true,
                title: tr("丢弃区块更改", "Discard hunk changes"),
                detail: tr(
                  `确定丢弃 ${this.workingSelection?.path} 的区块 ${hunk.header} 吗？`,
                  `Discard hunk ${hunk.header} in ${this.workingSelection?.path}?`,
                ),
                confirmText: tr("确认丢弃", "Discard"),
                sharedAction: { key: "plus.diff.discardHunk", value: { hunkIndex: hunk.index, token: `${Date.now()}` } },
              }),
            ),
          )
          .child(div().text_size(10).text_color(t.dim).child("·"))
          .child(hBtn(`hk-stg-${hunk.index}`, tr("暂存此块", "Stage Hunk"), t.ansi2, (_e, cx) => this.applyHunkOp(hunk, "stage", cx))),
      )
      .when(canUnstage, (el) =>
        el.child(hBtn(`hk-unstg-${hunk.index}`, tr("取消暂存此块", "Unstage Hunk"), t.blocked, (_e, cx) => this.applyHunkOp(hunk, "unstage", cx))),
      );
  }

  renderDiffBody(t, codeSize) {
    const isSplit = this.viewMode === "split" && this.panelWidth >= 520;
    const rows = isSplit ? this.ensureSideRows() : this.ensureUniRows();
    const shown = rows.slice(0, this.rowLimit);
    const activeFile = this.activeFilePath();
    const fileComments = this.allRepoComments().filter((c) => c.file === activeFile);
    const commentsByLine = new Map();
    for (const c of fileComments) {
      const k = `${c.side}:${c.line}`;
      if (!commentsByLine.has(k)) commentsByLine.set(k, []);
      commentsByLine.get(k).push(c);
    }

    const lineNumCell = (id, no, onClick) =>
      h_flex()
        .when(Boolean(id), (el) => el.id(id))
        .w(44)
        .h(ROW_H)
        .flex_none()
        .pr(6)
        .items_center()
        .justify_end()
        .border_r(1)
        .border_color(withAlpha(t.border, "55"))
        .text_size(11)
        .text_color(t.dim)
        .when(Boolean(onClick), (el) =>
          el
            .cursor_pointer()
            .tooltip(tr("点击行号添加审查批注", "Click line number to add a review comment"))
            .hover((s) => s.text_color(t.accent))
            .on_click(onClick),
        )
        .child(no != null ? String(no) : "\u00A0");

    const signCell = (kind) =>
      h_flex()
        .w(20)
        .h(ROW_H)
        .flex_none()
        .items_center()
        .justify_center()
        .text_size(codeSize)
        .text_color(kind === "+" ? t.ansi2 : kind === "-" ? t.ansi1 : t.dim)
        .child(kind === "-" ? "−" : kind === "+" ? "+" : "\u00A0");

    const out = [];
    for (let i = 0; i < shown.length; i++) {
      const item = shown[i];
      if (item.type === "hunk") {
        out.push(this.renderHunkHeader(item.hunk, t));
        continue;
      }

      if (isSplit) {
        const L = item.left;
        const R = item.right;
        const lBg = L?.kind === "-" ? withAlpha(t.ansi1, "18") : !L ? t.chrome : t.background;
        const rBg = R?.kind === "+" ? withAlpha(t.ansi2, "18") : !R ? t.chrome : t.background;
        const targetSide = R ? "new" : "old";
        const targetLine = R?.no ?? L?.no ?? 0;
        const rKey = `s-${i}`;

        out.push(
          h_flex()
            .id(`sbs-${i}`)
            .w_full()
            .h(ROW_H)
            .flex_none()
            .text_size(codeSize)
            .child(
              h_flex()
                .flex_1()
                .min_w(0)
                .h(ROW_H)
                .items_center()
                .bg(lBg)
                .border_r(1)
                .border_color(t.border)
                .child(
                  lineNumCell(
                    `sbs-lg-${i}`,
                    L?.no ?? null,
                    L?.no ? (_e, cx) => this.openComposer(rKey, "old", L.no, L.text, cx) : null,
                  ),
                )
                .child(signCell(L?.kind ?? " "))
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .overflow_hidden()
                    .pl(4)
                    .pr(10)
                    .child(L ? this.renderCodeLine(L.text, L.tokens, L.kind, t) : div().child("\u00A0")),
                ),
            )
            .child(
              h_flex()
                .flex_1()
                .min_w(0)
                .h(ROW_H)
                .items_center()
                .bg(rBg)
                .child(
                  lineNumCell(
                    `sbs-rg-${i}`,
                    R?.no ?? null,
                    R?.no ? (_e, cx) => this.openComposer(rKey, "new", R.no, R.text, cx) : null,
                  ),
                )
                .child(signCell(R?.kind ?? " "))
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .overflow_hidden()
                    .pl(4)
                    .pr(10)
                    .child(R ? this.renderCodeLine(R.text, R.tokens, R.kind, t) : div().child("\u00A0")),
                ),
            ),
        );
        out.push(...this.renderCommentCards(targetSide, targetLine, rKey, commentsByLine, t));
      } else {
        const bg = item.kind === "+" ? withAlpha(t.ansi2, "18") : item.kind === "-" ? withAlpha(t.ansi1, "18") : t.background;
        const side = item.kind === "-" ? "old" : "new";
        const lineNo = item.kind === "-" ? item.oldNo : item.newNo;
        const rKey = `u-${i}`;
        out.push(
          h_flex()
            .id(`uni-${i}`)
            .w_full()
            .h(ROW_H)
            .flex_none()
            .items_center()
            .bg(bg)
            .text_size(codeSize)
            .child(lineNumCell(`uni-o-${i}`, item.oldNo, null))
            .child(lineNumCell(`uni-n-${i}`, item.newNo, (_e, cx) => this.openComposer(rKey, side, lineNo ?? 0, item.text, cx)))
            .child(signCell(item.kind))
            .child(
              div()
                .flex_1()
                .min_w(0)
                .overflow_x_scrollbar()
                .pl(4)
                .pr(10)
                .child(this.renderCodeLine(item.text, item.tokens, item.kind, t)),
            ),
        );
        out.push(...this.renderCommentCards(side, lineNo ?? 0, rKey, commentsByLine, t));
      }
    }

    if (rows.length > this.rowLimit) {
      out.push(
        h_flex()
          .id("diff-load-more")
          .my(10)
          .mx(14)
          .h(30)
          .items_center()
          .justify_center()
          .rounded(6)
          .border_1()
          .border_color(t.border)
          .bg(t.raised)
          .text_size(11.5)
          .text_color(t.accent)
          .cursor_pointer()
          .on_click((_e, cx) => {
            this.rowLimit += 500;
            cx.notify();
          })
          .child(tr(`加载更多差异行 (${this.rowLimit} / ${rows.length})`, `Load more diff lines (${this.rowLimit} / ${rows.length})`)),
      );
    }

    if (this.hunks.truncated) {
      out.push(
        div()
          .px(14)
          .py(8)
          .text_size(11)
          .text_color(t.dim)
          .child(tr("为保持界面流畅，已截断部分差异。", "Diff truncated to keep the viewer responsive.")),
      );
    }

    return out;
  }

  renderWorkingSidebar(t) {
    const hasStaged = this.staged.length > 0;
    const hasAny = this.staged.length > 0 || this.unstaged.length > 0;
    const canCommit = Boolean(this.commitMsg.trim() && !this.busy && hasAny);
    const canShowMore = (!this.foldStaged && this.staged.length > this.sidebarFileLimit) ||
      (!this.foldUnstaged && this.unstaged.length > this.sidebarFileLimit);

    const secHeader = (id, title, count, folded, toggleFn, actions) =>
      h_flex()
        .id(id)
        .h(25)
        .flex_none()
        .px(6)
        .gap(5)
        .items_center()
        .rounded(5)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(toggleFn)
        .child(svg(`mods/plus-diff/assets/chevron-${folded ? "right" : "down"}.svg`).size(11).text_color(t.dim))
        .child(div().text_size(11).font_semibold().text_color(t.muted).child(title))
        .child(div().px(5).rounded(7).bg(t.raised).text_size(10).text_color(t.dim).child(String(count)))
        .child(div().flex_1())
        .children(actions);

    const fileItem = (f, section) => {
      const sel = this.workingSelection?.path === f.path && this.workingSelection?.section === section;
      const rKey = `${section}:${f.path}`;
      const hovered = this.hoveredWorkingRow === rKey;
      const badgeColor = f.status === "A" ? t.ansi2 : f.status === "D" ? t.ansi1 : t.blocked;
      const actBtn = (id, iconName, tip, fn) =>
        div()
          .id(id)
          .size(19)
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
          .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); })
          .child(svg(`mods/plus-diff/assets/${iconName}.svg`).size(11.5));

      return h_flex()
        .id(`wsf-${rKey}`)
        .h(27)
        .flex_none()
        .px(6)
        .gap(5)
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .tooltip(f.path)
        .when(sel, (el) => el.bg(t.selected))
        .when(!sel, (el) => el.hover((s) => s.bg(t.hover)))
        .on_hover((on, cx) => {
          if (on) this.hoveredWorkingRow = rKey;
          else if (this.hoveredWorkingRow === rKey) this.hoveredWorkingRow = null;
          cx.notify();
        })
        .on_click((_e, cx) => {
          this.workingSelection = { path: f.path, section };
          cx.notify();
          cx.spawn(async (cx) => { await this.loadActiveDiff(cx); });
        })
        .child(div().w(12).flex_none().text_size(10.5).font_medium().text_color(badgeColor).child(f.status))
        .child(renderFilePathLabel(f.path, t, 135))
        .when(hovered && section === "unstaged", (el) =>
          el
            .child(
              actBtn(`wdisc-${rKey}`, "discard", tr("丢弃更改", "Discard changes"), () =>
                confirmIfNeeded({
                  busy: true,
                  title: tr(`丢弃更改 (${baseName(f.path)})`, `Discard changes (${baseName(f.path)})`),
                  detail: f.fresh
                    ? tr(`将永久删除 ${f.path}，确认吗？`, `Permanently delete ${f.path}?`)
                    : tr(`确定丢弃 ${f.path} 的未暂存修改吗？`, `Discard unstaged changes in ${f.path}?`),
                  confirmText: tr("确认丢弃", "Discard"),
                  sharedAction: { key: "plus.diff.discardFile", value: { path: f.path, fresh: f.fresh, all: false, token: `${Date.now()}` } },
                }),
              ),
            )
            .child(actBtn(`wstg-${rKey}`, "plus", tr("暂存更改", "Stage changes"), (cx) => this.runWorkingGitOp(["add", "--", f.path], cx))),
        )
        .when(hovered && section === "staged", (el) =>
          el.child(actBtn(`wunstg-${rKey}`, "minus", tr("取消暂存", "Unstage changes"), (cx) => this.runWorkingGitOp(["reset", "HEAD", "--", f.path], cx))),
        )
        .when(!hovered && f.add > 0, (el) => el.child(div().text_size(10.5).text_color(t.ansi2).child(`+${f.add}`)))
        .when(!hovered && f.del > 0, (el) => el.child(div().text_size(10.5).text_color(t.ansi1).child(`−${f.del}`)));
    };

    return v_flex()
      .w(256)
      .h_full()
      .flex_none()
      .bg(t.chrome)
      .border_r(1)
      .border_color(t.border)
      .child(
        v_flex()
          .id("ws-list")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .p(6)
          .gap(2)
          .when(this.staged.length > 0, (el) =>
            el
              .child(
                secHeader("ws-staged", tr("已暂存", "Staged"), this.staged.length, this.foldStaged, (_e, cx) => {
                  this.foldStaged = !this.foldStaged;
                  cx.notify();
                }, [
                  div()
                    .id("ws-unstg-all")
                    .px(5)
                    .py(1)
                    .rounded(4)
                    .text_size(10.5)
                    .text_color(t.muted)
                    .hover((s) => s.bg(t.raised).text_color(t.foreground))
                    .on_click((_e, cx) => { cx.stop_propagation(); this.runWorkingGitOp(["reset", "HEAD", "--"], cx); })
                    .child(tr("− 全部", "− All")),
                ]),
              )
              .when(!this.foldStaged, (x) => x.children(this.staged.slice(0, this.sidebarFileLimit).map((f) => fileItem(f, "staged")))),
          )
          .when(this.unstaged.length > 0, (el) =>
            el
              .child(
                secHeader("ws-unstaged", tr("未暂存", "Unstaged"), this.unstaged.length, this.foldUnstaged, (_e, cx) => {
                  this.foldUnstaged = !this.foldUnstaged;
                  cx.notify();
                }, [
                  div()
                    .id("ws-disc-all")
                    .px(5)
                    .py(1)
                    .rounded(4)
                    .text_size(10.5)
                    .text_color(t.muted)
                    .hover((s) => s.bg(t.raised).text_color(t.ansi1))
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      confirmIfNeeded({
                        busy: true,
                        title: tr("丢弃所有未暂存更改", "Discard all unstaged changes"),
                        detail: tr("确定丢弃工作区所有未暂存更改和未跟踪文件吗？", "Discard all unstaged changes and untracked files in the working tree?"),
                        confirmText: tr("全部丢弃", "Discard All"),
                        sharedAction: { key: "plus.diff.discardFile", value: { all: true, token: `${Date.now()}` } },
                      });
                    })
                    .child(tr("↺ 丢弃", "↺ Discard")),
                  div()
                    .id("ws-stg-all")
                    .px(5)
                    .py(1)
                    .rounded(4)
                    .text_size(10.5)
                    .text_color(t.muted)
                    .hover((s) => s.bg(t.raised).text_color(t.ansi2))
                    .on_click((_e, cx) => { cx.stop_propagation(); this.runWorkingGitOp(["add", "-A"], cx); })
                    .child(tr("+ 全部", "+ All")),
                ]),
              )
              .when(!this.foldUnstaged, (x) => x.children(this.unstaged.slice(0, this.sidebarFileLimit).map((f) => fileItem(f, "unstaged")))),
          )
          .when(canShowMore, (el) =>
            el.child(
              div()
                .id("ws-show-more")
                .px(6)
                .py(4)
                .rounded(5)
                .text_size(11)
                .text_color(t.accent)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => {
                  this.sidebarFileLimit += SIDEBAR_PAGE_SIZE;
                  cx.notify();
                })
                .child(tr("显示更多", "Show more")),
            ),
          )
          .when(!hasAny, (el) =>
            el.child(div().p(10).text_size(12).text_color(t.dim).child(this.loading ? tr("加载中…", "Loading…") : tr("工作区干净", "Working tree clean"))),
          ),
      )
      .child(
        v_flex()
          .flex_none()
          .p(8)
          .gap(6)
          .border_t(1)
          .border_color(t.border)
          .child(
            h_flex()
              .h(30)
              .px(8)
              .rounded(6)
              .border_1()
              .border_color(t.border)
              .bg(t.background)
              .child(Input.new(this.commitInput).flex_1().h_full().text_size(12).text_color(t.foreground)),
          )
          .child(
            h_flex()
              .id("ws-commit-btn")
              .h(28)
              .items_center()
              .justify_center()
              .rounded(6)
              .bg(canCommit ? t.solid : t.raised)
              .text_color(canCommit ? t.solid_foreground : t.dim)
              .text_size(11.5)
              .font_medium()
              .when(canCommit, (el) => el.cursor_pointer())
              .on_click((_e, cx) => this.commitChanges(cx))
              .child(
                this.busy
                  ? tr("提交中…", "Committing…")
                  : hasStaged
                    ? tr(`提交 (${this.staged.length})`, `Commit (${this.staged.length})`)
                    : tr("全部提交", "Commit All"),
              ),
          ),
      );
  }

  renderGraphLanes(row, graphW, t) {
    const STEP = 14;
    const HALF_H = 15;
    const ROW_HEIGHT = 30;
    const els = [];

    for (const [col, color] of row.topColors) {
      els.push(div().absolute().left(col * STEP + 7).top(0).w(2).h(HALF_H).bg(color));
    }
    for (const [col, color] of row.bottomColors) {
      els.push(div().absolute().left(col * STEP + 7).top(HALF_H).w(2).h(HALF_H).bg(color));
    }
    for (const conn of row.hConns) {
      const x1 = Math.min(conn.fromCol, conn.toCol) * STEP + 7;
      const x2 = Math.max(conn.fromCol, conn.toCol) * STEP + 7;
      if (conn.half === "top") {
        els.push(div().absolute().left(x1).top(14).w(Math.max(2, x2 - x1 + 2)).h(2).bg(conn.color));
      } else {
        els.push(div().absolute().left(conn.fromCol * STEP + 7).top(14).w(2).h(6).bg(conn.color));
        els.push(div().absolute().left(x1).top(19).w(Math.max(2, x2 - x1 + 2)).h(2).bg(conn.color));
        els.push(div().absolute().left(conn.toCol * STEP + 7).top(19).w(2).h(11).bg(conn.color));
      }
    }

    const cx = row.nodeCol * STEP + 4;
    els.push(
      div()
        .absolute()
        .left(cx)
        .top(11)
        .size(8)
        .rounded_full()
        .when(row.isMerge, (el) => el.bg(t.background).border_2().border_color(row.nodeColor))
        .when(!row.isMerge, (el) => el.bg(row.nodeColor))
        .when(row.isHead, (el) => el.border_2().border_color(t.foreground)),
    );

    return div().w(graphW).h(ROW_HEIGHT).flex_none().relative().children(els);
  }

  renderGraphView(t, monoFont, codeSize) {
    const q = this.graphFilter;
    const visibleRows = q
      ? this.graphLayout.filter((r) => {
          const c = r.commit;
          const refText = c.refs.map((x) => x.label).join(" ");
          return (
            c.subject.toLowerCase().includes(q) ||
            c.author.toLowerCase().includes(q) ||
            c.shortSha.toLowerCase().includes(q) ||
            refText.toLowerCase().includes(q)
          );
        })
      : this.graphLayout;

    const maxCols = Math.max(1, ...visibleRows.slice(0, 80).map((r) => r.maxCols));
    const graphW = Math.min(132, Math.max(28, maxCols * 14 + 10));
    const selCommit = this.selectedCommit;

    return v_flex()
      .flex_1()
      .min_h(0)
      .child(
        // Top half: Graph list
        v_flex()
          .flex_1()
          .min_h(160)
          .child(
            h_flex()
              .h(34)
              .flex_none()
              .px(10)
              .gap(8)
              .items_center()
              .bg(t.surface)
              .border_b(1)
              .border_color(t.border)
              .child(
                h_flex()
                  .flex_1()
                  .h(25)
                  .px(8)
                  .gap(6)
                  .items_center()
                  .rounded(6)
                  .border_1()
                  .border_color(t.border)
                  .bg(t.background)
                  .child(svg("mods/plus-diff/assets/search.svg").size(12).text_color(t.dim))
                  .child(Input.new(this.graphSearchInput).flex_1().h_full().text_size(11.5).text_color(t.foreground)),
              )
              .when(Boolean(this.historyPath), (el) =>
                el.child(
                  h_flex()
                    .id("gr-path-filter")
                    .h(25)
                    .px(8)
                    .gap(4)
                    .items_center()
                    .rounded(6)
                    .border_1()
                    .border_color(t.accent)
                    .bg(withAlpha(t.accent, "20"))
                    .text_size(11)
                    .text_color(t.foreground)
                    .cursor_pointer()
                    .tooltip(tr(`正在过滤路径: ${this.historyPath}（点击清除）`, `Filtering by path: ${this.historyPath} (click to clear)`))
                    .on_click((_e, cx) => {
                      this.historyPath = null;
                      cx.notify();
                      cx.spawn(async (cx) => {
                        await this.refreshGraph(cx);
                        await this.loadActiveDiff(cx);
                      });
                    })
                    .child(div().max_w(130).truncate().child(tr(`路径: ${this.historyPath}`, `Path: ${this.historyPath}`)))
                    .child(div().text_color(t.muted).child("×")),
                ),
              )
              .child(
                h_flex()
                  .id("gr-branch-mode")
                  .h(25)
                  .px(8)
                  .items_center()
                  .rounded(6)
                  .border_1()
                  .border_color(this.graphAllBranches ? t.accent : t.border)
                  .bg(this.graphAllBranches ? withAlpha(t.accent, "22") : t.raised)
                  .text_size(11)
                  .text_color(this.graphAllBranches ? t.foreground : t.muted)
                  .cursor_pointer()
                  .on_click((_e, cx) => {
                    this.graphAllBranches = !this.graphAllBranches;
                    cx.notify();
                    cx.spawn(async (cx) => {
                      await this.refreshGraph(cx);
                      await this.loadActiveDiff(cx);
                    });
                  })
                  .child(this.graphAllBranches ? tr("全部分支", "All Branches") : tr("仅当前分支", "Current Branch")),
              ),
          )
          .child(
            div()
              .flex_1()
              .min_h(0)
              .relative()
              .child(
                v_flex()
                  .id("gr-rows")
                  .absolute()
                  .inset_0()
                  .overflow_y_scroll()
                  .when(visibleRows.length === 0, (el) =>
                    el.child(
                      div()
                        .p(14)
                        .text_size(12)
                        .text_color(t.dim)
                        .child(this.loading ? tr("正在加载提交树…", "Loading commit graph…") : tr("没有匹配的提交记录", "No matching commits")),
                    ),
                  )
                  .children(
                    visibleRows.map((row) => {
                      const c = row.commit;
                      const selected = selCommit?.sha === c.sha;
                      return h_flex()
                        .id(`gr-${c.sha}`)
                        .w_full()
                        .h(30)
                        .flex_none()
                        .px(10)
                        .gap(8)
                        .items_center()
                        .cursor_pointer()
                        .when(selected, (el) => el.bg(t.selected))
                        .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
                        .on_click((_e, cx) => {
                          this.selectedCommit = c;
                          cx.notify();
                          cx.spawn(async (cx) => {
                            await this.loadCommitFiles(c.sha);
                            await this.loadActiveDiff(cx);
                          });
                        })
                        .child(this.renderGraphLanes(row, graphW, t))
                        .child(
                          h_flex()
                            .flex_1()
                            .min_w(0)
                            .gap(6)
                            .items_center()
                            .children(
                              c.refs.slice(0, 3).map((rf, ri) => {
                                const rc =
                                  rf.kind === "head"
                                    ? t.ansi2
                                    : rf.kind === "tag"
                                      ? t.blocked
                                      : rf.kind === "remote"
                                        ? t.muted
                                        : t.ansi4;
                                return div()
                                  .id(`ref-${c.shortSha}-${ri}`)
                                  .flex_none()
                                  .px(5)
                                  .py(1)
                                  .rounded(4)
                                  .border_1()
                                  .border_color(withAlpha(rc, "66"))
                                  .bg(withAlpha(rc, "20"))
                                  .text_size(10)
                                  .font_semibold()
                                  .text_color(rc)
                                  .child(rf.kind === "head" ? `HEAD → ${rf.label}` : rf.label);
                              }),
                            )
                            .child(div().flex_1().min_w(0).truncate().text_size(12.2).text_color(t.foreground).child(c.subject)),
                        )
                        .child(div().w(95).flex_none().truncate().text_size(11).text_color(t.muted).child(c.author))
                        .child(div().w(78).flex_none().truncate().text_right().text_size(11).text_color(t.dim).child(c.when))
                        .child(
                          div()
                            .w(62)
                            .flex_none()
                            .text_right()
                            .font_family(monoFont)
                            .text_size(11)
                            .text_color(t.accent)
                            .child(c.shortSha),
                        );
                    }),
                  ),
              )
              .child(Scrollbar.vertical("gr-rows").absolute().inset_0()),
          ),
      )
      .child(
        // Bottom half: Commit details + diff
        v_flex()
          .flex_1()
          .min_h(180)
          .border_t(1)
          .border_color(t.border)
          .when(Boolean(selCommit), (el) =>
            el.child(
              h_flex()
                .h(32)
                .flex_none()
                .px(12)
                .gap(8)
                .items_center()
                .bg(t.chrome)
                .border_b(1)
                .border_color(t.border)
                .child(
                  div()
                    .id("gr-copy-sha")
                    .px(6)
                    .py(2)
                    .rounded(4)
                    .bg(t.raised)
                    .font_family(monoFont)
                    .text_size(11)
                    .text_color(t.accent)
                    .cursor_pointer()
                    .tooltip(tr("点击复制完整 SHA", "Click to copy full SHA"))
                    .on_click((_e, cx) => {
                      cx.write_to_clipboard(selCommit.sha);
                      notify({ title: tr("已复制提交 SHA", "Commit SHA copied"), body: selCommit.sha, level: "info", timeout: 1500 });
                    })
                    .child(selCommit.shortSha),
                )
                .child(div().flex_1().min_w(0).truncate().font_medium().text_size(12).child(selCommit.subject))
                .child(div().text_size(11).text_color(t.dim).child(`${selCommit.author} · ${selCommit.when}`))
                .child(
                  div()
                    .id("gr-edit-f")
                    .px(7)
                    .py(2)
                    .rounded(5)
                    .border_1()
                    .border_color(t.border)
                    .bg(t.raised)
                    .text_size(11)
                    .text_color(t.muted)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .when(Boolean(this.selectedCommitFile), (x) =>
                      x.on_click(() => openViewerTabOrPane({ root: this.root, file: this.selectedCommitFile, on: this.on })),
                    )
                    .child(tr("打开文件", "Open File")),
                ),
            ),
          )
          .child(
            h_flex()
              .flex_1()
              .min_h(0)
              .child(
                v_flex()
                  .w(240)
                  .h_full()
                  .flex_none()
                  .bg(t.chrome)
                  .border_r(1)
                  .border_color(t.border)
                  .p(6)
                  .gap(2)
                  .overflow_y_scrollbar()
                  .children(
                    this.commitFiles.map((f) => {
                      const sel = this.selectedCommitFile === f.path;
                      const badgeC = f.status === "A" ? t.ansi2 : f.status === "D" ? t.ansi1 : t.blocked;
                      return h_flex()
                        .id(`grf-${f.path}`)
                        .h(26)
                        .flex_none()
                        .px(6)
                        .gap(6)
                        .items_center()
                        .rounded(5)
                        .cursor_pointer()
                        .tooltip(f.path)
                        .when(sel, (d) => d.bg(t.selected))
                        .when(!sel, (d) => d.hover((s) => s.bg(t.hover)))
                        .on_click((_e, cx) => {
                          this.selectedCommitFile = f.path;
                          cx.notify();
                          cx.spawn(async (cx) => { await this.loadActiveDiff(cx); });
                        })
                        .child(div().w(12).flex_none().text_size(10.5).text_color(badgeC).child(f.status))
                        .child(renderFilePathLabel(f.path, t, 125))
                        .when(f.add > 0, (d) => d.child(div().text_size(10.5).text_color(t.ansi2).child(`+${f.add}`)))
                        .when(f.del > 0, (d) => d.child(div().text_size(10.5).text_color(t.ansi1).child(`−${f.del}`)));
                    }),
                  ),
              )
              .child(
                div()
                  .flex_1()
                  .h_full()
                  .min_w(0)
                  .relative()
                  .font_family(monoFont)
                  .text_size(codeSize)
                  .child(
                    v_flex()
                      .id("gr-diff-canvas")
                      .absolute()
                      .inset_0()
                      .overflow_y_scroll()
                      .when(this.loadingDiff, (el) => el.child(div().p(16).text_color(t.dim).child(tr("正在加载差异…", "Loading diff…"))))
                      .when(!this.loadingDiff && Boolean(this.diffMessage), (el) =>
                        el.child(div().p(16).text_color(t.muted).child(textOf(this.diffMessage))),
                      )
                      .when(!this.loadingDiff && !this.diffMessage, (el) => el.children(this.renderDiffBody(t, codeSize))),
                  )
                  .child(Scrollbar.vertical("gr-diff-canvas").absolute().inset_0()),
              ),
          ),
      );
  }

  render(cx) {
    if (this.inputLang !== getLang() && !this.rebuildingInputs) {
      this.rebuildingInputs = true;
      cx.spawn(async (cx) => {
        try {
          await cx.sleep(1);
          const nextLang = getLang();
          const commitVal = this.commitInput?.value?.() ?? this.commitMsg ?? "";
          const searchVal = this.graphSearchInput?.value?.() ?? "";
          const commentVal = this.commentInput?.value?.() ?? "";
          const oldCommit = this.commitInput;
          const oldSearch = this.graphSearchInput;
          const oldComment = this.commentInput;
          this.commitInput = this.createCommitInput(commitVal);
          this.graphSearchInput = this.createGraphSearchInput(searchVal);
          this.commentInput = this.createCommentInput(commentVal);
          oldCommit?.release?.();
          oldSearch?.release?.();
          oldComment?.release?.();
          this.inputLang = nextLang;
        } finally {
          this.rebuildingInputs = false;
          cx.notify();
        }
      });
    }

    const t = theme();
    const font = settings();
    const monoFont = font.font || font.font_family || "JetBrains Mono";
    const splitCodeSize = Math.max(11, Math.min(12.5, (font.font_size ?? 14) - 2));
    const uniCodeSize = Math.max(11.5, Math.min(13, (font.font_size ?? 14) - 1.5));
    const activeCodeSize = this.viewMode === "split" && this.panelWidth >= 520 ? splitCodeSize : uniCodeSize;

    const req = shared("plus.diff.request");
    if (req && req.at && req.at !== this.lastReqAt && (!req.spaceId || req.spaceId === this.spaceId)) {
      this.lastReqAt = req.at;
      this.requestedCommitSha = req.commitSha ?? null;
      if (req.scope === "history") {
        this.tab = "graph";
        this.historyPath = req.file || null;
        if (req.file) this.selectedCommitFile = req.file;
      } else if (req.scope === "commit" || req.scope === "branch" || req.commitSha) {
        this.tab = "graph";
        this.historyPath = null;
        if (req.file) this.selectedCommitFile = req.file;
      } else {
        this.historyPath = null;
        if (req.scope) this.tab = "working";
        if (req.file) this.workingSelection = { path: req.file, section: req.scope === "staged" ? "staged" : "unstaged" };
      }
      this.loadRepo(cx);
    }

    const bumped = this.consumeGitBump();
    if (bumped || this.wasVisible !== this.isTabVisible()) this.pollTick(cx, { bumped });

    const discHunk = shared("plus.diff.discardHunk");
    if (discHunk?.token && discHunk.token !== this.lastDiscardToken) {
      this.lastDiscardToken = discHunk.token;
      const hk = this.hunks.find((h) => h.index === discHunk.hunkIndex);
      if (hk) this.applyHunkOp(hk, "discard", cx, { fromRender: true });
    }

    const discFile = shared("plus.diff.discardFile");
    if (discFile?.token && discFile.token !== this.lastDiscardAllToken) {
      this.lastDiscardAllToken = discFile.token;
      this.executeDiscardFile(discFile, cx, { fromRender: true });
    }

    const totalChanges = this.totalChanges;
    const comments = this.allRepoComments();
    const activeFile = this.activeFilePath();

    const segBtn = (id, label, active, onClick) =>
      h_flex()
        .id(id)
        .h(24)
        .px(9)
        .items_center()
        .rounded(5)
        .text_size(11.5)
        .font_medium()
        .cursor_pointer()
        .bg(active ? t.selected : t.surface)
        .text_color(active ? t.foreground : t.muted)
        .hover((s) => s.text_color(t.foreground))
        .on_click(onClick)
        .child(label);

    const pill = (id, label, active, onClick, iconName = null, tip = null) =>
      h_flex()
        .id(id)
        .h(25)
        .px(7)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded(5)
        .bg(active ? withAlpha(t.accent, "20") : "#00000000")
        .text_size(11.5)
        .text_color(active ? t.accent : t.muted)
        .cursor_pointer()
        .when(Boolean(tip), (el) => el.tooltip(tip))
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(onClick)
        .when(Boolean(iconName), (el) => el.child(svg(`mods/plus-diff/assets/${iconName}.svg`).size(12.5)))
        .when(Boolean(label), (el) => el.child(label));

    const activeSlash = activeFile ? activeFile.lastIndexOf("/") : -1;
    const activeFileName = activeSlash >= 0 ? activeFile.slice(activeSlash + 1) : activeFile;
    const activeFileDir = activeSlash >= 0 ? activeFile.slice(0, activeSlash + 1) : "";

    return v_flex()
      .id("plus-diff")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .on_size_change((sz, cx) => {
        const w = sz.width / (font.zoom || 1);
        if (Math.abs(w - this.panelWidth) > 16) {
          this.panelWidth = w;
          cx.notify();
        }
      })
      .child(
        // Clean single-row IDE Git Header
        h_flex()
          .h(36)
          .flex_none()
          .px(12)
          .gap(8)
          .items_center()
          .bg(t.chrome)
          .border_b(1)
          .border_color(t.border)
          .child(
            h_flex()
              .p(2)
              .gap(2)
              .rounded(7)
              .border_1()
              .border_color(t.border)
              .bg(t.surface)
              .child(
                segBtn(
                  "git-tab-ws",
                  tr(
                    `工作区变更${totalChanges ? ` (${totalChanges})` : ""}`,
                    `Changes${totalChanges ? ` (${totalChanges})` : ""}`,
                  ),
                  this.tab === "working",
                  (_e, cx) => {
                    this.tab = "working";
                    cx.notify();
                    cx.spawn(async (cx) => {
                      await this.refreshWorking(cx, { urgent: true }).catch(() => {});
                    });
                  },
                ),
              )
              .child(
                segBtn("git-tab-gr", tr("提交树", "Graph"), this.tab === "graph", (_e, cx) => {
                  this.tab = "graph";
                  cx.notify();
                  cx.spawn(async (cx) => {
                    if (this.graphStale || !this.graphCommits.length) await this.refreshGraph(cx).catch(() => {});
                    await this.loadActiveDiff(cx);
                  });
                }),
              ),
          )
          .when(Boolean(this.branch), (el) =>
            el.child(
              h_flex()
                .gap(5)
                .items_center()
                .px(6)
                .text_size(11.5)
                .text_color(t.muted)
                .child(svg("mods/plus-diff/assets/git-branch.svg").size(12).text_color(t.accent))
                .child(textOf(this.branch))
                .when(this.ahead > 0, (x) => x.child(div().text_color(t.ansi2).child(`↑${this.ahead}`)))
                .when(this.behind > 0, (x) => x.child(div().text_color(t.ansi1).child(`↓${this.behind}`))),
            ),
          )
          .child(div().flex_1())
          .child(
            h_flex()
              .p(2)
              .gap(2)
              .rounded(7)
              .border_1()
              .border_color(t.border)
              .bg(t.surface)
              .child(segBtn("git-m-sbs", tr("双栏", "Split"), this.viewMode === "split", (_e, cx) => { this.viewMode = "split"; cx.notify(); }))
              .child(segBtn("git-m-uni", tr("内联", "Inline"), this.viewMode === "unified", (_e, cx) => { this.viewMode = "unified"; cx.notify(); })),
          )
          .child(
            pill("git-ctx", tr("全上下文", "Full Context"), this.fullContext, (_e, cx) => {
              this.fullContext = !this.fullContext;
              cx.notify();
              cx.spawn(async (cx) => { await this.loadActiveDiff(cx); });
            }),
          )
          .child(
            pill(
              "git-rev",
              comments.length ? tr(`AI 审查 (${comments.length})`, `AI Review (${comments.length})`) : tr("AI 审查", "AI Review"),
              comments.length > 0,
              () => this.sendReviewToAgent(),
              "sparkles",
              tr("将审查批注或当前改动发送给 Agent", "Send review comments or current changes to Agent"),
            ),
          )
          .child(
            pill(
              "git-dock-side",
              tr("侧栏", "Sidebar"),
              false,
              () =>
                dockGitToSidebar({
                  spaceId: this.spaceId,
                  mode: this.tab,
                  file: this.activeFilePath(),
                  section: this.workingSelection?.section ?? null,
                  commitSha: this.selectedCommit?.sha ?? null,
                  historyPath: this.historyPath,
                }),
              "panel-right",
              tr("收起全屏视图并停靠到右侧 Git 侧栏", "Dock back to the right Git sidebar"),
            ),
          )
          .child(pill("git-ref", "", false, (_e, cx) => this.loadRepo(cx, { force: true }), "refresh", tr("刷新 Git 状态与提交树", "Refresh Git status and commit graph"))),
      )
      .when(Boolean(this.error), (el) => el.child(div().p(20).text_color(t.ansi1).child(textOf(this.error))))
      .when(!this.error && this.tab === "graph", (el) => el.child(this.renderGraphView(t, monoFont, activeCodeSize)))
      .when(!this.error && this.tab === "working", (el) =>
        el.child(
          h_flex()
            .flex_1()
            .min_h(0)
            .child(this.renderWorkingSidebar(t))
            .child(
              v_flex()
                .flex_1()
                .h_full()
                .min_w(0)
                .child(
                  h_flex()
                    .h(30)
                    .flex_none()
                    .px(12)
                    .gap(6)
                    .items_center()
                    .bg(t.surface)
                    .border_b(1)
                    .border_color(t.border)
                    .child(
                      activeFile
                        ? h_flex()
                            .flex_1()
                            .min_w(0)
                            .items_baseline()
                            .tooltip(activeFile)
                            .when(Boolean(activeFileDir), (el) => el.child(div().truncate().text_size(11.5).text_color(t.dim).child(activeFileDir)))
                            .child(div().flex_none().text_size(12).font_medium().text_color(t.foreground).child(activeFileName))
                        : div().flex_1().text_size(12).text_color(t.dim).child(tr("未选择文件", "No file selected")),
                    )
                    .when(Boolean(this.workingSelection), (x) =>
                      x.child(
                        div()
                          .id("ws-toggle-stg")
                          .px(6)
                          .py(2)
                          .rounded(4)
                          .text_size(11)
                          .text_color(this.workingSelection.section === "staged" ? t.blocked : t.ansi2)
                          .cursor_pointer()
                          .hover((s) => s.bg(t.hover))
                          .on_click((_e, cx) =>
                            this.runWorkingGitOp(
                              this.workingSelection.section === "staged"
                                ? ["reset", "HEAD", "--", this.workingSelection.path]
                                : ["add", "--", this.workingSelection.path],
                              cx,
                            ),
                          )
                          .child(this.workingSelection.section === "staged" ? tr("取消暂存", "Unstage") : tr("暂存", "Stage")),
                      ),
                    )
                    .when(Boolean(activeFile) && Boolean(this.root), (x) =>
                      x.child(
                        div()
                          .id("ws-edit-file")
                          .px(6)
                          .py(2)
                          .rounded(4)
                          .text_size(11)
                          .text_color(t.muted)
                          .cursor_pointer()
                          .hover((s) => s.bg(t.hover).text_color(t.foreground))
                          .on_click(() => openViewerTabOrPane({ root: this.root, file: activeFile, on: this.on }))
                          .child(tr("打开源文件", "Open File")),
                      ),
                    )
                    .when(this.staged.length + this.unstaged.length > 1, (x) =>
                      x
                        .child(
                          div()
                            .id("ws-prev-f")
                            .px(5)
                            .py(2)
                            .rounded(4)
                            .text_size(11)
                            .text_color(t.muted)
                            .cursor_pointer()
                            .hover((s) => s.bg(t.hover))
                            .on_click((_e, cx) => this.stepActiveFile(-1, cx))
                            .child("◀"),
                        )
                        .child(
                          div()
                            .id("ws-next-f")
                            .px(5)
                            .py(2)
                            .rounded(4)
                            .text_size(11)
                            .text_color(t.muted)
                            .cursor_pointer()
                            .hover((s) => s.bg(t.hover))
                            .on_click((_e, cx) => this.stepActiveFile(1, cx))
                            .child("▶"),
                        ),
                    ),
                )
                .child(
                  div()
                    .flex_1()
                    .min_h(0)
                    .relative()
                    .font_family(monoFont)
                    .text_size(activeCodeSize)
                    .child(
                      v_flex()
                        .id("ws-diff-canvas")
                        .absolute()
                        .inset_0()
                        .overflow_y_scroll()
                        .when(this.loadingDiff, (x) => x.child(div().p(20).text_color(t.dim).child(tr("正在加载差异…", "Loading diff…"))))
                        .when(!this.loadingDiff && Boolean(this.diffMessage), (x) =>
                          x.child(div().p(20).text_color(t.muted).child(textOf(this.diffMessage))),
                        )
                        .when(!this.loadingDiff && !this.diffMessage, (x) => x.children(this.renderDiffBody(t, activeCodeSize))),
                    )
                    .child(Scrollbar.vertical("ws-diff-canvas").absolute().inset_0()),
                ),
            ),
        ),
      );
  }
}
