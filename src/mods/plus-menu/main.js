import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, terminals, spaces, panes, exec, checking, shared, setShared, notify } from "herdr";
import {
  confirmIfNeeded,
  effectiveSpaceFolder,
  isPaneBusy,
  isSpaceBusy,
  isTabBusy,
  openDiffTab,
  openExternalTerminal,
  openInAntigravity,
  openInExplorer,
  openInVSCode,
  openViewerTabOrPane,
  sendToActiveAgent,
  setSpaceFolderOverride,
  shortPath,
  syncAllSpaceFoldersFromTerminals,
  toSlash,
} from "./shared/utils.js";

function place(s, ps) {
  return effectiveSpaceFolder(s, ps);
}

async function checkout(folder, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: folder, on });
  const common = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: folder, on });
  if (top.code !== 0 || common.code !== 0) return null;
  return toSlash(common.stdout.trim()) === `${toSlash(top.stdout.trim())}/.git` ? "main" : "linked";
}

function buildItems(p, git) {
  p = p ?? {};
  const tg = p.target ?? {};
  const ps = panes();
  const sp = spaces();
  const allTerms = terminals();

  switch (p.tab) {
    case "pane": {
      const term = allTerms.find((t) => t.address === tg.terminal);
      const parent = term?.parent && allTerms.find((t) => t.address === term.parent);
      const toProgram = term?.labels?.["herdr.right-click"] === "program";
      const paneObj = ps.find((pane) => pane.pane === tg.pane);
      const inTab = Boolean(paneObj);
      const paneSpace = paneObj ? sp.find((s) => (s.tabs ?? []).some((t) => t.id === paneObj.tab)) : null;
      const cwd = paneObj?.cwd || effectiveSpaceFolder(paneSpace, ps);
      const machine = paneSpace?.machine ?? null;

      return [
        ...(inTab
          ? [
              { label: "Rename", cmd: "pane.rename", args: { pane: tg.pane }, icon: "square-pen" },
              { label: "Split right", cmd: "pane.split", args: { direction: "right", pane: tg.pane }, icon: "split-right" },
              { label: "Split down", cmd: "pane.split", args: { direction: "down", pane: tg.pane }, icon: "split-down" },
              { label: paneObj?.zoomed ? "Unzoom" : "Zoom", cmd: "pane.zoom", args: { pane: tg.pane }, icon: paneObj?.zoomed ? "unzoom" : "zoom" },
            ]
          : []),
        ...(cwd
          ? [
              { sep: true },
              { label: "在资源管理器中打开", fn: () => openInExplorer(cwd, machine), icon: "folder-open" },
              { label: "在 VS Code 中打开", fn: () => openInVSCode(cwd, machine), icon: "code" },
              { label: "在外部终端中打开", fn: () => openExternalTerminal(cwd, machine), icon: "external" },
            ]
          : []),
        ...(term
          ? [
              { sep: true },
              toProgram
                ? { label: "Use Herdr right-click menu", cmd: "terminal.right_click", args: { terminal: term.address, to: "menu" }, icon: "terminal" }
                : { label: "Send right-clicks to pane", cmd: "terminal.right_click", args: { terminal: term.address, to: "program" }, icon: "terminal" },
            ]
          : []),
        ...(parent ? [{ label: `Send back to ${parent.name || parent.address}`, cmd: "terminal.park", args: { terminal: term.address }, icon: "archive" }] : []),
        ...(inTab
          ? [
              { sep: true },
              {
                label: "Close pane",
                shortcutCmd: "pane.close",
                icon: "x",
                danger: true,
                fn: () =>
                  confirmIfNeeded({
                    busy: isPaneBusy(paneObj),
                    title: "关闭运行中的分屏",
                    detail: "当前分屏中有正在运行的 Agent 或程序，确定强制关闭吗？",
                    confirmText: "确认关闭",
                    command: { name: "pane.close", args: { pane: tg.pane } },
                  }),
              },
            ]
          : []),
      ];
    }

    case "tab": {
      const pinned = shared("plus.tabs.pinned") ?? [];
      const isPinned = pinned.includes(tg.id);
      const space = sp.find((s) => s.id === tg.space);
      const folder = effectiveSpaceFolder(space, ps);
      return [
        {
          label: isPinned ? "取消固定标签 (Unpin)" : "固定标签 (Pin)",
          icon: isPinned ? "pin-off" : "pin",
          fn: () => {
            const cur = shared("plus.tabs.pinned") ?? [];
            const next = isPinned ? cur.filter((id) => id !== tg.id) : [...cur, tg.id];
            setShared("plus.tabs.pinned", next);
          },
        },
        { label: "重命名标签 (Rename)", cmd: "tab.rename", args: { id: tg.id }, icon: "square-pen" },
        { label: "新建标签 (New tab)", cmd: "tab.new", args: { space: tg.space, ...(folder ? { folder } : {}) }, icon: "plus" },
        { label: "打开 Git 视图", fn: () => openDiffTab(tg.space), icon: "git-branch" },
        { sep: true },
        {
          label: "关闭标签 (Close)",
          shortcutCmd: "tab.close",
          icon: "x",
          danger: true,
          fn: () =>
            confirmIfNeeded({
              busy: isTabBusy(tg.id, ps),
              title: "关闭运行中的标签页",
              detail: "该标签页内存在正在运行的 Agent 或前台进程，确定关闭吗？",
              confirmText: "确认关闭",
              command: { name: "tab.close", args: { id: tg.id, confirmed: true } },
            }),
        },
      ];
    }

    case "space": {
      const space = sp.find((s) => s.id === tg.id);
      const folder = place(space, ps);
      const tabIds = new Set((space?.tabs ?? []).map((t) => t.id));
      const liveCwd = ps.find((pane) => tabIds.has(pane.tab) && pane.cwd)?.cwd;
      const machine = space?.machine ?? null;

      return [
        { label: "重命名 (Rename)", cmd: "space.rename", args: { id: tg.id }, icon: "square-pen" },
        {
          label: "修改 / 选择绑定目录…",
          icon: "folder-plus",
          fn: () =>
            openOverlay({
              mod: "plus-space-new",
              kind: "dialog",
              width: 620,
              height: 520,
              props: { mode: "rebind", spaceId: tg.id },
            }),
        },
        ...(liveCwd
          ? [
              {
                label: `同步目录 (${shortPath(liveCwd)})`,
                icon: "refresh",
                fn: () => {
                  setSpaceFolderOverride(tg.id, liveCwd);
                  notify({ title: "已同步 Space 目录", body: liveCwd, level: "success", timeout: 2500 });
                },
              },
            ]
          : []),
        {
          label: "一键校准全部 Space 目录",
          icon: "check",
          fn: () => {
            const count = syncAllSpaceFoldersFromTerminals();
            notify({
              title: "已完成 Space 目录校准",
              body: count > 0 ? `已校准 ${count} 个 Space 的绑定目录` : "所有 Space 目录均已同步",
              level: "info",
              timeout: 2500,
            });
          },
        },
        ...(folder
          ? [
              { sep: true },
              { label: "在资源管理器中打开", icon: "folder-open", fn: () => openInExplorer(folder, machine) },
              { label: "在 VS Code 中打开", icon: "code", fn: () => openInVSCode(folder, machine) },
              { label: "在 Antigravity 中打开", icon: "sparkles", fn: () => openInAntigravity(folder, machine) },
              { label: "在外部终端中打开", icon: "external", fn: () => openExternalTerminal(folder, machine) },
              { label: "打开 Git 视图", icon: "git-branch", fn: () => openDiffTab(tg.id) },
            ]
          : []),
        ...(git
          ? [
              { sep: true },
              { label: "New worktree…", overlay: { mod: "worktree", kind: "dialog", width: 440, height: 260, props: { space: tg.id, folder, action: "new" } }, icon: "git-branch" },
              { label: "Open worktree…", overlay: { mod: "worktree", kind: "dialog", width: 560, height: 480, props: { space: tg.id, folder, action: "open" } }, icon: "git-branch" },
            ]
          : []),
        ...(git === "linked"
          ? [{ label: "Remove worktree…", overlay: { mod: "worktree", kind: "dialog", width: 440, height: 260, props: { space: tg.id, folder, action: "remove" } }, icon: "git-branch" }]
          : []),
        { sep: true },
        {
          label: "关闭工作区 (Close)",
          icon: "x",
          danger: true,
          fn: () =>
            confirmIfNeeded({
              busy: isSpaceBusy(space, ps),
              title: `关闭工作区 "${space?.name ?? ""}"`,
              detail: "该工作区中存在正在运行的 Agent 或终端，关闭将终止其所有终端。",
              confirmText: "确认关闭",
              command: { name: "space.close", args: { id: tg.id, confirmed: true } },
            }),
        },
      ];
    }

    case "file": {
      const root = tg.root;
      const relPath = tg.relPath;
      const absPath = tg.absPath;
      const on = tg.on ?? null;
      return [
        ...(!tg.dir
          ? [
              { label: "打开文件", icon: "file-text", fn: () => openViewerTabOrPane({ root, file: relPath, on, split: false }) },
              { label: "在右侧分屏打开", icon: "split-right", fn: () => openViewerTabOrPane({ root, file: relPath, on, split: true }) },
              { label: "发送 @路径 给 Agent", icon: "send", fn: () => sendToActiveAgent(`@${relPath} `, tg.spaceId) },
              { sep: true },
            ]
          : []),
        ...(!on
          ? [
              { label: "在资源管理器中打开", icon: "folder-open", fn: () => openInExplorer(tg.dir ? absPath : root, on) },
              { label: "在 VS Code 中打开", icon: "code", fn: () => openInVSCode(absPath, on) },
            ]
          : []),
      ];
    }

    default:
      return [
        { label: "打开 / 新建工作区…", icon: "folder-plus", fn: () => openOverlay({ mod: "plus-space-new", kind: "dialog", width: 620, height: 540 }) },
        { label: "打开 Git 视图", icon: "git-branch", fn: () => openDiffTab() },
        { label: "Keybinds", cmd: "app.help", args: {}, icon: "terminal" },
        { sep: true },
        { label: "Theme: graphite", cmd: "app.theme", args: { name: "graphite" }, icon: "settings" },
        { label: "Theme: ink", cmd: "app.theme", args: { name: "ink" }, icon: "settings" },
        { label: "Theme: moss", cmd: "app.theme", args: { name: "moss" }, icon: "settings" },
        { label: "Theme: atom one dark", cmd: "app.theme", args: { name: "atom-one-dark" }, icon: "settings" },
      ];
  }
}

function shortcut(name, args) {
  if (!name) return "";
  const value = args && Object.values(args)[0];
  const k = keys().find((b) => b.section === "global" && (b.action === name || b.action === `${name}:${value}`));
  return k ? k.keys : "";
}

export default class PlusMenu extends View {
  init(_props, cx) {
    this.at = 0;
    this.git = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking()) return;
    const p = props();
    const space = p?.tab === "space" && spaces().find((s) => s.id === p.target?.id);
    const folder = space && place(space, panes());
    if (folder) {
      cx.spawn(async (cx) => {
        this.git = await checkout(folder, space.machine).catch(() => null);
        cx.notify();
      });
    }
  }

  choose(idx) {
    const items = buildItems(props(), this.git).filter((it) => !it.sep);
    const it = items[idx];
    if (!it) return;
    closeOverlay(props()?.overlay);
    if (it.fn) it.fn();
    else if (it.overlay) openOverlay(it.overlay);
    else if (it.cmd) run(it.cmd, it.args ?? {});
  }

  render() {
    const t = theme();
    const raw = buildItems(props(), this.git);
    const actionItems = raw.filter((it) => !it.sep);
    if (this.at >= actionItems.length) this.at = Math.max(0, actionItems.length - 1);
    let actionIdx = -1;
    const sepCount = raw.length - actionItems.length;
    const contentH = 10 + actionItems.length * 30 + sepCount * 9;
    const menuH = Math.min(420, Math.max(40, contentH));

    return v_flex()
      .id("plus-menu")
      .track_focus(this.handle)
      .w_full()
      .h(menuH)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .when(contentH > 420, (el) => el.overflow_y_scrollbar())
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % Math.max(1, actionItems.length);
        else if (e.key === "up") this.at = (this.at + Math.max(1, actionItems.length) - 1) % Math.max(1, actionItems.length);
        else if (e.key === "enter") this.choose(this.at);
        else if (e.key === "escape") closeOverlay(props()?.overlay);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(
        raw.map((it, rawIdx) => {
          if (it.sep) {
            return div().id(`sep-${rawIdx}`).mx(7).my(4).h(1).flex_none().bg(t.border);
          }
          actionIdx++;
          const idx = actionIdx;
          const sc = shortcut(it.shortcutCmd ?? it.cmd, it.args);
          return h_flex()
            .id(`pmi-${idx}`)
            .h(30)
            .flex_none()
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .justify_between()
            .cursor_pointer()
            .text_color(it.danger ? t.ansi1 : t.foreground)
            .when(idx === this.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .on_click(() => this.choose(idx))
            .child(svg(`mods/plus-menu/assets/${it.icon || "terminal"}.svg`).size(13.5).flex_none().text_color(it.danger ? t.ansi1 : t.muted))
            .child(div().flex_1().min_w(0).truncate().child(it.label))
            .when(Boolean(sc), (el) => el.child(div().text_size(11).text_color(t.dim).child(sc)));
        }),
      );
  }
}
