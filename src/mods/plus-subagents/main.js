import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle, Popup } from "gpui-base";
import {
  agents,
  terminals,
  panes,
  spaces,
  focused,
  knownAgents,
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
  dockSubagentsToSidebar,
  effectiveSpaceFolder,
  openSubagentPeek,
  openSubagentsTab,
  shortPath,
  withAlpha,
} from "./shared/utils.js";
import { getLang, tr } from "./shared/i18n.js";
import {
  backoffMultiplier,
  isPanelTabVisible,
  isWindowVisible,
  pressureLevel,
  recordTimerTick,
  withBgSlot,
} from "./shared/perf-guard.js";
import {
  daemonHcKeys,
  daemonHcList,
  daemonHcRead,
  getCollabLedger,
  getCollabMcpStatus,
  installCollabMcp,
  resetReviewerWorker,
} from "./shared/herd-client.js";
import {
  checkCliCollabSkills,
  COLLAB_REVIEW_HISTORY_KEY,
  findInstalledAgent,
  getCollabRoles,
  isReviewerEnabled,
  launchPlannerTab,
  loadCliModels,
  normalizeCliKey,
  reanchorPlannerTerminal,
  reviewBlockedSubagentInstant,
  sendMessageToTerminal,
  setCollabRoles,
  setReviewerEnabled,
  spawnSubagentWorker,
  syncCliCollabSkills,
  syncHcTemplates,
} from "./shared/cli-collab.js";
import {
  createPopupToggleGuard,
  renderRoleConfigPopover,
  renderRoleTriggerCard,
} from "./shared/collab-picker.js";

const I = (name) => `mods/plus-subagents/assets/${name}.svg`;
const KNOWN_CACHE_KEY = "new-menu.agents";

function stripAnsi(raw) {
  return String(raw ?? "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\r/g, "");
}

function cliIcon(program, size, color) {
  if (!program?.icon) return svg(I("terminal")).size(size).flex_none().text_color(color);
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(color)
    : image(program.icon).size(size).flex_none();
}

function inferRole(t) {
  const roleLabel = String(t.labels?.role || "").toLowerCase();
  if (t.template === "executor" || roleLabel === "executor") return { key: "executor", zh: "执行者", en: "Executor" };
  if (t.template === "reviewer" || roleLabel === "reviewer") return { key: "reviewer", zh: "审核者", en: "Reviewer" };
  if (t.parent) return { key: "sub", zh: "子智能体", en: "Sub-agent" };
  if (t.hasChildren || String(t.name || "").startsWith("规划") || String(t.name || "").startsWith("Planner")) {
    return { key: "planner", zh: "规划者", en: "Planner" };
  }
  return { key: "agent", zh: "智能体", en: "Agent" };
}

function statusMeta(st, state, t) {
  if (state === "finished") return { text: tr("已结束", "Finished"), color: t.dim };
  if (st === "working") return { text: tr("运行中", "Working"), color: t.working };
  if (st === "blocked") return { text: tr("待确认", "Blocked"), color: t.blocked };
  if (st === "done") return { text: tr("已完成", "Done"), color: t.done };
  if (st === "error") return { text: tr("错误", "Error"), color: t.ansi1 };
  if (st === "idle") return { text: tr("空闲", "Idle"), color: t.muted };
  return { text: tr("运行中", "Live"), color: t.dim };
}

export default class PlusSubagents extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.isOverlay = Boolean(p.overlay);
    this.dockedMode = Boolean(p.docked);
    this.width = this.dockedMode ? 380 : 980;
    this.mobileStep = "list"; // In compact/docked mode: "list" | "detail"

    this.scope = "workspace"; // "workspace" | "all"
    this.showFinished = false;
    this.pickingRole = null; // "planner" | "executor" | "reviewer" | null
    this.popupGuard = createPopupToggleGuard();
    this.spawnOpen = false;
    this.spawnRole = "executor";
    this.spawnParent = "auto"; // "auto" | "none" | terminal address
    this.spawning = false;
    this.launchingPlanner = false;
    this.syncingSkills = false;
    this.configuringMcp = false;
    this.modelsLoading = false;
    this.resettingReviewer = false;
    this.reanchoring = false;
    this.skillsState = { claude: false, agents: false };
    this.mcpState = null;

    const activeMachine = spaces().find((s) => s.active)?.machine ?? null;
    this.installedAgents = (shared(KNOWN_CACHE_KEY)?.[activeMachine ?? ""] ?? []).filter((a) => a.installed);
    this.allHcRecords = [];
    this.hcListLoading = false;
    this.hcListJson = "";
    this.wasVisible = false;
    this.lastHcAt = 0;
    this.lastScreenAt = 0;
    this.selectedAddr = shared("plus.subagents.select")?.terminal ?? null;
    this.lastSelectAt = shared("plus.subagents.select")?.at ?? 0;

    this.screenText = "";
    this.screenAddr = null;
    this.screenLoading = false;
    this.screenUpdatedAt = 0;
    this.plannerLedger = null;
    this.plannerLedgerAddr = null;
    this.sending = false;
    this.lang = getLang();
    this.rebuildingInput = false;
    this.spawnInput = this.createSpawnInput("");
    this.sendInput = this.createSendInput("");

    this.listScroll = ScrollHandle.new();
    this.screenScroll = ScrollHandle.new();
    this.handle = cx.focus_handle();

    if (checking()) return;

    this.refreshInstalled(activeMachine, cx);
    this.refreshModels(false, cx);
    if (isWindowVisible() && this.isVisible() && this.showFinished) this.refreshHcList(cx);
    cx.spawn(async (cx) => {
      this.skillsState = await checkCliCollabSkills();
      this.mcpState = await getCollabMcpStatus();
      cx.notify();
    });

    cx.timer.every(3000, (cx) => {
      recordTimerTick("plus-subagents.hc", 3000);
      if (!isWindowVisible() || !this.isVisible() || !this.showFinished || this.hcListLoading) return;
      if (Date.now() - this.lastHcAt < 3000 * backoffMultiplier()) return;
      this.refreshHcList(cx);
    });

    cx.timer.every(1000, (cx) => {
      const addr = this.selectedAddr;
      if (!isWindowVisible() || !this.isVisible() || !addr || this.screenLoading) return;
      if (Date.now() - this.lastScreenAt < 1000 * backoffMultiplier()) return;
      if (pressureLevel() >= 2 && this.screenAddr === addr && this.isCompact() && this.mobileStep === "list") return;
      const term = terminals().find((t) => t.address === addr);
      if (this.screenAddr !== addr) {
        if (term || this.findRecord(addr)) this.refreshScreen(addr, cx);
        return;
      }
      if (!term || term.state === "finished") return;
      const status = agents().find((a) => a.address === addr)?.status ?? term.status;
      if (status === "working" || status === "blocked") this.refreshScreen(addr, cx);
    });

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") {
          this.handle.focus();
          cx.notify();
        } else if (cmd === "refresh") {
          this.refreshHcList(cx);
          if (this.selectedAddr) this.refreshScreen(this.selectedAddr, cx);
        }
      }
    });
  }

  createSpawnInput(value = "") {
    const inp = InputState.new({
      placeholder: tr("输入派发给子智能体的任务，按 Enter 启动…", "Enter task for sub-agent, press Enter to spawn…"),
      value,
    });
    inp.on("submit", (_e, cx) => this.doSpawn(cx));
    return inp;
  }

  createSendInput(value = "") {
    const inp = InputState.new({
      placeholder: tr("向选中终端发送补充指令 (hc send)…", "Send follow-up message (hc send)…"),
      value,
    });
    inp.on("submit", (_e, cx) => this.doSend(cx));
    return inp;
  }

  isCompact() {
    return this.dockedMode || (this.width > 0 && this.width < 660);
  }

  isVisible() {
    if (this.isOverlay) return true;
    if (this.dockedMode) return isPanelTabVisible("subagents");
    const tab = spaces().find((s) => s.active)?.tabs?.find((t) => t.active);
    return Boolean(tab && panes().some((p) => p.tab === tab.id && p.mod === "plus-subagents"));
  }

  close() {
    if (this.isOverlay) closeOverlay(props().overlay);
  }

  refreshInstalled(machine, cx) {
    cx.spawn(async (cx) => {
      try {
        const list = await knownAgents({ on: machine });
        setShared(KNOWN_CACHE_KEY, { ...(shared(KNOWN_CACHE_KEY) ?? {}), [machine ?? ""]: list });
        this.installedAgents = list.filter((a) => a.installed);
        cx.notify();
      } catch {}
    });
  }

  refreshModels(forceRefresh = false, cx) {
    if (this.modelsLoading) return;
    this.modelsLoading = true;
    cx.spawn(async (cx) => {
      try {
        await loadCliModels({ refresh: forceRefresh });
      } catch {
      } finally {
        this.modelsLoading = false;
        cx.notify();
      }
    });
  }

  refreshHcList(cx) {
    if (this.hcListLoading || !isWindowVisible() || !this.isVisible()) return;
    this.hcListLoading = true;
    cx.spawn(async (cx) => {
      try {
        const { skipped, value: res } = await withBgSlot(async () => {
          if (!isWindowVisible() || !this.isVisible()) return;
          this.lastHcAt = Date.now();
          try {
            const dRes = await daemonHcList(true);
            if (dRes?.ok && Array.isArray(dRes.terminals)) {
              return { daemon: true, terminals: dRes.terminals };
            }
          } catch {}
          return await hc(["ls", "--all", "--json"]);
        }, { priority: "low", maxHoldMs: 8000, label: "subagents.ls" });
        if (skipped || !res) return;
        if (res.daemon) {
          const nextJson = JSON.stringify(res.terminals);
          if (nextJson !== this.hcListJson) {
            this.allHcRecords = res.terminals;
            this.hcListJson = nextJson;
            cx.notify();
          }
        } else if (res.code === 0 && res.stdout.trim() && res.stdout !== this.hcListJson) {
          const parsed = JSON.parse(res.stdout);
          this.allHcRecords = Array.isArray(parsed) ? parsed : (parsed.terminals ?? []);
          this.hcListJson = res.stdout;
          cx.notify();
        }
      } catch {
      } finally {
        this.hcListLoading = false;
      }
    });
  }

  refreshScreen(addr, cx) {
    if (!addr || this.screenLoading || !isWindowVisible() || !this.isVisible()) return;
    this.screenLoading = true;
    cx.spawn(async (cx) => {
      const prevText = this.screenText;
      const prevAddr = this.screenAddr;
      try {
        const { skipped, value: r } = await withBgSlot(async () => {
          if (this.selectedAddr !== addr || !isWindowVisible() || !this.isVisible()) return;
          this.lastScreenAt = Date.now();
          try {
            const dRes = await daemonHcRead(addr, 80);
            if (dRes?.ok && typeof dRes.text === "string") {
              return { code: 0, stdout: dRes.text, stderr: "" };
            }
          } catch {}
          return await hc(["read", "--lines", "80", addr]);
        }, { priority: "normal", maxHoldMs: 8000, label: "subagents.read" });
        if (skipped || !r) return;
        if (this.selectedAddr === addr) {
          this.screenAddr = addr;
          if (r.code === 0) {
            const clean = stripAnsi(r.stdout).trimEnd();
            this.screenText = clean || tr("(当前屏幕暂无输出)", "(No screen output yet)");
          } else {
            this.screenText = stripAnsi(r.stderr || r.stdout || tr("无法读取终端输出", "Failed to read terminal output"));
          }
          this.screenUpdatedAt = Date.now();
        }
      } catch (e) {
        if (this.selectedAddr === addr) {
          this.screenAddr = addr;
          this.screenText = String(e?.message ?? e);
        }
      } finally {
        this.screenLoading = false;
        if (this.screenText !== prevText || this.screenAddr !== prevAddr) cx.notify();
      }
    });
  }

  buildRecords() {
    const liveTerms = terminals();
    const allPanes = panes();
    const allAgents = agents();
    const allSpaces = spaces();
    const activeSpace = allSpaces.find((s) => s.active) ?? null;

    const paneByTerm = new Map();
    const tabToSpace = new Map();
    for (const s of allSpaces) {
      for (const tb of s.tabs ?? []) tabToSpace.set(tb.id, s);
    }
    for (const p of allPanes) {
      if (p.terminal) paneByTerm.set(p.terminal, p);
    }
    const agentByAddr = new Map(allAgents.map((a) => [a.address, a]));

    const map = new Map();
    for (const t of liveTerms) {
      const p = paneByTerm.get(t.address) ?? null;
      const a = agentByAddr.get(t.address) ?? null;
      const sp = p ? tabToSpace.get(p.tab) : null;
      map.set(t.address, {
        address: t.address,
        name: t.name || t.template || a?.tab_name || t.program?.name || t.address,
        template: t.template ?? null,
        labels: t.labels ?? {},
        parent: t.parent ?? null,
        state: t.state ?? "live",
        status: a?.status ?? t.status ?? null,
        program: t.program ?? a?.program ?? null,
        cwd: p?.cwd || t.cwd || "",
        pane: p?.pane ?? null,
        hasPane: Boolean(p),
        spaceId: sp?.id ?? a?.space ?? null,
        spaceName: sp?.name ?? a?.space_name ?? "",
        isAgent: Boolean(
          a ||
            t.program?.agent ||
            t.template === "executor" ||
            t.template === "reviewer" ||
            t.labels?.role === "executor" ||
            t.labels?.role === "reviewer",
        ),
      });
    }

    if (this.showFinished) {
      for (const r of this.allHcRecords) {
        const addr = r.address || r.id;
        if (!addr || map.has(addr)) continue;
        if (r.state !== "finished") continue;
        const isCollab =
          Boolean(r.parent) ||
          r.template === "executor" ||
          r.template === "reviewer" ||
          r.labels?.role === "executor" ||
          r.labels?.role === "reviewer";
        if (!isCollab) continue;
        map.set(addr, {
          address: addr,
          name: r.name || r.template || addr,
          template: r.template ?? null,
          labels: r.labels ?? {},
          parent: r.parent ?? null,
          state: "finished",
          status: r.status ?? null,
          program: null,
          cwd: r.cwd || "",
          pane: null,
          hasPane: false,
          spaceId: null,
          spaceName: "",
          isAgent: true,
        });
      }
    }

    // Resolve inherited spaceId from ancestor chain for background sub-agents
    const resolveSpaceId = (rec, seen = new Set()) => {
      if (!rec) return null;
      if (rec.spaceId) return rec.spaceId;
      if (!rec.parent || seen.has(rec.address)) return null;
      seen.add(rec.address);
      return resolveSpaceId(map.get(rec.parent), seen);
    };

    const parentsWithKids = new Set();
    for (const record of map.values()) {
      if (record.parent) parentsWithKids.add(record.parent);
    }
    const all = [...map.values()].map((r) => ({
      ...r,
      resolvedSpaceId: resolveSpaceId(r),
      hasChildren: parentsWithKids.has(r.address),
    }));

    const wsFolder = this.scope === "workspace" && activeSpace
      ? effectiveSpaceFolder(activeSpace, allPanes).replace(/\\/g, "/").toLowerCase()
      : "";
    const filtered = all.filter((r) => {
      const relevant = r.isAgent || Boolean(r.parent) || r.hasChildren;
      if (!relevant) return false;
      if (this.scope === "workspace" && activeSpace) {
        if (r.resolvedSpaceId) return r.resolvedSpaceId === activeSpace.id;
        // Include parentless executor/reviewer workers whose cwd matches active workspace
        const rcwd = (r.cwd || "").replace(/\\/g, "/").toLowerCase();
        if (wsFolder && rcwd) return rcwd === wsFolder || rcwd.startsWith(wsFolder + "/");
        return r.template === "executor" || r.template === "reviewer";
      }
      return true;
    });

    // Build flat tree rows
    const byAddr = new Map(filtered.map((r) => [r.address, r]));
    const childrenOf = new Map();
    for (const r of filtered) {
      if (r.parent && byAddr.has(r.parent)) {
        const arr = childrenOf.get(r.parent) ?? [];
        arr.push(r);
        childrenOf.set(r.parent, arr);
      }
    }

    const sortNodes = (arr) =>
      [...arr].sort((a, b) => {
        if ((a.state === "live") !== (b.state === "live")) return a.state === "live" ? -1 : 1;
        const pri = { blocked: 4, working: 3, done: 2, idle: 1 };
        return (pri[b.status] ?? 0) - (pri[a.status] ?? 0) || a.address.localeCompare(b.address);
      });

    const roots = sortNodes(filtered.filter((r) => !r.parent || !byAddr.has(r.parent)));
    const rows = [];
    const walk = (node, depth, prefix = "") => {
      rows.push({ node, depth, prefix });
      const kids = sortNodes(childrenOf.get(node.address) ?? []);
      kids.forEach((k, idx) => {
        const last = idx === kids.length - 1;
        walk(k, depth + 1, last ? "└─" : "├─");
      });
    };
    roots.forEach((r) => walk(r, 0, ""));
    return { rows, all: filtered, activeSpace };
  }

  findRecord(addr) {
    if (!addr) return null;
    const { all } = this.buildRecords();
    return all.find((x) => x.address === addr) ?? null;
  }

  refreshLedger(addr, cx) {
    if (!addr || !isWindowVisible() || !this.isVisible()) return;
    cx.spawn(async (cx) => {
      try {
        const res = await getCollabLedger(addr);
        if (this.selectedAddr === addr) {
          this.plannerLedgerAddr = addr;
          this.plannerLedger = res?.ok && res.ledger ? res.ledger : null;
          cx.notify();
        }
      } catch {}
    });
  }

  selectNode(node, cx, openDetail = false) {
    if (!node) return;
    this.selectedAddr = node.address;
    if (openDetail && this.isCompact()) this.mobileStep = "detail";
    this.refreshScreen(node.address, cx);
    if (!node.parent) {
      this.refreshLedger(node.address, cx);
    } else {
      this.plannerLedger = null;
      this.plannerLedgerAddr = null;
    }
    cx.notify();
  }

  pickRole(role, cliKey, cx) {
    const machine = spaces().find((s) => s.active)?.machine ?? null;
    const prev = getCollabRoles(this.installedAgents);
    const cliChanged = normalizeCliKey(prev[role]) !== normalizeCliKey(cliKey);
    const patch = {
      [role]: cliKey,
      ...(role === "reviewer" ? { reviewerEnabled: true } : {}),
      ...(cliChanged ? { models: { [role]: "" } } : {}),
    };
    setCollabRoles(patch);
    cx.notify();
    if (role === "executor" || role === "reviewer") {
      cx.spawn(async (cx) => {
        try {
          await syncHcTemplates({ installedAgents: this.installedAgents, on: machine });
          notify({
            title: tr("已同步 hc CLI 角色模板", "Synced hc CLI templates"),
            body: `${role} → ${cliKey}`,
            level: "success",
            timeout: 2000,
          });
        } catch (e) {
          notify({
            title: tr("同步模板失败", "Failed to sync templates"),
            body: String(e?.message ?? e),
            level: "error",
          });
        }
        cx.notify();
      });
    }
  }

  pickRoleModel(role, modelId, cx) {
    const machine = spaces().find((s) => s.active)?.machine ?? null;
    setCollabRoles({ models: { [role]: modelId || "" } });
    cx.notify();
    if (role === "executor" || role === "reviewer") {
      cx.spawn(async (cx) => {
        try {
          await syncHcTemplates({ installedAgents: this.installedAgents, on: machine });
        } catch {}
        cx.notify();
      });
    }
  }

  pickRoleEffort(role, effort, cx) {
    const machine = spaces().find((s) => s.active)?.machine ?? null;
    setCollabRoles({ efforts: { [role]: effort || "" } });
    cx.notify();
    if (role === "executor" || role === "reviewer") {
      cx.spawn(async (cx) => {
        try {
          await syncHcTemplates({ installedAgents: this.installedAgents, on: machine });
        } catch {}
        cx.notify();
      });
    }
  }

  pickRoleMode(role, mode, cx) {
    const machine = spaces().find((s) => s.active)?.machine ?? null;
    setCollabRoles({ modes: { [role]: mode || "review" } });
    cx.notify();
    if (role === "executor") {
      cx.spawn(async (cx) => {
        try {
          await syncHcTemplates({ installedAgents: this.installedAgents, on: machine });
        } catch {}
        cx.notify();
      });
    }
  }

  toggleReviewerRole(enabled, cx) {
    const machine = spaces().find((s) => s.active)?.machine ?? null;
    setReviewerEnabled(enabled);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await syncHcTemplates({ installedAgents: this.installedAgents, on: machine });
      } catch {}
      cx.notify();
    });
  }

  ensureScreenLoaded(cx) {
    if (!cx?.spawn || !this.selectedAddr) return;
    if (this.screenAddr === this.selectedAddr || this.screenLoading) return;
    this.refreshScreen(this.selectedAddr, cx);
  }

  doLaunchPlanner(cx) {
    if (this.launchingPlanner) return;
    this.launchingPlanner = true;
    const overlayId = this.isOverlay ? props()?.overlay : null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await launchPlannerTab({ installedAgents: this.installedAgents });
        if (res?.ok && overlayId) {
          closeOverlay(overlayId);
          return;
        }
      } finally {
        this.launchingPlanner = false;
        cx.notify();
      }
    });
  }

  doSpawn(cx) {
    if (this.spawning) return;
    const task = this.spawnInput.value().trim();
    if (!task) return;
    const activeSpace = spaces().find((s) => s.active) ?? null;
    const folder = effectiveSpaceFolder(activeSpace, panes());
    const machine = activeSpace?.machine ?? null;

    let parent = null;
    if (this.spawnParent === "auto") {
      const f = focused();
      if (f?.terminal) parent = f.terminal;
      else {
        const lead = agents().find((a) => !activeSpace || a.space === activeSpace.id);
        parent = lead?.address ?? null;
      }
    } else if (this.spawnParent !== "none") {
      parent = this.spawnParent;
    }

    this.spawning = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await spawnSubagentWorker({
          role: this.spawnRole,
          task,
          folder,
          machine,
          parent,
          installedAgents: this.installedAgents,
        });
        if (!res.ok) {
          notify({ title: tr("派发子智能体失败", "Spawn failed"), body: res.error, level: "error" });
        } else {
          this.spawnInput.set_value("");
          this.spawnOpen = false;
          const newAddr = res.terminal?.address || res.name;
          if (newAddr) {
            this.selectedAddr = newAddr;
            this.refreshScreen(newAddr, cx);
          }
          this.refreshHcList(cx);
          notify({
            title: tr(`已后台派发 ${this.spawnRole === "reviewer" ? "审核者" : "执行者"}`, `Spawned ${this.spawnRole}`),
            body: res.name,
            level: "success",
            timeout: 2400,
          });
        }
      } catch (e) {
        notify({ title: tr("派发失败", "Spawn failed"), body: String(e?.message ?? e), level: "error" });
      } finally {
        this.spawning = false;
        cx.notify();
      }
    });
  }

  doSend(cx) {
    if (this.sending || !this.selectedAddr) return;
    const text = this.sendInput.value().trim();
    if (!text) return;
    const target = this.selectedAddr;
    this.sending = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await sendMessageToTerminal(target, text);
        if (!res.ok) {
          notify({
            title: tr("发送指令失败", "Send failed"),
            body: stripAnsi(res.error || "failed"),
            level: "warning",
          });
        } else {
          this.sendInput.set_value("");
          notify({
            title: res.recovered
              ? tr(`已发送并触发回车 (${target})`, `Sent & submitted (${target})`)
              : tr(`已发送至 ${target}`, `Sent to ${target}`),
            level: "success",
            timeout: 1500,
          });
          cx.timer.after(500, (cx) => this.refreshScreen(target, cx));
        }
      } finally {
        this.sending = false;
        cx.notify();
      }
    });
  }

  doQuickSetupMcp(cx) {
    if (this.configuringMcp) return;
    this.configuringMcp = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const st = await installCollabMcp([]);
        if (st) this.mcpState = st;
        const labelOf = (k) =>
          k === "claude" ? "Claude" : k === "codex" ? "Codex" : k === "antigravity" ? "Antigravity" : k === "opencode" ? "OpenCode" : k;
        const okList = (st?.targets ?? []).filter((x) => x.configured).map((x) => labelOf(x.cli));
        const errList = (st?.targets ?? []).filter((x) => x.error);
        if (!st) {
          notify({ title: tr("MCP 配置失败", "MCP setup failed"), body: tr("plus-daemon 未运行", "plus-daemon unavailable"), level: "warning" });
        } else if (errList.length) {
          notify({
            title: tr("部分 CLI 配置 MCP 失败", "Some CLIs failed MCP setup"),
            body: errList.map((x) => `${labelOf(x.cli)}: ${x.error}`).join(" · "),
            level: "warning",
            timeout: 3600,
          });
        } else {
          notify({
            title: tr("已完成 MCP 快速配置", "MCP Quick Setup complete"),
            body: okList.length ? `${okList.join(" · ")} → ${st.endpoint || "http://127.0.0.1:17502/mcp"}` : st.endpoint || "",
            level: "success",
            timeout: 2800,
          });
        }
      } finally {
        this.configuringMcp = false;
        cx.notify();
      }
    });
  }

  doSyncSkills(cx) {
    if (this.syncingSkills) return;
    this.syncingSkills = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await syncCliCollabSkills({ installedAgents: this.installedAgents });
        await syncHcTemplates({ installedAgents: this.installedAgents });
        this.skillsState = await checkCliCollabSkills();
        notify({
          title: tr("已同步 CLI 协作 Skill 与模板", "Synced CLI Skills & hc Templates"),
          body: "~/.claude/skills & ~/.agents/skills",
          level: "success",
          timeout: 2600,
        });
      } catch (e) {
        notify({ title: tr("同步失败", "Sync failed"), body: String(e?.message ?? e), level: "error" });
      } finally {
        this.syncingSkills = false;
        cx.notify();
      }
    });
  }

  iconBtn(t, id, iconName, tip, onClick, { active = false } = {}) {
    return div()
      .id(id)
      .size(26)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(6)
      .text_color(active ? t.accent : t.muted)
      .when(active, (el) => el.bg(withAlpha(t.accent, "1c")))
      .cursor_pointer()
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click(onClick)
      .child(svg(I(iconName)).size(13));
  }

  renderRoleHeader(t, roles, compact) {
    const roleDropdown = (role, label, selectedKey, disabled = false) => {
      const open = this.pickingRole === role;
      const trigger = renderRoleTriggerCard({
        t,
        id: `sa-role-${role}`,
        role,
        roleLabel: label,
        cliKey: selectedKey,
        modelId: roles.models?.[role] || "",
        effort: roles.efforts?.[role] ?? (role === "reviewer" ? "low" : ""),
        mode: role === "reviewer" ? "decision" : roles.modes?.[role] || "review",
        disabled,
        open,
        installedAgents: this.installedAgents,
        compact,
        assetFn: I,
        onClick: (_e, cx) => {
          if (!open && this.popupGuard.shouldIgnoreReopen(role)) return;
          this.pickingRole = open ? null : role;
          cx.notify();
        },
      });
      return Popup.new(`sa-pop-${role}`, trigger).when(open, (el) =>
        el.content(
          renderRoleConfigPopover({
            t,
            idPrefix: "sa",
            role,
            roles,
            installedAgents: this.installedAgents,
            modelsLoading: this.modelsLoading,
            assetFn: I,
            onPickCli: (r, k, cx) => this.pickRole(r, k, cx),
            onPickModel: (r, m, cx) => this.pickRoleModel(r, m, cx),
            onPickEffort: (r, ef, cx) => this.pickRoleEffort(r, ef, cx),
            onPickMode: (r, md, cx) => this.pickRoleMode(r, md, cx),
            onToggleReviewer: (en, cx) => this.toggleReviewerRole(en, cx),
            onRefreshModels: (force, cx) => this.refreshModels(force, cx),
            onClose: (cx) => {
              this.popupGuard.markClosed(role);
              this.pickingRole = null;
              cx.notify();
            },
          }),
        ),
      );
    };

    const skillsReady = this.skillsState.claude || this.skillsState.agents;
    const mcpTargets = Array.isArray(this.mcpState?.targets) ? this.mcpState.targets : [];
    const mcpConfigured = mcpTargets.filter((x) => x.configured);
    const mcpReady = mcpConfigured.length > 0;

    return v_flex()
      .p(compact ? 8 : 10)
      .gap(7)
      .flex_none()
      .border_b(1)
      .border_color(t.border)
      .bg(t.surface)
      // Top title + window mode controls
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(svg(I("layers")).size(14).text_color(t.accent))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(13)
              .font_semibold()
              .text_color(t.foreground)
              .child(tr("子智能体与 CLI 协同", "Sub-agents & CLI Collab")),
          )
          .child(
            h_flex()
              .id("sa-quick-mcp")
              .h(22)
              .px(7)
              .gap(4)
              .flex_none()
              .items_center()
              .rounded(5)
              .border_1()
              .border_color(mcpReady ? withAlpha(t.ansi2, "55") : t.border)
              .bg(mcpReady ? withAlpha(t.ansi2, "16") : t.raised)
              .text_size(10.5)
              .text_color(mcpReady ? t.ansi2 : t.muted)
              .cursor_pointer()
              .tooltip(
                mcpReady
                  ? tr(
                      `herdr-collab MCP 已配置 (${mcpConfigured.map((x) => x.cli).join(", ")})，点击重新同步全部已安装 CLI`,
                      `herdr-collab MCP configured (${mcpConfigured.map((x) => x.cli).join(", ")}), click to resync installed CLIs`,
                    )
                  : tr("一键为已安装的 CLI 快速配置 herdr-collab MCP 服务端", "One-click setup of herdr-collab MCP for installed CLIs"),
              )
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.doQuickSetupMcp(cx))
              .child(
                this.configuringMcp
                  ? svg(I("spinner")).size(10.5).spin(900)
                  : svg(I(mcpReady ? "check" : "plus")).size(10.5),
              )
              .child("MCP"),
          )
          .child(
            h_flex()
              .id("sa-sync-skill")
              .h(22)
              .px(7)
              .gap(4)
              .flex_none()
              .items_center()
              .rounded(5)
              .border_1()
              .border_color(skillsReady ? withAlpha(t.ansi2, "55") : t.border)
              .bg(skillsReady ? withAlpha(t.ansi2, "16") : t.raised)
              .text_size(10.5)
              .text_color(skillsReady ? t.ansi2 : t.muted)
              .cursor_pointer()
              .tooltip(tr("同步 hc 角色模板与 CLI 原生协作 Skill", "Sync hc templates & CLI collab skills"))
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.doSyncSkills(cx))
              .child(
                this.syncingSkills
                  ? svg(I("spinner")).size(10.5).spin(900)
                  : svg(I(skillsReady ? "check" : "refresh")).size(10.5),
              )
              .child("Skill"),
          )
          .when(this.dockedMode, (el) =>
            el
              .child(this.iconBtn(t, "sa-expand", "columns", tr("在全屏双栏标签页打开", "Open in full dual-pane tab"), () => openSubagentsTab()))
              .child(this.iconBtn(t, "sa-close-dock", "close", tr("关闭右侧面板", "Close side panel"), () => run("layout.hide", { id: "panel" }))),
          )
          .when(this.isOverlay, (el) =>
            el
              .child(
                h_flex()
                  .id("sa-pin-tab")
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
                    openSubagentsTab();
                  })
                  .child(svg(I("columns")).size(12))
                  .child(tr("固定标签", "Pin Tab")),
              )
              .child(
                div()
                  .id("sa-esc")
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
              ),
          )
          .when(!this.dockedMode && !this.isOverlay, (el) =>
            el.child(
              h_flex()
                .id("sa-dock-right")
                .px(7)
                .h(24)
                .gap(4)
                .items_center()
                .rounded(5)
                .text_size(11)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click(() => dockSubagentsToSidebar())
                .child(svg(I("panel-right")).size(12.5))
                .child(tr("停靠右侧", "Dock Right")),
            ),
          ),
      )
      // Floating Dropdown Role Binding Row (Planner -> Executor + Reviewer)
      .child(
        h_flex()
          .gap(5)
          .flex_wrap()
          .items_center()
          .child(roleDropdown("planner", tr("规划", "Plan"), roles.planner, false))
          .child(div().text_size(11).text_color(t.dim).child("→"))
          .child(roleDropdown("executor", tr("执行", "Exec"), roles.executor, false))
          .child(roleDropdown("reviewer", tr("审核", "Rev"), roles.reviewer, !roles.reviewerEnabled)),
      )
      // Quick Action Row: Start Planner / Direct Spawn Sub-agent
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(
            h_flex()
              .id("sa-start-planner")
              .h(28)
              .px(10)
              .gap(5)
              .items_center()
              .rounded(7)
              .bg(t.solid)
              .text_color(t.solid_foreground)
              .text_size(11.5)
              .font_medium()
              .cursor_pointer()
              .hover((s) => s.opacity(0.9))
              .on_click((_e, cx) => this.doLaunchPlanner(cx))
              .child(this.launchingPlanner ? svg(I("spinner")).size(11.5).spin(900) : svg(I("play")).size(11.5))
              .child(tr("启动规划者", "Start Planner")),
          )
          .child(
            h_flex()
              .id("sa-toggle-spawn")
              .h(28)
              .px(10)
              .gap(5)
              .items_center()
              .rounded(7)
              .border_1()
              .border_color(this.spawnOpen ? t.accent : t.border)
              .bg(this.spawnOpen ? withAlpha(t.accent, "1c") : t.raised)
              .text_color(this.spawnOpen ? t.foreground : t.muted)
              .text_size(11.5)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => {
                this.spawnOpen = !this.spawnOpen;
                if (this.spawnOpen) cx.timer.after(50, () => this.spawnInput.focus());
                cx.notify();
              })
              .child(svg(I("plus")).size(12))
              .child(tr("直接派发子体", "Spawn Worker")),
          )
          .child(div().flex_1())
          .child(
            this.iconBtn(
              t,
              "sa-auto-review",
              "shield",
              isReviewerEnabled()
                ? tr("审核者自动门禁（快路径+常驻 Worker）：已开启（点击关闭）", "Reviewer auto-gate (fast-path + warm worker): ON (click to disable)")
                : tr("审核者自动门禁：已关闭（点击开启）", "Reviewer auto-gate: OFF (click to enable)"),
              (_e, cx) => {
                const next = !isReviewerEnabled();
                this.toggleReviewerRole(next, cx);
                notify({
                  title: next
                    ? tr("已开启：审核者自动实时门禁", "Enabled: Reviewer instant auto-gate")
                    : tr("已关闭：审核者自动门禁", "Disabled: Reviewer auto-gate"),
                  level: "info",
                  timeout: 2000,
                });
              },
              { active: isReviewerEnabled() },
            ),
          )
          .child(
            this.iconBtn(
              t,
              "sa-reset-reviewer",
              "discard",
              tr("重置常驻审核者上下文并清除临时会话", "Reset warm Reviewer context & clear retry locks"),
              (_e, cx) => {
                if (this.resettingReviewer) return;
                this.resettingReviewer = true;
                cx.notify();
                cx.spawn(async (cx) => {
                  try {
                    await resetReviewerWorker();
                    notify({
                      title: tr("已重置审核者上下文", "Reviewer context reset"),
                      level: "success",
                      timeout: 1800,
                    });
                  } finally {
                    this.resettingReviewer = false;
                    cx.notify();
                  }
                });
              },
            ),
          )
          .child(
            this.iconBtn(t, "sa-refresh", "refresh", tr("刷新列表与画面", "Refresh list & output"), (_e, cx) => {
              this.refreshHcList(cx);
              if (this.selectedAddr) {
                this.refreshScreen(this.selectedAddr, cx);
                this.refreshLedger(this.selectedAddr, cx);
              }
            }),
          ),
      )
      // Inline Direct Spawn Form
      .when(this.spawnOpen, (box) =>
        box.child(
          v_flex()
            .p(8)
            .gap(6)
            .rounded(8)
            .border_1()
            .border_color(withAlpha(t.accent, "55"))
            .bg(t.background)
            .child(
              h_flex()
                .gap(5)
                .items_center()
                .child(div().text_size(11).text_color(t.dim).child(tr("角色：", "Role:")))
                .child(
                  div()
                    .id("sa-sp-exec")
                    .px(7)
                    .py(2)
                    .rounded(5)
                    .text_size(11)
                    .cursor_pointer()
                    .bg(this.spawnRole === "executor" ? withAlpha(t.accent, "24") : t.raised)
                    .text_color(this.spawnRole === "executor" ? t.foreground : t.muted)
                    .on_click((_e, cx) => {
                      this.spawnRole = "executor";
                      cx.notify();
                    })
                    .child(tr("执行者 (executor)", "Executor")),
                )
                .when(Boolean(roles.reviewerEnabled), (el) =>
                  el.child(
                    div()
                      .id("sa-sp-rev")
                      .px(7)
                      .py(2)
                      .rounded(5)
                      .text_size(11)
                      .cursor_pointer()
                      .bg(this.spawnRole === "reviewer" ? withAlpha(t.accent, "24") : t.raised)
                      .text_color(this.spawnRole === "reviewer" ? t.foreground : t.muted)
                      .on_click((_e, cx) => {
                        this.spawnRole = "reviewer";
                        cx.notify();
                      })
                      .child(tr("审核者 (reviewer)", "Reviewer")),
                  ),
                ),
            )
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .child(
                  h_flex()
                    .flex_1()
                    .h(30)
                    .px(8)
                    .items_center()
                    .rounded(6)
                    .border_1()
                    .border_color(t.input)
                    .bg(t.surface)
                    .child(Input.new(this.spawnInput).flex_1().h_full().text_size(12).text_color(t.foreground)),
                )
                .child(
                  h_flex()
                    .id("sa-sp-go")
                    .h(30)
                    .px(10)
                    .flex_none()
                    .items_center()
                    .rounded(6)
                    .bg(t.solid)
                    .text_color(t.solid_foreground)
                    .text_size(11.5)
                    .font_medium()
                    .cursor_pointer()
                    .on_click((_e, cx) => this.doSpawn(cx))
                    .child(this.spawning ? tr("派发中…", "Spawning…") : tr("派发", "Run")),
                ),
            ),
        ),
      );
  }

  renderTreePane(t, rows, compact) {
    const filterPill = (id, active, text, onClick) =>
      div()
        .id(id)
        .px(8)
        .py(3)
        .rounded(5)
        .text_size(11)
        .cursor_pointer()
        .border_1()
        .border_color(active ? withAlpha(t.accent, "55") : t.border)
        .bg(active ? withAlpha(t.accent, "1e") : t.raised)
        .text_color(active ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_click(onClick)
        .child(text);

    return v_flex()
      .flex_1()
      .h_full()
      .min_h(0)
      .min_w(0)
      .bg(t.background)
      .child(
        h_flex()
          .flex_none()
          .px(10)
          .py(7)
          .gap(5)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(
            filterPill("sa-sc-ws", this.scope === "workspace", tr("当前工作区", "Workspace"), (_e, cx) => {
              this.scope = "workspace";
              cx.notify();
            }),
          )
          .child(
            filterPill("sa-sc-all", this.scope === "all", tr("全部工作区", "All"), (_e, cx) => {
              this.scope = "all";
              cx.notify();
            }),
          )
          .child(
            filterPill("sa-sc-fin", this.showFinished, tr("含已结束", "Finished"), (_e, cx) => {
              this.showFinished = !this.showFinished;
              if (this.showFinished) this.refreshHcList(cx);
              cx.notify();
            }),
          ),
      )
      .child(
        v_flex()
          .id("sa-tree-list")
          .flex_1()
          .min_h(0)
          .p(6)
          .gap(3)
          .overflow_y_scrollbar()
          .track_scroll(this.listScroll)
          .when(rows.length === 0, (el) =>
            el.child(
              v_flex()
                .p(16)
                .gap(6)
                .items_center()
                .child(div().text_size(12.5).text_color(t.muted).child(tr("暂无运行中的智能体或子智能体", "No active agents or sub-agents")))
                .child(
                  div()
                    .text_size(11.5)
                    .text_color(t.dim)
                    .child(tr("点击上方「启动规划者」或「直接派发子体」开始多 CLI 协同。", "Click 'Start Planner' or 'Spawn Worker' above to start.")),
                ),
            ),
          )
          .children(
            rows.map(({ node, depth, prefix }) => {
              const selected = node.address === this.selectedAddr;
              const role = inferRole(node);
              const sm = statusMeta(node.status, node.state, t);
              return h_flex()
                .id(`sa-row-${node.address}`)
                .min_h(34)
                .pl(8 + depth * 14)
                .pr(8)
                .py(5)
                .gap(7)
                .flex_none()
                .items_center()
                .rounded(7)
                .cursor_pointer()
                .border_1()
                .border_color(selected ? withAlpha(t.accent, "66") : "#00000000")
                .bg(selected ? t.selected : "#00000000")
                .hover((s) => s.bg(selected ? t.selected : t.hover))
                .on_click((_e, cx) => this.selectNode(node, cx, true))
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
                        terminal: node.address,
                        parent: node.parent,
                        hasPane: node.hasPane,
                        pane: node.pane,
                        status: node.status,
                      },
                    },
                  });
                })
                .when(Boolean(prefix), (el) => el.child(div().text_size(11).text_color(t.dim).child(prefix)))
                .child(cliIcon(node.program, 14, t.foreground))
                .child(
                  v_flex()
                    .flex_1()
                    .min_w(0)
                    .gap(1)
                    .child(
                      h_flex()
                        .gap(5)
                        .items_center()
                        .child(
                          div()
                            .flex_1()
                            .min_w(0)
                            .truncate()
                            .text_size(12.2)
                            .font_medium()
                            .text_color(node.state === "finished" ? t.muted : t.foreground)
                            .child(node.name),
                        )
                        .child(
                          div()
                            .px(4)
                            .rounded(4)
                            .bg(role.key === "executor" ? withAlpha(t.accent, "20") : t.raised)
                            .text_size(9.5)
                            .text_color(role.key === "executor" ? t.accent : t.dim)
                            .child(tr(role.zh, role.en)),
                        ),
                    )
                    .child(
                      h_flex()
                        .gap(6)
                        .items_center()
                        .text_size(10.5)
                        .text_color(t.dim)
                        .child(node.address)
                        .when(Boolean(node.spaceName) && this.scope === "all", (el) =>
                          el.child(div().truncate().child(`· ${node.spaceName}`)),
                        )
                        .when(!node.hasPane && node.state === "live", (el) =>
                          el.child(div().text_color(t.dim).child(tr("· 后台", "· bg"))),
                        ),
                    ),
                )
                .child(
                  h_flex()
                    .gap(4)
                    .flex_none()
                    .items_center()
                    .when(node.status === "working" && node.state === "live", (el) =>
                      el.child(svg(I("spinner")).size(11).text_color(t.working).spin(900)),
                    )
                    .child(
                      div()
                        .px(5)
                        .py(1)
                        .rounded(4)
                        .bg(withAlpha(sm.color, "20"))
                        .text_size(10)
                        .font_medium()
                        .text_color(sm.color)
                        .child(sm.text),
                    ),
                );
            }),
          ),
      );
  }

  renderDetailPane(t, node, compact) {
    if (!node) {
      return v_flex()
        .flex_1()
        .h_full()
        .min_h(0)
        .min_w(0)
        .items_center()
        .justify_center()
        .p(20)
        .bg(t.background)
        .child(div().text_size(12.5).text_color(t.dim).child(tr("选择左侧智能体以查看实时输出并控制", "Select an agent to inspect live output & steer")));
    }

    const live = node.state === "live";
    const sm = statusMeta(node.status, node.state, t);
    const actBtn = (id, iconName, label, onClick, { primary = false, danger = false } = {}) =>
      h_flex()
        .id(id)
        .h(26)
        .px(8)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded(6)
        .border_1()
        .border_color(danger ? withAlpha(t.ansi1, "55") : primary ? t.accent : t.border)
        .bg(danger ? withAlpha(t.ansi1, "18") : primary ? withAlpha(t.accent, "24") : t.raised)
        .text_size(11.2)
        .text_color(danger ? t.ansi1 : primary ? t.foreground : t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(danger ? withAlpha(t.ansi1, "2c") : t.hover).text_color(danger ? t.ansi1 : t.foreground))
        .on_click(onClick)
        .child(svg(I(iconName)).size(12))
        .child(label);

    const screenText = this.screenAddr === node.address ? this.screenText : "";
    const lines = (screenText || tr("正在读取实时画面…", "Reading live screen…")).split("\n");
    const reviewHist = shared(COLLAB_REVIEW_HISTORY_KEY);
    const revRec = Array.isArray(reviewHist) ? reviewHist.find((x) => x.terminal === node.address) : null;
    const revTiming = revRec?.elapsedMs ? (revRec.elapsedMs < 1000 ? `${revRec.elapsedMs}ms` : `${(revRec.elapsedMs / 1000).toFixed(1)}s`) : "";
    const revBadgeText = revRec
      ? revRec.fastPath
        ? tr(`⚡ 快路径 ${revTiming}`, `⚡ Fast-path ${revTiming}`)
        : revRec.decision === "approve"
          ? tr(`已放行 ${revTiming}`, `Approved ${revTiming}`)
          : revRec.decision === "reject"
            ? tr(`已拒绝 ${revTiming}`, `Rejected ${revTiming}`)
            : tr(`需确认`, `Escalated`)
      : "";
    const revBadgeColor = revRec?.decision === "approve" ? t.ansi2 : revRec?.decision === "reject" ? t.blocked : t.muted;

    return v_flex()
      .flex_1()
      .h_full()
      .min_h(0)
      .min_w(0)
      .bg(t.background)
      // Detail Header
      .child(
        v_flex()
          .w_full()
          .min_w(0)
          .flex_none()
          .p(10)
          .gap(8)
          .border_b(1)
          .border_color(t.border)
          .bg(t.surface)
          .child(
            h_flex()
              .gap(7)
              .items_center()
              .when(compact, (el) =>
                el.child(
                  this.iconBtn(t, "sa-back-list", "chevron-left", tr("返回列表", "Back to list"), (_e, cx) => {
                    this.mobileStep = "list";
                    cx.notify();
                  }),
                ),
              )
              .child(cliIcon(node.program, 15, t.foreground))
              .child(
                v_flex()
                  .flex_1()
                  .min_w(0)
                  .gap(1)
                  .child(
                    h_flex()
                      .gap(6)
                      .items_center()
                      .child(div().truncate().text_size(13).font_semibold().text_color(t.foreground).child(node.name))
                      .child(div().text_size(11).text_color(t.dim).child(node.address))
                      .child(
                        div()
                          .px(5)
                          .py(1)
                          .rounded(4)
                          .bg(withAlpha(sm.color, "22"))
                          .text_size(10)
                          .text_color(sm.color)
                          .child(sm.text),
                      )
                      .when(Boolean(revBadgeText), (el) =>
                        el.child(
                          div()
                            .px(5)
                            .py(1)
                            .rounded(4)
                            .bg(withAlpha(revBadgeColor, "18"))
                            .text_size(10)
                            .text_color(revBadgeColor)
                            .tooltip(revRec?.reason || "")
                            .child(revBadgeText),
                        ),
                      ),
                  )
                  .child(
                    h_flex()
                      .gap(8)
                      .text_size(11)
                      .text_color(t.dim)
                      .when(Boolean(node.parent), (el) => el.child(tr(`父终端: ${node.parent}`, `Parent: ${node.parent}`)))
                      .when(Boolean(node.cwd), (el) => el.child(div().truncate().child(shortPath(node.cwd)))),
                  ),
              ),
          )
          // Action toolbar
          .child(
            h_flex()
              .gap(5)
              .flex_wrap()
              .items_center()
              .when(live && !node.parent, (el) =>
                el.child(
                  actBtn(
                    "sa-act-reanchor",
                    "compass",
                    this.reanchoring ? tr("重锚中…", "Anchoring…") : tr("重锚", "Re-anchor"),
                    (_e, cx) => {
                      if (this.reanchoring) return;
                      this.reanchoring = true;
                      cx.notify();
                      cx.spawn(async (cx) => {
                        try {
                          const res = await reanchorPlannerTerminal(node.address, {
                            installedAgents: this.installedAgents,
                          });
                          if (res?.ok) {
                            notify({
                              title: tr(
                                `已重锚协同上下文 (${node.name || node.address})`,
                                `Re-anchored collab context (${node.name || node.address})`,
                              ),
                              level: "success",
                              timeout: 2200,
                            });
                            cx.timer.after(450, (cx) => this.refreshScreen(node.address, cx));
                          } else {
                            notify({
                              title: tr("重锚失败", "Re-anchor failed"),
                              body: String(res?.error || "failed"),
                              level: "warning",
                            });
                          }
                        } finally {
                          this.reanchoring = false;
                          cx.notify();
                        }
                      });
                    },
                  ),
                ),
              )
              .when(live, (el) =>
                el.child(
                  actBtn("sa-act-peek", "eye", tr("透视", "Peek"), () => {
                    if (this.isOverlay) this.close();
                    openSubagentPeek(node.address);
                  }),
                ),
              )
              .when(live && !node.hasPane, (el) =>
                el
                  .child(
                    actBtn("sa-act-split", "split-right", tr("右分屏", "Split Right"), () => {
                      if (this.isOverlay) this.close();
                      run("terminal.keep", { terminal: node.address, place: "right" });
                    }),
                  )
                  .child(
                    actBtn("sa-act-tab", "plus", tr("提为标签", "Keep Tab"), () => {
                      if (this.isOverlay) this.close();
                      run("terminal.keep", { terminal: node.address, place: "tab" });
                    }),
                  ),
              )
              .when(node.hasPane, (el) =>
                el.child(
                  actBtn("sa-act-focus", "terminal", tr("聚焦分屏", "Focus"), () => {
                    if (this.isOverlay) this.close();
                    run("pane.focus", { terminal: node.address });
                  }),
                ),
              )
              .when(live && node.hasPane && Boolean(node.parent), (el) =>
                el.child(
                  actBtn("sa-act-park", "archive", tr("收起后台", "Park"), () =>
                    run("terminal.park", { terminal: node.address }),
                  ),
                ),
              )
              .when(
                live &&
                  node.status === "blocked" &&
                  (Boolean(node.parent) ||
                    node.template === "executor" ||
                    node.template === "reviewer" ||
                    node.labels?.role === "executor" ||
                    node.labels?.role === "reviewer"),
                (el) =>
                  el.child(
                    actBtn("sa-act-planner-review", "shield", tr("审核者立即审核", "Reviewer Check"), (_e, cx) => {
                      cx.spawn(async (cx) => {
                        const res = await reviewBlockedSubagentInstant(node, { force: true });
                        if (res?.decision === "approve" && res?.applied) {
                          notify({
                            title: tr("审核者通过并已放行", "Reviewer approved & executed"),
                            body: res.reason || tr("子智能体已恢复执行", "Sub-agent resumed execution"),
                            level: "success",
                            timeout: 3000,
                          });
                        } else if (res?.decision === "reject" && res?.applied) {
                          notify({
                            title: tr("审核者已拒绝", "Reviewer rejected"),
                            body: res.reason || tr("已拒绝并引导修正", "Rejected and steered sub-agent"),
                            level: "warning",
                            timeout: 3400,
                          });
                        } else {
                          notify({
                            title: tr("需要人工确认", "Manual confirmation needed"),
                            body: String(res?.reason || res?.error || ""),
                            level: "warning",
                            timeout: 3600,
                          });
                        }
                        cx.timer.after(600, (cx) => this.refreshScreen(node.address, cx));
                      });
                    }),
                  ),
              )
              .when(live && node.status === "blocked", (el) =>
                el.child(
                  actBtn(
                    "sa-act-approve",
                    "check",
                    tr("发送回车确认", "Send Enter"),
                    (_e, cx) => {
                      cx.spawn(async (cx) => {
                        try {
                          await daemonHcKeys(node.address, ["enter"]);
                        } catch {
                          await hc(["keys", node.address, "enter"]);
                        }
                        cx.timer.after(300, (cx) => this.refreshScreen(node.address, cx));
                      });
                    },
                    { primary: true },
                  ),
                ),
              )
              .when(live, (el) =>
                el
                  .child(
                    actBtn("sa-act-int", "square", tr("中断", "Interrupt"), (_e, cx) => {
                      cx.spawn(async (cx) => {
                        await hc(["interrupt", node.address]);
                        cx.timer.after(300, (cx) => this.refreshScreen(node.address, cx));
                      });
                    }),
                  )
                  .child(
                    actBtn(
                      "sa-act-kill",
                      "trash",
                      tr("终止", "Kill"),
                      (_e, cx) => {
                        run("terminal.kill", { terminal: node.address });
                        cx.timer.after(350, (cx) => this.refreshHcList(cx));
                      },
                      { danger: true },
                    ),
                  ),
              )
              .when(!live, (el) =>
                el.child(
                  actBtn(
                    "sa-act-rm",
                    "trash",
                    tr("清理记录", "Remove"),
                    (_e, cx) => {
                      cx.spawn(async (cx) => {
                        await hc(["rm", node.address]);
                        this.selectedAddr = null;
                        this.refreshHcList(cx);
                      });
                    },
                    { danger: true },
                  ),
                ),
              ),
          ),
      )
      // Durable Collaboration Ledger Summary (Planner State)
      .when(
        !node.parent &&
          this.plannerLedgerAddr === node.address &&
          Boolean(this.plannerLedger?.goal || this.plannerLedger?.next_step || this.plannerLedger?.decisions?.length),
        (el) => {
          const ld = this.plannerLedger;
          return v_flex()
            .w_full()
            .flex_none()
            .px(10)
            .py(7)
            .gap(3)
            .border_b(1)
            .border_color(t.border)
            .bg(withAlpha(t.accent, "0c"))
            .when(Boolean(ld.goal), (b) =>
              b.child(
                div()
                  .truncate()
                  .text_size(11.2)
                  .font_medium()
                  .text_color(t.foreground)
                  .tooltip(ld.goal)
                  .child(`${tr("账本目标", "Ledger Goal")}: ${ld.goal}`),
              ),
            )
            .when(Boolean(ld.next_step || ld.decisions?.length), (b) =>
              b.child(
                h_flex()
                  .gap(8)
                  .text_size(10.8)
                  .text_color(t.muted)
                  .when(Boolean(ld.next_step), (n) =>
                    n.child(div().flex_1().min_w(0).truncate().tooltip(ld.next_step).child(`${tr("下一步", "Next")}: ${ld.next_step}`)),
                  )
                  .when(Boolean(ld.decisions?.length), (d) =>
                    d.child(div().flex_none().text_color(t.dim).child(tr(`${ld.decisions.length} 条决策`, `${ld.decisions.length} decisions`))),
                  ),
              ),
            );
        },
      )
      // Live Output Preview
      .child(
        v_flex()
          .id("sa-screen-box")
          .flex_1()
          .w_full()
          .min_h(0)
          .min_w(0)
          .p(10)
          .gap(1)
          .overflow_y_scrollbar()
          .track_scroll(this.screenScroll)
          .bg(t.background)
          .text_size(11.5)
          .text_color(t.muted)
          .children(
            lines.slice(-120).map((line, i) =>
              div()
                .id(`sa-ln-${i}`)
                .w_full()
                .min_w(0)
                .line_height("17px")
                .child(line || " "),
            ),
          ),
      )
      // Bottom Direct Send Bar
      .when(live, (col) =>
        col.child(
          h_flex()
            .w_full()
            .min_w(0)
            .flex_none()
            .p(8)
            .gap(6)
            .items_center()
            .border_t(1)
            .border_color(t.border)
            .bg(t.surface)
            .child(
              h_flex()
                .flex_1()
                .min_w(0)
                .h(32)
                .px(9)
                .items_center()
                .rounded(7)
                .border_1()
                .border_color(t.input)
                .bg(t.background)
                .child(Input.new(this.sendInput).flex_1().h_full().text_size(12).text_color(t.foreground)),
            )
            .child(
              h_flex()
                .id("sa-send-btn")
                .h(32)
                .px(11)
                .gap(5)
                .flex_none()
                .items_center()
                .rounded(7)
                .bg(t.solid)
                .text_color(t.solid_foreground)
                .text_size(12)
                .font_medium()
                .cursor_pointer()
                .hover((s) => s.opacity(0.9))
                .on_click((_e, cx) => this.doSend(cx))
                .child(svg(I("send")).size(12))
                .child(this.sending ? tr("发送中…", "Sending…") : tr("发送", "Send")),
            ),
        ),
      );
  }

  render(cx) {
    const visible = this.isVisible() && isWindowVisible();
    const becameVisible = visible && !this.wasVisible;
    this.wasVisible = visible;
    if (!checking() && this.lang !== getLang() && !this.rebuildingInput && cx?.spawn) {
      this.rebuildingInput = true;
      cx.spawn(async (cx) => {
        try {
          await cx.sleep(1);
          const spVal = this.spawnInput?.value?.() ?? "";
          const oldSpawn = this.spawnInput;
          this.spawnInput = this.createSpawnInput(spVal);
          oldSpawn?.release?.();

          const sdVal = this.sendInput?.value?.() ?? "";
          const oldSend = this.sendInput;
          this.sendInput = this.createSendInput(sdVal);
          oldSend?.release?.();

          this.lang = getLang();
        } finally {
          this.rebuildingInput = false;
          cx.notify();
        }
      });
    }
    const t = theme();
    const selReq = shared("plus.subagents.select");
    if (selReq?.terminal && selReq.at && selReq.at > this.lastSelectAt) {
      this.lastSelectAt = selReq.at;
      this.selectedAddr = selReq.terminal;
      if (this.isCompact()) this.mobileStep = "detail";
    }

    const { rows, all } = this.buildRecords();
    if (!this.selectedAddr || !all.some((x) => x.address === this.selectedAddr)) {
      const firstSub = all.find((x) => Boolean(x.parent) || x.template === "executor" || x.template === "reviewer");
      this.selectedAddr = firstSub?.address ?? all[0]?.address ?? null;
    }
    if (!checking() && visible) {
      if (becameVisible && this.showFinished) this.refreshHcList(cx);
      this.ensureScreenLoaded(cx);
    }
    const selectedNode = all.find((x) => x.address === this.selectedAddr) ?? null;
    const roles = getCollabRoles(this.installedAgents);
    const compact = this.isCompact();

    const bare = props()?.bare === true;
    return v_flex()
      .id("plus-subagents-root")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .bg(bare ? t.background : t.popover)
      .text_color(t.foreground)
      .text_size(12.5)
      .on_size_change((sz, cx) => {
        if (sz?.width && Math.abs(sz.width - this.width) > 20) {
          this.width = sz.width;
          cx.notify();
        }
      })
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          if (this.pickingRole) {
            this.pickingRole = null;
            cx.stop_propagation();
            cx.notify();
          } else if (this.spawnOpen) {
            this.spawnOpen = false;
            cx.stop_propagation();
            cx.notify();
          } else if (compact && this.mobileStep === "detail") {
            this.mobileStep = "list";
            cx.stop_propagation();
            cx.notify();
          } else if (this.isOverlay) {
            this.close();
            cx.stop_propagation();
          }
        }
      })
      .child(this.renderRoleHeader(t, roles, compact))
      .child(
        compact
          ? this.mobileStep === "detail" && selectedNode
            ? this.renderDetailPane(t, selectedNode, true)
            : this.renderTreePane(t, rows, true)
          : h_flex()
              .flex_1()
              .w_full()
              .min_h(0)
              .items_stretch()
              .child(
                v_flex()
                  .w(310)
                  .flex_none()
                  .h_full()
                  .border_r(1)
                  .border_color(t.border)
                  .child(this.renderTreePane(t, rows, false)),
              )
              .child(this.renderDetailPane(t, selectedNode, false)),
      );
  }
}
