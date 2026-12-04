import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView, ScrollHandle } from "gpui-base";
import { mkdir, writeFile } from "fs/promises";
import {
  agents,
  appHome,
  spaces,
  panes,
  hc,
  run,
  theme,
  props,
  closeOverlay,
  openOverlay,
  shared,
  setShared,
  notify,
  nextCommand,
  checking,
} from "herdr";
import {
  baseName,
  dockSessionsToSidebar,
  effectiveSpaceFolder,
  openSessionsTab,
  openViewerTabOrPane,
  sendToActiveAgent,
  setSpaceFolderOverride,
  shortPath,
  toNativePath,
  toSlash,
  withAlpha,
} from "./shared/utils.js";
import { getLang, tr } from "./shared/i18n.js";
import { isPanelTabVisible, isWindowActive, isWindowVisible, lruSet, withBgSlot } from "./shared/perf-guard.js";
import { buildInteractiveLaunch } from "./shared/cli-collab.js";
import {
  AGENT_DEFS,
  agentDef,
  buildCrossAgentHandoffPrompt,
  buildResumeArgv,
  deleteSessionRecord,
  formatResumeCommand,
  formatSessionMarkdown,
  listAllSessions,
  readSessionTranscript,
  safeSlug,
  supportsFork,
} from "./shared/session-client.js";

const I = (name) => `mods/plus-sessions/assets/${name}.svg`;
const STARRED_KEY = "plus.sessions.starred";
const TITLES_KEY = "plus.sessions.titles";
const ACTION_KEY = "plus.sessions.action";
const ROW_PAGE_SIZE = 80;

function relativeTime(ms) {
  if (!ms) return "";
  const diff = Math.max(0, Date.now() - ms);
  const min = Math.floor(diff / 60000);
  if (min < 1) return tr("刚刚", "just now");
  if (min < 60) return tr(`${min}分前`, `${min}m ago`);
  const hr = Math.floor(min / 60);
  if (hr < 24) return tr(`${hr}小时前`, `${hr}h ago`);
  const day = Math.floor(hr / 24);
  if (day < 30) return tr(`${day}天前`, `${day}d ago`);
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function sessionKey(s) {
  return `${s?.agent ?? ""}:${s?.id ?? ""}`;
}

export default class PlusSessions extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.instanceId = `ps-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    this.lastActionAt = shared(ACTION_KEY)?.at ?? 0;
    this.isOverlay = Boolean(p.overlay);
    this.dockedMode = Boolean(p.docked);
    this.width = this.dockedMode ? 380 : 980;
    this.mobileStep = "list"; // In compact/docked mode: "list" | "detail"

    this.scope = p.scope ?? "all"; // "workspace" | "all"
    this.agentFilter = p.agent ?? "all";
    this.starredOnly = false;
    this.includeArchived = false;
    this.machine = p.machine !== undefined ? p.machine : (spaces().find((s) => s.active)?.machine ?? null);
    this.machines = [];

    this.query = "";
    this.searchFocused = false;
    this.lang = getLang();
    this.rebuildingInput = false;
    this.searchInput = this.createSearchInput("");

    this.renamingKey = null;
    this.renameInput = this.createRenameInput("");

    this.sessions = [];
    this.sessionsRev = 0;
    this.lastReloadAt = 0;
    this.pendingReload = false;
    this.lastAgentSig = "";
    this.lastWsFolder = "";
    this.visCacheKey = "";
    this.visCacheList = [];
    this.agentStats = AGENT_DEFS.map((a) => ({ ...a, installed: false, count: 0 }));
    this.loading = true;
    this.loadedOnce = false;
    this.wasVisible = false;
    this.rowLimit = ROW_PAGE_SIZE;
    this.reloading = false;
    this.error = null;

    this.selectedIdx = 0;
    this.selectedKey = null;
    this.transcriptCache = new Map();
    this.detailRequests = new Map();
    this.detailReqGen = 0;
    this.loadingDetailKey = null;
    this.turnLimit = 24;
    this.expandedThinking = new Set();
    this.handoffOpen = false;
    this.copiedTag = null;
    this.confirmDeleteKey = null;

    this.listScroll = ScrollHandle.new();
    this.detailScroll = ScrollHandle.new();
    this.handle = cx.focus_handle();

    if (checking()) {
      this.loading = false;
      return;
    }
    cx.timer.every(3000, (cx) => this.refreshIfDue(cx));

    if (this.isOverlay) {
      cx.timer.after(150, () => this.searchInput.focus());
    }

    this.wasVisible = this.isVisible() && isWindowVisible();
    if (this.wasVisible) this.loadInitialData(cx);
    else this.loading = false;

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") this.handle.focus();
        else if (cmd === "refresh") this.reload(cx, { fresh: true });
        cx.notify();
      }
    });
  }

  createSearchInput(value = "") {
    const inp = InputState.new({
      placeholder: tr(
        "搜索对话标题、提示词、项目名或分支…",
        "Search title, prompt, project, or branch…",
      ),
      value,
    });
    inp.on("focus", (_e, cx) => {
      this.searchFocused = true;
      cx.notify();
    });
    inp.on("blur", (_e, cx) => {
      this.searchFocused = false;
      cx.notify();
    });
    inp.on("change", (_e, cx) => {
      this.query = inp.value();
      this.rowLimit = ROW_PAGE_SIZE;
      this.selectedIdx = 0;
      cx.notify();
    });
    inp.on("submit", (_e, cx) => {
      const sel = this.currentSession();
      if (sel) this.resumeSession(sel, { place: "tab" }, cx);
    });
    return inp;
  }

  createRenameInput(value = "") {
    const inp = InputState.new({
      placeholder: tr("输入自定义备注标题…", "Custom session title…"),
      value,
    });
    inp.on("submit", (_e, cx) => this.commitRename(cx));
    return inp;
  }

  isVisible() {
    if (this.isOverlay) return true;
    if (this.dockedMode) return isPanelTabVisible("sessions");
    const tab = spaces().find((s) => s.active)?.tabs?.find((t) => t.active);
    return Boolean(tab && panes().some((p) => p.tab === tab.id && p.mod === "plus-sessions"));
  }

  loadInitialData(cx, { defer = false } = {}) {
    this.reload(cx, { defer });
    cx.spawn(async (asyncCx) => {
      if (defer) await asyncCx.sleep(0);
      if (!isWindowVisible() || !this.isVisible()) return;
      await this.loadMachines();
      asyncCx.notify();
    });
  }

  async loadMachines() {
    try {
      const r = await hc(["machine", "ls", "--json"]);
      if (r.code === 0) {
        this.machines = (JSON.parse(r.stdout).machines ?? [])
          .filter((m) => !m.temporary && m.state === "connected")
          .map((m) => m.name);
      }
    } catch {}
  }

  activeWorkspaceFolder() {
    const p = props();
    const sp = spaces();
    const onMachine = (s) => (s.machine ?? null) === this.machine;
    const target = sp.find((s) => s.id === p?.spaceId && onMachine(s))
      ?? sp.find((s) => s.active && onMachine(s))
      ?? sp.find(onMachine);
    const propsFolder = p?.folder && (p.machine ?? null) === this.machine ? p.folder : "";
    return effectiveSpaceFolder(target, panes()) || propsFolder || "";
  }

  agentSig() {
    return (agents() ?? []).map((a) => `${a.address}:${a.status}`).sort().join("|");
  }

  refreshIfDue(cx) {
    if (!this.isVisible() || !isWindowVisible() || this.reloading) return;
    const sig = this.agentSig();
    const ws = this.scope === "workspace" ? toSlash(this.activeWorkspaceFolder()).toLowerCase() : "";
    const agentChanged = sig !== this.lastAgentSig;
    const workspaceChanged = this.scope === "workspace" && ws !== this.lastWsFolder;
    if (agentChanged || workspaceChanged || Date.now() - this.lastReloadAt >= (isWindowActive() ? 4000 : 8000)) {
      this.reload(cx, { silent: true, fresh: agentChanged });
    }
  }

  recomputeAgentCounts(installedMap = null) {
    this.agentStats = AGENT_DEFS.map((def) => {
      const prev = this.agentStats.find((x) => x.key === def.key);
      const installed = installedMap ? Boolean(installedMap.get(def.key)?.installed) : Boolean(prev?.installed);
      const count = this.sessions.filter((s) => s.agent === def.key && (this.includeArchived || !s.archived)).length;
      return { ...def, installed, count };
    });
    if (this.agentFilter !== "all") {
      const activeAg = this.agentStats.find((a) => a.key === this.agentFilter);
      if (!activeAg || activeAg.count === 0) {
        this.agentFilter = "all";
        this.rowLimit = ROW_PAGE_SIZE;
      }
    }
  }

  reload(cx, { silent = false, fresh = false, defer = false } = {}) {
    if (!cx?.spawn) return;
    if (this.reloading) {
      this.pendingReload = {
        silent: this.pendingReload ? this.pendingReload.silent && silent : silent,
        fresh: Boolean(this.pendingReload?.fresh || fresh),
      };
      return;
    }
    if (!isWindowVisible() || !this.isVisible()) {
      this.loading = false;
      this.wasVisible = false;
      return;
    }
    cx.spawn(async (asyncCx) => {
      const cache = this.transcriptCache;
      const scope = this.scope;
      const rev = this.sessionsRev;
      const isCurrent = () => cache === this.transcriptCache && scope === this.scope && rev === this.sessionsRev;
      let canNotify = !defer;
      try {
        this.reloading = true;
        this.loading = !silent && this.sessions.length === 0;
        this.error = null;
        if (defer) {
          await asyncCx.sleep(0);
          canNotify = true;
          if (!isWindowVisible() || !this.isVisible()) {
            this.wasVisible = false;
            return;
          }
          if (!isCurrent()) return;
        } else if (this.loading) {
          asyncCx.notify();
        }
        const machine = this.machine;
        const agentSig = this.agentSig();
        const cwd = scope === "workspace" ? this.activeWorkspaceFolder() : "";
        const ws = toSlash(cwd).toLowerCase();
        const list = () => listAllSessions({ cwd, includeArchived: true, limit: 260, on: machine, fresh });
        let res;
        if (machine) {
          const slot = await withBgSlot(() => {
            if (isCurrent() && isWindowVisible() && this.isVisible()) return list();
          }, { priority: "normal", maxHoldMs: 12000, label: "sessions.list" });
          res = slot.value;
        } else {
          res = await list();
        }
        if (!res || !isCurrent()) return;
        this.sessions = res.sessions ?? [];
        this.sessionsRev++;
        this.lastReloadAt = Date.now();
        this.lastAgentSig = agentSig;
        this.lastWsFolder = ws;
        this.visCacheKey = "";
        const byKey = new Map((res.agents ?? []).map((a) => [a.key, a]));
        this.recomputeAgentCounts(byKey);
        this.loadedOnce = true;
        this.ensureSelectionLoaded(asyncCx);
      } catch (e) {
        if (isCurrent()) this.error = String(e?.message ?? e);
      } finally {
        this.loading = false;
        this.reloading = false;
        const nextOpts = this.pendingReload;
        this.pendingReload = false;
        if (nextOpts || cache !== this.transcriptCache) {
          this.reload(asyncCx, { ...nextOpts, defer: !canNotify });
        }
        if (canNotify) asyncCx.notify();
      }
    });
  }

  starredSet() {
    const arr = shared(STARRED_KEY);
    return new Set(Array.isArray(arr) ? arr : []);
  }

  customTitles() {
    const obj = shared(TITLES_KEY);
    return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : {};
  }

  displayTitle(s) {
    const custom = this.customTitles()[sessionKey(s)];
    return custom || s?.title || s?.id || "";
  }

  toggleStar(s, cx) {
    const k = sessionKey(s);
    const set = this.starredSet();
    if (set.has(k)) set.delete(k);
    else set.add(k);
    setShared(STARRED_KEY, [...set]);
    cx?.notify();
  }

  startRename(s, cx) {
    const k = sessionKey(s);
    this.renamingKey = k;
    if (this.isCompact()) this.mobileStep = "detail";
    this.renameInput.set_value(this.displayTitle(s));
    cx?.timer?.after(60, () => this.renameInput.focus());
    cx?.notify();
  }

  commitRename(cx) {
    if (!this.renamingKey) return;
    const val = this.renameInput.value().trim();
    const cur = { ...this.customTitles() };
    if (val) cur[this.renamingKey] = val;
    else delete cur[this.renamingKey];
    setShared(TITLES_KEY, cur);
    this.renamingKey = null;
    cx?.notify();
  }

  sessionPreferences() {
    const starsArr = shared(STARRED_KEY);
    const titlesObj = this.customTitles();
    return { starsSet: new Set(Array.isArray(starsArr) ? starsArr : []), titlesObj };
  }

  visibleSessions({ starsSet, titlesObj } = this.sessionPreferences()) {
    const q = this.query.trim().toLowerCase();
    const wsFolder = this.scope === "workspace" ? toSlash(this.activeWorkspaceFolder()).toLowerCase() : "";
    const key = JSON.stringify([
      this.sessionsRev, this.scope, this.agentFilter, this.starredOnly, this.includeArchived,
      q, wsFolder, [...starsSet], titlesObj,
    ]);
    if (key === this.visCacheKey) return this.visCacheList;

    const filtered = this.sessions.filter((s) => {
      if (!this.includeArchived && s.archived) return false;
      if (this.agentFilter !== "all" && s.agent !== this.agentFilter) return false;
      const k = sessionKey(s);
      if (this.starredOnly && !starsSet.has(k) && !s.starred && !s.pinned) return false;
      if (wsFolder) {
        const scwd = toSlash(s.cwd || "").toLowerCase();
        if (!scwd || (scwd !== wsFolder && !scwd.startsWith(wsFolder + "/"))) return false;
      }
      if (q) {
        const title = titlesObj[k] || s.title || "";
        const hay = `${title} ${s.preview || ""} ${s.project || ""} ${s.cwd || ""} ${s.git_branch || ""} ${s.model || ""} ${s.id} ${s.agent}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      const sa = starsSet.has(sessionKey(a)) || a.pinned ? 1 : 0;
      const sb = starsSet.has(sessionKey(b)) || b.pinned ? 1 : 0;
      if (sa !== sb) return sb - sa;
      return (b.updated_at || 0) - (a.updated_at || 0);
    });
    this.visCacheKey = key;
    this.visCacheList = filtered;
    return filtered;
  }

  currentSession(list = this.visibleSessions()) {
    if (!list.length) return null;
    if (this.selectedKey) {
      const idx = list.findIndex((s) => sessionKey(s) === this.selectedKey);
      if (idx >= 0) {
        this.selectedIdx = idx;
        return list[idx];
      }
    }
    this.selectedIdx = Math.max(0, Math.min(this.selectedIdx, list.length - 1));
    const chosen = list[this.selectedIdx] ?? null;
    const key = chosen ? sessionKey(chosen) : null;
    if (key !== this.selectedKey) this.turnLimit = 24;
    this.selectedKey = key;
    return chosen;
  }

  selectSession(s, idx, cx, openMobileDetail = false) {
    this.selectedIdx = idx;
    if (sessionKey(s) !== this.selectedKey) this.turnLimit = 24;
    this.selectedKey = sessionKey(s);
    this.handoffOpen = false;
    this.confirmDeleteKey = null;
    if (openMobileDetail && this.isCompact()) {
      this.mobileStep = "detail";
    }
    this.ensureSelectionLoaded(cx, s);
    cx?.notify();
  }

  ensureSelectionLoaded(cx, sel) {
    if (!cx?.spawn || !isWindowVisible() || !this.isVisible()) return;
    if (sel === undefined) sel = this.currentSession();
    if (!sel) return;
    const k = sessionKey(sel);
    const cache = this.transcriptCache;
    const cached = cache.get(k);
    const version = `${sel.updated_at || 0}:${sel.size_bytes || 0}:${sel.message_count || 0}`;
    if (cached?.version === version) {
      lruSet(cache, k, cached, 24);
      return;
    }
    if (this.detailRequests.get(k)?.version === version) return;
    const gen = ++this.detailReqGen;
    const request = { version };
    this.detailRequests.set(k, request);
    const machine = this.machine;
    this.loadingDetailKey = k;
    cx.spawn(async (cx) => {
      let yielded = false;
      try {
        if (cache !== this.transcriptCache || !isWindowVisible() || !this.isVisible()) return;
        const detail = await readSessionTranscript(sel, { on: machine, maxMessages: 100 }).catch((e) => ({
          summary: sel, turns: [], error: String(e?.message ?? e),
        }));
        yielded = true;
        if (cache === this.transcriptCache && this.detailRequests.get(k) === request &&
            (gen === this.detailReqGen || this.selectedKey === k)) {
          lruSet(cache, k, { version, detail }, 24);
        }
      } finally {
        if (this.detailRequests.get(k) === request) this.detailRequests.delete(k);
        if (gen === this.detailReqGen) this.loadingDetailKey = null;
        if (yielded) cx.notify();
      }
    });
  }

  openSessionContextMenu(s) {
    if (!s) return;
    const k = sessionKey(s);
    const isStarred = this.starredSet().has(k) || s.starred || s.pinned;
    openOverlay({
      mod: "plus-menu",
      kind: "popup",
      width: 244,
      height: 330,
      props: {
        tab: "session",
        target: {
          ownerId: this.instanceId,
          session: s,
          displayTitle: this.displayTitle(s),
          isStarred,
          supportsFork: supportsFork(s.agent),
          resumeCmd: formatResumeCommand(s),
          machine: this.machine,
        },
      },
    });
  }

  consumeMenuAction(act, cx) {
    const s = act.session;
    if (!s) return;
    switch (act.type) {
      case "resume":
        this.resumeSession(s, { place: act.place || "tab", fork: Boolean(act.fork) }, cx);
        break;
      case "star":
        this.toggleStar(s, cx);
        break;
      case "rename":
        this.selectedKey = sessionKey(s);
        this.startRename(s, cx);
        break;
      case "export":
        cx.spawn(async (cx) => await this.exportMarkdown(s, cx));
        break;
      case "delete-now":
        this.executeDelete(s, cx);
        break;
    }
  }

  isCompact() {
    return this.dockedMode || (this.width > 0 && this.width < 640);
  }

  close() {
    if (this.isOverlay) closeOverlay(props().overlay);
  }

  findMatchingSpace(cwd) {
    const ps = panes();
    const sp = spaces().filter((s) => (s.machine ?? null) === this.machine);
    if (!cwd) return sp.find((s) => s.active) ?? sp[0] ?? null;
    const want = toSlash(cwd).toLowerCase();
    return sp.find((s) => toSlash(effectiveSpaceFolder(s, ps)).toLowerCase() === want) ?? null;
  }

  resumeSession(s, { place = "tab", fork = false } = {}, cx) {
    if (!s) return;
    const st = this.agentStats.find((a) => a.key === s.agent);
    if (st && !st.installed) {
      this.handoffOpen = true;
      notify({
        title: tr(`${st.name} 尚未安装`, `${st.name} is not installed`),
        body: tr(
          "已展开「跨 Agent 接力」，可将该会话无缝移交至其他已安装 Agent 继续执行。",
          "Opened Cross-Agent Handoff so you can continue this session in an installed agent.",
        ),
        level: "info",
        timeout: 4000,
      });
      cx?.notify();
      return;
    }

    const argv = buildResumeArgv(s, { fork });
    const title = this.displayTitle(s).slice(0, 32) || agentDef(s.agent).name;
    const folder = s.cwd || this.activeWorkspaceFolder();

    if (this.isOverlay) this.close();

    if (place === "split") {
      run("terminal.open", {
        place: "right",
        name: title,
        ...(folder ? { folder } : {}),
        argv,
      });
      return;
    }

    const matchedSpace = this.findMatchingSpace(folder);
    if (matchedSpace) {
      run("space.select", { id: matchedSpace.id });
      run("tab.new", {
        name: title,
        space: matchedSpace.id,
        ...(folder ? { folder } : {}),
        argv,
      });
    } else if (folder) {
      run("space.new", {
        name: baseName(folder) || title,
        folder,
        tab: title,
        argv,
        ...(this.machine ? { machine: this.machine } : {}),
      });
      cx?.timer?.after(350, () => {
        const created = spaces().find((sp) => sp.active);
        if (created && !this.machine) setSpaceFolderOverride(created.id, folder);
      });
    } else {
      const activeSpace = spaces().find((sp) => sp.active);
      run("tab.new", {
        name: title,
        space: activeSpace?.id,
        argv,
      });
    }
  }

  async handoffToAgent(s, targetKey, cx) {
    const k = sessionKey(s);
    const detail = this.transcriptCache.get(k)?.detail ?? (await readSessionTranscript(s, { on: this.machine, maxMessages: 60 }));
    const promptText = buildCrossAgentHandoffPrompt(detail);

    if (targetKey === "active-terminal") {
      const ok = await sendToActiveAgent(promptText, null, { switchFocus: true });
      if (ok && this.isOverlay) this.close();
      return;
    }

    const targetDef = agentDef(targetKey);
    const folder = s.cwd || this.activeWorkspaceFolder();
    let taskMsg = promptText;

    if (!this.machine) {
      try {
        const dir = `${appHome()}/data/handoffs`;
        await mkdir(dir, { recursive: true });
        const filePath = `${dir}/handoff-${s.agent}-${safeSlug(s.id.slice(0, 12))}.md`;
        await writeFile(filePath, formatSessionMarkdown(detail), "utf8");
        taskMsg = tr(
          `请先阅读历史会话交接记录文件 "${toNativePath(filePath)}"，了解之前在 ${agentDef(s.agent).name} 中的上下文与进度，然后继续协助我推进该项目。`,
          `Read the session handoff transcript at "${toNativePath(filePath)}" to catch up on the prior ${agentDef(s.agent).name} session, then help me continue.`,
        );
      } catch {}
    }

    const runCmd =
      targetKey === "codex"
        ? ["codex", "--no-daemon"]
        : targetKey === "antigravity"
          ? ["agy"]
          : [targetKey];
    const { argv } = buildInteractiveLaunch({ key: targetKey, run: runCmd }, { role: "interactive", task: taskMsg });

    this.handoffOpen = false;
    if (this.isOverlay) this.close();

    const matchedSpace = this.findMatchingSpace(folder);
    const tabTitle = `${targetDef.name} ← ${this.displayTitle(s).slice(0, 20)}`;
    if (matchedSpace) {
      run("space.select", { id: matchedSpace.id });
      run("tab.new", {
        name: tabTitle,
        space: matchedSpace.id,
        ...(folder ? { folder } : {}),
        argv,
      });
    } else {
      run("space.new", {
        name: baseName(folder) || tabTitle,
        ...(folder ? { folder } : {}),
        tab: tabTitle,
        argv,
        ...(this.machine ? { machine: this.machine } : {}),
      });
    }
    cx?.notify();
  }

  async exportMarkdown(s, cx) {
    try {
      const k = sessionKey(s);
      const detail = this.transcriptCache.get(k)?.detail ?? (await readSessionTranscript(s, { on: this.machine, maxMessages: 200 }));
      const md = formatSessionMarkdown(detail);
      const exportDir = `${appHome()}/data/exports`;
      await mkdir(exportDir, { recursive: true });
      const fileName = `${s.agent}-${safeSlug(this.displayTitle(s))}-${s.id.slice(0, 8)}.md`;
      const fullPath = `${exportDir}/${fileName}`;
      await writeFile(fullPath, md, "utf8");
      if (this.isOverlay) this.close();
      openViewerTabOrPane({ root: exportDir, file: fileName, forceNewTab: true });
      notify({
        title: tr("已导出对话 Markdown", "Exported Session Markdown"),
        body: toNativePath(fullPath),
        level: "success",
        timeout: 3000,
      });
    } catch (e) {
      notify({
        title: tr("导出失败", "Export failed"),
        body: String(e?.message ?? e),
        level: "error",
      });
    }
    cx?.notify();
  }

  deleteSessionWithSingleConfirm(s, cx) {
    const k = sessionKey(s);
    if (this.confirmDeleteKey !== k) {
      this.confirmDeleteKey = k;
      cx.timer.after(3200, (cx) => {
        if (this.confirmDeleteKey === k) {
          this.confirmDeleteKey = null;
          cx.notify();
        }
      });
      cx.notify();
      return;
    }
    this.confirmDeleteKey = null;
    this.executeDelete(s, cx);
  }

  executeDelete(s, cx) {
    const k = sessionKey(s);
    const machine = this.machine;
    cx.spawn(async (cx) => {
      try {
        if (!await deleteSessionRecord(s, { on: machine })) throw new Error(tr("删除失败", "Delete failed"));
        if (machine === this.machine) {
          this.transcriptCache.delete(k);
          this.detailRequests.delete(k);
          this.sessions = this.sessions.filter((x) => sessionKey(x) !== k);
          this.sessionsRev++;
          if (this.selectedKey === k) {
            this.selectedKey = null;
            if (this.isCompact()) this.mobileStep = "list";
          }
          this.recomputeAgentCounts();
          this.ensureSelectionLoaded(cx);
          this.reload(cx, { silent: true, fresh: true });
        }
        notify({ title: tr("已删除对话记录", "Conversation deleted"), level: "info", timeout: 1800 });
      } catch (e) {
        notify({
          title: tr("删除失败", "Failed to delete conversation"),
          body: String(e?.message ?? e),
          level: "error",
        });
      }
      cx.notify();
    });
  }

  onKeyDown(e, cx) {
    const list = this.visibleSessions();
    if (e.key === "escape") {
      if (this.renamingKey) {
        this.renamingKey = null;
        cx.stop_propagation();
        cx.notify();
        return;
      }
      if (this.handoffOpen) {
        this.handoffOpen = false;
        cx.stop_propagation();
        cx.notify();
        return;
      }
      if (this.isCompact() && this.mobileStep === "detail") {
        this.mobileStep = "list";
        cx.stop_propagation();
        cx.notify();
        return;
      }
      if (this.isOverlay) {
        this.close();
        cx.stop_propagation();
      }
      return;
    }
    if (this.renamingKey) return;

    if ((e.key === "down" || e.key === "up") && list.length) {
      const next = e.key === "down"
        ? Math.min(list.length - 1, this.selectedIdx + 1)
        : Math.max(0, this.selectedIdx - 1);
      if (next >= this.rowLimit) this.rowLimit = Math.ceil((next + 1) / ROW_PAGE_SIZE) * ROW_PAGE_SIZE;
      this.selectSession(list[next], next, cx, false);
      this.listScroll.scroll_to_item(next);
      cx.stop_propagation();
    } else if (e.key === "enter" && !this.searchFocused && list[this.selectedIdx]) {
      const place = e.modifiers?.control || e.modifiers?.shift ? "split" : "tab";
      this.resumeSession(list[this.selectedIdx], { place }, cx);
      cx.stop_propagation();
    } else if ((e.key === "r" || e.key === "R") && (e.modifiers?.control || e.modifiers?.platform)) {
      this.reload(cx, { fresh: true });
      cx.stop_propagation();
    }
  }

  agentIcon(def, size = 14, color = null) {
    const t = theme();
    if (!def?.icon) return svg(I("sparkles")).size(size).text_color(color || t.foreground);
    return def.tint
      ? svg(def.icon).size(size).flex_none().text_color(color || def.color || t.foreground)
      : image(def.icon).size(size).flex_none();
  }

  iconBtn(t, id, iconName, tip, onClick) {
    return div()
      .id(id)
      .size(28)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(7)
      .text_color(t.muted)
      .cursor_pointer()
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick)
      .child(svg(I(iconName)).size(13.5));
  }

  renderWindowControls(t) {
    if (this.isOverlay) {
      return h_flex()
        .gap(4)
        .flex_none()
        .items_center()
        .child(
          h_flex()
            .id("sess-open-tab")
            .px(7)
            .h(24)
            .gap(4)
            .items_center()
            .rounded(5)
            .text_size(11)
            .text_color(t.muted)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click(() => {
              this.close();
              openSessionsTab();
            })
            .child(svg(I("columns")).size(12))
            .child(tr("固定标签", "Pin Tab")),
        )
        .child(
          div()
            .id("sess-esc")
            .px(6)
            .h(24)
            .flex()
            .items_center()
            .rounded(5)
            .text_size(11)
            .text_color(t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click(() => this.close())
            .child("Esc"),
        );
    }
    if (!this.dockedMode) {
      return h_flex()
        .id("sess-dock-right")
        .px(7)
        .h(24)
        .gap(4)
        .flex_none()
        .items_center()
        .rounded(5)
        .text_size(11)
        .text_color(t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => dockSessionsToSidebar())
        .child(svg(I("panel-right")).size(12.5))
        .child(tr("停靠右侧", "Dock Right"));
    }
    return null;
  }

  renderSearchAndFilters(t, compact) {
    const shownAgents = this.agentStats.filter((ag) => ag.count > 0);
    const totalCount = this.sessions.filter((s) => this.includeArchived || !s.archived).length;

    const pill = (id, active, contentEl, onClick, tip = null) =>
      h_flex()
        .id(id)
        .h(24)
        .px(8)
        .gap(4)
        .flex_none()
        .items_center()
        .rounded(6)
        .text_size(11.5)
        .cursor_pointer()
        .border_1()
        .border_color(active ? withAlpha(t.accent, "66") : t.border)
        .bg(active ? withAlpha(t.accent, "20") : t.raised)
        .text_color(active ? t.foreground : t.muted)
        .when(Boolean(tip), (el) => el.tooltip(tip))
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(onClick)
        .child(contentEl);

    return v_flex()
      .p(compact ? 8 : 10)
      .gap(7)
      .flex_none()
      .border_b(1)
      .border_color(t.border)
      .bg(t.surface)
      // Top Row: Search Input lifted directly to the top + compact action buttons
      .child(
        h_flex()
          .gap(5)
          .items_center()
          .child(
            h_flex()
              .flex_1()
              .h(32)
              .px(9)
              .gap(6)
              .items_center()
              .rounded(7)
              .border_1()
              .border_color(this.searchFocused ? t.accent : t.input)
              .bg(t.background)
              .child(svg(I("search")).size(13).text_color(t.dim))
              .child(Input.new(this.searchInput).flex_1().text_size(12.5).text_color(t.foreground)),
          )
          .child(
            div()
              .id("sess-refresh")
              .size(30)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .rounded(7)
              .text_color(t.muted)
              .cursor_pointer()
              .tooltip(tr("刷新对话列表 (Ctrl+R)", "Refresh conversations (Ctrl+R)"))
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => this.reload(cx, { fresh: true }))
              .child(
                this.loading
                  ? svg(I("spinner")).size(13).text_color(t.working).spin(900)
                  : svg(I("refresh")).size(13.5),
              ),
          )
          .when(this.dockedMode, (el) =>
            el
              .child(
                this.iconBtn(
                  t,
                  "sess-expand-tab",
                  "columns",
                  tr("在全屏双栏标签页中打开", "Open in full dual-pane tab"),
                  () => openSessionsTab(),
                ),
              )
              .child(
                this.iconBtn(
                  t,
                  "sess-close-dock",
                  "close",
                  tr("关闭右侧面板", "Close side panel"),
                  () => run("layout.hide", { id: "panel" }),
                ),
              ),
          )
          .when(!this.dockedMode && compact && this.isOverlay, (el) =>
            el.child(this.iconBtn(t, "sess-compact-esc", "close", "Esc", () => this.close())),
          ),
      )
      // Scope & Machine Filter Row
      .child(
        h_flex()
          .gap(5)
          .flex_wrap()
          .items_center()
          .child(
            pill(
              "scope-all",
              this.scope === "all",
              tr("全部项目", "All Projects"),
              (_e, cx) => {
                if (this.scope === "all") return;
                this.scope = "all";
                this.rowLimit = ROW_PAGE_SIZE;
                this.selectedIdx = 0;
                cx.notify();
                this.reload(cx, { silent: this.sessions.length > 0 });
              },
            ),
          )
          .child(
            pill(
              "scope-ws",
              this.scope === "workspace",
              tr("当前目录", "Current Dir"),
              (_e, cx) => {
                if (this.scope === "workspace") return;
                this.scope = "workspace";
                this.rowLimit = ROW_PAGE_SIZE;
                this.selectedIdx = 0;
                cx.notify();
                this.reload(cx, { silent: this.sessions.length > 0 });
              },
              this.activeWorkspaceFolder() || tr("过滤当前工作区目录", "Filter by current workspace folder"),
            ),
          )
          .child(
            pill(
              "filter-star",
              this.starredOnly,
              h_flex()
                .gap(3.5)
                .items_center()
                .child(svg(I("star")).size(11).text_color(this.starredOnly ? t.ansi3 : t.dim))
                .child(tr("收藏", "Starred")),
              (_e, cx) => {
                this.starredOnly = !this.starredOnly;
                this.rowLimit = ROW_PAGE_SIZE;
                this.selectedIdx = 0;
                cx.notify();
              },
            ),
          )
          .child(
            pill(
              "filter-arch",
              this.includeArchived,
              tr("含归档", "Archived"),
              (_e, cx) => {
                this.includeArchived = !this.includeArchived;
                this.rowLimit = ROW_PAGE_SIZE;
                this.recomputeAgentCounts();
                cx.notify();
              },
            ),
          )
          .when(this.machines.length > 0, (el) =>
            el.children(
              [null, ...this.machines.slice(0, 2)].map((m) =>
                pill(
                  `sess-mach-${m ?? "local"}`,
                  (this.machine ?? null) === m,
                  m ?? tr("本机", "Local"),
                  (_e, cx) => {
                    if (this.machine === m) return;
                    this.machine = m;
                    this.rowLimit = ROW_PAGE_SIZE;
                    this.sessions = [];
                    this.sessionsRev++;
                    this.transcriptCache = new Map();
                    this.detailRequests.clear();
                    this.loadingDetailKey = null;
                    this.loadedOnce = false;
                    this.selectedIdx = 0;
                    this.selectedKey = null;
                    this.reload(cx);
                    cx.notify();
                  },
                ),
              ),
            ),
          ),
      )
      // Agent Filter Row — ONLY renders agents that actually have conversations (`count > 0`)!
      .when(shownAgents.length > 0, (el) =>
        el.child(
          h_flex()
            .gap(5)
            .flex_wrap()
            .items_center()
            .child(
              pill(
                "ag-filter-all",
                this.agentFilter === "all",
                tr(`全部 (${totalCount})`, `All (${totalCount})`),
                (_e, cx) => {
                  this.agentFilter = "all";
                  this.rowLimit = ROW_PAGE_SIZE;
                  this.selectedIdx = 0;
                  cx.notify();
                },
              ),
            )
            .children(
              shownAgents.map((ag) => {
                const on = this.agentFilter === ag.key;
                return pill(
                  `ag-filter-${ag.key}`,
                  on,
                  h_flex()
                    .gap(4)
                    .items_center()
                    .child(this.agentIcon(ag, 12))
                    .child(compact ? ag.name.split(" ")[0] : ag.name)
                    .child(div().text_size(10.5).text_color(t.muted).child(String(ag.count))),
                  (_e, cx) => {
                    this.agentFilter = on ? "all" : ag.key;
                    this.rowLimit = ROW_PAGE_SIZE;
                    this.selectedIdx = 0;
                    cx.notify();
                  },
                );
              }),
            ),
        ),
      );
  }

  renderSessionRow(t, s, idx, isSelected, compact, starsSet, titlesObj) {
    const def = agentDef(s.agent);
    const k = sessionKey(s);
    const isStarred = starsSet.has(k) || s.starred || s.pinned;
    const title = titlesObj[k] || s.title || s.id || "";

    return v_flex()
      .id(`sess-row-${idx}-${s.id}`)
      .px(10)
      .py(8)
      .mx(6)
      .my(2)
      .gap(4)
      .flex_none()
      .rounded(8)
      .cursor_pointer()
      .border_1()
      .border_color(isSelected ? withAlpha(t.accent, "80") : "#00000000")
      .bg(isSelected ? t.selected : "#00000000")
      .hover((st) => st.bg(isSelected ? t.selected : t.hover))
      .on_click((_e, cx) => this.selectSession(s, idx, cx, true))
      .on_mouse_down("left", (e, cx) => {
        if (e.click_count === 2) {
          cx.stop_propagation();
          this.resumeSession(s, { place: "tab" }, cx);
        }
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.selectSession(s, idx, cx, false);
        this.openSessionContextMenu(s);
      })
      .child(
        h_flex()
          .gap(7)
          .items_center()
          .child(this.agentIcon(def, 14))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(12.8)
              .font_medium()
              .text_color(t.foreground)
              .child(title),
          )
          .when(Boolean(isStarred), (el) =>
            el.child(svg(I("star")).size(12).flex_none().text_color(t.ansi3)),
          )
          .child(
            div()
              .flex_none()
              .text_size(11)
              .text_color(t.dim)
              .child(relativeTime(s.updated_at)),
          ),
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .text_size(11)
          .text_color(t.dim)
          .when(Boolean(s.project || s.cwd), (el) =>
            el.child(
              h_flex()
                .gap(3)
                .items_center()
                .max_w(compact ? 140 : 165)
                .child(svg(I("folder")).size(11).flex_none())
                .child(div().truncate().child(s.project || shortPath(s.cwd))),
            ),
          )
          .when(Boolean(s.git_branch), (el) =>
            el.child(
              h_flex()
                .gap(3)
                .items_center()
                .max_w(95)
                .child(svg(I("branch")).size(10.5).flex_none())
                .child(div().truncate().child(s.git_branch)),
            ),
          )
          .when(Boolean(s.branched), (el) =>
            el.child(
              div()
                .px(4)
                .rounded(4)
                .bg(withAlpha(t.ansi5, "22"))
                .text_size(10)
                .text_color(t.ansi5)
                .child(tr("分支树", "Tree")),
            ),
          )
          .when(Boolean(s.archived), (el) =>
            el.child(
              div()
                .px(4)
                .rounded(4)
                .bg(t.raised)
                .text_size(10)
                .text_color(t.dim)
                .child(tr("已归档", "Archived")),
            ),
          )
          .child(div().flex_1())
          .when(s.message_count > 0, (el) =>
            el.child(div().text_size(10.5).text_color(t.dim).child(`${s.message_count} ${tr("条", "msgs")}`)),
          ),
      );
  }

  renderEmptyHint(t) {
    return v_flex()
      .p(20)
      .gap(6)
      .items_center()
      .text_color(t.dim)
      .child(div().text_size(13).text_color(t.muted).child(tr("没有匹配的对话记录", "No matching conversations")))
      .child(
        div()
          .text_size(11.5)
          .child(
            this.scope === "workspace"
              ? tr("当前目录暂无历史会话，可点击上方「全部项目」查看跨项目记录。", "No sessions in this folder yet. Switch to 'All Projects' above.")
              : tr("尝试清空搜索关键词或切换筛选条件。", "Try clearing the search query or switching filters."),
          ),
      );
  }

  renderDetailPane(t, s, compact) {
    const winCtrls = !compact ? this.renderWindowControls(t) : null;

    if (!s) {
      return v_flex()
        .flex_1()
        .size_full()
        .bg(t.background)
        .when(Boolean(winCtrls), (el) =>
          el.child(h_flex().px(14).pt(10).justify_end().child(winCtrls)),
        )
        .child(
          v_flex()
            .flex_1()
            .items_center()
            .justify_center()
            .gap(8)
            .text_color(t.dim)
            .child(svg(I("messages")).size(28).text_color(t.dim))
            .child(
              div()
                .text_size(13)
                .child(tr("选择左侧一条历史对话以预览上下文或右键管理", "Select or right-click a conversation on the left")),
            ),
        );
    }

    const def = agentDef(s.agent);
    const k = sessionKey(s);
    const isStarred = this.starredSet().has(k) || s.starred || s.pinned;
    const detail = this.transcriptCache.get(k)?.detail;
    const turns = detail?.turns ?? [];
    const visibleTurns = turns.slice(-this.turnLimit);
    const earlierCount = turns.length - visibleTurns.length;
    const loadingTurns = !detail && (this.loadingDetailKey === k || this.detailRequests.has(k));
    const resumeCmd = formatResumeCommand(s);
    const installedAgents = this.agentStats.filter((a) => a.installed);

    const actionBtn = (id, iconName, labelText, onClick, { primary = false, danger = false, tip = null } = {}) =>
      h_flex()
        .id(id)
        .h(27)
        .px(9)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded(7)
        .text_size(12)
        .font_medium()
        .cursor_pointer()
        .when(Boolean(tip), (el) => el.tooltip(tip))
        .border_1()
        .border_color(primary ? t.solid : danger ? withAlpha(t.blocked, "66") : t.input)
        .bg(primary ? t.solid : danger ? withAlpha(t.blocked, "18") : t.raised)
        .text_color(primary ? t.solid_foreground : danger ? t.blocked : t.foreground)
        .hover((st) => (primary ? st.opacity(0.9) : st.bg(t.hover)))
        .on_click(onClick)
        .when(Boolean(iconName), (el) => el.child(svg(I(iconName)).size(12.5)))
        .child(labelText);

    return v_flex()
      .flex_1()
      .min_w(0)
      .min_h(0)
      .size_full()
      .bg(t.background)
      // Detail Header
      .child(
        v_flex()
          .id("sess-detail-head")
          .p(compact ? 10 : 14)
          .gap(8)
          .flex_none()
          .border_b(1)
          .border_color(t.border)
          .bg(t.surface)
          .on_mouse_down("right", (_e, cx) => {
            cx.stop_propagation();
            this.openSessionContextMenu(s);
          })
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .when(compact, (el) =>
                el.child(
                  div()
                    .id("sess-back-list")
                    .size(25)
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(6)
                    .cursor_pointer()
                    .text_color(t.muted)
                    .hover((st) => st.bg(t.hover).text_color(t.foreground))
                    .on_click((_e, cx) => {
                      this.mobileStep = "list";
                      cx.notify();
                    })
                    .child(svg(I("chevron-left")).size(14)),
                ),
              )
              .child(this.agentIcon(def, 16))
              .child(
                this.renamingKey === k
                  ? h_flex()
                      .flex_1()
                      .gap(6)
                      .items_center()
                      .child(
                        h_flex()
                          .flex_1()
                          .h(28)
                          .px(8)
                          .items_center()
                          .rounded(6)
                          .border_1()
                          .border_color(t.accent)
                          .bg(t.background)
                          .child(Input.new(this.renameInput).flex_1().text_size(13).text_color(t.foreground)),
                      )
                      .child(actionBtn("sess-rename-save", "check", tr("保存", "Save"), (_e, cx) => this.commitRename(cx), { primary: true }))
                  : div()
                      .flex_1()
                      .min_w(0)
                      .truncate()
                      .text_size(14)
                      .font_semibold()
                      .text_color(t.foreground)
                      .child(this.displayTitle(s)),
              )
              .child(
                div()
                  .id("sess-star-btn")
                  .size(25)
                  .flex()
                  .items_center()
                  .justify_center()
                  .rounded(6)
                  .cursor_pointer()
                  .text_color(isStarred ? t.ansi3 : t.dim)
                  .tooltip(isStarred ? tr("取消收藏", "Unstar") : tr("收藏置顶", "Star conversation"))
                  .hover((st) => st.bg(t.hover))
                  .on_click((_e, cx) => this.toggleStar(s, cx))
                  .child(svg(I("star")).size(13.5)),
              )
              .child(
                div()
                  .id("sess-rename-btn")
                  .size(25)
                  .flex()
                  .items_center()
                  .justify_center()
                  .rounded(6)
                  .cursor_pointer()
                  .text_color(t.dim)
                  .tooltip(tr("修改会话备注标题", "Edit display title"))
                  .hover((st) => st.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => this.startRename(s, cx))
                  .child(svg(I("square-pen")).size(13)),
              )
              .when(Boolean(winCtrls), (el) => el.child(winCtrls)),
          )
          // Metadata badges row
          .child(
            h_flex()
              .gap(8)
              .flex_wrap()
              .items_center()
              .text_size(11.5)
              .text_color(t.muted)
              .child(div().px(6).py(1).rounded(4).bg(t.raised).text_color(t.foreground).child(def.name))
              .when(Boolean(s.model), (el) =>
                el.child(div().px(6).py(1).rounded(4).bg(t.raised).text_color(t.muted).child(s.model)),
              )
              .when(Boolean(s.cwd), (el) =>
                el.child(
                  h_flex()
                    .gap(4)
                    .items_center()
                    .text_color(t.dim)
                    .tooltip(s.cwd)
                    .child(svg(I("folder")).size(11.5))
                    .child(shortPath(s.cwd)),
                ),
              )
              .when(Boolean(s.git_branch), (el) =>
                el.child(
                  h_flex()
                    .gap(3)
                    .items_center()
                    .text_color(t.dim)
                    .child(svg(I("branch")).size(11))
                    .child(s.git_branch),
                ),
              )
              .child(div().text_color(t.dim).child(`ID: ${s.id.slice(0, 12)}`)),
          )
          // Action Buttons Row
          .child(
            h_flex()
              .gap(6)
              .flex_wrap()
              .items_center()
              .child(
                actionBtn(
                  "sess-act-resume",
                  "play",
                  tr("恢复对话", "Resume"),
                  (_e, cx) => this.resumeSession(s, { place: "tab" }, cx),
                  { primary: true, tip: `${resumeCmd} (Enter)` },
                ),
              )
              .child(
                actionBtn(
                  "sess-act-split",
                  "split-right",
                  tr("右侧分屏恢复", "Split Right"),
                  (_e, cx) => this.resumeSession(s, { place: "split" }, cx),
                  { tip: tr("在当前标签右侧分屏启动恢复 (Ctrl+Enter)", "Resume in right split (Ctrl+Enter)") },
                ),
              )
              .when(supportsFork(s.agent), (el) =>
                el.child(
                  actionBtn(
                    "sess-act-fork",
                    "git-fork",
                    tr("分支派生", "Fork"),
                    (_e, cx) => this.resumeSession(s, { place: "tab", fork: true }, cx),
                    { tip: formatResumeCommand(s, { fork: true }) },
                  ),
                ),
              )
              .child(
                actionBtn(
                  "sess-act-handoff",
                  "sparkles",
                  tr("跨 Agent 接力 ▾", "Handoff ▾"),
                  (_e, cx) => {
                    this.handoffOpen = !this.handoffOpen;
                    cx.notify();
                  },
                  { tip: tr("将此会话上下文移交至其他已安装 Agent 继续执行", "Continue this conversation inside another coding agent") },
                ),
              )
              .child(
                actionBtn(
                  "sess-act-export",
                  "file-text",
                  tr("导出 Markdown", "Export .md"),
                  (_e, cx) => cx.spawn(async (asyncCx) => this.exportMarkdown(s, asyncCx)),
                  { tip: tr("导出完整对话并在 Markdown 阅读器中打开", "Export transcript and open in Markdown Viewer") },
                ),
              )
              .child(
                actionBtn(
                  "sess-act-copy",
                  this.copiedTag === k ? "check" : "copy",
                  this.copiedTag === k ? tr("已复制命令", "Copied") : tr("复制命令", "Copy Cmd"),
                  (_e, cx) => {
                    cx.write_to_clipboard(resumeCmd);
                    this.copiedTag = k;
                    cx.notify();
                  },
                  { tip: resumeCmd },
                ),
              )
              .child(
                actionBtn(
                  "sess-act-del",
                  "trash",
                  this.confirmDeleteKey === k ? tr("确认删除", "Confirm Delete") : tr("删除", "Delete"),
                  (_e, cx) => this.deleteSessionWithSingleConfirm(s, cx),
                  { danger: true, tip: tr("右键菜单中也可一键删除", "Click again to confirm, or right-click a row to delete directly") },
                ),
              ),
          )
          // Cross-Agent Handoff Drawer
          .when(this.handoffOpen, (el) =>
            el.child(
              v_flex()
                .p(10)
                .gap(7)
                .rounded(8)
                .border_1()
                .border_color(withAlpha(t.accent, "55"))
                .bg(withAlpha(t.accent, "10"))
                .child(
                  div()
                    .text_size(11.5)
                    .text_color(t.muted)
                    .child(
                      tr(
                        "选择目标智能体：将自动生成结构化历史交接摘要并在对应项目目录拉起新会话：",
                        "Pick a target agent to receive a structured Markdown context handoff in this project directory:",
                      ),
                    ),
                )
                .child(
                  h_flex()
                    .gap(6)
                    .flex_wrap()
                    .items_center()
                    .children(
                      installedAgents.map((ag) =>
                        h_flex()
                          .id(`handoff-to-${ag.key}`)
                          .h(26)
                          .px(9)
                          .gap(5)
                          .items_center()
                          .rounded(6)
                          .border_1()
                          .border_color(t.border)
                          .bg(t.raised)
                          .text_size(12)
                          .text_color(t.foreground)
                          .cursor_pointer()
                          .hover((st) => st.bg(t.hover))
                          .on_click((_e, cx) => cx.spawn(async (asyncCx) => this.handoffToAgent(s, ag.key, asyncCx)))
                          .child(this.agentIcon(ag, 12.5))
                          .child(tr(`移交至 ${ag.name}`, `Continue in ${ag.name}`)),
                      ),
                    )
                    .child(
                      h_flex()
                        .id("handoff-to-active-term")
                        .h(26)
                        .px(9)
                        .gap(5)
                        .items_center()
                        .rounded(6)
                        .border_1()
                        .border_color(t.border)
                        .bg(t.raised)
                        .text_size(12)
                        .text_color(t.foreground)
                        .cursor_pointer()
                        .hover((st) => st.bg(t.hover))
                        .on_click((_e, cx) => cx.spawn(async (asyncCx) => this.handoffToAgent(s, "active-terminal", asyncCx)))
                        .child(svg(I("send")).size(12))
                        .child(tr("发送到当前终端", "Send to Active Terminal")),
                    ),
                ),
            ),
          ),
      )
      // Transcript Timeline Body
      .child(
        v_flex()
          .id("sess-detail-scroll")
          .flex_1()
          .min_h(0)
          .p(compact ? 10 : 14)
          .gap(10)
          .overflow_y_scrollbar()
          .track_scroll(this.detailScroll)
          .when(earlierCount > 0, (el) =>
            el.child(
              div()
                .id("sess-show-earlier")
                .p(8)
                .rounded(6)
                .text_size(12)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((st) => st.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => {
                  this.turnLimit += 30;
                  cx.notify();
                })
                .child(tr(`显示更早的 ${earlierCount} 条消息…`, `Show ${earlierCount} earlier messages…`)),
            ),
          )
          .when(loadingTurns, (el) =>
            el.child(
              h_flex()
                .p(16)
                .gap(8)
                .items_center()
                .text_size(12.5)
                .text_color(t.muted)
                .child(svg(I("spinner")).size(13).text_color(t.working).spin(900))
                .child(tr("正在读取会话上下文…", "Loading conversation transcript…")),
            ),
          )
          .when(!loadingTurns && turns.length === 0, (el) =>
            el.child(
              v_flex()
                .p(16)
                .gap(6)
                .rounded(8)
                .border_1()
                .border_color(t.border)
                .bg(t.surface)
                .child(
                  div()
                    .text_size(12.5)
                    .text_color(t.muted)
                    .child(
                      s.preview ||
                        tr(
                          "暂无可展示的正文轮次，可直接点击上方「恢复对话」在终端中打开。",
                          "No text turns extracted. Click Resume above to open in terminal.",
                        ),
                    ),
                )
                .child(div().text_size(11.5).text_color(t.dim).child(`CLI: ${resumeCmd}`)),
            ),
          )
          .children(
            visibleTurns.map((turn, idx) => {
              const i = earlierCount + idx;
              const isUser = turn.role === "user";
              const thinkKey = `${k}#${i}`;
              const showThink = this.expandedThinking.has(thinkKey);
              const rawText = (turn.text || "").slice(0, 6000);

              return v_flex()
                .id(`turn-${k}-${i}`)
                .p(11)
                .gap(6)
                .flex_none()
                .rounded(9)
                .border_1()
                .border_color(isUser ? withAlpha(t.accent, "44") : t.border)
                .bg(isUser ? withAlpha(t.accent, "0d") : t.surface)
                .child(
                  h_flex()
                    .gap(7)
                    .items_center()
                    .child(
                      div()
                        .px(6)
                        .py(1)
                        .rounded(4)
                        .text_size(10.5)
                        .font_semibold()
                        .bg(isUser ? withAlpha(t.accent, "26") : t.raised)
                        .text_color(isUser ? t.accent : t.foreground)
                        .child(isUser ? tr("用户 User", "User") : def.name),
                    )
                    .when(Boolean(turn.model), (el) =>
                      el.child(div().text_size(10.5).text_color(t.dim).child(turn.model)),
                    )
                    .when(Boolean(turn.tools?.length), (el) =>
                      el.child(
                        div()
                          .px(5)
                          .py(1)
                          .rounded(4)
                          .bg(t.raised)
                          .text_size(10.5)
                          .text_color(t.muted)
                          .child(
                            `${tr("工具", "Tools")}: ${turn.tools.slice(0, 4).join(", ")}${turn.tools.length > 4 ? ` +${turn.tools.length - 4}` : ""}`,
                          ),
                      ),
                    )
                    .child(div().flex_1())
                    .when(Boolean(turn.thinking), (el) =>
                      el.child(
                        div()
                          .id(`think-toggle-${k}-${i}`)
                          .px(6)
                          .py(1)
                          .rounded(4)
                          .text_size(10.5)
                          .text_color(t.dim)
                          .cursor_pointer()
                          .hover((st) => st.bg(t.hover).text_color(t.foreground))
                          .on_click((_e, cx) => {
                            showThink ? this.expandedThinking.delete(thinkKey) : this.expandedThinking.add(thinkKey);
                            cx.notify();
                          })
                          .child(showThink ? tr("收起思考 ▴", "Hide Thinking ▴") : tr("展开思考 ▾", "Thinking ▾")),
                      ),
                    )
                    .when(Boolean(turn.timestamp), (el) =>
                      el.child(div().text_size(10.5).text_color(t.dim).child(relativeTime(turn.timestamp))),
                    ),
                )
                .when(Boolean(turn.thinking) && showThink, (el) =>
                  el.child(
                    div()
                      .p(8)
                      .rounded(6)
                      .bg(t.background)
                      .border_l(2)
                      .border_color(t.dim)
                      .text_size(11.5)
                      .text_color(t.muted)
                      .child(turn.thinking.slice(0, 2000)),
                  ),
                )
                .when(Boolean(rawText), (el) =>
                  el.child(
                    div()
                      .text_size(12.6)
                      .text_color(t.foreground)
                      .child(TextView.markdown(`md-turn-${k}-${i}`, rawText).raw_html(false).selectable(true)),
                  ),
                );
            }),
          ),
      );
  }

  render(cx) {
    const visible = this.isVisible() && isWindowVisible();
    const becameVisible = visible && !this.wasVisible;
    this.wasVisible = visible;
    if (!checking() && becameVisible) {
      if (!this.loadedOnce) this.loadInitialData(cx, { defer: true });
      else this.reload(cx, { silent: true, defer: true });
    }
    if (!checking() && this.lang !== getLang() && !this.rebuildingInput && cx?.spawn) {
      this.rebuildingInput = true;
      cx.spawn(async (cx) => {
        try {
          await cx.sleep(1);
          const qVal = this.searchInput?.value?.() ?? "";
          const wasFocused = this.searchFocused;
          const oldSearch = this.searchInput;
          const nextSearch = this.createSearchInput(qVal);
          this.searchInput = nextSearch;
          if (wasFocused) nextSearch.focus();
          oldSearch?.release?.();

          const rVal = this.renameInput?.value?.() ?? "";
          const oldRename = this.renameInput;
          this.renameInput = this.createRenameInput(rVal);
          oldRename?.release?.();

          this.lang = getLang();
        } finally {
          this.rebuildingInput = false;
          cx.notify();
        }
      });
    }
    const t = theme();
    const act = shared(ACTION_KEY);
    if (act && act.at && act.at !== this.lastActionAt && act.ownerId === this.instanceId) {
      this.lastActionAt = act.at;
      cx.spawn(async (asyncCx) => {
        await asyncCx.sleep(0);
        this.consumeMenuAction(act, asyncCx);
      });
    }

    const compact = this.isCompact();
    const prefs = this.sessionPreferences();
    const list = this.visibleSessions(prefs);
    const selected = this.currentSession(list);
    if (visible) this.ensureSelectionLoaded(cx, selected);

    const listColumn = v_flex()
      .w(compact ? "100%" : 360)
      .flex_none()
      .min_h(0)
      .h_full()
      .bg(t.surface)
      .when(!compact, (el) => el.border_r(1).border_color(t.border))
      .child(this.renderSearchAndFilters(t, compact))
      .child(
        v_flex()
          .id("sess-list-scroll")
          .flex_1()
          .min_h(0)
          .py(4)
          .overflow_y_scrollbar()
          .track_scroll(this.listScroll)
          .when(this.loading && list.length === 0, (el) =>
            el.child(
              h_flex()
                .p(18)
                .gap(8)
                .items_center()
                .text_size(12.5)
                .text_color(t.muted)
                .child(svg(I("spinner")).size(13).text_color(t.working).spin(900))
                .child(tr("正在扫描各智能体本地对话库…", "Scanning local agent session stores…")),
            ),
          )
          .when(!this.loading && list.length === 0, (el) => el.child(this.renderEmptyHint(t)))
          .children(
            list.slice(0, this.rowLimit).map((s, idx) =>
              this.renderSessionRow(t, s, idx, selected && sessionKey(s) === sessionKey(selected), compact, prefs.starsSet, prefs.titlesObj),
            ),
          )
          .when(list.length > this.rowLimit, (el) =>
            el.child(
              div()
                .id("sess-show-more")
                .mx(8)
                .px(8)
                .py(6)
                .rounded(5)
                .cursor_pointer()
                .text_size(12)
                .text_color(t.muted)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => {
                  this.rowLimit += ROW_PAGE_SIZE;
                  cx.notify();
                })
                .child(tr("显示更多", "Show more")),
            ),
          ),
      );

    return h_flex()
      .id("plus-sessions-root")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.onKeyDown(e, cx))
      .on_size_change((sz, cx) => {
        if (sz?.width && Math.abs(sz.width - this.width) > 8) {
          this.width = sz.width;
          cx.notify();
        }
      })
      .size_full()
      .min_h(0)
      .bg(this.isOverlay ? t.popover : t.background)
      .text_color(t.foreground)
      .child(
        compact
          ? this.mobileStep === "detail" && selected
            ? this.renderDetailPane(t, selected, true)
            : listColumn
          : h_flex()
              .size_full()
              .min_h(0)
              .child(listColumn)
              .child(this.renderDetailPane(t, selected, false)),
      );
  }
}
