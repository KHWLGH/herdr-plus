import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, spaces, panes, knownAgents, run, closeOverlay, props, window, keys, shared, setShared, checking } from "herdr";
import { effectiveSpaceFolder } from "./shared/utils.js";
import { tr } from "./shared/i18n.js";
import { launchPlannerTab } from "./shared/cli-collab.js";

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
    this.busy = false;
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

  row(id, icon, name, action, hint = "", enabled = true, { asyncAction = false } = {}) {
    const t = theme();
    return h_flex()
      .id(id)
      .w_full()
      .min_w(0)
      .h(30)
      .px(9)
      .gap(10)
      .rounded(7)
      .items_center()
      .flex_none()
      .cursor_pointer()
      .text_color(enabled ? t.foreground : t.dim)
      .when(enabled, (el) => el.hover((s) => s.bg(t.selected)))
      .on_click((_e, cx) => {
        if (!enabled) return;
        const overlayId = props()?.overlay;
        if (asyncAction) {
          if (this.busy) return;
          this.busy = true;
          cx.notify();
          cx.spawn(async () => {
            try {
              await action();
            } finally {
              if (overlayId) closeOverlay(overlayId);
            }
          });
          return;
        }
        if (overlayId) closeOverlay(overlayId);
        action();
      })
      .child(h_flex().w(14).h(14).flex_none().items_center().justify_center().child(icon))
      .child(div().flex_1().min_w(0).truncate().child(name))
      .when(Boolean(hint), (el) =>
        el.child(div().flex_none().whitespace_nowrap().text_size(11).text_color(t.dim).child(hint)),
      );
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
      .h(Math.min(500, 168 + Math.max(1, choices.length + (this.failed || this.agents.length === 0 ? 1 : 0)) * 30))
      .bg(t.popover)
      .p(5)
      .text_size(12.8)
      .id("plus-new-menu")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          closeOverlay(props().overlay);
          return;
        }
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        if (e.key === "h" || e.key === "H") {
          closeOverlay(props().overlay);
          run("mod.open", { name: "plus-sessions" });
          return;
        }
        if (e.key === "p" || e.key === "P") {
          if (this.busy) return;
          this.busy = true;
          const overlayId = props()?.overlay;
          cx.notify();
          cx.spawn(async () => {
            try {
              await launchPlannerTab({ spaceId: space?.id, folder, machine: space?.machine ?? null, installedAgents: installed });
            } finally {
              if (overlayId) closeOverlay(overlayId);
            }
          });
          return;
        }
        if (e.key === "s" || e.key === "S") {
          closeOverlay(props().overlay);
          run("mod.open", { name: "plus-subagents" });
          return;
        }
        const agent = /^[1-9]$/.test(e.key) ? installed[Number(e.key) - 1] : null;
        if (!agent) return;
        closeOverlay(props().overlay);
        run("tab.new", { name: agent.name, space: space?.id, ...(folder ? { folder } : {}), argv: agent.run });
      })
      .child(
        this.row(
          "terminal",
          svg("icons/shell.svg").size(14),
          tr("新建终端", "New Terminal"),
          () => run("tab.new", { space: space?.id, ...(folder ? { folder } : {}) }),
          shortcut("tab.new"),
        ),
      )
      .child(
        this.row(
          "sessions",
          svg("mods/plus-new-menu/assets/messages.svg").size(14).text_color(t.accent),
          tr("恢复历史对话…", "Resume Conversation…"),
          () => run("mod.open", { name: "plus-sessions" }),
          "H",
        ),
      )
      .child(
        this.row(
          "collab-planner",
          this.busy
            ? svg("mods/plus-new-menu/assets/spinner.svg").size(14).text_color(t.working).spin(900)
            : svg("mods/plus-new-menu/assets/play.svg").size(14).text_color(t.accent),
          this.busy ? tr("正在启动协同规划者…", "Launching Planner…") : tr("启动协同规划者", "Start Collab Planner"),
          () => launchPlannerTab({ spaceId: space?.id, folder, machine: space?.machine ?? null, installedAgents: installed }),
          "P",
          true,
          { asyncAction: true },
        ),
      )
      .child(
        this.row(
          "subagents",
          svg("mods/plus-new-menu/assets/layers.svg").size(14).text_color(t.muted),
          tr("子智能体与协同管理…", "Sub-agents & Collab Hub…"),
          () => run("mod.open", { name: "plus-subagents" }),
          "S",
        ),
      )
      .child(
        div()
          .px(9)
          .pt(7)
          .pb(4)
          .text_size(11)
          .text_color(t.dim)
          .child(tr("启动 Agent (按 1-9 快速启动)", "Start Agent (press 1-9)")),
      )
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
                a.installed ? (i < 9 ? String(i + 1) : "") : tr("未安装", "Not installed"),
                a.installed,
              ),
            ),
          )
          .when(this.failed || this.agents.length === 0, (el) =>
            el.child(
              div()
                .px(9)
                .py(6)
                .text_color(t.dim)
                .child(
                  this.failed
                    ? tr("无法检测已安装的 Agent", "Could not detect installed agents")
                    : tr("正在检测已安装的 Agent…", "Detecting installed agents…"),
                ),
            ),
          ),
      );
  }
}
