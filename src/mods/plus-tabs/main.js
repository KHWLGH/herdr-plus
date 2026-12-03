import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { agents, spaces, panes, terminals, run, openOverlay, theme, window, shared, setShared, layout, settings, nextCommand, notify, checking } from "herdr";
import {
  closePaneKeepSpace,
  closeTabKeepSpace,
  findLayoutNode,
  isEmptyModTab,
  NEW_TAB_ICON,
  openDiffTab,
  openSessionsTab,
  openSubagentsTab,
  processPendingNewTabSpaces,
  syncActiveDisplayTheme,
  withAlpha,
} from "./shared/utils.js";
import {
  COLLAB_BLOCKED_NOTIFIED_KEY,
  ensureCollabSkillsUpToDate,
  isAutoPlannerReviewEnabled,
  reviewBlockedSubagentInstant,
} from "./shared/cli-collab.js";
import { tr } from "./shared/i18n.js";

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

function label(tab, lead) {
  if (lead?.mod === "plus-empty") return tr("新标签页", "New Tab");
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? tr("终端", "Terminal");
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

export default class PlusTabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.middlePressed = null;
    this.hoveredTab = null;
    this.scroll = ScrollHandle.new();
    this.lastForceCloseAt = shared("plus.tabs.forceClose")?.at ?? 0;
    this.handledPendingNewTabTokens = new Set();
    this.blockedSince = new Map();
    this.notifyingBlocked = new Set();
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    if (checking()) return;
    syncActiveDisplayTheme(theme());
    cx.spawn(async () => {
      await ensureCollabSkillsUpToDate();
    });
    cx.timer.every(2000, (cx) => this.checkBlockedSubagents(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "close-tab") {
          const sp = spaces().find((s) => s.active);
          const activeTab = sp?.tabs?.find((tb) => tb.active);
          closeTabKeepSpace(activeTab?.id ?? null);
        } else if (cmd === "close-pane") {
          closePaneKeepSpace(null);
        }
        cx.notify();
      }
    });
  }

  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe;
    const now = Date.now();
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id;
      this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null;
        const want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  checkBlockedSubagents(cx) {
    if (checking()) return;
    if (!isAutoPlannerReviewEnabled()) {
      this.blockedSince.clear();
      return;
    }
    const allTerms = terminals();
    const allAgents = agents();
    const liveSet = new Set(allTerms.filter((t) => t.state === "live").map((t) => t.address));
    const statusByAddr = new Map(allAgents.map((a) => [a.address, a.status]));
    const now = Date.now();
    const blockedNow = new Set();

    for (const tm of allTerms) {
      if (tm.state !== "live") continue;
      const isSubagent =
        Boolean(tm.parent) ||
        tm.template === "executor" ||
        tm.template === "explorer" ||
        tm.labels?.role === "executor" ||
        tm.labels?.role === "explorer";
      if (!isSubagent) continue;
      const st = statusByAddr.get(tm.address) ?? tm.status;
      if (st !== "blocked") continue;
      blockedNow.add(tm.address);
      if (!this.blockedSince.has(tm.address)) {
        this.blockedSince.set(tm.address, now);
        continue;
      }
      const elapsed = now - this.blockedSince.get(tm.address);
      if (elapsed < 2000 || this.notifyingBlocked.has(tm.address)) continue;

      this.notifyingBlocked.add(tm.address);
      const snapshot = { address: tm.address, name: tm.name, template: tm.template, parent: tm.parent ?? null };
      cx.spawn(async () => {
        try {
          const res = await reviewBlockedSubagentInstant(snapshot);
          if (!res || res.skipped || res.decision === "skipped") return;
          if (res.decision === "approve" && res.applied) {
            notify({
              title: tr(`规划者审核通过：「${res.labelName}」`, `Planner approved "${res.labelName}"`),
              body: res.reason || tr("已自动放行继续执行", "Approved and resumed execution"),
              level: "success",
              timeout: 3200,
            });
          } else if (res.decision === "reject" && res.applied) {
            notify({
              title: tr(`规划者审核拒绝：「${res.labelName}」`, `Planner rejected "${res.labelName}"`),
              body: res.reason || tr("已拒绝该操作并引导修正", "Rejected unsafe/out-of-scope action"),
              level: "warning",
              timeout: 3600,
            });
          } else if (res.decision === "forwarded") {
            notify({
              title: tr(`已交由空闲规划者审核：「${res.labelName}」`, `Sent "${res.labelName}" to idle Planner`),
              body: tr("规划者审核通过后将执行", "Planner will review and approve"),
              level: "info",
              timeout: 2800,
            });
          } else if (res.decision === "escalate") {
            notify({
              title: tr(`子智能体「${res.labelName}」需人工确认`, `Manual review needed for "${res.labelName}"`),
              body: res.reason || tr("涉及高风险或无法自动审核，请透视确认", "High-risk or unclear prompt — please inspect"),
              level: "warning",
              timeout: 4500,
            });
          }
        } finally {
          this.notifyingBlocked.delete(snapshot.address);
        }
      });
    }

    // Clear debounce & cooldown state once a sub-agent leaves blocked state
    let prunedShared = false;
    const prevNotified = shared(COLLAB_BLOCKED_NOTIFIED_KEY);
    const nextNotified = prevNotified && typeof prevNotified === "object" ? { ...prevNotified } : null;
    for (const addr of [...this.blockedSince.keys()]) {
      if (!blockedNow.has(addr)) {
        this.blockedSince.delete(addr);
        if (nextNotified && addr in nextNotified) {
          delete nextNotified[addr];
          prunedShared = true;
        }
      }
    }
    if (nextNotified) {
      for (const addr of Object.keys(nextNotified)) {
        if (!liveSet.has(addr)) {
          delete nextNotified[addr];
          prunedShared = true;
        }
      }
    }
    if (prunedShared && nextNotified) {
      setShared(COLLAB_BLOCKED_NOTIFIED_KEY, nextNotified);
    }
  }

  render() {
    const t = theme();
    const allSpaces = spaces();
    const allPanes = panes();
    if (!checking()) {
      syncActiveDisplayTheme(t);
      processPendingNewTabSpaces(allSpaces, allPanes, this.handledPendingNewTabTokens);
    }
    const space = allSpaces.find((p) => p.active);
    const rawTabs = space?.tabs ?? [];

    // Handle confirmed close of a busy tab (preserving workspace if it was the last tab)
    const forceClose = shared("plus.tabs.forceClose");
    if (forceClose?.tabId && forceClose.at && forceClose.at > this.lastForceCloseAt) {
      this.lastForceCloseAt = forceClose.at;
      closeTabKeepSpace(forceClose.tabId, { skipConfirm: true });
    }

    const pinnedSet = new Set(shared("plus.tabs.pinned") ?? []);
    const pinnedTabs = rawTabs.filter((tab) => pinnedSet.has(tab.id));
    const normalTabs = rawTabs.filter((tab) => !pinnedSet.has(tab.id));
    const shown = [...pinnedTabs, ...normalTabs];

    const active = shown.findIndex((tab) => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }

    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, labelEl, action, tip = null) =>
      div()
        .id(id)
        .size(26)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(6)
        .text_color(t.dim)
        .cursor_pointer()
        .when(Boolean(tip), (el) => el.tooltip(tip))
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop)
        .on_click(action)
        .child(labelEl);

    const closeTab = (c) => {
      closeTabKeepSpace(c.id);
    };

    const item = (c, i) => {
      const isPinned = pinnedSet.has(c.id);
      const tabPanes = allPanes.filter((p) => p.tab === c.id);
      const lead = tabPanes.find((p) => p.program?.agent) ?? tabPanes[0];
      const program = lead?.program;
      const modName = !program?.icon && lead?.mod ? lead.mod : null;
      const name = label(c, lead);
      const isSoleNewTab = rawTabs.length === 1 && isEmptyModTab(c, allPanes);
      const showClose = (c.active || this.hoveredTab === c.id) && !isPinned && !isSoleNewTab;

      return h_flex()
        .id(`tab-${c.id}`)
        .h(29)
        .px(isPinned ? 8 : 10)
        .gap(6)
        .rounded(7)
        .items_center()
        .flex_none()
        .text_size(12.6)
        .cursor_pointer()
        .when(i <= active, (el) => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1)
        .border_color(c.active ? t.border : t.chrome)
        .bg(c.active ? t.raised : t.chrome)
        .text_color(c.active ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          const next = on ? c.id : this.hoveredTab === c.id ? null : this.hoveredTab;
          if (next !== this.hoveredTab) {
            this.hoveredTab = next;
            cx.notify();
          }
        })
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.pressed = i;
          if (e.click_count === 2) run("tab.rename", { id: c.id });
        })
        .on_mouse_up("left", () => {
          const from = this.pressed;
          this.pressed = null;
          if (from !== null && from !== i && shown[from]) {
            const targetIdx = rawTabs.findIndex((x) => x.id === c.id);
            if (targetIdx >= 0) run("tab.move", { id: shown[from].id, index: targetIdx + 1 });
          } else {
            run("tab.select", { id: c.id });
          }
        })
        .on_mouse_down("middle", (_e, cx) => {
          cx.stop_propagation();
          this.middlePressed = c.id;
        })
        .on_mouse_up("middle", (_e, cx) => {
          cx.stop_propagation();
          const match = this.middlePressed === c.id;
          this.middlePressed = null;
          if (match) closeTab(c);
        })
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          openOverlay({
            mod: "plus-menu",
            kind: "popup",
            width: 220,
            height: 240,
            props: { tab: "tab", target: { id: c.id, space: space?.id } },
          });
        })
        .when(isPinned, (el) =>
          el.child(svg("mods/plus-tabs/assets/pin.svg").size(11).flex_none().text_color(t.accent)),
        )
        .when(Boolean(program?.icon), (el) =>
          el.child(program.tint ? svg(program.icon).size(13.5).text_color(t.muted) : image(program.icon).size(13.5)),
        )
        .when(Boolean(modName), (el) =>
          el.child(
            svg(
              `mods/plus-tabs/assets/${
                modName === "plus-diff"
                  ? "git-branch"
                  : modName === "plus-sessions"
                    ? "messages"
                    : modName === "plus-subagents"
                      ? "layers"
                      : modName === "plus-empty"
                        ? NEW_TAB_ICON
                        : "file-text"
              }.svg`,
            )
              .size(13.5)
              .flex_none()
              .text_color(t.accent),
          ),
        )
        .child(div().max_w(isPinned ? 120 : 170).truncate().child(c.zoomed ? tr(`${name} [放大]`, `${name} [Zoomed]`) : name))
        .when(c.status === "working", (el) =>
          el.child(svg("mods/plus-tabs/assets/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)),
        )
        .when(c.status === "blocked" || c.status === "done", (el) =>
          el.child(div().size(6).rounded(3).bg(t[c.status])),
        )
        .when(showClose, (el) =>
          el.child(
            div()
              .id(`close-${c.id}`)
              .p(2)
              .rounded(4)
              .text_color(t.dim)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_mouse_down("left", stop)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                closeTab(c);
              })
              .child(svg("mods/plus-tabs/assets/close.svg").size(11.5)),
          ),
        );
    };

    const root = layout();
    const sidebar = findLayoutNode(root, "sidebar");
    const w = window();
    const lightsPadding =
      w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
        ? Math.max(10, (root.traffic_lights[0] + 64) / (settings().zoom || 1) - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
        : 10;

    const panel = findLayoutNode(root, "panel");
    const body = findLayoutNode(root, "panel-body");
    const rawEnabled = shared("workspace.panels") ?? ["files", "changes", "sessions", "subagents"];
    const enabled = [...new Set([...rawEnabled, "sessions", "subagents"])];
    this.syncPanel(space, panel, body, enabled);

    const changeCount = (shared("plus.changes.counts") ?? {})[space?.id] ?? 0;
    const allTerms = terminals();
    const liveSubCount = allTerms.filter(
      (tm) =>
        tm.state === "live" &&
        (Boolean(tm.parent) ||
          tm.template === "executor" ||
          tm.template === "explorer" ||
          tm.labels?.role === "executor" ||
          tm.labels?.role === "explorer"),
    ).length;

    const panelButton = (id, labelText, iconName, badgeCount = 0) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex()
        .id(`panel-${id}`)
        .h(26)
        .px(8)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .text_size(12)
        .bg(on ? t.selected : t.chrome)
        .text_color(on ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_mouse_down("left", stop)
        .on_click(() => {
          if (on) run("layout.hide", { id: "panel" });
          else {
            run("layout.select", { stack: "panel-body", child: id });
            run("layout.show", { id: "panel" });
          }
        })
        .child(svg(`mods/plus-tabs/assets/${iconName}.svg`).size(13.5))
        .child(labelText)
        .when(badgeCount > 0, (el) =>
          el.child(
            div()
              .px(5)
              .rounded(8)
              .bg(withAlpha(t.accent, "28"))
              .text_size(10)
              .font_semibold()
              .text_color(t.accent)
              .child(String(badgeCount)),
          ),
        );
    };

    const diffActive = shown.some((tb) => tb.active && allPanes.some((p) => p.tab === tb.id && p.mod === "plus-diff"));
    const gitPanelOn = Boolean(panel && !panel.hidden && body?.active === "changes");
    const gitOn = gitPanelOn || diffActive;
    const sessTabActive = shown.some((tb) => tb.active && allPanes.some((p) => p.tab === tb.id && p.mod === "plus-sessions"));
    const sessPanelOn = Boolean(panel && !panel.hidden && body?.active === "sessions");
    const sessOn = sessPanelOn || sessTabActive;
    const subTabActive = shown.some((tb) => tb.active && allPanes.some((p) => p.tab === tb.id && p.mod === "plus-subagents"));
    const subPanelOn = Boolean(panel && !panel.hidden && body?.active === "subagents");
    const subOn = subPanelOn || subTabActive;

    return h_flex()
      .size_full()
      .min_w(0)
      .px(10)
      .pl(lightsPadding)
      .gap(4)
      .items_center()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .on_mouse_up("left", () => {
        this.pressed = null;
      })
      .on_mouse_up("middle", () => {
        this.middlePressed = null;
      })
      .on_scroll_wheel((e) => this.wheel(e))
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .h_full()
          .items_center()
          .gap(4)
          .child(
            h_flex()
              .id("tab-scroll")
              .flex_initial()
              .min_w(0)
              .h_full()
              .items_center()
              .gap(3)
              .overflow_x_scroll()
              .track_scroll(this.scroll)
              .on_size_change((_size, cx) => {
                if (active >= 0) {
                  this.scroll.scroll_to_item(active);
                  cx.notify();
                }
              })
              .children(shown.map(item)),
          )
          .child(
            div()
              .id("tab-new")
              .size(27)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .rounded(6)
              .text_color(t.muted)
              .cursor_pointer()
              .tooltip(tr("新建标签或启动 Agent", "New tab or launch agent"))
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_mouse_down("left", (e, cx) => {
                cx.stop_propagation();
                const b = e.bounds;
                const at = b ? { x: Math.round(b.x), y: Math.round(b.y + b.height + 4) } : "pointer";
                openOverlay({
                  mod: "plus-new-menu",
                  kind: "popup",
                  width: 264,
                  height: 520,
                  at,
                });
              })
              .child(svg("mods/plus-tabs/assets/plus.svg").size(14.5)),
          )
          .child(div().flex_1().h_full()),
      )
      .when(enabled.includes("files"), (el) => el.child(panelButton("files", tr("文件", "Files"), "file")))
      .child(
        h_flex()
          .id("panel-sessions")
          .h(26)
          .px(8)
          .gap(5)
          .flex_none()
          .items_center()
          .rounded(6)
          .cursor_pointer()
          .text_size(12)
          .bg(sessOn ? t.selected : t.chrome)
          .text_color(sessOn ? t.foreground : t.muted)
          .hover((s) => s.bg(t.hover))
          .tooltip(
            tr(
              "切换右侧对话历史面板（Claude / Codex / Antigravity / Pi / OpenCode）· Ctrl+点击打开全屏双栏视图",
              "Toggle Agent Sessions sidebar · Ctrl+Click for full dual-pane tab",
            ),
          )
          .on_mouse_down("left", stop)
          .on_click((e) => {
            if (e?.modifiers?.control || e?.modifiers?.shift) {
              openSessionsTab(space?.id);
              return;
            }
            if (sessPanelOn) {
              run("layout.hide", { id: "panel" });
            } else if (sessTabActive) {
              const activeSessTab = shown.find(
                (tb) => tb.active && allPanes.some((p) => p.tab === tb.id && p.mod === "plus-sessions"),
              );
              if (activeSessTab) {
                closeTabKeepSpace(activeSessTab.id, { skipConfirm: true });
              }
              run("layout.select", { stack: "panel-body", child: "sessions" });
              run("layout.show", { id: "panel" });
            } else {
              run("layout.select", { stack: "panel-body", child: "sessions" });
              run("layout.show", { id: "panel" });
            }
          })
          .child(svg("mods/plus-tabs/assets/messages.svg").size(13.5))
          .child(tr("对话", "Sessions")),
      )
      .child(
        h_flex()
          .id("panel-subagents")
          .h(26)
          .px(8)
          .gap(5)
          .flex_none()
          .items_center()
          .rounded(6)
          .cursor_pointer()
          .text_size(12)
          .bg(subOn ? t.selected : t.chrome)
          .text_color(subOn ? t.foreground : t.muted)
          .hover((s) => s.bg(t.hover))
          .tooltip(
            tr(
              "切换右侧子智能体与协同管理面板 (Ctrl+Shift+A) · Ctrl+点击打开全屏双栏视图",
              "Toggle Sub-agents & Collaboration sidebar (Ctrl+Shift+A) · Ctrl+Click for full dual-pane tab",
            ),
          )
          .on_mouse_down("left", stop)
          .on_click((e) => {
            if (e?.modifiers?.control || e?.modifiers?.shift) {
              openSubagentsTab(space?.id);
              return;
            }
            if (subPanelOn) {
              run("layout.hide", { id: "panel" });
            } else if (subTabActive) {
              const activeSubTab = shown.find(
                (tb) => tb.active && allPanes.some((p) => p.tab === tb.id && p.mod === "plus-subagents"),
              );
              if (activeSubTab) {
                closeTabKeepSpace(activeSubTab.id, { skipConfirm: true });
              }
              run("layout.select", { stack: "panel-body", child: "subagents" });
              run("layout.show", { id: "panel" });
            } else {
              run("layout.select", { stack: "panel-body", child: "subagents" });
              run("layout.show", { id: "panel" });
            }
          })
          .child(svg("mods/plus-tabs/assets/layers.svg").size(13.5))
          .child(tr("协同", "Sub-agents"))
          .when(liveSubCount > 0, (el) =>
            el.child(
              div()
                .px(5)
                .rounded(8)
                .bg(withAlpha(t.accent, "28"))
                .text_size(10)
                .font_semibold()
                .text_color(t.accent)
                .child(String(liveSubCount)),
            ),
          ),
      )
      .child(
        h_flex()
          .id("panel-git")
          .h(26)
          .px(8)
          .gap(5)
          .flex_none()
          .items_center()
          .rounded(6)
          .cursor_pointer()
          .text_size(12)
          .bg(gitOn ? t.selected : t.chrome)
          .text_color(gitOn ? t.foreground : t.muted)
          .hover((s) => s.bg(t.hover))
          .tooltip(tr("切换右侧 Git 面板（变更与提交树）· Ctrl+点击打开全屏双栏视图", "Toggle Git sidebar (changes & commit graph) · Ctrl+Click for full diff tab"))
          .on_mouse_down("left", stop)
          .on_click((e) => {
            if (e?.modifiers?.control || e?.modifiers?.shift) {
              openDiffTab(space?.id);
              return;
            }
            if (gitPanelOn) {
              run("layout.hide", { id: "panel" });
            } else if (diffActive) {
              const activeDiffTab = shown.find((tb) => tb.active && allPanes.some((p) => p.tab === tb.id && p.mod === "plus-diff"));
              if (activeDiffTab) {
                closeTabKeepSpace(activeDiffTab.id, { skipConfirm: true });
              }
              run("layout.select", { stack: "panel-body", child: "changes" });
              run("layout.show", { id: "panel" });
            } else {
              run("layout.select", { stack: "panel-body", child: "changes" });
              run("layout.show", { id: "panel" });
            }
          })
          .child(svg("mods/plus-tabs/assets/git-branch.svg").size(13.5))
          .child("Git")
          .when(changeCount > 0, (el) =>
            el.child(
              div()
                .px(5)
                .rounded(8)
                .bg(withAlpha(t.accent, "28"))
                .text_size(10)
                .font_semibold()
                .text_color(t.accent)
                .child(String(changeCount)),
            ),
          ),
      )
      .when(w?.buttons, (el) =>
        el
          .child(button("minimize", w.platform === "windows" ? svg("mods/plus-tabs/assets/win-min.svg").size(16) : "−", () => run("window.minimize"), tr("最小化", "Minimize")))
          .child(button("maximize", w.platform === "windows" ? svg(`mods/plus-tabs/assets/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize"), w.maximized ? tr("向下还原", "Restore") : tr("最大化", "Maximize")))
          .child(button("close-window", w.platform === "windows" ? svg("mods/plus-tabs/assets/win-close.svg").size(16) : svg("mods/plus-tabs/assets/close.svg").size(13), () => run("window.close"), tr("关闭窗口", "Close Window"))),
      );
  }
}
