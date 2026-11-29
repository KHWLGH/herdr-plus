import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, panes, nextCommand, checking } from "herdr";
import { effectiveSpaceFolder, shortPath } from "./shared/utils.js";
import { setLang, toggleLang, tr } from "./shared/i18n.js";

export default class PlusStatus extends View {
  init(_props, cx) {
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "lang-en") setLang("en");
        else if (cmd === "lang-zh") setLang("zh");
        else if (cmd === "lang-toggle") toggleLang();
        cx.notify();
      }
    });
  }

  hint() {
    const mac = window()?.platform === "macos";
    const mod = {
      cmd: mac ? "⌘" : "Ctrl+",
      ctrl: mac ? "⌃" : "Ctrl+",
      shift: mac ? "⇧" : "Shift+",
      alt: mac ? "⌥" : "Alt+",
      option: mac ? "⌥" : "Alt+",
    };
    const b = keys().find(
      (k) => k.section === "global" && (k.action === "mod.open:plus-palette" || k.action === "app.palette"),
    );
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    const title = tr("命令面板", "Command Palette");
    return key ? `${key}  ${title}` : title;
  }

  render() {
    const t = theme();
    const space = spaces().find((s) => s.active);
    const ps = panes();
    const folder = effectiveSpaceFolder(space, ps);
    const list = agents();
    const needs = list.filter((a) => a.status === "blocked").length;
    const label = (icon, text) =>
      h_flex()
        .gap(5)
        .items_center()
        .child(svg(`mods/plus-status/assets/${icon}.svg`).size(12.5))
        .child(text);

    return h_flex()
      .size_full()
      .px(12)
      .gap(14)
      .items_center()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(11.5)
      .text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? tr("本机", "Local")))
      .when(Boolean(space?.branch), (el) => el.child(label("branch", space.branch)))
      .when(Boolean(folder), (el) =>
        el.child(
          div()
            .max_w(260)
            .truncate()
            .text_color(t.dim)
            .tooltip(folder)
            .child(shortPath(folder)),
        ),
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(div().size(6).rounded(3).bg(needs > 0 ? t.blocked : t.dim))
          .child(tr(`${list.length} 个智能体`, `${list.length} ${list.length === 1 ? "agent" : "agents"}`))
          .when(needs > 0, (el) =>
            el.child(div().text_color(t.blocked).child(tr(`· ${needs} 待确认`, `· ${needs} waiting`))),
          ),
      )
      .child(div().flex_1())
      .child(
        div()
          .id("palette")
          .text_color(t.dim)
          .cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .on_click(() => run("mod.open", { name: "plus-palette" }))
          .child(this.hint()),
      );
  }
}
