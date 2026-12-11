import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Input, InputState, ScrollHandle, Scrollbar } from "gpui-base";
import {
  props,
  theme,
  settings,
  writeTextFile,
  watchFolder,
  shared,
  run,
  exec,
  panes,
  spaces,
  openOverlay,
  closeOverlay,
  notify,
  nextCommand,
  checking,
} from "herdr";
import {
  baseName,
  bumpGitState,
  dirName,
  isWindowsExec,
  joinPath,
  openDiffTab,
  sendToActiveAgent,
  shortPath,
  toSlash,
  withAlpha,
} from "./shared/utils.js";
import { formatByteSize, readTextFileSmart } from "./shared/text-file.js";
import {
  classifyDiffLine,
  clearImageMemCache,
  collectAllImageSources,
  collectAllMermaidBlocks,
  findMatchRanges,
  IMAGE_EXTS,
  isDarkColorHex,
  measureDisplayWidth,
  parseInlineTokens,
  parseLatexDisplay,
  parseMarkdownBlocks,
  parseMermaidDiagram,
  resolveRelativeLink,
  searchMarkdownBlocks,
  stageImageToAppCache,
  stageMermaidSvg,
  tokenizeMarkdownCode,
} from "./shared/md-engine.js";
import { tr } from "./shared/i18n.js";
import { isWindowVisible, lruSet, withBgSlot } from "./shared/perf-guard.js";
import { resolveGitRoot, getCachedRepoStatus, invalidateRepoStatus, GIT_READ } from "./shared/git-cache.js";

const LANG_MAP = {
  ts: "js",
  tsx: "js",
  mts: "js",
  cts: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  toml: "yaml",
  jsonc: "json",
  json5: "json",
  svelte: "html",
  vue: "html",
  mdx: "markdown",
  yml: "yaml",
  h: "c",
  hpp: "cpp",
  hh: "cpp",
  cc: "cpp",
  cxx: "cpp",
  pyi: "py",
  pyw: "py",
  bash: "sh",
  zsh: "sh",
};

const VIEWER_OWNERS = (globalThis[Symbol.for("herdr.plusViewer.owners")] ??= new Map());

const MD_EXTS = new Set(["md", "mdx", "markdown"]);
const IMG_EXTS = IMAGE_EXTS;
const WINDOW_THRESHOLD = 70;
const WINDOW_MIN_BLOCKS = 70;
const WINDOW_OVERSCAN_BLOCKS = 22;
const RENDER_BUDGET_MS = 26;
const CODE_LINE_PREVIEW_CAP = 140;
const TABLE_ROW_PREVIEW_CAP = 50;
const LIST_ITEM_PREVIEW_CAP = 100;

// GitHub Primer official alert tokens (light & dark)
const ALERT_STYLES = {
  NOTE: { zh: "说明", en: "Note", icon: "info", dark: "#2f81f7", light: "#0969da" },
  TIP: { zh: "提示", en: "Tip", icon: "lightbulb", dark: "#3fb950", light: "#1a7f37" },
  IMPORTANT: { zh: "重要", en: "Important", icon: "message-alert", dark: "#a371f7", light: "#8250df" },
  WARNING: { zh: "警告", en: "Warning", icon: "alert-triangle", dark: "#d29922", light: "#9a6700" },
  CAUTION: { zh: "注意", en: "Caution", icon: "alert-octagon", dark: "#f85149", light: "#cf222e" },
};

function primerMarkdown(t) {
  const dark = isDarkColorHex(t.background);
  const pick = (light, night) => dark ? night : light;
  const border = pick("#d1d9e0", "#3d444d");
  const muted = pick("#59636e", "#9198a1");
  const foreground = t.foreground ?? pick("#1f2328", "#f0f6fc");
  const panel = pick("#f6f8fa", "#161b22");
  return {
    dark, background: t.background, foreground, muted, border,
    measure: 920, bodySize: 14.5, lineHeight: 21, lineGap: 4, blockGap: 10,
    linkColor: pick("#0969da", "#4493f8"), headingSizes: [28, 21, 17, 15, 13.5, 13],
    inlineCodeBg: pick("#afb8c133", "#6e768166"), panel,
    syntax: {
      keyword: pick("#cf222e", "#ff7b72"), key: pick("#8250df", "#d2a8ff"),
      string: pick("#0a3069", "#a5d6ff"), comment: pick("#59636e", "#8b949e"),
      number: pick("#0550ae", "#79c0ff"), plain: foreground,
    },
  };
}

function markdownTextFormat(baseSize, layers) {
  const format = { fontSize: baseSize };
  for (const layer of layers) {
    if (!layer) continue;
    Object.assign(format, layer);
    if (layer.size) {
      const { value, unit } = layer.size;
      let size = value;
      if (unit === "%") size = format.fontSize * value / 100;
      if (unit === "em") size = format.fontSize * value;
      if (unit === "offset") size = format.fontSize + value;
      format.fontSize = Math.min(34, Math.max(10, size));
    }
  }
  return format;
}

function gitBadgeText(key) {
  switch (key) {
    case "ignored": return tr("已忽略", "Ignored");
    case "untracked": return tr("未跟踪", "Untracked");
    case "conflict": return tr("冲突", "Conflict");
    case "staged": return tr("已暂存", "Staged");
    case "deleted": return tr("已删除", "Deleted");
    case "modified": return tr("已修改", "Modified");
    default: return null;
  }
}

function gitFileStatus(xy) {
  const status = { badgeKey: null, colorKey: "muted", staged: false, unstaged: false, untracked: false, ignored: false };
  if (!xy) return status;
  if (xy === "!!") return { ...status, badgeKey: "ignored", colorKey: "dim", ignored: true };
  if (xy === "??") return { ...status, badgeKey: "untracked", colorKey: "ansi2", untracked: true };
  if (xy.includes("U") || xy === "AA" || xy === "DD") {
    return { ...status, badgeKey: "conflict", colorKey: "ansi1", staged: true, unstaged: true };
  }
  status.staged = xy[0] !== " " && xy[0] !== "?";
  status.unstaged = xy[1] !== " ";
  if (xy[0] === "D" || xy[1] === "D") return { ...status, badgeKey: "deleted", colorKey: "ansi1" };
  if (xy[0] === "A" || (status.staged && !status.unstaged)) {
    return { ...status, badgeKey: "staged", colorKey: "ansi2" };
  }
  return { ...status, badgeKey: "modified", colorKey: "blocked" };
}

function fileExt(path) {
  const name = baseName(path);
  const idx = name.lastIndexOf(".");
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : "";
}

function lineRangeFromOffsets(text, start, end) {
  const sLine = text.slice(0, start).split("\n").length;
  const eLine = text.slice(0, Math.max(start, end)).split("\n").length;
  return sLine === eLine ? `L${sLine}` : `L${sLine}-L${eLine}`;
}

const PLAIN_INLINE_TYPES = new Set([
  "text",
  "bold",
  "italic",
  "bold_italic",
  "strike",
  "underline",
  "mark",
  "link",
]);

function partDisplayCols(s) {
  let cols = 0;
  for (let i = 0; i < s.length; i++) {
    cols += s.charCodeAt(i) >= 0x2e80 ? 2 : 1;
  }
  return cols;
}

function splitWrapChunks(text) {
  if (!text) return [];
  const rawParts =
    text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]{1,6}|[\s]+|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]+/gu) ??
    [];
  const pieces = [];
  for (let part of rawParts) {
    const trailing = /^[\s，。、；：！？）》】」』”’…,.!?;:)\]}]+/u.exec(part)?.[0];
    if (trailing && pieces.length) {
      pieces[pieces.length - 1] += trailing;
      part = part.slice(trailing.length);
    }
    if (part) pieces.push(part);
  }
  const chunks = [];
  let cur = "";
  let curCols = 0;
  for (const piece of pieces) {
    const pCols = partDisplayCols(piece);
    if (cur && curCols + pCols <= 20) {
      cur += piece;
      curCols += pCols;
    } else {
      if (cur) chunks.push(cur);
      cur = piece;
      curCols = pCols;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function alignRow(row, align) {
  if (align === "center") return row.justify_center();
  if (align === "right") return row.justify_end();
  return row;
}

function markdownImageSize(img, st, maxImgW, availableW, maxHeight) {
  const isBadge = !img.widthPct && st.height <= 44 && st.width <= 340;
  const targetW = img.widthPct
    ? Math.round(maxImgW * Math.min(100, Math.max(5, img.widthPct)) / 100)
    : img.widthHint ?? (isBadge ? maxImgW : availableW);
  const heightCap = img.heightHint ? Math.min(900, img.heightHint)
    : img.widthPct >= 60 ? Math.max(620, Math.round(maxImgW * 1.15)) : maxHeight;
  const targetH = img.heightPct ? heightCap * img.heightPct / 100 : heightCap;
  const scale = Math.min(img.widthPct ? Infinity : 1, Math.min(maxImgW, targetW) / st.width, targetH / st.height);
  return { w: Math.max(1, Math.round(st.width * scale)), h: Math.max(1, Math.round(st.height * scale)), isBadge };
}

export default class PlusViewer extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.mdScroll = ScrollHandle.new();
    this.root = null;
    this.file = null;
    this.on = null;
    this.text = "";
    this.snapshot = null;
    this.hasBom = false;
    this.readOnlyReason = null;
    this.fileMeta = null;
    this.dirty = false;
    this.loading = false;
    this.error = null;
    this.mode = "preview"; // "preview" | "split" | "edit" (for markdown)
    this.showToc = false;
    this.softWrap = true;
    this.docWidth = 760;
    this.docHeight = 680;
    this.docRev = 0;
    this.imgPaintRev = 0;
    this.mdImgPaintRev = 0;
    this.imgSettleTimers = [];
    this.mdImgSettleTimers = [];
    this.editGen = 0;
    this.notifyScheduled = false;
    this.parsedMd = { blocks: [], headings: [], refMap: {}, footnoteOrder: {}, anchorToBlock: {} };
    this.docImages = [];
    this.docMermaids = [];
    this.docHasImages = false;
    this.blockHeights = [];
    this.blockOffsets = [];
    this.mdWindow = { start: 0, end: WINDOW_MIN_BLOCKS };
    this.expandedBlocks = new Set();
    this.scrollSyncTimer = null;
    this.scrollWheelTimer = null;
    this.instanceId = `pv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    this.ownPaneId = props()?.pane ?? null;
    if (this.ownPaneId) VIEWER_OWNERS.set(this.ownPaneId, this.instanceId);
    this.renderFont = null;
    this.renderDeadline = Infinity;
    this.resetMdCache();
    this.stagedImages = {}; // src -> { status, relPath, width, height, error }
    this.stagedMermaid = {}; // cacheKey -> { status, relPath, width, height, kind, title }
    this.lastMermaidThemeSig = "";
    this.standaloneImg = null;
    this.imageRequest = 0;
    this.imgZoom = "fit"; // "fit" | 0.5 | 1 | 1.5 | 2
    this.imgBg = "surface"; // "surface" | "dark" | "light"
    this.copiedKey = null;
    this.detailsState = new Map(); // detailId -> boolean
    this.rawToggleSet = new Set(); // blockKey -> show raw source for mermaid / math
    this.fmExpanded = false;
    this.pendingAnchor = null;
    this.editor = null;
    this.lastReqAt = 0;
    this.gitInfo = null;
    this.gitRequest = 0;
    this.fileWatch = null;
    this.wasVisible = false;
    this.lastBumpAt = shared("plus.git.bump") ?? 0;

    // Preview Ctrl+F in-document search
    this.findOpen = false;
    this.findQuery = "";
    this.findHits = [];
    this.findIdx = 0;
    this.findInput = InputState.new({ placeholder: tr("在预览中查找… (Enter 下一个)", "Find in preview… (Enter next)") });
    this.findInput.on("change", (_e, cx) => {
      this.findQuery = this.findInput.value();
      this.recomputeFindHits(true, cx);
      cx.notify();
    });
    this.findInput.on("submit", (_e, cx) => {
      this.stepFind(1, cx);
    });

    const p = props() ?? {};
    if (p.lightbox) {
      if (!checking()) this.scheduleStandaloneImgSettle(cx, 0);
      return;
    }
    if (checking()) return;

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") this.handle.focus();
        cx.notify();
      }
    });

    const initialReq = shared("plus.viewer.request");
    if (p.root && p.file) {
      if (initialReq?.at && p.viewerId && initialReq.viewerId === p.viewerId) {
        this.lastReqAt = initialReq.at;
      }
      this.loadTarget(p.root, p.file, p.on ?? null, p.line ?? null, cx, p.anchor ?? null);
    } else if (initialReq?.root && initialReq?.file) {
      this.lastReqAt = initialReq.at ?? 0;
      this.loadTarget(initialReq.root, initialReq.file, initialReq.on ?? null, initialReq.line ?? null, cx, initialReq.anchor ?? null);
    }
  }

  close() {
    if (this.ownPaneId && VIEWER_OWNERS.get(this.ownPaneId) === this.instanceId) {
      VIEWER_OWNERS.delete(this.ownPaneId);
    }
    this.ownPaneId = null;
    this.cancelFileWatch();
    this.cancelImgSettleTimers();
    this.cancelMdImgSettleTimers();
    this.scrollSyncTimer?.cancel?.();
    this.scrollSyncTimer = null;
    this.scrollWheelTimer?.cancel?.();
    this.scrollWheelTimer = null;
    this.docRev++;
    this.editGen++;
    this.editor?.release();
    this.editor = null;
    this.findInput?.release();
    this.findInput = null;
    this.mdScroll?.release?.();
    this.mdScroll = null;
  }

  createMdCache() {
    return {
      inline: new Map(),
      chunks: new Map(),
      tableWeights: new WeakMap(),
      codeLines: new Map(),
      latexParsed: new Map(),
      mermaidParsed: new Map(),
    };
  }

  resetMdCache() {
    this.mdCache = this.createMdCache();
  }

  estimateBlockHeight(b) {
    if (!b) return 24;
    switch (b.type) {
      case "heading":
        return b.level <= 2 ? 52 : 38;
      case "hr":
        return 22;
      case "code": {
        if (/^mermaid$/i.test(String(b.lang || "").trim())) return 320;
        const lineCount = String(b.code ?? "").split("\n").length;
        return Math.min(lineCount, CODE_LINE_PREVIEW_CAP) * 19 + 48;
      }
      case "math":
        return 110;
      case "table": {
        const rowCount = (b.rowCells ?? b.rows ?? []).length;
        return (Math.min(rowCount, TABLE_ROW_PREVIEW_CAP) + 1) * 34 + 20;
      }
      case "image":
        return 260;
      case "image_row":
        return 40;
      case "figure":
        return 300;
      case "float_media":
        return 240;
      case "frontmatter":
        return 120;
      case "list":
      case "task_list":
        return Math.min((b.items ?? []).length, LIST_ITEM_PREVIEW_CAP) * 26 + 12;
      case "def_list":
        return Math.min((b.items ?? []).length, 40) * 44 + 12;
      case "alert":
      case "blockquote":
      case "details":
      case "group":
        return Math.max(90, Math.min(420, (b.children?.length ?? 1) * 42));
      case "footnotes":
        return Math.min((b.items ?? []).length, 40) * 32 + 40;
      default:
        return Math.max(24, Math.ceil((b.text?.length ?? 40) / 52) * 22);
    }
  }

  computeBlockLayout(blocks) {
    const heights = new Array(blocks.length);
    const offsets = new Array(blocks.length);
    let y = 22;
    for (let i = 0; i < blocks.length; i++) {
      offsets[i] = y;
      const h = this.estimateBlockHeight(blocks[i]);
      heights[i] = h;
      y += h + 10;
    }
    return { heights, offsets };
  }

  computeMdWindow(blocks) {
    const len = blocks?.length ?? 0;
    if (len <= WINDOW_THRESHOLD) return { start: 0, end: len };
    const rawOffY = this.mdScroll?.offset?.()?.y ?? 0;
    const offY = Math.abs(rawOffY);
    const viewH = Math.max(400, this.mdScroll?.viewport_size?.()?.height ?? this.docHeight ?? 680);
    const offsets = this.blockOffsets;
    const heights = this.blockHeights;
    if (!offsets || offsets.length !== len) {
      return { start: 0, end: Math.min(len, WINDOW_MIN_BLOCKS) };
    }
    const estTotalH = (offsets[len - 1] ?? 0) + (heights[len - 1] ?? 48);
    const actualTotalH = this.mdScroll?.content_size?.()?.height ?? 0;
    const rawScale = actualTotalH >= viewH && estTotalH > 0 ? estTotalH / actualTotalH : 1;
    const scale = Math.max(0.25, Math.min(4, rawScale));
    const scaledOffY = offY * scale;
    const scaledViewH = viewH * scale;
    let lo = 0;
    let hi = len - 1;
    let firstVis = len - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((offsets[mid] ?? 0) + (heights[mid] ?? 48) >= scaledOffY) {
        firstVis = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    let lastVis = firstVis;
    const bottomY = scaledOffY + scaledViewH;
    lo = firstVis;
    hi = len - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((offsets[mid] ?? 0) <= bottomY) {
        lastVis = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    let start = Math.max(0, firstVis - WINDOW_OVERSCAN_BLOCKS);
    let end = Math.min(len, lastVis + WINDOW_OVERSCAN_BLOCKS + 1);
    if (end - start < WINDOW_MIN_BLOCKS) {
      const missing = WINDOW_MIN_BLOCKS - (end - start);
      const before = Math.min(start, Math.floor(missing / 2));
      start -= before;
      end = Math.min(len, end + (missing - before));
      if (end - start < WINDOW_MIN_BLOCKS) {
        start = Math.max(0, end - WINDOW_MIN_BLOCKS);
      }
    }
    return { start, end, firstVis, lastVis };
  }

  syncMdWindow(cx) {
    const blocks = this.parsedMd?.blocks;
    if (!blocks || blocks.length <= WINDOW_THRESHOLD || this.mode === "edit" || !this.isViewerVisible()) return;
    const target = this.computeMdWindow(blocks);
    const cur = this.mdWindow ?? { start: 0, end: Math.min(blocks.length, WINDOW_MIN_BLOCKS) };
    const nearStart = target.firstVis < cur.start + 8 && cur.start > 0;
    const nearEnd = target.lastVis > cur.end - 9 && cur.end < blocks.length;
    const disjoint = target.lastVis < cur.start || target.firstVis >= cur.end;
    if (!nearStart && !nearEnd && !disjoint) return;
    this.mdWindow = { start: target.start, end: target.end };
    cx?.notify?.();
  }

  scheduleScrollWindowSync(cx) {
    if ((this.parsedMd?.blocks?.length ?? 0) <= WINDOW_THRESHOLD) return;
    this.scrollWheelTimer?.cancel?.();
    const docRev = this.docRev;
    this.scrollWheelTimer = cx.timer.after(60, (cx) => {
      this.scrollWheelTimer = null;
      if (this.docRev !== docRev) return;
      this.syncMdWindow(cx);
    });
  }

  ensureScrollSyncTimer(cx, active) {
    if (!active) {
      this.scrollSyncTimer?.cancel?.();
      this.scrollSyncTimer = null;
      return;
    }
    if (this.scrollSyncTimer) return;
    const docRev = this.docRev;
    this.scrollSyncTimer = cx.timer.every(180, (cx) => {
      if (
        this.docRev !== docRev ||
        this.mode === "edit" ||
        !this.isViewerVisible() ||
        (this.parsedMd?.blocks?.length ?? 0) <= WINDOW_THRESHOLD
      ) {
        this.scrollSyncTimer?.cancel?.();
        this.scrollSyncTimer = null;
        return;
      }
      this.syncMdWindow(cx);
    });
  }

  jumpToBlock(blockIndex, cx = null) {
    const blocks = this.parsedMd?.blocks ?? [];
    if (!blocks.length || !this.mdScroll) return;
    const idx = Math.max(0, Math.min(blocks.length - 1, Number(blockIndex) || 0));
    if (blocks.length > WINDOW_THRESHOLD) {
      const start = Math.max(0, idx - 20);
      const end = Math.min(blocks.length, Math.max(start + WINDOW_MIN_BLOCKS, idx + 55));
      this.mdWindow = { start, end };
      cx?.notify?.();
    }
    this.mdScroll.scroll_to_item(idx);
    if (cx?.timer) {
      const docRev = this.docRev;
      cx.timer.after(35, () => {
        if (this.docRev === docRev && this.mdScroll) this.mdScroll.scroll_to_item(idx);
      });
    }
  }

  scheduleNotify(cx) {
    if (this.notifyScheduled) return;
    this.notifyScheduled = true;
    cx.timer.after(40, (cx) => {
      this.notifyScheduled = false;
      cx.notify();
    });
  }

  cancelImgSettleTimers() {
    for (const tm of this.imgSettleTimers ?? []) tm?.cancel?.();
    this.imgSettleTimers = [];
  }

  cancelMdImgSettleTimers() {
    for (const tm of this.mdImgSettleTimers ?? []) tm?.cancel?.();
    this.mdImgSettleTimers = [];
  }

  scheduleStandaloneImgSettle(cx, byteLength = 0) {
    this.cancelImgSettleTimers();
    const docRev = this.docRev;
    const req = this.imageRequest;
    const delays = byteLength > 512 * 1024 ? [80, 260, 700, 1500] : [60, 200, 550];
    for (const ms of delays) {
      this.imgSettleTimers.push(
        cx.timer.after(ms, (cx) => {
          if (this.docRev !== docRev || this.imageRequest !== req) return;
          this.imgPaintRev++;
          cx.notify();
        }),
      );
    }
  }

  scheduleMdImgSettle(cx, byteLength = 0) {
    this.cancelMdImgSettleTimers();
    const docRev = this.docRev;
    const delays = byteLength > 512 * 1024 ? [100, 320, 850, 1600] : [80, 260, 700];
    for (const ms of delays) {
      this.mdImgSettleTimers.push(
        cx.timer.after(ms, (cx) => {
          if (this.docRev !== docRev || !this.isViewerVisible()) return;
          this.mdImgPaintRev++;
          cx.notify();
        }),
      );
    }
  }

  cachedChunks(text) {
    const cache = this.mdCache?.chunks;
    if (!cache) return splitWrapChunks(text);
    let res = cache.get(text);
    if (!res) {
      res = splitWrapChunks(text);
      lruSet(cache, text, res, 4000);
    }
    return res;
  }

  myPane() {
    const ps = panes();
    const liveIds = new Set(ps.map((x) => x.pane));
    for (const pid of [...VIEWER_OWNERS.keys()]) {
      if (!liveIds.has(pid)) VIEWER_OWNERS.delete(pid);
    }
    if (this.ownPaneId) {
      const exact = ps.find((x) => x.pane === this.ownPaneId);
      if (exact) return exact;
      if (VIEWER_OWNERS.get(this.ownPaneId) === this.instanceId) VIEWER_OWNERS.delete(this.ownPaneId);
      this.ownPaneId = null;
    }
    const propPane = props()?.pane;
    if (propPane) {
      const match = ps.find((x) => x.pane === propPane);
      if (match) {
        this.ownPaneId = match.pane;
        VIEWER_OWNERS.set(match.pane, this.instanceId);
        return match;
      }
    }
    const viewerPanes = ps.filter((x) => x.mod === "plus-viewer");
    if (!viewerPanes.length) return null;
    const unclaimed = viewerPanes.filter((x) => {
      const owner = VIEWER_OWNERS.get(x.pane);
      return !owner || owner === this.instanceId;
    });
    const pool = unclaimed.length ? unclaimed : viewerPanes;
    const activeTabs = new Set(
      spaces()
        .filter((s) => s.active)
        .flatMap((s) => (s.tabs ?? []).filter((t) => t.active).map((t) => t.id)),
    );
    const activeMatch =
      pool.find((x) => activeTabs.has(x.tab) && x.focused) ??
      pool.find((x) => activeTabs.has(x.tab));
    if (activeMatch) {
      this.ownPaneId = activeMatch.pane;
      VIEWER_OWNERS.set(activeMatch.pane, this.instanceId);
      return activeMatch;
    }
    if (unclaimed.length === 1) {
      this.ownPaneId = unclaimed[0].pane;
      VIEWER_OWNERS.set(unclaimed[0].pane, this.instanceId);
      return unclaimed[0];
    }
    return pool.find((x) => x.focused) ?? pool[0] ?? null;
  }

  isViewerVisible() {
    if (!isWindowVisible()) return false;
    const mine = this.myPane();
    if (!mine) return false;
    return spaces().some((s) => s.active && s.tabs?.some((t) => t.active && t.id === mine.tab));
  }

  cancelFileWatch() {
    const watch = this.fileWatch;
    this.fileWatch = null;
    watch?.pending?.cancel();
  }

  ensureFileWatch(fullPath, cx) {
    if (this.on || !fullPath || !this.isViewerVisible()) {
      this.cancelFileWatch();
      return;
    }
    const dir = dirName(fullPath);
    if (this.fileWatch?.dir === dir) return;
    this.cancelFileWatch();
    const watch = { dir, pending: null, timerPending: false };
    this.fileWatch = watch;
    const windows = isWindowsExec(this.on);
    const pathKey = (p) => windows ? toSlash(p).toLowerCase() : toSlash(p);
    const dirKey = pathKey(dir);
    cx.spawn(async (cx) => {
      try {
        while (this.fileWatch === watch && this.isViewerVisible()) {
          watch.pending = watchFolder(dir);
          const paths = await watch.pending;
          watch.pending = null;
          if (!paths.length || this.fileWatch !== watch || !this.isViewerVisible()) break;
          const curKey = pathKey(this.absPath());
          if (!paths.some((p) => {
            const key = pathKey(p);
            return key === curKey || key === dirKey;
          })) continue;
          if (this.gitInfo?.gitRoot) invalidateRepoStatus(this.gitInfo.gitRoot, this.on);
          if (watch.timerPending) continue;
          watch.timerPending = true;
          cx.timer.after(150, (cx) => {
            watch.timerPending = false;
            if (this.fileWatch !== watch || !this.isViewerVisible()) return;
            const curAbs = this.absPath();
            this.loadGitInfo(curAbs, this.on, cx);
            if (this.dirty) return;
            if (IMG_EXTS.has(fileExt(this.file))) this.loadStandaloneImage(curAbs, this.on, cx, true);
            else this.syncDiskContentIfChanged(curAbs, cx);
          });
        }
      } catch {} finally {
        if (this.fileWatch === watch) this.fileWatch = null;
      }
    });
  }

  spaceId() {
    const mine = this.myPane();
    if (mine) {
      const owner = spaces().find((s) => (s.tabs ?? []).some((t) => t.id === mine.tab));
      if (owner) return owner.id;
    }
    return spaces().find((s) => s.active)?.id ?? null;
  }

  relPath() {
    if (!this.file) return "";
    const normRoot = toSlash(this.root || "").replace(/\/+$/, "");
    const normFile = toSlash(this.file);
    if (normRoot && normFile.toLowerCase().startsWith(normRoot.toLowerCase() + "/")) {
      return normFile.slice(normRoot.length + 1);
    }
    return normFile;
  }

  absPath() {
    return joinPath(this.root || "", this.file || "");
  }

  hasDocImages() {
    return (
      collectAllImageSources(this.parsedMd.blocks, this.parsedMd.refMap).length > 0 ||
      collectAllMermaidBlocks(this.parsedMd.blocks).length > 0
    );
  }

  recomputeFindHits(jumpFirst = false, cx = null) {
    this.findHits = searchMarkdownBlocks(this.parsedMd.blocks, this.findQuery);
    if (this.findHits.length === 0) {
      this.findIdx = 0;
      return;
    }
    if (jumpFirst || this.findIdx >= this.findHits.length) this.findIdx = 0;
    if (jumpFirst) this.jumpToBlock(this.findHits[this.findIdx].blockIndex, cx);
  }

  stepFind(delta, cx) {
    if (!this.findHits.length) return;
    this.findIdx = (this.findIdx + delta + this.findHits.length) % this.findHits.length;
    this.jumpToBlock(this.findHits[this.findIdx].blockIndex, cx);
    cx.notify();
  }

  openFind(cx) {
    this.findOpen = true;
    this.recomputeFindHits(false, cx);
    cx.notify();
    cx.timer.after(40, () => this.findInput?.focus());
  }

  closeFind(cx) {
    this.findOpen = false;
    this.findQuery = "";
    this.findHits = [];
    this.findIdx = 0;
    this.findInput.set_value("");
    this.handle.focus();
    cx.notify();
  }

  jumpToAnchor(anchor, cx = null) {
    const norm = String(anchor ?? "").trim().toLowerCase().replace(/^#/, "");
    if (!norm) {
      this.jumpToBlock(0, cx);
      return true;
    }
    const map = this.parsedMd.anchorToBlock ?? {};
    const exact = map[norm] ?? map[`user-content-${norm}`];
    if (exact !== undefined) {
      this.jumpToBlock(exact, cx);
      return true;
    }
    if (norm === "top" || norm === "readme-top") {
      this.jumpToBlock(0, cx);
      return true;
    }
    // Fuzzy fallback: strip non-word chars
    const stripped = norm.replace(/[^\p{L}\p{N}]+/gu, "");
    for (const [k, idx] of Object.entries(map)) {
      if (k.replace(/[^\p{L}\p{N}]+/gu, "") === stripped) {
        this.jumpToBlock(idx, cx);
        return true;
      }
    }
    return false;
  }

  loadStandaloneImage(fullPath, on, cx, forceRefresh = false, { notifyStart = true } = {}) {
    this.cancelImgSettleTimers();
    const docRev = this.docRev;
    const request = ++this.imageRequest;
    const isCurrent = () => this.docRev === docRev && this.imageRequest === request && this.absPath() === fullPath;
    this.loading = true;
    this.error = null;
    this.standaloneImg = null;
    if (notifyStart) cx.notify();
    cx.spawn(async (cx) => {
      try {
        const staged = await stageImageToAppCache(fullPath, dirName(fullPath), on, { forceRefresh });
        if (!isCurrent()) return;
        this.standaloneImg = staged;
        this.scheduleStandaloneImgSettle(cx, staged?.byteLength ?? 0);
      } catch (e) {
        if (isCurrent()) {
          this.error = `${tr("无法加载图片", "Failed to load image")}: ${e.message ?? e}`;
        }
      } finally {
        if (isCurrent()) this.loading = false;
        cx.notify();
      }
    });
  }

  computeReadOnlyReason(res, isMd) {
    if (!res) return null;
    if (res.truncated || (isMd && res.text.length > 500000)) {
      return res.totalBytes
        ? tr(
            `大文件只读预览（前 ${formatByteSize(res.text.length)} / 共 ${formatByteSize(res.totalBytes)}）`,
            `Large file preview (${formatByteSize(res.totalBytes)} total, read-only)`,
          )
        : tr("文件过大，已截断为只读预览", "Large file truncated (read-only)");
    }
    if (res.encoding && res.encoding !== "utf-8" && res.encoding !== "utf-8-bom") {
      return tr(
        `已从 ${res.encoding.toUpperCase()} 解码显示（只读预览，避免覆盖原编码）`,
        `Decoded from ${res.encoding.toUpperCase()} (read-only to preserve encoding)`,
      );
    }
    if (res.readOnly || res.rawSnapshot === null) {
      return tr("只读预览（通过兼容模式读取）", "Read-only preview (compatibility mode)");
    }
    return null;
  }

  ensureEditor(t = theme(), { allowWhileLoading = false, readOnly = Boolean(this.readOnlyReason) } = {}) {
    if (this.editor || !this.file || (!allowWhileLoading && this.loading) || this.error) return this.editor;
    const ext = fileExt(this.file);
    if (IMG_EXTS.has(ext)) return null;
    const isMd = MD_EXTS.has(ext);
    const lang = LANG_MAP[ext] ?? (ext || "txt");
    const content = this.text ?? "";
    const editorValue = content.length > 500000 ? content.slice(0, 500000) : content;
    const syntax = {
      keyword: t.ansi5,
      string: t.ansi2,
      comment: t.dim,
      function: t.ansi4,
      type: t.ansi3,
      number: t.ansi1,
      constant: t.ansi6,
      heading: t.ansi4,
      strong: t.foreground,
      emphasis: t.muted,
      code: t.ansi2,
      quote: t.dim,
      list: t.ansi5,
      link: t.accent,
    };
    const buildOpts = (language) => ({
      language,
      value: editorValue,
      readonly: Boolean(readOnly || content.length > 500000),
      soft_wrap: this.softWrap,
      line_numbers: true,
      folding: true,
      syntax,
    });
    try {
      this.editor = EditorState.new(buildOpts(lang));
    } catch {
      try {
        this.editor = EditorState.new(buildOpts("txt"));
      } catch (e) {
        this.error = `${tr("无法初始化代码编辑器", "Failed to initialize editor")}: ${e.message ?? e}`;
        return null;
      }
    }
    const editor = this.editor;
    const docRev = this.docRev;
    editor.on("change", (_e, cx) => {
      if (this.editor !== editor || this.docRev !== docRev) return;
      const next = editor.value();
      const nextWithBom = this.hasBom ? `\uFEFF${next}` : next;
      const wasDirty = this.dirty;
      this.text = next;
      this.dirty = this.snapshot !== null && nextWithBom !== this.snapshot;
      if (isMd) {
        const gen = ++this.editGen;
        const snapshotText = next;
        cx.timer.after(220, (cx) => {
          if (this.editGen !== gen || this.docRev !== docRev) return;
          cx.spawn(async (cx) => {
            if (this.editGen !== gen || this.docRev !== docRev) return;
            const ok = await this.prepareMarkdownDoc(docRev, snapshotText, cx, { preserveWindow: true });
            if (ok && this.editGen === gen && this.docRev === docRev) cx.notify();
          });
        });
      }
      if (wasDirty !== this.dirty && (this.dirty || !isMd)) cx.notify();
    });
    return this.editor;
  }

  async prepareMarkdownDoc(docRev, content, cx, { preserveWindow = false } = {}) {
    const parsed = parseMarkdownBlocks(content);
    if (this.docRev !== docRev) return false;
    const images = collectAllImageSources(parsed.blocks, parsed.refMap);
    const mermaids = collectAllMermaidBlocks(parsed.blocks);
    const freshCache = this.createMdCache();
    const { heights, offsets } = this.computeBlockLayout(parsed.blocks);

    let sliceStart = Date.now();
    const maybeYield = async () => {
      if (cx?.sleep && Date.now() - sliceStart >= 12) {
        await cx.sleep(0);
        if (this.docRev !== docRev) return false;
        sliceStart = Date.now();
      }
      return this.docRev === docRev;
    };

    const cacheInline = (rawText, softBreaks = true) => {
      const str = String(rawText ?? "");
      if (!str) return;
      const inlineKey = `${softBreaks ? "1" : "0"}\0${str}`;
      let tokens = freshCache.inline.get(inlineKey);
      if (!tokens) {
        tokens = parseInlineTokens(str, parsed.refMap, parsed.footnoteOrder, { softBreaks });
        lruSet(freshCache.inline, inlineKey, tokens, 6000);
      }
      for (const tok of tokens) {
        if (PLAIN_INLINE_TYPES.has(tok.type) && tok.text && !freshCache.chunks.has(tok.text)) {
          lruSet(freshCache.chunks, tok.text, splitWrapChunks(tok.text), 4000);
        }
      }
    };

    const prewarmCode = async (code, lang) => {
      if (/^(?:diff|patch)$/i.test(String(lang || "").trim())) return true;
      const codeStr = String(code ?? "");
      const codeLines = codeStr.replace(/\t/g, "    ").split("\n");
      const capped = codeLines.length > CODE_LINE_PREVIEW_CAP;
      const sliceLines = capped ? codeLines.slice(0, CODE_LINE_PREVIEW_CAP) : codeLines;
      const codeKey = `${lang || ""}\0${capped ? CODE_LINE_PREVIEW_CAP : "all"}\0${codeStr}`;
      if (!freshCache.codeLines.has(codeKey)) {
        const tokenized = new Array(sliceLines.length);
        for (let i = 0; i < sliceLines.length; i++) {
          tokenized[i] = sliceLines[i] ? tokenizeMarkdownCode(sliceLines[i], lang) : null;
          if ((i & 31) === 31 && !(await maybeYield())) return false;
        }
        lruSet(freshCache.codeLines, codeKey, tokenized, 1500);
      }
      return true;
    };

    const prewarmBlocks = async (blocks) => {
      for (let i = 0; i < (blocks?.length ?? 0); i++) {
        const b = blocks[i];
        if (!b) continue;
        if (b.type === "heading") {
          cacheInline(b.text, Boolean(b.softBreaks));
        } else if (b.type === "code") {
          if (/^mermaid$/i.test(String(b.lang || "").trim())) {
            if (!freshCache.mermaidParsed.has(b.code)) {
              const p = parseMermaidDiagram(b.code);
              lruSet(freshCache.mermaidParsed, b.code, p ? { kind: p.kind, title: p.title || "" } : null, 200);
            }
          } else if (!(await prewarmCode(b.code, b.lang))) {
            return false;
          }
        } else if (b.type === "math") {
          if (!freshCache.latexParsed.has(b.tex)) {
            lruSet(freshCache.latexParsed, b.tex, parseLatexDisplay(b.tex), 500);
          }
        } else if (b.type === "table") {
          const headers = b.headers ?? [];
          const rows = b.rows ?? [];
          const colCount = b.colCount ?? Math.max(headers.length, ...rows.map((r) => r.length));
          if (colCount > 0) {
            const mdCells = (row, header) => Array.from({ length: colCount }, (_, col) => ({
              text: row[col] ?? "", col, colspan: 1, align: b.aligns?.[col], header,
            }));
            const headerCells = b.headerCells ?? (headers.length ? mdCells(headers, true) : []);
            const bodyCells = b.rowCells ?? rows.map((row) => mdCells(row, false));
            const measured = Array(colCount).fill(0);
            for (const cell of [headerCells, ...bodyCells].flat()) {
              const widthPerColumn = measureDisplayWidth(cell.text, parsed.refMap) / cell.colspan;
              for (let col = cell.col; col < cell.col + cell.colspan; col++) {
                measured[col] = Math.max(measured[col], widthPerColumn);
              }
            }
            const weights = measured.map((width) => Math.max(10, Math.min(110, Math.round(width ** 0.85))));
            freshCache.tableWeights.set(b, { measured, weights });
            const bodyLimit = Math.min(bodyCells.length, TABLE_ROW_PREVIEW_CAP);
            for (const cell of headerCells) {
              if (cell.children) { if (!(await prewarmBlocks(cell.children))) return false; }
              else cacheInline(cell.text, Boolean(b.fromHtml));
            }
            for (let ri = 0; ri < bodyLimit; ri++) {
              for (const cell of bodyCells[ri]) {
                if (cell.children) { if (!(await prewarmBlocks(cell.children))) return false; }
                else cacheInline(cell.text, Boolean(b.fromHtml));
              }
              if ((ri & 7) === 7 && !(await maybeYield())) return false;
            }
          }
        } else if (b.type === "list" || b.type === "task_list") {
          const items = b.items ?? [];
          const limit = Math.min(items.length, LIST_ITEM_PREVIEW_CAP);
          for (let li = 0; li < limit; li++) {
            const it = items[li];
            if (it.children) { if (!(await prewarmBlocks(it.children))) return false; }
            else cacheInline(it.text, true);
            if ((li & 15) === 15 && !(await maybeYield())) return false;
          }
        } else if (b.type === "def_list") {
          for (const it of b.items ?? []) {
            cacheInline(it.term, false);
            for (const def of it.defs ?? []) cacheInline(def, false);
          }
        } else if (b.type === "alert" || b.type === "blockquote" || b.type === "details" || b.type === "group") {
          if (b.summary) cacheInline(b.summary, true);
          if (b.children && !(await prewarmBlocks(b.children))) return false;
        } else if (b.type === "figure") {
          if (b.media && !(await prewarmBlocks([b.media]))) return false;
          if (b.caption) cacheInline(b.caption, true);
        } else if (b.type === "float_media") {
          if (b.children && !(await prewarmBlocks(b.children))) return false;
        } else if (b.type === "footnotes") {
          for (const fn of b.items ?? []) {
            if (fn.children && !(await prewarmBlocks(fn.children))) return false;
          }
        } else if (b.text) {
          cacheInline(b.text, true);
        }
        if ((i & 7) === 7 && !(await maybeYield())) return false;
      }
      return true;
    };

    if (!(await prewarmBlocks(parsed.blocks))) return false;
    if (this.docRev !== docRev) return false;

    this.parsedMd = parsed;
    this.mdCache = freshCache;
    this.docImages = images;
    this.docMermaids = mermaids;
    this.docHasImages = images.length > 0 || mermaids.length > 0;
    this.blockHeights = heights;
    this.blockOffsets = offsets;
    if (preserveWindow) {
      const nextWin = this.computeMdWindow(parsed.blocks);
      this.mdWindow = { start: nextWin.start, end: nextWin.end };
    } else {
      this.mdWindow = { start: 0, end: Math.min(parsed.blocks.length, WINDOW_MIN_BLOCKS) };
    }
    if (this.findOpen && this.findQuery) this.recomputeFindHits(false, cx);
    this.stageDocImages(cx);
    if (this.pendingAnchor) {
      const target = this.pendingAnchor;
      this.pendingAnchor = null;
      cx?.timer?.after(60, (cx) => {
        if (this.docRev === docRev) this.jumpToAnchor(target, cx);
      });
    }
    return true;
  }

  loadTarget(root, file, on, line, cx, anchor = null, { fromRender = false } = {}) {
    this.cancelImgSettleTimers();
    this.cancelMdImgSettleTimers();
    this.scrollSyncTimer?.cancel?.();
    this.scrollSyncTimer = null;
    this.scrollWheelTimer?.cancel?.();
    this.scrollWheelTimer = null;
    this.root = root;
    this.file = file;
    this.on = on ?? null;
    this.loading = true;
    this.error = null;
    this.dirty = false;
    this.hasBom = false;
    this.readOnlyReason = null;
    this.fileMeta = null;
    this.stagedImages = {};
    this.stagedMermaid = {};
    this.lastMermaidThemeSig = "";
    this.standaloneImg = null;
    this.detailsState.clear();
    this.rawToggleSet.clear();
    this.expandedBlocks.clear();
    this.copiedKey = null;
    this.fmExpanded = false;
    this.pendingAnchor = anchor;
    this.docImages = [];
    this.docMermaids = [];
    this.docHasImages = false;
    this.blockHeights = [];
    this.blockOffsets = [];
    this.mdWindow = { start: 0, end: WINDOW_MIN_BLOCKS };
    this.editGen++;
    this.editor?.release();
    this.editor = null;
    this.docRev++;

    const nextName = baseName(file);
    const mine = this.myPane();
    if (mine?.tab) {
      const sp = spaces().find((s) => (s.tabs ?? []).some((t) => t.id === mine.tab));
      const tabObj = sp?.tabs?.find((t) => t.id === mine.tab);
      if (tabObj?.name !== nextName) run("tab.rename", { id: mine.tab, name: nextName });
    }

    const ext = fileExt(file);
    const fullPath = this.absPath();
    const docRev = this.docRev;
    const isCurrent = () => this.docRev === docRev && this.absPath() === fullPath;
    this.gitInfo = null;
    this.ensureFileWatch(fullPath, cx);
    this.loadGitInfo(fullPath, on, cx);

    if (IMG_EXTS.has(ext)) {
      this.loadStandaloneImage(fullPath, on, cx, false, { notifyStart: !fromRender });
      return;
    }

    cx.spawn(async (cx) => {
      try {
        const isMd = MD_EXTS.has(ext);
        const res = await readTextFileSmart(fullPath, {
          on,
          maxBytes: 512 * 1024,
          maxChars: isMd ? 1050000 : 500000,
        });
        if (!isCurrent()) return;
        if (!res.ok) {
          if (res.status === "missing") {
            this.error = tr("文件不存在或无法读取", "File does not exist or cannot be read");
          } else if (res.status === "not_file") {
            this.error = tr("目标不是普通文件", "Target is not a regular file");
          } else if (res.status === "binary") {
            this.error = tr("二进制文件，不支持文本预览", "Binary file — text preview is not supported");
          } else {
            this.error = `${tr("读取失败", "Failed to read file")}: ${res.error || tr("未知错误", "Unknown error")}`;
          }
          return;
        }
        const content = res.text;
        this.text = content;
        this.snapshot = res.rawSnapshot;
        this.hasBom = Boolean(res.hasBom);
        this.fileMeta = {
          encoding: res.encoding || "utf-8",
          truncated: Boolean(res.truncated),
          totalBytes: res.totalBytes,
        };
        this.readOnlyReason = this.computeReadOnlyReason(res, isMd);
        this.dirty = false;

        const t = theme();
        if (isMd) {
          if (this.mode === "edit" || this.mode === "split") {
            this.ensureEditor(t, { allowWhileLoading: true, readOnly: Boolean(this.readOnlyReason) });
          }
          await this.prepareMarkdownDoc(docRev, content, cx);
        } else {
          this.ensureEditor(t, { allowWhileLoading: true, readOnly: Boolean(this.readOnlyReason) });
          if (line && line > 1 && this.editor) {
            const actual = this.editor.value();
            const lines = actual.split("\n");
            let offset = 0;
            for (let i = 0; i < Math.min(line - 1, lines.length); i++) offset += lines[i].length + 1;
            this.editor.set_selected_range({ start: offset, end: offset });
            this.editor.focus();
          }
        }
      } catch (e) {
        if (isCurrent()) {
          this.error = `${tr("读取失败", "Failed to read file")}: ${e.message ?? e}`;
        }
      } finally {
        if (isCurrent()) this.loading = false;
        cx.notify();
      }
    });
  }

  stageOneImage(src, targetAbs, baseDir, on, cx, forceRefresh = false) {
    this.stagedImages[src] = { status: "loading" };
    cx.spawn(async (cx) => {
      try {
        const staged = await stageImageToAppCache(src, baseDir, on, { forceRefresh });
        if (this.absPath() !== targetAbs) return;
        this.stagedImages[src] = { status: "ready", ...staged };
        this.scheduleMdImgSettle(cx, staged?.byteLength ?? 0);
      } catch (e) {
        if (this.absPath() !== targetAbs) return;
        this.stagedImages[src] = { status: "error", error: String(e.message ?? e) };
      }
      this.scheduleNotify(cx);
    });
  }

  mermaidThemeInfo(t) {
    const dark = isDarkColorHex(t.background);
    return {
      dark,
      surface: t.surface || (dark ? "#161b22" : "#ffffff"),
      foreground: t.foreground || (dark ? "#e6edf3" : "#1f2328"),
      muted: t.muted || (dark ? "#9198a1" : "#59636e"),
      border: t.border || (dark ? "#3d444d" : "#d1d9e0"),
      accent: t.accent || (dark ? "#4493f8" : "#0969da"),
    };
  }

  mermaidThemeSig(info) {
    return `${info.dark ? "d" : "l"}:${info.surface}:${info.accent}:${info.foreground}:${info.border}`;
  }

  mermaidCacheKey(code, t) {
    const info = this.mermaidThemeInfo(t);
    return `${this.mermaidThemeSig(info)}\0${String(code ?? "").trim()}`;
  }

  stageOneMermaid(code, t, targetAbs, cx, forceRefresh = false) {
    const cacheKey = this.mermaidCacheKey(code, t);
    if (!forceRefresh && this.stagedMermaid[cacheKey]) return;
    const info = this.mermaidThemeInfo(t);
    this.stagedMermaid[cacheKey] = { status: "loading" };
    cx.spawn(async (cx) => {
      try {
        const staged = await stageMermaidSvg(code, info);
        if (this.absPath() !== targetAbs) return;
        this.stagedMermaid[cacheKey] = staged ? { status: "ready", ...staged } : { status: "unsupported" };
        if (staged) this.scheduleMdImgSettle(cx, staged.byteLength ?? 0);
      } catch (e) {
        if (this.absPath() !== targetAbs) return;
        this.stagedMermaid[cacheKey] = { status: "error", error: String(e.message ?? e) };
      }
      this.scheduleNotify(cx);
    });
  }

  stageDocMermaids(cx, t = theme(), { forceRefresh = false } = {}) {
    const targetAbs = this.absPath();
    const info = this.mermaidThemeInfo(t);
    this.lastMermaidThemeSig = this.mermaidThemeSig(info);
    const mermaids = this.docMermaids?.length ? this.docMermaids : collectAllMermaidBlocks(this.parsedMd.blocks);
    for (const code of mermaids) {
      this.stageOneMermaid(code, t, targetAbs, cx, forceRefresh);
    }
  }

  stageDocImages(cx, { forceRefresh = false } = {}) {
    const targetAbs = this.absPath();
    const baseDir = dirName(targetAbs);
    const on = this.on;
    const images = this.docImages?.length ? this.docImages : collectAllImageSources(this.parsedMd.blocks, this.parsedMd.refMap);
    for (const src of images) {
      if (!forceRefresh && this.stagedImages[src]) continue;
      this.stageOneImage(src, targetAbs, baseDir, on, cx, forceRefresh);
    }
    this.stageDocMermaids(cx, theme(), { forceRefresh });
  }

  retryImage(src, cx) {
    const targetAbs = this.absPath();
    this.stageOneImage(src, targetAbs, dirName(targetAbs), this.on, cx, true);
    cx.notify();
  }

  reloadAllImages(cx) {
    clearImageMemCache();
    this.stagedImages = {};
    this.stagedMermaid = {};
    this.stageDocImages(cx, { forceRefresh: true });
    cx.notify();
  }

  saveFile(cx) {
    if (!this.editor || !this.dirty || this.on) return;
    if (this.readOnlyReason || this.snapshot === null) {
      notify({
        title: tr("当前为只读预览，无法直接保存", "Read-only preview — cannot save"),
        body: this.readOnlyReason || tr("该文件通过兼容模式读取，为保护原文件禁止覆盖保存", "Opened via compatibility mode; saving is disabled to protect the original file"),
        level: "warning",
      });
      return;
    }
    const editor = this.editor;
    const body = editor.value();
    const next = this.hasBom ? `\uFEFF${body}` : body;
    const fullPath = this.absPath();
    const expected = this.snapshot;
    const gitRoot = this.gitInfo?.gitRoot;
    const on = this.on;
    cx.spawn(async (cx) => {
      try {
        await writeTextFile(fullPath, next, expected);
        if (this.editor === editor) {
          this.snapshot = next;
          this.dirty = (this.hasBom ? `\uFEFF${editor.value()}` : editor.value()) !== next;
        }
        invalidateRepoStatus(gitRoot, on);
        bumpGitState();
        if (this.editor === editor) this.loadGitInfo(fullPath, on, cx);
        notify({ title: tr("已保存文件", "File saved"), body: baseName(fullPath), level: "success", timeout: 2000 });
      } catch (e) {
        notify({
          title: tr("保存失败（文件可能已在外部被修改）", "Save failed (file may have changed externally)"),
          body: String(e.message ?? e),
          level: "error",
        });
      }
      cx.notify();
    });
  }

  loadGitInfo(fullPath, on, cx) {
    const root = this.root;
    if (!root || !fullPath) return;
    const docRev = this.docRev;
    const request = ++this.gitRequest;
    const isCurrent = () => this.docRev === docRev && this.gitRequest === request && this.absPath() === fullPath;
    cx.spawn(async (cx) => {
      const gitRoot = await resolveGitRoot(root, on).catch(() => null);
      if (!gitRoot || !isCurrent()) return;
      const normFull = toSlash(fullPath);
      const rootSlash = toSlash(gitRoot);
      const rootPrefix = rootSlash.endsWith("/") ? rootSlash : `${rootSlash}/`;
      const windows = isWindowsExec(on) || /^[A-Za-z]:\//.test(rootSlash);
      const foldCase = (p) => windows ? p.toLowerCase() : p;
      if (!foldCase(normFull).startsWith(foldCase(rootPrefix))) return;
      const repoRel = normFull.slice(rootPrefix.length);

      const cached = getCachedRepoStatus(gitRoot, on, 4000);
      let fileStatus;
      if (cached) {
        const relKey = foldCase(repoRel);
        const entry = cached.parsed.entries.find(({ path }) => foldCase(toSlash(path)) === relKey);
        const ignored = !entry && cached.parsed.ignored.some((path) => {
          const ignoredKey = foldCase(toSlash(path).replace(/\/+$/, ""));
          return ignoredKey && (relKey === ignoredKey || relKey.startsWith(`${ignoredKey}/`));
        });
        fileStatus = gitFileStatus(entry?.xy ?? (ignored ? "!!" : null));
        this.gitInfo = { gitRoot, repoRel, ...fileStatus, lastCommit: this.gitInfo?.lastCommit ?? null };
        cx.notify();
      }

      const readGit = (args) => withBgSlot(
        () => isCurrent() ? exec("git", [...GIT_READ, ...args], { cwd: gitRoot, on, timeout: 6000 }) : null,
        { priority: "normal", maxHoldMs: 8000, label: "viewer.git" },
      ).catch(() => ({ value: null }));
      const [log, status] = await Promise.all([
        readGit(["log", "-n", "1", "--format=%H%x09%h%x09%cr%x09%an%x09%s", "--", repoRel]),
        cached ? null : readGit(["status", "--porcelain=v1", "-z", "--no-renames", "--ignored=matching", "--", repoRel]),
      ]);
      if (!isCurrent()) return;
      if (log.skipped || status?.skipped) {
        cx.timer.after(500, (cx) => {
          if (isCurrent() && this.isViewerVisible()) this.loadGitInfo(fullPath, on, cx);
        });
      }
      if (status?.skipped) return;
      if (!fileStatus) {
        const stRes = status.value;
        const xy = stRes?.code === 0 ? stRes.stdout.slice(0, 2) : null;
        fileStatus = gitFileStatus(xy);
      }

      const logRes = log.value;
      let lastCommit = log.skipped ? this.gitInfo?.lastCommit ?? null : null;
      if (logRes?.code === 0 && logRes.stdout.trim()) {
        const [sha, shortSha, relTime, author, ...subjParts] = logRes.stdout.trim().split("\t");
        if (sha && shortSha) {
          lastCommit = {
            sha,
            shortSha,
            relTime: relTime || "",
            author: author || "",
            subject: subjParts.join("\t"),
          };
        }
      }

      this.gitInfo = { gitRoot, repoRel, ...fileStatus, lastCommit };
      cx.notify();
    });
  }

  syncDiskContentIfChanged(fullPath, cx) {
    const on = this.on;
    const docRev = this.docRev;
    const isMd = MD_EXTS.has(fileExt(this.file));
    cx.spawn(async (cx) => {
      const res = await readTextFileSmart(fullPath, {
        on,
        maxBytes: 512 * 1024,
        maxChars: isMd ? 1050000 : 500000,
      }).catch(() => null);
      if (!res?.ok || this.dirty || this.docRev !== docRev || this.absPath() !== fullPath) return;
      if (res.text === this.text && (res.totalBytes == null || res.totalBytes === this.fileMeta?.totalBytes)) return;
      this.loadTarget(this.root, this.file, on, null, cx);
    });
  }

  handleMdLink(url, cx) {
    const resolved = resolveRelativeLink(url, this.absPath());
    if (resolved.kind === "web") {
      cx.open_url(resolved.url);
    } else if (resolved.kind === "anchor") {
      if (!this.jumpToAnchor(resolved.anchor, cx)) {
        notify({ title: tr("未找到目标锚点", "Anchor not found"), body: `#${resolved.anchor}`, level: "info", timeout: 1800 });
      }
    } else if (resolved.kind === "file") {
      this.loadTarget(this.root, resolved.path, this.on, null, cx, resolved.anchor ?? null);
    }
  }

  sendRefToAgent() {
    const rel = this.relPath();
    let ref = `@${rel}`;
    if (this.editor) {
      const sel = this.editor.selected_range();
      if (sel && sel.end > sel.start) {
        ref += `#${lineRangeFromOffsets(this.editor.value(), sel.start, sel.end)}`;
      }
    }
    sendToActiveAgent(`${ref} `, this.spaceId());
  }

  openImageLightbox(st, alt, src) {
    openOverlay({
      mod: "plus-viewer",
      kind: "dialog",
      width: 1080,
      height: 740,
      props: { lightbox: { relPath: st.relPath, alt, width: st.width, height: st.height, source: src } },
    });
  }

  effectiveImageSrc(img, isDark) {
    if (!img) return null;
    if (img.themeMode === "dark" && !isDark) return null;
    if (img.themeMode === "light" && isDark) return null;
    if (isDark && img.darkSrc) return img.darkSrc;
    if (!isDark && img.lightSrc) return img.lightSrc;
    return img.src;
  }

  renderLightbox(lb, t) {
    const maxW = 1000;
    const maxH = 620;
    const ratio = Math.min(maxW / Math.max(1, lb.width), maxH / Math.max(1, lb.height), 2);
    const w = Math.max(40, Math.round(lb.width * ratio));
    const h = Math.max(40, Math.round(lb.height * ratio));
    return v_flex()
      .id("viewer-lightbox")
      .track_focus(this.handle)
      .size_full()
      .bg(t.popover)
      .p(16)
      .gap(12)
      .on_key_down((e) => {
        if (e.key === "escape") closeOverlay(props().overlay);
      })
      .child(
        h_flex()
          .items_center()
          .justify_between()
          .child(div().font_semibold().text_color(t.foreground).child(lb.alt || baseName(lb.source)))
          .child(
            h_flex()
              .gap(10)
              .items_center()
              .child(div().text_size(11.5).text_color(t.dim).child(`${lb.width} × ${lb.height} px`))
              .child(
                div()
                  .id("lb-close")
                  .px(8)
                  .py(3)
                  .rounded(6)
                  .bg(t.raised)
                  .text_size(12)
                  .text_color(t.foreground)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click(() => closeOverlay(props().overlay))
                  .child(tr("关闭 (Esc)", "Close (Esc)")),
              ),
          ),
      )
      .child(
        div()
          .relative()
          .flex_1()
          .w_full()
          .min_h(0)
          .min_w(0)
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .bg(t.background)
          .overflow_hidden()
          .child(
            div()
              .id("viewer-lightbox-canvas")
              .size_full()
              .overflow_scroll()
              .child(
                h_flex()
                  .min_w_full()
                  .min_h_full()
                  .p(16)
                  .items_center()
                  .justify_center()
                  .child(
                    div()
                      .id(`lb-im-${this.imgPaintRev}`)
                      .flex_none()
                      .w(w)
                      .h(h)
                      .rounded(4)
                      .overflow_hidden()
                      .child(image(lb.relPath).w(w).h(h).flex_none()),
                  ),
              ),
          )
          .child(Scrollbar.new("viewer-lightbox-canvas").absolute().inset_0()),
      );
  }

  // =========================================================================
  // Rich Inline Token Renderer (<kbd>, <sup>, <sub>, <mark>, color chips,
  // inline math, footnote refs, links, inline badges/images, alignment)
  // =========================================================================

  renderInlineRich(rawText, keyPrefix, t, {
    align = null, fontSize = this.mdStyle.bodySize, baseColor = this.mdStyle.foreground,
    boldBase = false, italicBase = false, maxImgW = 360, softBreaks = false, styles = [],
  } = {}) {
    const style = this.mdStyle;
    const isDark = style.dark;
    const font = this.renderFont ?? settings();
    const mono = font?.font || font?.font_family || "JetBrains Mono";
    const inlineKey = `${softBreaks ? "1" : "0"}\0${rawText}`;
    const inlineCache = this.mdCache?.inline;
    let tokens = inlineCache?.get(inlineKey);
    if (!tokens) {
      tokens = parseInlineTokens(rawText, this.parsedMd.refMap, this.parsedMd.footnoteOrder, { softBreaks });
      if (inlineCache) {
        lruSet(inlineCache, inlineKey, tokens, 6000);
      }
    }
    const query = this.findOpen ? this.findQuery.trim() : "";
    const highlight = withAlpha(t.blocked || t.accent, "44");
    const lineHeight = (size) => `${Math.max(style.lineHeight, Math.ceil(size * 1.25))}px`;
    const blockFormat = markdownTextFormat(fontSize, styles);
    const linked = (el, tok) => {
      if (tok.title || tok.href) el = el.tooltip(tok.title ?? tok.href);
      if (tok.href) {
        el = el.cursor_pointer().hover((s) => s.underline())
          .on_click((_e, cx) => {
            this.handleMdLink(tok.href, cx);
            cx.stop_propagation();
          });
      }
      return el;
    };
    const tokenFormat = (tok) => {
      const format = markdownTextFormat(fontSize, [
        { bold: boldBase, italic: italicBase }, ...styles,
        tok.bold || tok.italic || tok.strike ? {
          ...(tok.bold ? { bold: true } : {}),
          ...(tok.italic ? { italic: true } : {}),
          ...(tok.strike ? { strike: true } : {}),
        } : null,
        ...(tok.styles ?? []),
      ]);
      if (format.script) format.fontSize = Math.max(10, format.fontSize - 3);
      return format;
    };
    const applyTypography = (el, tok, format, rowDefaults = null) => {
      const resolvedColor = format.color ?? (tok.href ? style.linkColor : baseColor);
      if (!rowDefaults || resolvedColor !== rowDefaults.color) el = el.text_color(resolvedColor);
      if (!rowDefaults || format.fontSize !== rowDefaults.fontSize) {
        el = el.text_size(format.fontSize).line_height(lineHeight(format.fontSize));
      }
      if (format.bold) el = el.font_semibold();
      if (format.italic) el = el.italic();
      if (format.mono) el = el.font_family(mono);
      if (format.strike) el = el.line_through();
      if (format.underline || format.abbreviation) el = el.underline();
      const background = format.background ?? (format.mark ? (isDark ? "#d2992240" : "#fff8c5") : null);
      if (background) el = el.bg(background).rounded(format.radius ?? 3);
      if (format.script === "sup") el = el.mb(5);
      else if (format.script === "sub") el = el.mt(4);
      return linked(el, tok);
    };

    const renderText = (tok, key, rowDefaults) => {
      const format = tokenFormat(tok);
      const ranges = query ? findMatchRanges(tok.text, query) : [];
      let offset = 0;
      let hitIndex = 0;
      return this.cachedChunks(tok.text).map((chunk, ci) => {
        const start = offset;
        const end = offset += chunk.length;

        const fragments = [];
        let cursor = start;
        while (hitIndex < ranges.length && ranges[hitIndex][0] < end) {
          const [hitStart, hitEnd] = ranges[hitIndex];
          const left = Math.max(start, hitStart);
          const right = Math.min(end, hitEnd);
          if (left > cursor) fragments.push(div().flex_none().child(chunk.slice(cursor - start, left - start)));
          fragments.push(div().flex_none().bg(highlight).rounded(2).child(chunk.slice(left - start, right - start)));
          cursor = right;
          if (hitEnd > end) break;
          hitIndex++;
        }
        let el;
        if (fragments.length) {
          el = h_flex().children(fragments);
          if (cursor < end) el = el.child(div().flex_none().child(chunk.slice(cursor - start)));
        } else {
          el = div().min_w(0).child(chunk);
        }
        if (fragments.length || tok.href || tok.title) {
          el = el.id(`${key}-${ci}`);
        }
        return applyTypography(el, tok, format, rowDefaults);
      });
    };

    // Split tokens on explicit line breaks (`br`) so centered/right lines stack properly
    const lines = [[]];
    for (const tok of tokens) {
      if (tok.type === "br") lines.push([]);
      else lines[lines.length - 1].push(tok);
    }

    const rowColor = blockFormat.color ?? baseColor;
    const rowDefaults = { fontSize: blockFormat.fontSize, color: rowColor };

    const renderLine = (lineToks, li) => {
      if (lineToks.every((tok) => tok.type === "text" && !tok.text.trim())) {
        return div().id(`${keyPrefix}-ln-${li}`).w_full().h(8).flex_none();
      }
      if (!query && lineToks.length === 1 && PLAIN_INLINE_TYPES.has(lineToks[0].type)) {
        const tok = lineToks[0];
        const format = tokenFormat(tok);
        if (!format.background && !format.mark) {
          const effectiveAlign = tok.styles?.filter((layer) => layer.align).at(-1)?.align ?? blockFormat.align ?? align;
          let single = div().id(`${keyPrefix}-ln-${li}`).w_full().min_w(0).child(tok.text);
          if (effectiveAlign === "center") single = single.text_center();
          else if (effectiveAlign === "right") single = single.text_right();
          return applyTypography(single, tok, format, null);
        }
      }
      const children = [];
      let ti = 0;
      for (const tok of lineToks) {
        const k = `${keyPrefix}-${li}-${ti++}`;
        if (PLAIN_INLINE_TYPES.has(tok.type)) {
          children.push(...renderText(tok, k, rowDefaults));
        } else if (tok.type === "kbd") {
          children.push(
            linked(
              div()
                .id(k)
                .flex_none()
                .mx(1)
                .px(6)
                .py(1)
                .rounded(5)
                .bg(t.raised)
                .border_1()
                .border_b(2)
                .border_color(t.border)
                .shadow_xs()
                .font_family(mono)
                .text_size(Math.max(10.5, fontSize - 2))
                .font_medium()
                .text_color(tok.href ? style.linkColor : t.foreground)
                .child(tok.text),
              tok,
            ),
          );
        } else if (tok.type === "code" || tok.type === "color_code") {
          const format = tokenFormat(tok);
          format.fontSize = Math.max(10, format.fontSize - 1.5);
          format.background ??= style.inlineCodeBg;
          format.mono = true;
          format.radius = 5;
          let box = h_flex()
            .id(k)
            .min_w(0)
            .max_w(maxImgW)
            .mx(1)
            .px(5)
            .py(1)
            .gap(5)
            .items_center()
            .child(div().min_w(0).child(tok.text));
          if (tok.type === "color_code") {
            box = box.child(
              div()
                .size(10)
                .flex_none()
                .rounded(2)
                .border_1()
                .border_color(t.border)
                .bg(tok.color),
            );
          }
          children.push(applyTypography(box, tok, format, rowDefaults));
        } else if (tok.type === "math_inline") {
          children.push(
            linked(
              div()
                .id(k)
                .flex_none()
                .mx(1)
                .px(5)
                .py(1)
                .rounded(4)
                .bg(withAlpha(t.accent, isDark ? "18" : "10"))
                .font_family(mono)
                .text_size(Math.max(11.5, fontSize - 0.5))
                .italic()
                .text_color(tok.href ? style.linkColor : t.foreground)
                .child(tok.formatted),
              tok,
            ).tooltip(tok.href ? `${tok.title || tok.href} · LaTeX: ${tok.tex}` : `LaTeX: ${tok.tex}`),
          );
        } else if (tok.type === "footnote_ref") {
          children.push(
            div()
              .id(k)
              .flex_none()
              .mb(5)
              .px(4)
              .rounded(3)
              .bg(withAlpha(t.accent, "1c"))
              .text_size(Math.max(9.5, fontSize - 3.5))
              .font_semibold()
              .text_color(style.linkColor)
              .cursor_pointer()
              .tooltip(tr(`跳转到脚注 [${tok.num}]`, `Jump to footnote [${tok.num}]`))
              .hover((s) => s.bg(withAlpha(t.accent, "32")))
              .on_click(() => this.jumpToAnchor(`fn-${tok.id.toLowerCase()}`))
              .child(`[${tok.num}]`),
          );
        } else if (tok.type === "image") {
          const effSrc = this.effectiveImageSrc(tok, isDark);
          if (!effSrc) continue;
          const st = this.stagedImages[effSrc];
          if (!st || st.status === "loading") {
            children.push(
              h_flex()
                .id(k)
                .h(20)
                .px(6)
                .gap(4)
                .items_center()
                .rounded(4)
                .border_1()
                .border_color(t.border)
                .bg(t.surface)
                .text_size(11)
                .text_color(t.dim)
                .child(svg("mods/plus-viewer/assets/spinner.svg").size(10).spin(900))
                .child(tok.alt || "img"),
            );
          } else if (st.status === "error") {
            children.push(
              div()
                .id(k)
                .px(6)
                .py(1)
                .rounded(4)
                .border_1()
                .border_color(withAlpha(t.ansi1, "55"))
                .text_size(11)
                .text_color(t.ansi1)
                .cursor_pointer()
                .tooltip(`${st.error} (${tr("点击重试", "Click to retry")})`)
                .on_click((_e, cx) => this.retryImage(effSrc, cx))
                .child(`↻ ${tok.alt || baseName(effSrc)}`),
            );
          } else {
            const size = markdownImageSize(tok, st, maxImgW, maxImgW, 360);
            children.push(this.renderMarkdownImage(tok, st, effSrc, k, size));
          }
        }
      }

      const firstContent = lineToks.find((tok) => tok.type !== "text" || tok.text.trim());
      const inlineAlign = firstContent?.styles?.filter((layer) => layer.align).at(-1)?.align;
      return alignRow(h_flex()
        .id(`${keyPrefix}-ln-${li}`)
        .w_full()
        .min_w(0)
        .flex_wrap()
        .items_center()
        .gap_y(style.lineGap)
        .text_size(blockFormat.fontSize)
        .line_height(lineHeight(blockFormat.fontSize))
        .text_color(rowColor)
        .children(children), inlineAlign ?? blockFormat.align ?? align);
    };

    if (lines.length === 1) return renderLine(lines[0], 0);
    return v_flex()
      .id(keyPrefix)
      .w_full()
      .gap(4)
      .children(lines.map((ln, li) => renderLine(ln, li)));
  }

  // =========================================================================
  // Images & Badge Rows (with Light/Dark <picture> & #gh-*-mode-only support)
  // =========================================================================

  renderImageBlock(b, key, maxImgW, t) {
    const effSrc = this.effectiveImageSrc(b, this.mdStyle.dark);
    if (!effSrc) return null;
    const st = this.stagedImages[effSrc];

    if (!st || st.status === "loading") {
      return h_flex()
        .id(`md-img-load-${key}`)
        .w_full()
        .flex_none()
        .my(4)
        .p(14)
        .gap(8)
        .items_center()
        .rounded(8)
        .border_1()
        .border_color(t.border)
        .bg(t.surface)
        .text_size(12)
        .text_color(t.dim)
        .child(svg("mods/plus-viewer/assets/spinner.svg").size(14).spin(900).text_color(t.accent))
        .child(`${tr("正在加载图片", "Loading image")}: ${b.alt || effSrc}`);
    }
    if (st.status === "error") {
      const isWeb = /^https?:\/\//i.test(effSrc);
      return h_flex()
        .id(`md-img-err-${key}`)
        .w_full()
        .flex_none()
        .my(4)
        .px(12)
        .py(10)
        .gap(8)
        .items_center()
        .rounded(8)
        .border_1()
        .border_color(withAlpha(t.ansi1, "55"))
        .bg(withAlpha(t.ansi1, "12"))
        .text_size(12)
        .text_color(t.ansi1)
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .tooltip(st.error)
            .child(`${tr("图片加载失败", "Image failed to load")} (${effSrc}): ${st.error}`),
        )
        .child(
          div()
            .id(`md-img-retry-${key}`)
            .flex_none()
            .px(8)
            .py(3)
            .rounded(5)
            .border_1()
            .border_color(t.border)
            .bg(t.raised)
            .text_size(11.5)
            .text_color(t.foreground)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.retryImage(effSrc, cx))
            .child(tr("重试", "Retry")),
        )
        .when(isWeb, (el) =>
          el.child(
            div()
              .id(`md-img-web-${key}`)
              .flex_none()
              .px(8)
              .py(3)
              .rounded(5)
              .border_1()
              .border_color(t.border)
              .bg(t.raised)
              .text_size(11.5)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => cx.open_url(effSrc))
              .child(tr("打开链接", "Open URL")),
          ),
        );
    }

    const size = markdownImageSize(b, st, maxImgW, maxImgW, 520);
    return alignRow(h_flex().id(`md-img-${key}`).w_full().flex_none().my(4), b.align)
      .child(this.renderMarkdownImage(b, st, effSrc, `md-img-open-${key}`, size, { linked: Boolean(b.href) }));
  }

  renderMarkdownImage(img, st, src, key, size, { linked = Boolean(img.href) } = {}) {
    const label = `${img.alt || baseName(src)} · ${st.width} × ${st.height}`;
    const opensLink = Boolean(linked && img.href);
    return div()
      .id(key)
      .flex_none()
      .cursor_pointer()
      .tooltip(opensLink ? `${label} · ${img.href}` : label)
      .hover((s) => s.opacity(0.92))
      .on_click((_e, cx) => {
        if (opensLink) this.handleMdLink(img.href, cx);
        else this.openImageLightbox(st, img.alt, src);
        cx.stop_propagation();
      })
      .child(
        div()
          .id(`${key}-im-${this.mdImgPaintRev}`)
          .flex_none()
          .w(size.w)
          .h(size.h)
          .rounded(3)
          .overflow_hidden()
          .child(image(st.relPath).w(size.w).h(size.h).flex_none()),
      );
  }

  renderImageRow(b, key, maxImgW, t) {
    const visibleItems = (b.items ?? [])
      .map((it) => ({ it, effSrc: this.effectiveImageSrc(it, this.mdStyle.dark) }))
      .filter(({ effSrc }) => Boolean(effSrc));
    if (!visibleItems.length) return null;
    if (visibleItems.length === 1) {
      const { it } = visibleItems[0];
      return this.renderImageBlock({ ...it, align: b.align ?? it.align }, key, maxImgW, t);
    }

    return alignRow(h_flex()
      .id(`md-imgrow-${key}`)
      .w_full()
      .flex_none()
      .flex_wrap()
      .my(4)
      .gap(5)
      .items_center(), b.align)
      .children(
        visibleItems.map(({ it, effSrc }, ii) => {
          const st = this.stagedImages[effSrc];
          if (!st || st.status === "loading") {
            return h_flex()
              .id(`md-ir-l-${key}-${ii}`)
              .h(22)
              .px(8)
              .gap(5)
              .items_center()
              .rounded(4)
              .border_1()
              .border_color(t.border)
              .bg(t.surface)
              .text_size(11)
              .text_color(t.dim)
              .child(svg("mods/plus-viewer/assets/spinner.svg").size(10).spin(900))
              .child(it.alt || "…");
          }
          if (st.status === "error") {
            return h_flex()
              .id(`md-ir-e-${key}-${ii}`)
              .h(22)
              .px(8)
              .gap(5)
              .items_center()
              .rounded(4)
              .border_1()
              .border_color(withAlpha(t.ansi1, "55"))
              .bg(withAlpha(t.ansi1, "12"))
              .text_size(11)
              .text_color(t.ansi1)
              .cursor_pointer()
              .tooltip(`${st.error} (${tr("点击重试", "Click to retry")})`)
              .on_click((_e, cx) => this.retryImage(effSrc, cx))
              .child(`↻ ${it.alt || baseName(effSrc)}`);
          }
          const size = markdownImageSize(it, st, maxImgW, Math.floor((maxImgW - 5) / 2), 360);
          return this.renderMarkdownImage(it, st, effSrc, `md-ir-i-${key}-${ii}`, size);
        }),
      );
  }

  // =========================================================================
  // Native Mermaid Vector SVG Diagram Renderer
  // (flowchart / xychart / sequence / state / pie / class / er / gantt / timeline / mindmap / gitGraph)
  // =========================================================================

  cachedMermaidMeta(code) {
    const cache = this.mdCache?.mermaidParsed;
    if (cache?.has(code)) return cache.get(code);
    const parsed = parseMermaidDiagram(code);
    const meta = parsed ? { kind: parsed.kind, title: parsed.title || "" } : null;
    if (cache) lruSet(cache, code, meta, 200);
    return meta;
  }

  renderMermaidBlock(b, key, maxImgW, t) {
    const meta = this.cachedMermaidMeta(b.code);
    const st = this.stagedMermaid[this.mermaidCacheKey(b.code, t)];
    const supported = Boolean(meta) && st?.status !== "unsupported";
    const showRaw = !supported || this.rawToggleSet.has(key);
    const copied = this.copiedKey === key;
    const isReady = st?.status === "ready";
    const kindLabel = st?.kind || meta?.kind || "";
    const titleLabel = st?.title || meta?.title || `Mermaid · ${kindLabel || "diagram"}`;

    const header = h_flex()
      .w_full()
      .h(30)
      .px(12)
      .items_center()
      .justify_between()
      .bg(t.raised)
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(svg("mods/plus-viewer/assets/git-fork.svg").size(12).text_color(t.accent))
          .child(
            div()
              .text_size(11.5)
              .font_medium()
              .text_color(t.muted)
              .child(kindLabel ? `Mermaid · ${kindLabel}` : "mermaid"),
          ),
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .when(isReady && !showRaw, (el) =>
            el.child(
              h_flex()
                .id(`md-mmd-zoom-${key}`)
                .px(7)
                .py(2)
                .gap(4)
                .items_center()
                .rounded(5)
                .border_1()
                .border_color(t.border)
                .bg(t.surface)
                .text_size(11)
                .text_color(t.muted)
                .cursor_pointer()
                .tooltip(tr("放大查看完整图表", "Open full-size diagram"))
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click(() => this.openImageLightbox(st, titleLabel, "mermaid.svg"))
                .child(svg("mods/plus-viewer/assets/zoom.svg").size(11))
                .child(tr("放大", "Zoom")),
            ),
          )
          .when(supported, (el) =>
            el.child(
              div()
                .id(`md-mmd-tog-${key}`)
                .px(7)
                .py(2)
                .rounded(5)
                .border_1()
                .border_color(t.border)
                .bg(t.surface)
                .text_size(11)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => {
                  if (this.rawToggleSet.has(key)) this.rawToggleSet.delete(key);
                  else this.rawToggleSet.add(key);
                  cx.notify();
                })
                .child(showRaw ? tr("图表视图", "Diagram") : tr("查看源码", "Source")),
            ),
          )
          .child(
            h_flex()
              .id(`md-copy-${key}`)
              .px(7)
              .py(2)
              .gap(4)
              .items_center()
              .rounded(5)
              .border_1()
              .border_color(t.border)
              .bg(t.surface)
              .text_size(11)
              .text_color(copied ? t.ansi2 : t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => {
                cx.write_to_clipboard(b.code);
                this.copiedKey = key;
                cx.notify();
              })
              .child(svg(`mods/plus-viewer/assets/${copied ? "check" : "copy"}.svg`).size(11))
              .child(copied ? tr("已复制", "Copied") : tr("复制", "Copy")),
          ),
      );

    let body = null;
    if (showRaw) {
      body = this.renderCodeLinesBody(b.code, "mermaid", key, t);
    } else if (!st || st.status === "loading") {
      body = h_flex()
        .w_full()
        .p(18)
        .gap(8)
        .items_center()
        .justify_center()
        .text_size(12)
        .text_color(t.dim)
        .child(svg("mods/plus-viewer/assets/spinner.svg").size(13).spin(900).text_color(t.accent))
        .child(tr("正在渲染 Mermaid 图表…", "Rendering Mermaid diagram…"));
    } else if (st.status === "error") {
      body = v_flex()
        .w_full()
        .child(
          div()
            .px(12)
            .py(6)
            .text_size(11.5)
            .text_color(t.ansi1)
            .child(`${tr("Mermaid 渲染失败", "Mermaid render failed")}: ${st.error}`),
        )
        .child(this.renderCodeLinesBody(b.code, "mermaid", key, t));
    } else {
      const availW = Math.max(240, maxImgW - 24);
      const fitScale = st.width > availW ? availW / st.width : 1;
      const scale = fitScale < 0.66 ? 0.66 : fitScale;
      const drawW = Math.max(40, Math.round(st.width * scale));
      const drawH = Math.max(40, Math.round(st.height * scale));
      const needsScroll = drawW > availW;
      const imgCard = div()
        .id(`md-mmd-img-${key}`)
        .flex_none()
        .cursor_pointer()
        .tooltip(`${titleLabel} · ${st.width} × ${st.height} (${tr("点击放大", "Click to zoom")})`)
        .hover((s) => s.opacity(0.95))
        .on_click((_e, cx) => {
          this.openImageLightbox(st, titleLabel, "mermaid.svg");
          cx.stop_propagation();
        })
        .child(
          div()
            .id(`md-mmd-im-${key}-${this.mdImgPaintRev}`)
            .flex_none()
            .w(drawW)
            .h(drawH)
            .rounded(4)
            .overflow_hidden()
            .child(image(st.relPath).w(drawW).h(drawH).flex_none()),
        );

      body = needsScroll
        ? div()
            .id(`md-mmd-sc-${key}`)
            .w_full()
            .p(12)
            .overflow_x_scrollbar()
            .child(h_flex().min_w(drawW).justify_center().child(imgCard))
        : h_flex()
            .w_full()
            .p(12)
            .justify_center()
            .child(imgCard);
    }

    return v_flex()
      .id(`md-mmd-${key}`)
      .w_full()
      .flex_none()
      .my(6)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.surface)
      .overflow_hidden()
      .child(header)
      .child(body);
  }

  // =========================================================================
  // Display Math Renderer ($$ ... $$ / ```math)
  // =========================================================================

  renderMathBlock(b, key, t) {
    const showRaw = this.rawToggleSet.has(key);
    const copied = this.copiedKey === key;
    const latexCache = this.mdCache?.latexParsed;
    let parsed = latexCache?.get(b.tex);
    if (!parsed) {
      parsed = parseLatexDisplay(b.tex);
      if (latexCache) lruSet(latexCache, b.tex, parsed, 500);
    }
    const font = this.renderFont ?? settings();
    const mono = font?.font || font?.font_family || "JetBrains Mono";
    const isDark = isDarkColorHex(t.background);

    const renderPart = (part, pk) => {
      if (part.type === "frac") {
        return v_flex()
          .id(pk)
          .flex_none()
          .mx(4)
          .items_center()
          .child(div().px(4).text_size(13.5).text_color(t.foreground).child(part.num))
          .child(div().w_full().h(1).bg(t.foreground).my(2))
          .child(div().px(4).text_size(13.5).text_color(t.foreground).child(part.den));
      }
      return div().id(pk).text_size(15).italic().text_color(t.foreground).child(part.text);
    };

    return v_flex()
      .id(`md-math-${key}`)
      .w_full()
      .flex_none()
      .my(6)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(withAlpha(t.surface, isDark ? "ee" : "ff"))
      .overflow_hidden()
      .child(
        h_flex()
          .w_full()
          .h(26)
          .px(10)
          .items_center()
          .justify_between()
          .bg(t.raised)
          .border_b(1)
          .border_color(t.border)
          .child(div().text_size(11).text_color(t.dim).font_family(mono).child("LaTeX Math"))
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .child(
                div()
                  .id(`md-math-tog-${key}`)
                  .px(6)
                  .py(1)
                  .rounded(4)
                  .border_1()
                  .border_color(t.border)
                  .bg(t.surface)
                  .text_size(10.5)
                  .text_color(t.muted)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => {
                    if (this.rawToggleSet.has(key)) this.rawToggleSet.delete(key);
                    else this.rawToggleSet.add(key);
                    cx.notify();
                  })
                  .child(showRaw ? tr("公式视图", "Rendered") : "LaTeX"),
              )
              .child(
                div()
                  .id(`md-math-cp-${key}`)
                  .px(6)
                  .py(1)
                  .rounded(4)
                  .border_1()
                  .border_color(t.border)
                  .bg(t.surface)
                  .text_size(10.5)
                  .text_color(copied ? t.ansi2 : t.muted)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => {
                    cx.write_to_clipboard(b.tex);
                    this.copiedKey = key;
                    cx.notify();
                  })
                  .child(copied ? tr("已复制", "Copied") : tr("复制", "Copy")),
              ),
          ),
      )
      .when(showRaw, (el) => el.child(this.renderCodeLinesBody(b.tex, "latex", key, t)))
      .when(!showRaw && parsed.kind === "matrix", (el) =>
        el.child(
          h_flex()
            .w_full()
            .p(16)
            .items_center()
            .justify_center()
            .overflow_x_scrollbar()
            .gap(8)
            .when(Boolean(parsed.delimL), (d) =>
              d.child(div().text_size(24).text_color(t.muted).child(parsed.delimL)),
            )
            .child(
              v_flex()
                .gap(6)
                .children(
                  parsed.rows.map((row, ri) =>
                    h_flex()
                      .id(`md-mx-${key}-${ri}`)
                      .gap(16)
                      .items_center()
                      .children(
                        row.map((cell, ci) =>
                          div()
                            .id(`md-mxc-${key}-${ri}-${ci}`)
                            .text_size(14.5)
                            .italic()
                            .text_color(t.foreground)
                            .child(cell),
                        ),
                      ),
                  ),
                ),
            )
            .when(Boolean(parsed.delimR), (d) =>
              d.child(div().text_size(24).text_color(t.muted).child(parsed.delimR)),
            ),
        ),
      )
      .when(!showRaw && parsed.kind !== "matrix", (el) =>
        el.child(
          v_flex()
            .w_full()
            .p(16)
            .gap(8)
            .items_center()
            .overflow_x_scrollbar()
            .children(
              (parsed.lines ?? []).map((parts, li) =>
                h_flex()
                  .id(`md-ml-${key}-${li}`)
                  .flex_wrap()
                  .items_center()
                  .justify_center()
                  .gap(4)
                  .children(parts.map((pt, pi) => renderPart(pt, `md-mp-${key}-${li}-${pi}`))),
              ),
            ),
        ),
      );
  }

  // =========================================================================
  // Code Block Renderer (with GitHub diff red/green + language syntax)
  // =========================================================================

  renderCodeLinesBody(code, lang, key, t) {
    const primer = this.mdStyle;
    const font = this.renderFont ?? settings();
    const fontFamily = font?.font || font?.font_family || "JetBrains Mono";
    const fontSize = Math.max(11, Math.min(15.5, (font?.font_size ?? 14) - 1.2));
    const toMono = (s) => (s || " ").replace(/ /g, "\u00a0");
    const isDiff = /^(?:diff|patch)$/i.test(String(lang || "").trim());
    const codeStr = String(code ?? "");
    const codeLines = codeStr.replace(/\t/g, "    ").split("\n");
    const expandKey = `code:${key}`;
    const expanded = this.expandedBlocks.has(expandKey);
    const capped = !expanded && codeLines.length > CODE_LINE_PREVIEW_CAP;
    const visibleLines = capped ? codeLines.slice(0, CODE_LINE_PREVIEW_CAP) : codeLines;
    let tokenized = null;
    if (!isDiff) {
      const codeKey = `${lang || ""}\0${capped ? CODE_LINE_PREVIEW_CAP : "all"}\0${codeStr}`;
      tokenized = this.mdCache?.codeLines?.get(codeKey);
      if (!tokenized) {
        tokenized = visibleLines.map((line) => (line ? tokenizeMarkdownCode(line, lang) : null));
        if (this.mdCache?.codeLines) {
          lruSet(this.mdCache.codeLines, codeKey, tokenized, 1500);
        }
      }
    }

    const body = div()
      .id(`md-code-body-${key}`)
      .flex()
      .w_full()
      .min_w(0)
      .overflow_x_scrollbar()
      .child(
        v_flex()
          .flex_none()
          .min_w_full()
          .w_auto()
          .p(12)
          .gap(2)
          .font_family(fontFamily)
          .text_size(fontSize)
          .line_height(`${Math.ceil(fontSize * 1.35)}px`)
          .children(visibleLines.map((line, lineIdx) => {
            const kind = isDiff ? classifyDiffLine(line) : null;
            const diffColor = { add: t.ansi2, del: t.ansi1, hunk: t.ansi4 || t.accent }[kind];
            let row = h_flex().flex_none().whitespace_nowrap();
            if (diffColor) row = row.rounded(3).bg(withAlpha(diffColor, "22"));
            if (isDiff || !line) {
              const color = diffColor ?? (kind === "meta" ? this.mdStyle.muted : primer.syntax.plain);
              return row.child(div().flex_none().text_color(color).child(toMono(line)));
            }
            const toks = tokenized[lineIdx] ?? [];
            return row.children(toks.map((tok) =>
              div().flex_none().text_color(primer.syntax[tok.role] ?? primer.syntax.plain).child(toMono(tok.text)),
            ));
          })),
      );
    if (!capped) return body;
    const remaining = codeLines.length - CODE_LINE_PREVIEW_CAP;
    return v_flex()
      .w_full()
      .min_w(0)
      .child(body)
      .child(
        h_flex()
          .id(`md-code-more-${key}`)
          .w_full()
          .px(12)
          .py(6)
          .border_t(1)
          .border_color(t.border)
          .bg(t.raised)
          .text_size(11.5)
          .text_color(t.accent)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            this.expandedBlocks.add(expandKey);
            cx.notify();
          })
          .child(tr(`展开剩余 ${remaining} 行（共 ${codeLines.length} 行）`, `Show remaining ${remaining} lines (${codeLines.length} total)`)),
      );
  }

  renderCodeBlock(b, key, maxImgW, t) {
    if (/^mermaid$/i.test(String(b.lang || "").trim())) return this.renderMermaidBlock(b, key, maxImgW, t);
    const style = this.mdStyle;
    const copied = this.copiedKey === key;
    const copyLabel = copied ? tr("已复制", "Copied") : tr("复制", "Copy");
    const font = this.renderFont ?? settings();
    const fontFamily = font?.font || font?.font_family || "JetBrains Mono";
    return v_flex()
      .id(`md-code-${key}`)
      .w_full()
      .min_w(0)
      .flex_none()
      .my(4)
      .rounded(6)
      .bg(style.panel)
      .child(
        h_flex()
          .w_full()
          .h(24)
          .px(12)
          .items_center()
          .justify_between()
          .child(div().text_size(11).text_color(style.muted).font_family(fontFamily).child(b.lang ?? ""))
          .child(
            h_flex()
              .id(`md-copy-${key}`)
              .px(7)
              .py(2)
              .items_center()
              .rounded(5)
              .text_color(copied ? t.ansi2 : style.muted)
              .tooltip(copyLabel)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(style.foreground))
              .on_click((_e, cx) => {
                cx.write_to_clipboard(b.code);
                this.copiedKey = key;
                cx.notify();
              })
              .child(svg(`mods/plus-viewer/assets/${copied ? "check" : "copy"}.svg`).size(11)),
          ),
      )
      .child(this.renderCodeLinesBody(b.code, b.lang, key, t));
  }

  // =========================================================================
  // GitHub-Style Table Renderer (GFM + HTML <table>, alignment, h-scroll, images)
  // =========================================================================

  renderTableBlock(b, key, maxImgW, t, { baseColor, italicBase, styles = [] } = {}) {
    const headers = b.headers ?? [];
    const rows = b.rows ?? [];
    const colCount = b.colCount ?? Math.max(headers.length, ...rows.map((row) => row.length));
    if (!colCount) return null;
    const primer = this.mdStyle;
    const grid = !b.borderless;
    const markdownCells = (row, header) => Array.from({ length: colCount }, (_, col) => ({
      text: row[col] ?? "", col, colspan: 1, align: b.aligns?.[col], header,
    }));
    const headerCells = b.headerCells ?? (headers.length ? markdownCells(headers, true) : []);
    const bodyCells = b.rowCells ?? rows.map((row) => markdownCells(row, false));
    let cachedWeights = this.mdCache?.tableWeights?.get(b);
    if (!cachedWeights) {
      const measured = Array(colCount).fill(0);
      for (const cell of [headerCells, ...bodyCells].flat()) {
        const widthPerColumn = measureDisplayWidth(cell.text, this.parsedMd.refMap) / cell.colspan;
        for (let col = cell.col; col < cell.col + cell.colspan; col++) measured[col] = Math.max(measured[col], widthPerColumn);
      }
      const weights = measured.map((width) => Math.max(10, Math.min(110, Math.round(width ** 0.85))));
      cachedWeights = { measured, weights };
      this.mdCache?.tableWeights?.set(b, cachedWeights);
    }
    const { weights } = cachedWeights;
    const hints = b.colWidths ?? [];
    const naturalWidth = weights.reduce((sum, weight, col) =>
      sum + (hints[col]?.px ?? Math.max(96, Math.min(260, weight * 7 + 24))), 0);
    const tableWidth = colCount >= 4 ? Math.max(maxImgW, naturalWidth) : maxImgW;
    const explicitWeights = weights.map((_, col) => hints[col]?.pct ?? (hints[col]?.px ?? 0) * 100 / tableWidth);
    const explicitTotal = explicitWeights.reduce((sum, weight) => sum + weight, 0);
    const remainingTotal = weights.reduce((sum, weight, col) => sum + (explicitWeights[col] ? 0 : weight), 0);
    const columns = explicitTotal ? weights.map((weight, col) =>
      explicitWeights[col] || weight * Math.max(15, 100 - explicitTotal) / remainingTotal) : weights;
    const total = columns.reduce((sum, weight) => sum + weight, 0);

    const renderCell = (cell, cellKey) => {
      const share = columns.slice(cell.col, cell.col + cell.colspan).reduce((sum, weight) => sum + weight, 0);
      const contentWidth = Math.max(1, Math.floor(tableWidth * share / total) - 26);
      const cellStyles = [...styles, cell.style];
      const content = cell.children
        ? v_flex().w_full().gap(4).children(this.renderBlockList(cell.children, cellKey, contentWidth, t, {
          baseColor, italicBase, styles: [{ bold: cell.header, align: cell.align }, ...cellStyles],
        }))
        : this.renderInlineRich(cell.text, cellKey, t, {
          align: cell.align, baseColor, italicBase, boldBase: cell.header, maxImgW: contentWidth,
          styles: cellStyles, softBreaks: b.fromHtml,
        });
      let cellBox = v_flex().flex_grow(share).flex_basis(0).min_w(0);
      if (grid && cell.col > 0) cellBox = cellBox.border_l(1).border_color(primer.border);
      if (cell.valign === "middle") cellBox = cellBox.justify_center();
      else if (cell.valign === "bottom") cellBox = cellBox.justify_end();
      else cellBox = cellBox.justify_start();
      return cellBox.child(div().w_full().min_w(0).px(12).py(7).child(content));
    };
    const renderRow = (cells, rowKey, divider, stripe) => {
      const last = cells.at(-1);
      const covered = last ? last.col + last.colspan : 0;
      const row = covered < colCount ? [...cells, { text: "", col: covered, colspan: colCount - covered }] : cells;
      let rowBox = h_flex().w_full().items_stretch();
      if (grid && divider) rowBox = rowBox.border_t(1).border_color(primer.border);
      if (grid && stripe) rowBox = rowBox.bg(primer.panel);
      return rowBox.children(row.map((cell) => renderCell(cell, `${rowKey}-${cell.col}`)));
    };
    const expandKey = `tbl:${key}`;
    const expanded = this.expandedBlocks.has(expandKey);
    const capped = !expanded && bodyCells.length > TABLE_ROW_PREVIEW_CAP;
    const shownRows = capped ? bodyCells.slice(0, TABLE_ROW_PREVIEW_CAP) : bodyCells;
    let table = v_flex().w_full();
    if (tableWidth > maxImgW) table = table.min_w(tableWidth);
    if (headerCells.length > 0) table = table.child(renderRow(headerCells, `md-th-${key}`, false, false));
    table = table.children(shownRows.map((cells, row) => renderRow(cells, `md-tr-${key}-${row}`, headerCells.length > 0 || row > 0, row % 2 === 1)));
    let wrapper = v_flex().id(`md-tbl-${key}`).w_full().min_w(0).flex_none().my(4);
    if (grid) wrapper = wrapper.border_1().border_color(primer.border);
    wrapper = wrapper.child(tableWidth > maxImgW ? div().id(`md-tbl-sc-${key}`).w_full().overflow_x_scrollbar().child(table) : table);
    if (capped) {
      const remaining = bodyCells.length - TABLE_ROW_PREVIEW_CAP;
      wrapper = wrapper.child(
        h_flex()
          .id(`md-tbl-more-${key}`)
          .w_full()
          .px(12)
          .py(6)
          .border_t(1)
          .border_color(primer.border)
          .bg(t.raised)
          .text_size(11.5)
          .text_color(t.accent)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            this.expandedBlocks.add(expandKey);
            cx.notify();
          })
          .child(tr(`展开剩余 ${remaining} 行（共 ${bodyCells.length} 行）`, `Show remaining ${remaining} rows (${bodyCells.length} total)`)),
      );
    }
    return wrapper;
  }

  // =========================================================================
  // Frontmatter Table (GitHub YAML/TOML metadata table)
  // =========================================================================

  renderFrontmatterBlock(b, key, t) {
    const entries = b.entries ?? [];
    if (!entries.length) return null;
    const compactHorizontal = entries.length <= 6;
    if (compactHorizontal) {
      return v_flex()
        .id(`md-fm-${key}`)
        .w_full()
        .flex_none()
        .mb(8)
        .rounded(8)
        .border_1()
        .border_color(t.border)
        .overflow_hidden()
        .child(
          h_flex()
            .w_full()
            .bg(t.raised)
            .border_b(1)
            .border_color(t.border)
            .children(
              entries.map(([k], ei) =>
                div()
                  .id(`md-fmk-${key}-${ei}`)
                  .flex_1()
                  .min_w(0)
                  .px(10)
                  .py(6)
                  .when(ei > 0, (el) => el.border_l(1).border_color(t.border))
                  .text_size(11.5)
                  .font_semibold()
                  .text_color(t.muted)
                  .truncate()
                  .child(k),
              ),
            ),
        )
        .child(
          h_flex()
            .w_full()
            .bg(t.surface)
            .children(
              entries.map(([, v], ei) =>
                div()
                  .id(`md-fmv-${key}-${ei}`)
                  .flex_1()
                  .min_w(0)
                  .px(10)
                  .py(6)
                  .when(ei > 0, (el) => el.border_l(1).border_color(t.border))
                  .text_size(12)
                  .text_color(t.foreground)
                  .truncate()
                  .tooltip(v)
                  .child(v || "—"),
              ),
            ),
        );
    }

    // Large frontmatter (>6 keys): collapsible 2-column table
    const shown = this.fmExpanded ? entries : entries.slice(0, 4);
    return v_flex()
      .id(`md-fm-${key}`)
      .w_full()
      .flex_none()
      .mb(8)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .overflow_hidden()
      .child(
        h_flex()
          .w_full()
          .h(28)
          .px(10)
          .items_center()
          .justify_between()
          .bg(t.raised)
          .border_b(1)
          .border_color(t.border)
          .child(div().text_size(11).font_semibold().text_color(t.muted).child(`${(b.format || "yaml").toUpperCase()} Frontmatter (${entries.length})`))
          .child(
            div()
              .id(`md-fm-tog-${key}`)
              .text_size(11)
              .text_color(t.accent)
              .cursor_pointer()
              .on_click((_e, cx) => {
                this.fmExpanded = !this.fmExpanded;
                cx.notify();
              })
              .child(this.fmExpanded ? tr("收起", "Collapse") : tr(`展开全部 (${entries.length})`, `Show all (${entries.length})`)),
          ),
      )
      .children(
        shown.map(([k, v], ei) =>
          h_flex()
            .id(`md-fmr-${key}-${ei}`)
            .w_full()
            .when(ei > 0, (el) => el.border_t(1).border_color(t.border))
            .bg(ei % 2 === 1 ? t.surface : t.background)
            .child(div().w(150).flex_none().px(10).py(5).text_size(11.5).font_semibold().text_color(t.muted).truncate().child(k))
            .child(div().flex_1().min_w(0).px(10).py(5).border_l(1).border_color(t.border).text_size(12).text_color(t.foreground).child(v || "—")),
        ),
      );
  }

  // =========================================================================
  // Recursive Block List Renderer (All GitHub Block Types)
  // =========================================================================

  renderBlockList(blocks, prefix, maxImgW, t, { topLevel = false, baseColor, italicBase, styles = [] } = {}) {
    const md = this.mdStyle;
    const isDark = md.dark;
    const activeHitBlock =
      topLevel && this.findOpen && this.findHits.length > 0 ? this.findHits[this.findIdx]?.blockIndex : -1;
    const hitSet = topLevel && this.findOpen ? new Set(this.findHits.map((h) => h.blockIndex)) : null;

    const len = blocks?.length ?? 0;
    const windowed = topLevel && len > WINDOW_THRESHOLD;
    const winStart = windowed ? Math.max(0, Math.min(len, this.mdWindow?.start ?? 0)) : 0;
    const winEnd = windowed ? Math.max(winStart, Math.min(len, this.mdWindow?.end ?? len)) : len;
    let renderedCount = 0;
    let budgetExhausted = false;

    const out = [];
    for (let idx = 0; idx < len; idx++) {
      if (windowed && (idx < winStart || idx >= winEnd)) {
        out.push(div().w_full().h(this.blockHeights[idx] ?? 48).flex_none());
        continue;
      }
      if (topLevel && (budgetExhausted || (renderedCount > 0 && (renderedCount & 3) === 0 && Date.now() >= this.renderDeadline))) {
        budgetExhausted = true;
        out.push(div().w_full().h(this.blockHeights[idx] ?? 48).flex_none());
        continue;
      }
      if (topLevel) renderedCount++;
      const b = blocks[idx];
      const blockStyles = b.styles?.length ? [...styles, ...b.styles] : styles;
      const key = `${prefix}-${idx}`;
      const isActiveHit = topLevel && idx === activeHitBlock;
      const isAnyHit = Boolean(hitSet && hitSet.has(idx));
      let el = null;

      if (b.type === "frontmatter") {
        el = this.renderFrontmatterBlock(b, key, t);
      } else if (b.type === "hr") {
        el = div().id(`md-hr-${key}`).my(10).h(2).w_full().flex_none().rounded(1).bg(t.border);
      } else if (b.type === "heading") {
        const hasRule = b.level <= 2;
        el = v_flex()
          .id(`md-h-${key}`)
          .w_full()
          .min_w(0)
          .flex_none()
          .mt(b.level === 1 ? 4 : b.level === 2 ? 22 : b.level === 3 ? 16 : 10)
          .pb(hasRule ? 7 : 2)
          .when(hasRule, (d) => d.border_b(1).border_color(withAlpha(md.border, "b3")))
          .when(Boolean(b.slug), (d) => d.cursor_pointer()
            .tooltip(`#${b.slug} · ${tr("点击复制锚点", "Click to copy anchor")}`)
            .on_click((_e, cx) => {
              cx.write_to_clipboard(`#${b.slug}`);
              notify({ title: tr("已复制标题锚点", "Copied heading anchor"), body: `#${b.slug}`, level: "info", timeout: 1500 });
            }),
          )
          .child(this.renderInlineRich(b.text, `md-ht-${key}`, t, {
            align: b.align,
            fontSize: md.headingSizes[b.level - 1] ?? md.bodySize,
            baseColor: baseColor ?? (b.level === 6 ? md.muted : md.foreground),
            boldBase: true,
            italicBase,
            maxImgW,
            styles: blockStyles,
            softBreaks: b.softBreaks,
          }));
      } else if (b.type === "alert") {
        const style = ALERT_STYLES[b.alertType] ?? ALERT_STYLES.NOTE;
        const accent = isDark ? style.dark : style.light;
        el = v_flex()
          .id(`md-al-${key}`)
          .w_full()
          .flex_none()
          .my(5)
          .px(14)
          .py(11)
          .gap(7)
          .border_l_4()
          .border_color(accent)
          .rounded_r(8)
          .bg(withAlpha(accent, isDark ? "14" : "0e"))
          .child(
            h_flex()
              .gap(7)
              .items_center()
              .child(svg(`mods/plus-viewer/assets/${style.icon}.svg`).size(14.5).flex_none().text_color(accent))
              .child(div().text_size(12.8).font_semibold().text_color(accent).child(tr(style.zh, style.en))),
          )
          .children(this.renderBlockList(b.children, `al-${key}`, Math.max(1, maxImgW - 36), t, { baseColor, italicBase }));
      } else if (b.type === "blockquote") {
        el = v_flex().id(`md-bq-${key}`).w_full().flex_none().my(4).px(14).py(2).gap(md.blockGap)
          .border_l(4).border_color(md.border)
          .children(this.renderBlockList(b.children, `bq-${key}`, Math.max(1, maxImgW - 32), t, {
            baseColor: md.muted, italicBase, styles: blockStyles,
          }));
      } else if (b.type === "details") {
        const isOpen = this.detailsState.has(b.detailId) ? this.detailsState.get(b.detailId) : Boolean(b.open);
        el = v_flex()
          .id(`md-det-${key}`)
          .w_full()
          .flex_none()
          .child(
            h_flex()
              .id(`md-det-hd-${key}`)
              .w_full()
              .py(4)
              .gap(8)
              .items_center()
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => {
                this.detailsState.set(b.detailId, !isOpen);
                cx.notify();
              })
              .child(div().flex_none().text_size(11).text_color(md.muted).child(isOpen ? "▾" : "▸"))
              .child(
                div().flex_1().min_w(0).child(this.renderInlineRich(b.summary || tr("详情", "Details"), `md-dets-${key}`, t, {
                  baseColor, italicBase, boldBase: Boolean(b.summaryLevel), maxImgW: Math.max(1, maxImgW - 20),
                  fontSize: b.summaryLevel ? md.headingSizes[b.summaryLevel - 1] : md.bodySize,
                  styles: [...blockStyles, ...(b.summaryStyles ?? [])], softBreaks: true,
                })),
              ),
          )
          .when(isOpen, (d) => d.child(
            v_flex().w_full().pt(10).gap(md.blockGap)
              .children(this.renderBlockList(b.children, `det-${key}`, maxImgW, t, { baseColor, italicBase, styles: blockStyles })),
          ));
      } else if (b.type === "code") {
        el = this.renderCodeBlock(b, key, maxImgW, t);
      } else if (b.type === "math") {
        el = this.renderMathBlock(b, key, t);
      } else if (b.type === "table") {
        el = this.renderTableBlock(b, key, maxImgW, t, { baseColor, italicBase, styles: blockStyles });
      } else if (b.type === "list" || b.type === "task_list") {
        el = this.renderMarkdownList(b, key, maxImgW, t, { baseColor, italicBase, styles: blockStyles });
      } else if (b.type === "def_list") {
        el = v_flex()
          .id(`md-dl-${key}`)
          .w_full()
          .flex_none()
          .my(4)
          .gap(8)
          .children(
            (b.items ?? []).map((it, ii) =>
              v_flex()
                .id(`md-dli-${key}-${ii}`)
                .w_full()
                .gap(3)
                .child(
                  this.renderInlineRich(it.term, `md-dt-${key}-${ii}`, t, {
                    fontSize: 13.5,
                    baseColor: t.foreground,
                    boldBase: true,
                    maxImgW,
                  }),
                )
                .children(
                  (it.defs ?? []).map((def, di) =>
                    div()
                      .id(`md-dd-${key}-${ii}-${di}`)
                      .pl(16)
                      .border_l(2)
                      .border_color(t.border)
                      .child(
                        this.renderInlineRich(def, `md-ddt-${key}-${ii}-${di}`, t, {
                          fontSize: 13,
                          baseColor: t.muted,
                          maxImgW: maxImgW - 24,
                        }),
                      ),
                  ),
                ),
            ),
          );
      } else if (b.type === "group") {
        el = v_flex().id(`md-group-${key}`).w_full().gap(md.blockGap)
          .children(this.renderBlockList(b.children, key, maxImgW, t, { baseColor, italicBase, styles: blockStyles }));
      } else if (b.type === "figure") {
        el = v_flex().id(`md-figure-${key}`).w_full().gap(4)
          .children(this.renderBlockList([b.media], `fig-${key}`, maxImgW, t))
          .when(Boolean(b.caption), (d) => d.child(this.renderInlineRich(b.caption, `md-cap-${key}`, t, {
            align: "center", baseColor: md.muted, fontSize: 12.5, maxImgW, softBreaks: true, styles: blockStyles,
          })));
      } else if (b.type === "float_media") {
        el = this.renderFloatedImage(b, key, maxImgW, t, { baseColor, italicBase, styles: blockStyles });
      } else if (b.type === "image") {
        el = this.renderImageBlock(b, key, maxImgW, t);
      } else if (b.type === "image_row") {
        el = this.renderImageRow(b, key, maxImgW, t);
      } else if (b.type === "footnotes") {
        el = v_flex()
          .id(`md-fns-${key}`)
          .w_full()
          .flex_none()
          .mt(18)
          .pt(12)
          .gap(8)
          .border_t(1)
          .border_color(t.border)
          .child(
            div()
              .text_size(12)
              .font_semibold()
              .text_color(t.dim)
              .child(tr("脚注", "Footnotes")),
          )
          .children(
            (b.items ?? []).map((fn, fi) =>
              h_flex()
                .id(`md-fn-${key}-${fi}`)
                .w_full()
                .gap(8)
                .items_start()
                .text_size(12.5)
                .child(div().w(22).flex_none().text_right().font_semibold().text_color(t.dim).child(`${fn.num}.`))
                .child(
                  v_flex()
                    .flex_1()
                    .min_w(0)
                    .gap(4)
                    .children(this.renderBlockList(fn.children, `fn-${key}-${fi}`, Math.max(1, maxImgW - 50), t, { baseColor, italicBase })),
                )
                .when(fn.backBlockIndices?.length > 0, (d) =>
                  d.child(
                    div()
                      .id(`md-fnb-${key}-${fi}`)
                      .flex_none()
                      .px(5)
                      .py(1)
                      .rounded(4)
                      .text_size(11.5)
                      .text_color(t.accent)
                      .cursor_pointer()
                      .tooltip(tr("返回正文引用处", "Back to reference"))
                      .hover((s) => s.bg(t.hover))
                      .on_click((_e, cx) => this.jumpToBlock(fn.backBlockIndices[0], cx))
                      .child("↩"),
                  ),
                ),
            ),
          );
      } else {
        // Default prose block
        el = div()
          .id(`md-prose-${key}`)
          .w_full()
          .flex_none()
          .child(this.renderInlineRich(b.text, `md-tv-${key}`, t, { align: b.align, maxImgW, baseColor, italicBase, softBreaks: true, styles: blockStyles }));
      }

      if (!el) {
        if (topLevel) out.push(div().h(0).flex_none());
        continue;
      }
      if (isActiveHit || isAnyHit) {
        el = div()
          .id(`md-hit-${key}`)
          .w_full()
          .flex_none()
          .rounded(6)
          .bg(isActiveHit ? withAlpha(t.accent, "14") : withAlpha(t.blocked || t.accent, "0c"))
          .child(el);
      }
      out.push(el);
    }
    return out;
  }

  renderFloatedImage(b, key, maxImgW, t, textOptions) {
    const src = this.effectiveImageSrc(b.image, this.mdStyle.dark);
    if (!src) return v_flex().w_full().children(this.renderBlockList(b.children, key, maxImgW, t, textOptions));
    if (maxImgW < 240) {
      return v_flex().w_full().children(this.renderBlockList([b.image, ...b.children], key, maxImgW, t, textOptions));
    }
    const requested = b.image.widthHint ?? maxImgW * b.image.widthPct / 100;
    const width = Math.max(1, Math.round(Math.min(requested, maxImgW * 0.55)));
    const fitted = { ...b.image, widthHint: width, widthPct: null };
    const picture = div().w(width).flex_none().child(this.renderImageBlock(fitted, `float-${key}`, width, t));
    const beside = v_flex().flex_1().min_w(0).gap(this.mdStyle.blockGap)
      .children(this.renderBlockList(b.children, `float-text-${key}`, Math.max(1, maxImgW - width - 16), t, textOptions));
    return h_flex().id(`md-float-${key}`).w_full().gap(16).items_start()
      .children(b.align === "right" ? [beside, picture] : [picture, beside]);
  }

  renderMarkdownList(b, key, maxImgW, t, { baseColor, italicBase, styles }) {
    const style = this.mdStyle;
    const items = b.items ?? [];
    const expandKey = `list:${key}`;
    const expanded = this.expandedBlocks.has(expandKey);
    const capped = !expanded && items.length > LIST_ITEM_PREVIEW_CAP;
    const visibleItems = capped ? items.slice(0, LIST_ITEM_PREVIEW_CAP) : items;
    let listEl = v_flex()
      .id(`md-list-${key}`)
      .w_full()
      .flex_none()
      .gap(4)
      .children(visibleItems.map((item, index) => {
        const label = item.number == null ? ["•", "◦", "▪"][item.indent % 3] : `${item.number}.`;
        const indent = Math.min(item.indent * 22, maxImgW / 2);
        const markerWidth = Math.max(18, label.length * 8);
        const marker = item.checked == null
          ? div().w(markerWidth).text_right().child(label)
          : div().mt(3).size(15).flex().items_center().justify_center().rounded(4)
            .border_1().border_color(item.checked ? t.accent : t.border).bg(item.checked ? t.accent : style.background)
            .when(item.checked, (d) => d.child(
              svg("mods/plus-viewer/assets/check.svg").size(10.5).text_color(t.accent_foreground || "#ffffff"),
            ));
        const contentWidth = Math.max(1, maxImgW - indent - markerWidth - 14);
        const itemStyles = [...styles, item.style];
        const itemColor = baseColor ?? (item.checked ? style.muted : style.foreground);
        const content = item.children
          ? v_flex().w_full().gap(4).children(this.renderBlockList(item.children, `li-${key}-${index}`, contentWidth, t, {
            baseColor: itemColor, italicBase, styles: itemStyles,
          }))
          : this.renderInlineRich(item.text, `md-list-text-${key}-${index}`, t, {
            align: b.align, baseColor: itemColor, italicBase, maxImgW: contentWidth, softBreaks: true, styles: itemStyles,
          });
        return h_flex()
          .w_full()
          .pl(indent + 6)
          .gap(8)
          .items_start()
          .child(div().w(markerWidth).flex_none().text_color(baseColor ?? style.foreground).child(marker))
          .child(div().flex_1().min_w(0).child(content));
      }));
    if (capped) {
      const remaining = items.length - LIST_ITEM_PREVIEW_CAP;
      listEl = listEl.child(
        h_flex()
          .id(`md-list-more-${key}`)
          .mt(4)
          .px(10)
          .py(5)
          .rounded(6)
          .border_1()
          .border_color(t.border)
          .bg(t.raised)
          .text_size(11.5)
          .text_color(t.accent)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            this.expandedBlocks.add(expandKey);
            cx.notify();
          })
          .child(tr(`展开剩余 ${remaining} 项（共 ${items.length} 项）`, `Show remaining ${remaining} items (${items.length} total)`)),
      );
    }
    return listEl;
  }

  renderStandaloneImage(t) {
    const st = this.standaloneImg;
    if (!st) {
      return h_flex()
        .p(20)
        .gap(10)
        .items_center()
        .text_color(this.error ? t.ansi1 : t.dim)
        .child(this.error || tr("正在加载图片…", "Loading image…"))
        .when(Boolean(this.error), (el) =>
          el.child(
            div()
              .id("img-standalone-retry")
              .px(8)
              .py(3)
              .rounded(5)
              .border_1()
              .border_color(t.border)
              .bg(t.raised)
              .text_size(12)
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.loadStandaloneImage(this.absPath(), this.on, cx, true))
              .child(tr("重试", "Retry")),
          ),
        );
    }
    const availW = Math.max(200, this.docWidth - 60);
    const availH = Math.max(160, this.docHeight - 38 - 34 - 44);
    const scale =
      this.imgZoom === "fit"
        ? Math.min(1, availW / Math.max(1, st.width), availH / Math.max(1, st.height))
        : this.imgZoom;
    const w = Math.max(32, Math.round(st.width * scale));
    const h = Math.max(32, Math.round(st.height * scale));
    const canvasBg = this.imgBg === "dark" ? "#111317" : this.imgBg === "light" ? "#f6f8fa" : t.surface;
    const compactToolbar = this.docWidth < 680;

    return v_flex()
      .flex_1()
      .w_full()
      .min_h(0)
      .child(
        h_flex()
          .min_h(34)
          .w_full()
          .flex_none()
          .flex_wrap()
          .px(10)
          .py(4)
          .gap(5)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .bg(t.chrome)
          .child(div().text_size(11.5).text_color(t.muted).child((() => {
            const fmtLabel = String(st.origExt || fileExt(this.file) || "").toUpperCase();
            const sizeBytes = st.origByteLength ?? st.byteLength ?? 0;
            const sizeStr = sizeBytes >= 1024 * 1024 ? `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB` : `${(sizeBytes / 1024).toFixed(1)} KB`;
            return `${fmtLabel ? `${fmtLabel} · ` : ""}${st.width} × ${st.height} px · ${sizeStr}`;
          })()))
          .child(div().flex_1())
          .children(
            [
              ["fit", compactToolbar ? tr("适应", "Fit") : tr("适应窗口", "Fit")],
              [0.5, "50%"],
              [1, "100%"],
              [1.5, "150%"],
              [2, "200%"],
            ].map(([val, lbl]) =>
              div()
                .id(`iz-${val}`)
                .px(6)
                .py(2)
                .rounded(5)
                .cursor_pointer()
                .text_size(11)
                .bg(this.imgZoom === val ? t.selected : t.raised)
                .text_color(this.imgZoom === val ? t.foreground : t.muted)
                .on_click((_e, cx) => {
                  this.imgZoom = val;
                  cx.notify();
                })
                .child(lbl),
            ),
          )
          .child(div().w(1).h(14).bg(t.border))
          .children(
            [
              ["surface", compactToolbar ? tr("主题", "Theme") : tr("跟随主题", "Theme")],
              ["dark", compactToolbar ? tr("深", "Dark") : tr("深色底", "Dark")],
              ["light", compactToolbar ? tr("浅", "Light") : tr("浅色底", "Light")],
            ].map(([val, lbl]) =>
              div()
                .id(`ibg-${val}`)
                .px(6)
                .py(2)
                .rounded(5)
                .cursor_pointer()
                .text_size(11)
                .bg(this.imgBg === val ? t.selected : t.raised)
                .text_color(this.imgBg === val ? t.foreground : t.muted)
                .on_click((_e, cx) => {
                  this.imgBg = val;
                  cx.notify();
                })
                .child(lbl),
            ),
          )
          .child(
            div()
              .id("img-standalone-reload")
              .px(6)
              .py(3)
              .rounded(5)
              .border_1()
              .border_color(t.border)
              .bg(t.raised)
              .cursor_pointer()
              .tooltip(tr("重新加载图片", "Reload image"))
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.loadStandaloneImage(this.absPath(), this.on, cx, true))
              .child(svg("mods/plus-viewer/assets/refresh.svg").size(12).text_color(t.muted)),
          ),
      )
      .child(
        div()
          .relative()
          .flex_1()
          .w_full()
          .min_h(0)
          .min_w(0)
          .bg(canvasBg)
          .child(
            div()
              .id("img-canvas")
              .size_full()
              .overflow_scroll()
              .child(
                h_flex()
                  .min_w_full()
                  .min_h_full()
                  .p(20)
                  .items_center()
                  .justify_center()
                  .child(
                    div()
                      .id(`img-stage-${this.imgPaintRev}`)
                      .flex_none()
                      .w(w)
                      .h(h)
                      .rounded(6)
                      .overflow_hidden()
                      .child(image(st.relPath).w(w).h(h).flex_none()),
                  ),
              ),
          )
          .child(Scrollbar.new("img-canvas").absolute().inset_0()),
      );
  }

  renderFindBar(t) {
    const total = this.findHits.length;
    const counter = this.findQuery.trim()
      ? total > 0
        ? `${this.findIdx + 1} / ${total}`
        : tr("无匹配", "No match")
      : "";
    return h_flex()
      .id("md-find-bar")
      .h(36)
      .flex_none()
      .px(14)
      .gap(8)
      .items_center()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .child(svg("mods/plus-viewer/assets/search.svg").size(13).flex_none().text_color(t.muted))
      .child(
        div()
          .id("md-find-input-box")
          .w(260)
          .h(25)
          .px(8)
          .flex()
          .items_center()
          .rounded(6)
          .border_1()
          .border_color(t.accent)
          .bg(t.input || t.surface)
          .on_key_down((e, cx) => {
            if (e.key === "escape") {
              this.closeFind(cx);
              cx.stop_propagation();
            } else if (e.key === "enter" && e.modifiers.shift) {
              this.stepFind(-1, cx);
              cx.stop_propagation();
            }
          })
          .child(Input.new(this.findInput).w_full().h_full().text_size(12).text_color(t.foreground)),
      )
      .when(Boolean(counter), (el) =>
        el.child(div().text_size(11.5).text_color(total > 0 ? t.muted : t.ansi1).child(counter)),
      )
      .child(
        div()
          .id("md-find-prev")
          .px(6)
          .py(2)
          .rounded(5)
          .border_1()
          .border_color(t.border)
          .bg(t.raised)
          .text_size(11.5)
          .text_color(total > 0 ? t.foreground : t.dim)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.stepFind(-1, cx))
          .child("↑"),
      )
      .child(
        div()
          .id("md-find-next")
          .px(6)
          .py(2)
          .rounded(5)
          .border_1()
          .border_color(t.border)
          .bg(t.raised)
          .text_size(11.5)
          .text_color(total > 0 ? t.foreground : t.dim)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.stepFind(1, cx))
          .child("↓"),
      )
      .child(div().flex_1())
      .child(
        div()
          .id("md-find-close")
          .size(22)
          .flex()
          .items_center()
          .justify_center()
          .rounded(5)
          .text_color(t.muted)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.closeFind(cx))
          .child(svg("mods/plus-viewer/assets/close.svg").size(12)),
      );
  }

  render(cx) {
    this.renderDeadline = Date.now() + RENDER_BUDGET_MS;
    const t = theme();
    const md = this.mdStyle = primerMarkdown(t);
    const p = props() ?? {};
    if (p.lightbox) return this.renderLightbox(p.lightbox, t);

    const req = shared("plus.viewer.request");
    const mine = this.myPane();
    if (req && req.at && req.at !== this.lastReqAt) {
      const matchesPane = req.targetPane && mine?.pane === req.targetPane;
      const matchesId = req.viewerId && p.viewerId === req.viewerId;
      if (matchesPane || matchesId) {
        this.lastReqAt = req.at;
        if (this.dirty) {
          notify({
            title: tr("当前文件未保存", "Unsaved changes"),
            body: tr("请先按 Ctrl+S 保存或放弃修改再切换文件", "Save with Ctrl+S or discard changes before switching files"),
            level: "warning",
          });
        } else {
          this.loadTarget(req.root, req.file, req.on ?? null, req.line ?? null, cx, req.anchor ?? null, { fromRender: true });
        }
      }
    }

    const ext = fileExt(this.file);
    const isMd = MD_EXTS.has(ext);
    const isImg = IMG_EXTS.has(ext);
    const font = settings();
    this.renderFont = font;

    if (isMd && !this.loading && !this.error && this.parsedMd.blocks.length > 0) {
      const mmdThemeSig = this.mermaidThemeSig(this.mermaidThemeInfo(t));
      if (this.lastMermaidThemeSig !== mmdThemeSig) {
        this.stageDocMermaids(cx, t);
      }
    }

    const visible = this.isViewerVisible();
    const becameVisible = visible && !this.wasVisible;
    this.wasVisible = visible;
    if (!visible) this.cancelFileWatch();
    else if (this.file && !this.fileWatch) this.ensureFileWatch(this.absPath(), cx);
    if (!checking()) {
      const needsScrollSync = isMd && !this.loading && !this.error && this.mode !== "edit" && visible && this.parsedMd.blocks.length > WINDOW_THRESHOLD;
      this.ensureScrollSyncTimer(cx, needsScrollSync);
    }

    const bumpAt = shared("plus.git.bump") ?? 0;
    const bumped = bumpAt && bumpAt !== this.lastBumpAt;
    if (bumped) this.lastBumpAt = bumpAt;
    if ((becameVisible || bumped) && this.file) {
      const fullPath = this.absPath();
      this.loadGitInfo(fullPath, this.on, cx);
      if (!this.dirty && !isImg) {
        this.syncDiskContentIfChanged(fullPath, cx);
      }
    }

    const gitInfo = this.gitInfo;
    const badgeLabel = gitInfo?.badgeKey ? gitBadgeText(gitInfo.badgeKey) : null;
    const badgeColor = badgeLabel ? t[gitInfo.colorKey] ?? t.muted : t.muted;

    const compact = this.docWidth < 740;
    const tight = this.docWidth < 580;
    const showToc = this.showToc && this.parsedMd.headings.length > 0 && this.docWidth > 500;
    const previewWidth = (this.docWidth - (showToc ? 210 : 0)) / (this.mode === "split" ? 2 : 1);
    const minPad = previewWidth < 640 ? 18 : 34;
    const padX = Math.max(minPad, Math.floor((previewWidth - md.measure - 12) / 2));
    const docContentWidth = Math.max(1, Math.min(md.measure, previewWidth - padX * 2 - 12));

    const pillBtn = (id, iconName, labelText, active, onClick, tip = null) =>
      h_flex()
        .id(id)
        .h(25)
        .flex_none()
        .px(labelText ? 8 : 6)
        .gap(5)
        .items_center()
        .rounded(6)
        .border_1()
        .border_color(active ? t.accent : t.border)
        .bg(active ? withAlpha(t.accent, "22") : t.raised)
        .text_size(11.5)
        .text_color(active ? t.foreground : t.muted)
        .cursor_pointer()
        .when(Boolean(tip), (el) => el.tooltip(tip))
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(onClick)
        .when(Boolean(iconName), (el) => el.child(svg(`mods/plus-viewer/assets/${iconName}.svg`).size(12.5)))
        .when(Boolean(labelText), (el) => el.child(labelText));

    return v_flex()
      .id("plus-viewer")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .on_size_change((sz, cx) => {
        const zoom = font.zoom || 1;
        const nextW = sz.width / zoom;
        const nextH = sz.height / zoom;
        if (Math.abs(nextW - this.docWidth) > 12 || Math.abs(nextH - this.docHeight) > 12) {
          this.docWidth = nextW;
          this.docHeight = nextH;
          cx.notify();
        }
      })
      .on_key_down((e, cx) => {
        if ((e.key === "s" || e.key === "S") && (e.modifiers.control || e.modifiers.platform)) {
          this.saveFile(cx);
          cx.stop_propagation();
        } else if ((e.key === "f" || e.key === "F") && (e.modifiers.control || e.modifiers.platform) && isMd && this.mode !== "edit") {
          this.openFind(cx);
          cx.stop_propagation();
        } else if (e.key === "escape" && this.findOpen) {
          this.closeFind(cx);
          cx.stop_propagation();
        }
      })
      .child(
        h_flex()
          .h(38)
          .flex_none()
          .px(12)
          .gap(7)
          .items_center()
          .bg(t.chrome)
          .border_b(1)
          .border_color(t.border)
          .child(
            svg(`mods/plus-viewer/assets/${isMd ? "file-text" : isImg ? "image" : "code"}.svg`)
              .size(14)
              .flex_none()
              .text_color(isMd ? t.accent : t.muted),
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .font_medium()
              .tooltip(this.absPath())
              .child(this.file ? shortPath(this.relPath()) : tr("文档预览", "Document Viewer")),
          )
          .when(Boolean(badgeLabel), (el) =>
            el.child(
              div()
                .flex_none()
                .px(6)
                .py(1)
                .rounded(4)
                .bg(withAlpha(badgeColor, "22"))
                .text_size(10.5)
                .font_medium()
                .text_color(badgeColor)
                .child(badgeLabel),
            ),
          )
          .when(Boolean(gitInfo?.lastCommit) && !compact, (el) =>
            el.child(
              h_flex()
                .id("vw-git-commit")
                .h(23)
                .flex_none()
                .px(7)
                .gap(4)
                .items_center()
                .rounded(5)
                .border_1()
                .border_color(t.border)
                .bg(t.raised)
                .text_size(11)
                .text_color(t.muted)
                .cursor_pointer()
                .tooltip(
                  `${gitInfo.lastCommit.author}: ${gitInfo.lastCommit.subject} (${tr("点击查看该提交", "Click to inspect commit")})`,
                )
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click(() => openDiffTab(this.spaceId(), gitInfo.repoRel, "commit", gitInfo.lastCommit.sha))
                .child(svg("mods/plus-viewer/assets/git-branch.svg").size(11))
                .child(`${gitInfo.lastCommit.shortSha} · ${gitInfo.lastCommit.relTime}`),
            ),
          )
          .when(Boolean(this.readOnlyReason) && !this.loading && !this.error && !isImg, (el) => {
            const meta = this.fileMeta;
            const shortBadge = meta?.truncated
              ? tr("已截断 · 只读", "Truncated · RO")
              : meta?.encoding && meta.encoding !== "utf-8" && meta.encoding !== "utf-8-bom"
                ? `${meta.encoding.toUpperCase()} · ${tr("只读", "RO")}`
                : tr("只读", "Read-only");
            return el.child(
              div()
                .flex_none()
                .px(6)
                .py(1)
                .rounded(4)
                .bg(t.raised)
                .border_1()
                .border_color(t.border)
                .text_size(10.5)
                .text_color(t.muted)
                .tooltip(this.readOnlyReason)
                .child(shortBadge),
            );
          })
          .when(this.dirty, (el) =>
            el.child(
              div()
                .flex_none()
                .px(6)
                .py(1)
                .rounded(4)
                .bg(withAlpha(t.blocked, "28"))
                .text_size(11)
                .text_color(t.blocked)
                .child(tr("● 未保存", "● Unsaved")),
            ),
          )
          .when(this.dirty && !this.on && !this.readOnlyReason, (el) =>
            el.child(pillBtn("vw-save", "save", tight ? null : tr("保存 (Ctrl+S)", "Save"), true, (_e, cx) => this.saveFile(cx), tr("保存文件 (Ctrl+S)", "Save file (Ctrl+S)"))),
          )
          .when(isMd, (el) =>
            el
              .child(pillBtn("vw-m-prev", "eye", tight ? null : tr("预览", "Preview"), this.mode === "preview", (_e, cx) => { this.mode = "preview"; cx.notify(); }, tr("Markdown 预览", "Markdown preview")))
              .child(pillBtn("vw-m-split", "columns", tight ? null : tr("分栏", "Split"), this.mode === "split", (_e, cx) => { this.mode = "split"; this.ensureEditor(t, { readOnly: Boolean(this.readOnlyReason) }); cx.notify(); }, tr("分栏编辑与预览", "Split")))
              .child(pillBtn("vw-m-edit", "code", tight ? null : tr("源码", "Source"), this.mode === "edit", (_e, cx) => { this.mode = "edit"; this.ensureEditor(t, { readOnly: Boolean(this.readOnlyReason) }); cx.notify(); }, tr("源码编辑", "Source")))
              .when(this.mode !== "edit", (x) =>
                x.child(
                  pillBtn(
                    "vw-find",
                    "search",
                    null,
                    this.findOpen,
                    (_e, cx) => (this.findOpen ? this.closeFind(cx) : this.openFind(cx)),
                    tr("文档内查找 (Ctrl+F)", "Find in document (Ctrl+F)"),
                  ),
                ),
              )
              .when(this.mode !== "edit" && this.docHasImages, (x) =>
                x.child(
                  pillBtn(
                    "vw-img-reload",
                    "refresh",
                    null,
                    false,
                    (_e, cx) => this.reloadAllImages(cx),
                    tr("重新加载文档中的所有图片", "Reload all images in document"),
                  ),
                ),
              )
              .when(this.mode !== "edit" && this.parsedMd.headings.length > 0, (x) =>
                x.child(pillBtn("vw-toc", "list", compact ? null : tr("大纲", "Outline"), this.showToc, (_e, cx) => { this.showToc = !this.showToc; cx.notify(); }, tr("文档大纲", "Document Outline"))),
              ),
          )
          .when(!isMd && !isImg && Boolean(this.editor), (el) =>
            el.child(
              pillBtn("vw-wrap", "wrap", tight ? null : tr("换行", "Wrap"), this.softWrap, (_e, cx) => {
                this.softWrap = !this.softWrap;
                this.editor.set_soft_wrap(this.softWrap);
                cx.notify();
              }, tr("自动换行", "Soft Wrap")),
            ),
          )
          .when(Boolean(this.file && gitInfo && !gitInfo.ignored && badgeLabel), (el) =>
            el.child(
              pillBtn(
                "vw-git-diff",
                "git-compare",
                compact ? null : tr("查看变更", "Diff"),
                false,
                () => openDiffTab(this.spaceId(), gitInfo.repoRel, gitInfo.staged && !gitInfo.unstaged ? "staged" : "unstaged"),
                tr("在双栏 Git 视图中对比当前文件的修改", "Compare changes in full Git view"),
              ),
            ),
          )
          .when(Boolean(this.file && gitInfo && !gitInfo.ignored && (gitInfo.lastCommit || !gitInfo.untracked)), (el) =>
            el.child(
              pillBtn(
                "vw-git-hist",
                "clock",
                compact ? null : tr("历史", "History"),
                false,
                () => openDiffTab(this.spaceId(), gitInfo.repoRel, "history"),
                tr("查看此文件的 Git 提交历史", "View Git commit history for this file"),
              ),
            ),
          )
          .when(Boolean(this.file), (el) =>
            el.child(
              pillBtn(
                "vw-send",
                "send",
                compact ? null : tr("发给 Agent", "Send to Agent"),
                false,
                () => this.sendRefToAgent(),
                tr("将当前文件路径/选中行号发送给当前 Agent", "Send current file path / selected lines to the active agent"),
              ),
            ),
          ),
      )
      .when(isMd && this.mode !== "edit" && this.findOpen, (el) => el.child(this.renderFindBar(t)))
      .when(this.loading, (el) => el.child(div().p(20).text_color(t.dim).child(tr("正在加载文件…", "Loading file…"))))
      .when(!this.loading && Boolean(this.error) && !isImg, (el) =>
        el.child(div().p(20).text_color(t.ansi1).child(this.error)),
      )
      .when(!this.loading && isImg, (el) => el.child(this.renderStandaloneImage(t)))
      .when(!this.loading && !this.error && !isImg && !isMd && Boolean(this.editor), (el) =>
        el.child(
          Editor.new(this.editor)
            .font_family(font.font_family ?? "JetBrains Mono")
            .text_size(font.font_size ?? 14)
            .flex_1()
            .min_h(0),
        ),
      )
      .when(!this.loading && !this.error && !isImg && !isMd && !this.editor && Boolean(this.file), (el) =>
        el.child(
          h_flex()
            .p(20)
            .gap(10)
            .items_center()
            .text_color(t.muted)
            .child(tr("代码编辑器未就绪，请点击重试", "Editor could not be initialized"))
            .child(
              div()
                .id("vw-code-retry")
                .px(8)
                .py(3)
                .rounded(5)
                .border_1()
                .border_color(t.border)
                .bg(t.raised)
                .text_size(12)
                .text_color(t.foreground)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => this.loadTarget(this.root, this.file, this.on, null, cx))
                .child(tr("重试", "Retry")),
            ),
        ),
      )
      .when(!this.loading && !this.error && isMd, (el) =>
        el.child(
          h_flex()
            .flex_1()
            .min_h(0)
            .when((this.mode === "edit" || this.mode === "split") && Boolean(this.editor), (row) =>
              row.child(
                div()
                  .flex_1()
                  .h_full()
                  .min_w(0)
                  .when(this.mode === "split", (d) => d.border_r(1).border_color(t.border))
                  .child(
                    Editor.new(this.editor)
                      .font_family(font.font_family ?? "JetBrains Mono")
                      .text_size(font.font_size ?? 14)
                      .size_full(),
                  ),
              ),
            )
            .when(this.mode === "preview" || this.mode === "split", (row) =>
              row
                .child(
                  v_flex()
                    .id("md-scroll")
                    .flex_1()
                    .h_full()
                    .min_w(0)
                    .overflow_y_scrollbar()
                    .track_scroll(this.mdScroll)
                    .on_scroll_wheel((_e, cx) => this.scheduleScrollWindowSync(cx))
                    .px(padX)
                    .py(22)
                    .gap(md.blockGap)
                    .bg(md.background)
                    .text_size(md.bodySize)
                    .text_color(md.foreground)
                    .line_height(`${md.lineHeight}px`)
                    .children(this.renderBlockList(this.parsedMd.blocks, "top", docContentWidth, t, { topLevel: true })),
                )
                .when(showToc, (r) =>
                  r.child(
                    v_flex()
                      .id("md-toc")
                      .w(210)
                      .h_full()
                      .flex_none()
                      .border_l(1)
                      .border_color(t.border)
                      .bg(t.chrome)
                      .p(12)
                      .gap(3)
                      .overflow_y_scrollbar()
                      .child(
                        h_flex()
                          .pb(6)
                          .items_center()
                          .justify_between()
                          .child(div().text_size(11).font_semibold().text_color(t.dim).child(tr("文档大纲", "Outline")))
                          .child(div().text_size(10.5).text_color(t.dim).child(String(this.parsedMd.headings.length))),
                      )
                      .children(
                        this.parsedMd.headings
                          .filter((h) => h.level <= 4)
                          .map((h, hi) =>
                            div()
                              .id(`toc-${hi}`)
                              .pl((h.level - 1) * 10 + 6)
                              .pr(6)
                              .py(4)
                              .rounded(5)
                              .text_size(h.level === 1 ? 12.5 : h.level === 2 ? 12 : 11.5)
                              .when(h.level === 1, (d) => d.font_semibold())
                              .when(h.level === 2, (d) => d.font_medium())
                              .text_color(h.level <= 2 ? t.foreground : t.muted)
                              .truncate()
                              .tooltip(h.plainText || h.text)
                              .cursor_pointer()
                              .hover((s) => s.bg(t.hover).text_color(t.accent))
                              .on_click((_e, cx) => this.jumpToBlock(h.blockIndex, cx))
                              .child(h.plainText || h.text.replace(/`/g, "")),
                          ),
                      ),
                  ),
                ),
            ),
        ),
      );
  }
}
