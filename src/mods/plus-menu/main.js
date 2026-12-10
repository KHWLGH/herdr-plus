import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, keys, terminals, spaces, panes, exec, hc, checking, shared, setShared, notify } from "herdr";
import {
  bumpGitState,
  closePaneKeepSpace,
  closeTabKeepSpace,
  closeWorkspaceExplicitly,
  confirmIfNeeded,
  DEFAULT_SPACE_COLOR,
  effectiveSpaceFolder,
  formatShortcutLabel,
  isWslMode,
  NEW_TAB_ICON,
  openDiffTab,
  openExternalTerminal,
  openInAntigravity,
  openInExplorer,
  openNewTabInSpace,
  openSubagentPeek,
  openViewerTabOrPane,
  safeLayoutOptions,
  sendToActiveAgent,
  setSpaceFolderOverride,
  shortPath,
  SPACE_MARK_PALETTE,
  spaceMarkFill,
  spaceMarkInk,
  syncAllSpaceFoldersFromTerminals,
  toSlash,
} from "./shared/utils.js";
import { tr } from "./shared/i18n.js";
import { reanchorPlannerTerminal, reviewBlockedSubagentInstant } from "./shared/cli-collab.js";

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
    notify({ title: tr("Git 操作失败", "Git operation failed"), body: String(e.message ?? e), level: "error" });
  }
}

function buildItems(p, git) {
  p = p ?? {};
  const tg = p.target ?? {};
  const ps = panes();
  const sp = spaces();
  const allTerms = terminals();
  const wsl = isWslMode();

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
              { label: tr("重命名分屏", "Rename Pane"), cmd: "pane.rename", args: { pane: tg.pane }, icon: "square-pen" },
              { label: tr("向右分屏", "Split Right"), cmd: "pane.split", args: { direction: "right", pane: tg.pane }, icon: "split-right" },
              { label: tr("向下分屏", "Split Down"), cmd: "pane.split", args: { direction: "down", pane: tg.pane }, icon: "split-down" },
              { label: paneObj?.zoomed ? tr("还原分屏大小", "Unzoom Pane") : tr("最大化分屏", "Zoom Pane"), cmd: "pane.zoom", args: { pane: tg.pane }, icon: paneObj?.zoomed ? "unzoom" : "zoom" },
            ]
          : []),
        ...(cwd && (machine || !wsl)
          ? [
              { sep: true },
              { label: tr("在资源管理器中打开", "Open in Explorer"), fn: () => openInExplorer(cwd, machine), icon: "folder-open" },
              { label: tr("在外部终端中打开", "Open in External Terminal"), fn: () => openExternalTerminal(cwd, machine), icon: "external" },
            ]
          : []),
        ...(term
          ? [
              { sep: true },
              toProgram
                ? { label: tr("使用 Herdr 右键菜单", "Use Herdr Context Menu"), cmd: "terminal.right_click", args: { terminal: term.address, to: "menu" }, icon: "terminal" }
                : { label: tr("将右键传递给终端程序", "Pass Right-Click to Program"), cmd: "terminal.right_click", args: { terminal: term.address, to: "program" }, icon: "terminal" },
            ]
          : []),
        ...(parent ? [{ label: tr(`收起回父终端 (${parent.name || parent.address})`, `Park to Parent (${parent.name || parent.address})`), cmd: "terminal.park", args: { terminal: term.address }, icon: "archive" }] : []),
        ...(inTab
          ? [
              { sep: true },
              {
                label: tr("关闭分屏", "Close Pane"),
                shortcutCmd: "pane.close",
                icon: "x",
                danger: true,
                fn: () => closePaneKeepSpace(tg.pane),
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
          label: isPinned ? tr("取消固定标签", "Unpin Tab") : tr("固定标签", "Pin Tab"),
          icon: isPinned ? "pin-off" : "pin",
          fn: () => {
            const cur = shared("plus.tabs.pinned") ?? [];
            const next = isPinned ? cur.filter((id) => id !== tg.id) : [...cur, tg.id];
            setShared("plus.tabs.pinned", next);
            const otherPinnedCount = (space?.tabs ?? []).filter((t) => t.id !== tg.id && next.includes(t.id)).length;
            run("tab.move", { id: tg.id, index: otherPinnedCount + 1 });
          },
        },
        { label: tr("重命名标签", "Rename Tab"), cmd: "tab.rename", args: { id: tg.id }, icon: "square-pen" },
        { label: tr("新标签页", "New Tab"), icon: NEW_TAB_ICON, fn: () => openNewTabInSpace(space, ps) },
        { label: tr("新建终端标签", "New Terminal Tab"), cmd: "tab.new", args: { space: tg.space, ...(folder ? { folder } : {}) }, icon: "terminal" },
        { sep: true },
        {
          label: tr("关闭标签", "Close Tab"),
          shortcutCmd: "tab.close",
          icon: "x",
          danger: true,
          fn: () => closeTabKeepSpace(tg.id),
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
        { label: tr("重命名工作区", "Rename Workspace"), cmd: "space.rename", args: { id: tg.id }, icon: "square-pen" },
        {
          label: tr("浏览该项目历史对话…", "Browse Conversations…"),
          icon: "messages",
          fn: () => {
            run("space.select", { id: tg.id });
            openOverlay({
              mod: "plus-sessions",
              kind: "dialog",
              width: 980,
              height: 650,
              props: { scope: "workspace", machine },
            });
          },
        },
        {
          label: tr("修改 / 选择绑定目录…", "Change / Bind Folder…"),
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
                label: tr(`同步目录 (${shortPath(liveCwd)})`, `Sync Folder (${shortPath(liveCwd)})`),
                icon: "refresh",
                fn: () => {
                  setSpaceFolderOverride(tg.id, liveCwd);
                  notify({ title: tr("已同步工作区目录", "Workspace folder synced"), body: liveCwd, level: "success", timeout: 2500 });
                },
              },
            ]
          : []),
        {
          label: tr("一键校准全部工作区目录", "Sync All Workspace Folders"),
          icon: "check",
          fn: () => {
            const count = syncAllSpaceFoldersFromTerminals();
            notify({
              title: tr("已完成工作区目录校准", "Workspace folders synced"),
              body:
                count > 0
                  ? tr(`已校准 ${count} 个工作区的绑定目录`, `Updated ${count} ${count === 1 ? "workspace" : "workspaces"}`)
                  : tr("所有工作区目录均已同步", "All workspace folders are already in sync"),
              level: "info",
              timeout: 2500,
            });
          },
        },
        ...(folder && (machine || !wsl)
          ? [
              { sep: true },
              { label: tr("在资源管理器中打开", "Open in Explorer"), icon: "folder-open", fn: () => openInExplorer(folder, machine) },
              { label: tr("在 Antigravity 中打开", "Open in Antigravity"), icon: "sparkles", fn: () => openInAntigravity(folder, machine) },
              { label: tr("在外部终端中打开", "Open in External Terminal"), icon: "external", fn: () => openExternalTerminal(folder, machine) },
            ]
          : []),
        ...(git
          ? [
              { sep: true },
              { label: tr("新建 Git 工作树…", "New Git Worktree…"), overlay: { mod: "plus-worktree", kind: "dialog", width: 440, height: 260, props: { space: tg.id, folder, action: "new" } }, icon: "git-branch" },
              { label: tr("打开 Git 工作树…", "Open Git Worktree…"), overlay: { mod: "plus-worktree", kind: "dialog", width: 560, height: 480, props: { space: tg.id, folder, action: "open" } }, icon: "git-branch" },
            ]
          : []),
        ...(git === "linked"
          ? [{ label: tr("移除当前工作树…", "Remove Current Worktree…"), overlay: { mod: "plus-worktree", kind: "dialog", width: 440, height: 260, props: { space: tg.id, folder, action: "remove" } }, icon: "git-branch" }]
          : []),
        { sep: true },
        { label: tr("标记颜色", "Color"), icon: "circle-check", colorPicker: true },
        {
          label: tr("关闭工作区", "Close Workspace"),
          icon: "x",
          danger: true,
          fn: () => closeWorkspaceExplicitly(tg.id),
        },
      ];
    }

    case "subagent": {
      const addr = tg.terminal;
      const termObj = allTerms.find((x) => x.address === addr);
      const paneObj = ps.find((pane) => pane.terminal === addr);
      const hasPane = Boolean(paneObj || tg.hasPane);
      const parentAddr = termObj?.parent ?? tg.parent ?? null;
      const live = (termObj?.state ?? "live") === "live";
      const isBlocked = (tg.status ?? termObj?.status) === "blocked";

      return [
        ...(live
          ? [
              {
                label: tr("透视查看终端 (Peek)", "Peek Terminal"),
                icon: "eye",
                fn: () => openSubagentPeek(addr),
              },
            ]
          : []),
        ...(live && isBlocked
          ? [
              {
                label: tr("审核者立即审核", "Reviewer Instant Check"),
                icon: "shield",
                fn: () => {
                  reviewBlockedSubagentInstant(
                    { address: addr, name: termObj?.name, template: termObj?.template, parent: parentAddr },
                    { force: true },
                  ).then((res) => {
                    if (res?.decision === "approve" && res?.applied) {
                      notify({
                        title: tr("审核者通过并已放行", "Reviewer approved & executed"),
                        body: res.reason || tr("子智能体已恢复执行", "Sub-agent resumed execution"),
                        level: "success",
                        timeout: 3000,
                      });
                    } else if (res?.decision === "reject" && res?.applied) {
                      notify({
                        title: tr("审核者已拒绝", "Reviewer rejected"),
                        body: res.reason || tr("已拒绝并引导修正", "Rejected and steered sub-agent"),
                        level: "warning",
                        timeout: 3400,
                      });
                    } else {
                      notify({
                        title: tr("需要人工确认", "Manual confirmation needed"),
                        body: String(res?.reason || res?.error || ""),
                        level: "warning",
                        timeout: 3600,
                      });
                    }
                  });
                },
              },
            ]
          : []),
        ...(live && !hasPane
          ? [
              {
                label: tr("拉到右侧分屏监看", "Keep in Right Split"),
                icon: "split-right",
                cmd: "terminal.keep",
                args: { terminal: addr, place: "right" },
              },
              {
                label: tr("提为独立标签页", "Keep as New Tab"),
                icon: "plus",
                cmd: "terminal.keep",
                args: { terminal: addr, place: "tab" },
              },
            ]
          : []),
        ...(hasPane
          ? [
              {
                label: tr("跳转到对应分屏", "Focus Pane"),
                icon: "terminal",
                cmd: "pane.focus",
                args: { terminal: addr },
              },
            ]
          : []),
        ...(live && hasPane && parentAddr
          ? [
              {
                label: tr("收起回后台父智能体 (Park)", "Park to Parent Background"),
                icon: "archive",
                cmd: "terminal.park",
                args: { terminal: addr },
              },
            ]
          : []),
        ...(live && !parentAddr
          ? [
              {
                label: tr("重锚协同上下文", "Re-anchor Collab Context"),
                icon: "compass",
                fn: () => {
                  reanchorPlannerTerminal(addr).then((res) => {
                    if (res?.ok) {
                      notify({
                        title: tr("已重锚协同上下文", "Re-anchored collab context"),
                        body: termObj?.name || addr,
                        level: "success",
                        timeout: 2200,
                      });
                    } else {
                      notify({
                        title: tr("重锚失败", "Re-anchor failed"),
                        body: String(res?.error || "failed"),
                        level: "warning",
                      });
                    }
                  });
                },
              },
            ]
          : []),
        {
          label: tr("在协同面板中管理", "Manage in Sub-agents Panel"),
          icon: "layers",
          fn: () => {
            setShared("plus.subagents.select", { terminal: addr, at: Date.now() });
            run("layout.select", { stack: "panel-body", child: "subagents" });
            run("layout.show", { id: "panel" });
          },
        },
        ...(live
          ? [
              { sep: true },
              {
                label: tr("中断当前执行轮 (Interrupt)", "Interrupt Current Turn"),
                icon: "square",
                fn: () => {
                  hc(["interrupt", addr]).then((r) => {
                    if (r.code === 0) {
                      notify({ title: tr("已发送中断信号", "Interrupted"), body: addr, level: "info", timeout: 1800 });
                    } else {
                      notify({ title: tr("中断失败", "Interrupt failed"), body: r.stderr || r.stdout, level: "warning" });
                    }
                  });
                },
              },
              {
                label: tr("终止该智能体进程", "Kill Agent Terminal"),
                icon: "trash",
                danger: true,
                cmd: "terminal.kill",
                args: { terminal: addr },
              },
            ]
          : [
              { sep: true },
              {
                label: tr("清理已结束记录 (hc rm)", "Remove Finished Record"),
                icon: "trash",
                danger: true,
                fn: () => {
                  hc(["rm", addr]).catch(() => {});
                },
              },
            ]),
      ];
    }

    case "session": {
      const s = tg.session ?? {};
      const ownerId = tg.ownerId ?? null;
      const isStarred = Boolean(tg.isStarred);
      const canFork = Boolean(tg.supportsFork);
      const resumeCmd = tg.resumeCmd ?? "";
      const machine = tg.machine ?? null;
      const dispatch = (type, extra = {}) => {
        setShared("plus.sessions.action", {
          type,
          ownerId,
          session: s,
          ...extra,
          at: Date.now(),
        });
      };

      return [
        {
          label: tr("恢复对话", "Resume Conversation"),
          icon: "play",
          fn: () => dispatch("resume", { place: "tab", fork: false }),
        },
        {
          label: tr("在右侧分屏恢复", "Resume in Right Split"),
          icon: "split-right",
          fn: () => dispatch("resume", { place: "split", fork: false }),
        },
        ...(canFork
          ? [
              {
                label: tr("分支派生新会话", "Fork Conversation"),
                icon: "git-fork",
                fn: () => dispatch("resume", { place: "tab", fork: true }),
              },
            ]
          : []),
        { sep: true },
        {
          label: isStarred ? tr("取消收藏置顶", "Unstar Conversation") : tr("收藏置顶", "Star Conversation"),
          icon: "star",
          fn: () => dispatch("star"),
        },
        {
          label: tr("修改备注标题…", "Edit Display Title…"),
          icon: "square-pen",
          fn: () => dispatch("rename"),
        },
        ...(resumeCmd
          ? [
              {
                label: tr("复制恢复命令", "Copy Resume Command"),
                icon: "copy",
                fn: (cx) => {
                  cx?.write_to_clipboard(resumeCmd);
                  notify({
                    title: tr("已复制恢复命令", "Copied resume command"),
                    body: resumeCmd,
                    level: "info",
                    timeout: 1800,
                  });
                },
              },
            ]
          : []),
        {
          label: tr("导出为 Markdown 并预览", "Export Markdown & Preview"),
          icon: "file-text",
          fn: () => dispatch("export"),
        },
        ...(s.cwd && !machine && !wsl
          ? [
              {
                label: tr("在资源管理器中打开目录", "Open Folder in Explorer"),
                icon: "folder-open",
                fn: () => openInExplorer(s.cwd, null),
              },
            ]
          : []),
        { sep: true },
        {
          label: tr("删除会话记录", "Delete Conversation"),
          icon: "trash",
          danger: true,
          fn: () => dispatch("delete-now"),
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
        label: tr("复制相对路径", "Copy Relative Path"),
        icon: "copy",
        fn: (cx) => {
          cx?.write_to_clipboard(relPath);
          notify({ title: tr("已复制相对路径", "Copied relative path"), body: relPath, level: "info", timeout: 1500 });
        },
      };

      if (tg.dir) {
        return [
          { label: tr("发送 @目录 给 Agent", "Send @folder to Agent"), icon: "send", fn: () => sendToActiveAgent(`@${relPath}/ `, spaceId) },
          ...(inGit && repoRel !== null
            ? [
                { sep: true },
                ...(gitInfo?.hasFolderChanges
                  ? [
                      {
                        label: tr("暂存此目录全部更改", "Stage All in Folder"),
                        icon: "plus",
                        fn: () => runGitFileAction(gitInfo.gitRoot, ["add", "--", repoRel || "."], on, tr("已暂存目录更改", "Folder changes staged"), relPath),
                      },
                    ]
                  : []),
                {
                  label: tr("查看此目录提交历史", "View Folder Commit History"),
                  icon: "clock",
                  fn: () => openDiffTab(spaceId, repoRel || ".", "history"),
                },
              ]
            : []),
          { sep: true },
          copyPathItem,
          ...(!on && !wsl ? [{ label: tr("在资源管理器中打开", "Open in Explorer"), icon: "folder-open", fn: () => openInExplorer(absPath, on) }] : []),
        ];
      }

      return [
        { label: tr("打开文件", "Open File"), icon: "file-text", fn: () => openViewerTabOrPane({ root, file: relPath, on, split: false }) },
        { label: tr("在右侧分屏打开", "Open in Split Right"), icon: "split-right", fn: () => openViewerTabOrPane({ root, file: relPath, on, split: true }) },
        { label: tr("发送 @路径 给 Agent", "Send @path to Agent"), icon: "send", fn: () => sendToActiveAgent(`@${relPath} `, spaceId) },
        ...(inGit && repoRel
          ? [
              { sep: true },
              ...(mark
                ? [
                    {
                      label: tr("查看 Git 变更 (Diff)", "View Git Diff"),
                      icon: "git-compare",
                      fn: () => openDiffTab(spaceId, repoRel, mark.staged && !mark.unstaged ? "staged" : "unstaged"),
                    },
                  ]
                : []),
              ...(mark && (mark.unstaged || mark.untracked)
                ? [
                    {
                      label: tr("暂存文件 (Git Stage)", "Stage File"),
                      icon: "plus",
                      fn: () => runGitFileAction(gitInfo.gitRoot, ["add", "--", repoRel], on, tr("已暂存文件", "File staged"), repoRel),
                    },
                  ]
                : []),
              ...(mark?.staged
                ? [
                    {
                      label: tr("取消暂存 (Unstage)", "Unstage File"),
                      icon: "minus",
                      fn: () => runGitFileAction(gitInfo.gitRoot, ["reset", "HEAD", "--", repoRel], on, tr("已取消暂存", "File unstaged"), repoRel),
                    },
                  ]
                : []),
              ...(mark && (mark.unstaged || mark.untracked)
                ? [
                    {
                      label: tr("丢弃文件更改…", "Discard Changes…"),
                      icon: "discard",
                      danger: true,
                      fn: () =>
                        confirmIfNeeded({
                          busy: true,
                          title: tr("丢弃文件更改", "Discard File Changes"),
                          detail: mark.untracked
                            ? tr(`将永久删除未跟踪文件 "${relPath}"，此操作不可撤销。`, `This will permanently delete untracked file "${relPath}". This cannot be undone.`)
                            : tr(`将丢弃 "${relPath}" 的未暂存修改并还原到上次提交，确定继续吗？`, `Discard unstaged changes to "${relPath}" and revert to the last commit?`),
                          confirmText: tr("确认丢弃", "Discard"),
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
                label: tr("查看文件提交历史", "View File Commit History"),
                icon: "clock",
                fn: () => openDiffTab(spaceId, repoRel, "history"),
              },
            ]
          : []),
        { sep: true },
        copyPathItem,
        ...(!on && !wsl ? [{ label: tr("在资源管理器中打开", "Open in Explorer"), icon: "folder-open", fn: () => openInExplorer(root, on) }] : []),
      ];
    }

    default:
      return [
        { label: tr("快捷键列表", "Keyboard Shortcuts"), icon: "terminal", fn: () => run("mod.open", { name: "plus-help" }) },
        { label: tr("打开设置…", "Open Settings…"), icon: "settings", fn: () => run("mod.open", { name: "plus-settings" }) },
        { sep: true },
        { label: tr("主题：纸张浅色 (Paper)", "Theme: Paper"), cmd: "app.theme", args: { name: "paper" }, icon: "settings" },
        { label: tr("主题：石墨黑 (Graphite)", "Theme: Graphite"), cmd: "app.theme", args: { name: "graphite" }, icon: "settings" },
        { label: tr("主题：深墨蓝 (Ink)", "Theme: Ink"), cmd: "app.theme", args: { name: "ink" }, icon: "settings" },
        { label: tr("主题：苔藓绿 (Moss)", "Theme: Moss"), cmd: "app.theme", args: { name: "moss" }, icon: "settings" },
        { label: tr("主题：Atom One Dark", "Theme: Atom One Dark"), cmd: "app.theme", args: { name: "atom-one-dark" }, icon: "settings" },
      ];
  }
}

function shortcut(name, args) {
  if (!name) return "";
  const value = args && Object.values(args)[0];
  const k = keys().find((b) => b.section === "global" && (b.action === name || b.action === `${name}:${value}`));
  return k ? formatShortcutLabel(k.keys) : "";
}

export default class PlusMenu extends View {
  init(_props, cx) {
    this.at = 0;
    this.git = null;
    this.showColors = false;
    this.colorAt = -1;
    this.scroll = ScrollHandle.new();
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

  choose(it, cx) {
    if (!it) return;
    if (it.colorPicker) {
      this.showColors = !this.showColors;
      this.colorAt = -1;
      return;
    }
    closeOverlay(props()?.overlay);
    if (it.fn) it.fn(cx);
    else if (it.overlay) openOverlay(it.overlay);
    else if (it.cmd) run(it.cmd, it.args ?? {});
  }

  chooseColor(token) {
    const p = props();
    const id = p?.target?.id;
    if (spaces().some((s) => s.id === id)) {
      setShared("space.colors", { ...(shared("space.colors") ?? {}), [id]: token });
    }
    closeOverlay(p?.overlay);
  }

  swatches(t, spaceId) {
    const selected = shared("space.colors")?.[spaceId] ?? DEFAULT_SPACE_COLOR;
    const letters = safeLayoutOptions().space_marks !== "color";
    return h_flex().h(33).px(6).gap(3).items_center().children(
      SPACE_MARK_PALETTE.map(([token, zh, en], i) => {
        const fill = spaceMarkFill(t, token, letters);
        return h_flex()
          .id(`swatch-${token}`)
          .size(28)
          .flex_none()
          .items_center()
          .justify_center()
          .rounded(5)
          .tooltip(tr(zh, en))
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .when(i === this.colorAt, (el) => el.bg(t.selected))
          .on_click(() => this.chooseColor(token))
          .child(h_flex().size(16).items_center().justify_center().rounded(4).bg(fill)
            .when(token === selected, (el) => el.child(svg("mods/plus-menu/assets/check.svg").size(11).text_color(spaceMarkInk(fill)))));
      }),
    );
  }

  render() {
    const t = theme();
    const p = props();
    const raw = buildItems(p, this.git);
    const actionItems = raw.filter((it) => !it.sep);
    if (this.at >= actionItems.length) this.at = Math.max(0, actionItems.length - 1);
    let actionIdx = -1;
    const sepCount = raw.length - actionItems.length;
    const contentH = 10 + actionItems.length * 30 + sepCount * 9 + (this.showColors ? 33 : 0);
    const menuH = Math.min(420, Math.max(40, contentH));

    return v_flex()
      .id("plus-menu")
      .track_focus(this.handle)
      .w_full()
      .h(menuH)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .when(contentH > 420, (el) => el.overflow_y_scrollbar().track_scroll(this.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "down" || e.key === "up") {
          const count = Math.max(1, actionItems.length);
          this.at = (this.at + (e.key === "down" ? 1 : count - 1)) % count;
          this.colorAt = -1;
          this.scroll.scroll_to_item(raw.indexOf(actionItems[this.at]));
        } else if (this.showColors && (e.key === "left" || e.key === "right")) {
          const count = SPACE_MARK_PALETTE.length;
          const forward = e.key === "right";
          this.at = actionItems.findIndex((it) => it.colorPicker);
          this.colorAt = this.colorAt < 0 ? (forward ? 0 : count - 1) : (this.colorAt + (forward ? 1 : count - 1)) % count;
          this.scroll.scroll_to_item(raw.indexOf(actionItems[this.at]));
        } else if (e.key === "enter") {
          const item = actionItems[this.at];
          if (this.showColors && this.colorAt >= 0) this.chooseColor(SPACE_MARK_PALETTE[this.colorAt][0]);
          else this.choose(item, cx);
          if (item?.colorPicker && this.showColors) this.scroll.scroll_to_item(raw.indexOf(item));
        } else if (e.key === "escape") {
          if (this.showColors) {
            this.showColors = false;
            this.colorAt = -1;
          } else closeOverlay(p?.overlay);
        } else return;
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
          const row = h_flex()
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
            .on_click((_e, cx) => {
              this.at = idx;
              this.choose(it, cx);
              if (it.colorPicker && this.showColors) this.scroll.scroll_to_item(rawIdx);
              cx.notify();
            })
            .child(svg(`mods/plus-menu/assets/${it.icon || "terminal"}.svg`).size(13.5).flex_none().text_color(it.danger ? t.ansi1 : t.muted))
            .child(div().flex_1().min_w(0).truncate().child(it.label))
            .when(Boolean(sc), (el) => el.child(div().text_size(11).text_color(t.dim).child(sc)))
            .when(it.colorPicker, (el) => el.child(
              svg(`mods/plus-menu/assets/chevron-${this.showColors ? "down" : "right"}.svg`).size(11).flex_none().text_color(t.dim),
            ));
          return it.colorPicker && this.showColors
            ? v_flex().flex_none().child(row).child(this.swatches(t, p.target?.id))
            : row;
        }),
      );
  }
}
