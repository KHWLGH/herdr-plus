import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, focused, exec, watchFolder, theme, window, checking, openOverlay } from "herdr";
import {
  baseName,
  effectiveSpaceFolder,
  isWindows,
  joinPath,
  openInExplorer,
  openInVSCode,
  openViewerTabOrPane,
  sendToActiveAgent,
  shortPath,
  toNativePath,
  toSlash,
} from "./shared/utils.js";

const scans = (globalThis[Symbol.for("herdr.plus.repoStatus.v1")] ??= new Map());

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]);
  const now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable =
      scan?.status?.code === 0 &&
      Date.now() < scan.pollAt &&
      (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async (cx) => {
        await cx.sleep(25);
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec(
            "git",
            ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"],
            { cwd: root, on },
          );
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now();
          const duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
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
  return { cwd, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const PER_FOLDER = 500;
const TOTAL = 5000;

async function directory(path, on) {
  const windowsDirectory = async () => {
    const r = await exec(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" +
          path.replace(/['‘’‚‛]/g, "$&$&") +
          "'",
      ],
      { on },
    );
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && isWindows()) return windowsDirectory();
  const script =
    'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try {
    r = await exec("sh", ["-c", script, "files", path], { on });
  } catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0");
  const out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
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
    this.allFiles = null;
    this.indexing = false;
    this.query = "";
    this.openMode = "tab"; // "tab" | "split"
    this.hoveredPath = null;
    this.activeFile = null;
    this.context = null;
    this.root = null;
    this.on = null;
    this.error = null;
    this.limited = false;
    this.loading = false;
    this.searchInput = InputState.new({ placeholder: "搜索文件 (支持路径模糊匹配)…" });
    this.searchInput.on("change", (_e, cx) => {
      this.query = this.searchInput.value().trim();
      if (this.query && !this.allFiles && !this.indexing) this.loadAllFiles(cx);
      cx.notify();
    });
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(500, (cx) => this.refreshIfDue(cx));
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false;
    const context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async (cx) => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.allFiles = null;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${toSlash(root)}/${path}` : root, on);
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

  loadAllFiles(cx) {
    if (!this.root || this.indexing) return;
    const context = this.context;
    const { cwd: root, on } = context;
    this.indexing = true;
    cx.spawn(async (cx) => {
      try {
        let list = [];
        const g = await exec("git", ["ls-files", "-co", "--exclude-standard", "-z"], { cwd: root, on }).catch(() => null);
        if (g?.code === 0) {
          list = g.stdout.split("\0").filter(Boolean).slice(0, 5000);
        } else if (!on && isWindows()) {
          const esc = toNativePath(root).replace(/'/g, "''");
          const ps = `[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); $b=(Resolve-Path -LiteralPath '${esc}').Path.TrimEnd('\\'); Get-ChildItem -LiteralPath '${esc}' -Recurse -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\\\(\\.git|node_modules|target|dist)\\\\' } | Select-Object -First 3000 | ForEach-Object { $_.FullName.Substring($b.Length + 1).Replace('\\','/') }`;
          const r = await exec("powershell", ["-NoProfile", "-Command", ps]);
          if (r.code === 0) list = r.stdout.split(/\r?\n/).filter(Boolean);
        } else {
          const r = await exec("find", [".", "-maxdepth", "6", "-type", "f", "-not", "-path", "*/.git/*", "-not", "-path", "*/node_modules/*"], { cwd: root, on });
          if (r.code === 0) list = r.stdout.split("\n").filter(Boolean).map((p) => p.replace(/^\.\//, "")).slice(0, 3000);
        }
        if (this.current(context)) this.allFiles = list;
      } catch {}
      finally {
        if (this.current(context)) this.indexing = false;
        cx.notify();
      }
    });
  }

  refresh(cx, force = false) {
    const { cwd, on, space } = location();
    const next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, space, dirtyAt: 0 };
      this.root = cwd;
      this.on = on;
      this.spaceId = space;
      this.entries = new Map();
      this.folders = new Set(saved?.folders);
      this.pending = new Set();
      this.marks = {};
      this.allFiles = null;
      this.error = null;
      this.limited = false;
      this.loading = false;
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async (cx) => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const gitRoot = toSlash(top.stdout.trim());
          const scan = await repoStatus(gitRoot, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) {
            for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
              const xy = entry.slice(0, 2);
              const abs = `${gitRoot}/${entry.slice(3)}`.toLowerCase();
              marks[abs] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
            }
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks;
        this.error = null;
      } catch (e) {
        if (this.current(context)) this.error = String(e);
      } finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) {
        if (folder === path || folder.startsWith(path + "/")) {
          this.folders.delete(folder);
          this.entries.delete(folder);
        }
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async (cx) => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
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

  fileRow({ relPath, name, depth, dir, subLabel, t }) {
    const absKey = `${toSlash(this.root)}/${relPath}`.toLowerCase();
    const mark = this.marks[absKey];
    const hovered = this.hoveredPath === relPath;
    const selected = this.activeFile === relPath;
    const absPath = joinPath(this.root, relPath);
    const isMd = /\.(md|mdx|markdown)$/i.test(name);
    const isImg = /\.(png|jpe?g|webp|gif|svg|bmp|ico)$/i.test(name);
    const fileIcon = dir ? "folder" : isMd ? "file-text" : isImg ? "image" : "file";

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
        .on_click((_e, cx) => { cx.stop_propagation(); fn(); })
        .child(svg(`mods/plus-files/assets/${iconName}.svg`).size(12));

    const open = this.folders.has(relPath);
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
      .when(!dir, (el) => el.drag_paths([isWindows() ? toNativePath(absPath) : absPath], { on: this.on }))
      .on_hover((on, cx) => {
        if (on) this.hoveredPath = relPath;
        else if (this.hoveredPath === relPath) this.hoveredPath = null;
        cx.notify();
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
          width: 240,
          height: 260,
          props: {
            tab: "file",
            target: { root: this.root, relPath, absPath, dir, on: this.on, spaceId: this.spaceId },
          },
        });
      })
      .child(
        dir
          ? svg(`mods/plus-files/assets/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim)
          : div().w(12).flex_none(),
      )
      .child(
        svg(`mods/plus-files/assets/${fileIcon}.svg`)
          .size(14)
          .flex_none()
          .text_color(isMd ? t.accent : isImg ? t.ansi5 : t.muted),
      )
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(6)
          .items_center()
          .child(div().truncate().text_color(t.foreground).child(name))
          .when(Boolean(subLabel), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(subLabel))),
      )
      .when(hovered && !dir, (el) =>
        el
          .child(quick(`f-sp-${relPath}`, "split-right", "在右侧分屏打开", () => this.openFile(relPath, { splitOverride: true })))
          .child(quick(`f-ag-${relPath}`, "send", "将 @路径 发送给 Agent", () => sendToActiveAgent(`@${relPath} `, this.spaceId)))
          .when(!this.on, (x) =>
            x.child(quick(`f-vsc-${relPath}`, "code", "在 VS Code 中打开", () => openInVSCode(absPath, this.on))),
          ),
      )
      .when(Boolean(mark), (el) =>
        el.child(
          div()
            .px(4)
            .text_size(11)
            .font_medium()
            .text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked)
            .child(mark),
        ),
      );
  }

  treeRows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
      out.push(this.fileRow({ relPath, name: entry.name, depth, dir: entry.dir, subLabel: null, t }));
      if (entry.dir && this.folders.has(relPath)) this.treeRows(relPath, depth + 1, out, t);
    }
    return out;
  }

  searchRows(t) {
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
      return this.fileRow({ relPath: it.rel, name: it.name, depth: 0, dir: false, subLabel: parent, t });
    });
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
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
    const rows = searching ? this.searchRows(t) : this.treeRows("", 0, [], t);

    return v_flex()
      .id("plus-files")
      .size_full()
      .min_h(0)
      .rounded(10)
      .overflow_hidden()
      .bg(t.background)
      .border_1()
      .border_color(t.border)
      .text_color(t.foreground)
      .text_size(13)
      .child(
        h_flex()
          .h(40)
          .flex_none()
          .px(12)
          .gap(6)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(div().font_semibold().child("Files"))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).tooltip(this.root || "").child(shortPath(this.root || "")))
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
              .tooltip("点击切换文件打开方式（新标签 Tab / 右侧分屏 Split）")
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => {
                this.openMode = this.openMode === "tab" ? "split" : "tab";
                cx.notify();
              })
              .child(this.openMode === "tab" ? "Tab" : "Split"),
          )
          .child(
            toolBtn("files-collapse", "collapse-all", "全部折叠", (_e, cx) => {
              this.folders.clear();
              cx.notify();
            }),
          )
          .child(
            toolBtn("files-refresh", "refresh", "刷新目录", (_e, cx) => {
              this.allFiles = null;
              this.refresh(cx, true);
            }),
          )
          .when(Boolean(this.root) && !this.on, (el) =>
            el.child(toolBtn("files-explorer", "folder-open", "在资源管理器打开", () => openInExplorer(this.root, this.on))),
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
          .children(rows)
          .when(searching && this.indexing, (el) =>
            el.child(div().p(8).text_size(12).text_color(t.dim).child("正在索引文件…")),
          )
          .when(searching && !this.indexing && rows.length === 0, (el) =>
            el.child(div().p(8).text_size(12).text_color(t.dim).child("没有匹配的文件")),
          )
          .when(!searching && (Boolean(this.error) || !this.entries.get("")?.length), (el) =>
            el.child(
              div()
                .p(8)
                .text_size(12)
                .text_color(t.dim)
                .child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder")),
            ),
          )
          .when(this.limited && !searching, (el) =>
            el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")),
          ),
      );
  }
}
