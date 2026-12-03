import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, layout, spaces } from "herdr";
import { closePaneKeepSpace, effectiveSpaceFolder, NEW_TAB_ICON, openInExplorer, shortPath, withAlpha } from "./shared/utils.js";
import { tr } from "./shared/i18n.js";

function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter((child) => !child.hidden);
    children = [visible.find((child) => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

export default class PlusPane extends View {
  init() {
    this.hovered = false;
  }

  me() {
    return panes().find((p) => p.pane === props()?.pane);
  }

  btn(t, id, iconName, tip, onClick) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .cursor_pointer()
      .tooltip(tip)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        onClick();
      })
      .child(svg(`mods/plus-pane/assets/${iconName}.svg`).size(13.5));
  }

  render() {
    const t = theme();
    const p = this.me();
    if (!p) return div();
    const MOD_TITLES = {
      "plus-viewer": tr("文档预览", "Viewer"),
      "plus-diff": "Git",
      "plus-files": tr("文件", "Files"),
      "plus-changes": "Git",
      "plus-sessions": tr("对话管理", "Sessions"),
      "plus-subagents": tr("协同管理", "Sub-agents"),
      "plus-empty": tr("新标签页", "New Tab"),
    };
    const isEmptyPane = p.mod === "plus-empty";
    const ownerSpace = spaces().find((s) => (s.tabs ?? []).some((tb) => tb.id === p.tab));
    const modTitle = p.mod ? (MOD_TITLES[p.mod] ?? p.mod.replace(/^plus-/, "")) : null;
    const name = isEmptyPane
      ? tr("新标签页", "New Tab")
      : (p.name ||
        ((p.program?.agent || p.program?.shell) && p.program.name) ||
        modTitle ||
        p.title ||
        p.program?.name ||
        tr("终端", "Terminal"));
    const pic = isEmptyPane
      ? svg(`mods/plus-pane/assets/${NEW_TAB_ICON}.svg`).size(13.5).flex_none().text_color(t.accent)
      : icon(p.program, 14, t.dim);
    const st = p.status;
    const pane = p.pane;
    const bottom = paneFrame(layout())?.header?.position === "bottom";
    const cwd = p.cwd || effectiveSpaceFolder(ownerSpace, panes()) || "";
    const machine = ownerSpace?.machine ?? null;

    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(7)
      .items_center()
      .bg(t.background)
      .when(bottom, (el) => el.border_t(1))
      .when(!bottom, (el) => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => {
        this.hovered = hovered;
        cx.notify();
      })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).tooltip(cwd).child(shortPath(cwd)))
      .when(st === "working", (el) =>
        el.child(svg("mods/plus-pane/assets/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)),
      )
      .when(st === "blocked", (el) =>
        el.child(
          div()
            .flex_none()
            .px(6)
            .h(18)
            .flex()
            .items_center()
            .rounded(5)
            .bg(withAlpha(t.blocked, "26"))
            .text_size(10.5)
            .font_semibold()
            .text_color(t.blocked)
            .child(tr("待确认", "Waiting")),
        ),
      )
      .when(st === "done", (el) => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered && isEmptyPane && (ownerSpace?.tabs?.length ?? 0) > 1, (el) =>
        el.child(this.btn(t, `ph-x-${pane}`, "close", tr("关闭标签页", "Close tab"), () => closePaneKeepSpace(pane))),
      )
      .when(this.hovered && !isEmptyPane, (el) =>
        el
          .when(Boolean(cwd) && !machine, (x) =>
            x.child(this.btn(t, `ph-exp-${pane}`, "folder-open", tr("在资源管理器打开目录", "Open folder in Explorer"), () => openInExplorer(cwd, machine))),
          )
          .child(this.btn(t, `ph-r-${pane}`, "split-right", tr("向右分屏", "Split right"), () => run("pane.split", { direction: "right", pane })))
          .child(this.btn(t, `ph-d-${pane}`, "split-down", tr("向下分屏", "Split down"), () => run("pane.split", { direction: "down", pane })))
          .child(this.btn(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", p.zoomed ? tr("还原分屏", "Unzoom pane") : tr("最大化分屏", "Zoom pane"), () => run("pane.zoom", { pane })))
          .child(
            this.btn(t, `ph-x-${pane}`, "close", tr("关闭分屏", "Close pane"), () => closePaneKeepSpace(pane)),
          ),
      );
  }
}
