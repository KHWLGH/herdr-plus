import { mkdir, writeFile } from "fs/promises";
import {
  appHome,
  home,
  shared,
  setShared,
  panes,
  spaces,
  terminals,
  theme,
  settings,
  layout,
  layoutOptions,
  focused,
  exec,
  hc,
  run,
  openOverlay,
  notify,
  window as win,
} from "herdr";
import { tr } from "./i18n.js";

export function isWindows() {
  const p = win()?.platform;
  if (p) return p === "windows";
  return /^[A-Za-z]:[\\/]/.test(home() || "");
}

export function isWslMode() {
  try {
    return win()?.platform === "windows" && Boolean(settings()?.wsl);
  } catch {
    return false;
  }
}

export function activeWslDistro() {
  try {
    const w = settings()?.wsl;
    return typeof w === "string" && w.trim() ? w.trim() : null;
  } catch {
    return null;
  }
}

/** True when `exec(..., { on })` runs on a local native Windows host (NOT remote SSH and NOT WSL Linux). */
export function isWindowsExec(on = null) {
  return !on && isWindows() && !isWslMode();
}

const pwshStateByMachine = new Map();

/**
 * Runs PowerShell 7+ (`pwsh`) by default on Windows (matching Herdr's native shell),
 * only falling back to legacy `powershell` when `pwsh` is genuinely absent on the target host.
 */
export async function execPwsh(args, opts = {}) {
  const key = opts?.on ?? "";
  const preferLegacy = pwshStateByMachine.get(key) === false;
  if (!preferLegacy) {
    try {
      const r = await exec("pwsh", args, opts);
      pwshStateByMachine.set(key, true);
      return r;
    } catch (e) {
      const msg = String(e?.message ?? e);
      if (/not found|cannot start|enoent|program not found/i.test(msg)) {
        pwshStateByMachine.set(key, false);
      } else {
        throw e;
      }
    }
  }
  return exec("powershell", args, opts);
}

export function withAlpha(hex, alphaHex = "66") {
  if (!hex || typeof hex !== "string") return "#888888" + alphaHex;
  const clean = hex.trim();
  if (clean.length === 7 && clean.startsWith("#")) return clean + alphaHex;
  if (clean.length === 9 && clean.startsWith("#")) return clean.slice(0, 7) + alphaHex;
  if (clean.length === 4 && clean.startsWith("#")) {
    return "#" + clean[1] + clean[1] + clean[2] + clean[2] + clean[3] + clean[3] + alphaHex;
  }
  return clean;
}

export function normalizeHexColor(hex) {
  if (!hex || typeof hex !== "string") return "";
  const clean = hex.trim();
  if (!clean.startsWith("#")) return "";
  let body = clean.slice(1);
  if (body.length === 3) {
    body = body[0] + body[0] + body[1] + body[1] + body[2] + body[2];
  } else if (body.length === 8) {
    body = body.slice(0, 6);
  }
  if (!/^[0-9a-fA-F]{6}$/.test(body)) return "";
  return "#" + body.toLowerCase();
}

export function isLightHex(hex) {
  const norm = normalizeHexColor(hex);
  if (!norm) return false;
  const r = parseInt(norm.slice(1, 3), 16);
  const g = parseInt(norm.slice(3, 5), 16);
  const b = parseInt(norm.slice(5, 7), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b >= 140;
}

let lastSyncedDisplaySig = "";

export function syncActiveDisplayTheme(t = null) {
  const cur = t ?? theme();
  const fg = normalizeHexColor(cur?.foreground);
  const bg = normalizeHexColor(cur?.background);
  const cursor = normalizeHexColor(cur?.cursor) || fg;
  if (!fg || !bg) return null;
  const light = isLightHex(bg);
  const sig = `${fg}|${bg}|${cursor}`;
  const payload = { fg, bg, cursor, light, updated_at: Date.now() };
  if (sig === lastSyncedDisplaySig) return payload;
  lastSyncedDisplaySig = sig;
  setShared("plus.display.theme", payload);
  const ah = appHome();
  if (ah) {
    const dir = joinPath(ah, "data");
    const file = joinPath(dir, "plus-display.json");
    mkdir(dir, { recursive: true })
      .then(() => writeFile(file, JSON.stringify(payload, null, 2) + "\n", "utf8"))
      .catch(() => {});
  }
  return payload;
}

export function resolvePeekBackdrop(terminalAddr, t = null) {
  const curTheme = t ?? theme();
  const hostIsLight = isLightHex(curTheme?.background);
  const overrides = shared("plus.peek.contrastOverrides") ?? {};
  const manual = terminalAddr ? overrides[terminalAddr] : null;

  if (manual === "dark") {
    return { dark: true, themeOverride: hostIsLight ? "graphite" : null, auto: false, reason: "manual-dark" };
  }
  if (manual === "light") {
    return { dark: false, themeOverride: hostIsLight ? null : "paper", auto: false, reason: "manual-light" };
  }
  if (shared("plus.peek.darkTerminal") === true) {
    return { dark: true, themeOverride: hostIsLight ? "graphite" : null, auto: false, reason: "global-dark" };
  }

  const term = terminalAddr ? terminals().find((x) => x.address === terminalAddr) : null;
  const hasPane = terminalAddr ? panes().some((p) => p.terminal === terminalAddr) : false;
  const bornMode = String(term?.labels?.["herdr.display_mode"] || "").toLowerCase();

  if (bornMode === "light") {
    return {
      dark: false,
      themeOverride: hostIsLight ? null : "paper",
      auto: !hostIsLight,
      reason: "born-light",
    };
  }
  if (bornMode === "dark") {
    return {
      dark: true,
      themeOverride: hostIsLight ? "graphite" : null,
      auto: hostIsLight,
      reason: "born-dark",
    };
  }
  // Plain `hc run --bg` terminals without explicit display colors receive Ghostty's dark #282c34 OSC 11 at startup.
  // Automatically apply a dark terminal backdrop on light themes so dark-mode TUIs stay crisp and readable.
  if (!hasPane && hostIsLight) {
    return {
      dark: true,
      themeOverride: "graphite",
      auto: true,
      reason: "headless-default-dark",
    };
  }
  return {
    dark: !hostIsLight,
    themeOverride: null,
    auto: false,
    reason: "host",
  };
}

export function toSlash(p) {
  if (!p) return "";
  let s = String(p).replace(/\\/g, "/");
  if (s.length > 3 && s.endsWith("/")) s = s.replace(/\/+$/, "");
  else if (s.length > 1 && !/^[A-Za-z]:\/$/.test(s) && s.endsWith("/")) s = s.replace(/\/+$/, "");
  return s;
}

export function toNativePath(p) {
  if (!p) return "";
  if (isWindows()) return String(p).replace(/\//g, "\\");
  return String(p);
}

export function baseName(p) {
  if (!p) return "";
  const clean = String(p).replace(/[\\/]+$/, "");
  if (!clean) return "/";
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean;
}

export function dirName(p) {
  if (!p) return "";
  const s = toSlash(p).replace(/\/+$/, "");
  if (!s) return "/";
  const idx = s.lastIndexOf("/");
  if (idx < 0) return "";
  if (idx === 0) return "/";
  if (idx === 2 && /^[A-Za-z]:/.test(s)) return s.slice(0, 3);
  return s.slice(0, idx);
}

export function joinPath(base, rel) {
  if (!rel) return toSlash(base);
  const r = String(rel).replace(/\\/g, "/");
  if (/^[A-Za-z]:\//.test(r) || r.startsWith("/")) return r;
  const rawBase = toSlash(base);
  const b = rawBase.replace(/\/+$/, "");
  const parts = b ? b.split("/") : rawBase.startsWith("/") ? [""] : [];
  for (const seg of r.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length > 1 || (parts.length === 1 && !/^[A-Za-z]:$/.test(parts[0]))) parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join("/") || "/";
}

export function shortPath(cwd) {
  if (!cwd) return "";
  const h = toSlash(home());
  const c = toSlash(cwd);
  if (!h) return cwd;
  if (c.toLowerCase() === h.toLowerCase()) return "~";
  const prefix = h.endsWith("/") ? h : h + "/";
  if (c.toLowerCase().startsWith(prefix.toLowerCase())) {
    return "~/" + c.slice(prefix.length);
  }
  return cwd;
}

export function findLayoutNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findLayoutNode(child, id);
    if (found) return found;
  }
  return null;
}

export function effectiveSpaceFolder(space, allPanes) {
  if (!space) return "";
  const overrides = shared("plus.space.folders") ?? {};
  if (overrides[space.id]) return overrides[space.id];
  const ps = allPanes ?? panes();
  const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
  const liveCwd = ps.find((p) => tabIds.has(p.tab) && p.cwd)?.cwd;
  return liveCwd || space.folder || "";
}

export function setSpaceFolderOverride(spaceId, folder) {
  if (!spaceId || !folder) return;
  const cur = { ...(shared("plus.space.folders") ?? {}) };
  cur[spaceId] = toNativePath(folder);
  setShared("plus.space.folders", cur);
}

export function syncAllSpaceFoldersFromTerminals() {
  const sp = spaces();
  const ps = panes();
  const cur = { ...(shared("plus.space.folders") ?? {}) };
  let count = 0;
  for (const s of sp) {
    const tabIds = new Set((s.tabs ?? []).map((t) => t.id));
    const liveCwd = ps.find((p) => tabIds.has(p.tab) && p.cwd)?.cwd;
    if (liveCwd && cur[s.id] !== toNativePath(liveCwd)) {
      cur[s.id] = toNativePath(liveCwd);
      count++;
    }
  }
  setShared("plus.space.folders", cur);
  return count;
}

export function isPaneBusy(pane) {
  if (!pane || !pane.terminal) return false;
  if (pane.program?.agent) return true;
  if (pane.status === "working" || pane.status === "blocked") return true;
  if (pane.program && !pane.program.shell) return true;
  return false;
}

export function isTabBusy(tabId, allPanes) {
  const ps = allPanes ?? panes();
  return ps.some((p) => p.tab === tabId && isPaneBusy(p));
}

export function isSpaceBusy(space, allPanes) {
  if (!space) return false;
  const ps = allPanes ?? panes();
  const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
  return ps.some((p) => tabIds.has(p.tab) && isPaneBusy(p));
}

export function confirmIfNeeded({ busy, title, detail, confirmText = tr("确认继续", "Confirm"), command, sharedAction, onConfirm }) {
  if (!busy) {
    if (sharedAction?.key) setShared(sharedAction.key, sharedAction.value);
    if (command?.name) run(command.name, command.args ?? {});
    if (onConfirm) onConfirm();
    return;
  }
  openOverlay({
    mod: "plus-confirm",
    kind: "dialog",
    width: 430,
    height: 210,
    props: { title, detail, confirmText, command, sharedAction },
  });
}

export const EMPTY_MOD = "plus-empty";
export const NEW_TAB_ICON = "compass";
export const PENDING_NEW_TAB_SPACES_KEY = "plus.spaces.pendingNewTab";

export function isEmptyModTab(tab, allPanes) {
  if (!tab) return false;
  const ps = allPanes ?? panes();
  if (ps.some((p) => p.tab === tab.id && p.mod === EMPTY_MOD)) return true;
  const marked = shared("plus.empty.tabIds");
  return Array.isArray(marked) && marked.includes(tab.id);
}

export function realTabsOfSpace(space, allPanes) {
  const ps = allPanes ?? panes();
  return (space?.tabs ?? []).filter((t) => !isEmptyModTab(t, ps));
}

export function emptyTabsOfSpace(space, allPanes) {
  const ps = allPanes ?? panes();
  return (space?.tabs ?? []).filter((t) => isEmptyModTab(t, ps));
}

export function preserveSpaceMetadataBeforeEmpty(space, allPanes) {
  if (!space) return "";
  const ps = allPanes ?? panes();
  const folder = effectiveSpaceFolder(space, ps);
  if (folder && !space.machine) {
    setSpaceFolderOverride(space.id, folder);
  }
  if (!space.named && space.name && space.name !== "~") {
    run("space.rename", { id: space.id, name: space.name });
  }
  return folder;
}

export function openEmptyTabInSpace(space, allPanes) {
  if (!space) return;
  const ps = allPanes ?? panes();
  const folder = preserveSpaceMetadataBeforeEmpty(space, ps);
  run("tab.new", {
    name: tr("新标签页", "New Tab"),
    space: space.id,
    mod: EMPTY_MOD,
    props: {
      spaceId: space.id,
      folder,
      machine: space.machine ?? null,
    },
  });
}

export const openNewTabInSpace = openEmptyTabInSpace;

export function createSpaceWithNewTab({ name = null, folder = null, machine = undefined, focus = undefined } = {}) {
  const sp = spaces();
  const ps = panes();
  const activeSpace = sp.find((s) => s.active) ?? null;
  const targetMachine = machine !== undefined ? (machine || null) : (activeSpace?.machine ?? null);
  const resolvedFolder =
    folder || (!targetMachine && activeSpace ? effectiveSpaceFolder(activeSpace, ps) : "") || null;
  const resolvedName = name && name !== "~" ? name : null;
  const now = Date.now();
  const token = `snt-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const prevQueue = Array.isArray(shared(PENDING_NEW_TAB_SPACES_KEY)) ? shared(PENDING_NEW_TAB_SPACES_KEY) : [];
  const nextQueue = prevQueue.filter((item) => item?.token && now - Number(item.createdAt ?? 0) < 15000);
  nextQueue.push({
    token,
    beforeIds: sp.map((s) => s.id),
    name: resolvedName,
    folder: resolvedFolder,
    machine: targetMachine,
    createdAt: now,
  });
  setShared(PENDING_NEW_TAB_SPACES_KEY, nextQueue);
  run("space.new", {
    ...(resolvedName ? { name: resolvedName } : {}),
    ...(resolvedFolder ? { folder: resolvedFolder } : {}),
    machine: targetMachine ?? "",
    ...(focus !== undefined ? { focus } : {}),
  });
}

export function processPendingNewTabSpaces(allSpaces, allPanes, handledTokens = null) {
  const rawQueue = shared(PENDING_NEW_TAB_SPACES_KEY);
  if (!Array.isArray(rawQueue) || rawQueue.length === 0) return false;

  const sp = allSpaces ?? spaces();
  const ps = allPanes ?? panes();
  const now = Date.now();
  const nextQueue = [];
  const claimedSpaceIds = new Set();
  let changed = false;

  for (const item of rawQueue) {
    if (!item?.token || now - Number(item.createdAt ?? 0) > 15000) {
      changed = true;
      continue;
    }
    if (handledTokens?.has(item.token)) {
      changed = true;
      continue;
    }
    const beforeSet = new Set(Array.isArray(item.beforeIds) ? item.beforeIds : []);
    const created = sp.find(
      (s) =>
        !beforeSet.has(s.id) &&
        !claimedSpaceIds.has(s.id) &&
        (s.machine ?? null) === (item.machine ?? null),
    );
    if (!created || (created.tabs?.length ?? 0) === 0) {
      nextQueue.push(item);
      continue;
    }

    claimedSpaceIds.add(created.id);
    handledTokens?.add(item.token);
    changed = true;

    const resolvedFolder = item.folder || effectiveSpaceFolder(created, ps);
    if (resolvedFolder && !created.machine) {
      setSpaceFolderOverride(created.id, resolvedFolder);
    }
    const resolvedName =
      item.name && item.name !== "~"
        ? item.name
        : created.name && created.name !== "~"
          ? created.name
          : resolvedFolder
            ? baseName(resolvedFolder)
            : created.name;
    let renamed = Boolean(created.named);
    if (resolvedName && resolvedName !== "~" && (!created.named || created.name !== resolvedName)) {
      run("space.rename", { id: created.id, name: resolvedName });
      renamed = true;
    }

    const initialTabs = [...(created.tabs ?? [])];
    const nonEmptyTabs = initialTabs.filter((tb) => !isEmptyModTab(tb, ps));
    if (nonEmptyTabs.length > 0) {
      openNewTabInSpace(
        {
          ...created,
          named: renamed,
          name: resolvedName || created.name,
          folder: resolvedFolder || created.folder,
        },
        ps,
      );
      for (const initTab of nonEmptyTabs) {
        run("tab.close", { id: initTab.id, confirmed: true });
      }
    }
  }

  if (handledTokens && handledTokens.size > 64) {
    const keep = [...handledTokens].slice(-32);
    handledTokens.clear();
    for (const k of keep) handledTokens.add(k);
  }
  if (changed) {
    setShared(PENDING_NEW_TAB_SPACES_KEY, nextQueue);
  }
  return changed;
}

export function closeTabKeepSpace(tabId = null, { skipConfirm = false } = {}) {
  const sp = spaces();
  const ps = panes();
  let space = null;
  let tab = null;
  if (tabId) {
    for (const s of sp) {
      const hit = (s.tabs ?? []).find((t) => t.id === tabId);
      if (hit) {
        space = s;
        tab = hit;
        break;
      }
    }
  } else {
    space = sp.find((s) => s.active) ?? null;
    tab = space?.tabs?.find((t) => t.active) ?? null;
  }
  if (!space || !tab) return;

  const allTabs = space.tabs ?? [];
  const isSoleTab = allTabs.length <= 1 && allTabs[0]?.id === tab.id;

  if (isEmptyModTab(tab, ps)) {
    if (isSoleTab) {
      notify({
        title: tr("当前已是最后一个新标签页", "This is the last New Tab"),
        body: tr(
          "如需关闭工作区，请在左侧工作区栏右键选择「关闭工作区」",
          "To close this workspace, right-click it in the left sidebar and choose Close Workspace",
        ),
        level: "info",
        timeout: 2400,
      });
      return;
    }
    run("tab.close", { id: tab.id, confirmed: true });
    return;
  }

  const pinned = shared("plus.tabs.pinned") ?? [];
  if (!skipConfirm && Array.isArray(pinned) && pinned.includes(tab.id)) {
    notify({
      title: tr("标签已固定", "Tab is pinned"),
      body: tr("请先右键取消固定后再关闭", "Right-click to unpin before closing"),
      level: "info",
      timeout: 1800,
    });
    return;
  }

  const busy = !skipConfirm && isTabBusy(tab.id, ps);

  if (busy) {
    const lead = ps.find((p) => p.tab === tab.id && p.program?.agent) ?? ps.find((p) => p.tab === tab.id);
    const label = tab.named ? tab.name : (lead?.program?.name ?? tab.name ?? tr("标签页", "Tab"));
    confirmIfNeeded({
      busy: true,
      title: tr(`关闭运行中的标签页 "${label}"`, `Close running tab "${label}"`),
      detail: tr(
        "该标签页内存在正在运行的 Agent 或前台进程，确定关闭吗？（工作区将被保留）",
        "This tab has a running agent or foreground process. Close anyway? (The workspace will be kept.)",
      ),
      confirmText: tr("确认关闭", "Close"),
      sharedAction: {
        key: "plus.tabs.forceClose",
        value: { tabId: tab.id, at: Date.now() },
      },
    });
    return;
  }

  if (isSoleTab) {
    openNewTabInSpace(space, ps);
  }
  run("tab.close", { id: tab.id, confirmed: true });
}

export function closePaneKeepSpace(paneId = null) {
  const ps = panes();
  const targetId = paneId ?? focused()?.pane ?? null;
  if (!targetId) return;
  const paneObj = ps.find((p) => p.pane === targetId);
  if (!paneObj) return;
  const tabPanes = ps.filter((p) => p.tab === paneObj.tab);
  if (tabPanes.length <= 1) {
    closeTabKeepSpace(paneObj.tab);
    return;
  }
  confirmIfNeeded({
    busy: isPaneBusy(paneObj),
    title: tr("关闭运行中的分屏", "Close running pane"),
    detail: tr("该分屏中有正在运行的 Agent 或程序，确定强制关闭吗？", "An agent or program is still running in this pane. Force close it?"),
    confirmText: tr("确认关闭", "Close"),
    command: { name: "pane.close", args: { pane: paneObj.pane } },
  });
}

export function markSpaceExplicitClosing(spaceId) {
  if (!spaceId) return;
  const now = Date.now();
  const explicit = { ...(shared("plus.spaces.explicitClosed") ?? {}) };
  explicit[spaceId] = now;
  // Prune entries older than 60s
  for (const [k, ts] of Object.entries(explicit)) {
    if (now - Number(ts) > 60000) delete explicit[k];
  }
  setShared("plus.spaces.explicitClosed", explicit);

  const retained = shared("plus.spaces.retained");
  if (retained && typeof retained === "object" && spaceId in retained) {
    const nextRetained = { ...retained };
    delete nextRetained[spaceId];
    setShared("plus.spaces.retained", nextRetained);
  }
}

export function closeWorkspaceExplicitly(spaceId = null) {
  const sp = spaces();
  const space = spaceId ? sp.find((s) => s.id === spaceId) : sp.find((s) => s.active);
  if (!space) return;
  const ps = panes();
  const busy = isSpaceBusy(space, ps);
  if (!busy) {
    markSpaceExplicitClosing(space.id);
    run("space.close", { id: space.id, confirmed: true });
    return;
  }
  confirmIfNeeded({
    busy: true,
    title: tr(`关闭工作区 "${space.name ?? ""}"`, `Close Workspace "${space.name ?? ""}"`),
    detail: tr(
      "该工作区中存在正在运行的 Agent 或终端，关闭将终止其所有终端。",
      "This workspace has running agents or terminals. Closing it will terminate all of them.",
    ),
    confirmText: tr("确认关闭", "Close"),
    sharedAction: {
      key: "plus.spaces.explicitCloseReq",
      value: { id: space.id, at: Date.now() },
    },
    command: { name: "space.close", args: { id: space.id, confirmed: true } },
  });
}

export function locationContext() {
  const sp = spaces();
  const space = sp.find((s) => s.active);
  const f = focused();
  const ps = panes();
  const pane = f?.pane ? ps.find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null
    ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null)
    : (space?.machine ?? null);
  const cwd = pane?.cwd || f?.cwd || effectiveSpaceFolder(space, ps);
  return { cwd, on, space };
}

export async function openInExplorer(folder, on = null) {
  if (!folder) return;
  if (on) {
    notify({
      title: tr("远程目录", "Remote folder"),
      body: tr("远程主机目录暂不支持打开本地资源管理器", "Cannot open a remote folder in local file explorer"),
      level: "warning",
    });
    return;
  }
  if (isWindows()) {
    try {
      await exec("explorer.exe", [toNativePath(folder)]);
    } catch (e) {
      notify({ title: tr("打开资源管理器失败", "Failed to open Explorer"), body: String(e), level: "error" });
    }
  } else {
    const cmd = win()?.platform === "macos" ? "open" : "xdg-open";
    await exec(cmd, [folder]).catch(() => {});
  }
}

export async function openInAntigravity(targetPath, on = null) {
  if (!targetPath) return;
  if (on) {
    notify({
      title: tr("远程目录", "Remote folder"),
      body: tr("仅支持打开本机目录", "Only local folders can be opened"),
      level: "warning",
    });
    return;
  }
  const target = isWindows() ? toNativePath(targetPath) : targetPath;
  try {
    const r = isWindows()
      ? await exec("cmd", ["/c", "agy", target])
      : await exec("agy", [target]);
    if (r.code !== 0) throw new Error(r.stderr || r.stdout || `exit ${r.code}`);
  } catch (e) {
    notify({ title: tr("未能打开 Antigravity", "Failed to open Antigravity"), body: String(e.message ?? e), level: "warning" });
  }
}

export async function openExternalTerminal(folder, on = null) {
  if (!folder || on) return;
  const target = toNativePath(folder);
  if (isWindows()) {
    try {
      const r = await exec("cmd", ["/c", "start", "", "wt.exe", "-d", target]);
      if (r.code === 0) return;
    } catch {}
    try {
      const escaped = target.replace(/'/g, "''");
      const r = await exec("cmd", [
        "/c",
        "start",
        "",
        "pwsh.exe",
        "-NoExit",
        "-Command",
        `Set-Location -LiteralPath '${escaped}'`,
      ]);
      if (r.code === 0) return;
    } catch {}
    try {
      const escaped = target.replace(/'/g, "''");
      await exec("cmd", [
        "/c",
        "start",
        "",
        "powershell.exe",
        "-NoExit",
        "-Command",
        `Set-Location -LiteralPath '${escaped}'`,
      ]);
    } catch (e) {
      notify({ title: tr("打开外部终端失败", "Failed to open external terminal"), body: String(e.message ?? e), level: "error" });
    }
  }
}

export function findTargetTerminalForSpace(spaceId) {
  const sp = spaces();
  const space = sp.find((s) => s.id === spaceId) ?? sp.find((s) => s.active);
  if (!space) return null;
  const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
  const activeTab = space.tabs?.find((t) => t.active);
  const ps = panes().filter((p) => tabIds.has(p.tab) && p.terminal);
  const f = focused();
  if (f?.terminal && ps.some((p) => p.terminal === f.terminal)) {
    return f.terminal;
  }
  if (activeTab) {
    const activeTabAgent = ps.find((p) => p.tab === activeTab.id && p.program?.agent);
    if (activeTabAgent) return activeTabAgent.terminal;
  }
  const anyAgent = ps.find((p) => p.program?.agent);
  if (anyAgent) return anyAgent.terminal;
  if (activeTab) {
    const activeTabTerm = ps.find((p) => p.tab === activeTab.id);
    if (activeTabTerm) return activeTabTerm.terminal;
  }
  return ps[0]?.terminal ?? null;
}

export async function sendToActiveAgent(text, spaceId = null, { switchFocus = false } = {}) {
  const target = findTargetTerminalForSpace(spaceId);
  if (!target) {
    notify({
      title: tr("没有可用的终端或 Agent", "No active terminal or agent"),
      body: tr("请先在当前工作区打开一个终端或 Agent", "Open a terminal or agent in the current workspace first"),
      level: "warning",
    });
    return false;
  }
  try {
    const r = await hc(["send", target, text]);
    if (r.code !== 0) throw new Error(r.stderr || r.stdout || `exit ${r.code}`);
    const preview = text.trim().replace(/\s+/g, " ").slice(0, 90);
    notify({
      title: tr(`已发送至 ${target}`, `Sent to ${target}`),
      body: preview + (text.length > 90 ? "…" : ""),
      level: "success",
      timeout: 3500,
    });
    if (switchFocus) run("pane.focus", { terminal: target });
    return true;
  } catch (e) {
    notify({ title: tr("发送到 Agent 失败", "Failed to send to agent"), body: String(e.message ?? e), level: "error" });
    return false;
  }
}

export function openDiffTab(spaceId = null, file = null, scope = null, commitSha = null) {
  const sp = spaces();
  const targetSpace = sp.find((s) => s.id === spaceId) ?? sp.find((s) => s.active);
  if (!targetSpace) return;
  const root = layout();
  const panel = findLayoutNode(root, "panel");
  const panelBody = findLayoutNode(root, "panel-body");
  if (panel && !panel.hidden && panelBody?.active === "changes") {
    run("layout.hide", { id: "panel" });
  }
  if (file || scope || commitSha) {
    setShared("plus.diff.request", {
      spaceId: targetSpace.id,
      file: file ?? null,
      scope: scope ?? null,
      commitSha: commitSha ?? null,
      at: Date.now(),
    });
  }
  const existing = (targetSpace.tabs ?? []).find((t) => {
    if (t.name === "Git" || t.name === "Diff") return true;
    return panes().some((p) => p.tab === t.id && p.mod === "plus-diff");
  });
  if (existing) {
    run("tab.select", { id: existing.id });
    return;
  }
  run("tab.new", {
    name: "Git",
    space: targetSpace.id,
    mod: "plus-diff",
    props: { spaceId: targetSpace.id, file, scope, commitSha },
  });
}

export function bumpGitState() {
  setShared("plus.git.bump", Date.now());
}

export function dockGitToSidebar({
  spaceId = null,
  mode = "working",
  file = null,
  section = null,
  commitSha = null,
  historyPath = null,
} = {}) {
  const sp = spaces();
  const targetSpace = sp.find((s) => s.id === spaceId) ?? sp.find((s) => s.active);
  setShared("plus.git.sidebar", {
    spaceId: targetSpace?.id ?? spaceId,
    mode,
    file,
    section,
    commitSha,
    historyPath,
    at: Date.now(),
  });
  run("layout.select", { stack: "panel-body", child: "changes" });
  run("layout.show", { id: "panel" });
  if (targetSpace) {
    const ps = panes();
    const gitTab = (targetSpace.tabs ?? []).find((t) => ps.some((p) => p.tab === t.id && p.mod === "plus-diff"));
    if (gitTab) closeTabKeepSpace(gitTab.id, { skipConfirm: true });
  }
}

export function openSessionsTab(spaceId = null, extraProps = {}) {
  const sp = spaces();
  const targetSpace = sp.find((s) => s.id === spaceId) ?? sp.find((s) => s.active);
  if (!targetSpace) return;
  const root = layout();
  const panel = findLayoutNode(root, "panel");
  const panelBody = findLayoutNode(root, "panel-body");
  if (panel && !panel.hidden && panelBody?.active === "sessions") {
    run("layout.hide", { id: "panel" });
  }
  const ps = panes();
  const existing = (targetSpace.tabs ?? []).find((t) =>
    ps.some((p) => p.tab === t.id && p.mod === "plus-sessions"),
  );
  if (existing) {
    run("tab.select", { id: existing.id });
    return;
  }
  run("tab.new", {
    name: tr("对话", "Sessions"),
    space: targetSpace.id,
    mod: "plus-sessions",
    props: { spaceId: targetSpace.id, ...extraProps },
  });
}

export function dockSessionsToSidebar(spaceId = null) {
  const sp = spaces();
  const targetSpace = sp.find((s) => s.id === spaceId) ?? sp.find((s) => s.active);
  run("layout.select", { stack: "panel-body", child: "sessions" });
  run("layout.show", { id: "panel" });
  if (targetSpace) {
    const ps = panes();
    const sessTab = (targetSpace.tabs ?? []).find((t) => ps.some((p) => p.tab === t.id && p.mod === "plus-sessions"));
    if (sessTab) closeTabKeepSpace(sessTab.id, { skipConfirm: true });
  }
}

export function openSubagentsTab(spaceId = null, extraProps = {}) {
  const sp = spaces();
  const targetSpace = sp.find((s) => s.id === spaceId) ?? sp.find((s) => s.active);
  if (!targetSpace) return;
  const root = layout();
  const panel = findLayoutNode(root, "panel");
  const panelBody = findLayoutNode(root, "panel-body");
  if (panel && !panel.hidden && panelBody?.active === "subagents") {
    run("layout.hide", { id: "panel" });
  }
  const ps = panes();
  const existing = (targetSpace.tabs ?? []).find((t) =>
    ps.some((p) => p.tab === t.id && p.mod === "plus-subagents"),
  );
  if (existing) {
    run("tab.select", { id: existing.id });
    return;
  }
  run("tab.new", {
    name: tr("协同", "Sub-agents"),
    space: targetSpace.id,
    mod: "plus-subagents",
    props: { spaceId: targetSpace.id, ...extraProps },
  });
}

export function dockSubagentsToSidebar(spaceId = null) {
  const sp = spaces();
  const targetSpace = sp.find((s) => s.id === spaceId) ?? sp.find((s) => s.active);
  run("layout.select", { stack: "panel-body", child: "subagents" });
  run("layout.show", { id: "panel" });
  if (targetSpace) {
    const ps = panes();
    const subTab = (targetSpace.tabs ?? []).find((t) => ps.some((p) => p.tab === t.id && p.mod === "plus-subagents"));
    if (subTab) closeTabKeepSpace(subTab.id, { skipConfirm: true });
  }
}

export function openSubagentPeek(terminalAddr) {
  if (!terminalAddr) return null;
  const backdrop = resolvePeekBackdrop(terminalAddr);
  const termBlock = {
    id: "plus-peek-term",
    type: "block",
    background: "background",
    radius: 8,
    border: { width: 1, color: "border" },
    terminal_padding: [16, 12],
    ...(backdrop.themeOverride ? { theme: backdrop.themeOverride } : {}),
    content: { terminal: terminalAddr },
  };
  return openOverlay({
    kind: "window",
    key: "plus-peek",
    width: 0.72,
    height: 0.68,
    layout: {
      id: "plus-peek-root",
      type: "column",
      background: "canvas",
      resizable: false,
      children: [
        {
          id: "plus-peek-hdr",
          type: "block",
          size: { px: 42 },
          content: { mod: "plus-peek", props: { terminal: terminalAddr, part: "header" } },
        },
        {
          id: "plus-peek-body",
          type: "column",
          padding: 8,
          background: "canvas",
          resizable: false,
          children: [termBlock],
        },
        {
          id: "plus-peek-ftr",
          type: "block",
          size: { px: 34 },
          content: { mod: "plus-peek", props: { terminal: terminalAddr, part: "footer" } },
        },
      ],
    },
  });
}

export function openViewerTabOrPane({ root, file, on = null, line = null, split = false, forceNewTab = false }) {
  if (!root || !file) return;
  const fullName = baseName(file);
  const ps = panes();
  const activeSpace = spaces().find((s) => s.active);
  const tabIds = new Set((activeSpace?.tabs ?? []).map((t) => t.id));
  const activeTabId = (activeSpace?.tabs ?? []).find((t) => t.active)?.id ?? null;

  if (!split && !forceNewTab) {
    const existingViewerPane =
      (activeTabId && ps.find((p) => p.tab === activeTabId && p.mod === "plus-viewer")) ||
      ps.find((p) => tabIds.has(p.tab) && p.mod === "plus-viewer");
    if (existingViewerPane) {
      if (existingViewerPane.tab !== activeTabId) run("tab.select", { id: existingViewerPane.tab });
      run("pane.focus", { pane: existingViewerPane.pane });
      setShared("plus.viewer.request", {
        targetPane: existingViewerPane.pane,
        root,
        file,
        on,
        line,
        at: Date.now(),
      });
      return;
    }
  }

  const reqId = `v-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  setShared("plus.viewer.request", {
    viewerId: reqId,
    root,
    file,
    on,
    line,
    at: Date.now(),
  });
  if (split) {
    run("pane.split", {
      direction: "right",
      mod: "plus-viewer",
      props: { viewerId: reqId, root, file, on, line },
    });
  } else {
    run("tab.new", {
      name: fullName,
      space: activeSpace?.id,
      mod: "plus-viewer",
      props: { viewerId: reqId, root, file, on, line },
    });
  }
}

// =========================================================================
// Herdr 0.1.19+ Official Sheet Layout Helpers (sidebar rail/hide, program ink)
// =========================================================================

export const DEFAULT_SIDEBAR_WIDTH = 268;
export const SETTINGS_OVERLAY = { width: 880, height: 620 };
export const sidebarExpanded = (width) => typeof width === "number" && width >= 160;
export const sidebarRailWidth = () => (win()?.platform === "macos" ? 76 : 44);

export function safeLayoutOptions() {
  try {
    return typeof layoutOptions === "function" ? (layoutOptions() ?? {}) : {};
  } catch {
    return {};
  }
}

export function sidebarButtonMode() {
  return safeLayoutOptions().sidebar_button === "hide" ? "hide" : "rail";
}

export function sidebarWidthKey(name = shared("layout")) {
  return JSON.stringify(["sidebar.width", name]);
}

export function resizeSidebarSheet(px) {
  run("layout.resize", { id: "sidebar", px });
}

export function hideSidebarSheet() {
  run("layout.hide", { id: "sidebar" });
  run("layout.show", { id: "sheet-left-margin" });
}

export function showSidebarSheet() {
  run("layout.show", { id: "sidebar" });
  run("layout.hide", { id: "sheet-left-margin" });
}

export function rememberSidebarWidth(root, sidebar) {
  if (!sidebar || (!sidebar.hidden && sidebarExpanded(sidebar.size?.px))) return;
  const key = sidebarWidthKey();
  if (sidebarExpanded(shared(key))) return;
  const source = root?.cloned_from?.name;
  const inherited = [
    sidebar.size?.px,
    source ? shared(sidebarWidthKey(source)) : null,
    shared("sidebar.width"),
  ].find(sidebarExpanded);
  if (inherited !== undefined) setShared(key, inherited);
}

export function toggleSidebarSheet() {
  const root = layout();
  const sidebar = findLayoutNode(root, "sidebar");
  if (!sidebar) return;
  const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
  if (sidebar.hidden || !sidebarExpanded(width)) {
    rememberSidebarWidth(root, sidebar);
    const remembered = shared(sidebarWidthKey());
    const nextPx = sidebarExpanded(width)
      ? width
      : sidebarExpanded(remembered)
        ? remembered
        : DEFAULT_SIDEBAR_WIDTH;
    setShared("sidebar.collapsed", false);
    resizeSidebarSheet(nextPx);
    if (sidebar.hidden) showSidebarSheet();
    return;
  }
  setShared(sidebarWidthKey(), width);
  setShared("sidebar.width", width);
  setShared("sidebar.collapsed", true);
  if (sidebarButtonMode() === "hide") hideSidebarSheet();
  else resizeSidebarSheet(sidebarRailWidth());
}

export function inkOnHex(hex) {
  const s = String(hex ?? "");
  if (!s.startsWith("#") || s.length < 7) return "#ffffff";
  const lin = (v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(s.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

export function mixHex(background, foreground, weight) {
  const bg = String(background ?? "");
  const fg = String(foreground ?? "");
  if (!bg.startsWith("#") || bg.length < 7 || !fg.startsWith("#") || fg.length < 7) return foreground;
  return (
    "#" +
    [1, 3, 5]
      .map((i) => {
        const base = parseInt(bg.slice(i, i + 2), 16);
        const ink = parseInt(fg.slice(i, i + 2), 16);
        return Math.round(base + (ink - base) * weight)
          .toString(16)
          .padStart(2, "0");
      })
      .join("")
  );
}

export function programThemeInk(baseTheme, background) {
  const fg = inkOnHex(background);
  return {
    ...baseTheme,
    foreground: fg,
    muted: fg,
    dim: mixHex(background, fg, 0.78),
    hover: mixHex(background, fg, 0.12),
    accent: fg,
    working: fg,
    blocked: fg,
    done: fg,
  };
}

// =========================================================================
// Herdr 0.1.19 Space Marks, Shortcuts & Markdown Style Registry
// =========================================================================

export const SPACE_MARK_PALETTE = [
  ["ansi6", "青色", "Cyan"],
  ["ansi3", "琥珀", "Yellow"],
  ["ansi4", "蓝色", "Blue"],
  ["ansi5", "紫色", "Magenta"],
  ["ansi2", "绿色", "Green"],
  ["ansi1", "玫红", "Red"],
];

export const DEFAULT_SPACE_COLOR = SPACE_MARK_PALETTE[0][0];

export const SPACE_MARK_STRONG = {
  ansi6: "#1b8a7e",
  ansi3: "#c8653a",
  ansi4: "#3f74d9",
  ansi5: "#7461e0",
  ansi2: "#2f8f55",
  ansi1: "#c24f84",
};

export function spaceMarkFill(t, color, letters = false) {
  const key = color ?? DEFAULT_SPACE_COLOR;
  if (letters && SPACE_MARK_STRONG[key]) return SPACE_MARK_STRONG[key];
  if (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)) return color;
  return t?.[key] ?? t?.[DEFAULT_SPACE_COLOR] ?? SPACE_MARK_STRONG.ansi6;
}

export function spaceMarkInk(fill) {
  if (!/^#[0-9a-f]{6}$/i.test(String(fill ?? ""))) return "#ffffff";
  if (Object.values(SPACE_MARK_STRONG).includes(fill.toLowerCase())) return "#ffffff";
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(fill.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.18 ? "#1b1b1b" : "#ffffff";
}

export function formatShortcutLabel(keysStr, mac = win()?.platform === "macos") {
  const labels = mac
    ? { control: "⌃", alt: "⌥", shift: "⇧", platform: "⌘", function: "Fn" }
    : { control: "Ctrl", alt: "Alt", shift: "⇧", platform: "Super", function: "Fn" };
  const modifier = new Map([
    ["ctrl", "control"],
    ["alt", "alt"],
    ["shift", "shift"],
    ["fn", "function"],
    ["cmd", "platform"],
    ["super", "platform"],
    ["win", "platform"],
    ["secondary", mac ? "platform" : "control"],
  ]);
  const keyLabels = new Map([
    ...Object.entries(labels),
    ["escape", "Esc"],
    ["pageup", "Page Up"],
    ["pagedown", "Page Down"],
  ]);
  const lowerAscii = (text) => text.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

  return String(keysStr ?? "")
    .split(/\p{White_Space}+/u)
    .filter(Boolean)
    .map((stroke) => {
      const parts = stroke.split("-");
      const held = new Set();
      let key;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        const lower = lowerAscii(part);
        const mod = modifier.get(lower);
        if (mod) {
          held.add(mod);
        } else if (i === parts.length - 1) {
          if (/^[A-Z]$/.test(part)) held.add("shift");
          key = lower;
        } else if (parts[i + 1] === "" && stroke.endsWith("-")) {
          key = "-";
          break;
        } else if (parts[i + 1]?.length > 1 && parts[i + 1].startsWith(">")) {
          key = part;
          i++;
        } else {
          return stroke;
        }
      }
      if (key === undefined) {
        key = ["shift", "control", "alt", "platform", "function"].find((mod) => held.has(mod));
        if (key === undefined) return stroke;
        held.delete(key);
      }
      const first = [...key][0] ?? "";
      const label = keyLabels.get(key) ?? first.toUpperCase() + key.slice(first.length);
      return [...Object.keys(labels).filter((mod) => held.has(mod)).map((mod) => labels[mod]), label].join(
        mac ? "" : " ",
      );
    })
    .join(", ");
}

