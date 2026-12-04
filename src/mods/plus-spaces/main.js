import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { spaces, machines, panes, run, openOverlay, exec, hc, theme, shared, setShared, watchFolder, layout, checking, keys, window } from "herdr";
import {
  baseName,
  bumpGitState,
  createSpaceWithNewTab,
  DEFAULT_SIDEBAR_WIDTH,
  DEFAULT_SPACE_COLOR,
  effectiveSpaceFolder,
  findLayoutNode,
  formatShortcutLabel,
  isWslMode,
  openEmptyTabInSpace,
  openInExplorer,
  safeLayoutOptions,
  setSpaceFolderOverride,
  SETTINGS_OVERLAY,
  SPACE_MARK_PALETTE,
  spaceMarkFill,
  spaceMarkInk,
  toSlash,
  withAlpha,
} from "./shared/utils.js";
import { tr } from "./shared/i18n.js";
import { wakeHerdMachine } from "./shared/herd-client.js";
import {
  backoffMultiplier,
  isOnlyNoisyGitDirPaths,
  isWindowActive,
  isWindowVisible,
  pressureLevel,
  recordTimerTick,
  withBgSlot,
} from "./shared/perf-guard.js";
import { GIT_READ, invalidateRepoStatus } from "./shared/git-cache.js";

const narrow = () => (findLayoutNode(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
const rowHeight = ({ tree }) => (tree ? 28 : 30);
const RAIL_CELL = 32;
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const where = (s, ps) => JSON.stringify([s.machine ?? null, effectiveSpaceFolder(s, ps)]);
const repoName = (common) => {
  const clean = toSlash(common);
  if (clean.endsWith("/.git")) return baseName(clean.slice(0, -5));
  const own = baseName(clean);
  return own === ".bare" ? baseName(clean.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
const FALLBACK = 60000;
const AT_ONCE = 2;

async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
function spaceAvatar(name) {
  return EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");
}
const letterMark = (name, fill, size, textSize) =>
  h_flex().size(size).flex_none().rounded(5).bg(fill).items_center().justify_center()
    .text_size(textSize).font_bold().text_color(spaceMarkInk(fill)).child(spaceAvatar(name));

export function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}
export function tone(t, status) {
  return t[status] ?? t.unknown;
}
const STATE_LABELS = {
  connected: { zh: "已连接", en: "Connected" },
  asleep: { zh: "休眠", en: "Asleep" },
  unreachable: { zh: "无法连接", en: "Unreachable" },
  "needs login": { zh: "需登录", en: "Needs login" },
};
function stateLabel(st) {
  const clean = String(st ?? "asleep").replace(/_/g, " ");
  const label = STATE_LABELS[clean];
  return label ? tr(label.zh, label.en) : clean;
}

export default class PlusSpaces extends View {
  init(_props, cx) {
    const initialSp = spaces();
    this.git = {};
    this.checked = {};
    this.unsure = new Set();
    this.deferredGit = new Set();
    this.pending = new Map();
    this.busy = {};
    this.ready = {};
    this.at = {};
    this.watching = new Map();
    this.lastGitBumpAt = shared("plus.git.bump") ?? 0;
    this.windowActive = isWindowActive();
    this.shown = new Set(initialSp.map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.hoveredRow = null;
    this.scroll = ScrollHandle.new();
    this.activeAt = -1;
    this.machines = [];
    this.refreshingMachines = false;
    this.machinesJson = "";
    this.reconnecting = {};
    this.folded = new Set();
    this.knownSpaces = new Map();
    this.recoveringKeys = new Set();
    this.pendingSwapSpaces = new Map();
    const initialPs = panes();
    const initialColors = shared("space.colors") ?? {};
    initialSp.forEach((s, idx) => {
      if (s.machine && String(s.machine).includes("/")) return;
      this.knownSpaces.set(s.id, {
        id: s.id,
        name: s.name,
        folder: effectiveSpaceFolder(s, initialPs),
        machine: s.machine ?? null,
        color: initialColors[s.id] ?? null,
        index: idx,
      });
    });
    try {
      this.reconnecting = JSON.parse(localStorage.getItem("machines.reconnecting") ?? "{}");
      if (!this.reconnecting || typeof this.reconnecting !== "object" || Array.isArray(this.reconnecting)) this.reconnecting = {};
      for (const state of Object.values(this.reconnecting)) state.busy = false;
    } catch { this.reconnecting = {}; }
    try { this.folded = new Set(JSON.parse(localStorage.getItem("machines.folded") ?? "[]")); } catch { this.folded = new Set(); }
    if (checking()) return;
    this.refreshMachines(cx);
    cx.timer.every(15000, (cx) => this.refreshMachines(cx));
    cx.timer.every(1000, (cx) => this.checkNew(cx));
  }

  openNewSpaceModal(machine = null) {
    openOverlay({
      mod: "plus-space-new",
      kind: "dialog",
      width: 620,
      height: 540,
      props: { mode: "create", machine },
    });
  }

  syncRetainedSpaces(sp, ps, machList, cx) {
    const now = Date.now();
    const herdSummary = shared("plus.herd.summary") ?? null;
    const selfHerdAlias = herdSummary?.alias ? `hp-${herdSummary.alias}` : null;
    const visibleSp = sp.filter(
      (s) => !s.machine || (!String(s.machine).includes("/") && s.machine !== selfHerdAlias),
    );
    const liveIds = new Set(visibleSp.map((s) => s.id));
    const colors = shared("space.colors") ?? {};

    // Merge any confirmed close request from plus-confirm
    const explicit = { ...(shared("plus.spaces.explicitClosed") ?? {}) };
    const req = shared("plus.spaces.explicitCloseReq");
    let explicitChanged = false;
    if (req?.id && now - (req.at ?? 0) < 25000 && !explicit[req.id]) {
      explicit[req.id] = req.at;
      explicitChanged = true;
    }
    for (const [k, ts] of Object.entries(explicit)) {
      if (now - Number(ts) > 60000) {
        delete explicit[k];
        explicitChanged = true;
      }
    }

    // Complete any pending post-exit recovery swaps into `plus-empty`
    for (const [recKey, pending] of [...this.pendingSwapSpaces.entries()]) {
      if (now - pending.createdAt > 5000) {
        this.pendingSwapSpaces.delete(recKey);
        this.recoveringKeys.delete(recKey);
        continue;
      }
      const created = visibleSp.find((s) => !pending.beforeIds.has(s.id) && (s.machine ?? null) === (pending.old.machine ?? null));
      if (!created) continue;
      this.pendingSwapSpaces.delete(recKey);
      this.recoveringKeys.delete(recKey);
      if (pending.old.folder && !created.machine) {
        setSpaceFolderOverride(created.id, pending.old.folder);
      }
      if (pending.old.color) {
        setShared("space.colors", { ...(shared("space.colors") ?? {}), [created.id]: pending.old.color });
      }
      if (pending.old.name && pending.old.name !== "~" && created.name !== pending.old.name) {
        run("space.rename", { id: created.id, name: pending.old.name });
      }
      const initialTabs = [...(created.tabs ?? [])];
      openEmptyTabInSpace(
        { ...created, name: pending.old.name || created.name, folder: pending.old.folder || created.folder },
        ps,
      );
      for (const initTab of initialTabs) {
        run("tab.close", { id: initTab.id, confirmed: true });
      }
      if (typeof pending.old.index === "number" && pending.old.index >= 0) {
        run("space.move", { id: created.id, index: pending.old.index + 1 });
      }
    }

    // Detect vanished spaces (e.g. user typed `exit` / Ctrl+D in the last terminal)
    const isMachineReady = (mName) => {
      const m = machList.find((x) => (x.name ?? null) === (mName ?? null));
      return m ? m.layout === "ready" : mName === null;
    };

    for (const [id, old] of [...this.knownSpaces.entries()]) {
      if (liveIds.has(id)) continue;
      this.knownSpaces.delete(id);
      if (explicit[id]) {
        delete explicit[id];
        explicitChanged = true;
        const folderMap = shared("plus.space.folders");
        if (folderMap && id in folderMap) {
          const nextFolders = { ...folderMap };
          delete nextFolders[id];
          setShared("plus.space.folders", nextFolders);
        }
        continue;
      }
      if (!isMachineReady(old.machine)) continue;
      const recKey = `${old.machine ?? "local"}::${old.name}::${old.folder}`;
      if (this.recoveringKeys.has(recKey)) continue;
      this.recoveringKeys.add(recKey);
      this.pendingSwapSpaces.set(recKey, {
        old,
        beforeIds: new Set(liveIds),
        createdAt: now,
      });
      run("space.new", {
        ...(old.name && old.name !== "~" ? { name: old.name } : {}),
        ...(old.folder ? { folder: old.folder } : {}),
        ...(old.machine ? { machine: old.machine } : {}),
      });
    }

    if (explicitChanged) {
      setShared("plus.spaces.explicitClosed", explicit);
    }

    // Snapshot currently live spaces
    visibleSp.forEach((s, idx) => {
      const prev = this.knownSpaces.get(s.id);
      const effFolder = effectiveSpaceFolder(s, ps) || prev?.folder || "";
      this.knownSpaces.set(s.id, {
        id: s.id,
        name: s.name && s.name !== "~" ? s.name : (prev?.name || s.name),
        folder: effFolder,
        machine: s.machine ?? null,
        color: colors[s.id] ?? prev?.color ?? null,
        index: idx,
      });
    });

    const retainedSnapshot = Object.fromEntries([...this.knownSpaces.entries()]);
    const prevRetainedJson = this._retainedJson ?? "";
    const nextRetainedJson = JSON.stringify(retainedSnapshot);
    if (nextRetainedJson !== prevRetainedJson) {
      this._retainedJson = nextRetainedJson;
      setShared("plus.spaces.retained", retainedSnapshot);
    }
  }

  checkNew(cx) {
    recordTimerTick("plus-spaces.check", 1000);
    if (!isWindowVisible()) return;
    const now = Date.now();
    const sp = spaces();
    const ps = panes();
    const ms = machines();
    this.syncRetainedSpaces(sp, ps, ms, cx);
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const { due, fallback } = this.due(now, sp, ps, ms);
    if (due.size) this.refreshGit(due, cx, "normal");
    if (fallback.size) this.refreshGit(fallback, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now, ms)) cx.notify();
  }

  due(now, sp, ps, ms) {
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    for (const k of Object.keys(this.git)) {
      if (!keys.has(k)) {
        delete this.git[k];
        delete this.checked[k];
        this.unsure.delete(k);
        this.deferredGit.delete(k);
      }
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const repo of [...this.watching.keys()]) {
      if (!repos.has(JSON.stringify([null, repo]))) {
        this.cancelWatch(repo);
      }
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    const fallback = new Set();
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const bumpAt = shared("plus.git.bump") ?? 0;
    if (bumpAt && bumpAt !== this.lastGitBumpAt) {
      this.lastGitBumpAt = bumpAt;
      const activeSpace = sp.find((s) => s.active);
      const activeKey = activeSpace ? at[activeSpace.id] : null;
      if (activeKey && keys.has(activeKey)) {
        this.sameRepo(activeKey, keys).forEach((k) => due.add(k));
      }
    }
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[spaceOf[p.tab].id], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    for (const m of ms) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) for (const k of keys) if (JSON.parse(k)[0] === m.name) due.add(k);
      this.ready[m.name] = ready;
    }
    const active = isWindowActive();
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (refocused) {
      for (const k of this.deferredGit) {
        if (keys.has(k) && !this.folded.has(JSON.parse(k)[0])) due.add(k);
      }
    }
    if (active && pressureLevel() < 2) {
      const mult = backoffMultiplier();
      const effectiveFallback = Math.round(FALLBACK * mult);
      for (const k of keys) {
        if (!this.git[k] && !this.unsure.has(k)) continue;
        const delay = this.deferredGit.has(k) ? Math.round(5000 * mult) : effectiveFallback;
        if (!due.has(k) && !this.folded.has(JSON.parse(k)[0]) && now - (this.checked[k] ?? 0) > delay) fallback.add(k);
      }
    }
    return { due, fallback };
  }

  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    if (this.refreshingMachines || !isWindowVisible()) return;
    this.refreshingMachines = true;
    cx.spawn(async (cx) => {
      try {
        if (!isWindowVisible()) return;
        const { value: r } = await withBgSlot(() => hc(["machine", "ls", "--json"]), {
          priority: "low", maxHoldMs: 10000, label: "spaces.machines",
        });
        if (r?.code !== 0) return;
        const nextMachines = (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary);
        const nextJson = JSON.stringify(nextMachines);
        if (nextJson === this.machinesJson) return;
        this.machines = nextMachines;
        this.machinesJson = nextJson;
        cx.notify();
      } catch {} finally {
        this.refreshingMachines = false;
      }
    });
  }

  rebuilt(machine) {
    return machine?.state === "unreachable" && /^a different core answers there \("[^"]+"\)$/.test(machine.why ?? "");
  }

  reconnect(machine, cx) {
    const name = machine.name;
    if (this.reconnecting[name]?.busy) return;
    const state = (this.reconnecting[name] ??= { machine, removed: false });
    state.busy = true;
    state.error = null;
    localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const ask = async (args) => {
          const r = await hc([...args, "--json"]);
          if (r.code !== 0) {
            let error;
            try { error = JSON.parse(r.stdout || r.stderr).error?.message; } catch {}
            throw new Error(error || r.stderr || r.stdout || tr("无法连接远程主机", "Unable to reach remote machine"));
          }
        };
        if (!state.removed) {
          await ask(["machine", "rm", name]);
          state.removed = true;
          localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
        }
        const args = ["machine", "add"];
        if (machine.via) args.push("--via", machine.target);
        else args.push(machine.target);
        args.push("--name", name);
        if (machine.session) args.push("--session", machine.session);
        if (machine.temporary) args.push("--temp");
        await ask(args);
        this.folded.delete(name);
        localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
        delete this.reconnecting[name];
      } catch (e) {
        state.error = String(e.message ?? e);
        state.busy = false;
      }
      localStorage.setItem("machines.reconnecting", JSON.stringify(this.reconnecting));
      this.refreshMachines(cx);
      cx.notify();
    });
  }

  refreshGit(keys, cx, priority = "low") {
    for (const k of keys) {
      if (priority === "normal" || !this.pending.has(k)) this.pending.set(k, priority);
    }
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(
          Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
            while (next < keys.length) {
              const [key, priority] = keys[next++];
              const canCheck = isWindowVisible();
              if (canCheck) {
                const res = await withBgSlot(() => this.check(key, cx), {
                  priority, maxHoldMs: 12000, label: "spaces.git",
                });
                if (!res.skipped) continue;
              }
              this.checked[key] = Date.now();
              this.git[key] ??= null;
              this.unsure.add(key);
              this.deferredGit.add(key);
            }
          }),
        );
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    if (!cwd) return;
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    this.deferredGit.delete(key);
    const git = (args) => exec("git", [...GIT_READ, ...args], { cwd, on, timeout: 6000 });
    try {
      let result = await git(["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
      let paths = result.stdout.replace(/\r?\n$/, "").split(/\r?\n/);
      if (paths.length !== 2 && !/not a git repository/i.test(result.stderr) && isWindowVisible()) {
        const [top, common] = await both(
          git(["rev-parse", "--path-format=absolute", "--show-toplevel"]),
          git(["rev-parse", "--path-format=absolute", "--git-common-dir"]),
        );
        result = top.code === 0 ? common : top;
        paths = [top.stdout.replace(/\r?\n$/, ""), common.stdout.replace(/\r?\n$/, "")];
      }
      if (result.code !== 0) {
        if (!/not a git repository/i.test(result.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else {
          this.git[key] = null;
        }
        return;
      }
      if (!isWindowVisible()) {
        this.git[key] ??= null;
        this.unsure.add(key);
        this.deferredGit.add(key);
        return;
      }
      const [top, repo] = paths.map(toSlash);
      const [branch, counts] = await both(
        git(["symbolic-ref", "-q", "HEAD"]),
        git(["rev-list", "--left-right", "--count", "HEAD...@{upstream}"]),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = {
        name,
        branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : null,
        ahead,
        behind,
        repo: JSON.stringify([on, repo]),
        linked: repo.toLowerCase() !== `${top}/.git`.toLowerCase(),
      };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  cancelWatch(repo) {
    const entry = this.watching.get(repo);
    if (!entry) return;
    this.watching.delete(repo);
    entry.debounce = null;
    entry.pending?.cancel();
  }

  close() {
    for (const repo of [...this.watching.keys()]) this.cancelWatch(repo);
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const entry = { pending: watchFolder(repo), debounce: null };
    this.watching.set(repo, entry);
    cx.spawn(async (cx) => {
      try {
        while (this.watching.get(repo) === entry) {
          const paths = await entry.pending;
          entry.pending = null;
          if (this.watching.get(repo) !== entry || !paths.length) break;
          // Re-arm immediately before filtering/debouncing so lockfile->ref renames are never lost.
          entry.pending = watchFolder(repo);
          const filtered = paths.filter((path) => !/\.lock$/i.test(path));
          if (isOnlyNoisyGitDirPaths(filtered, repo)) continue;
          const debounce = {};
          entry.debounce = debounce;
          cx.timer.after(isWindowVisible() ? 150 : 600, (cx) => {
            if (this.watching.get(repo) !== entry || entry.debounce !== debounce) return;
            entry.debounce = null;
            invalidateRepoStatus();
            bumpGitState();
            this.lastGitBumpAt = shared("plus.git.bump") ?? this.lastGitBumpAt;
            const mine = JSON.stringify([null, repo]);
            const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
            if (!keys.length) {
              this.cancelWatch(repo);
              return;
            }
            if (isWindowVisible()) this.refreshGit(keys, cx, "normal");
            else for (const key of keys) this.deferredGit.add(key);
          });
        }
      } catch {} finally {
        if (this.watching.get(repo) === entry) this.cancelWatch(repo);
      }
    });
  }

  menu(w) {
    openOverlay({ mod: "plus-menu", kind: "popup", width: 256, height: 420, props: { tab: "space", target: { id: w.id } } });
  }

  orderingDue(now, ms) {
    return (
      this.ordering &&
      now - this.ordering.at >= 1000 &&
      this.ordering.machines.every((name) => ms.some((m) => m.name === name && m.layout === "ready"))
    );
  }

  ordered(allSpaces, ps, ms) {
    const herdSummary = shared("plus.herd.summary") ?? null;
    const selfHerdAlias = herdSummary?.alias ? `hp-${herdSummary.alias}` : null;
    // Anti-Recursion Guard: drop any second-degree nested remote projection (`machine` containing `/`)
    // or accidental self-mounted alias so full-mesh peers always project a clean 1-hop star graph.
    const sp = allSpaces.filter(
      (s) => !s.machine || (!String(s.machine).includes("/") && s.machine !== selfHerdAlias),
    );
    const ready = (w) => this.shown.has(w.id) || where(w, ps) in this.git || Date.now() - (this.born[w.id] ??= Date.now()) > 1500;
    for (const w of sp) if (!this.shown.has(w.id) && ready(w)) this.shown.add(w.id);
    const list = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const out = [];
    const placed = new Set();
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = list.filter((k) => nested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => out.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }
    const order = sp.map((w) => w.id);
    const target = out.map((r) => r.w.id);
    const key = JSON.stringify([order, target, ms]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(Date.now(), ms)) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter((r) => this.shown.has(r.w.id));
  }

  grouped(t, collapsed, { sp, ps, colors }) {
    const ms = machines();
    const rows = this.ordered(sp, ps, ms);
    const fromIndex = this.pressed === null ? -1 : sp.findIndex((s) => s.id === this.pressed);
    const letters = safeLayoutOptions().space_marks !== "color";
    const rowContext = { ps, fromIndex, letters, wsl: isWslMode() };
    const draw = (r) => {
      const fill = spaceMarkFill(t, colors[r.w.id], letters);
      return collapsed ? this.compact(r, t, fill, letters) : this.row(r, t, fill, rowContext);
    };
    this.activeAt = -1;
    let before = 0;
    const remote = [...new Set([...rows.map((r) => r.w.machine).filter(Boolean), ...this.machines.map((m) => m.name), ...Object.keys(this.reconnecting)])].sort();
    const loading = (m) => {
      const layoutState = ms.find((k) => k.name === m)?.layout;
      return (
        layoutState === "loading" ||
        (!layoutState && this.machines.some((k) => k.name === m && k.state === "connected")) ||
        sp.some((s) => (s.machine ?? null) === m && !this.shown.has(s.id))
      );
    };
    const loadingRow = (m) =>
      h_flex()
        .id(`machine-loading-${m ?? "local"}`)
        .h(28)
        .flex_none()
        .px(collapsed ? 0 : 8)
        .items_center()
        .when(collapsed, (el) => el.justify_center())
        .text_size(12)
        .text_color(t.dim)
        .child(collapsed ? "…" : tr("加载中…", "Loading…"));
    if (!remote.length) {
      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = rows.findIndex((r) => r.w.active);
      return rows.map(draw);
    }
    const herdByAlias = (shared("plus.herd.summary") ?? {}).byAlias ?? {};
    const machineNames = [null, ...remote];
    return machineNames.flatMap((m) => {
      const mine = rows.filter((r) => (r.w.machine ?? null) === m);
      const repair = this.reconnecting[m];
      const machine = this.machines.find((k) => k.name === m) ?? repair?.machine;
      const herdPeer = m ? herdByAlias[m] : null;
      const connected = !m || machine?.state === "connected";
      const rebuilt = this.rebuilt(machine) || !!repair;
      const login = machine?.state === "needs_login" ? `hc machine login ${m}` : null;
      const folded = this.folded.has(m);
      const icon = svg(`mods/plus-spaces/assets/${m ? "server" : "monitor"}.svg`).size(13).flex_none();
      const badge = div().absolute().right(-3).bottom(-2).size(6).rounded(3).border_1().border_color(t.chrome).bg(connected ? t.ansi2 : t.dim);
      const head = h_flex()
        .id(`machine-${m ?? "local"}`)
        .h(26)
        .flex_none()
        .px(collapsed ? 0 : 8)
        .gap(7)
        .items_center()
        .text_size(11)
        .text_color(t.dim)
        .when(collapsed, (el) =>
          el
            .mt(4)
            .w(RAIL_CELL)
            .justify_center()
            .rounded(6)
            .tooltip(
              login
                ? tr(`${m} 需要登录：请运行 ${login}`, `${m} needs login: run ${login}`)
                : m
                  ? `${m} · ${connected ? tr("已连接", "Connected") : stateLabel(machine?.state ?? "asleep")}`
                  : tr("本机", "Local"),
            ),
        )
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (collapsed && login) {
            openOverlay({ mod: "plus-settings", kind: "dialog", ...SETTINGS_OVERLAY, props: { section: "machines" } });
            return;
          }
          folded ? this.folded.delete(m) : this.folded.add(m);
          localStorage.setItem("machines.folded", JSON.stringify([...this.folded]));
          cx.notify();
        })
        .when(machine?.keeps_running_after_logout === false, (el) =>
          el.child(
            div()
              .id(`machine-logout-${m}`)
              .flex_none()
              .text_color(t.blocked)
              .tooltip(tr("断开连接后远程智能体会停止运行，点击查看解决方案", "Remote agents stop after logout; click for details"))
              .on_click((_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "plus-machine-add", kind: "dialog", width: 560 }); })
              .child("⚠"),
          ),
        )
        .when(!collapsed, (el) => el.child(icon))
        .when(collapsed, (el) => el.child(div().relative().flex_none().child(icon).when(Boolean(m), (el) => el.child(badge))))
        .when(!collapsed, (el) =>
          el
            .child(div().flex_1().truncate().child(m ?? tr("本机", "Local")))
            .when(Boolean(herdPeer?.mode), (el) =>
              el.child(
                div()
                  .px(5)
                  .rounded(4)
                  .bg(withAlpha(herdPeer.mode === "LAN" ? t.ansi2 : herdPeer.mode === "Relay" ? t.ansi3 : t.accent, "20"))
                  .text_size(10)
                  .text_color(herdPeer.mode === "LAN" ? t.ansi2 : herdPeer.mode === "Relay" ? t.ansi3 : t.accent)
                  .child(`${herdPeer.mode}${herdPeer.lat > 0 ? ` ${herdPeer.lat}ms` : ""}`),
              ),
            )
            .when(!connected && !rebuilt && !login, (el) =>
              el.child(
                div()
                  .id(`machine-state-${m}`)
                  .flex_none()
                  .when(Boolean(herdPeer), (d) =>
                    d
                      .tooltip(tr("点击立即唤醒重连此 Herd 节点", "Click to wake & boost reconnect"))
                      .on_click((_e, cx) => {
                        cx.stop_propagation();
                        wakeHerdMachine(m);
                      }),
                  )
                  .child(stateLabel(machine?.state ?? "asleep")),
              ),
            )
            .when(rebuilt, (el) =>
              el.child(
                h_flex()
                  .flex_none()
                  .gap(3)
                  .items_center()
                  .child(div().max_w(140).truncate().child(repair?.error || tr("已重建 ·", "Rebuilt ·")))
                  .child(
                    div()
                      .id(`machine-connect-${m}`)
                      .text_color(repair?.error ? t.blocked : t.muted)
                      .hover((s) => s.text_color(t.foreground))
                      .tooltip(repair?.error || tr("该远程主机已重建或更换，点击重新连接", "Remote machine was rebuilt; click to reconnect"))
                      .on_click((_e, cx) => { cx.stop_propagation(); this.reconnect(machine, cx); })
                      .child(repair?.busy ? tr("连接中…", "Connecting…") : tr("重新连接", "Reconnect")),
                  ),
              ),
            )
            .when(connected, (el) =>
              el.child(
                div()
                  .id(`machine-add-${m ?? "local"}`)
                  .flex_none()
                  .px(4)
                  .rounded(4)
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    if (m) createSpaceWithNewTab({ machine: m });
                    else this.openNewSpaceModal(null);
                  })
                  .child("+"),
              ),
            )
            .child(div().size(6).rounded(3).flex_none().bg(connected ? t.ansi2 : t.dim))
            .child(svg(`mods/plus-spaces/assets/chevron-${folded ? "right" : "down"}.svg`).size(11).flex_none()),
        );
      const empty = h_flex()
        .id(`machine-new-${m ?? "local"}`)
        .h(28)
        .flex_none()
        .px(collapsed ? 0 : 8)
        .gap(7)
        .items_center()
        .rounded(7)
        .text_size(12)
        .text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => (m ? createSpaceWithNewTab({ machine: m }) : this.openNewSpaceModal(null)))
        .when(collapsed, (el) =>
          el
            .w(RAIL_CELL)
            .rounded(6)
            .justify_center()
            .tooltip(tr(`在 ${m ?? "本机"} 新建工作区`, `New workspace on ${m ?? "Local"}`))
            .child(
              h_flex()
                .size(18)
                .rounded(5)
                .border_1()
                .border_color(t.dim)
                .items_center()
                .justify_center()
                .child(svg("mods/plus-spaces/assets/plus.svg").size(10)),
            ),
        )
        .when(!collapsed, (el) =>
          el
            .child(svg("mods/plus-spaces/assets/plus.svg").size(12))
            .child(m ? tr("在此主机新建工作区", "New workspace on this machine") : tr("打开 / 新建工作区…", "Open / New workspace…")),
        );
      if (!collapsed && rebuilt) { before += 1; return [head]; }
      const cell = collapsed ? railCell : (el) => el;
      const guidance = !collapsed && login
        ? [
            v_flex()
              .px(8)
              .pb(6)
              .gap(3)
              .flex_none()
              .child(div().text_size(11).text_color(t.blocked).child(tr("需要登录，请在终端执行：", "Login required — run in terminal:")))
              .child(
                h_flex()
                  .gap(5)
                  .items_center()
                  .child(div().flex_1().min_w(0).truncate().tooltip(login).text_size(11).text_color(t.muted).child(login))
                  .child(
                    div()
                      .id(`machine-login-copy-${m}`)
                      .flex_none()
                      .px(5)
                      .py(2)
                      .rounded(4)
                      .text_size(11)
                      .text_color(t.foreground)
                      .bg(t.raised)
                      .cursor_pointer()
                      .hover((s) => s.bg(t.hover))
                      .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(login); this.copiedLogin = login; cx.notify(); })
                      .child(this.copiedLogin === login ? tr("已复制", "Copied") : tr("复制", "Copy")),
                  ),
              ),
          ]
        : [];
      const items = [cell(head), ...guidance, ...(folded ? [] : mine.length ? mine.map(draw) : [loading(m) ? loadingRow(m) : cell(empty)])];
      const first = folded ? -1 : mine.findIndex((r) => r.w.active);
      if (first >= 0) this.activeAt = before + 1 + guidance.length + first;
      before += items.length;
      return items;
    });
  }

  gitTail(g, tree, name, t) {
    const raw = g.branch ?? tr("(游离 HEAD)", "(detached HEAD)");
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const whereText = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_auto()
      .min_w(whereText ? SIDE_MIN : 0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(whereText), (el) => el.child(div().min_w(0).truncate().child(whereText)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`\u2193${g.behind}`)));
  }

  row({ w, i, g, tree }, t, fill, { ps, fromIndex, letters, wsl }) {
    const on = w.active;
    const hovered = this.hoveredRow === w.id;
    const folder = effectiveSpaceFolder(w, ps);
    const emoji = EMOJI.exec(w.name)?.[0];
    const name = emoji && !tree ? w.name.slice(emoji.length).trimStart() || w.name : w.name;
    const quickBtn = (id, iconName, tip, fn) =>
      div()
        .id(id)
        .size(20)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .tooltip(tip)
        .hover((s) => s.bg(t.raised).text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); fn(); })
        .child(svg(`mods/plus-spaces/assets/${iconName}.svg`).size(12));

    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .px(8)
      .h(rowHeight({ tree }))
      .flex_none()
      .justify_center()
      .rounded(8)
      .cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) =>
        el.child(
          div()
            .absolute()
            .left(0)
            .right(0)
            .h(2)
            .bg(t.accent)
            .when(fromIndex < i, (line) => line.bottom(0))
            .when(fromIndex > i, (line) => line.top(0)),
        ),
      )
      .on_hover((isOver, cx) => {
        if (isOver) this.hoveredRow = w.id;
        else if (this.hoveredRow === w.id) this.hoveredRow = null;
        cx.notify();
      })
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find((s) => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from !== null && over === w.id && from !== w.id) {
          const index = spaces().findIndex((s) => s.id === w.id);
          if (index !== -1) run("space.move", { id: from, index: index + 1 });
        } else if (from === w.id) {
          run("space.select", { id: w.id });
        }
        cx.notify();
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        this.menu(w);
      })
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .when(Boolean(tree), (el) => el.pl(22).child(svg("mods/plus-spaces/assets/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree && letters, (el) => el.child(letterMark(w.name, fill, 18, 10.5)))
          .when(!tree && !letters, (el) =>
            el.child(
              h_flex()
                .w(16)
                .flex_none()
                .items_center()
                .justify_center()
                .child(emoji ? div().text_size(13).child(emoji) : div().size(9).rounded(3).bg(fill)),
            ),
          )
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(t.foreground).tooltip(folder).child(name))
          .when(hovered, (el) =>
            el
              .child(div().flex_1())
              .when(Boolean(folder) && !w.machine && !wsl, (x) =>
                x.child(quickBtn(`sp-exp-${w.id}`, "folder-open", tr("在资源管理器打开", "Open in Explorer"), () => openInExplorer(folder, w.machine))),
              )
              .child(quickBtn(`sp-newtab-${w.id}`, "plus", tr("在此工作区新建标签", "New tab in this workspace"), () => run("tab.new", { space: w.id, ...(folder ? { folder } : {}) }))),
          )
          .when(!hovered, (el) => el.child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1())),
      );
  }

  compact({ w }, t, fill, letters) {
    const emoji = EMOJI.exec(w.name)?.[0];
    const mark = letters
      ? letterMark(w.name, fill, 18, 10.5)
      : emoji ? div().text_size(14).child(emoji) : div().size(12).rounded(4).bg(fill).opacity(w.active ? 1 : 0.75);
    return railCell(
      h_flex()
        .id(`space-${w.id}`)
        .relative()
        .w(RAIL_CELL)
        .h(26)
        .rounded(6)
        .justify_center()
        .items_center()
        .when(w.active, (el) => el.bg(t.selected))
        .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
        .tooltip(w.name)
        .on_click(() => run("space.select", { id: w.id }))
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          this.menu(w);
        })
        .child(mark)
        .child(div().absolute().right(2).text_size(10).text_color(tone(t, w.status)).child(glyph(w.status))),
    );
  }

  search(t, mac, width) {
    const b = keys().find(
      (k) => k.section === "global" && (k.action === "mod.open:plus-palette" || k.action === "app.palette"),
    );
    const hint = formatShortcutLabel(b?.keys, mac);
    return h_flex()
      .id("sheet-search")
      .h(28)
      .flex_1()
      .min_w(0)
      .items_center()
      .px(9)
      .gap(8)
      .rounded(7)
      .bg(t.hover)
      .text_color(t.dim)
      .hover((s) => s.bg(t.selected).text_color(t.foreground))
      .cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => run("mod.open", { name: "plus-palette" }))
      .child(image("frame/welcome/herdr.png").size(16).rounded(4).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(tr("搜索或运行", "Search or run")))
      .when(Boolean(hint) && width >= 210, (el) => el.child(div().flex_none().text_size(11).child(hint)));
  }

  render() {
    const t = theme();
    const w = window();
    const mac = w?.platform === "macos";
    const sidebarWidth = findLayoutNode(layout(), "sidebar")?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const collapsed = narrow();
    const searchRow = mac && !collapsed && !w?.fullscreen;
    const sp = spaces();
    const ps = panes();
    const colors = shared("space.colors") ?? {};
    const ids = new Set(sp.map((p) => p.id));
    const kept = Object.fromEntries(Object.entries(colors).filter(([id]) => ids.has(id)));
    let changed = Object.keys(kept).length !== Object.keys(colors).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = (c) => Object.values(kept).filter((v) => v === c).length;
      kept[p.id] = SPACE_MARK_PALETTE.reduce((best, [c]) => (uses(c) < uses(best) ? c : best), DEFAULT_SPACE_COLOR);
      changed = true;
    }
    if (changed) setShared("space.colors", kept);
    const list = this.grouped(t, collapsed, { sp, ps, colors: kept });
    const active = sp.find((p) => p.active)?.id;
    if (active !== this.revealed || this.activeAt !== this.revealedAt) {
      this.revealed = active;
      this.revealedAt = this.activeAt;
      if (this.activeAt >= 0) this.scroll.scroll_to_item(this.activeAt);
    }
    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      .on_window_mouse_move((e, cx) => {
        if (e.pressed_button !== "left" && this.pressed !== null) {
          this.pressed = this.over = null;
          cx.notify();
        }
      })
      .when(searchRow, (el) => el.child(h_flex().flex_none().px(8).child(this.search(t, mac, sidebarWidth))))
      .child(
        h_flex()
          .h(31)
          .pl(16)
          .pr(10)
          .items_center()
          .justify_between()
          .text_size(11.5)
          .text_color(t.dim)
          .when(collapsed, (el) => el.pl(0).pr(0).justify_center())
          .when(!collapsed, (el) => el.child(tr("工作区", "Workspaces")))
          .child(
            div()
              .id("space-new")
              .size(26)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .rounded(6)
              .cursor_pointer()
              .tooltip(tr("打开 / 新建工作区 (Ctrl+Shift+N)", "Open / New workspace (Ctrl+Shift+N)"))
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => this.openNewSpaceModal(null))
              .child(svg("mods/plus-spaces/assets/plus.svg").size(14)),
          ),
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .px(collapsed ? 0 : 8)
          .pb(10)
          .overflow_y_scrollbar()
          .mode("always")
          .track_scroll(this.scroll)
          .on_size_change((size, cx) => {
            const height = size?.height ?? 0;
            if (Math.abs(height - (this.lastListHeight ?? 0)) <= 2) return;
            this.lastListHeight = height;
            if (this.activeAt >= 0) {
              this.scroll.scroll_to_item(this.activeAt);
              cx.notify();
            }
          })
          .on_mouse_up("left", (_e, cx) => {
            this.pressed = this.over = null;
            cx.notify();
          })
          .children(list),
      );
  }
}
