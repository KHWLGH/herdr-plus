import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, openOverlay, panes } from "herdr";
import { effectiveSpaceFolder, openDiffTab, shortPath } from "./shared/utils.js";

export default class PlusStatus extends View {
  hint() {
    const mac = window()?.platform === "macos";
    const mod = {
      cmd: mac ? "⌘" : "Ctrl+",
      ctrl: mac ? "⌃" : "Ctrl+",
      shift: mac ? "⇧" : "Shift+",
      alt: mac ? "⌥" : "Alt+",
      option: mac ? "⌥" : "Alt+",
    };
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    return key ? `${key}  commands` : "commands";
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
    const pill = (id, icon, text, action) =>
      h_flex()
        .id(id)
        .px(6)
        .py(2)
        .gap(4)
        .items_center()
        .rounded(4)
        .cursor_pointer()
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(action)
        .child(svg(`mods/plus-status/assets/${icon}.svg`).size(12))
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
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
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
          .child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
          .when(needs > 0, (el) =>
            el.child(div().text_color(t.blocked).child(`· ${needs} needs you`)),
          ),
      )
      .child(div().flex_1())
      .child(
        pill("st-open-space", "folder-plus", "Open Space", () =>
          openOverlay({ mod: "plus-space-new", kind: "dialog", width: 620, height: 540 }),
        ),
      )
      .child(pill("st-diff", "git-branch", "Git", () => openDiffTab(space?.id)))
      .child(
        div()
          .id("palette")
          .text_color(t.dim)
          .cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .on_click(() => run("app.palette"))
          .child(this.hint()),
      );
  }
}
