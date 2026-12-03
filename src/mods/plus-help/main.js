import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { keys, props, closeOverlay, theme, checking, window } from "herdr";
import { tr } from "./shared/i18n.js";
import { formatShortcutLabel } from "./shared/utils.js";

const GROUPS = [
  [{ zh: "工作区", en: "Workspaces" }, /^space\.|plus-space-new/],
  [{ zh: "标签页", en: "Tabs" }, /^tab\./],
  [{ zh: "分屏", en: "Panes" }, /^pane\./],
  [{ zh: "智能体", en: "Agents" }, /^agent\./],
  [{ zh: "终端", en: "Terminal" }, /^terminal\.|^send:/],
  [{ zh: "全局与视图", en: "Global & Views" }, /./],
];

const EXACT_LABELS = {
  "space.next": ["下一个工作区", "Next space"],
  "space.prev": ["上一个工作区", "Previous space"],
  "space.rename": ["重命名当前工作区", "Rename space"],
  "space.new": ["新建工作区", "New space"],
  "tab.new": ["新建标签页", "New tab"],
  "tab.close": ["关闭当前标签页", "Close tab"],
  "tab.next": ["下一个标签页", "Next tab"],
  "tab.prev": ["上一个标签页", "Previous tab"],
  "tab.rename": ["重命名当前标签页", "Rename tab"],
  "pane.split:right": ["向右分屏", "Split right"],
  "pane.split:down": ["向下分屏", "Split down"],
  "pane.go:left": ["焦点移至左侧分屏", "Focus pane left"],
  "pane.go:right": ["焦点移至右侧分屏", "Focus pane right"],
  "pane.go:up": ["焦点移至上方分屏", "Focus pane up"],
  "pane.go:down": ["焦点移至下方分屏", "Focus pane down"],
  "pane.swap:left": ["与左侧分屏交换位置", "Swap pane left"],
  "pane.swap:right": ["与右侧分屏交换位置", "Swap pane right"],
  "pane.swap:up": ["与上方分屏交换位置", "Swap pane up"],
  "pane.swap:down": ["与下方分屏交换位置", "Swap pane down"],
  "pane.close": ["关闭当前分屏", "Close pane"],
  "pane.zoom": ["最大化 / 还原当前分屏", "Zoom / unzoom pane"],
  "pane.resize": ["调整分屏大小", "Resize pane"],
  "agent.next": ["切换到下一个智能体", "Next agent"],
  "agent.prev": ["切换到上一个智能体", "Previous agent"],
  "agent.select": ["选择智能体", "Select agent"],
  "terminal.copy": ["复制选中文本", "Copy selection"],
  "terminal.paste": ["粘贴剪贴板文本", "Paste clipboard text"],
  "terminal.paste_image": ["粘贴剪贴板图片", "Paste clipboard image"],
  "terminal.search": ["搜索终端内容", "Search terminal"],
  "terminal.select_all": ["全选终端内容", "Select all in terminal"],
  "terminal.send_key": ["向终端发送按键", "Send key to terminal"],
  "mod.open:plus-space-new": ["打开 / 新建工作区", "Open / New workspace"],
  "mod.open:plus-sessions": ["打开多智能体对话管理中心", "Agent conversations hub"],
  "mod.open:plus-subagents": ["打开子智能体与 CLI 协同中心", "Sub-agents & CLI collab hub"],
  "mod.open:plus-machine-add": ["打开我的设备群 / 远程主机", "My Herd & remote machines"],
  "plus-tabs.close-tab": ["关闭当前标签页（保留工作区）", "Close tab (keep workspace)"],
  "plus-tabs.close-pane": ["关闭当前分屏（保留工作区）", "Close pane (keep workspace)"],
  "mod.open:plus-picker": ["快速跳转", "Quick jump"],
  "mod.open:picker": ["快速跳转", "Quick jump"],
  "mod.open:plus-palette": ["打开命令面板", "Open command palette"],
  "mod.open:plus-help": ["查看快捷键列表", "Keyboard shortcuts"],
  "mod.open:plus-settings": ["打开设置", "Open settings"],
  "mod.clone": ["复制扩展模块", "Duplicate mod"],
  "app.help": ["查看快捷键列表", "Keyboard shortcuts"],
  "app.palette": ["打开命令面板", "Open command palette"],
  "app.settings": ["打开设置", "Open settings"],
  "app.zoom_in": ["放大界面", "Zoom in"],
  "app.zoom_out": ["缩小界面", "Zoom out"],
  "app.zoom_reset": ["重置界面缩放", "Reset zoom"],
  "app.restart": ["重启 Herdr 客户端（保持终端运行）", "Restart Herdr (keep terminals running)"],
  "layout.toggle:sidebar": ["折叠 / 展开侧边栏", "Toggle sidebar"],
  "plus.toggle-sidebar": ["折叠 / 隐藏左侧栏", "Toggle left sidebar (rail / hide)"],
  "layout.switch": ["切换界面布局", "Switch layout"],
  "layout.clone": ["复制布局", "Duplicate layout"],
};

function label(action) {
  if (!action) return "";
  if (Object.hasOwn(EXACT_LABELS, action)) return tr(...EXACT_LABELS[action]);
  if (action.includes("plus-diff")) return tr("打开 Git 视图", "Open Git view");
  if (action.startsWith("space.select:")) {
    const n = action.split(":")[1];
    return tr(`切换到第 ${n} 个工作区`, `Switch to space #${n}`);
  }
  if (action.startsWith("tab.select:")) {
    const n = action.split(":")[1];
    return tr(`切换到第 ${n} 个标签页`, `Switch to tab #${n}`);
  }
  if (action.startsWith("send:")) {
    return tr("发送控制序列 ", "Send sequence ") + JSON.stringify(action.slice(5));
  }
  const [name, ...args] = action.split(":");
  const arg = args.join(":");
  const words = Object.hasOwn(EXACT_LABELS, name) ? tr(...EXACT_LABELS[name]) : name.replace(/[._]/g, " ");
  return arg ? `${words} ${arg}` : words;
}

function actionWithArgument(action) {
  if (!action.startsWith("{")) return action;
  try {
    const { command, args } = JSON.parse(action);
    if (typeof command !== "string") return action;
    const arg = args?.name ?? args?.direction ?? args?.key ?? args?.index;
    return typeof arg === "string" || typeof arg === "number" ? `${command}:${arg}` : command;
  } catch {
    return action;
  }
}

export default class PlusHelp extends View {
  init(_props, cx) {
    this.filter = "";
    this.input = InputState.new({ placeholder: tr("输入快捷键或功能名称筛选…", "Filter shortcuts or actions…") });
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      cx.notify();
    });
    this.input.focus();
    this.handle = cx.focus_handle();
    if (checking()) return;
    cx.timer.after(600, () => this.input.focus());
  }

  render() {
    const t = theme();
    const mac = window()?.platform === "macos";
    const f = this.filter.toLowerCase();
    const all = keys()
      .map((k) => ({ ...k, shortcut: formatShortcutLabel(k.keys, mac), command: actionWithArgument(k.action) }))
      .filter((k) => !f || k.keys.toLowerCase().includes(f) || k.shortcut.toLowerCase().includes(f) ||
        k.action.toLowerCase().includes(f) || label(k.command).toLowerCase().includes(f));
    const seen = new Set();
    const groups = GROUPS.map(([nameObj, re]) => {
      const rows = all.filter((k) => !seen.has(k) && re.test(k.command) && (seen.add(k) || true));
      return [tr(nameObj.zh, nameObj.en), rows];
    }).filter(([, rows]) => rows.length > 0);
    return v_flex()
      .id("plus-help")
      .track_focus(this.handle)
      .on_key_down((e) => {
        if (e.key === "escape") return closeOverlay(props().overlay);
      })
      .size_full()
      .min_h(0)
      .p(18)
      .gap(14)
      .bg(t.popover)
      .text_size(12)
      .child(
        h_flex()
          .h(22)
          .items_center()
          .justify_between()
          .child(div().text_size(15).font_semibold().text_color(t.foreground).child(tr("快捷键列表", "Keyboard Shortcuts")))
          .child(
            div()
              .id("help-esc")
              .px(6)
              .py(2)
              .rounded(5)
              .text_size(11)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => closeOverlay(props().overlay))
              .child("Esc"),
          ),
      )
      .child(
        Input.new(this.input)
          .h(36)
          .flex_none()
          .px(10)
          .rounded(9)
          .border_1()
          .border_color(t.accent)
          .bg(t.background)
          .text_size(12.8)
          .text_color(t.foreground),
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .py(2)
          .gap(10)
          .children(
            groups.map(([name, rows]) =>
              v_flex()
                .gap(2)
                .child(div().text_size(11.5).font_medium().text_color(t.dim).child(name))
                .children(
                  rows.map((k) =>
                    h_flex()
                      .h(32)
                      .px(8)
                      .rounded(7)
                      .items_center()
                      .child(
                        div()
                          .w(190)
                          .text_color(t.accent)
                          .child(
                            k.shortcut +
                              (k.section === "terminal"
                                ? tr("  (终端)", "  (terminal)")
                                : k.section?.startsWith("layout:")
                                  ? `  (${k.section.slice(7)})`
                                  : ""),
                          ),
                      )
                      .child(div().text_color(t.foreground).child(label(k.command))),
                  ),
                ),
            ),
          ),
      );
  }
}
