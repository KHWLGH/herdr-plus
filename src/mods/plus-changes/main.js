import * as fs from "fs/promises";
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, shared, setShared, notify, checking, props } from "herdr";
import { baseName, confirmIfNeeded, effectiveSpaceFolder, joinPath, openDiffTab, sendToActiveAgent, withAlpha } from "./shared/utils.js";
import { layoutGitGraph, parseGitGraphLog } from "./shared/git-graph.js";
import { tr, getLang } from "./shared/i18n.js";
import {
  backoffMultiplier,
  isOnlyNoisyPaths,
  isPanelTabVisible,
  isWindowActive,
  isWindowVisible,
  recordTimerTick,
  safeMax,
  withBgSlot,
} from "./shared/perf-guard.js";

const textOf = (v) => (v && typeof v === "object" ? tr(v.zh, v.en) : v);

const scans = (globalThis[Symbol.for("herdr.plus.changesStatus.v1")] ??= new Map());

async function repoStatus(root, on, { after, visiting, urgent }, cx, isCurrent, canRefresh) {
  const repo = JSON.stringify([on, root]);
  const now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (canRefresh()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable =
      scan?.status?.code === 0 &&
      Date.now() < scan.pollAt &&
      (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      const next = {};
      next.task = cx.spawn(async (cx) => {
        await cx.sleep(25);
        if (!canRefresh()) return;
        try {
          const res = await withBgSlot(() => {
            if (!canRefresh()) return null;
            next.started = Date.now();
            return exec(
              "git",
              ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"],
              { cwd: root, on, timeout: 10000 },
            );
          }, { priority: urgent ? "normal" : "low", maxHoldMs: 12000, label: "changes.status" });
          next.skipped = res.skipped || res.value === null;
          next.status = res.value;
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now();
          const duration = finished - (next.started ?? finished);
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          const mult = backoffMultiplier();
          next.pollAt = finished + Math.round((next.skipped ? 5000 : Math.max(10000, delay)) * mult);
          next.watchAt = next.skipped ? next.pollAt : finished + Math.round(Math.max(delay * mult, (mult - 1) * 500));
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    while (!scan.pollAt && !scan.task.is_done() && isCurrent()) await cx.sleep(150);
    if (!canRefresh()) return null;
    if (!scan.pollAt) continue;
    return scan;
  }
  return null;
}

function location() {
  const sp = spaces();
  const space = sp.find((s) => s.active);
  const f = focused();
  const ps = panes();
  const pane = f?.pane ? ps.find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const cwd = pane?.cwd || f?.cwd || effectiveSpaceFolder(space, ps);
  return { cwd, on, spaceId: space?.id ?? null };
}
const key = () => JSON.stringify(location());
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const countLines = (text) => (text ? text.split("\n").length - Number(text.endsWith("\n")) : 0);
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

const DIFF_ROW_H = 20;
const charWidth = (size) => size * 0.62;
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - ((s.length - 1) % 4) + 4));

function diffRows(lines) {
  let old = 0;
  let next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) {
      old = +match[1];
      next = +match[2];
      return { kind: "@", text: line };
    }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") {
      old++;
      return { kind, number: next++, text: untab(line.slice(1)) || " " };
    }
    return { kind: "", text: line };
  });
}

function parseNumstat(stdout) {
  const map = {};
  for (const entry of String(stdout ?? "").split("\0")) {
    const [a, d, ...parts] = entry.split("\t");
    if (!parts.length) continue;
    const path = parts.join("\t");
    map[path] = { add: Number(a) || 0, del: Number(d) || 0, binary: a === "-" };
  }
  return map;
}

export default class PlusChanges extends View {
  init(_props, cx) {
    this.mode = "working"; // "working" | "graph"
    this.staged = [];
    this.unstaged = [];
    this.rows = [];
    this.longest = 0;
    this.fileRowLimit = 120;
    this.wasVisible = false;

    this.graphAllBranches = true;
    this.graphFilter = "";
    this.graphCommits = [];
    this.graphLayout = [];
    this.selectedCommit = null;
    this.commitFiles = [];
    this.selectedCommitFile = null;
    this.commitDiffRows = [];
    this.commitDiffTruncated = false;
    this.requestedSidebarCommitSha = null;
    const initSideReq = shared("plus.git.sidebar");
    this.lastSidebarReqAt = !initSideReq?.at || Date.now() - initSideReq.at > 5000 ? (initSideReq?.at ?? 0) : 0;
    this.historyPath = null;
    this.lastBumpAt = shared("plus.git.bump") ?? 0;

    this.message = "";
    this.branch = "";
    this.open = null;
    this.foldStaged = false;
    this.foldUnstaged = false;
    this.hoveredRow = null;
    this.lastDiscardToken = null;
    this.context = null;
    this.root = null;
    this.on = null;
    this.error = null;
    this.note = null;
    this.loading = false;
    this.loadingGraph = false;
    this.busy = false;
    this.typing = false;
    this.limited = false;
    this.handle = cx.focus_handle();

    this.inputLang = getLang();
    this.rebuildingInputs = false;
    this.input = this.createCommitInput();
    this.graphSearchInput = this.createGraphSearchInput();

    if (checking()) return;
    this.wasVisible = this.isPanelVisible() && isWindowVisible();
    this.refresh(cx);
    cx.timer.every(500, (cx) => this.refreshIfDue(cx));
  }

  createCommitInput(value = "") {
    const input = InputState.new({
      placeholder: tr("输入提交说明 (Enter 提交)…", "Commit message (Enter to commit)…"),
      value,
    });
    input.on("change", (_e, cx) => {
      if (this.input !== input) return;
      const hadMessage = Boolean(this.message.trim());
      this.message = input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    input.on("submit", (_e, cx) => {
      if (this.input !== input) return;
      this.commit(cx);
    });
    input.on("focus", (_e, cx) => {
      if (this.input !== input) return;
      this.typing = true;
      cx.notify();
    });
    input.on("blur", (_e, cx) => {
      if (this.input !== input) return;
      this.typing = false;
      cx.notify();
    });
    return input;
  }

  createGraphSearchInput(value = "") {
    const input = InputState.new({
      placeholder: tr("筛选提交 / 分支 / SHA…", "Filter commits / branches / SHA…"),
      value,
    });
    input.on("change", (_e, cx) => {
      if (this.graphSearchInput !== input) return;
      this.graphFilter = input.value().trim().toLowerCase();
      cx.notify();
    });
    input.on("focus", (_e, cx) => {
      if (this.graphSearchInput !== input) return;
      this.typing = true;
      cx.notify();
    });
    input.on("blur", (_e, cx) => {
      if (this.graphSearchInput !== input) return;
      this.typing = false;
      cx.notify();
    });
    return input;
  }

  isPanelVisible() {
    return isPanelTabVisible("changes");
  }

  cancelWatch(context) {
    if (!context?.watch) return;
    const { pending } = context.watch;
    context.watch = null;
    pending?.cancel();
  }

  refreshIfDue(cx) {
    recordTimerTick("plus-changes.poll", 500);
    const context = this.context;
    const visible = this.isPanelVisible() && isWindowVisible();
    if (!visible) {
      if (context && this.wasVisible) context.catchUp = true;
      this.wasVisible = false;
      this.cancelWatch(context);
      return;
    }
    const active = isWindowActive();
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading || this.busy) return;
    const now = Date.now();
    const pollAt = context.pollAt + (backoffMultiplier() - 1) * 10000;
    const due = context.retryAt
      ? now >= context.retryAt
      : context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= pollAt;
    if (due) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root || !this.isPanelVisible() || !isWindowVisible()) return;
    this.cancelWatch(context);
    const watch = { root };
    context.watch = watch;
    cx.spawn(async (cx) => {
      try {
        while (this.context === context && context.watch === watch) {
          if (!this.isPanelVisible() || !isWindowVisible()) break;
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          watch.pending = null;
          if (!paths.length || context.watch !== watch || !this.isPanelVisible() || !isWindowVisible()) break;
          if (isOnlyNoisyPaths(paths, root)) {
            await cx.sleep(Math.round(500 * backoffMultiplier()));
            continue;
          }
          if (!this.current(context)) break;
          context.dirtyAt = Date.now() + 1;
          this.refreshIfDue(cx);
          await cx.sleep(Math.round(450 * backoffMultiplier()));
        }
      } catch {} finally {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  updateSharedCount(spaceId, count) {
    if (!spaceId) return;
    const cur = shared("plus.changes.counts") ?? {};
    if (cur[spaceId] === count) return;
    setShared("plus.changes.counts", { ...cur, [spaceId]: count });
  }

  refresh(cx, force = false) {
    const loc = location();
    const { cwd, on, spaceId } = loc;
    const next = JSON.stringify(loc);
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.cancelWatch(this.context);
      this.context = { key: next, on, spaceId, dirtyAt: 0 };
      this.root = null;
      this.staged = [];
      this.unstaged = [];
      this.open = null;
      this.branch = "";
      this.fileRowLimit = 120;
      this.setLines([]);
      this.graphCommits = [];
      this.graphLayout = [];
      this.selectedCommit = null;
      this.commitFiles = [];
      this.selectedCommitFile = null;
      this.commitDiffRows = [];
      this.commitDiffTruncated = false;
      this.message = "";
      this.input.set_value("");
      this.error = null;
      this.note = null;
      this.closed = false;
      this.limited = false;
      this.loading = false;
      this.loadingGraph = false;
    }
    const context = this.context;
    const now = Date.now();
    const visible = () => this.isPanelVisible() && isWindowVisible();
    if (!visible()) {
      this.cancelWatch(context);
      context.catchUp = true;
      context.pollAt = context.watchAt = now + 15000;
      return;
    }
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.retryAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading || this.busy) {
      if (force) {
        context.catchUp = true;
        context.dirtyAt = now + 1;
      }
      return;
    }
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting: visiting || force,
      urgent: force || visiting || context.catchUp,
    };
    const canRefresh = () => this.current(context) && visible() && (force || visiting || isWindowActive());
    context.catchUp = false;
    context.retryAt = 0;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        if (!canRefresh()) return;
        if (context.gitRoot === undefined) {
          const top = await exec("git", [...READ, "rev-parse", "--show-toplevel"], { cwd, on, timeout: 6000 });
          if (!this.current(context)) return;
          context.gitRoot = top.code === 0 ? top.stdout.trim() : /not a git repository/i.test(top.stderr) ? null : undefined;
          if (context.gitRoot === undefined) throw new Error(top.stderr || top.stdout);
        }
        if (!canRefresh()) return;
        const root = context.gitRoot;
        if (!root) {
          this.root = null;
          this.staged = [];
          this.unstaged = [];
          this.setLines([]);
          this.open = null;
          this.branch = "";
          this.graphCommits = [];
          this.graphLayout = [];
          this.selectedCommit = null;
          this.commitFiles = [];
          this.selectedCommitFile = null;
          this.commitDiffRows = [];
          this.commitDiffTruncated = false;
          this.error = { zh: "当前目录不是 Git 仓库", en: "Current directory is not a Git repository" };
          this.updateSharedCount(spaceId, 0);
          return;
        }
        const git = (args) => exec("git", [...READ, ...args], { cwd: root, on, timeout: 10000 });
        this.watch(root, context, cx);
        const scan = await repoStatus(root, on, request, cx, () => this.context === context, canRefresh);
        if (!scan) return;
        const { status, started, pollAt, watchAt } = scan;
        context.pollAt = pollAt;
        context.watchAt = watchAt;
        if (scan.skipped) {
          context.retryAt = pollAt;
          return;
        }
        context.lastStatus = started;
        if (context.dirtyAt <= started) context.dirtyAt = 0;
        if (scan.error) throw scan.error;
        if (status.code !== 0) throw new Error(status.stderr);
        if (request.urgent && request.after > started) context.catchUp = true;

        const br = await git(["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => null);
        if (!canRefresh()) return;
        const branchName = br?.code === 0 ? br.stdout.trim() : "HEAD";

        const tokens = status.stdout.split("\0");
        const parsedEntries = [];
        for (let i = 0; i < tokens.length; i++) {
          const entry = tokens[i];
          if (!entry) continue;
          const xy = entry.slice(0, 2);
          const path = entry.slice(3);
          if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") i++;
          parsedEntries.push({ xy, path });
        }
        const shown = parsedEntries.slice(0, 1000);
        let stagedStats = {};
        let unstagedStats = {};
        if (shown.some((entry) => entry.xy !== "??")) {
          const [stagedRes, unstagedRes] = await Promise.all([
            git(["diff", "--cached", "--numstat", "-z", "--no-renames"]),
            git(["diff", "--numstat", "-z", "--no-renames"]),
          ]);
          if (stagedRes.code === 0) stagedStats = parseNumstat(stagedRes.stdout);
          if (unstagedRes.code === 0) unstagedStats = parseNumstat(unstagedRes.stdout);
        }

        const staged = [];
        const unstaged = [];
        const uniquePaths = new Set();
        for (const { xy, path } of shown) {
          uniquePaths.add(path);
          const x = xy[0];
          const y = xy[1];
          if (xy === "??") {
            unstaged.push({ path, status: "A", fresh: true, add: 0, del: 0, binary: false });
            continue;
          }
          if (x !== " " && x !== "?") {
            const st = stagedStats[path] ?? { add: 0, del: 0, binary: false };
            staged.push({ path, status: x, fresh: false, ...st });
          }
          if (y !== " ") {
            const st = unstagedStats[path] ?? { add: 0, del: 0, binary: false };
            unstaged.push({ path, status: y, fresh: false, ...st });
          }
        }

        if (!canRefresh()) return;
        this.root = root;
        this.on = on;
        this.branch = branchName;
        this.staged = staged;
        this.unstaged = unstaged;
        this.limited = parsedEntries.length > 1000;
        this.error = null;
        this.updateSharedCount(spaceId, uniquePaths.size);

        if (this.open) {
          const pool = this.open.section === "staged" ? staged : unstaged;
          if (!pool.some((f) => f.path === this.open.path)) {
            this.open = null;
            this.setLines([]);
          }
        }
        if (!this.open && !this.closed) {
          if (unstaged.length) this.open = { path: unstaged[0].path, section: "unstaged" };
          else if (staged.length) this.open = { path: staged[0].path, section: "staged" };
        }
        if (this.open) {
          try {
            await this.load(this.open.path, this.open.section, context);
          } catch {
            if (this.current(context)) {
              this.setLines([tr("无法预览差异（文件过大或无法读取）", "Unable to preview diff (file too large or unreadable)")]);
            }
          }
        }
        if (canRefresh() && (this.mode === "graph" || this.requestedSidebarCommitSha)) {
          await this.loadGraph(context);
        }
      } catch (e) {
        if (this.current(context)) this.error = String(e);
      } finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  async loadGraph(context) {
    if (!this.root || !this.current(context) || !this.isPanelVisible() || !isWindowVisible()) return;
    this.loadingGraph = true;
    try {
      const args = [
        ...READ,
        "log",
        ...(this.graphAllBranches ? ["--all"] : []),
        "--topo-order",
        "-n",
        "150",
        "--format=%H%x09%h%x09%P%x09%D%x09%an%x09%cr%x09%s",
        ...(this.historyPath && this.historyPath !== "." ? ["--", this.historyPath] : []),
      ];
      const r = await exec("git", args, { cwd: this.root, on: this.on, timeout: 10000 }).catch(() => null);
      if (!this.current(context)) return;
      if (!r || r.code !== 0) {
        this.graphCommits = [];
        this.graphLayout = [];
        this.selectedCommit = null;
        this.commitFiles = [];
        this.selectedCommitFile = null;
        this.commitDiffRows = [];
        this.commitDiffTruncated = false;
        return;
      }
      const commits = parseGitGraphLog(r.stdout);
      this.graphCommits = commits;
      this.graphLayout = layoutGitGraph(commits);
      if (this.requestedSidebarCommitSha) {
        const reqSha = this.requestedSidebarCommitSha;
        this.requestedSidebarCommitSha = null;
        this.selectedCommit = commits.find((c) => c.sha === reqSha) ?? commits[0] ?? null;
      } else if (this.selectedCommit) {
        this.selectedCommit = commits.find((c) => c.sha === this.selectedCommit.sha) ?? commits[0] ?? null;
      } else {
        this.selectedCommit = commits[0] ?? null;
      }
      if (this.selectedCommit) {
        await this.loadCommitFiles(this.selectedCommit.sha, context);
      } else {
        this.commitFiles = [];
        this.selectedCommitFile = null;
        this.commitDiffRows = [];
        this.commitDiffTruncated = false;
      }
    } finally {
      if (this.current(context)) this.loadingGraph = false;
    }
  }

  async loadCommitFiles(sha, context) {
    if (!this.root || !sha || !this.current(context) || !this.isPanelVisible() || !isWindowVisible()) return;
    const git = (args) => exec("git", [...READ, ...args], { cwd: this.root, on: this.on, timeout: 10000 });
    const [ns, st] = await Promise.all([
      git(["diff-tree", "--no-commit-id", "--numstat", "-z", "-r", "--root", sha]),
      git(["diff-tree", "--no-commit-id", "--name-status", "-z", "-r", "--root", sha]),
    ]);
    if (!this.current(context)) return;
    const stats = ns.code === 0 ? parseNumstat(ns.stdout) : {};
    const toks = st.code === 0 ? st.stdout.split("\0").filter(Boolean) : [];
    const files = [];
    for (let i = 0; i + 1 < toks.length; i += 2) {
      const code = toks[i][0] || "M";
      const path = toks[i + 1];
      const s = stats[path] ?? { add: 0, del: 0, binary: false };
      files.push({ path, status: code, fresh: false, ...s });
    }
    this.commitFiles = files;
    if (!this.selectedCommitFile || !files.some((f) => f.path === this.selectedCommitFile)) {
      this.selectedCommitFile = files[0]?.path ?? null;
    }
    const selObj = files.find((f) => f.path === this.selectedCommitFile);
    if (selObj) {
      await this.loadCommitFileDiff(sha, selObj, context);
    } else {
      this.commitDiffRows = [];
      this.commitDiffTruncated = false;
    }
  }

  async loadCommitFileDiff(sha, fileObj, context) {
    if (!this.root || !sha || !fileObj || !this.current(context) || !this.isPanelVisible() || !isWindowVisible()) return;
    try {
      const args = [...READ, "diff-tree", "--no-commit-id", "-p", "--root", "--no-ext-diff", "--no-textconv", "--no-color", sha, "--", fileObj.path];
      const r = await exec("git", args, { cwd: this.root, on: this.on, timeout: 10000 });
      if (!this.current(context) || this.selectedCommit?.sha !== sha || this.selectedCommitFile !== fileObj.path) return;
      if (r.code !== 0) throw new Error(r.stderr || r.stdout);
      const all = r.stdout.replace(/\n$/, "").split("\n");
      const first = all.findIndex((l) => l.startsWith("@@"));
      const lines =
        first < 0
          ? [fileObj.binary ? tr("二进制文件已更改", "Binary file changed") : tr("无文本差异", "No text diff")]
          : all.slice(first);
      this.commitDiffTruncated = lines.length > 200;
      this.commitDiffRows = diffRows(
        lines.slice(0, 200).map((line) => (line.length > 2000 ? line.slice(0, 2000) + "…" : line)),
      );
    } catch (e) {
      if (this.current(context)) {
        this.commitDiffTruncated = false;
        this.commitDiffRows = diffRows([
          tr(`无法预览差异：${e.message ?? e}`, `Failed to preview diff: ${e.message ?? e}`),
        ]);
      }
    }
  }

  async load(path, section, context) {
    const pool = section === "staged" ? this.staged : this.unstaged;
    const file = pool.find((f) => f.path === path);
    const root = this.root;
    const on = this.on;
    if (!file) return;
    let lines;
    if (file.fresh) {
      const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      if (text === null) {
        lines = [tr("无法预览文件（二进制、过大或无法读取）", "Unable to preview file (binary, too large, or unreadable)")];
      } else if (text.includes("\0")) {
        lines = [tr("二进制文件 · 无文本差异", "Binary file · No text diff")];
      } else {
        file.add = countLines(text);
        lines = [
          `@@ -0,0 +1,${file.add} @@`,
          ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map((l) => `+${l}`),
        ];
      }
    } else {
      const args = [...READ, "diff", ...(section === "staged" ? ["--cached"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", path];
      const r = await exec("git", args, { cwd: root, on, timeout: 10000 });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n");
      const first = all.findIndex((l) => l.startsWith("@@"));
      lines =
        first < 0
          ? [file.binary ? tr("二进制文件已更改", "Binary file changed") : tr("无文本差异", "No text diff")]
          : all.slice(first);
    }
    if (this.current(context) && this.open?.path === path && this.open?.section === section) {
      this.setLines(
        lines.slice(0, 1500).map((line) => (line.length > 4000 ? line.slice(0, 4000) + tr("…（单行过长已截断）", "… (line truncated)") : line)),
      );
    }
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    this.longest = safeMax(this.rows, (row) => displayColumns(row.text));
  }

  pick(path, section, cx) {
    const same = this.open?.path === path && this.open?.section === section;
    this.open = same ? null : { path, section };
    this.setLines([]);
    this.note = null;
    this.closed = !this.open;
    const context = this.context;
    if (this.open) {
      cx.spawn(async (cx) => {
        try {
          await this.load(path, section, context);
        } catch (e) {
          if (this.current(context) && this.open?.path === path) {
            this.note = { zh: `无法预览差异：${e}`, en: `Failed to preview diff: ${e}` };
          }
        }
        cx.notify();
      });
    }
    cx.notify();
  }

  runGitOp(args, cx) {
    if (!this.root || this.busy) return;
    const root = this.root;
    const on = this.on;
    const context = this.context;
    this.busy = true;
    this.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("git", args, { cwd: root, on });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
      } catch (e) {
        if (this.current(context)) this.note = String(e.message ?? e);
      } finally {
        this.busy = false;
        this.refresh(cx, true);
        cx.notify();
      }
    });
  }

  executeDiscard(payload, cx, { fromRender = false } = {}) {
    if (!this.root || this.busy) return;
    const root = this.root;
    const on = this.on;
    const context = this.context;
    this.busy = true;
    this.note = null;
    if (!fromRender) cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (payload.all) {
          const r = await exec("git", ["checkout", "--", "."], { cwd: root, on });
          if (r.code !== 0) throw new Error(r.stderr || r.stdout);
          await exec("git", ["clean", "-fd"], { cwd: root, on });
        } else if (payload.fresh) {
          const abs = joinPath(root, payload.path);
          if (!on) await fs.unlink(abs).catch(async () => {
            await exec("git", ["clean", "-f", "--", payload.path], { cwd: root, on });
          });
          else await exec("git", ["clean", "-f", "--", payload.path], { cwd: root, on });
        } else {
          const r = await exec("git", ["checkout", "--", payload.path], { cwd: root, on });
          if (r.code !== 0) throw new Error(r.stderr || r.stdout);
        }
      } catch (e) {
        if (this.current(context)) this.note = { zh: `丢弃失败：${e.message ?? e}`, en: `Discard failed: ${e.message ?? e}` };
      } finally {
        this.busy = false;
        this.refresh(cx, true);
        cx.notify();
      }
    });
  }

  commit(cx) {
    if (!this.message.trim() || !this.root || this.busy || this.loading || this.context?.key !== key()) return;
    const root = this.root;
    const on = this.on;
    const context = this.context;
    const message = this.message.trim();
    const hasStaged = this.staged.length > 0;
    this.busy = true;
    this.note = null;
    cx.spawn(async (cx) => {
      try {
        const steps = hasStaged ? [["commit", "-m", message]] : [["add", "-A"], ["commit", "-m", message]];
        for (const args of steps) {
          const r = await exec("git", args, { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        if (this.current(context)) {
          this.message = "";
          this.input.set_value("");
          notify({ title: tr("Git 提交成功", "Git commit succeeded"), body: message, level: "success", timeout: 2500 });
          await this.loadGraph(context).catch(() => {});
        }
      } catch (e) {
        if (this.current(context)) this.note = { zh: `提交失败：${e}`, en: `Commit failed: ${e}` };
      } finally {
        this.busy = false;
        this.refresh(cx, true);
        cx.notify();
      }
    });
    cx.notify();
  }

  diffRow({ kind, number, text }, t, codeSize) {
    if (kind === "@") {
      return div()
        .w_full()
        .h(DIFF_ROW_H)
        .px(10)
        .flex()
        .items_center()
        .flex_none()
        .truncate()
        .bg(withAlpha(t.ansi4, "12"))
        .text_size(11)
        .text_color(t.ansi4)
        .child(text);
    }
    return h_flex()
      .w_full()
      .h(DIFF_ROW_H)
      .flex_none()
      .items_center()
      .when(kind === "+", (e) => e.bg(withAlpha(t.ansi2, "18")))
      .when(kind === "-", (e) => e.bg(withAlpha(t.ansi1, "18")))
      .child(
        div()
          .w(34)
          .flex_none()
          .pr(5)
          .text_right()
          .text_size(10.5)
          .text_color(t.dim)
          .child(number === undefined ? "" : String(number)),
      )
      .child(
        div()
          .w(14)
          .flex_none()
          .text_center()
          .text_size(codeSize)
          .text_color(kind === "+" ? t.ansi2 : kind === "-" ? t.ansi1 : t.dim)
          .child(kind === "-" ? "−" : kind === "+" ? "+" : "\u00A0"),
      )
      .child(
        div()
          .flex_1()
          .min_w(0)
          .pl(2)
          .pr(8)
          .truncate()
          .text_size(codeSize)
          .text_color(kind === "-" ? t.muted : t.foreground)
          .child(text ? text.replace(/ /g, "\u00A0") : "\u00A0"),
      );
  }

  fileRow(f, section, t) {
    const slash = f.path.lastIndexOf("/");
    const name = slash >= 0 ? f.path.slice(slash + 1) : f.path;
    const dirPath = slash >= 0 ? f.path.slice(0, slash) : "";
    const active = this.open?.path === f.path && this.open?.section === section;
    const rowKey = `${section}:${f.path}`;
    const hovered = this.hoveredRow === rowKey;
    const miniBtn = (id, iconName, tip, fn) =>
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
          fn(cx);
        })
        .child(svg(`mods/plus-changes/assets/${iconName}.svg`).size(12));

    const badgeColor =
      f.status === "A" ? t.ansi2 : f.status === "D" || f.status === "U" ? t.ansi1 : f.status === "R" ? t.ansi4 : t.blocked;

    return h_flex()
      .id(`chg-${rowKey}`)
      .h(26)
      .flex_none()
      .px(8)
      .gap(6)
      .items_center()
      .rounded(6)
      .cursor_pointer()
      .tooltip(f.path)
      .when(active, (e) => e.bg(t.selected))
      .when(!active, (e) => e.hover((s) => s.bg(t.hover)))
      .on_hover((on, cx) => {
        if (on) this.hoveredRow = rowKey;
        else if (this.hoveredRow === rowKey) this.hoveredRow = null;
        cx.notify();
      })
      .on_mouse_down("left", (e, cx) => {
        if (e.click_count === 2) {
          cx.stop_propagation();
          openDiffTab(this.context?.spaceId, f.path, section);
        }
      })
      .on_click((_e, cx) => this.pick(f.path, section, cx))
      .child(div().w(12).flex_none().text_size(11).font_medium().text_color(badgeColor).child(f.status))
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(5)
          .items_baseline()
          .child(div().max_w(160).truncate().text_size(12.2).text_color(t.foreground).child(name))
          .when(Boolean(dirPath), (el) =>
            el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dirPath)),
          ),
      )
      .when(hovered, (el) =>
        el
          .child(miniBtn(`cdiff-${rowKey}`, "external", tr("在全屏 Git 视图中展开", "Open in full Git view"), () => openDiffTab(this.context?.spaceId, f.path, section)))
          .when(section === "unstaged", (x) =>
            x
              .child(
                miniBtn(`cdisc-${rowKey}`, "discard", tr("丢弃更改", "Discard changes"), () =>
                  confirmIfNeeded({
                    busy: true,
                    title: tr(`丢弃更改 (${name})`, `Discard changes (${name})`),
                    detail: f.fresh
                      ? tr(`将永久删除未跟踪文件 ${f.path}，确认吗？`, `Permanently delete untracked file ${f.path}?`)
                      : tr(`将丢弃 ${f.path} 的所有未暂存修改，确认吗？`, `Discard all unstaged changes in ${f.path}?`),
                    confirmText: tr("确认丢弃", "Discard"),
                    sharedAction: {
                      key: "plus.changes.discard",
                      value: { path: f.path, fresh: f.fresh, all: false, token: `${Date.now()}-${Math.random()}` },
                    },
                  }),
                ),
              )
              .child(miniBtn(`cstg-${rowKey}`, "plus", tr("暂存更改", "Stage changes"), (cx) => this.runGitOp(["add", "--", f.path], cx))),
          )
          .when(section === "staged", (x) =>
            x.child(miniBtn(`cunstg-${rowKey}`, "minus", tr("取消暂存", "Unstage changes"), (cx) => this.runGitOp(["reset", "HEAD", "--", f.path], cx))),
          ),
      )
      .when(!hovered && f.add > 0, (e) => e.child(div().text_size(10.5).text_color(t.ansi2).child(`+${f.add}`)))
      .when(!hovered && f.del > 0, (e) => e.child(div().text_size(10.5).text_color(t.ansi1).child(`−${f.del}`)));
  }

  renderCompactGraphLanes(row, graphW, t) {
    const STEP = 12;
    const HALF_H = 13.5;
    const ROW_HEIGHT = 27;
    const els = [];

    for (const [col, color] of row.topColors) {
      els.push(div().absolute().left(col * STEP + 6).top(0).w(2).h(HALF_H).bg(color));
    }
    for (const [col, color] of row.bottomColors) {
      els.push(div().absolute().left(col * STEP + 6).top(HALF_H).w(2).h(HALF_H).bg(color));
    }
    for (const conn of row.hConns) {
      const x1 = Math.min(conn.fromCol, conn.toCol) * STEP + 6;
      const x2 = Math.max(conn.fromCol, conn.toCol) * STEP + 6;
      if (conn.half === "top") {
        els.push(div().absolute().left(x1).top(13).w(Math.max(2, x2 - x1 + 2)).h(2).bg(conn.color));
      } else {
        els.push(div().absolute().left(conn.fromCol * STEP + 6).top(13).w(2).h(5).bg(conn.color));
        els.push(div().absolute().left(x1).top(17).w(Math.max(2, x2 - x1 + 2)).h(2).bg(conn.color));
        els.push(div().absolute().left(conn.toCol * STEP + 6).top(17).w(2).h(10).bg(conn.color));
      }
    }

    const cxPos = row.nodeCol * STEP + 3;
    els.push(
      div()
        .absolute()
        .left(cxPos)
        .top(10)
        .size(8)
        .rounded_full()
        .when(row.isMerge, (el) => el.bg(t.background).border_2().border_color(row.nodeColor))
        .when(!row.isMerge, (el) => el.bg(row.nodeColor))
        .when(row.isHead, (el) => el.border_2().border_color(t.foreground)),
    );

    return div().w(graphW).h(ROW_HEIGHT).flex_none().relative().children(els);
  }

  renderGraphSection(t, codeSize) {
    const monoFont = settings().font_family ?? "JetBrains Mono";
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
    const graphW = Math.min(80, Math.max(22, maxCols * 12 + 8));
    const selCommit = this.selectedCommit;
    const context = this.context;

    return v_flex()
      .flex_1()
      .min_h(0)
      .child(
        h_flex()
          .h(30)
          .flex_none()
          .px(8)
          .gap(6)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(
            h_flex()
              .flex_1()
              .h(22)
              .px(7)
              .gap(5)
              .items_center()
              .rounded(6)
              .border_1()
              .border_color(t.border)
              .bg(t.chrome)
              .child(svg("mods/plus-changes/assets/search.svg").size(12).text_color(t.dim))
              .child(Input.new(this.graphSearchInput).flex_1().h_full().text_size(11.5).text_color(t.foreground)),
          )
          .when(Boolean(this.historyPath), (el) =>
            el.child(
              div()
                .id("chg-gr-path")
                .px(6)
                .py(2)
                .rounded(5)
                .bg(withAlpha(t.accent, "20"))
                .text_size(11)
                .text_color(t.accent)
                .cursor_pointer()
                .tooltip(tr(`路径过滤: ${this.historyPath}（点击清除）`, `Path filter: ${this.historyPath} (click to clear)`))
                .on_click((_e, cx) => {
                  this.historyPath = null;
                  cx.spawn(async (cx) => {
                    await this.loadGraph(context);
                    cx.notify();
                  });
                })
                .child(tr(`路径: ${baseName(this.historyPath)} ×`, `Path: ${baseName(this.historyPath)} ×`)),
            ),
          )
          .child(
            div()
              .id("chg-gr-branch")
              .px(6)
              .py(2)
              .rounded(5)
              .bg(this.graphAllBranches ? withAlpha(t.accent, "20") : "#00000000")
              .text_size(11)
              .text_color(this.graphAllBranches ? t.accent : t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => {
                this.graphAllBranches = !this.graphAllBranches;
                cx.spawn(async (cx) => {
                  await this.loadGraph(context);
                  cx.notify();
                });
              })
              .child(this.graphAllBranches ? tr("全部分支", "All Branches") : tr("当前分支", "Current")),
          ),
      )
      .child(
        div()
          .flex_1()
          .min_h(120)
          .relative()
          .border_b(1)
          .border_color(t.border)
          .child(
            v_flex()
              .id("chg-graph-rows")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .when(this.error, (el) => el.child(div().p(10).text_size(12).text_color(t.dim).child(textOf(this.error))))
              .when(!this.error && visibleRows.length === 0, (el) =>
                el.child(
                  div()
                    .p(10)
                    .text_size(12)
                    .text_color(t.dim)
                    .child(
                      this.loading || this.loadingGraph
                        ? tr("正在加载提交树…", "Loading commit graph…")
                        : tr("没有匹配的提交记录", "No matching commits"),
                    ),
                ),
              )
              .children(
                visibleRows.map((row) => {
                  const c = row.commit;
                  const selected = selCommit?.sha === c.sha;
                  return h_flex()
                    .id(`cgr-${c.sha}`)
                    .w_full()
                    .h(27)
                    .flex_none()
                    .px(6)
                    .gap(5)
                    .items_center()
                    .cursor_pointer()
                    .when(selected, (el) => el.bg(t.selected))
                    .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
                    .on_mouse_down("left", (e, cx) => {
                      if (e.click_count === 2) {
                        cx.stop_propagation();
                        openDiffTab(this.context?.spaceId, this.selectedCommitFile, "commit", c.sha);
                      }
                    })
                    .on_click((_e, cx) => {
                      this.selectedCommit = c;
                      this.commitFiles = [];
                      this.selectedCommitFile = null;
                      this.commitDiffRows = [];
                      this.commitDiffTruncated = false;
                      cx.notify();
                      cx.spawn(async (cx) => {
                        await this.loadCommitFiles(c.sha, context);
                        cx.notify();
                      });
                    })
                    .child(this.renderCompactGraphLanes(row, graphW, t))
                    .when(c.refs.length > 0, (el) =>
                      el.child(
                        (() => {
                          const rf = c.refs[0];
                          const rc = rf.kind === "head" ? t.ansi2 : rf.kind === "tag" ? t.blocked : rf.kind === "remote" ? t.muted : t.ansi4;
                          return div()
                            .flex_none()
                            .max_w(72)
                            .truncate()
                            .px(4)
                            .py(1)
                            .rounded(4)
                            .bg(withAlpha(rc, "1c"))
                            .text_size(9.5)
                            .font_semibold()
                            .text_color(rc)
                            .child(rf.label);
                        })(),
                      ),
                    )
                    .child(div().flex_1().min_w(0).truncate().text_size(11.8).text_color(t.foreground).tooltip(c.subject).child(c.subject))
                    .child(div().flex_none().font_family(monoFont).text_size(10.5).text_color(t.dim).child(c.shortSha));
                }),
              ),
          )
          .child(Scrollbar.vertical("chg-graph-rows").absolute().inset_0()),
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(140)
          .when(Boolean(selCommit), (el) =>
            el.child(
              h_flex()
                .h(26)
                .flex_none()
                .px(10)
                .gap(6)
                .items_center()
                .bg(t.chrome)
                .border_b(1)
                .border_color(t.border)
                .child(
                  div()
                    .id("chg-copy-sha")
                    .px(5)
                    .py(1)
                    .rounded(4)
                    .bg(t.raised)
                    .font_family(monoFont)
                    .text_size(10.5)
                    .text_color(t.accent)
                    .cursor_pointer()
                    .tooltip(tr("点击复制完整 SHA", "Click to copy full SHA"))
                    .on_click((_e, cx) => {
                      cx.write_to_clipboard(selCommit.sha);
                      notify({ title: tr("已复制提交 SHA", "Commit SHA copied"), body: selCommit.sha, level: "info", timeout: 1500 });
                    })
                    .child(selCommit.shortSha),
                )
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .text_size(11)
                    .text_color(t.dim)
                    .child(
                      tr(
                        `${selCommit.author} · ${selCommit.when} · ${this.commitFiles.length} 个文件`,
                        `${selCommit.author} · ${selCommit.when} · ${this.commitFiles.length} ${this.commitFiles.length === 1 ? "file" : "files"}`,
                      ),
                    ),
                )
                .child(
                  div()
                    .id("chg-commit-full")
                    .px(4)
                    .rounded(4)
                    .text_size(11)
                    .text_color(t.accent)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click(() => openDiffTab(this.context?.spaceId, this.selectedCommitFile, "commit", selCommit.sha))
                    .child(tr("全屏 ⤢", "Full ⤢")),
                ),
            ),
          )
          .child(
            div()
              .flex_1()
              .min_h(0)
              .relative()
              .child(
                v_flex()
                  .id("chg-commit-inspector")
                  .absolute()
                  .inset_0()
                  .overflow_y_scroll()
                  .p(6)
                  .gap(2)
                  .when(this.commitFiles.length === 0, (el) =>
                    el.child(
                      div()
                        .p(8)
                        .text_size(11.5)
                        .text_color(t.dim)
                        .child(selCommit ? tr("该提交没有文件差异", "No file changes in this commit") : tr("请选择一个提交", "Select a commit")),
                    ),
                  )
                  .children(
                    this.commitFiles.flatMap((f) => {
                      const slash = f.path.lastIndexOf("/");
                      const fName = slash >= 0 ? f.path.slice(slash + 1) : f.path;
                      const fDir = slash >= 0 ? f.path.slice(0, slash) : "";
                      const expanded = this.selectedCommitFile === f.path;
                      const badgeC = f.status === "A" ? t.ansi2 : f.status === "D" ? t.ansi1 : t.blocked;
                      const out = [
                        h_flex()
                          .id(`cgf-${f.path}`)
                          .h(25)
                          .flex_none()
                          .px(6)
                          .gap(6)
                          .items_center()
                          .rounded(5)
                          .cursor_pointer()
                          .when(expanded, (d) => d.bg(t.selected))
                          .when(!expanded, (d) => d.hover((s) => s.bg(t.hover)))
                          .on_mouse_down("left", (e, cx) => {
                            if (e.click_count === 2 && selCommit) {
                              cx.stop_propagation();
                              openDiffTab(this.context?.spaceId, f.path, "commit", selCommit.sha);
                            }
                          })
                          .on_click((_e, cx) => {
                            if (expanded) {
                              this.selectedCommitFile = null;
                              this.commitDiffRows = [];
                              this.commitDiffTruncated = false;
                              cx.notify();
                            } else if (selCommit) {
                              this.selectedCommitFile = f.path;
                              this.commitDiffRows = [];
                              this.commitDiffTruncated = false;
                              cx.notify();
                              cx.spawn(async (cx) => {
                                await this.loadCommitFileDiff(selCommit.sha, f, context);
                                cx.notify();
                              });
                            }
                          })
                          .child(svg(`mods/plus-changes/assets/chevron-${expanded ? "down" : "right"}.svg`).size(10.5).flex_none().text_color(t.dim))
                          .child(div().w(12).flex_none().text_size(10.5).text_color(badgeC).child(f.status))
                          .child(
                            h_flex()
                              .flex_1()
                              .min_w(0)
                              .gap(5)
                              .items_baseline()
                              .tooltip(f.path)
                              .child(div().max_w(150).truncate().text_size(12).text_color(t.foreground).child(fName))
                              .when(Boolean(fDir), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(fDir))),
                          )
                          .when(f.add > 0, (d) => d.child(div().text_size(10.5).text_color(t.ansi2).child(`+${f.add}`)))
                          .when(f.del > 0, (d) => d.child(div().text_size(10.5).text_color(t.ansi1).child(`−${f.del}`))),
                      ];
                      if (expanded && this.commitDiffRows.length > 0) {
                        out.push(
                          v_flex()
                            .id(`cgf-diff-${f.path}`)
                            .my(2)
                            .rounded(6)
                            .border_1()
                            .border_color(t.border)
                            .bg(t.background)
                            .overflow_hidden()
                            .font_family(monoFont)
                            .children(this.commitDiffRows.map((dr) => this.diffRow(dr, t, codeSize)))
                            .when(this.commitDiffTruncated && selCommit, (el) =>
                              el.child(
                                div()
                                  .id(`cgf-more-${f.path}`)
                                  .px(10)
                                  .py(5)
                                  .border_t(1)
                                  .border_color(t.border)
                                  .bg(t.chrome)
                                  .text_size(11)
                                  .text_color(t.accent)
                                  .cursor_pointer()
                                  .on_click(() => openDiffTab(this.context?.spaceId, f.path, "commit", selCommit.sha))
                                  .child(tr("在全屏双栏视图查看完整差异 ⤢", "View full diff in split view ⤢")),
                              ),
                            ),
                        );
                      }
                      return out;
                    }),
                  ),
              )
              .child(Scrollbar.vertical("chg-commit-inspector").absolute().inset_0()),
          ),
      );
  }

  renderWorkingSection(t, codeSize) {
    const fileCount = this.staged.length + this.unstaged.length;
    const enabled = Boolean(this.message.trim() && this.root && !this.busy && !this.loading && fileCount > 0);
    const hasStaged = this.staged.length > 0;

    const fileRows = (el, files, section) =>
      el
        .children(files.slice(0, this.fileRowLimit).map((file) => this.fileRow(file, section, t)))
        .when(files.length > this.fileRowLimit, (x) =>
          x.child(
            div()
              .id(`changes-more-${section}`)
              .h(24)
              .px(8)
              .flex()
              .items_center()
              .rounded(5)
              .cursor_pointer()
              .text_size(11)
              .text_color(t.accent)
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => {
                this.fileRowLimit += 120;
                cx.notify();
              })
              .child(tr("显示更多", "Show more")),
          ),
        );

    const sectionHeader = (id, title, count, folded, toggleFn, actions) =>
      h_flex()
        .id(id)
        .h(25)
        .flex_none()
        .px(8)
        .gap(5)
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(toggleFn)
        .child(svg(`mods/plus-changes/assets/chevron-${folded ? "right" : "down"}.svg`).size(11.5).text_color(t.dim))
        .child(div().text_size(11).font_semibold().text_color(t.muted).child(title))
        .child(div().px(5).rounded(8).bg(t.raised).text_size(10).text_color(t.dim).child(String(count)))
        .child(div().flex_1())
        .children(actions);

    return v_flex()
      .flex_1()
      .min_h(0)
      .child(
        div()
          .flex_1()
          .min_h(60)
          .relative()
          .border_b(1)
          .border_color(t.border)
          .child(
            v_flex()
              .id("changes-list")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .p(6)
              .gap(2)
              .when(this.staged.length > 0, (el) =>
                el
                  .child(
                    sectionHeader(
                      "sec-staged",
                      tr("已暂存更改", "Staged"),
                      this.staged.length,
                      this.foldStaged,
                      (_e, cx) => {
                        this.foldStaged = !this.foldStaged;
                        cx.notify();
                      },
                      [
                        div()
                          .id("unstg-all")
                          .px(5)
                          .py(1)
                          .rounded(4)
                          .text_size(10.5)
                          .text_color(t.muted)
                          .hover((s) => s.bg(t.raised).text_color(t.foreground))
                          .on_click((_e, cx) => {
                            cx.stop_propagation();
                            this.runGitOp(["reset", "HEAD", "--"], cx);
                          })
                          .child(tr("− 全部取消", "− Unstage All")),
                      ],
                    ),
                  )
                  .when(!this.foldStaged, (x) => fileRows(x, this.staged, "staged")),
              )
              .when(this.unstaged.length > 0, (el) =>
                el
                  .child(
                    sectionHeader(
                      "sec-unstaged",
                      tr("未暂存更改", "Unstaged"),
                      this.unstaged.length,
                      this.foldUnstaged,
                      (_e, cx) => {
                        this.foldUnstaged = !this.foldUnstaged;
                        cx.notify();
                      },
                      [
                        div()
                          .id("disc-all")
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
                              detail: tr(
                                "确定丢弃当前仓库中所有未暂存修改和未跟踪文件吗？此操作不可撤销。",
                                "Discard all unstaged changes and untracked files in this repository? This cannot be undone.",
                              ),
                              confirmText: tr("全部丢弃", "Discard All"),
                              sharedAction: { key: "plus.changes.discard", value: { all: true, token: `${Date.now()}` } },
                            });
                          })
                          .child(tr("↺ 全部丢弃", "↺ Discard All")),
                        div()
                          .id("stg-all")
                          .px(5)
                          .py(1)
                          .rounded(4)
                          .text_size(10.5)
                          .text_color(t.muted)
                          .hover((s) => s.bg(t.raised).text_color(t.ansi2))
                          .on_click((_e, cx) => {
                            cx.stop_propagation();
                            this.runGitOp(["add", "-A"], cx);
                          })
                          .child(tr("+ 全部暂存", "+ Stage All")),
                      ],
                    ),
                  )
                  .when(!this.foldUnstaged, (x) => fileRows(x, this.unstaged, "unstaged")),
              )
              .when(fileCount === 0, (el) =>
                el.child(
                  div()
                    .p(10)
                    .text_size(12)
                    .text_color(t.dim)
                    .child(
                      textOf(this.error) ||
                        (this.loading
                          ? tr("正在加载变更…", "Loading changes…")
                          : this.root
                            ? tr("工作区干净，没有未提交更改", "Working tree clean, no uncommitted changes")
                            : tr("未绑定目录", "No folder linked")),
                    ),
                ),
              ),
          )
          .child(Scrollbar.vertical("changes-list").absolute().inset_0()),
      )
      .when(this.limited, (el) =>
        el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child(tr("仅显示前 1,000 个变更文件", "Showing first 1,000 changed files"))),
      )
      .when(Boolean(this.open), (el) =>
        el.child(
          h_flex()
            .h(26)
            .flex_none()
            .px(10)
            .gap(6)
            .items_center()
            .bg(t.chrome)
            .border_b(1)
            .border_color(t.border)
            .child(div().truncate().text_size(11.5).font_medium().text_color(t.foreground).tooltip(this.open.path).child(baseName(this.open.path)))
            .child(div().flex_none().text_size(10.5).text_color(t.dim).child(this.open.section === "staged" ? tr("已暂存", "Staged") : tr("未暂存", "Unstaged")))
            .child(div().flex_1())
            .child(
              div()
                .id("chg-expand-btn")
                .px(4)
                .rounded(4)
                .text_size(11)
                .text_color(t.accent)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click(() => openDiffTab(this.context?.spaceId, this.open.path, this.open.section))
                .child(tr("双栏对比 ⤢", "Split Diff ⤢")),
            ),
        ),
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .font_family(settings().font_family ?? "JetBrains Mono")
          .text_size(codeSize)
          .child(
            div()
              .id("changes-diff-x")
              .size_full()
              .overflow_x_scrollbar()
              .child(
                div()
                  .w_full()
                  .min_w(Math.max(300, this.longest * charWidth(codeSize) + 56))
                  .h_full()
                  .child(
                    v_virtual_list(
                      "changes-diff",
                      this.rows.length,
                      DIFF_ROW_H,
                      (i) => String(i),
                      (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, codeSize)),
                    ).size_full(),
                  ),
              ),
          )
          .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
          .when(!this.open && fileCount > 0, (el) =>
            el.child(
              div()
                .absolute()
                .top(8)
                .px(12)
                .text_size(11.5)
                .text_color(t.dim)
                .child(tr("点击文件预览差异，双击展开全屏双栏视图", "Click a file to preview diff, double-click for full split view")),
            ),
          ),
      )
      .when(Boolean(this.note), (el) => el.child(div().px(10).py(4).text_size(11).text_color(t.ansi1).child(textOf(this.note))))
      .child(
        h_flex()
          .flex_none()
          .p(8)
          .gap(6)
          .border_t(1)
          .border_color(t.border)
          .child(
            div()
              .id("commit-message")
              .flex_1()
              .min_w(0)
              .h(30)
              .px(9)
              .flex()
              .items_center()
              .rounded(7)
              .border_1()
              .border_color(this.typing ? t.accent : t.border)
              .cursor_text()
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)),
          )
          .child(
            div()
              .id("commit")
              .h(30)
              .px(11)
              .flex()
              .items_center()
              .rounded(7)
              .bg(enabled ? t.solid : t.raised)
              .text_color(enabled ? t.solid_foreground : t.dim)
              .text_size(11.5)
              .font_medium()
              .when(enabled, (e) => e.cursor_pointer())
              .on_click((_e, cx) => this.commit(cx))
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

  render(cx) {
    if (this.inputLang !== getLang() && !this.rebuildingInputs) {
      this.rebuildingInputs = true;
      cx.spawn(async (cx) => {
        try {
          await cx.sleep(1);
          const nextLang = getLang();
          const commitVal = this.input?.value?.() ?? this.message ?? "";
          const searchVal = this.graphSearchInput?.value?.() ?? "";
          const oldInput = this.input;
          const oldSearch = this.graphSearchInput;
          this.input = this.createCommitInput(commitVal);
          this.graphSearchInput = this.createGraphSearchInput(searchVal);
          oldInput?.release?.();
          oldSearch?.release?.();
          this.inputLang = nextLang;
        } finally {
          this.rebuildingInputs = false;
          cx.notify();
        }
      });
    }

    const visible = this.isPanelVisible() && isWindowVisible();
    const becameVisible = visible && !this.wasVisible;
    this.wasVisible = visible;
    if (!visible) this.cancelWatch(this.context);

    const bumpAt = shared("plus.git.bump") ?? 0;
    const bumped = bumpAt && bumpAt !== this.lastBumpAt;
    if (bumped) this.lastBumpAt = bumpAt;

    const visiting = key() !== this.context?.key;
    if (visible && (becameVisible || bumped)) this.refresh(cx, true);
    else if (visiting) this.refresh(cx);
    else if (visible) this.refreshIfDue(cx);

    const sideReq = shared("plus.git.sidebar");
    if (visible && sideReq?.at && sideReq.at !== this.lastSidebarReqAt && (!sideReq.spaceId || sideReq.spaceId === this.context?.spaceId)) {
      this.lastSidebarReqAt = sideReq.at;
      const targetMode = sideReq.mode === "graph" ? "graph" : "working";
      const modeChanged = this.mode !== targetMode;
      this.mode = targetMode;
      this.historyPath = sideReq.historyPath ?? null;
      const context = this.context;
      if (targetMode === "working" && sideReq.file) {
        this.open = { path: sideReq.file, section: sideReq.section === "staged" ? "staged" : "unstaged" };
        this.closed = false;
        if (this.root && context) {
          cx.spawn(async (cx) => {
            await this.load(sideReq.file, this.open.section, context).catch(() => {});
            cx.notify();
          });
        }
      } else if (targetMode === "graph") {
        if (sideReq.commitSha) this.requestedSidebarCommitSha = sideReq.commitSha;
        if (sideReq.file) this.selectedCommitFile = sideReq.file;
        if (this.root && context) {
          cx.spawn(async (cx) => {
            await this.loadGraph(context).catch(() => {});
            cx.notify();
          });
        }
      } else if (modeChanged && this.root && context) {
        cx.spawn(async (cx) => {
          await this.loadGraph(context).catch(() => {});
          cx.notify();
        });
      }
    }

    const discardReq = shared("plus.changes.discard");
    if (discardReq?.token && discardReq.token !== this.lastDiscardToken) {
      this.lastDiscardToken = discardReq.token;
      this.executeDiscard(discardReq, cx, { fromRender: true });
    }

    const t = theme();
    const codeSize = Math.max(11, Math.min(12.5, (settings().font_size ?? 14) - 2));
    const fileCount = this.staged.length + this.unstaged.length;
    const hdrBtn = (id, iconName, tip, fn) =>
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
        .child(svg(`mods/plus-changes/assets/${iconName}.svg`).size(13));

    const segBtn = (id, label, active, fn) =>
      h_flex()
        .id(id)
        .h(22)
        .px(7)
        .items_center()
        .rounded(5)
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .bg(active ? t.selected : t.chrome)
        .text_color(active ? t.foreground : t.muted)
        .hover((s) => s.text_color(t.foreground))
        .on_click(fn)
        .child(label);

    const bare = props()?.bare === true;
    return v_flex()
      .id("plus-changes")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .bg(t.background)
      .when(!bare, (el) => el.rounded(10).border_1().border_color(t.border))
      .text_color(t.foreground)
      .text_size(13)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.typing) {
          this.typing = false;
          this.handle.focus();
          cx.stop_propagation();
          cx.notify();
        }
      })
      .child(
        h_flex()
          .h(bare ? 34 : 38)
          .flex_none()
          .px(10)
          .gap(4)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(
            h_flex()
              .p(2)
              .gap(2)
              .rounded(6)
              .border_1()
              .border_color(t.border)
              .bg(t.chrome)
              .child(
                segBtn(
                  "chg-mode-ws",
                  tr(
                    `变更${fileCount ? ` (${fileCount})` : ""}`,
                    `Changes${fileCount ? ` (${fileCount})` : ""}`,
                  ),
                  this.mode === "working",
                  (_e, cx) => {
                    this.mode = "working";
                    cx.notify();
                  },
                ),
              )
              .child(
                segBtn("chg-mode-gr", tr("提交树", "Graph"), this.mode === "graph", (_e, cx) => {
                  this.mode = "graph";
                  if (this.root && this.context && this.graphLayout.length === 0) {
                    const context = this.context;
                    cx.spawn(async (cx) => {
                      await this.loadGraph(context).catch(() => {});
                      cx.notify();
                    });
                  } else {
                    cx.notify();
                  }
                }),
              ),
          )
          .child(div().flex_1())
          .child(
            hdrBtn("chg-agent-rev", "sparkles", tr("让当前 Agent 审查未提交更改", "Ask active Agent to review uncommitted changes"), () =>
              sendToActiveAgent(
                tr(
                  "请检查当前工作区的 git diff（包含已暂存和未暂存修改），指出潜在 bug、边界条件和改进建议。",
                  "Please review the current working tree git diff (both staged and unstaged changes), pointing out potential bugs, edge cases, and suggestions for improvement.",
                ),
                this.context?.spaceId,
                { switchFocus: true },
              ),
            ),
          )
          .child(
            hdrBtn("chg-open-diff", "external", tr("展开全屏双栏 Git 视图 (Ctrl+Shift+G)", "Open full split Git view (Ctrl+Shift+G)"), () => {
              if (this.mode === "graph") {
                if (this.historyPath) {
                  openDiffTab(this.context?.spaceId, this.historyPath, "history", this.selectedCommit?.sha ?? null);
                } else {
                  openDiffTab(this.context?.spaceId, this.selectedCommitFile, "commit", this.selectedCommit?.sha ?? null);
                }
              } else {
                openDiffTab(this.context?.spaceId, this.open?.path ?? null, this.open?.section ?? "working");
              }
            }),
          )
          .child(hdrBtn("chg-refresh", "refresh", tr("刷新 Git 状态", "Refresh Git status"), (_e, cx) => this.refresh(cx, true))),
      )
      .when(this.mode === "working", (el) => el.child(this.renderWorkingSection(t, codeSize)))
      .when(this.mode === "graph", (el) => el.child(this.renderGraphSection(t, codeSize)));
  }
}
