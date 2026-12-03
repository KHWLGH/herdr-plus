import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, props, window, updates, layout } from "herdr";
import {
  DEFAULT_SIDEBAR_WIDTH,
  findLayoutNode,
  rememberSidebarWidth,
  sidebarButtonMode,
  sidebarExpanded,
  toggleSidebarSheet,
  withAlpha,
} from "./shared/utils.js";
import { tr } from "./shared/i18n.js";

export default class PlusChrome extends View {
  button(id, label, action, tip = null) {
    const t = theme();
    return div()
      .id(id)
      .size(26)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(7)
      .text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(action)
      .child(label);
  }

  render() {
    const t = theme();
    const root = layout();
    const sidebar = findLayoutNode(root, "sidebar");
    const width = sidebar?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const collapsed = !sidebarExpanded(width);
    if (!props()?.footer) rememberSidebarWidth(root, sidebar);

    if (props()?.footer) {
      const row = (id, icon, label, dim, action) =>
        h_flex()
          .id(id)
          .h(28)
          .px(8)
          .gap(9)
          .items_center()
          .rounded(7)
          .when(collapsed, (el) => el.relative().w(32).px(0).justify_center().tooltip(label))
          .text_color(dim ? t.dim : t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .cursor_pointer()
          .on_click(action)
          .child(svg(`mods/plus-chrome/assets/${icon}.svg`).size(14))
          .when(!collapsed, (el) => el.child(label));
      const ready = div().size(6).rounded_full().bg(t.accent);
      return v_flex()
        .size_full()
        .bg(t.chrome)
        .border_t(1)
        .border_color(t.border)
        .px(8)
        .pt(4)
        .pb(8)
        .text_size(13)
        .when(collapsed, (el) => el.px(0).items_center())
        .child(
          row("settings", "settings", tr("设置", "Settings"), false, () => run("mod.open", { name: "plus-settings" })).when(
            Boolean(updates().app.ready),
            (el) => el.child(collapsed ? ready.absolute().top(5).right(6) : ready),
          ),
        )
        .child(
          row("machine", "network", tr("我的设备群 / 远程主机", "My Herd & Machines"), true, () =>
            run("mod.open", { name: "plus-machine-add" }),
          ),
        );
    }

    const w = window();
    const hasLights = w?.platform === "macos" && !w?.fullscreen;
    const toggleTip = collapsed
      ? tr("展开侧栏 (Ctrl+Shift+B)", "Expand Sidebar (Ctrl+Shift+B)")
      : sidebarButtonMode() === "hide"
        ? tr("隐藏侧栏 (Ctrl+Shift+B)", "Hide Sidebar (Ctrl+Shift+B)")
        : tr("折叠侧栏 (Ctrl+Shift+B)", "Fold Sidebar (Ctrl+Shift+B)");

    if (collapsed) {
      const rail = h_flex().size_full().bg(t.chrome).justify_center();
      return hasLights && w?.titlebar === "none"
        ? rail
        : rail
            .pt(11)
            .items_center()
            .child(
              this.button(
                "sidebar-toggle",
                svg("mods/plus-chrome/assets/sidebar.svg").size(15),
                toggleSidebarSheet,
                toggleTip,
              ),
            );
    }

    return h_flex()
      .size_full()
      .bg(t.chrome)
      .pt(11)
      .pl(hasLights ? 76 : 12)
      .pr(8)
      .gap(4)
      .items_center()
      .text_size(13.5)
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(7)
          .items_center()
          .child(image("frame/welcome/herdr.png").size(18).rounded(5).flex_none())
          .child(div().font_semibold().text_color(t.foreground).truncate().child("Herdr"))
          .child(
            div()
              .flex_none()
              .px(5)
              .py(1)
              .rounded(4)
              .bg(withAlpha(t.accent, "22"))
              .text_size(10)
              .font_semibold()
              .text_color(t.accent)
              .child("PLUS"),
          ),
      )
      .child(
        this.button(
          "search",
          svg("mods/plus-chrome/assets/search.svg").size(15),
          () => run("mod.open", { name: "plus-picker" }),
          tr("快速跳转 (Ctrl+Shift+K)", "Quick Jump (Ctrl+Shift+K)"),
        ),
      )
      .child(
        this.button(
          "sidebar-toggle",
          svg("mods/plus-chrome/assets/sidebar.svg").size(15),
          toggleSidebarSheet,
          toggleTip,
        ),
      );
  }
}
