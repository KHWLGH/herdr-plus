import {
  home,
  shared,
  setShared,
  panes,
  spaces,
  layout,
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
  const idx = s.lastIndexOf("/");
  if (idx <= 0) return s;
  if (idx === 2 && /^[A-Za-z]:/.test(s)) return s.slice(0, 3);
  return s.slice(0, idx);
}

export function joinPath(base, rel) {
  if (!rel) return toSlash(base);
  const r = String(rel).replace(/\\/g, "/");
  if (/^[A-Za-z]:\//.test(r) || r.startsWith("/")) return r;
  const b = toSlash(base).replace(/\/+$/, "");
  const parts = b ? b.split("/") : [];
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
    if (command) run(command.name, command.args ?? {});
    else if (sharedAction) setShared(sharedAction.key, sharedAction.value);
    else if (onConfirm) onConfirm();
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
      await exec("cmd", [
        "/c",
        "start",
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
  if (targetSpace && (targetSpace.tabs ?? []).length > 1) {
    const ps = panes();
    const gitTab = targetSpace.tabs.find((t) => ps.some((p) => p.tab === t.id && p.mod === "plus-diff"));
    if (gitTab) run("tab.close", { id: gitTab.id, confirmed: true });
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
  if (targetSpace && (targetSpace.tabs ?? []).length > 1) {
    const ps = panes();
    const sessTab = targetSpace.tabs.find((t) => ps.some((p) => p.tab === t.id && p.mod === "plus-sessions"));
    if (sessTab) run("tab.close", { id: sessTab.id, confirmed: true });
  }
}

export function openViewerTabOrPane({ root, file, on = null, line = null, split = false, forceNewTab = false }) {
  if (!root || !file) return;
  const fullName = baseName(file);
  const ps = panes();
  const activeSpace = spaces().find((s) => s.active);
  const tabIds = new Set((activeSpace?.tabs ?? []).map((t) => t.id));

  if (!split && !forceNewTab) {
    const existingViewerPane = ps.find((p) => tabIds.has(p.tab) && p.mod === "plus-viewer");
    if (existingViewerPane) {
      setShared("plus.viewer.request", {
        targetPane: existingViewerPane.pane,
        root,
        file,
        on,
        line,
        at: Date.now(),
      });
      run("tab.select", { id: existingViewerPane.tab });
      run("pane.focus", { pane: existingViewerPane.pane });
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
