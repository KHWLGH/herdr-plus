import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { keys, props, closeOverlay, theme, checking } from "herdr";

const GROUPS = [
  ["工作区", /^space\.|plus-space-new/],
  ["标签页", /^tab\./],
  ["分屏", /^pane\./],
  ["智能体", /^agent\./],
  ["终端", /^terminal\.|^send:/],
  ["全局与视图", /./],
];

const EXACT_LABELS = {
  "space.next": "下一个工作区",
  "space.prev": "上一个工作区",
  "space.rename": "重命名当前工作区",
  "space.new": "新建工作区",
  "tab.new": "新建标签页",
  "tab.close": "关闭当前标签页",
  "tab.next": "下一个标签页",
  "tab.prev": "上一个标签页",
  "tab.rename": "重命名当前标签页",
  "pane.split:right": "向右分屏",
  "pane.split:down": "向下分屏",
  "pane.go:left": "焦点移至左侧分屏",
  "pane.go:right": "焦点移至右侧分屏",
  "pane.go:up": "焦点移至上方分屏",
  "pane.go:down": "焦点移至下方分屏",
  "pane.swap:left": "与左侧分屏交换位置",
  "pane.swap:right": "与右侧分屏交换位置",
  "pane.swap:up": "与上方分屏交换位置",
  "pane.swap:down": "与下方分屏交换位置",
  "pane.close": "关闭当前分屏",
  "pane.zoom": "最大化 / 还原当前分屏",
  "agent.next": "切换到下一个智能体",
  "agent.prev": "切换到上一个智能体",
  "terminal.copy": "复制选中文本",
  "terminal.paste": "粘贴剪贴板文本",
  "terminal.paste_image": "粘贴剪贴板图片",
  "terminal.search": "搜索终端内容",
  "mod.open:plus-space-new": "打开 / 新建工作区",
  "mod.open:plus-picker": "快速跳转",
  "mod.open:picker": "快速跳转",
  "mod.open:plus-help": "查看快捷键列表",
  "mod.open:plus-settings": "打开设置",
  "app.help": "查看快捷键列表",
  "app.palette": "打开命令面板",
  "app.settings": "打开设置",
  "app.zoom_in": "放大界面",
  "app.zoom_out": "缩小界面",
  "app.zoom_reset": "重置界面缩放",
  "layout.toggle:sidebar": "折叠 / 展开侧边栏",
  "layout.switch": "切换界面布局",
};

function label(action) {
  if (!action) return "";
  if (EXACT_LABELS[action]) return EXACT_LABELS[action];
  if (action.includes("plus-diff")) return "打开 Git 视图";
  if (action.startsWith("space.select:")) return `切换到第 ${action.split(":")[1]} 个工作区`;
  if (action.startsWith("tab.select:")) return `切换到第 ${action.split(":")[1]} 个标签页`;
  if (action.startsWith("send:")) return "发送控制序列 " + JSON.stringify(action.slice(5));
  const [name, arg] = action.split(":");
  const words = name.replace(/[._]/g, " ");
  return arg ? `${words} ${arg}` : words;
}

export default class PlusHelp extends View {
  init(_props, cx) {
    this.filter = "";
    this.input = InputState.new({ placeholder: "输入快捷键或功能名称筛选…" });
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
    const f = this.filter.toLowerCase();
    const all = keys().filter((k) => {
      if (!f) return true;
      return k.keys.toLowerCase().includes(f) || k.action.toLowerCase().includes(f) || label(k.action).toLowerCase().includes(f);
    });
    const seen = new Set();
    const groups = GROUPS.map(([name, re]) => {
      const rows = all.filter((k) => !seen.has(k) && re.test(k.action) && (seen.add(k) || true));
      return [name, rows];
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
          .child(div().text_size(15).font_semibold().text_color(t.foreground).child("快捷键列表"))
          .child(div().id("help-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => closeOverlay(props().overlay)).child("Esc")),
      )
      .child(Input.new(this.input).h(36).flex_none().px(10).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.8).text_color(t.foreground))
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
                      .child(div().w(190).text_color(t.accent).child(k.keys + (k.section !== "global" ? "  (终端)" : "")))
                      .child(div().text_color(t.foreground).child(label(k.action))),
                  ),
                ),
            ),
          ),
      );
  }
}
