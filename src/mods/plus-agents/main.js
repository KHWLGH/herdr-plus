import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, layout, checking } from "herdr";
import { findLayoutNode, openSubagentPeek, safeLayoutOptions, toggleSidebarSheet, withAlpha } from "./shared/utils.js";
import { tr } from "./shared/i18n.js";
import { isWindowVisible } from "./shared/perf-guard.js";

const narrow = () => (findLayoutNode(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

const clean = (s) =>
  (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}

const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const kidStatus = (k, listed) => {
  if (listed.has(k.address)) return listed.get(k.address);
  const s = k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
const SORTS = [
  { id: "priority", zh: "按状态优先级", en: "By status priority", icon: "clock" },
  { id: "grouped", zh: "按工作区分组", en: "Group by workspace", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = {
  4: { zh: "待确认", en: "Waiting" },
  3: { zh: "已完成", en: "Done" },
  2: { zh: "运行中", en: "Working" },
  1: { zh: "空闲", en: "Idle" },
};
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return tr("<1分", "<1m");
  if (m < 60) return tr(`${m}分`, `${m}m`);
  const h = Math.floor(m / 60);
  return h < 24 ? tr(`${h}小时`, `${h}h`) : tr(`${Math.floor(h / 24)}天`, `${Math.floor(h / 24)}d`);
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function helperChoices() {
  try {
    const choices = JSON.parse(localStorage.getItem("helpers.folded") ?? "{}");
    return choices && typeof choices === "object" && !Array.isArray(choices) ? choices : {};
  } catch { return {}; }
}

function saveHelperChoices(choices) {
  if (!checking()) localStorage.setItem("helpers.folded", JSON.stringify(choices));
}

export default class PlusAgents extends View {
  init(_props, cx) {
    this.folded = new Set();
    this.changed = {};
    this.pendingPins = [];
    this.migratingPins = new Set();
    this.lastAgentOrderKey = null;
    if (props()?.sortMenu) return;
    this.idleOpen = localStorage.getItem("idle.open") === "true";
    try { this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}"); } catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    try { this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]"); } catch { this.pendingPins = []; }
    if (!Array.isArray(this.pendingPins)) this.pendingPins = [];
    if (checking()) return;
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    cx.timer.every(30000, (cx) => {
      if (isWindowVisible() && agents().length) cx.notify();
    });
  }

  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    const choices = helperChoices();
    if (checking()) return choices;
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) {
      if (!listed.has(k) && now - c.at > 30 * 86400000) {
        delete this.changed[k];
        dirty = true;
      }
    }
    if (dirty) localStorage.setItem("changed", JSON.stringify(this.changed));
    const stale = Object.keys(choices).filter((address) => !listed.has(address) && !Object.hasOwn(this.changed, address));
    if (stale.length) {
      for (const address of stale) delete choices[address];
      saveHelperChoices(choices);
    }
    return choices;
  }

  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) { return a.since ?? this.changed[a.address]?.at ?? 0; }
  rank(a) { return RANK[a.status] ?? 0; }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child(tr("智能体排序", "Sort Agents")))
      .children(
        SORTS.map((s) =>
          h_flex()
            .id(`sort-${s.id}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .text_color(t.foreground)
            .hover((el) => el.bg(t.hover))
            .on_click(() => {
              setShared("agents.sort", s.id);
              closeOverlay(props().overlay);
            })
            .child(svg(`mods/plus-agents/assets/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().child(tr(s.zh, s.en)))
            .when(s.id === on, (el) => el.child(svg("mods/plus-agents/assets/check.svg").size(14).flex_none().text_color(t.foreground))),
        ),
      );
  }

  peek(addr) { openSubagentPeek(addr); }

  tree(childrenByParent, addr, lead = [], seen = new Set(), rows = []) {
    seen.add(addr);
    const kids = (childrenByParent.get(addr) ?? []).filter((k) => !seen.has(k.address));
    kids.forEach((k, i) => {
      if (seen.has(k.address)) return;
      const last = i === kids.length - 1;
      rows.push({ t: k, lines: [...lead, last ? "└" : "├"] });
      this.tree(childrenByParent, k.address, [...lead, last ? "" : "│"], seen, rows);
    });
    return rows;
  }

  subRow(t, s, shown, compact) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((x) => x.bg(t.hover))
      .on_click(() => (this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : this.peek(k.address)))
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({
          mod: "plus-menu",
          kind: "popup",
          width: 240,
          height: 300,
          props: {
            tab: "subagent",
            target: {
              terminal: k.address,
              parent: k.parent ?? null,
              hasPane: this.listed.has(k.address),
              status: st,
            },
          },
        });
      })
      .children(
        s.lines.map((l) =>
          div()
            .self_start()
            .mt(-4)
            .w(9)
            .h(17)
            .mr(4)
            .flex_none()
            .when(Boolean(l), (el) => el.border_l(1.5).border_color(t.input))
            .when(l === "└" || l === "├", (el) => el.border_b(1.5).rounded_bl(6)),
        ),
      )
      .when(Boolean(pic), (el) => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(this.status(t, { status: st }, compact));
  }

  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return svg("mods/plus-agents/assets/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) {
      return div().size(14).flex_none().rounded(4).bg(withAlpha(t.blocked, "26")).text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    }
    if (a.status === "blocked") {
      return div().flex_none().px(6).h(18).rounded(5).bg(withAlpha(t.blocked, "26")).text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child(tr("待确认", "Waiting"));
    }
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : withAlpha(t.dim, "00"));
  }

  render() {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    const collapsed = narrow();
    const sort = sortOf();
    const allAgentsRaw = agents();
    let list = allAgentsRaw;
    this.listed = new Map(allAgentsRaw.map((a) => [a.address, a.status]));
    const all = terminals();
    if (!checking()) this.migratePins(all);
    const shown = focused()?.agent;
    const now = Date.now();
    const choices = this.track(allAgentsRaw, now);
    const childrenByParent = new Map();
    const liveByAddr = new Map();
    for (const terminal of all) {
      if (terminal.state !== "live") continue;
      liveByAddr.set(terminal.address, terminal);
      if (!terminal.parent) continue;
      if (!childrenByParent.has(terminal.parent)) childrenByParent.set(terminal.parent, []);
      childrenByParent.get(terminal.parent).push(terminal);
    }

    const treeByAddr = new Map();
    if (!collapsed) {
      const nested = new Set();
      const pending = list.map((a) => a.address);
      while (pending.length) {
        for (const child of childrenByParent.get(pending.pop()) ?? []) {
          if (nested.has(child.address)) continue;
          nested.add(child.address);
          pending.push(child.address);
        }
      }
      const roots = list.filter((a) => a.pinned || !nested.has(a.address));
      const covered = new Set();
      const addTree = (agent) => {
        const rows = this.tree(childrenByParent, agent.address);
        treeByAddr.set(agent.address, rows);
        covered.add(agent.address);
        for (const { t } of rows) covered.add(t.address);
      };
      roots.forEach(addTree);
      // A parent cycle can leave a group with no root. Keep that group reachable.
      for (const agent of list) {
        if (covered.has(agent.address)) continue;
        roots.push(agent);
        addTree(agent);
      }
      list = roots;
    }
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    const byPriority = sort.id === "priority";
    const needs = byPriority ? 0 : allAgentsRaw.filter((a) => a.status === "blocked").length;
    const descendantRank = new Map();
    for (const terminal of liveByAddr.values()) {
      const status = kidStatus(terminal, this.listed);
      const rank = RANK[status === "done" ? "idle" : status] ?? 0;
      let parent = terminal.parent;
      // Each ancestor's rank can increase only four times, including in a cycle.
      while (parent && rank > (descendantRank.get(parent) ?? 0)) {
        descendantRank.set(parent, rank);
        parent = liveByAddr.get(parent)?.parent;
      }
    }
    const rankOf = (a) => Math.max(this.rank(a), descendantRank.get(a.address) ?? 0);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    const addresses = list.map((a) => a.address);
    const orderKey = addresses.join("\0");
    if (orderKey !== this.lastAgentOrderKey) {
      setAgentOrder(addresses);
      this.lastAgentOrderKey = orderKey;
    }

    const leads = leadPanes(panes());
    const tabs = new Map(spaces().flatMap((s) => s.tabs).map((tab) => [tab.id, tab]));
    const labels = new Map(list.map((a) => {
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      return [a.address, tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "")];
    }));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map((a) => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const helpersFoldedByDefault = safeLayoutOptions().helpers === "folded";
    const toggleHelpers = (address) => (_e, cx) => {
      cx.stop_propagation();
      const current = helperChoices();
      saveHelperChoices({ ...current, [address]: !(current[address] ?? helpersFoldedByDefault) });
      cx.notify();
    };

    const fold = (a, subs, isFolded, forced) => {
      const top = subs.reduce((m, { t: kid }) => {
        const status = kidStatus(kid, this.listed);
        return (RANK[status] ?? 0) > (RANK[m] ?? 0) ? status : m;
      }, null);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .flex_none()
        .items_center()
        .rounded(4)
        .text_size(11)
        .text_color(isFolded ? (t[top] ?? t.dim) : t.dim)
        .when(!forced, (el) => el.cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip(isFolded ? tr("显示子智能体", "Show helpers") : tr("隐藏子智能体", "Hide helpers"))
          .on_click(toggleHelpers(a.address)))
        .child(svg(`mods/plus-agents/assets/chevron-${isFolded ? "right" : "down"}.svg`).size(11).flex_none())
        .when(isFolded, (el) => el.child(String(subs.length)));
    };

    const row = (a, i, subs, isFolded, forced) => {
      const pic = icon(a.program, collapsed ? 15 : 16, t.foreground);
      const more = detail.get(a.address);
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .mx(6)
          .px(2)
          .rounded(6)
          .flex_none()
          .items_center()
          .gap(4)
          .when(a.focused, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .tooltip(`${a.space_name} · ${a.tab_name}`)
          .on_click(() => run("pane.focus", { pane: a.pane }))
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          const termObj = all.find((x) => x.address === a.address);
          openOverlay({
            mod: "plus-menu",
            kind: "popup",
            width: 240,
            height: 300,
            props: {
              tab: "subagent",
              target: {
                terminal: a.address,
                parent: termObj?.parent ?? null,
                hasPane: true,
                pane: a.pane,
                status: a.status,
              },
            },
          });
        })
          .child(h_flex().flex_1().min_w(0).justify_end()
            .child(pic ?? div().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1))))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true)));
      }
      const when = this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? tr("取消置顶", "Unpin") : tr("置顶", "Pin"))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/plus-agents/assets/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      const full = byPriority || isPinned;
      const name = full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      return h_flex()
        .id(`ag-${a.address}`)
        .px(8)
        .h(30)
        .flex_none()
        .rounded(8)
        .items_center()
        .gap(9)
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          const termObj = all.find((x) => x.address === a.address);
          openOverlay({
            mod: "plus-menu",
            kind: "popup",
            width: 240,
            height: 300,
            props: {
              tab: "subagent",
              target: {
                terminal: a.address,
                parent: termObj?.parent ?? null,
                hasPane: true,
                pane: a.pane,
                status: a.status,
              },
            },
          });
        })
        .when(Boolean(pic), (el) =>
          el.child(
            div()
              .id(`agent-fold-${a.address}`)
              .flex_none()
              .when(subs.length > 0 && !forced, (el) => el.on_click(toggleHelpers(a.address)))
              .child(pic),
          ),
        )
        .child(
          h_flex()
            .flex_1()
            .min_w(0)
            .gap(5)
            .items_center()
            .child(div().min_w(0).max_w(full && more ? 120 : 200).truncate().text_color(idle ? t.muted : t.foreground).child(name))
            .when(full && Boolean(more), (el) => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`\u00b7 ${more}`))),
        )
        .when(Boolean(machine), (el) => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(subs.length > 0, (el) => el.child(fold(a, subs, isFolded, forced)))
        .when(this.hovered === a.address, (el) => el.child(pin))
        .when(this.hovered !== a.address && Boolean(when), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
        .child(this.status(t, a, byPriority && !isPinned));
    };

    const withKids = (a, i) => {
      const subs = treeByAddr.get(a.address) ?? [];
      const forced = subs.some((s) => kidStatus(s.t, this.listed) === "blocked");
      const isFolded = (choices[a.address] ?? helpersFoldedByDefault) && !forced;
      const r = row(a, i, subs, isFolded, forced);
      if (isFolded) return [r];
      return [r, ...subs.map((s) => this.subRow(t, s, shown, byPriority))];
    };

    const groups = pinned.length ? [{ id: "pinned", label: tr("已置顶", "Pinned"), status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? (SECTION[r] ? tr(SECTION[r].zh, SECTION[r].en) : "") : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }

    const groupsWithRows = (g) => {
      const idle = g.id === "sec-1";
      const open = idle ? this.idleOpen : !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      const header = h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          if (idle) {
            this.idleOpen = !open;
            if (!checking()) localStorage.setItem("idle.open", String(this.idleOpen));
          } else if (open) this.folded.add(g.id);
          else this.folded.delete(g.id);
          cx.notify();
        })
        .child(div().truncate().text_color(t[g.status] ?? t.dim).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open && !byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
        .when(idle || !open, (el) =>
          el.child(svg(`mods/plus-agents/assets/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none().text_color(t.dim)),
        );
      return [header, ...(open ? g.members.flatMap(withKids) : [])];
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap(groupsWithRows);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(16)
            .h(36)
            .flex_none()
            .items_center()
            .justify_between()
            .child(h_flex().gap(6).items_center().text_size(11.5).font_medium().text_color(t.dim)
              .child(tr("智能体", "Agents"))
              .when(allAgentsRaw.length > 0, (title) => title.child(div().opacity(0.8).child(String(allAgentsRaw.length))))
              .when(needs > 0, (title) => title.child(div().text_color(t.blocked).child(`${needs} ${tr("待确认", needs === 1 ? "needs you" : "need you")}`))))
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .cursor_pointer()
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "plus-agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
                .tooltip(tr(`智能体排序：${sort.zh}`, `Sort agents: ${sort.en}`))
                .child(svg(`mods/plus-agents/assets/${sort.icon}.svg`).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(14).py(6).text_size(12).text_color(t.dim).child(tr("暂无运行中的智能体", "No running agents"))),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .cursor_pointer()
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebarSheet)
                .child("»"),
            ),
        ),
      );
  }
}
