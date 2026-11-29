import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, theme, setShared } from "herdr";
import { tr } from "./shared/i18n.js";

export default class PlusConfirm extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  yes() {
    const p = props() ?? {};
    closeOverlay(p.overlay);
    if (p.command?.name) {
      run(p.command.name, p.command.args ?? {});
    } else if (p.sharedAction?.key) {
      setShared(p.sharedAction.key, p.sharedAction.value);
    }
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const button = (id, label, bg, fg, onClick) =>
      h_flex()
        .id(id)
        .h(32)
        .px(14)
        .items_center()
        .rounded(8)
        .border_1()
        .border_color(id === "no" ? t.input : bg)
        .bg(bg)
        .text_color(fg)
        .cursor_pointer()
        .hover((s) => s.opacity(0.88))
        .on_click(onClick)
        .child(label);

    return v_flex()
      .id("plus-confirm")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") this.yes();
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.stop_propagation();
      })
      .size_full()
      .min_h(0)
      .p(18)
      .gap(12)
      .rounded(10)
      .bg(t.popover)
      .text_size(13)
      .child(
        h_flex()
          .items_center()
          .child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(p.title ?? tr("确认操作", "Confirm Action")))
          .child(div().text_size(11).text_color(t.dim).child("Esc")),
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .text_color(t.muted)
          .line_height("20px")
          .child(p.detail ?? ""),
      )
      .child(
        h_flex()
          .justify_end()
          .gap(8)
          .text_size(12.5)
          .child(button("no", tr("取消", "Cancel"), t.raised, t.foreground, () => closeOverlay(props().overlay)))
          .child(button("yes", p.confirmText ?? tr("确认", "Confirm"), t.solid, t.solid_foreground, () => this.yes())),
      );
  }
}
