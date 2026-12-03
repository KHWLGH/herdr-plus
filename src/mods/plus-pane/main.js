import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { panes, props, run, theme, layout, spaces } from "herdr";
import {
  closePaneKeepSpace,
  effectiveSpaceFolder,
  isWslMode,
  NEW_TAB_ICON,
  openInExplorer,
  programThemeInk,
  shortPath,
  withAlpha,
} from "./shared/utils.js";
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
    const pane = props()?.pane;
    const all = panes();
    const p = all.find((x) => x.pane === pane);
    if (!p) return div();

    const base = theme();
    const background = p.program_background;
    const t = background ? programThemeInk(base, background) : base;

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
    // Ignore bare terminal address like "t16" as a title
    const liveTitle = p.title && p.title !== p.terminal && !/^t\d+$/.test(p.title) ? p.title : null;
    const name = isEmptyPane
      ? tr("新标签页", "New Tab")
      : (p.name ||
        ((p.program?.agent || p.program?.shell) && p.program.name) ||
        modTitle ||
        liveTitle ||
        p.program?.name ||
        tr("终端", "Terminal"));
    const pic = isEmptyPane
      ? svg(`mods/plus-pane/assets/${NEW_TAB_ICON}.svg`).size(13.5).flex_none().text_color(t.accent)
      : icon(p.program, 14, p.focused ? t.foreground : t.dim);
    const st = p.status;
    const frame = paneFrame(layout());
    const bottom = frame?.header?.position === "bottom";
    const sheetHeader = Boolean(frame?.header?.program_background);
    const cwd = p.cwd || effectiveSpaceFolder(ownerSpace, all) || "";
    const machine = ownerSpace?.machine ?? null;
    const cwdLabel = p.branch ? `${shortPath(cwd)} · ${p.branch}` : shortPath(cwd);

    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(sheetHeader ? 14 : 10)
      .gap(8)
      .items_center()
      .when(!background, (el) => el.bg(t.background))
      .when(!sheetHeader && bottom, (el) => el.border_t(1).border_color(t.border))
      .when(!sheetHeader && !bottom, (el) => el.border_b(1).border_color(t.border))
      .text_size(12.5)
      .on_hover((hovered, cx) => {
        this.hovered = hovered;
        cx.notify();
      })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(div().flex_none().opacity(p.focused || background ? 1 : 0.65).child(pic)))
      .child(
        div()
          .flex_none()
          .truncate()
          .max_w(260)
          .font_medium()
          .text_color(p.focused ? t.foreground : t.muted)
          .child(name),
      )
      .when(Boolean(p.zoomed), (el) =>
        el.child(
          h_flex()
            .id(`ph-zoomed-${pane}`)
            .flex_none()
            .h(20)
            .px(7)
            .gap(5)
            .items_center()
            .rounded(6)
            .bg(withAlpha(t.accent, "24"))
            .text_size(11)
            .font_medium()
            .text_color(t.accent)
            .cursor_pointer()
            .hover((s) => s.bg(withAlpha(t.accent, "38")))
            .tooltip(tr("还原显示全部分屏", "Show all panes"))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              run("pane.zoom", { pane });
            })
            .child(svg("mods/plus-pane/assets/unzoom.svg").size(12))
            .child(tr(`已放大 · ${all.filter((o) => o.tab === p.tab).length} 分屏`, `Zoomed · ${all.filter((o) => o.tab === p.tab).length} panes`)),
        ),
      )
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).tooltip(cwd).child(cwdLabel))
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
      .when(Boolean(p.terminal) && p.scroll?.from_bottom > 0, (el) =>
        el.child(
          h_flex()
            .id(`ph-scroll-bottom-${pane}`)
            .flex_none()
            .h(18)
            .px(7)
            .items_center()
            .rounded_full()
            .bg(t.raised)
            .text_color(t.muted)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip(tr("跳回终端底部", "Jump to bottom"))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => {
              cx.stop_propagation();
              run("terminal.scroll", { to: "bottom", terminal: p.terminal });
            })
            .child("↓"),
        ),
      )
      .when(this.hovered && isEmptyPane && (ownerSpace?.tabs?.length ?? 0) > 1, (el) =>
        el.child(this.btn(t, `ph-x-${pane}`, "close", tr("关闭标签页", "Close tab"), () => closePaneKeepSpace(pane))),
      )
      .when(this.hovered && !isEmptyPane, (el) =>
        el
          .when(Boolean(cwd) && !machine && !isWslMode(), (x) =>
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
