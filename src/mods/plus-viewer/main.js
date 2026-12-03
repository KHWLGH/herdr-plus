import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Input, InputState, TextView, ScrollHandle } from "gpui-base";
import {
  props,
  theme,
  settings,
  readTextFile,
  writeTextFile,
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
  joinPath,
  openDiffTab,
  sendToActiveAgent,
  shortPath,
  toSlash,
  withAlpha,
} from "./shared/utils.js";
import {
  classifyDiffLine,
  clearImageMemCache,
  collectAllImageSources,
  findMatchRanges,
  isDarkColorHex,
  needsRichInlineRenderer,
  parseInlineTokens,
  parseLatexDisplay,
  parseMarkdownBlocks,
  parseMermaidDiagram,
  preprocessMarkdownInline,
  resolveRelativeLink,
  searchMarkdownBlocks,
  stageImageToAppCache,
  tokenizeMarkdownCode,
} from "./shared/md-engine.js";
import { tr } from "./shared/i18n.js";
import { lruSet, withBgSlot } from "./shared/perf-guard.js";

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
  svelte: "html",
  vue: "html",
  mdx: "markdown",
};

const MD_EXTS = new Set(["md", "mdx", "markdown"]);
const IMG_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico"]);

// GitHub Primer official alert tokens (light & dark)
const ALERT_STYLES = {
  NOTE: { zh: "说明", en: "Note", icon: "info", dark: "#2f81f7", light: "#0969da" },
  TIP: { zh: "提示", en: "Tip", icon: "lightbulb", dark: "#3fb950", light: "#1a7f37" },
  IMPORTANT: { zh: "重要", en: "Important", icon: "message-alert", dark: "#a371f7", light: "#8250df" },
  WARNING: { zh: "警告", en: "Warning", icon: "alert-triangle", dark: "#d29922", light: "#9a6700" },
  CAUTION: { zh: "注意", en: "Caution", icon: "alert-octagon", dark: "#f85149", light: "#cf222e" },
};

const HEADING_SIZES = { 1: 26, 2: 20, 3: 16.5, 4: 14.5, 5: 13.2, 6: 12.6 };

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

function splitWrapChunks(text) {
  // Split prose runs into natural wrap-friendly segments so inline badges/kbd wrap cleanly at edges
  const out = [];
  const re = /([^\s]+(?:\s+|$)|\s+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const part = m[0];
    // For long CJK runs without spaces, slice into small chunks so flex_wrap flows smoothly
    if (part.length > 14 && /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(part)) {
      for (let i = 0; i < part.length; i += 8) out.push(part.slice(i, i + 8));
    } else {
      out.push(part);
    }
  }
  return out;
}

function alignJustify(align) {
  if (align === "center") return "center";
  if (align === "right") return "end";
  return "start";
}

function applyAlignBox(el, align) {
  if (align === "center") return el.items_center().justify_center();
  if (align === "right") return el.items_end().justify_end();
  return el;
}

function applyTextAlign(el, align) {
  if (align === "center") return el.text_center();
  if (align === "right") return el.text_right();
  return el;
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
    this.dirty = false;
    this.loading = false;
    this.error = null;
    this.mode = "preview"; // "preview" | "split" | "edit" (for markdown)
    this.showToc = false;
    this.softWrap = true;
    this.docWidth = 760;
    this.docRev = 0;
    this.editGen = 0;
    this.parsedMd = { blocks: [], headings: [], refMap: {}, footnoteOrder: {}, anchorToBlock: {} };
    this.stagedImages = {}; // src -> { status, relPath, width, height, error }
    this.standaloneImg = null;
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
    this.gitRoots = new Map();
    this.lastBumpAt = shared("plus.git.bump") ?? 0;

    // Preview Ctrl+F in-document search
    this.findOpen = false;
    this.findQuery = "";
    this.findHits = [];
    this.findIdx = 0;
    this.findInput = InputState.new({ placeholder: tr("在预览中查找… (Enter 下一个)", "Find in preview… (Enter next)") });
    this.findInput.on("change", (_e, cx) => {
      this.findQuery = this.findInput.value();
      this.recomputeFindHits(true);
      cx.notify();
    });
    this.findInput.on("submit", (_e, cx) => {
      this.stepFind(1, cx);
    });

    const p = props() ?? {};
    if (p.lightbox) return;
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
      this.loadTarget(p.root, p.file, p.on ?? null, p.line ?? null, cx);
    } else if (initialReq?.root && initialReq?.file) {
      this.lastReqAt = initialReq.at ?? 0;
      this.loadTarget(initialReq.root, initialReq.file, initialReq.on ?? null, initialReq.line ?? null, cx);
    }
  }

  myPane() {
    const ps = panes();
    return ps.find((x) => x.mod === "plus-viewer" && x.focused) ?? ps.find((x) => x.mod === "plus-viewer") ?? null;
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
    return collectAllImageSources(this.parsedMd.blocks, this.parsedMd.refMap).length > 0;
  }

  recomputeFindHits(jumpFirst = false) {
    this.findHits = searchMarkdownBlocks(this.parsedMd.blocks, this.findQuery);
    if (this.findHits.length === 0) {
      this.findIdx = 0;
      return;
    }
    if (jumpFirst || this.findIdx >= this.findHits.length) this.findIdx = 0;
    if (jumpFirst) this.mdScroll.scroll_to_item(this.findHits[this.findIdx].blockIndex);
  }

  stepFind(delta, cx) {
    if (!this.findHits.length) return;
    this.findIdx = (this.findIdx + delta + this.findHits.length) % this.findHits.length;
    this.mdScroll.scroll_to_item(this.findHits[this.findIdx].blockIndex);
    cx.notify();
  }

  openFind(cx) {
    this.findOpen = true;
    this.recomputeFindHits(false);
    cx.notify();
    cx.timer.after(40, () => this.findInput.focus());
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

  jumpToAnchor(anchor) {
    if (!anchor) return false;
    const norm = String(anchor).trim().toLowerCase().replace(/^#/, "");
    const map = this.parsedMd.anchorToBlock ?? {};
    const exact = map[norm] ?? map[`user-content-${norm}`];
    if (exact !== undefined) {
      this.mdScroll.scroll_to_item(exact);
      return true;
    }
    // Fuzzy fallback: strip non-word chars
    const stripped = norm.replace(/[^\p{L}\p{N}]+/gu, "");
    for (const [k, idx] of Object.entries(map)) {
      if (k.replace(/[^\p{L}\p{N}]+/gu, "") === stripped) {
        this.mdScroll.scroll_to_item(idx);
        return true;
      }
    }
    return false;
  }

  loadStandaloneImage(fullPath, on, cx, forceRefresh = false) {
    this.loading = true;
    this.error = null;
    this.standaloneImg = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const staged = await stageImageToAppCache(fullPath, dirName(fullPath), on, { forceRefresh });
        if (this.absPath() !== fullPath) return;
        this.standaloneImg = staged;
      } catch (e) {
        if (this.absPath() === fullPath) {
          this.error = `${tr("无法加载图片", "Failed to load image")}: ${e.message ?? e}`;
        }
      } finally {
        if (this.absPath() === fullPath) this.loading = false;
        cx.notify();
      }
    });
  }

  loadTarget(root, file, on, line, cx, anchor = null) {
    this.root = root;
    this.file = file;
    this.on = on ?? null;
    this.loading = true;
    this.error = null;
    this.dirty = false;
    this.stagedImages = {};
    this.standaloneImg = null;
    this.detailsState.clear();
    this.rawToggleSet.clear();
    this.copiedKey = null;
    this.fmExpanded = false;
    this.pendingAnchor = anchor;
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
    this.gitInfo = null;
    this.loadGitInfo(fullPath, on, cx);

    if (IMG_EXTS.has(ext)) {
      this.loadStandaloneImage(fullPath, on, cx, false);
      return;
    }

    cx.spawn(async (cx) => {
      try {
        const content = await readTextFile(fullPath, { on });
        if (this.absPath() !== fullPath) return;
        if (content === null) {
          this.error = tr("文件不存在或无法读取", "File does not exist or cannot be read");
          return;
        }
        if (content.includes("\0")) {
          this.error = tr("二进制文件，不支持文本预览", "Binary file — text preview is not supported");
          return;
        }
        this.text = content;
        this.snapshot = content;
        this.dirty = false;

        const t = theme();
        const isMd = MD_EXTS.has(ext);
        const lang = LANG_MAP[ext] ?? (ext || "txt");
        this.editor = EditorState.new({
          language: lang,
          value: content.length > 500000 ? content.slice(0, 500000) : content,
          readonly: false,
          soft_wrap: this.softWrap,
          line_numbers: true,
          folding: true,
          syntax: {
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
          },
        });
        const editor = this.editor;
        editor.on("change", (_e, cx) => {
          if (this.editor !== editor) return;
          const next = editor.value();
          const wasDirty = this.dirty;
          this.text = next;
          this.dirty = next !== this.snapshot;
          if (isMd) {
            const gen = ++this.editGen;
            cx.timer.after(220, (cx) => {
              if (this.editGen === gen) {
                this.parsedMd = parseMarkdownBlocks(this.text);
                if (this.findOpen && this.findQuery) this.recomputeFindHits(false);
                this.stageDocImages(cx);
                cx.notify();
              }
            });
          }
          if (wasDirty !== this.dirty && (this.dirty || !isMd)) cx.notify();
        });

        if (isMd) {
          this.parsedMd = parseMarkdownBlocks(content);
          if (this.findOpen && this.findQuery) this.recomputeFindHits(false);
          this.stageDocImages(cx);
          if (this.pendingAnchor) {
            const target = this.pendingAnchor;
            this.pendingAnchor = null;
            cx.timer.after(60, () => this.jumpToAnchor(target));
          }
        } else if (line && line > 1) {
          const lines = content.split("\n");
          let offset = 0;
          for (let i = 0; i < Math.min(line - 1, lines.length); i++) offset += lines[i].length + 1;
          this.editor.set_selected_range({ start: offset, end: offset });
          this.editor.focus();
        }
      } catch (e) {
        if (this.absPath() === fullPath) {
          this.error = `${tr("读取失败", "Failed to read file")}: ${e.message ?? e}`;
        }
      } finally {
        if (this.absPath() === fullPath) this.loading = false;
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
      } catch (e) {
        if (this.absPath() !== targetAbs) return;
        this.stagedImages[src] = { status: "error", error: String(e.message ?? e) };
      }
      cx.notify();
    });
  }

  stageDocImages(cx, { forceRefresh = false } = {}) {
    const targetAbs = this.absPath();
    const baseDir = dirName(targetAbs);
    const on = this.on;
    for (const src of collectAllImageSources(this.parsedMd.blocks, this.parsedMd.refMap)) {
      if (!forceRefresh && this.stagedImages[src]) continue;
      this.stageOneImage(src, targetAbs, baseDir, on, cx, forceRefresh);
    }
  }

  retryImage(src, cx) {
    const targetAbs = this.absPath();
    this.stageOneImage(src, targetAbs, dirName(targetAbs), this.on, cx, true);
    cx.notify();
  }

  reloadAllImages(cx) {
    clearImageMemCache();
    this.stagedImages = {};
    this.stageDocImages(cx, { forceRefresh: true });
    cx.notify();
  }

  saveFile(cx) {
    if (!this.editor || !this.dirty || this.on) return;
    const next = this.editor.value();
    const fullPath = this.absPath();
    const expected = this.snapshot;
    cx.spawn(async (cx) => {
      try {
        await writeTextFile(fullPath, next, expected);
        this.snapshot = next;
        this.dirty = false;
        bumpGitState();
        this.loadGitInfo(fullPath, this.on, cx);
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
    const rootKey = JSON.stringify([on ?? null, toSlash(root)]);
    const readGit = (args, cwd) => withBgSlot(
      () => exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], { cwd, on, timeout: 6000 }),
      { priority: "low", maxHoldMs: 8000, label: "viewer.git" },
    ).catch(() => ({ value: null }));
    cx.spawn(async (cx) => {
      let gitRoot = this.gitRoots.get(rootKey);
      if (gitRoot === undefined) {
        const { value: top } = await readGit(["rev-parse", "--show-toplevel"], root);
        if (!top) return;
        gitRoot = top.code === 0 ? toSlash(top.stdout.trim()) : null;
      }
      lruSet(this.gitRoots, rootKey, gitRoot, 32);
      if (!gitRoot || this.docRev !== docRev || this.absPath() !== fullPath) return;
      const normFull = toSlash(fullPath);
      const gLow = gitRoot.toLowerCase();
      if (!normFull.toLowerCase().startsWith(gLow + "/")) return;
      const repoRel = normFull.slice(gitRoot.length + 1);

      const status = await readGit(["status", "--porcelain=v1", "-z", "--no-renames", "--ignored=matching", "--", repoRel], gitRoot);
      if (status.skipped || this.docRev !== docRev || this.absPath() !== fullPath) return;
      const log = await readGit(["log", "-n", "1", "--format=%H%x09%h%x09%cr%x09%an%x09%s", "--", repoRel], gitRoot);
      if (log.skipped || this.docRev !== docRev || this.absPath() !== fullPath) return;
      const stRes = status.value;
      const logRes = log.value;

      let badgeKey = null;
      let colorKey = "muted";
      let staged = false;
      let unstaged = false;
      let untracked = false;
      let ignored = false;

      if (stRes?.code === 0 && stRes.stdout) {
        const tok = stRes.stdout.split("\0").find(Boolean);
        if (tok) {
          const xy = tok.slice(0, 2);
          if (xy === "!!") {
            badgeKey = "ignored";
            colorKey = "dim";
            ignored = true;
          } else if (xy === "??") {
            badgeKey = "untracked";
            colorKey = "ansi2";
            untracked = true;
          } else if (xy.includes("U") || xy === "AA" || xy === "DD") {
            badgeKey = "conflict";
            colorKey = "ansi1";
            staged = true;
            unstaged = true;
          } else if (xy[0] === "A") {
            badgeKey = "staged";
            colorKey = "ansi2";
            staged = true;
            unstaged = xy[1] !== " ";
          } else if (xy[0] === "D" || xy[1] === "D") {
            badgeKey = "deleted";
            colorKey = "ansi1";
            staged = xy[0] !== " ";
            unstaged = xy[1] !== " ";
          } else {
            staged = xy[0] !== " " && xy[0] !== "?";
            unstaged = xy[1] !== " ";
            badgeKey = staged && !unstaged ? "staged" : "modified";
            colorKey = staged && !unstaged ? "ansi2" : "blocked";
          }
        }
      }

      let lastCommit = null;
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

      this.gitInfo = { gitRoot, repoRel, badgeKey, colorKey, staged, unstaged, untracked, ignored, lastCommit };
      cx.notify();
    });
  }

  syncDiskContentIfChanged(fullPath, cx) {
    const on = this.on;
    const expectedOld = this.snapshot;
    cx.spawn(async (cx) => {
      const content = await readTextFile(fullPath, { on }).catch(() => null);
      if (content === null || content === expectedOld || this.dirty || this.absPath() !== fullPath) return;
      this.loadTarget(this.root, this.file, on, null, cx);
    });
  }

  handleMdLink(url, cx) {
    const resolved = resolveRelativeLink(url, this.absPath());
    if (resolved.kind === "web") {
      cx.open_url(resolved.url);
    } else if (resolved.kind === "anchor") {
      if (!this.jumpToAnchor(resolved.anchor)) {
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
      width: 920,
      height: 680,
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
    const maxW = 840;
    const maxH = 560;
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
        v_flex()
          .flex_1()
          .min_h(0)
          .items_center()
          .justify_center()
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .bg(t.background)
          .overflow_scrollbar()
          .child(image(lb.relPath).w(w).h(h).flex_none().rounded(4)),
      );
  }

  // =========================================================================
  // Rich Inline Token Renderer (<kbd>, <sup>, <sub>, <mark>, color chips,
  // inline math, footnote refs, links, inline badges/images, alignment)
  // =========================================================================

  renderInlineRich(rawText, keyPrefix, t, { align = null, fontSize = 13.5, baseColor = null, boldBase = false, maxImgW = 360 } = {}) {
    const isDark = isDarkColorHex(t.background);
    const font = settings();
    const mono = font?.font || font?.font_family || "JetBrains Mono";
    const fg = baseColor ?? t.foreground;
    const tokens = parseInlineTokens(rawText, this.parsedMd.refMap, this.parsedMd.footnoteOrder);

    // Split tokens on explicit line breaks (`br`) so centered/right lines stack properly
    const lines = [[]];
    for (const tok of tokens) {
      if (tok.type === "br") lines.push([]);
      else lines[lines.length - 1].push(tok);
    }

    const renderLine = (lineToks, li) => {
      const children = [];
      let ti = 0;
      for (const tok of lineToks) {
        const k = `${keyPrefix}-${li}-${ti++}`;
        if (tok.type === "text") {
          for (const [ci, chunk] of splitWrapChunks(tok.text).entries()) {
            children.push(
              div()
                .id(`${k}-t${ci}`)
                .text_size(fontSize)
                .text_color(fg)
                .when(boldBase, (el) => el.font_semibold())
                .child(chunk),
            );
          }
        } else if (tok.type === "bold") {
          for (const [ci, chunk] of splitWrapChunks(tok.text).entries()) {
            children.push(div().id(`${k}-b${ci}`).text_size(fontSize).font_semibold().text_color(fg).child(chunk));
          }
        } else if (tok.type === "italic") {
          for (const [ci, chunk] of splitWrapChunks(tok.text).entries()) {
            children.push(div().id(`${k}-i${ci}`).text_size(fontSize).italic().text_color(fg).child(chunk));
          }
        } else if (tok.type === "bold_italic") {
          for (const [ci, chunk] of splitWrapChunks(tok.text).entries()) {
            children.push(div().id(`${k}-bi${ci}`).text_size(fontSize).font_semibold().italic().text_color(fg).child(chunk));
          }
        } else if (tok.type === "strike") {
          children.push(div().id(k).text_size(fontSize).line_through().text_color(t.muted).child(tok.text));
        } else if (tok.type === "underline") {
          children.push(div().id(k).text_size(fontSize).underline().text_color(fg).child(tok.text));
        } else if (tok.type === "mark") {
          children.push(
            div()
              .id(k)
              .px(4)
              .rounded(3)
              .bg(isDark ? "#d2992240" : "#fff8c5")
              .text_size(fontSize)
              .text_color(t.foreground)
              .child(tok.text),
          );
        } else if (tok.type === "kbd") {
          children.push(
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
              .text_color(t.foreground)
              .child(tok.text),
          );
        } else if (tok.type === "code") {
          children.push(
            div()
              .id(k)
              .flex_none()
              .mx(1)
              .px(5)
              .py(1)
              .rounded(4)
              .bg(isDark ? withAlpha(t.foreground, "14") : withAlpha(t.foreground, "0d"))
              .font_family(mono)
              .text_size(Math.max(11, fontSize - 1.5))
              .text_color(t.foreground)
              .child(tok.text),
          );
        } else if (tok.type === "color_code") {
          children.push(
            h_flex()
              .id(k)
              .flex_none()
              .mx(1)
              .px(5)
              .py(1)
              .gap(5)
              .items_center()
              .rounded(4)
              .bg(isDark ? withAlpha(t.foreground, "14") : withAlpha(t.foreground, "0d"))
              .font_family(mono)
              .text_size(Math.max(11, fontSize - 1.5))
              .text_color(t.foreground)
              .child(tok.text)
              .child(
                div()
                  .size(10)
                  .flex_none()
                  .rounded(2)
                  .border_1()
                  .border_color(t.border)
                  .bg(tok.color),
              ),
          );
        } else if (tok.type === "math_inline") {
          children.push(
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
              .text_color(t.foreground)
              .tooltip(`LaTeX: ${tok.tex}`)
              .child(tok.formatted),
          );
        } else if (tok.type === "sup" || tok.type === "sub") {
          const isSup = tok.type === "sup";
          const el = div()
            .id(k)
            .flex_none()
            .px(1)
            .when(isSup, (d) => d.mb(5))
            .when(!isSup, (d) => d.mt(4))
            .text_size(Math.max(9.5, fontSize - 3))
            .text_color(tok.href ? t.accent : t.muted)
            .when(Boolean(tok.href), (d) =>
              d
                .cursor_pointer()
                .hover((s) => s.underline())
                .on_click((_e, cx) => this.handleMdLink(tok.href, cx)),
            )
            .child(tok.text);
          children.push(el);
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
              .text_color(t.accent)
              .cursor_pointer()
              .tooltip(tr(`跳转到脚注 [${tok.num}]`, `Jump to footnote [${tok.num}]`))
              .hover((s) => s.bg(withAlpha(t.accent, "32")))
              .on_click(() => this.jumpToAnchor(`fn-${tok.id.toLowerCase()}`))
              .child(`[${tok.num}]`),
          );
        } else if (tok.type === "link") {
          children.push(
            div()
              .id(k)
              .text_size(fontSize)
              .when(Boolean(tok.bold || boldBase), (el) => el.font_semibold())
              .text_color(t.accent)
              .cursor_pointer()
              .tooltip(tok.href)
              .hover((s) => s.underline())
              .on_click((_e, cx) => this.handleMdLink(tok.href, cx))
              .child(tok.text),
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
            const isBadge = st.height <= 44 && st.width <= 340;
            const capW = tok.widthHint ? Math.min(maxImgW, tok.widthHint) : isBadge ? 340 : maxImgW;
            const capH = tok.heightHint ? Math.min(320, tok.heightHint) : isBadge ? 44 : 260;
            const scale = Math.min(1, capW / Math.max(1, st.width), capH / Math.max(1, st.height));
            const w = Math.max(14, Math.round(st.width * scale));
            const h = Math.max(14, Math.round(st.height * scale));
            children.push(
              div()
                .id(k)
                .flex_none()
                .mx(2)
                .cursor_pointer()
                .tooltip(tok.href ? `${tok.alt || tok.href}` : tr("点击放大查看", "Click to zoom"))
                .on_click((_e, cx) => {
                  if (tok.href && isBadge) this.handleMdLink(tok.href, cx);
                  else this.openImageLightbox(st, tok.alt, effSrc);
                })
                .child(image(st.relPath).w(w).h(h).flex_none().rounded(isBadge ? 3 : 6)),
            );
          }
        }
      }

      const row = h_flex()
        .id(`${keyPrefix}-ln-${li}`)
        .w_full()
        .flex_wrap()
        .items_center()
        .gap_y(3)
        .when(alignJustify(align) === "center", (el) => el.justify_center())
        .when(alignJustify(align) === "end", (el) => el.justify_end())
        .children(children);
      return row;
    };

    if (lines.length === 1) return renderLine(lines[0], 0);
    return v_flex()
      .id(keyPrefix)
      .w_full()
      .gap(4)
      .children(lines.map((ln, li) => renderLine(ln, li)));
  }

  renderProseOrRich(rawText, idKey, t, { align = null, fontSize = 13.5, baseColor = null, boldBase = false, maxImgW = 360 } = {}) {
    if (needsRichInlineRenderer(rawText, align, this.parsedMd.footnoteOrder)) {
      return this.renderInlineRich(rawText, idKey, t, { align, fontSize, baseColor, boldBase, maxImgW });
    }
    const processed = preprocessMarkdownInline(rawText, this.parsedMd.refMap);
    let tv = TextView.markdown(`${idKey}-${this.docRev}`, processed)
      .selectable(true)
      .on_link_click((url, cx) => this.handleMdLink(url, cx));
    if (this.findOpen && this.findQuery.trim()) {
      const ranges = findMatchRanges(processed, this.findQuery);
      const hlColor = withAlpha(t.blocked || t.accent, "55");
      for (const [s, e] of ranges) tv = tv.highlight_range(s, e, hlColor);
    }
    return tv;
  }

  // =========================================================================
  // Images & Badge Rows (with Light/Dark <picture> & #gh-*-mode-only support)
  // =========================================================================

  renderImageBlock(b, key, maxImgW, t) {
    const isDark = isDarkColorHex(t.background);
    const effSrc = this.effectiveImageSrc(b, isDark);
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

    const effMaxW = b.widthHint ? Math.min(maxImgW, b.widthHint) : maxImgW;
    const effMaxH = b.heightHint ? Math.min(540, b.heightHint) : 520;
    const scale = Math.min(1, effMaxW / Math.max(1, st.width), effMaxH / Math.max(1, st.height));
    const w = Math.max(24, Math.round(st.width * scale));
    const h = Math.max(18, Math.round(st.height * scale));
    const isTinyBadge = st.height <= 42 && st.width <= 340;
    const just = alignJustify(b.align);

    if (isTinyBadge) {
      return h_flex()
        .id(`md-img-${key}`)
        .w_full()
        .flex_none()
        .my(2)
        .items_center()
        .when(just === "center", (el) => el.justify_center())
        .when(just === "end", (el) => el.justify_end())
        .child(
          div()
            .id(`md-img-open-${key}`)
            .cursor_pointer()
            .tooltip(b.href ? `${b.alt || b.href} (${tr("点击打开链接", "Click to open link")})` : tr("点击放大查看", "Click to zoom"))
            .on_click((_e, cx) => {
              if (b.href) this.handleMdLink(b.href, cx);
              else this.openImageLightbox(st, b.alt, effSrc);
            })
            .child(image(st.relPath).w(w).h(h).flex_none().rounded(3)),
        );
    }

    // Small/medium aligned logo or banner (e.g. centered README logo) renders cleanly without heavy card chrome
    const isLogoLike = Boolean(b.widthHint && b.widthHint <= 320) || (b.align === "center" && st.width <= 360 && st.height <= 260);
    if (isLogoLike) {
      return h_flex()
        .id(`md-img-${key}`)
        .w_full()
        .flex_none()
        .my(4)
        .items_center()
        .when(just === "center", (el) => el.justify_center())
        .when(just === "end", (el) => el.justify_end())
        .child(
          div()
            .id(`md-img-open-${key}`)
            .cursor_pointer()
            .tooltip(b.href ? `${b.alt || b.href}` : tr("点击放大查看原图", "Click to view full size"))
            .hover((s) => s.opacity(0.92))
            .on_click((_e, cx) => {
              if (b.href) this.handleMdLink(b.href, cx);
              else this.openImageLightbox(st, b.alt, effSrc);
            })
            .child(image(st.relPath).w(w).h(h).flex_none().rounded(6)),
        );
    }

    return v_flex()
      .id(`md-img-${key}`)
      .w_full()
      .flex_none()
      .my(6)
      .p(10)
      .gap(6)
      .items_center()
      .rounded(10)
      .border_1()
      .border_color(t.border)
      .bg(t.surface)
      .child(
        div()
          .id(`md-img-open-${key}`)
          .cursor_pointer()
          .tooltip(tr("点击放大查看原图", "Click to view full size"))
          .hover((s) => s.opacity(0.92))
          .on_click(() => this.openImageLightbox(st, b.alt, effSrc))
          .child(image(st.relPath).w(w).h(h).flex_none().rounded(6)),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            div()
              .text_size(11.5)
              .text_color(t.dim)
              .child(`${b.alt ? b.alt + " · " : ""}${st.width}×${st.height}`),
          )
          .when(Boolean(b.href), (el) =>
            el.child(
              div()
                .id(`md-img-href-${key}`)
                .text_size(11)
                .text_color(t.accent)
                .cursor_pointer()
                .hover((s) => s.opacity(0.8))
                .on_click((_e, cx) => this.handleMdLink(b.href, cx))
                .child(tr("打开关联链接 ↗", "Open link ↗")),
            ),
          ),
      );
  }

  renderImageRow(b, key, maxImgW, t) {
    const isDark = isDarkColorHex(t.background);
    const visibleItems = (b.items ?? [])
      .map((it) => ({ it, effSrc: this.effectiveImageSrc(it, isDark) }))
      .filter((x) => Boolean(x.effSrc));
    if (!visibleItems.length) return null;
    const just = alignJustify(b.align);

    return h_flex()
      .id(`md-imgrow-${key}`)
      .w_full()
      .flex_none()
      .flex_wrap()
      .my(4)
      .gap(6)
      .items_center()
      .when(just === "center", (el) => el.justify_center())
      .when(just === "end", (el) => el.justify_end())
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
          const isBadge = st.height <= 44 && st.width <= 340;
          const capW = it.widthHint ? Math.min(maxImgW, it.widthHint) : isBadge ? 340 : Math.floor((maxImgW - 12) / 2);
          const capH = it.heightHint ? Math.min(360, it.heightHint) : isBadge ? 44 : 260;
          const scale = Math.min(1, capW / Math.max(1, st.width), capH / Math.max(1, st.height));
          const w = Math.max(16, Math.round(st.width * scale));
          const h = Math.max(16, Math.round(st.height * scale));
          return div()
            .id(`md-ir-i-${key}-${ii}`)
            .cursor_pointer()
            .tooltip(it.href ? `${it.alt || it.href}` : tr("点击放大查看", "Click to zoom"))
            .hover((s) => s.opacity(0.9))
            .on_click((_e, cx) => {
              if (it.href && isBadge) this.handleMdLink(it.href, cx);
              else this.openImageLightbox(st, it.alt, effSrc);
            })
            .child(image(st.relPath).w(w).h(h).flex_none().rounded(isBadge ? 3 : 6));
        }),
      );
  }

  // =========================================================================
  // Native Mermaid Diagram Renderer (flowchart / sequence / state / pie / class)
  // =========================================================================

  renderMermaidBlock(b, key, t) {
    const parsed = parseMermaidDiagram(b.code);
    const showRaw = !parsed || this.rawToggleSet.has(key);
    const copied = this.copiedKey === key;
    const isDark = isDarkColorHex(t.background);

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
              .child(parsed ? `Mermaid · ${parsed.kind}` : "mermaid"),
          ),
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .when(Boolean(parsed), (el) =>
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

    if (showRaw) {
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
        .child(this.renderCodeLinesBody(b.code, "mermaid", key, t));
    }

    let diagramBody = null;

    if (parsed.kind === "pie") {
      const palette = [t.accent, t.ansi2, t.ansi5, t.blocked, t.ansi6, t.ansi1, t.ansi3];
      diagramBody = v_flex()
        .w_full()
        .p(16)
        .gap(10)
        .when(Boolean(parsed.title), (el) =>
          el.child(div().text_size(13).font_semibold().text_color(t.foreground).child(parsed.title)),
        )
        .children(
          parsed.items.map((it, ii) => {
            const col = palette[ii % palette.length] || t.accent;
            const barW = Math.max(8, Math.round(it.pct * 2.8));
            return h_flex()
              .id(`mmd-pie-${key}-${ii}`)
              .w_full()
              .gap(10)
              .items_center()
              .child(div().size(10).flex_none().rounded(3).bg(col))
              .child(div().w(140).flex_none().truncate().text_size(12).text_color(t.foreground).child(it.label))
              .child(
                h_flex()
                  .flex_1()
                  .h(14)
                  .rounded(4)
                  .bg(t.raised)
                  .overflow_hidden()
                  .child(div().h_full().w(barW).rounded(4).bg(col)),
              )
              .child(
                div()
                  .w(84)
                  .flex_none()
                  .text_right()
                  .text_size(11.5)
                  .text_color(t.muted)
                  .child(`${it.pct.toFixed(1)}% (${it.value})`),
              );
          }),
        );
    } else if (parsed.kind === "sequence") {
      const pMap = new Map(parsed.participants.map((p) => [p.id, p.label]));
      diagramBody = v_flex()
        .w_full()
        .p(14)
        .gap(10)
        .child(
          h_flex()
            .w_full()
            .flex_wrap()
            .gap(8)
            .pb(8)
            .border_b(1)
            .border_color(t.border)
            .children(
              parsed.participants.map((p, pi) =>
                div()
                  .id(`mmd-sp-${key}-${pi}`)
                  .px(10)
                  .py(4)
                  .rounded(6)
                  .border_1()
                  .border_color(withAlpha(t.accent, "66"))
                  .bg(withAlpha(t.accent, isDark ? "18" : "10"))
                  .text_size(12)
                  .font_semibold()
                  .text_color(t.foreground)
                  .child(p.label),
              ),
            ),
        )
        .children(
          parsed.steps.map((st, si) => {
            if (st.type === "note") {
              return h_flex()
                .id(`mmd-ss-${key}-${si}`)
                .px(10)
                .py(5)
                .rounded(6)
                .border_1()
                .border_color(withAlpha(t.blocked, "55"))
                .bg(withAlpha(t.blocked, "14"))
                .gap(6)
                .text_size(11.5)
                .child(div().font_semibold().text_color(t.blocked).child(`Note (${st.target}):`))
                .child(div().text_color(t.foreground).child(st.text));
            }
            if (st.type === "group") {
              return div()
                .id(`mmd-ss-${key}-${si}`)
                .px(8)
                .py(2)
                .rounded(4)
                .bg(t.raised)
                .text_size(11)
                .font_semibold()
                .text_color(t.ansi5 || t.accent)
                .child(st.label);
            }
            return h_flex()
              .id(`mmd-ss-${key}-${si}`)
              .w_full()
              .flex_wrap()
              .px(8)
              .py(5)
              .gap(8)
              .items_center()
              .rounded(6)
              .bg(si % 2 === 1 ? withAlpha(t.raised, "88") : t.surface)
              .text_size(12)
              .child(div().px(7).py(2).rounded(5).bg(t.raised).font_medium().text_color(t.foreground).child(pMap.get(st.from) ?? st.from))
              .child(
                div()
                  .text_size(11.5)
                  .text_color(st.dashed ? t.muted : t.accent)
                  .child(st.dashed ? "╌╌▶" : "━━▶"),
              )
              .child(div().px(7).py(2).rounded(5).bg(t.raised).font_medium().text_color(t.foreground).child(pMap.get(st.to) ?? st.to))
              .when(Boolean(st.label), (el) =>
                el.child(div().flex_1().min_w(0).text_color(t.muted).child(st.label)),
              );
          }),
        );
    } else if (parsed.kind === "class") {
      diagramBody = v_flex()
        .w_full()
        .p(14)
        .gap(12)
        .child(
          h_flex()
            .w_full()
            .flex_wrap()
            .gap(10)
            .items_start()
            .children(
              parsed.classes.map((c, ci) =>
                v_flex()
                  .id(`mmd-cls-${key}-${ci}`)
                  .min_w(160)
                  .rounded(7)
                  .border_1()
                  .border_color(t.border)
                  .bg(t.background)
                  .overflow_hidden()
                  .child(
                    div()
                      .px(10)
                      .py(5)
                      .bg(withAlpha(t.accent, isDark ? "22" : "14"))
                      .border_b(1)
                      .border_color(t.border)
                      .text_size(12)
                      .font_semibold()
                      .text_color(t.foreground)
                      .child(c.name),
                  )
                  .when(c.members.length > 0, (el) =>
                    el.child(
                      v_flex()
                        .p(8)
                        .gap(3)
                        .children(
                          c.members.map((m, mi) =>
                            div().id(`mmd-cm-${key}-${ci}-${mi}`).text_size(11.5).text_color(t.muted).child(m),
                          ),
                        ),
                    ),
                  ),
              ),
            ),
        )
        .when(parsed.relations.length > 0, (el) =>
          el.child(
            v_flex()
              .gap(4)
              .pt(6)
              .border_t(1)
              .border_color(t.border)
              .children(
                parsed.relations.map((r, ri) =>
                  h_flex()
                    .id(`mmd-cr-${key}-${ri}`)
                    .gap(6)
                    .items_center()
                    .text_size(11.5)
                    .child(div().font_medium().text_color(t.foreground).child(r.from))
                    .child(div().text_color(t.accent).child(r.arrow))
                    .child(div().font_medium().text_color(t.foreground).child(r.to))
                    .when(Boolean(r.label), (d) => d.child(div().text_color(t.dim).child(`· ${r.label}`))),
                ),
              ),
          ),
        );
    } else if (parsed.kind === "flowchart") {
      const nodeMap = new Map(parsed.nodes.map((n) => [n.id, n]));
      const horizontal = parsed.direction === "LR" || parsed.direction === "RL";
      const renderNodePill = (node, ni) => {
        const isDecision = node.shape === "diamond" || node.shape === "hexagon";
        const isCircle = node.shape === "circle" || node.shape === "stadium";
        const isDb = node.shape === "cylinder";
        const borderCol = isDecision ? t.blocked : isDb ? t.ansi5 || t.accent : t.accent;
        const bgCol = isDecision
          ? withAlpha(t.blocked, isDark ? "1c" : "14")
          : isDb
            ? withAlpha(t.ansi5 || t.accent, isDark ? "1c" : "12")
            : t.background;
        return h_flex()
          .id(`mmd-nd-${key}-${ni}`)
          .px(10)
          .py(5)
          .gap(5)
          .items_center()
          .rounded(isCircle ? 14 : node.shape === "round" ? 9 : 5)
          .border_1()
          .border_color(withAlpha(borderCol, "88"))
          .bg(bgCol)
          .text_size(12)
          .font_medium()
          .text_color(t.foreground)
          .when(isDecision, (el) => el.child(div().text_size(10).text_color(t.blocked).child("◆")))
          .when(isDb, (el) => el.child(div().text_size(10).text_color(t.ansi5 || t.accent).child("⛁")))
          .child(node.label);
      };

      // Build clean edge-flow rows (works crisply for both TD and LR, preserving every label & branch!)
      diagramBody = v_flex()
        .w_full()
        .p(14)
        .gap(10)
        .child(
          h_flex()
            .w_full()
            .flex_wrap()
            .gap(8)
            .pb(8)
            .border_b(1)
            .border_color(t.border)
            .children(parsed.nodes.map((n, ni) => renderNodePill(n, ni))),
        )
        .when(parsed.edges.length > 0, (el) =>
          el.child(
            v_flex()
              .w_full()
              .gap(5)
              .children(
                parsed.edges.map((e, ei) => {
                  const fromN = nodeMap.get(e.from);
                  const toN = nodeMap.get(e.to);
                  const arrowGlyph = e.style === "dashed" ? "╌╌▶" : e.style === "thick" ? "━━▶" : horizontal ? "──▶" : "──▶";
                  return h_flex()
                    .id(`mmd-ed-${key}-${ei}`)
                    .w_full()
                    .flex_wrap()
                    .px(8)
                    .py(5)
                    .gap(7)
                    .items_center()
                    .rounded(6)
                    .bg(ei % 2 === 1 ? withAlpha(t.raised, "77") : t.surface)
                    .text_size(12)
                    .child(div().px(7).py(2).rounded(5).bg(t.background).border_1().border_color(t.border).text_color(t.foreground).child(fromN?.label ?? e.from))
                    .child(
                      h_flex()
                        .gap(4)
                        .items_center()
                        .child(div().text_size(11).text_color(t.accent).child(arrowGlyph))
                        .when(Boolean(e.label), (d) =>
                          d.child(
                            div()
                              .px(6)
                              .py(1)
                              .rounded(4)
                              .bg(withAlpha(t.accent, "20"))
                              .text_size(11)
                              .text_color(t.accent)
                              .child(e.label),
                          ),
                        ),
                    )
                    .child(div().px(7).py(2).rounded(5).bg(t.background).border_1().border_color(t.border).text_color(t.foreground).child(toN?.label ?? e.to));
                }),
              ),
          ),
        );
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
      .child(diagramBody);
  }

  // =========================================================================
  // Display Math Renderer ($$ ... $$ / ```math)
  // =========================================================================

  renderMathBlock(b, key, t) {
    const showRaw = this.rawToggleSet.has(key);
    const copied = this.copiedKey === key;
    const parsed = parseLatexDisplay(b.tex);
    const font = settings();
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
    const font = settings();
    const fontFamily = font?.font || font?.font_family || "JetBrains Mono";
    const fontSize = Math.max(11, Math.min(15.5, (font?.font_size ?? 14) - 1.2));
    const toMono = (s) => (s ? String(s).replace(/ /g, "\u00A0") : "\u00A0");
    const isDiff = /^(?:diff|patch)$/i.test(String(lang || "").trim());
    const isDark = isDarkColorHex(t.background);

    const colorForRole = (role) => {
      if (role === "keyword") return t.ansi5 || t.accent;
      if (role === "key") return t.ansi4 || t.accent;
      if (role === "string") return t.ansi2;
      if (role === "comment") return t.dim;
      if (role === "number") return t.ansi3;
      return t.foreground;
    };

    const codeLines = String(code ?? "").replace(/\t/g, "    ").split("\n");
    return v_flex()
      .id(`md-code-body-${key}`)
      .w_full()
      .p(12)
      .gap(1)
      .overflow_x_scrollbar()
      .font_family(fontFamily)
      .text_size(fontSize)
      .children(
        codeLines.map((line, lineIdx) => {
          if (!line) {
            return div()
              .id(`md-code-${key}-l-${lineIdx}`)
              .h(fontSize + 5)
              .flex_none()
              .child("\u00A0");
          }
          if (isDiff) {
            const kind = classifyDiffLine(line);
            const rowBg =
              kind === "add"
                ? withAlpha(t.ansi2, isDark ? "22" : "1c")
                : kind === "del"
                  ? withAlpha(t.ansi1, isDark ? "22" : "1c")
                  : kind === "hunk"
                    ? withAlpha(t.ansi4 || t.accent, isDark ? "1c" : "14")
                    : null;
            const rowFg =
              kind === "add"
                ? t.ansi2
                : kind === "del"
                  ? t.ansi1
                  : kind === "hunk"
                    ? t.ansi4 || t.accent
                    : kind === "meta"
                      ? t.dim
                      : t.foreground;
            return div()
              .id(`md-code-${key}-l-${lineIdx}`)
              .w_full()
              .px(6)
              .py(1)
              .rounded(3)
              .flex_none()
              .when(Boolean(rowBg), (el) => el.bg(rowBg))
              .text_color(rowFg)
              .child(toMono(line));
          }
          const tokens = tokenizeMarkdownCode(line, lang);
          return h_flex()
            .id(`md-code-${key}-l-${lineIdx}`)
            .flex_none()
            .items_center()
            .children(
              tokens.map((tok, ti) =>
                div()
                  .id(`md-code-${key}-l-${lineIdx}-t${ti}`)
                  .flex_none()
                  .text_color(colorForRole(tok.role))
                  .child(toMono(tok.text)),
              ),
            );
        }),
      );
  }

  renderCodeBlock(b, key, t) {
    if (/^mermaid$/i.test(String(b.lang || "").trim())) {
      return this.renderMermaidBlock(b, key, t);
    }
    const copied = this.copiedKey === key;
    const font = settings();
    const fontFamily = font?.font || font?.font_family || "JetBrains Mono";
    return v_flex()
      .id(`md-code-${key}`)
      .w_full()
      .flex_none()
      .my(6)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.surface)
      .overflow_hidden()
      .child(
        h_flex()
          .w_full()
          .h(28)
          .px(12)
          .items_center()
          .justify_between()
          .bg(t.raised)
          .border_b(1)
          .border_color(t.border)
          .child(
            div()
              .text_size(11)
              .text_color(t.dim)
              .font_family(fontFamily)
              .child(b.lang || tr("代码", "Code")),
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
      )
      .child(this.renderCodeLinesBody(b.code, b.lang, key, t));
  }

  // =========================================================================
  // GitHub-Style Table Renderer (GFM + HTML <table>, alignment, h-scroll, images)
  // =========================================================================

  renderTableBlock(b, key, maxImgW, t) {
    const colCount = Math.max(b.headers?.length ?? 0, ...(b.rows ?? []).map((r) => r.length));
    if (colCount <= 0) return null;
    const headers = b.headers?.length ? b.headers : [];
    const aligns = b.aligns ?? [];

    // Estimate sensible per-column natural width so wide tables scroll horizontally instead of crushing!
    const colWeights = [];
    for (let ci = 0; ci < colCount; ci++) {
      const hLen = (headers[ci] ?? "").replace(/!\[[^\]]*\]\([^)]+\)|<[^>]+>/g, "IMAGE_CELL").length;
      let maxCell = hLen;
      for (const r of b.rows ?? []) {
        const cLen = (r[ci] ?? "").replace(/!\[[^\]]*\]\([^)]+\)|<[^>]+>/g, "IMAGE_CELL_WIDE").length;
        if (cLen > maxCell) maxCell = cLen;
      }
      colWeights.push(Math.max(10, Math.min(44, maxCell)));
    }
    const naturalTotalW = colWeights.reduce((sum, w) => sum + Math.max(96, Math.min(280, w * 8 + 26)), 0);
    const needHScroll = colCount >= 4 && naturalTotalW > maxImgW;
    const cellImgCap = Math.max(100, Math.floor((needHScroll ? naturalTotalW : maxImgW) / colCount) - 24);

    const makeCell = (content, ci, isHeader, cellKey) => {
      const colAlign = aligns[ci] || "left";
      const cell = v_flex()
        .id(cellKey)
        .flex_grow(colWeights[ci])
        .flex_basis(0)
        .min_w(needHScroll ? Math.max(96, Math.min(260, colWeights[ci] * 7.5 + 24)) : 0)
        .overflow_hidden()
        .px(12)
        .py(7)
        .when(ci > 0, (el) => el.border_l(1).border_color(t.border))
        .when(colAlign === "center", (el) => el.items_center())
        .when(colAlign === "right", (el) => el.items_end())
        .when(isHeader, (el) => el.font_semibold().text_size(12.5).text_color(t.foreground))
        .when(!isHeader, (el) => el.text_size(12.5).text_color(t.foreground))
        .child(
          this.renderProseOrRich(content ?? "", cellKey, t, {
            align: colAlign,
            fontSize: 12.5,
            baseColor: isHeader ? t.foreground : t.foreground,
            boldBase: isHeader,
            maxImgW: cellImgCap,
          }),
        );
      return cell;
    };

    const innerTable = v_flex()
      .w_full()
      .when(needHScroll, (el) => el.min_w(naturalTotalW))
      .when(headers.length > 0, (el) =>
        el.child(
          h_flex()
            .w_full()
            .bg(t.raised)
            .border_b(1)
            .border_color(t.border)
            .children(Array.from({ length: colCount }, (_, ci) => makeCell(headers[ci] ?? "", ci, true, `md-th-${key}-${ci}`))),
        ),
      )
      .children(
        (b.rows ?? []).map((r, ri) =>
          h_flex()
            .id(`md-tr-${key}-${ri}`)
            .w_full()
            .when(ri > 0 || headers.length > 0, (el) => el.border_t(1).border_color(t.border))
            .bg(ri % 2 === 1 ? t.surface : t.background)
            .children(Array.from({ length: colCount }, (_, ci) => makeCell(r[ci] ?? "", ci, false, `md-tc-${key}-${ri}-${ci}`))),
        ),
      );

    return div()
      .id(`md-tbl-${key}`)
      .w_full()
      .flex_none()
      .my(6)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .overflow_hidden()
      .child(
        needHScroll
          ? div().id(`md-tbl-sc-${key}`).w_full().overflow_x_scrollbar().child(innerTable)
          : innerTable,
      );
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

  renderBlockList(blocks, prefix, maxImgW, t, { topLevel = false } = {}) {
    const isDark = isDarkColorHex(t.background);
    const activeHitBlock =
      topLevel && this.findOpen && this.findHits.length > 0 ? this.findHits[this.findIdx]?.blockIndex : -1;
    const hitSet = topLevel && this.findOpen ? new Set(this.findHits.map((h) => h.blockIndex)) : null;

    const out = [];
    for (let idx = 0; idx < (blocks?.length ?? 0); idx++) {
      const b = blocks[idx];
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
        const size = HEADING_SIZES[b.level] ?? 13.5;
        const hColor = b.level === 6 ? t.muted : t.foreground;
        const topPad = b.level === 1 ? 4 : b.level === 2 ? 14 : 10;
        const just = alignJustify(b.align);
        el = h_flex()
          .id(`md-h-${key}`)
          .w_full()
          .flex_none()
          .pt(topPad)
          .pb(hasRule ? 7 : 2)
          .gap(6)
          .items_center()
          .when(just === "center", (d) => d.justify_center())
          .when(just === "end", (d) => d.justify_end())
          .when(hasRule, (d) => d.border_b(1).border_color(t.border))
          .child(
            div()
              .when(just === "start", (d) => d.flex_1().min_w(0))
              .child(
                this.renderInlineRich(b.text, `md-ht-${key}`, t, {
                  align: b.align,
                  fontSize: size,
                  baseColor: hColor,
                  boldBase: true,
                  maxImgW,
                }),
              ),
          )
          .when(Boolean(b.slug) && just === "start", (d) =>
            d.child(
              div()
                .id(`md-hlink-${key}`)
                .flex_none()
                .px(4)
                .py(1)
                .rounded(4)
                .text_size(12)
                .text_color(t.dim)
                .opacity(0.45)
                .cursor_pointer()
                .tooltip(`#${b.slug} (${tr("点击复制锚点", "Click to copy anchor")})`)
                .hover((s) => s.opacity(1).bg(t.hover).text_color(t.accent))
                .on_click((_e, cx) => {
                  cx.write_to_clipboard(`#${b.slug}`);
                  notify({ title: tr("已复制标题锚点", "Copied heading anchor"), body: `#${b.slug}`, level: "info", timeout: 1500 });
                })
                .child("#"),
            ),
          );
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
          .children(this.renderBlockList(b.children, `al-${key}`, Math.max(200, maxImgW - 36), t));
      } else if (b.type === "blockquote") {
        el = v_flex()
          .id(`md-bq-${key}`)
          .w_full()
          .flex_none()
          .my(4)
          .pl(14)
          .pr(8)
          .py(3)
          .gap(6)
          .border_l_4()
          .border_color(t.border)
          .text_color(t.muted)
          .children(this.renderBlockList(b.children, `bq-${key}`, Math.max(200, maxImgW - 28), t));
      } else if (b.type === "details") {
        const isOpen = this.detailsState.has(b.detailId) ? this.detailsState.get(b.detailId) : Boolean(b.open);
        el = v_flex()
          .id(`md-det-${key}`)
          .w_full()
          .flex_none()
          .my(5)
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .bg(t.surface)
          .overflow_hidden()
          .child(
            h_flex()
              .id(`md-det-hd-${key}`)
              .w_full()
              .px(12)
              .py(9)
              .gap(8)
              .items_center()
              .bg(isOpen ? t.raised : t.surface)
              .when(isOpen, (d) => d.border_b(1).border_color(t.border))
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => {
                this.detailsState.set(b.detailId, !isOpen);
                cx.notify();
              })
              .child(
                svg(`mods/plus-viewer/assets/${isOpen ? "chevron-down" : "chevron-right"}.svg`)
                  .size(13)
                  .flex_none()
                  .text_color(t.muted),
              )
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .child(
                    this.renderInlineRich(b.summary || tr("详情", "Details"), `md-dets-${key}`, t, {
                      fontSize: 13,
                      baseColor: t.foreground,
                      boldBase: true,
                      maxImgW: maxImgW - 48,
                    }),
                  ),
              ),
          )
          .when(isOpen, (d) =>
            d.child(
              v_flex()
                .w_full()
                .p(14)
                .gap(8)
                .bg(t.background)
                .children(this.renderBlockList(b.children, `det-${key}`, Math.max(200, maxImgW - 36), t)),
            ),
          );
      } else if (b.type === "code") {
        el = this.renderCodeBlock(b, key, t);
      } else if (b.type === "math") {
        el = this.renderMathBlock(b, key, t);
      } else if (b.type === "table") {
        el = this.renderTableBlock(b, key, maxImgW, t);
      } else if (b.type === "task_list") {
        el = v_flex()
          .id(`md-tasks-${key}`)
          .w_full()
          .flex_none()
          .my(3)
          .gap(5)
          .children(
            (b.items ?? []).map((it, ii) =>
              h_flex()
                .id(`md-task-${key}-${ii}`)
                .w_full()
                .pl(it.indent * 22)
                .gap(8)
                .items_start()
                .child(
                  div()
                    .mt(3)
                    .size(15)
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(4)
                    .border_1()
                    .border_color(it.checked ? t.accent : t.border)
                    .bg(it.checked ? t.accent : t.surface)
                    .when(it.checked, (box) =>
                      box.child(svg("mods/plus-viewer/assets/check.svg").size(10.5).text_color(t.accent_foreground || "#ffffff")),
                    ),
                )
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .child(
                      this.renderProseOrRich(it.text, `md-taskt-${key}-${ii}`, t, {
                        fontSize: 13.5,
                        baseColor: it.checked ? t.muted : t.foreground,
                        maxImgW: maxImgW - 40 - it.indent * 22,
                      }),
                    ),
                ),
            ),
          );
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
                        this.renderProseOrRich(def, `md-ddt-${key}-${ii}-${di}`, t, {
                          fontSize: 13,
                          baseColor: t.muted,
                          maxImgW: maxImgW - 24,
                        }),
                      ),
                  ),
                ),
            ),
          );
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
                    .children(this.renderBlockList(fn.children, `fn-${key}-${fi}`, Math.max(200, maxImgW - 50), t)),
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
                      .on_click(() => this.mdScroll.scroll_to_item(fn.backBlockIndices[0]))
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
          .child(this.renderProseOrRich(b.text, `md-tv-${key}`, t, { align: b.align, maxImgW }));
      }

      if (!el) {
        if (topLevel) out.push(div().id(`md-skip-${key}`).h(0).flex_none());
        continue;
      }
      if (isActiveHit || isAnyHit) {
        el = div()
          .id(`md-hit-${key}`)
          .w_full()
          .flex_none()
          .px(6)
          .py(2)
          .rounded(6)
          .border_l_4()
          .border_color(isActiveHit ? t.accent : withAlpha(t.blocked || t.accent, "66"))
          .bg(isActiveHit ? withAlpha(t.accent, "14") : withAlpha(t.blocked || t.accent, "0c"))
          .child(el);
      }
      out.push(el);
    }
    return out;
  }

  renderMarkdownBlocks(t) {
    const gutter = this.showToc ? 290 : 96;
    const maxImgW = Math.min(860, Math.max(220, this.docWidth - gutter));
    return this.renderBlockList(this.parsedMd.blocks, "top", maxImgW, t, { topLevel: true });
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
    const scale =
      this.imgZoom === "fit"
        ? Math.min(1, availW / Math.max(1, st.width), 620 / Math.max(1, st.height))
        : this.imgZoom;
    const w = Math.max(32, Math.round(st.width * scale));
    const h = Math.max(32, Math.round(st.height * scale));
    const canvasBg = this.imgBg === "dark" ? "#111317" : this.imgBg === "light" ? "#f6f8fa" : t.surface;

    return v_flex()
      .size_full()
      .min_h(0)
      .child(
        h_flex()
          .h(34)
          .flex_none()
          .px(14)
          .gap(8)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .bg(t.chrome)
          .child(div().text_size(11.5).text_color(t.muted).child(`${st.width} × ${st.height} px · ${(st.byteLength / 1024).toFixed(1)} KB`))
          .child(div().flex_1())
          .children(
            [
              ["fit", tr("适应窗口", "Fit")],
              [0.5, "50%"],
              [1, "100%"],
              [1.5, "150%"],
              [2, "200%"],
            ].map(([val, lbl]) =>
              div()
                .id(`iz-${val}`)
                .px(7)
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
              ["surface", tr("跟随主题", "Theme")],
              ["dark", tr("深色底", "Dark")],
              ["light", tr("浅色底", "Light")],
            ].map(([val, lbl]) =>
              div()
                .id(`ibg-${val}`)
                .px(7)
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
          ),
      )
      .child(
        v_flex()
          .id("img-canvas")
          .flex_1()
          .min_h(0)
          .overflow_scrollbar()
          .items_center()
          .justify_center()
          .p(20)
          .bg(canvasBg)
          .child(image(st.relPath).w(w).h(h).flex_none().rounded(6)),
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
    const t = theme();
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
          this.loadTarget(req.root, req.file, req.on ?? null, req.line ?? null, cx);
        }
      }
    }

    const ext = fileExt(this.file);
    const isMd = MD_EXTS.has(ext);
    const isImg = IMG_EXTS.has(ext);
    const font = settings();

    const bumpAt = shared("plus.git.bump") ?? 0;
    if (bumpAt && bumpAt !== this.lastBumpAt) {
      this.lastBumpAt = bumpAt;
      if (this.file) {
        const fullPath = this.absPath();
        this.loadGitInfo(fullPath, this.on, cx);
        if (!this.dirty && !isImg) {
          this.syncDiskContentIfChanged(fullPath, cx);
        }
      }
    }

    const gitInfo = this.gitInfo;
    const badgeLabel = gitInfo?.badgeKey ? gitBadgeText(gitInfo.badgeKey) : null;
    const badgeColor = badgeLabel ? t[gitInfo.colorKey] ?? t.muted : t.muted;

    const compact = this.docWidth < 740;
    const tight = this.docWidth < 580;
    const padX = this.mode === "split" || this.docWidth < 640 ? 18 : 34;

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
        const nextW = sz.width / (font.zoom || 1);
        if (Math.abs(nextW - this.docWidth) > 12) {
          this.docWidth = nextW;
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
          .when(this.dirty && !this.on, (el) =>
            el.child(pillBtn("vw-save", "save", tight ? null : tr("保存 (Ctrl+S)", "Save"), true, (_e, cx) => this.saveFile(cx), tr("保存文件 (Ctrl+S)", "Save file (Ctrl+S)"))),
          )
          .when(isMd, (el) =>
            el
              .child(pillBtn("vw-m-prev", "eye", tight ? null : tr("预览", "Preview"), this.mode === "preview", (_e, cx) => { this.mode = "preview"; cx.notify(); }, tr("GitHub 排版预览", "GitHub Preview")))
              .child(pillBtn("vw-m-split", "columns", tight ? null : tr("分栏", "Split"), this.mode === "split", (_e, cx) => { this.mode = "split"; cx.notify(); }, tr("分栏编辑与预览", "Split")))
              .child(pillBtn("vw-m-edit", "code", tight ? null : tr("源码", "Source"), this.mode === "edit", (_e, cx) => { this.mode = "edit"; cx.notify(); }, tr("源码编辑", "Source")))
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
              .when(this.mode !== "edit" && this.hasDocImages(), (x) =>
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
                    .px(padX)
                    .py(22)
                    .gap(8)
                    .when(this.mode === "preview" && this.docWidth > 1020, (el) =>
                      el.px(Math.min(140, Math.round((this.docWidth - (this.showToc ? 210 : 0) - 920) / 2))),
                    )
                    .children(this.renderMarkdownBlocks(t)),
                )
                .when(this.showToc && this.parsedMd.headings.length > 0 && this.docWidth > 500, (r) =>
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
                              .on_click(() => this.mdScroll.scroll_to_item(h.blockIndex))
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
