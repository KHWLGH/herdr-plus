import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView, ScrollHandle } from "gpui-base";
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
import { clearImageMemCache, parseMarkdownBlocks, resolveRelativeLink, stageImageToAppCache } from "./shared/md-engine.js";
import { tokenizeCodeSyntax } from "./shared/diff-engine.js";
import { tr } from "./shared/i18n.js";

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

const ALERT_STYLES = {
  NOTE: { zh: "说明", en: "Note", colorKey: "ansi4" },
  TIP: { zh: "提示", en: "Tip", colorKey: "ansi2" },
  IMPORTANT: { zh: "重要", en: "Important", colorKey: "ansi5" },
  WARNING: { zh: "警告", en: "Warning", colorKey: "blocked" },
  CAUTION: { zh: "注意", en: "Caution", colorKey: "ansi1" },
};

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
    this.parsedMd = { blocks: [], headings: [] };
    this.stagedImages = {}; // src -> { status, relPath, width, height, error }
    this.standaloneImg = null;
    this.imgZoom = "fit"; // "fit" | 0.5 | 1 | 1.5 | 2
    this.imgBg = "surface"; // "surface" | "dark" | "light"
    this.copiedCodeIdx = -1;
    this.editor = null;
    this.lastReqAt = 0;
    this.gitInfo = null;
    this.gitRoots = new Map();
    this.lastBumpAt = shared("plus.git.bump") ?? 0;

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
    return this.parsedMd.blocks.some((b) => b.type === "image" || b.type === "image_row");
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

  loadTarget(root, file, on, line, cx) {
    this.root = root;
    this.file = file;
    this.on = on ?? null;
    this.loading = true;
    this.error = null;
    this.dirty = false;
    this.stagedImages = {};
    this.standaloneImg = null;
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
        this.editor.on("change", (_e, cx) => {
          const next = this.editor.value();
          this.text = next;
          this.dirty = next !== this.snapshot;
          if (isMd) {
            this.parsedMd = parseMarkdownBlocks(next);
            const gen = ++this.editGen;
            cx.timer.after(280, (cx) => {
              if (this.editGen === gen) {
                this.stageDocImages(cx);
                cx.notify();
              }
            });
          }
          cx.notify();
        });

        if (isMd) {
          this.parsedMd = parseMarkdownBlocks(content);
          this.stageDocImages(cx);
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

  collectDocImageSources() {
    const sources = [];
    const seen = new Set();
    for (const b of this.parsedMd.blocks) {
      if (b.type === "image" && b.src && !seen.has(b.src)) {
        seen.add(b.src);
        sources.push(b.src);
      } else if (b.type === "image_row" && Array.isArray(b.items)) {
        for (const it of b.items) {
          if (it?.src && !seen.has(it.src)) {
            seen.add(it.src);
            sources.push(it.src);
          }
        }
      }
    }
    return sources;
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
    for (const src of this.collectDocImageSources()) {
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
    const cacheKey = JSON.stringify([on ?? null, toSlash(root)]);
    cx.spawn(async (cx) => {
      let gitRoot = this.gitRoots.get(cacheKey);
      if (gitRoot === undefined) {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: root, on }).catch(() => null);
        gitRoot = top?.code === 0 ? toSlash(top.stdout.trim()) : null;
        this.gitRoots.set(cacheKey, gitRoot);
      }
      if (!gitRoot || this.absPath() !== fullPath) return;
      const normFull = toSlash(fullPath);
      const gLow = gitRoot.toLowerCase();
      if (!normFull.toLowerCase().startsWith(gLow + "/")) return;
      const repoRel = normFull.slice(gitRoot.length + 1);

      const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
      const [stRes, logRes] = await Promise.all([
        exec("git", [...READ, "status", "--porcelain=v1", "-z", "--no-renames", "--ignored=matching", "--", repoRel], {
          cwd: gitRoot,
          on,
        }).catch(() => null),
        exec("git", ["--no-optional-locks", "log", "-n", "1", "--format=%H%x09%h%x09%cr%x09%an%x09%s", "--", repoRel], {
          cwd: gitRoot,
          on,
        }).catch(() => null),
      ]);
      if (this.absPath() !== fullPath) return;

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
    } else if (resolved.kind === "file") {
      this.loadTarget(this.root, resolved.path, this.on, null, cx);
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

  renderImageBlock(b, idx, maxImgW, t) {
    const st = this.stagedImages[b.src];
    if (!st || st.status === "loading") {
      return h_flex()
        .id(`md-img-load-${idx}`)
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
        .child(`${tr("正在加载图片", "Loading image")}: ${b.alt || b.src}`);
    }
    if (st.status === "error") {
      const isWeb = /^https?:\/\//i.test(b.src);
      return h_flex()
        .id(`md-img-err-${idx}`)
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
            .child(`${tr("图片加载失败", "Image failed to load")} (${b.src}): ${st.error}`),
        )
        .child(
          div()
            .id(`md-img-retry-${idx}`)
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
            .on_click((_e, cx) => this.retryImage(b.src, cx))
            .child(tr("重试", "Retry")),
        )
        .when(isWeb, (el) =>
          el.child(
            div()
              .id(`md-img-web-${idx}`)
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
              .on_click((_e, cx) => cx.open_url(b.src))
              .child(tr("打开链接", "Open URL")),
          ),
        );
    }

    const effMaxW = b.widthHint ? Math.min(maxImgW, b.widthHint) : maxImgW;
    const effMaxH = b.heightHint ? Math.min(540, b.heightHint) : 520;
    const scale = Math.min(1, effMaxW / Math.max(1, st.width), effMaxH / Math.max(1, st.height));
    const w = Math.max(24, Math.round(st.width * scale));
    const h = Math.max(18, Math.round(st.height * scale));
    const isTinyBadge = st.height <= 40 && st.width <= 320;

    if (isTinyBadge) {
      return h_flex()
        .id(`md-img-${idx}`)
        .w_full()
        .flex_none()
        .my(2)
        .items_center()
        .child(
          div()
            .id(`md-img-open-${idx}`)
            .cursor_pointer()
            .tooltip(b.href ? `${b.alt || b.href} (${tr("点击打开链接", "Click to open link")})` : tr("点击放大查看", "Click to zoom"))
            .on_click((_e, cx) => {
              if (b.href) this.handleMdLink(b.href, cx);
              else this.openImageLightbox(st, b.alt, b.src);
            })
            .child(image(st.relPath).w(w).h(h).flex_none().rounded(3)),
        );
    }

    return v_flex()
      .id(`md-img-${idx}`)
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
          .id(`md-img-open-${idx}`)
          .cursor_pointer()
          .tooltip(tr("点击放大查看原图", "Click to view full size"))
          .hover((s) => s.opacity(0.92))
          .on_click(() => this.openImageLightbox(st, b.alt, b.src))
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
                .id(`md-img-href-${idx}`)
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

  renderImageRow(b, idx, maxImgW, t) {
    return h_flex()
      .id(`md-imgrow-${idx}`)
      .w_full()
      .flex_none()
      .flex_wrap()
      .my(4)
      .gap(8)
      .items_center()
      .children(
        b.items.map((it, ii) => {
          const st = this.stagedImages[it.src];
          if (!st || st.status === "loading") {
            return h_flex()
              .id(`md-ir-l-${idx}-${ii}`)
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
              .id(`md-ir-e-${idx}-${ii}`)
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
              .on_click((_e, cx) => this.retryImage(it.src, cx))
              .child(`↻ ${it.alt || baseName(it.src)}`);
          }
          const isBadge = st.height <= 44 && st.width <= 320;
          const capW = it.widthHint ? Math.min(maxImgW, it.widthHint) : isBadge ? 320 : Math.floor((maxImgW - 12) / 2);
          const capH = it.heightHint ? Math.min(360, it.heightHint) : isBadge ? 44 : 260;
          const scale = Math.min(1, capW / Math.max(1, st.width), capH / Math.max(1, st.height));
          const w = Math.max(16, Math.round(st.width * scale));
          const h = Math.max(16, Math.round(st.height * scale));
          return div()
            .id(`md-ir-i-${idx}-${ii}`)
            .cursor_pointer()
            .tooltip(it.href ? `${it.alt || it.href}` : tr("点击放大查看", "Click to zoom"))
            .hover((s) => s.opacity(0.9))
            .on_click((_e, cx) => {
              if (it.href && isBadge) this.handleMdLink(it.href, cx);
              else this.openImageLightbox(st, it.alt, it.src);
            })
            .child(image(st.relPath).w(w).h(h).flex_none().rounded(isBadge ? 3 : 6));
        }),
      );
  }

  renderMarkdownBlocks(t) {
    const maxImgW = Math.min(760, Math.max(220, this.docWidth - (this.showToc ? 290 : 80)));

    return this.parsedMd.blocks.map((b, idx) => {
      if (b.type === "frontmatter") {
        return h_flex()
          .id(`md-fm-${idx}`)
          .w_full()
          .flex_none()
          .flex_wrap()
          .gap(8)
          .px(12)
          .py(8)
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .bg(t.surface)
          .children(
            b.entries.map(([k, v], ei) =>
              h_flex()
                .id(`md-fm-${idx}-${ei}`)
                .gap(4)
                .items_center()
                .px(7)
                .py(2)
                .rounded(5)
                .bg(t.raised)
                .text_size(11.5)
                .child(div().text_color(t.dim).child(`${k}:`))
                .child(div().text_color(t.foreground).child(v)),
            ),
          );
      }

      if (b.type === "hr") {
        return div().id(`md-hr-${idx}`).my(8).h(1).w_full().flex_none().bg(t.border);
      }

      if (b.type === "heading") {
        const hasRule = b.level <= 2;
        const hashes = "#".repeat(Math.min(6, Math.max(1, b.level)));
        return div()
          .id(`md-h-${idx}`)
          .w_full()
          .flex_none()
          .pt(b.level === 1 ? 4 : 10)
          .pb(hasRule ? 6 : 2)
          .when(hasRule, (el) => el.border_b(1).border_color(t.border))
          .child(
            TextView.markdown(`md-htv-${idx}-${this.docRev}`, `${hashes} ${b.text}`)
              .selectable(true)
              .on_link_click((url, cx) => this.handleMdLink(url, cx)),
          );
      }

      if (b.type === "alert") {
        const style = ALERT_STYLES[b.alertType] ?? ALERT_STYLES.NOTE;
        const accent = t[style.colorKey] ?? t.accent;
        return v_flex()
          .id(`md-al-${idx}`)
          .w_full()
          .flex_none()
          .my(4)
          .p(12)
          .gap(6)
          .border_l_4()
          .border_color(accent)
          .rounded_r(8)
          .bg(withAlpha(accent, "14"))
          .child(div().text_size(12).font_semibold().text_color(accent).child(tr(style.zh, style.en)))
          .child(
            TextView.markdown(`md-al-tv-${idx}-${this.docRev}`, b.body)
              .selectable(true)
              .on_link_click((url, cx) => this.handleMdLink(url, cx)),
          );
      }

      if (b.type === "code") {
        const copied = this.copiedCodeIdx === idx;
        const font = settings();
        const fontFamily = font?.font || font?.font_family || "JetBrains Mono";
        const fontSize = Math.max(11, Math.min(16, (font?.font_size ?? 14) - 1));
        const toMono = (s) => (s ? String(s).replace(/ /g, "\u00A0") : "\u00A0");
        const colorForRole = (role) => {
          if (role === "keyword") return t.ansi5 || t.accent;
          if (role === "string") return t.ansi2;
          if (role === "comment") return t.dim;
          if (role === "number") return t.ansi3;
          return t.foreground;
        };
        const codeLines = b.code.replace(/\t/g, "    ").split("\n");
        return v_flex()
          .id(`md-code-${idx}`)
          .w_full()
          .flex_none()
          .my(6)
          .rounded(6)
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
                  .id(`md-copy-${idx}`)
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
                    this.copiedCodeIdx = idx;
                    cx.notify();
                  })
                  .child(svg(`mods/plus-viewer/assets/${copied ? "check" : "copy"}.svg`).size(11))
                  .child(copied ? tr("已复制", "Copied") : tr("复制", "Copy")),
              ),
          )
          .child(
            v_flex()
              .id(`md-code-body-${idx}`)
              .w_full()
              .p(12)
              .gap(2)
              .overflow_x_scrollbar()
              .font_family(fontFamily)
              .text_size(fontSize)
              .children(
                codeLines.map((line, lineIdx) => {
                  if (!line) {
                    return div()
                      .id(`md-code-${idx}-l-${lineIdx}`)
                      .h(fontSize + 5)
                      .flex_none()
                      .child("\u00A0");
                  }
                  const tokens = tokenizeCodeSyntax(line);
                  return h_flex()
                    .id(`md-code-${idx}-l-${lineIdx}`)
                    .flex_none()
                    .items_center()
                    .children(
                      tokens.map((tok) =>
                        div()
                          .flex_none()
                          .text_color(colorForRole(tok.role))
                          .child(toMono(tok.text)),
                      ),
                    );
                }),
              ),
          );
      }

      if (b.type === "table") {
        const colWeights = b.headers.map((h, ci) =>
          Math.max(8, Math.min(48, Math.max(h.length, ...b.rows.map((r) => (r[ci] ?? "").length)))),
        );
        return v_flex()
          .id(`md-tbl-${idx}`)
          .w_full()
          .flex_none()
          .my(6)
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
                b.headers.map((h, ci) =>
                  div()
                    .flex_grow(colWeights[ci])
                    .flex_basis(0)
                    .min_w(0)
                    .overflow_hidden()
                    .px(12)
                    .py(8)
                    .when(ci > 0, (el) => el.border_l(1).border_color(t.border))
                    .font_semibold()
                    .text_size(12.5)
                    .text_color(t.foreground)
                    .child(
                      TextView.markdown(`md-th-${idx}-${ci}-${this.docRev}`, h)
                        .selectable(true)
                        .on_link_click((url, cx) => this.handleMdLink(url, cx)),
                    ),
                ),
              ),
          )
          .children(
            b.rows.map((r, ri) =>
              h_flex()
                .w_full()
                .border_t(1)
                .border_color(t.border)
                .bg(ri % 2 === 1 ? t.surface : t.background)
                .children(
                  b.headers.map((_, ci) =>
                    div()
                      .flex_grow(colWeights[ci])
                      .flex_basis(0)
                      .min_w(0)
                      .overflow_hidden()
                      .px(12)
                      .py(8)
                      .when(ci > 0, (el) => el.border_l(1).border_color(t.border))
                      .text_size(12.2)
                      .text_color(t.muted)
                      .child(
                        TextView.markdown(`md-tc-${idx}-${ri}-${ci}-${this.docRev}`, r[ci] ?? "")
                          .selectable(true)
                          .on_link_click((url, cx) => this.handleMdLink(url, cx)),
                      ),
                  ),
                ),
            ),
          );
      }

      if (b.type === "image") {
        return this.renderImageBlock(b, idx, maxImgW, t);
      }

      if (b.type === "image_row") {
        return this.renderImageRow(b, idx, maxImgW, t);
      }

      return div()
        .id(`md-prose-${idx}`)
        .w_full()
        .flex_none()
        .child(
          TextView.markdown(`md-tv-${idx}-${this.docRev}`, b.text)
            .selectable(true)
            .on_link_click((url, cx) => this.handleMdLink(url, cx)),
        );
    });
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
              .child(pillBtn("vw-m-prev", "eye", tight ? null : tr("预览", "Preview"), this.mode === "preview", (_e, cx) => { this.mode = "preview"; cx.notify(); }, tr("预览", "Preview")))
              .child(pillBtn("vw-m-split", "columns", tight ? null : tr("分栏", "Split"), this.mode === "split", (_e, cx) => { this.mode = "split"; cx.notify(); }, tr("分栏", "Split")))
              .child(pillBtn("vw-m-edit", "code", tight ? null : tr("源码", "Source"), this.mode === "edit", (_e, cx) => { this.mode = "edit"; cx.notify(); }, tr("源码", "Source")))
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
                    .px(28)
                    .py(20)
                    .gap(10)
                    .children(this.renderMarkdownBlocks(t)),
                )
                .when(this.showToc && this.parsedMd.headings.length > 0 && this.docWidth > 500, (r) =>
                  r.child(
                    v_flex()
                      .id("md-toc")
                      .w(190)
                      .h_full()
                      .flex_none()
                      .border_l(1)
                      .border_color(t.border)
                      .bg(t.chrome)
                      .p(12)
                      .gap(4)
                      .overflow_y_scrollbar()
                      .child(div().pb(6).text_size(11).font_semibold().text_color(t.dim).child(tr("文档大纲", "Outline")))
                      .children(
                        this.parsedMd.headings
                          .filter((h) => h.level <= 3)
                          .map((h, hi) =>
                            div()
                              .id(`toc-${hi}`)
                              .pl((h.level - 1) * 10 + 6)
                              .pr(6)
                              .py(4)
                              .rounded(5)
                              .text_size(h.level === 1 ? 12.5 : 12)
                              .when(h.level === 1, (d) => d.font_medium())
                              .text_color(t.muted)
                              .truncate()
                              .cursor_pointer()
                              .hover((s) => s.bg(t.hover).text_color(t.foreground))
                              .on_click(() => this.mdScroll.scroll_to_item(h.blockIndex))
                              .child(h.text.replace(/`/g, "")),
                          ),
                      ),
                  ),
                ),
            ),
        ),
      );
  }
}
