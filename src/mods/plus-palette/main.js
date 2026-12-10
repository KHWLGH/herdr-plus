import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exists, readdir, readFile } from "fs/promises";
import {
  appHome,
  commands,
  layouts,
  layout,
  keys,
  run,
  theme,
  themes,
  settings,
  props,
  closeOverlay,
  openOverlay,
  shared,
  notify,
  checking,
  window as win,
} from "herdr";
import {
  closePaneKeepSpace,
  closeTabKeepSpace,
  closeWorkspaceExplicitly,
  createSpaceWithNewTab,
  findLayoutNode,
  formatShortcutLabel,
  openDiffTab,
  openSessionsTab,
  openSubagentsTab,
  syncAllSpaceFoldersFromTerminals,
  toggleSidebarSheet,
} from "./shared/utils.js";
import { getLang, isEn, setLang, toggleLang, tr } from "./shared/i18n.js";

const SHOWN = 10;
const ROW_H = 34;
const HEAD_H = 26;
const LIST_H = SHOWN * ROW_H;

const GROUP_ORDER = [
  "Recent",
  "Tab",
  "Pane",
  "Space",
  "Git",
  "Layout",
  "Terminal",
  "Agent",
  "Window",
  "Mod",
  "App",
];

function groupLabel(group) {
  switch (group) {
    case "Recent": return tr("最近使用", "Recent");
    case "Tab": return tr("标签页", "Tab");
    case "Pane": return tr("分屏", "Pane");
    case "Space": return tr("工作区", "Space");
    case "Git": return tr("Git 与代码审查", "Git & Review");
    case "Layout": return tr("布局与外观", "Layout");
    case "Terminal": return tr("终端", "Terminal");
    case "Agent": return tr("智能体", "Agent");
    case "Window": return tr("窗口", "Window");
    case "Mod": return tr("扩展模块", "Mod");
    case "App": return tr("应用与设置", "App");
    default: return group;
  }
}

const LAYOUT_NAMES = {
  "herdr-plus": { zh: "Herdr Plus", en: "Herdr Plus" },
  main: { zh: "Herdr 原版", en: "Herdr" },
  terminals: { zh: "极简终端", en: "Terminals" },
  win98: { zh: "Herdr 98", en: "Herdr 98" },
};

const THEME_NAMES = {
  paper: { zh: "纸张浅色", en: "Paper" },
  daylight: { zh: "日光浅色", en: "Daylight" },
  linen: { zh: "亚麻暖白", en: "Linen" },
  graphite: { zh: "石墨黑", en: "Graphite" },
  ink: { zh: "深墨蓝", en: "Ink" },
  moss: { zh: "苔藓绿", en: "Moss" },
  "atom-one-dark": { zh: "Atom One Dark", en: "Atom One Dark" },
};

// [command, args, group, zhTitle, enTitle, keywords]
// Custom commands starting with "plus." are handled directly by go().
const NAMED = [
  ["tab.new", {}, "Tab", "新建标签页", "New tab", "new tab terminal agent 新建 标签"],
  ["mod.open", { name: "plus-picker" }, "Tab", "快速跳转工作区 / 标签页 / 智能体…", "Go to space, tab, or agent…", "picker switch jump find goto 快速跳转 搜索 切换"],
  ["tab.rename", {}, "Tab", "重命名当前标签页", "Rename tab", "tab rename 重命名 标签"],
  ["tab.close", {}, "Tab", "关闭当前标签页", "Close tab", "tab close kill 关闭 标签"],
  ["tab.next", {}, "Tab", "下一个标签页", "Next tab", "tab next 下一个 标签"],
  ["tab.prev", {}, "Tab", "上一个标签页", "Previous tab", "tab prev previous 上一个 标签"],

  ["pane.split", { direction: "right" }, "Pane", "向右分屏", "Split right", "split right vertical 分屏 向右 垂直"],
  ["pane.split", { direction: "down" }, "Pane", "向下分屏", "Split down", "split down horizontal 分屏 向下 水平"],
  ["pane.close", {}, "Pane", "关闭当前分屏", "Close pane", "pane close kill 关闭 分屏"],
  ["pane.zoom", {}, "Pane", "放大 / 还原当前分屏", "Zoom / unzoom pane", "pane zoom maximize fullscreen 放大 还原 全屏"],
  ["pane.rename", {}, "Pane", "重命名当前分屏", "Rename pane", "pane rename 重命名 分屏"],
  ["pane.go", { direction: "left" }, "Pane", "聚焦左侧分屏", "Focus pane left", "pane go focus left move 左 聚焦 移动"],
  ["pane.go", { direction: "right" }, "Pane", "聚焦右侧分屏", "Focus pane right", "pane go focus right move 右 聚焦 移动"],
  ["pane.go", { direction: "up" }, "Pane", "聚焦上方分屏", "Focus pane up", "pane go focus up move 上 聚焦 移动"],
  ["pane.go", { direction: "down" }, "Pane", "聚焦下方分屏", "Focus pane down", "pane go focus down move 下 聚焦 移动"],
  ["pane.swap", { direction: "left" }, "Pane", "与左侧分屏交换位置", "Swap pane left", "pane swap left move 左 交换"],
  ["pane.swap", { direction: "right" }, "Pane", "与右侧分屏交换位置", "Swap pane right", "pane swap right move 右 交换"],
  ["pane.swap", { direction: "up" }, "Pane", "与上方分屏交换位置", "Swap pane up", "pane swap up move 上 交换"],
  ["pane.swap", { direction: "down" }, "Pane", "与下方分屏交换位置", "Swap pane down", "pane swap down move 下 交换"],

  ["mod.open", { name: "plus-space-new" }, "Space", "打开 / 新建项目工作区…", "Open / New project workspace…", "space workspace folder project new open 工作区 文件夹 项目 新建"],
  ["space.new", {}, "Space", "快速新建空白工作区", "New blank space", "space new workspace 空白 工作区"],
  ["space.rename", {}, "Space", "重命名当前工作区", "Rename space", "space rename workspace 重命名 工作区"],
  ["space.close", {}, "Space", "关闭当前工作区", "Close space", "space close workspace kill 关闭 工作区"],
  ["space.next", {}, "Space", "下一个工作区", "Next space", "space next workspace 下一个 工作区"],
  ["space.prev", {}, "Space", "上一个工作区", "Previous space", "space prev workspace 上一个 工作区"],
  ["plus.sync-folders", {}, "Space", "一键校准全部工作区目录", "Sync all workspace folders from terminals", "sync calibrate folder cwd 校准 目录 工作区"],
  ["mod.open", { name: "plus-machine-add" }, "Space", "我的设备群（One-Herd 多机互联）与 SSH 主机…", "My Herd (P2P Multi-Machine Mesh) & SSH Hosts…", "herd mesh p2p easytier qr machine ssh remote server host add 设备群 多机互联 远程 主机 服务器"],

  ["plus.git-open", {}, "Git", "打开全屏 Git 视图（工作区变更与提交树）", "Open full Git view (changes & commit graph)", "git diff graph commit tree review stage 变更 提交树 差异"],
  ["plus.panel-files", {}, "Git", "切换右侧「文件」面板", "Toggle Files side panel", "files explorer tree sidebar 文件 树 侧边栏"],
  ["plus.panel-changes", {}, "Git", "切换右侧「Git」面板", "Toggle Git side panel", "git changes diff sidebar 变更 侧边栏"],
  ["plus.panel-sessions", {}, "Agent", "切换右侧「对话」历史面板", "Toggle Agent Sessions side panel", "sessions conversations sidebar 对话 会话 侧边栏"],
  ["plus.panel-subagents", {}, "Agent", "切换右侧「协同」子智能体面板", "Toggle Sub-agents side panel", "subagents collab planner executor sidebar 协同 子智能体 规划者 执行者 侧边栏"],

  ["plus.toggle-sidebar", {}, "Layout", "折叠 / 隐藏左侧栏", "Toggle left sidebar (rail / hide)", "sidebar toggle rail hide show 侧栏 折叠 展开"],
  ["layout.switch", {}, "Layout", "切换到下一个布局", "Next layout", "layout switch next look 切换 布局"],
  ["layout.reset", {}, "Layout", "重置官方布局到默认状态", "Reset layout", "layout reset default restore 重置 默认 布局"],
  ["layout.clone", {}, "Layout", "复制当前布局（用于自定义）", "Duplicate layout", "layout clone copy customize 复制 克隆 布局"],
  ["mod.clone", {}, "Layout", "复制扩展模块（用于自定义）", "Duplicate mod", "mod clone copy customize 复制 克隆 模块"],

  ["terminal.open", {}, "Terminal", "新建终端", "New terminal", "terminal open shell 新建 终端"],
  ["terminal.copy", {}, "Terminal", "复制终端选中内容", "Copy terminal selection", "terminal copy clipboard 复制 剪贴板"],
  ["terminal.paste", {}, "Terminal", "粘贴到终端", "Paste into terminal", "terminal paste clipboard 粘贴 剪贴板"],
  ["terminal.search", {}, "Terminal", "在终端中搜索", "Search in terminal", "terminal search find 搜索 查找 终端"],
  ["terminal.select_all", {}, "Terminal", "全选终端内容", "Select all in terminal", "terminal select all 全选"],

  ["mod.open", { name: "plus-sessions" }, "Agent", "多智能体对话管理中心（Claude / Codex / Antigravity / Pi / OpenCode）…", "Agent Conversations Hub (Claude / Codex / Antigravity / Pi / OpenCode)…", "sessions conversations history resume fork handoff claude codex antigravity pi opencode 对话 会话 历史 恢复 接力"],
  ["plus.sessions-tab", {}, "Agent", "在全屏标签页中打开多智能体对话管理", "Open Agent Conversations in full tab", "sessions tab conversations history 对话 标签页 历史"],
  ["mod.open", { name: "plus-subagents" }, "Agent", "子智能体与协同管理中心（规划者 / 执行者 / 审核者 CLI 与模型）…", "Sub-agents & Collaboration Hub (Planner / Executor / Reviewer)…", "subagents collab planner executor reviewer model hc agents 子智能体 协同 规划者 执行者 审核者 模型 模板"],
  ["plus.subagents-tab", {}, "Agent", "在全屏标签页中打开子智能体协同管理", "Open Sub-agents Collaboration in full tab", "subagents tab collab 子智能体 协同 标签页"],
  ["agent.next", {}, "Agent", "切换到下一个智能体", "Next agent", "agent next 下一个 智能体"],
  ["agent.prev", {}, "Agent", "切换到上一个智能体", "Previous agent", "agent prev previous 上一个 智能体"],

  ["window.minimize", {}, "Window", "最小化窗口", "Minimize window", "window minimize 最小化 窗口"],
  ["window.maximize", {}, "Window", "最大化 / 还原窗口", "Maximize / restore window", "window maximize restore 最大化 还原 窗口"],
  ["window.close", {}, "Window", "关闭窗口", "Close window", "window close quit 关闭 窗口"],

  ["mod.open", { name: "plus-settings" }, "App", "打开设置中心", "Open Settings", "settings preferences options config look font theme sound language 设置 偏好 外观 主题 字体 语言"],
  ["plus.lang-toggle", {}, "App", "切换界面语言（中文 / English）", "Toggle UI language (中文 / English)", "language lang i18n english chinese zh en 语言 切换 中文 英文"],
  ["plus.lang-en", {}, "App", "切换界面语言为 English", "Switch language to English", "language english en 英文 切换语言"],
  ["plus.lang-zh", {}, "App", "切换界面语言为 简体中文", "Switch language to Simplified Chinese (简体中文)", "language chinese zh 中文 简体 切换语言"],
  ["mod.open", { name: "plus-help" }, "App", "查看快捷键列表", "Keyboard shortcuts", "help keys keybindings shortcuts 快捷键 帮助"],
  ["app.zoom_in", {}, "App", "放大界面", "Zoom in", "zoom in bigger font size 放大 缩放"],
  ["app.zoom_out", {}, "App", "缩小界面", "Zoom out", "zoom out smaller font size 缩小 缩放"],
  ["app.zoom_reset", {}, "App", "重置界面缩放", "Reset zoom", "zoom reset default font size 重置 缩放"],
  ["app.check_updates", {}, "App", "检查 Herdr 软件更新", "Check for updates", "update check version 检查 更新"],
  ["app.download_update", {}, "App", "下载可用的 Herdr 更新", "Download available update", "update download stage 下载 更新"],
  ["app.whats_new", {}, "App", "查看版本更新说明", "What's new", "whats new release notes changelog 更新日志 新特性"],
  ["app.welcome", {}, "App", "重新打开欢迎引导", "Welcome screen", "welcome intro onboarding 欢迎 引导"],
  ["app.feedback", {}, "App", "提交使用反馈", "Send feedback", "feedback bug report 反馈"],
  ["app.reset", {}, "App", "重置为默认布局与快捷键（安全恢复）", "Reset to default screen", "reset escape hatch broken restore 恢复 重置"],
  ["app.restart", {}, "App", "重启 Herdr 客户端（保持终端运行）", "Restart Herdr (keep terminals running)", "restart relaunch wsl 重启 终端"],
  ["app.quit", {}, "App", "退出 Herdr", "Quit Herdr", "quit exit 退出"],
];

const HIDDEN = new Set([
  "space.move",
  "tab.move",
  "space.select",
  "tab.select",
  "pane.focus",
  "pane.resize",
  "terminal.keep",
  "terminal.park",
  "terminal.kill",
  "terminal.show",
  "terminal.peek",
  "terminal.pin",
  "terminal.scroll",
  "terminal.select",
  "terminal.adjust_selection",
  "terminal.clear_selection",
  "terminal.right_click",
  "terminal.paste_image",
  "agent.focus",
  "agent.select",
  "layout.set",
  "layout.toggle",
  "layout.show",
  "layout.hide",
  "layout.resize",
  "layout.select",
  "mod.open",
  "overlay.close",
  "tab.settle",
  "tab.unsettle",
  "app.palette",
  "app.hide",
  "app.hide_others",
  "app.show_all",
  "app.theme",
  "app.settings",
  "app.help",
  "app.update",
  "app.update_core",
]);

// Plus mods already represented by curated bilingual entries in NAMED
const CURATED_PLUS_MODS = new Set([
  "plus-diff",
  "plus-empty",
  "plus-help",
  "plus-machine-add",
  "plus-picker",
  "plus-sessions",
  "plus-settings",
  "plus-space-new",
  "plus-subagents",
]);

function titleOf(name) {
  const [noun, verb] = name.split(".");
  return {
    group: noun.charAt(0).toUpperCase() + noun.slice(1),
    title: `${(verb || "").replace(/_/g, " ")} ${noun}`.replace(/^./, (c) => c.toUpperCase()),
  };
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

async function modPalettes(root) {
  const dir = `${root}/mods`;
  const found = [];
  let names;
  try {
    names = new Set((await readdir(dir)).filter((n) => !n.startsWith(".")).sort());
  } catch {
    return found;
  }
  for (const mod of names) {
    if (CURATED_PLUS_MODS.has(mod)) continue;
    try {
      const list = JSON.parse(await readFile(`${dir}/${mod}/mod.json`, "utf8")).palette;
      if (!Array.isArray(list)) continue;
      for (const p of list) {
        if (!isObject(p)) continue;
        if (p.command === "mod.open") {
          const name = p.args?.name;
          try {
            if (!names.has(name) || !(await exists(`${dir}/${name}/main.js`))) continue;
          } catch {
            continue;
          }
        }
        found.push({ ...p, mod });
      }
    } catch {}
  }
  return found;
}

async function loadLayoutTitles(root, names) {
  const titles = new Map();
  for (const name of names) {
    try {
      const { title } = JSON.parse(await readFile(`${root}/layouts/${name}.json`, "utf8"));
      if (typeof title === "string" && title.trim()) titles.set(name, title.trim());
    } catch {}
  }
  return titles;
}

const TARGET_ARGS = new Set(["id", "pane", "space", "terminal", "target"]);

function modEntry(p, known) {
  if (typeof p.title !== "string" || !p.title.trim() || typeof p.command !== "string") return null;
  const args = p.args ?? {};
  if (!isObject(args)) return null;
  const c = known.get(p.command);
  if (c) {
    const names = c.args.map((a) => a.name);
    for (const [k, v] of Object.entries(args)) {
      if (!names.includes(k) || (TARGET_ARGS.has(k) && v != null && typeof v !== "string")) return null;
    }
    for (const { name, required } of c.args) {
      if (!required || (name === "name" && p.command.endsWith(".rename") && args.name == null)) continue;
      if (args[name] == null || (typeof args[name] === "string" && !args[name].trim())) return null;
    }
  } else {
    const at = p.command.indexOf(".");
    if (at < 1 || p.command.slice(0, at) !== p.mod || !p.command.slice(at + 1).trim() || Object.keys(args).length) return null;
  }
  const group = typeof p.group === "string" ? p.group.trim() : "";
  return {
    name: p.command,
    args,
    group: group && group !== "Recent" ? group : "Mod",
    title: p.title,
    words: `${typeof p.words === "string" ? p.words : ""} ${p.mod}`,
    modArgs: c?.args,
  };
}

function entryId(name, args) {
  return `${name}:${JSON.stringify(args, (_k, value) =>
    isObject(value) ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, value[k]])) : value,
  )}`;
}

function entries(mods, layoutTitles) {
  const en = isEn();
  const known = new Map(commands().map((c) => [c.name, c]));
  const mac = win()?.platform === "macos";

  const list = NAMED.filter(([n]) => n.startsWith("plus.") || known.has(n))
    .filter(([n]) => !(mac && n.startsWith("window.")))
    .map(([name, args, group, zhTitle, enTitle, words]) => ({
      name,
      args,
      group,
      title: en ? enTitle : zhTitle,
      words: `${words} ${zhTitle} ${enTitle}`,
      modArgs: known.get(name)?.args,
    }));

  const shown = layouts();
  for (const l of shown) {
    const loc = Object.hasOwn(LAYOUT_NAMES, l) ? LAYOUT_NAMES[l] : null;
    const fallback = loc ? (en ? loc.en : loc.zh) : l.charAt(0).toUpperCase() + l.slice(1);
    const label = layoutTitles.get(l) ?? fallback;
    list.push({
      name: "layout.switch",
      args: { name: l },
      group: "Layout",
      title: en ? `Layout: ${label}` : `切换布局：${label}`,
      words: `layout look switch 布局 ${l} ${loc?.zh ?? ""} ${loc?.en ?? ""}`,
      modArgs: known.get("layout.switch")?.args,
    });
  }

  const dark = Boolean(settings().dark);
  for (const { name, light } of themes()) {
    if (Boolean(light) === dark || (name !== shared("layout") && shown.includes(name))) continue;
    const loc = THEME_NAMES[name];
    const label = loc ? (en ? loc.en : loc.zh) : name.replace(/-/g, " ");
    list.push({
      name: "app.theme",
      args: { name },
      group: "App",
      title: en ? `Theme: ${label}` : `切换主题：${label}`,
      words: `theme colors look 主题 配色 ${name} ${loc?.zh ?? ""} ${loc?.en ?? ""}`,
      modArgs: known.get("app.theme")?.args,
    });
  }

  const named = new Set(NAMED.map(([n]) => n));
  for (const c of known.values()) {
    if (named.has(c.name) || HIDDEN.has(c.name) || c.args.some((a) => a.required && a.name !== "name")) continue;
    list.push({ name: c.name, args: {}, ...titleOf(c.name), words: c.about, modArgs: c.args });
  }

  const all = list.map((e) => ({ ...e, id: entryId(e.name, e.args) }));
  if (!mods.length) return all;
  const have = new Set(all.map((e) => e.id));
  for (const p of mods) {
    const e = modEntry(p, known);
    const id = e && entryId(e.name, e.args);
    if (!e || have.has(id)) continue;
    have.add(id);
    all.push({ ...e, id });
  }
  return all;
}

function keyOf(e, bound) {
  if (e.name === "plus.git-open") {
    for (const { section, keys: k, action } of bound) {
      if (section !== "global") continue;
      if (action.includes('"plus-diff"')) return k;
    }
    return null;
  }
  const [first, ...other] = Object.keys(e.args);
  const value = e.args[first];
  let want = first === undefined ? e.name : null;
  if (typeof value === "string" || typeof value === "number") {
    const numericIndex = e.modArgs?.some((a) => a.name === "index") && /^\+?\d+$/.test(String(value));
    const shorthand = numericIndex
      ? first === "index" && Number.isSafeInteger(value) && value >= 0
      : first === e.modArgs?.[0]?.name && typeof value === "string";
    if (!e.modArgs || (!other.length && shorthand)) want = `${e.name}:${value}`;
  }
  for (const { section, keys: k, action } of bound) {
    if (section !== "global") continue;
    if (action === want) return k;
    if (e.modArgs && action.startsWith("{")) {
      try {
        const { command, args = {} } = JSON.parse(action);
        if (command === e.name && entryId(command, args) === e.id) return k;
      } catch {}
    }
  }
  return null;
}

function fuzzy(q, text) {
  const t = text.toLowerCase();
  let score = 0;
  let at = 0;
  let run = 0;
  const hits = [];
  for (const ch of q) {
    const i = t.indexOf(ch, at);
    if (i < 0) return null;
    const start = i === 0 || /[\s:.\-_/：]/.test(t[i - 1]);
    run = i === at && hits.length ? run + 1 : 0;
    score += 1 + (start ? 6 : 0) + run * 3 - Math.min(i - at, 6) * 0.3;
    hits.push(i);
    at = i + 1;
  }
  return { score: score - text.length * 0.02, hits };
}

function toggleRightPanel(childId) {
  const root = layout();
  const panel = findLayoutNode(root, "panel");
  const body = findLayoutNode(root, "panel-body");
  if (panel && !panel.hidden && body?.active === childId) {
    run("layout.hide", { id: "panel" });
  } else {
    run("layout.select", { stack: "panel-body", child: childId });
    run("layout.show", { id: "panel" });
  }
}

export default class PlusPalette extends View {
  init(_props, cx) {
    this.query = "";
    this.lang = getLang();
    this.input = InputState.new({
      placeholder: tr("输入命令名称、中文或英文关键词…", "Type a command or keyword…"),
    });
    this.input.on("change", (_e, cx) => {
      this.query = this.input.value();
      this.at = 0;
      cx.notify();
    });
    this.input.on("submit", () => this.go(this.rows()[this.at]?.e));
    this.input.focus();
    this.at = 0;
    this.scroll = 0;
    this.recent = [];
    try {
      this.recent = JSON.parse(localStorage.getItem("recent") ?? "[]");
    } catch {}
    this.handle = cx.focus_handle();
    this.mods = [];
    this.layoutTitles = new Map();
    if (checking()) return;
    cx.timer.after(300, () => this.input.focus());
    const root = appHome();
    const names = layouts();
    cx.spawn(async (cx) => {
      const mods = await modPalettes(root);
      if (!mods.length) return;
      this.mods = mods;
      cx.notify();
    });
    cx.spawn(async (cx) => {
      this.layoutTitles = await loadLayoutTitles(root, names);
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  go(e) {
    if (!e) return;
    this.recent = [e.id, ...this.recent.filter((r) => r !== e.id)].slice(0, 20);
    try {
      localStorage.setItem("recent", JSON.stringify(this.recent));
    } catch {}
    this.close();

    if (e.name === "tab.close") {
      closeTabKeepSpace();
      return;
    }
    if (e.name === "pane.close") {
      closePaneKeepSpace();
      return;
    }
    if (e.name === "space.new") {
      createSpaceWithNewTab();
      return;
    }
    if (e.name === "space.close") {
      closeWorkspaceExplicitly();
      return;
    }
    if (e.name === "plus.git-open") {
      openDiffTab();
      return;
    }
    if (e.name === "plus.sessions-tab") {
      openSessionsTab();
      return;
    }
    if (e.name === "plus.subagents-tab") {
      openSubagentsTab();
      return;
    }
    if (e.name === "plus.panel-files") {
      toggleRightPanel("files");
      return;
    }
    if (e.name === "plus.panel-changes") {
      toggleRightPanel("changes");
      return;
    }
    if (e.name === "plus.panel-sessions") {
      toggleRightPanel("sessions");
      return;
    }
    if (e.name === "plus.panel-subagents") {
      toggleRightPanel("subagents");
      return;
    }
    if (e.name === "plus.toggle-sidebar") {
      toggleSidebarSheet();
      return;
    }
    if (e.name === "plus.sync-folders") {
      const n = syncAllSpaceFoldersFromTerminals();
      notify({
        title: tr("工作区目录校准完成", "Workspace folders synced"),
        body: n > 0
          ? tr(`已校准 ${n} 个工作区目录`, `Updated ${n} workspace folder${n > 1 ? "s" : ""}`)
          : tr("所有工作区目录均已同步", "All workspace folders are already up to date"),
        level: "success",
        timeout: 2500,
      });
      return;
    }
    if (e.name === "plus.lang-toggle") {
      const next = toggleLang();
      notify({
        title: next === "en" ? "Language switched to English" : "已切换界面语言为简体中文",
        level: "success",
        timeout: 2200,
      });
      return;
    }
    if (e.name === "plus.lang-en") {
      setLang("en");
      notify({ title: "Language switched to English", level: "success", timeout: 2200 });
      return;
    }
    if (e.name === "plus.lang-zh") {
      setLang("zh");
      notify({ title: "已切换界面语言为简体中文", level: "success", timeout: 2200 });
      return;
    }

    if (e.name === "mod.clone" && !e.args.name) {
      openOverlay({
        mod: "prompt",
        kind: "dialog",
        width: 380,
        props: {
          title: tr("复制扩展模块", "Duplicate mod"),
          hint: tr("输入要复制的模块名，将创建 <名称>-copy", "Mod to copy; creates <name>-copy"),
          command: { name: "mod.clone", args: {} },
        },
      });
    } else {
      run(e.name, e.name === "layout.clone" && !e.args.name ? { name: shared("layout") ?? "herdr-plus" } : e.args);
    }
  }

  rows() {
    const all = entries(this.mods, this.layoutTitles);
    const q = this.query.trim().toLowerCase().replace(/\s+/g, "");
    if (!q) {
      const recent = this.recent
        .map((id) => all.find((e) => e.id === id))
        .filter(Boolean)
        .slice(0, 5);
      const rest = GROUP_ORDER.slice(1).flatMap((g) => all.filter((e) => e.group === g && !recent.includes(e)));
      const others = all.filter((e) => !GROUP_ORDER.includes(e.group) && !recent.includes(e));
      return [
        ...recent.map((e) => ({ e, head: "Recent" })),
        ...[...rest, ...others].map((e) => ({ e, head: e.group })),
      ];
    }
    const rank = (e) => this.recent.indexOf(e.id);
    return all
      .map((e) => {
        const title = fuzzy(q, e.title);
        const more = fuzzy(q, `${groupLabel(e.group)} ${e.group} ${e.title} ${e.name} ${e.words}`);
        const best = title ?? (more && { score: more.score - 4, hits: [] });
        return best && { e, score: best.score, hits: best.hits };
      })
      .filter(Boolean)
      .sort(
        (a, b) =>
          b.score - a.score ||
          (rank(a.e) < 0 ? 99 : rank(a.e)) - (rank(b.e) < 0 ? 99 : rank(b.e)),
      );
  }

  title(t, text, hits, on) {
    if (!hits?.length) return div().text_color(on ? t.foreground : t.muted).child(text);
    const parts = [];
    let cur = "";
    let lit = false;
    [...text].forEach((ch, i) => {
      const h = hits.includes(i);
      if (h !== lit && cur) {
        parts.push([cur, lit]);
        cur = "";
      }
      lit = h;
      cur += ch;
    });
    if (cur) parts.push([cur, lit]);
    return h_flex().children(
      parts.map(([s, h]) =>
        div()
          .text_color(h ? t.accent : on ? t.foreground : t.muted)
          .when(h, (d) => d.font_semibold())
          .child(s.replace(/ /g, "\u00a0")),
      ),
    );
  }

  render() {
    const t = theme();
    const rows = this.rows();
    const bound = keys();
    const mac = win()?.platform === "macos";
    this.at = Math.min(this.at, Math.max(0, rows.length - 1));

    const tops = [];
    let y = 0;
    rows.forEach((r, i) => {
      const head = !this.query && (i === 0 || r.head !== rows[i - 1].head);
      tops.push({ head, title: y, row: y + (head ? HEAD_H : 0) });
      y += (head ? HEAD_H : 0) + ROW_H;
    });
    const total = y;
    const fixed = total > LIST_H;
    this.maxScroll = Math.max(0, total - LIST_H);
    const sel = tops[this.at];
    if (sel) {
      const from = sel.head ? sel.title : sel.row;
      if (from < this.scroll) this.scroll = from;
      if (sel.row + ROW_H > this.scroll + LIST_H) this.scroll = sel.row + ROW_H - LIST_H;
    }
    this.scroll = Math.max(0, Math.min(this.scroll, this.maxScroll));

    const keyBadge = (k) => div().flex_none().px(5).py(1).rounded(4).border_1().border_color(t.border)
      .bg(t.raised).text_size(10.5).text_color(t.dim).child(formatShortcutLabel(k, mac));

    const place = (el, start, end) =>
      fixed
        ? el.absolute().left(0).right(0).top(start - this.scroll).bottom(LIST_H - (end - this.scroll))
        : el.flex_none().h(end - start);
    const visible = (start, end) => !fixed || (end > this.scroll && start < this.scroll + LIST_H);

    const list = [];
    rows.forEach((r, i) => {
      const { head, title, row } = tops[i];
      if (head && visible(title, row)) {
        list.push(
          place(h_flex(), title, row)
            .px(14)
            .pb(4)
            .items_end()
            .text_size(11)
            .font_semibold()
            .text_color(t.dim)
            .child(groupLabel(r.head)),
        );
      }
      if (!visible(row, row + ROW_H)) return;
      const on = i === this.at;
      const k = keyOf(r.e, bound);
      list.push(
        place(h_flex(), row, row + ROW_H)
          .id(`pl-${i}`)
          .mx(6)
          .px(10)
          .gap(10)
          .items_center()
          .rounded(7)
          .cursor_pointer()
          .text_size(12.8)
          .when(on, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(() => this.go(r.e))
          .child(div().flex_1().min_w(0).truncate().child(this.title(t, r.e.title, r.hits, on)))
          .when(Boolean(this.query), (el) =>
            el.child(div().flex_none().text_size(11).text_color(t.dim).child(groupLabel(r.e.group))),
          )
          .when(Boolean(k), (el) => el.child(keyBadge(k))),
      );
    });

    return v_flex()
      .id("plus-palette")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(16)
      .gap(10)
      .bg(t.popover)
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") return this.close();
        if (k === "down") this.at = Math.min(this.at + 1, rows.length - 1);
        else if (k === "up") this.at = Math.max(this.at - 1, 0);
        else if (k === "pagedown") this.at = Math.min(this.at + SHOWN, rows.length - 1);
        else if (k === "pageup") this.at = Math.max(this.at - SHOWN, 0);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(
        h_flex()
          .h(38)
          .flex_none()
          .px(10)
          .gap(10)
          .items_center()
          .rounded(9)
          .border_1()
          .border_color(t.accent)
          .bg(t.background)
          .child(svg("mods/plus-palette/assets/search.svg").size(15).text_color(t.dim))
          .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground))
          .child(div().text_size(11).text_color(t.dim).child("Esc")),
      )
      .child(
        rows.length
          ? div()
              .id("palette-rows")
              .relative()
              .when(fixed, (el) => el.h(LIST_H).overflow_hidden())
              .on_scroll_wheel((e, cx) => {
                this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, this.maxScroll));
                while (
                  this.at < rows.length - 1 &&
                  (tops[this.at].head ? tops[this.at].title : tops[this.at].row) < this.scroll
                ) {
                  this.at++;
                }
                while (this.at > 0 && tops[this.at].row + ROW_H > this.scroll + LIST_H) this.at--;
                cx.notify();
              })
              .children(fixed ? list : [v_flex().children(list)])
          : div()
              .px(16)
              .py(18)
              .text_size(12.5)
              .text_color(t.dim)
              .child(
                tr(
                  `未找到与「${this.query}」匹配的命令（工作区与标签页请按 Ctrl+Shift+K 快速跳转）`,
                  `No commands match "${this.query}". Use Ctrl+Shift+K for spaces and tabs.`,
                ),
              ),
      )
      .child(
        h_flex()
          .flex_none()
          .pt(4)
          .px(6)
          .border_t(1)
          .border_color(t.border)
          .items_center()
          .justify_between()
          .text_size(11)
          .text_color(t.dim)
          .child(tr("↑/↓ 选择 · Enter 执行 · 支持中英文搜索", "↑/↓ Select · Enter Run · Bilingual fuzzy search"))
          .child(
            div()
              .id("pl-lang-btn")
              .px(6)
              .py(2)
              .rounded(4)
              .bg(t.raised)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => {
                toggleLang();
                const val = this.input.value();
                this.input.release();
                this.input = InputState.new({
                  placeholder: tr("输入命令名称、中文或英文关键词…", "Type a command or keyword…"),
                  value: val,
                });
                this.input.on("change", (_e, cx) => {
                  this.query = this.input.value();
                  this.at = 0;
                  cx.notify();
                });
                this.input.on("submit", () => this.go(this.rows()[this.at]?.e));
                this.input.focus();
                cx.notify();
              })
              .child(tr("切换为 English", "Switch to 简体中文")),
          ),
      );
  }
}
