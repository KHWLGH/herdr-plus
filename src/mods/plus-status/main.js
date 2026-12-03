import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, agents, theme, run, window, keys, panes, shared, setShared, nextCommand, checking } from "herdr";
import { effectiveSpaceFolder, shortPath, withAlpha } from "./shared/utils.js";
import { setLang, toggleLang, tr } from "./shared/i18n.js";
import { getHerdStatus } from "./shared/herd-client.js";

export default class PlusStatus extends View {
  init(_props, cx) {
    this.herd = shared("plus.herd.summary") ?? null;
    this.polling = false;
    this.lastPollAt = 0;
    if (checking()) return;

    cx.spawn(async (cx) => {
      await this.pollHerd(cx);
    });

    cx.timer.every(5000, (cx) => {
      if (window()?.visible === false) return;
      const now = Date.now();
      // Poll faster (5s) when joined to a Herd, gently (20s) when not joined
      const minGap = this.herd?.joined ? 4800 : 19500;
      if (now - this.lastPollAt < minGap) return;
      this.pollHerd(cx);
    });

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

  async pollHerd(cx) {
    if (this.polling) return;
    this.polling = true;
    this.lastPollAt = Date.now();
    try {
      const st = await getHerdStatus();
      const peers = st?.peers ?? [];
      const mounted = peers.filter((p) => p.state === "MOUNTED");
      const degraded = peers.filter((p) => p.state === "DEGRADED");

      // Pick representative link badge (active space's machine if in Herd, else best online peer)
      const byAlias = {};
      for (const p of peers) {
        if (p.alias) {
          byAlias[p.alias] = {
            state: p.state,
            mode: p.link_mode || "",
            lat: p.lat_ms ? Math.round(p.lat_ms) : 0,
            vip: p.vip,
          };
        }
      }
      const nextSummary = {
        joined: Boolean(st?.herd_joined),
        running: Boolean(st?.daemon_running),
        alias: st?.alias || "",
        vip: st?.vip || "",
        onlineCount: mounted.length,
        degradedCount: degraded.length,
        totalPeers: peers.filter((p) => p.state !== "REVOKED").length,
        byAlias,
      };
      const prevJson = JSON.stringify(this.herd);
      const nextJson = JSON.stringify(nextSummary);
      this.herd = nextSummary;
      if (prevJson !== nextJson) {
        setShared("plus.herd.summary", nextSummary);
      }
      cx.notify();
    } catch {
    } finally {
      this.polling = false;
    }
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

  renderHerdBadge(t, activeMachine) {
    const h = this.herd ?? shared("plus.herd.summary");
    if (!h?.joined) return null;

    const activePeer = activeMachine ? h.byAlias?.[activeMachine] : null;
    let badgeText = "";
    let tone = t.muted;

    if (!h.running) {
      badgeText = tr("Herd 未运行", "Herd Stopped");
      tone = t.dim;
    } else if (activePeer) {
      const rtt = activePeer.lat > 0 ? ` ${activePeer.lat}ms` : "";
      if (activePeer.state === "DEGRADED") {
        badgeText = tr("链路重连中…", "Reconnecting…");
        tone = t.blocked;
      } else if (activePeer.mode) {
        badgeText = `${activePeer.mode}${rtt}`;
        tone = activePeer.mode === "LAN" ? t.ansi2 : activePeer.mode === "Relay" ? t.ansi3 : t.accent;
      } else {
        badgeText = `Herd · ${activePeer.vip}`;
        tone = t.ansi2;
      }
    } else if (h.onlineCount > 0) {
      const sample = Object.values(h.byAlias ?? {}).find((x) => x.state === "MOUNTED");
      const linkPart = sample?.mode ? ` · ${sample.mode}${sample.lat > 0 ? ` ${sample.lat}ms` : ""}` : "";
      badgeText = tr(`Herd · ${h.onlineCount} 在线${linkPart}`, `Herd · ${h.onlineCount} online${linkPart}`);
      tone = t.ansi2;
    } else if (h.degradedCount > 0) {
      badgeText = tr("Herd · 重连中", "Herd · Reconnecting");
      tone = t.blocked;
    } else {
      badgeText = `Herd · ${h.vip || tr("待机", "Standby")}`;
      tone = t.muted;
    }

    return h_flex()
      .id("status-herd-pill")
      .px(6)
      .h(20)
      .gap(4)
      .items_center()
      .rounded(5)
      .bg(withAlpha(tone, "18"))
      .text_size(11)
      .text_color(tone)
      .cursor_pointer()
      .tooltip(tr("打开我的设备群（One-Herd 拓扑与配对）", "Open My Herd mesh topology & pairing"))
      .hover((s) => s.bg(withAlpha(tone, "2b")))
      .on_click(() => run("mod.open", { name: "plus-machine-add" }))
      .child(svg("mods/plus-status/assets/network.svg").size(11.5))
      .child(badgeText);
  }

  render() {
    const t = theme();
    const space = spaces().find((s) => s.active);
    const ps = panes();
    const folder = effectiveSpaceFolder(space, ps);
    const list = agents();
    const needs = list.filter((a) => a.status === "blocked").length;
    const herdPill = this.renderHerdBadge(t, space?.machine ?? null);

    const label = (icon, text) =>
      h_flex()
        .gap(5)
        .items_center()
        .child(svg(`mods/plus-status/assets/${icon}.svg`).size(12.5))
        .child(text);

    return h_flex()
      .size_full()
      .px(12)
      .gap(12)
      .items_center()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(11.5)
      .text_color(t.muted)
      .child(
        h_flex()
          .id("status-machine")
          .gap(5)
          .items_center()
          .cursor_pointer()
          .hover((s) => s.text_color(t.foreground))
          .on_click(() => run("mod.open", { name: "plus-machine-add" }))
          .child(svg(`mods/plus-status/assets/${space?.machine ? "server" : "monitor"}.svg`).size(12.5))
          .child(space?.machine ?? tr("本机", "Local")),
      )
      .when(Boolean(herdPill), (el) => el.child(herdPill))
      .when(Boolean(space?.branch), (el) => el.child(label("branch", space.branch)))
      .when(Boolean(folder), (el) =>
        el.child(
          div()
            .max_w(240)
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
        h_flex()
          .id("status-subagents")
          .gap(4)
          .items_center()
          .text_color(t.dim)
          .cursor_pointer()
          .tooltip(tr("子智能体与 CLI 协同管理 (Ctrl+Shift+A)", "Sub-agents & CLI Collab (Ctrl+Shift+A)"))
          .hover((s) => s.text_color(t.foreground))
          .on_click(() => run("mod.open", { name: "plus-subagents" }))
          .child(svg("mods/plus-status/assets/layers.svg").size(12))
          .child(tr("协同", "Sub-agents")),
      )
      .child(
        h_flex()
          .id("status-sessions")
          .gap(4)
          .items_center()
          .text_color(t.dim)
          .cursor_pointer()
          .tooltip(tr("多智能体对话管理 (Ctrl+Shift+H)", "Agent Conversations (Ctrl+Shift+H)"))
          .hover((s) => s.text_color(t.foreground))
          .on_click(() => run("mod.open", { name: "plus-sessions" }))
          .child(svg("mods/plus-status/assets/messages.svg").size(12))
          .child(tr("对话管理", "Sessions")),
      )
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
