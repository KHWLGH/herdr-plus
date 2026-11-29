import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, spaces, panes, knownAgents, run, openOverlay, closeOverlay, props, window, keys, shared, setShared, checking } from "herdr";
import { effectiveSpaceFolder, openDiffTab } from "./shared/utils.js";

const KNOWN = "new-menu.agents";

function shortcut(name) {
  const k = keys().find((b) => b.section === "global" && b.action === name);
  if (!k?.keys.trim()) return "";
  const mac = window()?.platform === "macos";
  const names = mac ? { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", fn: "fn" } : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Super", fn: "Fn" };
  const alias = { secondary: mac ? "cmd" : "ctrl", super: "cmd", win: "cmd" };
  return k.keys
    .trim()
    .split(/\s+/)
    .map((stroke) => {
      const parts = stroke.split("-");
      let key = parts.pop();
      if (key === "") {
        key = "-";
        parts.pop();
      }
      const held = new Set(parts.map((m) => alias[m.toLowerCase()] ?? m.toLowerCase()));
      if (/^[A-Z]$/.test(key)) held.add("shift");
      const label = key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1).toLowerCase();
      return [...Object.keys(names).filter((m) => held.has(m)).map((m) => names[m]), label].join(mac ? "" : "+");
    })
    .join(" ");
}

export default class PlusNewMenu extends View {
  init(_props, cx) {
    const machine = spaces().find((s) => s.active)?.machine;
    const where = machine ?? "";
    this.agents = shared(KNOWN)?.[where] ?? [];
    this.failed = false;
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        this.agents = await knownAgents({ on: machine });
        setShared(KNOWN, { ...shared(KNOWN), [where]: this.agents });
      } catch {
        this.failed = true;
      }
      cx.notify();
    });
  }

  row(id, icon, name, action, hint = "", enabled = true) {
    const t = theme();
    return h_flex()
      .id(id)
      .h(30)
      .px(9)
      .gap(10)
      .rounded(7)
      .items_center()
      .flex_none()
      .cursor_pointer()
      .text_color(enabled ? t.foreground : t.dim)
      .when(enabled, (el) => el.hover((s) => s.bg(t.selected)))
      .on_click(() => {
        if (enabled) {
          closeOverlay(props().overlay);
          action();
        }
      })
      .child(icon)
      .child(div().flex_1().child(name))
      .child(div().text_size(11).text_color(t.dim).child(hint));
  }

  render() {
    const t = theme();
    const ps = panes();
    const space = spaces().find((s) => s.active);
    const folder = effectiveSpaceFolder(space, ps);
    const installed = this.agents.filter((a) => a.installed);
    const choices = this.failed ? installed : [...installed, ...this.agents.filter((a) => !a.installed).slice(0, 2)];

    return v_flex()
      .min_h(0)
      .w_full()
      .h(Math.min(490, 210 + Math.max(1, choices.length + (this.failed ? 1 : 0)) * 30))
      .bg(t.popover)
      .p(5)
      .text_size(12.8)
      .id("plus-new-menu")
      .track_focus(this.handle)
      .on_key_down((e) => {
        if (e.key === "escape") {
          closeOverlay(props().overlay);
          return;
        }
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        const agent = /^[1-9]$/.test(e.key) ? installed[Number(e.key) - 1] : null;
        if (!agent) return;
        closeOverlay(props().overlay);
        run("tab.new", { name: agent.name, space: space?.id, ...(folder ? { folder } : {}), argv: agent.run });
      })
      .child(
        this.row(
          "terminal",
          svg("icons/shell.svg").size(14),
          "Terminal",
          () => run("tab.new", { space: space?.id, ...(folder ? { folder } : {}) }),
          shortcut("tab.new"),
        ),
      )
      .child(div().px(9).pt(7).pb(4).text_size(11).text_color(t.dim).child("启动 Agent (按键 1-9 秒开)"))
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .children(
            choices.map((a, i) =>
              this.row(
                a.key,
                a.tint ? svg(a.icon).size(14).text_color(t.foreground) : image(a.icon).size(14),
                a.name,
                () => run("tab.new", { name: a.name, space: space?.id, ...(folder ? { folder } : {}), argv: a.run }),
                a.installed ? (i < 9 ? String(i + 1) : "") : "not installed",
                a.installed,
              ),
            ),
          )
          .when(this.failed || this.agents.length === 0, (el) =>
            el.child(div().px(9).py(6).text_color(t.dim).child(this.failed ? "Could not check installed agents" : "Checking installed agents…")),
          ),
      )
      .child(div().h(1).mx(4).my(5).bg(t.border))
      .child(
        this.row("diff-view", svg("mods/plus-new-menu/assets/git-branch.svg").size(14), "Git 视图 (变更与提交树)", () => openDiffTab(space?.id), "Ctrl+Shift+G"),
      )
      .child(
        this.row("space", svg("mods/plus-new-menu/assets/folder-plus.svg").size(14), "打开 / 新建工作区 (Space)…", () =>
          openOverlay({ mod: "plus-space-new", kind: "dialog", width: 620, height: 540 }),
        shortcut("space.new"),
        ),
      )
      .child(
        this.row(
          "worktree",
          svg("mods/plus-new-menu/assets/branch.svg").size(14),
          "New worktree…",
          () => openOverlay({ mod: "worktree", kind: "dialog", width: 460, height: 280, props: { space: space?.id, folder, action: "new" } }),
          "",
          Boolean(space),
        ),
      )
      .child(
        this.row(
          "worktree-open",
          svg("mods/plus-new-menu/assets/branch.svg").size(14),
          "Open worktree…",
          () => openOverlay({ mod: "worktree", kind: "dialog", width: 560, height: 480, props: { space: space?.id, folder, action: "open" } }),
          "",
          Boolean(space),
        ),
      );
  }
}
