import { View, div, svg, image, PathBuilder, Background } from "gpui-kit";
import { Button, h_flex, v_flex, ScrollHandle } from "gpui-base";
import { agents, spaces, panes, terminals, focused, watchFolder, run, openOverlay, closeOverlay, props, theme, window, shared, setShared, layout, settings, nextCommand, notify, checking } from "herdr";
import {
  closePaneKeepSpace,
  closeTabKeepSpace,
  DEFAULT_SIDEBAR_WIDTH,
  effectiveSpaceFolder,
  findLayoutNode,
  hideSidebarSheet,
  inkOnHex,
  isEmptyModTab,
  mixHex,
  NEW_TAB_ICON,
  openDiffTab,
  openSessionsTab,
  openSubagentsTab,
  processPendingNewTabSpaces,
  rememberSidebarWidth,
  resizeSidebarSheet,
  showSidebarSheet,
  sidebarButtonMode,
  sidebarExpanded,
  sidebarRailWidth,
  sidebarWidthKey,
  syncActiveDisplayTheme,
  toggleSidebarSheet,
  withAlpha,
} from "./shared/utils.js";
import { ensureDaemonRunning, getReviewerStatus, syncCollabConfig, syncReviewerConfig } from "./shared/herd-client.js";
import {
  buildCollabDaemonConfig,
  COLLAB_BLOCKED_NOTIFIED_KEY,
  ensureCollabSkillsUpToDate,
  getCollabRoles,
  isReviewerEnabled,
  normalizeCliKey,
  reviewBlockedSubagentInstant,
} from "./shared/cli-collab.js";
import { tr } from "./shared/i18n.js";
import {
  isOnlyNoisyPaths,
  isPanelTabVisible,
  isWindowActive,
  isWindowVisible,
  pressureLevel,
  recordTimerTick,
} from "./shared/perf-guard.js";
import { countStatusFiles, getRepoStatus, publishSpaceChangeCount, resolveGitRoot } from "./shared/git-cache.js";

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const MAX_CONCURRENT_REVIEWS = 1;
const TAB_HEIGHT = 35;

function isLiveSubagent(terminal) {
  return terminal.state === "live" && (
    Boolean(terminal.parent) ||
    terminal.template === "executor" ||
    terminal.template === "reviewer" ||
    terminal.labels?.role === "executor" ||
    terminal.labels?.role === "reviewer"
  );
}

function modIconName(modName) {
  if (modName === "plus-diff") return "git-branch";
  if (modName === "plus-sessions") return "messages";
  if (modName === "plus-subagents") return "layers";
  if (modName === "plus-empty") return NEW_TAB_ICON;
  return "file-text";
}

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
    if (props()?.hidden) {
      this.menu = { ids: props().hidden, at: 0, focus: cx.focus_handle(), scroll: ScrollHandle.new() };
      this.menu.focus.focus();
      return;
    }
    this.pressed = null;
    this.middlePressed = null;
    this.hoveredTab = null;
    this.scroll = ScrollHandle.new();
    this.rowWidth = null;
    this.sidebarMode = undefined;
    this.lastScrollWidth = 0;
    this.shown = [];
    this.widths = new Map();
    this.edges = { left: [], right: [] };
    this.measuring = null;
    this.shape = "";
    this.lastWheelStepAt = 0;
    this.lastForceCloseAt = shared("plus.tabs.forceClose")?.at ?? 0;
    this.handledPendingNewTabTokens = new Set();
    this.blockedSince = new Map();
    this.notifyingBlocked = new Set();
    this._skipBlockedTick = false;
    this.lastReviewerSeq = -1;
    this.reviewCheckBusy = false;
    this.gitCtx = null;
    this.gitLoading = false;
    this.lastGitBumpAt = shared("plus.git.bump") ?? 0;
    this.gitWindowActive = isWindowActive();
    this.gitPaneBusy = {};
    try { this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}"); } catch { this.panels = {}; }
    if (!this.panels || typeof this.panels !== "object" || Array.isArray(this.panels)) this.panels = {};
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
    if (checking()) return;
    syncActiveDisplayTheme(theme());
    cx.spawn(async () => {
      await ensureCollabSkillsUpToDate();
      const ok = await ensureDaemonRunning();
      if (ok) {
        const roles = getCollabRoles();
        await syncReviewerConfig({
          enabled: roles.reviewerEnabled,
          cli: normalizeCliKey(roles.reviewer),
          model: roles.models?.reviewer || "",
          effort: roles.efforts?.reviewer || "",
          fast_path: roles.fastPath,
        });
        await syncCollabConfig(buildCollabDaemonConfig(roles));
        const st = await getReviewerStatus();
        if (st?.ok) this.lastReviewerSeq = Number(st.latest_seq ?? 0);
      }
      if (this.lastReviewerSeq < 0) this.lastReviewerSeq = 0;
    });
    cx.timer.every(2000, (cx) => this.checkBlockedSubagents(cx));
    this.tickGitBadge(cx);
    cx.timer.every(1000, (cx) => this.tickGitBadge(cx));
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

  measure(cx) {
    if (checking() || !this.shown.length || this.measuring) return;
    this.measuring = cx.timer.after(30, (cx) => {
      this.measuring = null;
      const next = this.hidden();
      const key = (e) => `${e.left}|${e.right}`;
      if (key(next) !== key(this.edges)) {
        this.edges = next;
        cx.notify();
      }
    });
  }

  hidden() {
    const off = this.scroll?.offset?.()?.x ?? 0;
    const view = this.scroll?.viewport_size?.()?.width ?? 0;
    const left = [];
    const right = [];
    if (view <= 0) return { left, right };
    let x = 0;
    for (const { id } of this.shown) {
      const w = this.widths.get(id);
      if (w === undefined) return this.edges;
      if (x < off - 1) left.unshift(id);
      else if (x + w > off + view + 1) right.push(id);
      x += w;
    }
    return { left, right };
  }

  wheel(e) {
    // Only switch tabs with wheel when Alt is held; bare scroll/inertia should only scroll the tab strip.
    if (!e?.modifiers?.alt) return;
    const now = Date.now();
    if (now - (this.lastWheelStepAt ?? 0) < 120) return;
    if (e.delta_lines) {
      const dy = e.delta_lines.y ?? 0;
      const dx = e.delta_lines.x ?? 0;
      if (dy && Math.abs(dy) >= Math.abs(dx)) {
        this.lastWheelStepAt = now;
        run(dy > 0 ? "tab.prev" : "tab.next");
      }
      return;
    }
    const dy = e.delta?.y ?? 0;
    const dx = e.delta?.x ?? 0;
    if (Math.abs(dx) > Math.abs(dy)) return;
    const s = this.swipe;
    if (e.touch_phase === "started" || now - s.at > 250 || dy * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += dy;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    this.lastWheelStepAt = now;
    run(dy > 0 ? "tab.prev" : "tab.next");
  }

  savedPanels() {
    try {
      const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
      if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
    } catch {}
    return {};
  }

  savePanel(spaceId, value) {
    if (checking()) return;
    const panels = this.savedPanels();
    if (panels[spaceId] === value) return;
    this.panels = { ...panels, [spaceId]: value };
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    if (!checking() && cx?.timer) {
      cx.timer.after(1000, (cx) => {
        if (this.pending !== pending) return;
        this.pending = null;
        cx.notify();
      });
    }
    if (value) {
      run("layout.select", { stack: "panel-body", child: value });
      run("layout.show", { id: "panel" });
    } else {
      run("layout.hide", { id: "panel" });
    }
  }

  choosePanel(space, value, cx) {
    if (space) this.savePanel(space.id, value);
    this.showPanel(value, cx);
  }

  syncPanel(space, panel, body, enabled, cx) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    const stored = this.savedPanels()[space.id];
    if (space.id !== this.space) {
      const switching = this.space !== undefined;
      this.space = space.id;
      this.pending = null;
      const want = enabled.includes(stored) ? stored : null;
      if (switching && want !== now) {
        this.showPanel(want, cx);
        return;
      }
    }
    if (this.pending && this.pending.want !== now) return;
    this.pending = null;
    if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
      this.savePanel(space.id, now);
    }
  }

  emitReviewNotification(rec) {
    const labelName = rec.name || rec.terminal || "subagent";
    const via = rec.fast_path ? tr(" · 快路径", " · fast-path") : (rec.reviewer_cli ? ` · ${rec.reviewer_cli}` : "");
    if (rec.decision === "approve" && rec.applied) {
      notify({
        title: tr(`审核者通过：「${labelName}」${via}`, `Reviewer approved "${labelName}"${via}`),
        body: rec.reason || tr("已自动放行继续执行", "Approved and resumed execution"),
        level: "success",
        timeout: 2800,
      });
    } else if (rec.decision === "reject" && rec.applied) {
      notify({
        title: tr(`审核者拒绝：「${labelName}」${via}`, `Reviewer rejected "${labelName}"${via}`),
        body: rec.reason || tr("已拒绝该操作并引导修正", "Rejected unsafe/out-of-scope action"),
        level: "warning",
        timeout: 3600,
      });
    } else if (rec.decision === "escalate") {
      notify({
        title: tr(`子智能体「${labelName}」需人工确认`, `Manual review needed for "${labelName}"`),
        body: rec.reason || tr("涉及高风险或无法自动审核，请透视确认", "High-risk or unclear prompt — please inspect"),
        level: "warning",
        timeout: 4500,
      });
    }
  }

  checkBlockedSubagents(cx) {
    recordTimerTick("plus-tabs.blocked", 2000);
    if (checking()) return;
    if (pressureLevel() >= 2) {
      this._skipBlockedTick = !this._skipBlockedTick;
      if (this._skipBlockedTick) return;
    }
    const allTerms = terminals();
    const liveSubagents = allTerms.filter(isLiveSubagent);
    if (this.blockedSince.size === 0 && liveSubagents.length === 0) return;

    if (!isReviewerEnabled()) {
      this.blockedSince.clear();
      return;
    }

    const allAgents = agents();
    const statusByAddr = new Map(allAgents.map((a) => [a.address, a.status]));
    const hasBlocked = liveSubagents.some((t) => (statusByAddr.get(t.address) ?? t.status) === "blocked");
    const liveSet = new Set(allTerms.filter((t) => t.state === "live").map((t) => t.address));
    const now = Date.now();
    const blockedNow = new Set();
    let candidate = null;
    let oldest = Infinity;

    for (const tm of liveSubagents) {
      const st = statusByAddr.get(tm.address) ?? tm.status;
      if (st !== "blocked") continue;
      blockedNow.add(tm.address);
      if (!this.blockedSince.has(tm.address)) {
        this.blockedSince.set(tm.address, now);
        continue;
      }
      const since = this.blockedSince.get(tm.address);
      if (now - since < 1000 || since >= oldest || this.notifyingBlocked.size >= MAX_CONCURRENT_REVIEWS) continue;
      oldest = since;
      candidate = tm;
    }

    // Primary path: pull new review outcomes from plus-daemon's real-time watcher;
    // only run fallback review from frontend when daemon HTTP is unreachable.
    if (!this.reviewCheckBusy && (hasBlocked || liveSubagents.length > 0)) {
      this.reviewCheckBusy = true;
      cx.spawn(async () => {
        try {
          const st = await getReviewerStatus();
          if (st?.ok) {
            if (this.lastReviewerSeq < 0) {
              this.lastReviewerSeq = Number(st.latest_seq ?? 0);
            } else {
              const newer = (st.recent_reviews ?? [])
                .filter((r) => Number(r.seq ?? 0) > this.lastReviewerSeq)
                .sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0));
              for (const rec of newer) {
                this.lastReviewerSeq = Math.max(this.lastReviewerSeq, Number(rec.seq ?? 0));
                this.emitReviewNotification(rec);
              }
            }
            return;
          }

          if (candidate && !this.notifyingBlocked.has(candidate.address)) {
            this.blockedSince.set(candidate.address, now);
            this.notifyingBlocked.add(candidate.address);
            const snapshot = { address: candidate.address, name: candidate.name, template: candidate.template, parent: candidate.parent ?? null };
            try {
              const res = await reviewBlockedSubagentInstant(snapshot);
              if (res && !res.skipped && res.decision !== "skipped") {
                this.emitReviewNotification({
                  name: res.labelName,
                  terminal: res.addr,
                  decision: res.decision,
                  applied: res.applied,
                  fast_path: res.fastPath,
                  reviewer_cli: res.reviewerCli,
                  reason: res.reason,
                });
              }
            } finally {
              this.notifyingBlocked.delete(snapshot.address);
            }
          }
        } finally {
          this.reviewCheckBusy = false;
        }
      });
    }

    // Clear stale debounce & cooldown state once a sub-agent leaves blocked state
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

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = (this.sidebarMode = sidebarButtonMode());
    if (!sidebar) return;

    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    if (mode === "hide" && !sidebarExpanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebarSheet();
      const remembered = shared(sidebarWidthKey());
      resizeSidebarSheet(sidebarExpanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (sidebarExpanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebarSheet(sidebarRailWidth());
      showSidebarSheet();
    }
  }

  close() {
    this.measuring?.cancel?.();
    this.measuring = null;
    this.cancelGitWatch(this.gitCtx);
    this.gitCtx = null;
    this.scroll?.release?.();
    this.scroll = null;
    this.menu?.scroll?.release?.();
    if (this.menu) this.menu.scroll = null;
  }

  activeGitLocation() {
    const sp = spaces();
    const space = sp.find((s) => s.active);
    const f = focused();
    const ps = panes();
    const pane = f?.pane ? ps.find((p) => p.pane === f.pane) : null;
    const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
    const cwd = pane?.cwd || f?.cwd || effectiveSpaceFolder(space, ps);
    return { cwd, on, spaceId: space?.id ?? null };
  }

  isGitManagedElsewhere() {
    if (isPanelTabVisible("changes") || isPanelTabVisible("files")) return true;
    const activeTab = spaces().find((s) => s.active)?.tabs?.find((tb) => tb.active);
    return Boolean(activeTab && panes().some((p) => p.tab === activeTab.id && p.mod === "plus-diff"));
  }

  cancelGitWatch(ctx = this.gitCtx) {
    if (!ctx?.watch) return;
    const { pending } = ctx.watch;
    ctx.watch = null;
    pending?.cancel();
  }

  watchGitRoot(root, ctx, cx) {
    if (ctx.on || ctx.watch?.root === root || !isWindowVisible() || this.isGitManagedElsewhere()) return;
    this.cancelGitWatch(ctx);
    const watch = { root, pending: watchFolder(root), debounce: null };
    ctx.watch = watch;
    cx.spawn(async (cx) => {
      try {
        while (this.gitCtx === ctx && ctx.watch === watch) {
          if (!isWindowVisible() || this.isGitManagedElsewhere()) break;
          const paths = await watch.pending;
          watch.pending = null;
          if (!paths.length || ctx.watch !== watch || !isWindowVisible() || this.isGitManagedElsewhere()) break;
          watch.pending = watchFolder(root);
          if (isOnlyNoisyPaths(paths, root)) continue;
          if (this.gitCtx !== ctx || JSON.stringify(this.activeGitLocation()) !== ctx.key) break;
          ctx.dirtyAt = Date.now() + 1;
          const debounce = {};
          watch.debounce = debounce;
          cx.timer.after(isWindowActive() ? 200 : 500, (cx) => {
            if (ctx.watch !== watch || watch.debounce !== debounce) return;
            watch.debounce = null;
            this.tickGitBadge(cx);
          });
        }
      } catch {} finally {
        if (ctx.watch === watch) this.cancelGitWatch(ctx);
      }
    });
  }

  tickGitBadge(cx, { fromRender = false } = {}) {
    if (checking()) return;
    if (!fromRender) recordTimerTick("plus-tabs.git", 1000);

    const bumpAt = shared("plus.git.bump") ?? 0;
    const bumped = bumpAt && bumpAt !== this.lastGitBumpAt;
    if (bumped) this.lastGitBumpAt = bumpAt;

    const visible = isWindowVisible();
    if (!visible || this.isGitManagedElsewhere()) {
      if (this.gitCtx) {
        this.gitCtx.catchUp = true;
        this.cancelGitWatch(this.gitCtx);
      }
      this.gitWindowActive = visible && isWindowActive();
      return;
    }

    const loc = this.activeGitLocation();
    const nextKey = JSON.stringify(loc);
    const visiting = nextKey !== this.gitCtx?.key;
    if (visiting) {
      this.cancelGitWatch(this.gitCtx);
      this.gitCtx = {
        key: nextKey,
        ...loc,
        root: undefined,
        dirtyAt: 0,
        catchUp: true,
        pollAt: 0,
        watchAt: 0,
        lastStatus: null,
        watch: null,
      };
      this.gitLoading = false;
    }

    const ctx = this.gitCtx;
    const now = Date.now();
    const active = isWindowActive();
    const refocused = active && this.gitWindowActive === false;
    this.gitWindowActive = active;

    let paneFinished = false;
    if (ctx.spaceId) {
      const sp = spaces().find((s) => s.id === ctx.spaceId);
      const tabIds = new Set((sp?.tabs ?? []).map((tb) => tb.id));
      const nextBusy = {};
      for (const p of panes()) {
        if (!p.terminal || !tabIds.has(p.tab)) continue;
        const busy = p.status === "working" || !(p.program?.shell || p.program?.agent);
        nextBusy[p.pane] = busy;
        if (this.gitPaneBusy[p.pane] && !busy) paneFinished = true;
      }
      this.gitPaneBusy = nextBusy;
    } else {
      this.gitPaneBusy = {};
    }

    if (bumped) {
      ctx.catchUp = true;
      ctx.dirtyAt = Math.max(ctx.dirtyAt, bumpAt + 1);
    }
    if (paneFinished) {
      ctx.catchUp = true;
      ctx.dirtyAt = Math.max(ctx.dirtyAt, now + 1);
    }
    if (refocused && (ctx.dirtyAt || !ctx.watch || now - (ctx.lastStatus ?? 0) >= 3000)) {
      ctx.catchUp = true;
    }

    if (!ctx.cwd) {
      ctx.catchUp = false;
      ctx.dirtyAt = 0;
      ctx.pollAt = now + 10000;
      publishSpaceChangeCount(ctx.spaceId, 0);
      return;
    }

    if (ctx.root && !ctx.watch && !ctx.on) {
      this.watchGitRoot(ctx.root, ctx, cx);
    }

    if (this.gitLoading) return;

    const pollAt = Math.max(ctx.pollAt, active ? 0 : (ctx.lastStatus ?? 0) + 12000);
    const watchDue = ctx.dirtyAt > 0 && !ctx.watch?.debounce && now >= ctx.watchAt;
    const pollDue = !ctx.watch?.debounce && now >= pollAt;
    if (!ctx.catchUp && !watchDue && !pollDue) return;

    this.refreshGitBadge(ctx, cx, { visiting });
  }

  refreshGitBadge(ctx, cx, { visiting = false } = {}) {
    const now = Date.now();
    const isCurrent = () =>
      this.gitCtx === ctx &&
      JSON.stringify(this.activeGitLocation()) === ctx.key &&
      isWindowVisible() &&
      !this.isGitManagedElsewhere();
    const forceRoot = ctx.root === null && ctx.dirtyAt > 0;
    const urgent = visiting || ctx.catchUp || ctx.dirtyAt > 0;
    const after = ctx.dirtyAt || (visiting || ctx.catchUp ? now : (ctx.lastStatus ?? -1) + 1);
    ctx.catchUp = false;
    ctx.pollAt = ctx.watchAt = now + 10000;
    this.gitLoading = true;
    cx.spawn(async (cx) => {
      let changed = false;
      try {
        if (!isCurrent()) return;
        const root = await resolveGitRoot(ctx.cwd, ctx.on, { force: forceRoot });
        if (!isCurrent()) return;
        if (ctx.root && ctx.root !== root) this.cancelGitWatch(ctx);
        ctx.root = root;
        if (!root) {
          ctx.dirtyAt = 0;
          ctx.pollAt = ctx.watchAt = Date.now() + 15000;
          changed = publishSpaceChangeCount(ctx.spaceId, 0);
          return;
        }
        this.watchGitRoot(root, ctx, cx);
        const scan = await getRepoStatus(root, ctx.on, { after, urgent: urgent || ctx.dirtyAt > 0 });
        if (!isCurrent()) return;
        ctx.pollAt = scan.pollAt;
        ctx.watchAt = scan.watchAt;
        if (scan.skipped) return;
        ctx.lastStatus = scan.started;
        if (ctx.dirtyAt <= scan.started) ctx.dirtyAt = 0;
        if (!scan.ok || !scan.parsed) return;
        changed = publishSpaceChangeCount(ctx.spaceId, countStatusFiles(scan.parsed));
      } catch {
        if (this.gitCtx === ctx) ctx.pollAt = ctx.watchAt = Date.now() + 10000;
      } finally {
        if (this.gitCtx === ctx) this.gitLoading = false;
        if (isCurrent() && (ctx.dirtyAt > 0 || ctx.catchUp)) {
          cx.timer.after(120, (cx) => this.tickGitBadge(cx));
        }
        if (changed) cx.notify();
      }
    });
  }

  renderMenu(t) {
    const close = () => closeOverlay(props().overlay);
    const allPanes = panes();
    const rawTabs = spaces().find((s) => s.active)?.tabs ?? [];
    const pinnedSet = new Set(shared("plus.tabs.pinned") ?? []);
    const ordered = [...rawTabs.filter((tab) => pinnedSet.has(tab.id)), ...rawTabs.filter((tab) => !pinnedSet.has(tab.id))];
    const tabs = ordered.filter((tab) => this.menu.ids.includes(tab.id));
    const pick = (tab) => {
      close();
      run("tab.select", { id: tab.id });
    };
    return v_flex()
      .id("hidden-tabs")
      .track_focus(this.menu.focus)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .when(tabs.length > 9, (el) => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.menu.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if ((e.key === "up" || e.key === "down") && tabs.length) {
          this.menu.at = (this.menu.at + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
          if (tabs.length > 9) this.menu.scroll.scroll_to_item(this.menu.at);
        } else if (e.key === "enter") {
          if (tabs[this.menu.at]) pick(tabs[this.menu.at]);
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(
        tabs.map((tab, i) => {
          const lead = allPanes.find((p) => p.tab === tab.id && p.program?.agent) ?? allPanes.find((p) => p.tab === tab.id);
          const program = lead?.program;
          const modName = !program?.icon && lead?.mod ? lead.mod : null;
          const isPinned = pinnedSet.has(tab.id);
          return h_flex()
            .id(`hidden-tab-${tab.id}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .flex_none()
            .text_color(t.foreground)
            .when(i === this.menu.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .cursor_pointer()
            .on_click(() => pick(tab))
            .when(isPinned, (el) => el.child(svg("mods/plus-tabs/assets/pin.svg").size(11).flex_none().text_color(t.accent)))
            .child(
              div()
                .size(14)
                .flex_none()
                .when(Boolean(program?.icon), (el) =>
                  el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)),
                )
                .when(!program?.icon && Boolean(modName), (el) =>
                  el.child(svg(`mods/plus-tabs/assets/${modIconName(modName)}.svg`).size(14).text_color(t.muted)),
                ),
            )
            .child(div().flex_1().min_w(0).truncate().child(label(tab, lead)))
            .when(tab.status === "working", (el) =>
              el.child(svg("mods/plus-tabs/assets/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)),
            )
            .when(tab.status === "blocked" || tab.status === "done", (el) =>
              el.child(div().size(6).rounded(3).flex_none().bg(t[tab.status])),
            );
        }),
      );
  }

  render(cx) {
    const t = theme();
    if (this.menu) return this.renderMenu(t);
    const allSpaces = spaces();
    const allPanes = panes();
    const root = layout();
    const sidebar = findLayoutNode(root, "sidebar");
    const w = window();

    if (!checking()) {
      syncActiveDisplayTheme(t);
      processPendingNewTabSpaces(allSpaces, allPanes, this.handledPendingNewTabTokens);
      rememberSidebarWidth(root, sidebar);
      this.syncSidebar(sidebar);
      const leftMargin = findLayoutNode(root, "sheet-left-margin");
      if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden)) {
        run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
      }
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
    const shownIds = new Set(shown.map((tab) => tab.id));

    const active = shown.findIndex((tab) => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }

    const zoom = settings().zoom || 1;
    const lightsPadding =
      w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
        ? Math.max(0, (root.traffic_lights[0] + 64) / zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
        : 0;
    const rowWidth = (this.rowWidth ?? Infinity) / zoom;
    const windows = w?.platform === "windows";
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 6 + 10 : 0;
    const restoreW = sidebar?.hidden ? 28 : 0;
    const rowGaps = 4 * (restoreW ? 4 : 3);
    const compact = rowWidth - Math.max(11, lightsPadding) - 10 - captions - restoreW - rowGaps - 28 < 90;
    const leftPad = Math.max(compact ? 4 : 11, lightsPadding);
    const rightPad = compact ? 4 : 10;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    const tabRoom = rowWidth - leftPad - rightPad - restoreW - captionWidth - (compact ? 0 : rowGaps) - 28;
    const panel = findLayoutNode(root, "panel");
    const body = findLayoutNode(root, "panel-body");
    const rawEnabled = shared("workspace.panels") ?? ["files", "changes", "sessions", "subagents"];
    const enabled = [...new Set([...rawEnabled, "sessions", "subagents"])];
    this.syncPanel(space, panel, body, enabled, cx);
    if (!checking()) this.tickGitBadge(cx, { fromRender: true });

    const changeCount = (shared("plus.changes.counts") ?? {})[space?.id] ?? 0;
    const liveSubCount = terminals().filter(isLiveSubagent).length;
    // Include each button's padding and gap, and reserve room for visible counters.
    const badgeRoom = (count) => count > 0 ? 15 + String(count).length * 7 : 0;
    const hasFiles = enabled.includes("files");
    const fullPanelsW = (hasFiles ? 62 : 0) + 82 + 98 + 52 + badgeRoom(liveSubCount) + badgeRoom(changeCount);
    const iconsOnlyW = (hasFiles ? 4 : 3) * 31;
    const showPanelLabels = !Number.isFinite(rowWidth) || tabRoom >= 110 + fullPanelsW;
    const showPanelIcons = showPanelLabels || tabRoom >= 110 + iconsOnlyW;
    const tabWidth = tabRoom - (showPanelLabels ? fullPanelsW : showPanelIcons ? iconsOnlyW : 0);
    const narrowTab = tabWidth < 145;

    // Sheet-connected active tab adopts a fullscreen program's painted background
    const onSheet = allPanes.filter((p) => p.tab === selected);
    const sheetColor = (onSheet.find((p) => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOnHex(sheetColor);
    const closeInk = sheetColor && mixHex(sheetColor, sheetInk, 0.78);
    const foot = (side) =>
      svg(`mods/plus-tabs/assets/foot-${side}.svg`)
        .size(9)
        .absolute()
        .bottom(0)
        .text_color(sheetColor ?? t.background);

    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, labelEl, action, tip = null, round = false, size = round ? 22 : 28) =>
      div()
        .id(id)
        .size(size)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(round ? size / 2 : 6)
        .when(round, (el) => el.bg(t.raised))
        .text_color(t.muted)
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
      const squeeze = c.active && narrowTab;
      const showTabIcons = !squeeze || tabWidth >= 55;
      const showClose = !squeeze && (c.active || this.hoveredTab === c.id) && !isPinned && !isSoleNewTab;
      const programSheet = c.active && Boolean(sheetColor);
      const ink = c.active ? (sheetInk ?? t.foreground) : t.muted;

      const tabEl = h_flex()
        .id(`tab-${c.id}`)
        .relative()
        .h(TAB_HEIGHT)
        .px(squeeze ? 4 : isPinned ? 9 : 12)
        .gap(squeeze ? 4 : 6)
        .rounded_t(9)
        .items_center()
        .flex_none()
        .text_size(12.5)
        .cursor_pointer()
        .when(c.active, (el) => el.bg(sheetColor ?? t.background).font_medium()
          .when(Number.isFinite(tabWidth), (tab) => tab.max_w(Math.max(0, tabWidth - (compact ? 0 : 18))).tooltip(name)))
        .when(!programSheet, (el) => el.hover((s) => s.bg(t.hover)))
        .text_color(ink)
        .on_hover((on, cx) => {
          const next = on ? c.id : this.hoveredTab === c.id ? null : this.hoveredTab;
          if (next !== this.hoveredTab) {
            this.hoveredTab = next;
            cx.notify();
          }
        })
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.pressed = c.id;
          if (e.click_count === 2) run("tab.rename", { id: c.id });
        })
        .on_mouse_up("left", (_e, cx) => {
          cx.stop_propagation();
          const from = this.pressed;
          this.pressed = null;
          if (from && from !== c.id && shownIds.has(from)) {
            const targetIdx = rawTabs.findIndex((x) => x.id === c.id);
            if (targetIdx >= 0) run("tab.move", { id: from, index: targetIdx + 1 });
          } else if (from === c.id) {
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
        .when(showTabIcons && isPinned, (el) =>
          el.child(svg("mods/plus-tabs/assets/pin.svg").size(11).flex_none().text_color(t.accent)),
        )
        .when(showTabIcons && Boolean(program?.icon), (el) =>
          el.child(
            div()
              .flex_none()
              .opacity(c.active ? 1 : 0.65)
              .child(program.tint ? svg(program.icon).size(13.5).text_color(ink) : image(program.icon).size(13.5)),
          ),
        )
        .when(showTabIcons && Boolean(modName), (el) =>
          el.child(
            svg(`mods/plus-tabs/assets/${modIconName(modName)}.svg`)
              .size(13.5)
              .flex_none()
              .text_color(c.active ? t.accent : t.muted),
          ),
        )
        .child(div().min_w(0).max_w(isPinned ? 120 : 170).truncate().child(name))
        .when(!squeeze && Boolean(c.zoomed), (el) =>
          el.child(svg("mods/plus-tabs/assets/unzoom.svg").size(12).flex_none().text_color(t.accent)),
        )
        .when(!squeeze && c.status === "working", (el) =>
          el.child(svg("mods/plus-tabs/assets/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)),
        )
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), (el) =>
          el.child(div().size(6).rounded(3).bg(t[c.status])),
        )
        .when(c.active && showClose, (el) =>
          el.child(
            div()
              .id(`close-${c.id}`)
              .p(2)
              .rounded(4)
              .text_color(closeInk ?? t.dim)
              .hover((s) => s.bg(t.hover).text_color(ink))
              .on_mouse_down("left", stop)
              .on_mouse_up("left", stop)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                closeTab(c);
              })
              .child(svg("mods/plus-tabs/assets/close.svg").size(11.5)),
          ),
        )
        .when(!c.active && showClose, (el) =>
          el.child(
            div()
              .id(`close-${c.id}`)
              .absolute()
              .right(5)
              .p(2)
              .rounded(4)
              .bg(t.hover)
              .text_color(t.dim)
              .hover((s) => s.bg(t.raised).text_color(ink))
              .on_mouse_down("left", stop)
              .on_mouse_up("left", stop)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                closeTab(c);
              })
              .child(svg("mods/plus-tabs/assets/close.svg").size(11.5)),
          ),
        );

      return h_flex()
        .id(`tab-slot-${c.id}`)
        .relative()
        .h(TAB_HEIGHT)
        .items_start()
        .flex_none()
        .when(c.active && !compact, (el) => el.px(9))
        .on_size_change((size, cx) => {
          const width = (size?.width ?? 0) / zoom;
          if (Math.abs(width - (this.widths.get(c.id) ?? 0)) <= 0.5) return;
          this.widths.set(c.id, width);
          if (i <= active) {
            this.scroll.scroll_to_item(active);
            cx.notify();
          }
          this.measure(cx);
        })
        .child(tabEl)
        .when(c.active && !compact, (el) => el.child(foot("left").left(0)))
        .when(c.active && !compact, (el) => el.child(foot("right").right(0)));
    };

    this.shown = shown;
    for (const id of this.widths.keys()) {
      if (!shownIds.has(id)) this.widths.delete(id);
    }
    if (!shown.length) {
      this.measuring?.cancel?.();
      this.measuring = null;
      this.edges = { left: [], right: [] };
    }
    const shape = `${[...shownIds]}|${selected}|${this.rowWidth}`;
    if (shape !== this.shape) {
      this.shape = shape;
      this.measure(cx);
    }
    const hiddenLeft = this.edges.left.filter((id) => shownIds.has(id));
    const hiddenRight = this.edges.right.filter((id) => shownIds.has(id));
    const more = (side, hidden) =>
      div()
        .h(TAB_HEIGHT)
        .self_end()
        .flex_none()
        .flex()
        .items_center()
        .when(side === "left", (el) => el.mr(2))
        .when(side === "right", (el) => el.ml(2).mr(4))
        .child(
          h_flex()
            .id(`more-${side}`)
            .h(22)
            .px(7)
            .items_center()
            .rounded(11)
            .text_size(11.5)
            .font_medium()
            .cursor_pointer()
            .bg(t.raised)
            .text_color(t.muted)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip(tr(`还有 ${hidden.length} 个标签页`, `${hidden.length} more tabs`))
            .on_mouse_down("left", stop)
            .on_click(() =>
              openOverlay({
                mod: "plus-tabs",
                kind: "popup",
                width: 220,
                height: Math.min(310, hidden.length * 31 + 10),
                props: { hidden },
              }),
            )
            .child(side === "left" ? `‹ ${hidden.length}` : `${hidden.length} ›`),
        );
    const rect = PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const fade = (side) =>
      div()
        .absolute()
        .top(0)
        .h_full()
        .w(36)
        .when(side === "left", (el) => el.left(0))
        .when(side === "right", (el) => el.right(0))
        .child(
          globalThis.window
            .paint_path(rect, Background.linear_gradient(side === "left" ? 270 : 90, withAlpha(t.chrome, "00"), t.chrome))
            .absolute()
            .top(0)
            .left(0)
            .size_full(),
        );

    const panelButton = (id, labelText, iconName) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex()
        .id(`panel-${id}`)
        .h(27)
        .px(showPanelLabels ? 8 : 7)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded(7)
        .cursor_pointer()
        .text_size(12)
        .when(!showPanelLabels, (el) => el.tooltip(labelText))
        .bg(on ? t.selected : t.chrome)
        .text_color(on ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => this.choosePanel(space, on ? null : id, cx))
        .child(svg(`mods/plus-tabs/assets/${iconName}.svg`).size(13.5))
        .when(showPanelLabels, (el) => el.child(labelText));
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
    const captionSize = compact ? 20 : windows ? 28 : 22;
    const captionIconSize = compact ? 14 : 16;

    return h_flex()
      .id("plus-sheet-tab-row")
      .relative()
      .size_full()
      .min_w(0)
      .pl(leftPad)
      .pr(rightPad)
      .gap(compact ? 0 : 4)
      .items_end()
      .bg(t.chrome)
      .on_size_change(({ width }, cx) => {
        if (Math.abs((width ?? 0) - (this.rowWidth ?? 0)) <= 2) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move((e) => {
        if (e.pressed_button !== "left") this.pressed = null;
      })
      .on_mouse_up("left", () => {
        this.pressed = null;
      })
      .on_mouse_up("middle", () => {
        this.middlePressed = null;
      })
      .when(Boolean(sidebar?.hidden), (el) =>
        el.child(
          h_flex()
            .h(TAB_HEIGHT)
            .flex_none()
            .items_center()
            .child(
              Button.new("restore-sidebar")
                .size(28)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(6)
                .text_color(t.muted)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .focus((s) => s.bg(t.selected))
                .tooltip(tr("展开侧栏", "Show sidebar"))
                .on_mouse_down("left", stop)
                .on_click(toggleSidebarSheet)
                .child(svg("mods/plus-tabs/assets/sidebar.svg").size(15)),
            ),
        ),
      )
      .when(hiddenLeft.length > 0, (el) => el.child(more("left", hiddenLeft)))
      .child(
        div()
          .relative()
          .flex_initial()
          .min_w(0)
          .h_full()
          .child(
            h_flex()
              .id("tab-scroll")
              .h_full()
              .items_end()
              .overflow_x_scroll()
              .track_scroll(this.scroll)
              .on_scroll_wheel((e, cx) => {
                this.wheel(e);
                this.measure(cx);
              })
              .on_size_change((size, cx) => {
                const width = size?.width ?? 0;
                if (Math.abs(width - this.lastScrollWidth) <= 1) return;
                this.lastScrollWidth = width;
                if (active >= 0) {
                  this.scroll.scroll_to_item(active);
                  cx.notify();
                }
                this.measure(cx);
              })
              .children(shown.map(item)),
          )
          .when(hiddenLeft.length > 0, (el) => el.child(fade("left")))
          .when(hiddenRight.length > 0, (el) => el.child(fade("right"))),
      )
      .when(hiddenRight.length > 0, (el) => el.child(more("right", hiddenRight)))
      .child(
        div()
          .h(TAB_HEIGHT)
          .flex_none()
          .flex()
          .items_center()
          .child(
            div()
              .id("tab-new")
              .size(28)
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
          ),
      )
      .child(div().flex_1().h_full())
      .child(
        h_flex()
          .h(TAB_HEIGHT)
          .flex_none()
          .items_center()
          .gap(3)
          .when(showPanelIcons && hasFiles, (el) => el.child(panelButton("files", tr("文件", "Files"), "file")))
          .when(showPanelIcons, (el) => el.child(
            h_flex()
              .id("panel-sessions")
              .h(27)
              .px(showPanelLabels ? 8 : 7)
              .gap(5)
              .flex_none()
              .items_center()
              .rounded(7)
              .cursor_pointer()
              .text_size(12)
              .bg(sessOn ? t.selected : t.chrome)
              .text_color(sessOn ? t.foreground : t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip(
                tr(
                  "切换右侧对话历史面板（Claude / Codex / Antigravity / Pi / OpenCode）· Ctrl+点击打开全屏双栏视图",
                  "Toggle Agent Sessions sidebar · Ctrl+Click for full dual-pane tab",
                ),
              )
              .on_mouse_down("left", stop)
              .on_click((e, cx) => {
                if (e?.modifiers?.control || e?.modifiers?.shift) {
                  openSessionsTab(space?.id);
                  return;
                }
                if (sessPanelOn) {
                  this.choosePanel(space, null, cx);
                } else if (sessTabActive) {
                  const activeSessTab = shown.find(
                    (tb) => tb.active && allPanes.some((p) => p.tab === tb.id && p.mod === "plus-sessions"),
                  );
                  if (activeSessTab) {
                    closeTabKeepSpace(activeSessTab.id, { skipConfirm: true });
                  }
                  this.choosePanel(space, "sessions", cx);
                } else {
                  this.choosePanel(space, "sessions", cx);
                }
              })
              .child(svg("mods/plus-tabs/assets/messages.svg").size(13.5))
              .when(showPanelLabels, (el) => el.child(tr("对话", "Sessions"))),
          ))
          .when(showPanelIcons, (el) => el.child(
            h_flex()
              .id("panel-subagents")
              .h(27)
              .px(showPanelLabels ? 8 : 7)
              .gap(5)
              .flex_none()
              .items_center()
              .rounded(7)
              .cursor_pointer()
              .text_size(12)
              .bg(subOn ? t.selected : t.chrome)
              .text_color(subOn ? t.foreground : t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip(
                tr(
                  "切换右侧子智能体与协同管理面板 (Ctrl+Shift+A) · Ctrl+点击打开全屏双栏视图",
                  "Toggle Sub-agents & Collaboration sidebar (Ctrl+Shift+A) · Ctrl+Click for full dual-pane tab",
                ),
              )
              .on_mouse_down("left", stop)
              .on_click((e, cx) => {
                if (e?.modifiers?.control || e?.modifiers?.shift) {
                  openSubagentsTab(space?.id);
                  return;
                }
                if (subPanelOn) {
                  this.choosePanel(space, null, cx);
                } else if (subTabActive) {
                  const activeSubTab = shown.find(
                    (tb) => tb.active && allPanes.some((p) => p.tab === tb.id && p.mod === "plus-subagents"),
                  );
                  if (activeSubTab) {
                    closeTabKeepSpace(activeSubTab.id, { skipConfirm: true });
                  }
                  this.choosePanel(space, "subagents", cx);
                } else {
                  this.choosePanel(space, "subagents", cx);
                }
              })
              .child(svg("mods/plus-tabs/assets/layers.svg").size(13.5))
              .when(showPanelLabels, (el) => el.child(tr("协同", "Sub-agents")))
              .when(showPanelLabels && liveSubCount > 0, (el) =>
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
          ))
          .when(showPanelIcons, (el) => el.child(
            h_flex()
              .id("panel-git")
              .h(27)
              .px(showPanelLabels ? 8 : 7)
              .gap(5)
              .flex_none()
              .items_center()
              .rounded(7)
              .cursor_pointer()
              .text_size(12)
              .bg(gitOn ? t.selected : t.chrome)
              .text_color(gitOn ? t.foreground : t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip(tr("切换右侧 Git 面板（变更与提交树）· Ctrl+点击打开全屏双栏视图", "Toggle Git sidebar (changes & commit graph) · Ctrl+Click for full diff tab"))
              .on_mouse_down("left", stop)
              .on_click((e, cx) => {
                if (e?.modifiers?.control || e?.modifiers?.shift) {
                  openDiffTab(space?.id);
                  return;
                }
                if (gitPanelOn) {
                  this.choosePanel(space, null, cx);
                } else if (diffActive) {
                  const activeDiffTab = shown.find((tb) => tb.active && allPanes.some((p) => p.tab === tb.id && p.mod === "plus-diff"));
                  if (activeDiffTab) {
                    closeTabKeepSpace(activeDiffTab.id, { skipConfirm: true });
                  }
                  this.choosePanel(space, "changes", cx);
                } else {
                  this.choosePanel(space, "changes", cx);
                }
              })
              .child(svg("mods/plus-tabs/assets/git-branch.svg").size(13.5))
              .when(showPanelLabels, (el) => el.child("Git"))
              .when(showPanelLabels && changeCount > 0, (el) =>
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
          ))
          .when(w?.buttons, (el) =>
            el.child(
              h_flex()
                .ml(compact ? 0 : 10)
                .gap(compact ? 4 : 6)
                .flex_none()
                .items_center()
                .child(button("minimize", windows ? svg("mods/plus-tabs/assets/win-min.svg").size(captionIconSize) : "−", () => run("window.minimize"), tr("最小化", "Minimize"), !windows, captionSize))
                .child(button("maximize", windows ? svg(`mods/plus-tabs/assets/${w.maximized ? "win-restore" : "win-max"}.svg`).size(captionIconSize) : "□", () => run("window.maximize"), w.maximized ? tr("向下还原", "Restore") : tr("最大化", "Maximize"), !windows, captionSize))
                .child(button("close-window", windows ? svg("mods/plus-tabs/assets/win-close.svg").size(captionIconSize) : svg("mods/plus-tabs/assets/close.svg").size(13), () => run("window.close"), tr("关闭窗口", "Close Window"), !windows, captionSize)),
            ),
          ),
      );
  }
}
