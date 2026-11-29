import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, terminals, spaces, panes, exec, checking, shared, setShared, notify } from "herdr";
import {
  bumpGitState,
  confirmIfNeeded,
  effectiveSpaceFolder,
  isPaneBusy,
  isSpaceBusy,
  isTabBusy,
  openDiffTab,
  openExternalTerminal,
  openInAntigravity,
  openInExplorer,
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

async function runGitFileAction(gitRoot, args, on, okTitle, relPath) {
  try {
    const r = await exec("git", args, { cwd: gitRoot, on });
    if (r.code !== 0) throw new Error(r.stderr || r.stdout || `exit ${r.code}`);
    bumpGitState();
    notify({ title: okTitle, body: relPath, level: "success", timeout: 2000 });
  } catch (e) {
    notify({ title: "Git 操作失败", body: String(e.message ?? e), level: "error" });
  }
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
              { label: "重命名分屏", cmd: "pane.rename", args: { pane: tg.pane }, icon: "square-pen" },
              { label: "向右分屏", cmd: "pane.split", args: { direction: "right", pane: tg.pane }, icon: "split-right" },
              { label: "向下分屏", cmd: "pane.split", args: { direction: "down", pane: tg.pane }, icon: "split-down" },
              { label: paneObj?.zoomed ? "还原分屏大小" : "最大化分屏", cmd: "pane.zoom", args: { pane: tg.pane }, icon: paneObj?.zoomed ? "unzoom" : "zoom" },
            ]
          : []),
        ...(cwd
          ? [
              { sep: true },
              { label: "在资源管理器中打开", fn: () => openInExplorer(cwd, machine), icon: "folder-open" },
              { label: "在外部终端中打开", fn: () => openExternalTerminal(cwd, machine), icon: "external" },
            ]
          : []),
        ...(term
          ? [
              { sep: true },
              toProgram
                ? { label: "使用 Herdr 右键菜单", cmd: "terminal.right_click", args: { terminal: term.address, to: "menu" }, icon: "terminal" }
                : { label: "将右键传递给终端程序", cmd: "terminal.right_click", args: { terminal: term.address, to: "program" }, icon: "terminal" },
            ]
          : []),
        ...(parent ? [{ label: `收起回父终端 (${parent.name || parent.address})`, cmd: "terminal.park", args: { terminal: term.address }, icon: "archive" }] : []),
        ...(inTab
          ? [
              { sep: true },
              {
                label: "关闭分屏",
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
          label: isPinned ? "取消固定标签" : "固定标签",
          icon: isPinned ? "pin-off" : "pin",
          fn: () => {
            const cur = shared("plus.tabs.pinned") ?? [];
            const next = isPinned ? cur.filter((id) => id !== tg.id) : [...cur, tg.id];
            setShared("plus.tabs.pinned", next);
          },
        },
        { label: "重命名标签", cmd: "tab.rename", args: { id: tg.id }, icon: "square-pen" },
        { label: "新建标签", cmd: "tab.new", args: { space: tg.space, ...(folder ? { folder } : {}) }, icon: "plus" },
        { sep: true },
        {
          label: "关闭标签",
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
        { label: "重命名工作区", cmd: "space.rename", args: { id: tg.id }, icon: "square-pen" },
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
                  notify({ title: "已同步工作区目录", body: liveCwd, level: "success", timeout: 2500 });
                },
              },
            ]
          : []),
        {
          label: "一键校准全部工作区目录",
          icon: "check",
          fn: () => {
            const count = syncAllSpaceFoldersFromTerminals();
            notify({
              title: "已完成工作区目录校准",
              body: count > 0 ? `已校准 ${count} 个工作区的绑定目录` : "所有工作区目录均已同步",
              level: "info",
              timeout: 2500,
            });
          },
        },
        ...(folder
          ? [
              { sep: true },
              { label: "在资源管理器中打开", icon: "folder-open", fn: () => openInExplorer(folder, machine) },
              { label: "在 Antigravity 中打开", icon: "sparkles", fn: () => openInAntigravity(folder, machine) },
              { label: "在外部终端中打开", icon: "external", fn: () => openExternalTerminal(folder, machine) },
            ]
          : []),
        ...(git
          ? [
              { sep: true },
              { label: "新建 Git 工作树…", overlay: { mod: "plus-worktree", kind: "dialog", width: 440, height: 260, props: { space: tg.id, folder, action: "new" } }, icon: "git-branch" },
              { label: "打开 Git 工作树…", overlay: { mod: "plus-worktree", kind: "dialog", width: 560, height: 480, props: { space: tg.id, folder, action: "open" } }, icon: "git-branch" },
            ]
          : []),
        ...(git === "linked"
          ? [{ label: "移除当前工作树…", overlay: { mod: "plus-worktree", kind: "dialog", width: 440, height: 260, props: { space: tg.id, folder, action: "remove" } }, icon: "git-branch" }]
          : []),
        { sep: true },
        {
          label: "关闭工作区",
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
      const spaceId = tg.spaceId;
      const gitInfo = tg.gitInfo ?? null;
      const inGit = Boolean(gitInfo?.gitRoot) && !gitInfo?.ignored;
      const repoRel = gitInfo?.repoRel;
      const mark = gitInfo?.mark;
      const copyPathItem = {
        label: "复制相对路径",
        icon: "copy",
        fn: (cx) => {
          cx?.write_to_clipboard(relPath);
          notify({ title: "已复制相对路径", body: relPath, level: "info", timeout: 1500 });
        },
      };

      if (tg.dir) {
        return [
          { label: "发送 @目录 给 Agent", icon: "send", fn: () => sendToActiveAgent(`@${relPath}/ `, spaceId) },
          ...(inGit && repoRel !== null
            ? [
                { sep: true },
                ...(gitInfo?.hasFolderChanges
                  ? [
                      {
                        label: "暂存此目录全部更改",
                        icon: "plus",
                        fn: () => runGitFileAction(gitInfo.gitRoot, ["add", "--", repoRel || "."], on, "已暂存目录更改", relPath),
                      },
                    ]
                  : []),
                {
                  label: "查看此目录提交历史",
                  icon: "clock",
                  fn: () => openDiffTab(spaceId, repoRel || ".", "history"),
                },
              ]
            : []),
          { sep: true },
          copyPathItem,
          ...(!on ? [{ label: "在资源管理器中打开", icon: "folder-open", fn: () => openInExplorer(absPath, on) }] : []),
        ];
      }

      return [
        { label: "打开文件", icon: "file-text", fn: () => openViewerTabOrPane({ root, file: relPath, on, split: false }) },
        { label: "在右侧分屏打开", icon: "split-right", fn: () => openViewerTabOrPane({ root, file: relPath, on, split: true }) },
        { label: "发送 @路径 给 Agent", icon: "send", fn: () => sendToActiveAgent(`@${relPath} `, spaceId) },
        ...(inGit && repoRel
          ? [
              { sep: true },
              ...(mark
                ? [
                    {
                      label: "查看 Git 变更 (Diff)",
                      icon: "git-compare",
                      fn: () => openDiffTab(spaceId, repoRel, mark.staged && !mark.unstaged ? "staged" : "unstaged"),
                    },
                  ]
                : []),
              ...(mark && (mark.unstaged || mark.untracked)
                ? [
                    {
                      label: "暂存文件 (Git Stage)",
                      icon: "plus",
                      fn: () => runGitFileAction(gitInfo.gitRoot, ["add", "--", repoRel], on, "已暂存文件", repoRel),
                    },
                  ]
                : []),
              ...(mark?.staged
                ? [
                    {
                      label: "取消暂存 (Unstage)",
                      icon: "minus",
                      fn: () => runGitFileAction(gitInfo.gitRoot, ["reset", "HEAD", "--", repoRel], on, "已取消暂存", repoRel),
                    },
                  ]
                : []),
              ...(mark && (mark.unstaged || mark.untracked)
                ? [
                    {
                      label: "丢弃文件更改…",
                      icon: "discard",
                      danger: true,
                      fn: () =>
                        confirmIfNeeded({
                          busy: true,
                          title: "丢弃文件更改",
                          detail: mark.untracked
                            ? `将永久删除未跟踪文件 "${relPath}"，此操作不可撤销。`
                            : `将丢弃 "${relPath}" 的未暂存修改并还原到上次提交，确定继续吗？`,
                          confirmText: "确认丢弃",
                          sharedAction: {
                            key: "plus.files.discard",
                            value: {
                              token: `fd-${Date.now()}`,
                              gitRoot: gitInfo.gitRoot,
                              repoRelPath: repoRel,
                              untracked: Boolean(mark.untracked),
                              on,
                            },
                          },
                        }),
                    },
                  ]
                : []),
              {
                label: "查看文件提交历史",
                icon: "clock",
                fn: () => openDiffTab(spaceId, repoRel, "history"),
              },
            ]
          : []),
        { sep: true },
        copyPathItem,
        ...(!on ? [{ label: "在资源管理器中打开", icon: "folder-open", fn: () => openInExplorer(root, on) }] : []),
      ];
    }

    default:
      return [
        { label: "快捷键列表", icon: "terminal", fn: () => run("mod.open", { name: "plus-help" }) },
        { label: "打开设置…", icon: "settings", fn: () => run("mod.open", { name: "plus-settings" }) },
        { sep: true },
        { label: "主题：纸张浅色 (Paper)", cmd: "app.theme", args: { name: "paper" }, icon: "settings" },
        { label: "主题：石墨黑 (Graphite)", cmd: "app.theme", args: { name: "graphite" }, icon: "settings" },
        { label: "主题：深墨蓝 (Ink)", cmd: "app.theme", args: { name: "ink" }, icon: "settings" },
        { label: "主题：苔藓绿 (Moss)", cmd: "app.theme", args: { name: "moss" }, icon: "settings" },
        { label: "主题：Atom One Dark", cmd: "app.theme", args: { name: "atom-one-dark" }, icon: "settings" },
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

  choose(idx, cx) {
    const items = buildItems(props(), this.git).filter((it) => !it.sep);
    const it = items[idx];
    if (!it) return;
    closeOverlay(props()?.overlay);
    if (it.fn) it.fn(cx);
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
        else if (e.key === "enter") this.choose(this.at, cx);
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
            .on_click((_e, cx) => this.choose(idx, cx))
            .child(svg(`mods/plus-menu/assets/${it.icon || "terminal"}.svg`).size(13.5).flex_none().text_color(it.danger ? t.ansi1 : t.muted))
            .child(div().flex_1().min_w(0).truncate().child(it.label))
            .when(Boolean(sc), (el) => el.child(div().text_size(11).text_color(t.dim).child(sc)));
        }),
      );
  }
}
