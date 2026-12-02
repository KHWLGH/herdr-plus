import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, run, props, window, shared, setShared, updates, layout } from "herdr";
import { findLayoutNode, withAlpha } from "./shared/utils.js";
import { tr } from "./shared/i18n.js";

const narrow = () => (findLayoutNode(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

function toggleSidebar() {
  const width = findLayoutNode(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", {
    id: "sidebar",
    px: narrow() ? (shared("sidebar.width") ?? 272) : window()?.platform === "macos" ? 76 : 44,
  });
}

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
      .rounded(6)
      .text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(action)
      .child(label);
  }

  render() {
    const t = theme();
    const collapsed = narrow();
    if (props()?.footer) {
      const row = (id, icon, label, dim, action) =>
        h_flex()
          .id(id)
          .h(28)
          .px(8)
          .gap(9)
          .items_center()
          .rounded(8)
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
    return h_flex()
      .size_full()
      .bg(t.chrome)
      .pl(collapsed ? 6 : 14)
      .pr(10)
      .gap(4)
      .items_center()
      .text_size(13.5)
      .when(w?.platform === "macos" && !w?.fullscreen && !collapsed, (el) => el.pl(76))
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .flex_1()
            .gap(7)
            .items_center()
            .child(image("frame/welcome/herdr.png").size(20).rounded(5))
            .child(div().font_semibold().text_color(t.foreground).child("Herdr"))
            .child(
              div()
                .px(5)
                .py(1)
                .rounded(4)
                .bg(withAlpha(t.accent, "22"))
                .text_size(10)
                .font_semibold()
                .text_color(t.accent)
                .child("PLUS"),
            ),
        ),
      )
      .when(!collapsed, (el) =>
        el
          .child(
            this.button(
              "sessions-hub",
              svg("mods/plus-chrome/assets/messages.svg").size(14.5),
              () => run("mod.open", { name: "plus-sessions" }),
              tr("多智能体对话管理 (Ctrl+Shift+H)", "Agent Conversations (Ctrl+Shift+H)"),
            ),
          )
          .child(
            this.button(
              "search",
              svg("mods/plus-chrome/assets/search.svg").size(15),
              () => run("mod.open", { name: "plus-picker" }),
              tr("快速跳转 (Ctrl+Shift+K)", "Quick Jump (Ctrl+Shift+K)"),
            ),
          ),
      )
      .when(!(collapsed && w?.platform === "macos"), (el) =>
        el.child(
          this.button(
            "sidebar-toggle",
            svg("mods/plus-chrome/assets/sidebar.svg").size(15),
            toggleSidebar,
            tr("折叠/展开侧栏 (Ctrl+Shift+B)", "Toggle Sidebar (Ctrl+Shift+B)"),
          ),
        ),
      );
  }
}
