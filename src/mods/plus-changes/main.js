import * as fs from "fs/promises";
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, shared, setShared, notify, checking } from "herdr";
import { confirmIfNeeded, effectiveSpaceFolder, joinPath, openDiffTab, sendToActiveAgent } from "./shared/utils.js";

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
            ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--untracked-files=all"],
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

const rowHeight = (size) => Math.ceil(size * 1.8);
const charWidth = (size) => size * 0.64;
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
    this.staged = [];
    this.unstaged = [];
    this.rows = [];
    this.longest = 0;
    this.gutterChars = 4;
    this.message = "";
    this.branch = "";
    this.open = null; // { path, section: "staged" | "unstaged" }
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
    this.busy = false;
    this.typing = false;
    this.limited = false;
    this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Commit message…" });
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => {
      this.typing = true;
      cx.notify();
    });
    this.input.on("blur", (_e, cx) => {
      this.typing = false;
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
    if (!active || this.loading || this.busy) return;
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

  updateSharedCount(spaceId, count) {
    if (!spaceId) return;
    const cur = shared("plus.changes.counts") ?? {};
    if (cur[spaceId] === count) return;
    setShared("plus.changes.counts", { ...cur, [spaceId]: count });
  }

  refresh(cx, force = false) {
    const { cwd, on, spaceId } = location();
    const next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.context?.watch?.pending?.cancel();
      this.context = { key: next, on, spaceId, dirtyAt: 0 };
      this.root = null;
      this.staged = [];
      this.unstaged = [];
      this.open = null;
      this.branch = "";
      this.setLines([]);
      this.message = "";
      this.input.set_value("");
      this.error = null;
      this.note = null;
      this.closed = false;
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
    if (this.loading || this.busy) return;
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
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (!this.current(context)) return;
        if (top.code !== 0) {
          this.root = null;
          this.staged = [];
          this.unstaged = [];
          this.setLines([]);
          this.open = null;
          this.branch = "";
          this.error = "Not a git repository";
          this.updateSharedCount(spaceId, 0);
          return;
        }
        const root = top.stdout.trim();
        const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
        this.watch(root, context, cx);
        const scan = await repoStatus(root, on, request, cx, () => this.context === context);
        if (!scan || !this.current(context)) return;
        const { status, started, pollAt, watchAt } = scan;
        context.lastStatus = started;
        context.pollAt = pollAt;
        context.watchAt = watchAt;
        if (context.dirtyAt <= started) context.dirtyAt = 0;
        if (scan.error) throw scan.error;
        if (status.code !== 0) throw new Error(status.stderr);
        if (request.urgent && request.after > started) context.catchUp = true;

        const br = await git(["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => null);
        const branchName = br?.code === 0 ? br.stdout.trim() : "HEAD";

        const tokens = status.stdout.split("\0");
        const parsedEntries = [];
        for (let i = 0; i < tokens.length; i++) {
          const entry = tokens[i];
          if (!entry) continue;
          const xy = entry.slice(0, 2);
          const path = entry.slice(3);
          if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") {
            i++;
          }
          parsedEntries.push({ xy, path });
        }
        const shown = parsedEntries.slice(0, 1000);
        const stagedRes = await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]);
        const unstagedRes = await git(["diff", "--numstat", "-z", "--no-renames"]);
        const stagedStats = stagedRes.code === 0 ? parseNumstat(stagedRes.stdout) : {};
        const unstagedStats = unstagedRes.code === 0 ? parseNumstat(unstagedRes.stdout) : {};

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

        if (!this.current(context)) return;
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
            if (this.current(context)) this.setLines(["Cannot preview this diff (too large or unreadable)"]);
          }
        }
      } catch (e) {
        if (this.current(context)) this.error = String(e);
      } finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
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
      if (text === null) lines = ["Cannot preview this file (binary, too large, or unreadable)"];
      else if (text.includes("\0")) lines = ["Binary file · no text diff"];
      else {
        file.add = countLines(text);
        lines = [
          `@@ -0,0 +1,${file.add} @@`,
          ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map((l) => `+${l}`),
        ];
      }
    } else {
      const args = [...READ, "diff", ...(section === "staged" ? ["--cached"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", path];
      const r = await exec("git", args, { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n");
      const first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? [file.binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
    }
    if (this.current(context) && this.open?.path === path && this.open?.section === section) {
      this.setLines(lines.slice(0, 1500).map((line) => (line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line)));
    }
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    this.longest = Math.max(0, ...this.rows.map((row) => displayColumns(row.text)));
    this.gutterChars = Math.max(4, String(Math.max(0, ...this.rows.map((row) => row.number ?? 0))).length);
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
          if (this.current(context) && this.open?.path === path) this.note = `Cannot preview this diff: ${e}`;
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

  executeDiscard(payload, cx) {
    if (!this.root || this.busy) return;
    const root = this.root;
    const on = this.on;
    const context = this.context;
    this.busy = true;
    this.note = null;
    cx.notify();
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
        if (this.current(context)) this.note = `Discard failed: ${e.message ?? e}`;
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
          notify({ title: "Git 提交成功", body: message, level: "success", timeout: 2500 });
        }
      } catch (e) {
        if (this.current(context)) this.note = `Commit failed: ${e}`;
      } finally {
        this.busy = false;
        this.refresh(cx, true);
        cx.notify();
      }
    });
    cx.notify();
  }

  gutter(size) {
    return Math.ceil(this.gutterChars * charWidth(size)) + 2;
  }

  diffRow({ kind, number, text }, t, size) {
    const height = rowHeight(size);
    if (kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex()
      .w_full()
      .h(height)
      .flex_none()
      .gap(10)
      .when(kind === "+", (e) => e.bg(t.ansi2 + "18"))
      .when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(this.gutter(size)).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  fileRow(f, section, t, cx) {
    const parts = f.path.split("/");
    const name = parts.pop();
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
        .on_click((_e, cx) => { cx.stop_propagation(); fn(); })
        .child(svg(`mods/plus-changes/assets/${iconName}.svg`).size(12));

    const badgeColor =
      f.status === "A" ? t.ansi2 : f.status === "D" || f.status === "U" ? t.ansi1 : f.status === "R" ? t.ansi4 : t.blocked;

    return h_flex()
      .id(`chg-${rowKey}`)
      .h(27)
      .flex_none()
      .px(8)
      .gap(6)
      .items_center()
      .rounded(6)
      .cursor_pointer()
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
      .child(div().w(13).flex_none().text_size(11).font_medium().text_color(badgeColor).child(f.status))
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : ""))
          .child(div().min_w(0).truncate().text_color(t.foreground).child(name)),
      )
      .when(hovered, (el) =>
        el
          .child(miniBtn(`cdiff-${rowKey}`, "external", "在 IDE Diff 视图展开", () => openDiffTab(this.context?.spaceId, f.path, section)))
          .when(section === "unstaged", (x) =>
            x
              .child(
                miniBtn(`cdisc-${rowKey}`, "discard", "丢弃更改", () =>
                  confirmIfNeeded({
                    busy: true,
                    title: `丢弃更改 (${name})`,
                    detail: f.fresh ? `将永久删除未跟踪文件 ${f.path}，确认吗？` : `将丢弃 ${f.path} 的所有未暂存修改，确认吗？`,
                    confirmText: "确认丢弃",
                    sharedAction: {
                      key: "plus.changes.discard",
                      value: { path: f.path, fresh: f.fresh, all: false, token: `${Date.now()}-${Math.random()}` },
                    },
                  }),
                ),
              )
              .child(miniBtn(`cstg-${rowKey}`, "plus", "暂存 (Stage)", () => this.runGitOp(["add", "--", f.path], cx))),
          )
          .when(section === "staged", (x) =>
            x.child(miniBtn(`cunstg-${rowKey}`, "minus", "取消暂存 (Unstage)", () => this.runGitOp(["reset", "HEAD", "--", f.path], cx))),
          ),
      )
      .when(!hovered && f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
      .when(!hovered && f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);

    const discardReq = shared("plus.changes.discard");
    if (discardReq?.token && discardReq.token !== this.lastDiscardToken) {
      this.lastDiscardToken = discardReq.token;
      this.executeDiscard(discardReq, cx);
    }

    const t = theme();
    const size = settings().font_size;
    const allFiles = [...this.staged, ...this.unstaged];
    const add = allFiles.reduce((n, f) => n + f.add, 0);
    const del = allFiles.reduce((n, f) => n + f.del, 0);
    const enabled = Boolean(this.message.trim() && this.root && !this.busy && !this.loading && allFiles.length > 0);
    const hasStaged = this.staged.length > 0;

    const hdrBtn = (id, iconName, tip, fn) =>
      div()
        .id(id)
        .size(23)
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

    const sectionHeader = (id, title, count, folded, toggleFn, actions) =>
      h_flex()
        .id(id)
        .h(26)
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
      .id("plus-changes")
      .size_full()
      .min_h(0)
      .rounded(10)
      .overflow_hidden()
      .bg(t.background)
      .border_1()
      .border_color(t.border)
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
          .h(40)
          .flex_none()
          .px(12)
          .gap(6)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(div().font_semibold().child("Changes"))
          .when(Boolean(this.branch), (el) =>
            el.child(div().max_w(95).truncate().px(5).py(1).rounded(4).bg(t.raised).text_size(10.5).text_color(t.dim).child(this.branch)),
          )
          .child(div().flex_1())
          .when(add > 0, (el) => el.child(div().text_size(11).text_color(t.ansi2).child(`+${add}`)))
          .when(del > 0, (el) => el.child(div().text_size(11).text_color(t.ansi1).child(`−${del}`)))
          .child(
            hdrBtn("chg-open-diff", "git-branch", "打开 Git 视图与提交树 (Ctrl+Shift+G)", () =>
              openDiffTab(this.context?.spaceId, this.open?.path ?? null, this.open?.section ?? null),
            ),
          )
          .child(
            hdrBtn("chg-agent-rev", "sparkles", "让当前 Agent Review 未提交更改", () =>
              sendToActiveAgent("请检查当前工作区的 git diff（包含已暂存和未暂存修改），指出潜在 bug、边界条件和改进建议。", this.context?.spaceId, { switchFocus: true }),
            ),
          )
          .child(hdrBtn("chg-refresh", "refresh", "刷新状态", (_e, cx) => this.refresh(cx, true))),
      )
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
                      "Staged Changes",
                      this.staged.length,
                      this.foldStaged,
                      (_e, cx) => { this.foldStaged = !this.foldStaged; cx.notify(); },
                      [
                        div()
                          .id("unstg-all")
                          .px(5)
                          .py(1)
                          .rounded(4)
                          .text_size(10.5)
                          .text_color(t.muted)
                          .hover((s) => s.bg(t.raised).text_color(t.foreground))
                          .on_click((_e, cx) => { cx.stop_propagation(); this.runGitOp(["reset", "HEAD", "--"], cx); })
                          .child("− All"),
                      ],
                    ),
                  )
                  .when(!this.foldStaged, (x) => x.children(this.staged.map((f) => this.fileRow(f, "staged", t, cx)))),
              )
              .when(this.unstaged.length > 0, (el) =>
                el
                  .child(
                    sectionHeader(
                      "sec-unstaged",
                      "Changes",
                      this.unstaged.length,
                      this.foldUnstaged,
                      (_e, cx) => { this.foldUnstaged = !this.foldUnstaged; cx.notify(); },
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
                              title: "丢弃所有未暂存更改",
                              detail: "确定丢弃当前仓库中所有未暂存修改和未跟踪文件吗？此操作不可撤销。",
                              confirmText: "全部丢弃",
                              sharedAction: { key: "plus.changes.discard", value: { all: true, token: `${Date.now()}` } },
                            });
                          })
                          .child("↺ All"),
                        div()
                          .id("stg-all")
                          .px(5)
                          .py(1)
                          .rounded(4)
                          .text_size(10.5)
                          .text_color(t.muted)
                          .hover((s) => s.bg(t.raised).text_color(t.ansi2))
                          .on_click((_e, cx) => { cx.stop_propagation(); this.runGitOp(["add", "-A"], cx); })
                          .child("+ All"),
                      ],
                    ),
                  )
                  .when(!this.foldUnstaged, (x) => x.children(this.unstaged.map((f) => this.fileRow(f, "unstaged", t, cx)))),
              )
              .when(allFiles.length === 0, (el) =>
                el.child(div().p(10).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading changes…" : this.root ? "工作区干净，没有未提交更改" : "No folder"))),
              ),
          )
          .child(Scrollbar.vertical("changes-list").absolute().inset_0()),
      )
      .when(this.limited, (el) =>
        el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("Showing the first 1,000 changed files")),
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .font_family(settings().font_family ?? "JetBrains Mono")
          .text_size(size)
          .child(
            div()
              .id("changes-diff-x")
              .size_full()
              .overflow_x_scrollbar()
              .child(
                div()
                  .w_full()
                  .min_w(Math.max(300, this.longest * charWidth(size) + this.gutter(size) + 20))
                  .h_full()
                  .child(
                    v_virtual_list(
                      "changes-diff",
                      this.rows.length,
                      rowHeight(size),
                      (i) => String(i),
                      (range) => this.rows.slice(range.start, range.end).map((row) => this.diffRow(row, t, size)),
                    ).size_full(),
                  ),
              ),
          )
          .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
          .when(Boolean(this.open), (el) =>
            el.child(
              div()
                .id("chg-expand-btn")
                .absolute()
                .top(6)
                .right(12)
                .px(7)
                .py(2)
                .rounded(5)
                .border_1()
                .border_color(t.border)
                .bg(t.raised)
                .text_size(10.5)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click(() => openDiffTab(this.context?.spaceId, this.open.path, this.open.section))
                .child("⤢ 在主区全屏查看 Diff"),
            ),
          )
          .when(!this.open && allFiles.length > 0, (el) =>
            el.child(div().absolute().top(8).px(12).text_size(11.5).text_color(t.dim).child("点击文件查看 Diff，双击展开 IDE 视图")),
          ),
      )
      .when(Boolean(this.note), (el) => el.child(div().px(10).py(4).text_size(11).text_color(t.ansi1).child(this.note)))
      .child(
        h_flex()
          .flex_none()
          .p(10)
          .gap(8)
          .border_t(1)
          .border_color(t.border)
          .child(
            div()
              .id("commit-message")
              .flex_1()
              .min_w(0)
              .h(32)
              .px(10)
              .flex()
              .items_center()
              .rounded(8)
              .border_1()
              .border_color(this.typing ? t.accent : t.border)
              .cursor_text()
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)),
          )
          .child(
            div()
              .id("commit")
              .h(32)
              .px(12)
              .flex()
              .items_center()
              .rounded(8)
              .bg(enabled ? t.solid : t.raised)
              .text_color(enabled ? t.solid_foreground : t.dim)
              .text_size(11.5)
              .font_medium()
              .when(enabled, (e) => e.cursor_pointer())
              .on_click((_e, cx) => this.commit(cx))
              .child(this.busy ? "提交中…" : hasStaged ? `Commit (${this.staged.length})` : "Stage & Commit"),
          ),
      );
  }
}
