import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle } from "gpui-base";
import {
  spaces,
  panes,
  knownAgents,
  pickFolder,
  exec,
  home,
  run,
  theme,
  props,
  closeOverlay,
  shared,
  setShared,
  notify,
  checking,
} from "herdr";
import {
  baseName,
  createSpaceWithNewTab,
  dirName,
  effectiveSpaceFolder,
  execPwsh,
  isWindows,
  joinPath,
  NEW_TAB_ICON,
  setSpaceFolderOverride,
  shortPath,
  toNativePath,
  toSlash,
  withAlpha,
} from "./shared/utils.js";
import { tr } from "./shared/i18n.js";
import { buildInteractiveLaunch } from "./shared/cli-collab.js";

function defaultScanRoots() {
  const h = home();
  if (!h) return [];
  return [toNativePath(joinPath(h, "Desktop/Codes")), toNativePath(h)];
}

export default class PlusSpaceNew extends View {
  init(_props, cx) {
    this.filter = "";
    this.searchInput = InputState.new({
      placeholder: tr("搜索项目名称或路径… (↑/↓ 选择，Enter 打开)", "Search project name or path… (↑/↓ select, Enter open)"),
    });
    this.taskInput = InputState.new({
      placeholder: tr("首条任务指令（可选，留空直接进入 Agent 交互界面）…", "Initial task prompt (optional, leave blank for interactive agent)…"),
    });
    this.searchInput.on("change", (_e, cx) => {
      this.filter = this.searchInput.value();
      this.at = 0;
      cx.notify();
    });
    this.searchInput.on("submit", (_e, cx) => {
      const list = this.filteredItems();
      const item = list[this.at] ?? list[0];
      if (item) this.activateItem(item, false, cx);
    });
    this.taskInput.on("submit", (_e, cx) => {
      const list = this.filteredItems();
      const item = list[this.at] ?? list[0];
      if (item) this.activateItem(item, false, cx);
    });
    this.searchInput.focus();
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.at = 0;
    this.items = [];
    this.agents = (shared("new-menu.agents")?.[""] ?? []).filter((a) => a.installed);
    this.launchKey = shared("plus.spaceNew.launchKey") ?? "new-tab";
    this.loading = true;
    this.picking = false;
    this.error = null;

    if (checking()) {
      this.loading = false;
      return;
    }

    cx.timer.after(180, () => this.searchInput.focus());
    this.scanFolders(cx);
    this.loadAgents(cx);
  }

  loadAgents(cx) {
    cx.spawn(async (cx) => {
      try {
        const list = await knownAgents({});
        this.agents = list.filter((a) => a.installed);
        cx.notify();
      } catch {}
    });
  }

  getScanRoots() {
    const saved = shared("plus.scanRoots");
    return Array.isArray(saved) && saved.length ? saved : defaultScanRoots();
  }

  scanFolders(cx) {
    this.loading = true;
    this.error = null;
    const roots = this.getScanRoots();
    cx.spawn(async (cx) => {
      try {
        let scanned = [];
        if (isWindows()) {
          const rootsLit = roots.map((r) => `'${toNativePath(r).replace(/'/g, "''")}'`).join(",");
          const psScript = [
            "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);",
            `$roots = @(${rootsLit});`,
            "$res = foreach ($r in $roots) {",
            "  if (Test-Path -LiteralPath $r) {",
            "    Get-ChildItem -LiteralPath $r -Directory -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -notmatch '^\\.' -and $_.Name -ne 'node_modules' } | Select-Object -First 80 | ForEach-Object {",
            "      [PSCustomObject]@{ name = $_.Name; path = $_.FullName; git = (Test-Path -LiteralPath (Join-Path $_.FullName '.git')) }",
            "    }",
            "  }",
            "};",
            "@($res) | ConvertTo-Json -Compress",
          ].join(" ");
          const r = await execPwsh(["-NoProfile", "-Command", psScript]);
          if (r.code === 0 && r.stdout.trim()) {
            const parsed = JSON.parse(r.stdout.trim());
            scanned = Array.isArray(parsed) ? parsed : [parsed];
          }
        } else {
          const sh = 'for r in "$@"; do [ -d "$r" ] || continue; for d in "$r"/*/; do [ -d "$d" ] || continue; d=${d%/}; name=${d##*/}; g=0; [ -e "$d/.git" ] && g=1; printf "%s\\t%s\\t%s\\n" "$name" "$d" "$g"; done; done';
          const r = await exec("sh", ["-c", sh, "scan", ...roots]);
          if (r.code === 0) {
            for (const line of r.stdout.split("\n").filter(Boolean)) {
              const [name, p, g] = line.split("\t");
              if (name && p) scanned.push({ name, path: p, git: g === "1" });
            }
          }
        }

        const recent = (shared("plus.recentFolders") ?? []).map((p) => ({
          name: baseName(p),
          path: p,
          git: false,
          recent: true,
        }));

        const merged = [];
        const seen = new Set();
        const addItem = (it) => {
          if (!it?.path) return;
          const k = toSlash(it.path).toLowerCase();
          if (seen.has(k)) {
            const existing = merged.find((x) => toSlash(x.path).toLowerCase() === k);
            if (existing && it.git) existing.git = true;
            return;
          }
          seen.add(k);
          merged.push(it);
        };
        for (const rItem of recent) addItem(rItem);
        for (const sItem of scanned) addItem(sItem);
        this.items = merged;
      } catch (e) {
        this.error = String(e.message ?? e);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });
  }

  recordRecent(folderPath) {
    const clean = toNativePath(folderPath);
    const key = toSlash(clean).toLowerCase();
    const cur = shared("plus.recentFolders") ?? [];
    const next = [clean, ...cur.filter((p) => toSlash(p).toLowerCase() !== key)].slice(0, 12);
    setShared("plus.recentFolders", next);
  }

  filteredItems() {
    const f = this.filter.trim().toLowerCase();
    const openMap = new Map();
    const ps = panes();
    for (const s of spaces()) {
      const eff = effectiveSpaceFolder(s, ps);
      if (eff) openMap.set(toSlash(eff).toLowerCase(), s);
    }
    const list = this.items.map((it) => ({
      ...it,
      openSpace: openMap.get(toSlash(it.path).toLowerCase()) ?? null,
    }));
    if (!f) return list;
    return list.filter(
      (it) =>
        it.name.toLowerCase().includes(f) ||
        it.path.toLowerCase().includes(f) ||
        shortPath(it.path).toLowerCase().includes(f),
    );
  }

  activateItem(item, forceNew = false) {
    const p = props() ?? {};
    const folder = toNativePath(item.path);
    this.recordRecent(folder);

    if (p.mode === "rebind" && p.spaceId) {
      setSpaceFolderOverride(p.spaceId, folder);
      closeOverlay(p.overlay);
      notify({ title: tr("已更新工作区目录", "Workspace folder updated"), body: shortPath(folder), level: "success", timeout: 2500 });
      return;
    }

    if (item.openSpace && !forceNew) {
      closeOverlay(p.overlay);
      run("space.select", { id: item.openSpace.id });
      return;
    }

    const agent =
      this.launchKey !== "new-tab" && this.launchKey !== "terminal"
        ? this.agents.find((a) => a.key === this.launchKey)
        : null;
    const task = agent ? this.taskInput.value().trim() : "";
    const launch = agent ? buildInteractiveLaunch(agent, { role: "interactive", task }) : null;
    const spaceName = item.name || baseName(folder);
    closeOverlay(p.overlay);
    if (launch) {
      run("space.new", {
        folder,
        name: spaceName,
        machine: "",
        argv: launch.argv,
      });
    } else if (this.launchKey === "terminal") {
      run("space.new", {
        folder,
        name: spaceName,
        machine: "",
      });
    } else {
      createSpaceWithNewTab({
        folder,
        name: spaceName,
        machine: null,
      });
    }
  }

  browseFolder(cx) {
    if (this.picking) return;
    this.picking = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const chosen = await pickFolder({
          prompt: props()?.mode === "rebind" ? tr("绑定该目录到工作区", "Bind folder to workspace") : tr("选择文件夹作为工作区", "Choose folder as workspace"),
        });
        if (chosen) {
          this.activateItem({ name: baseName(chosen), path: chosen, openSpace: null }, true);
          return;
        }
      } catch (e) {
        this.error = String(e.message ?? e);
      } finally {
        this.picking = false;
        cx.notify();
      }
    });
  }

  addScanRoot(cx) {
    if (this.picking) return;
    this.picking = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const chosen = await pickFolder({ prompt: tr("添加到扫描父目录", "Add parent folder to scan") });
        if (chosen) {
          const cur = this.getScanRoots();
          const key = toSlash(chosen).toLowerCase();
          if (!cur.some((p) => toSlash(p).toLowerCase() === key)) {
            setShared("plus.scanRoots", [toNativePath(chosen), ...cur]);
          }
          this.scanFolders(cx);
        }
      } catch (e) {
        this.error = String(e.message ?? e);
      } finally {
        this.picking = false;
        cx.notify();
      }
    });
  }

  render() {
    const t = theme();
    const p = props() ?? {};
    const isRebind = p.mode === "rebind";
    const list = this.filteredItems();
    if (this.at >= list.length) this.at = Math.max(0, list.length - 1);
    const targetSpace = isRebind ? spaces().find((s) => s.id === p.spaceId) : null;
    const launchChoices = [
      { key: "new-tab", name: tr("新标签页", "New Tab"), icon: `mods/plus-space-new/assets/${NEW_TAB_ICON}.svg`, tint: true },
      { key: "terminal", name: tr("终端", "Terminal"), icon: "mods/plus-space-new/assets/terminal.svg", tint: true },
      ...this.agents.slice(0, 5),
    ];
    const selectedAgent =
      this.launchKey !== "new-tab" && this.launchKey !== "terminal"
        ? this.agents.find((a) => a.key === this.launchKey)
        : null;

    return v_flex()
      .id("plus-space-new")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .p(18)
      .gap(12)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          closeOverlay(props()?.overlay);
          cx.stop_propagation();
          return;
        }
        if (e.key === "down") {
          this.at = list.length ? (this.at + 1) % list.length : 0;
          this.scroll.scroll_to_item(this.at);
          cx.stop_propagation();
          cx.notify();
        } else if (e.key === "up") {
          this.at = list.length ? (this.at + list.length - 1) % list.length : 0;
          this.scroll.scroll_to_item(this.at);
          cx.stop_propagation();
          cx.notify();
        } else if (e.key === "enter") {
          const item = list[this.at];
          if (item) this.activateItem(item, false);
          cx.stop_propagation();
        }
      })
      .child(
        h_flex()
          .items_center()
          .gap(8)
          .child(svg("mods/plus-space-new/assets/folder-plus.svg").size(16).text_color(t.accent))
          .child(
            div()
              .flex_1()
              .text_size(15.5)
              .font_semibold()
              .child(
                isRebind
                  ? tr(`修改工作区绑定目录 · ${targetSpace?.name ?? ""}`, `Change workspace folder · ${targetSpace?.name ?? ""}`)
                  : tr("打开或新建项目工作区", "Open or create workspace"),
              ),
          )
          .child(
            div()
              .id("sn-esc")
              .px(6)
              .py(2)
              .rounded(5)
              .text_size(11)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => closeOverlay(props()?.overlay))
              .child("Esc"),
          ),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            h_flex()
              .id("sn-browse")
              .h(34)
              .px(12)
              .gap(7)
              .items_center()
              .rounded(8)
              .bg(t.solid)
              .text_color(t.solid_foreground)
              .text_size(12.5)
              .font_medium()
              .cursor_pointer()
              .hover((s) => s.opacity(0.9))
              .on_click((_e, cx) => this.browseFolder(cx))
              .child(svg("mods/plus-space-new/assets/folder-open.svg").size(14))
              .child(this.picking ? tr("等待选择…", "Waiting for selection…") : tr("浏览本地文件夹…", "Browse local folder…")),
          )
          .child(
            h_flex()
              .id("sn-add-root")
              .h(34)
              .px(10)
              .gap(6)
              .items_center()
              .rounded(8)
              .border_1()
              .border_color(t.border)
              .bg(t.raised)
              .text_color(t.muted)
              .text_size(12)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => this.addScanRoot(cx))
              .child(svg("mods/plus-space-new/assets/plus.svg").size(13))
              .child(tr("添加扫描目录", "Add scan folder")),
          )
          .child(div().flex_1())
          .child(
            div()
              .text_size(11)
              .text_color(t.dim)
              .child(tr(`${list.length} 个项目`, `${list.length} ${list.length === 1 ? "project" : "projects"}`)),
          ),
      )
      .child(
        h_flex()
          .h(36)
          .flex_none()
          .px(10)
          .gap(8)
          .items_center()
          .rounded(9)
          .border_1()
          .border_color(t.accent)
          .bg(t.background)
          .child(svg("mods/plus-space-new/assets/search.svg").size(14).text_color(t.dim))
          .child(Input.new(this.searchInput).flex_1().h_full().text_size(12.8).text_color(t.foreground)),
      )
      .when(Boolean(this.error), (el) =>
        el.child(div().px(4).text_size(11.5).text_color(t.ansi1).child(this.error)),
      )
      .child(
        v_flex()
          .id("sn-list")
          .flex_1()
          .min_h(0)
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .bg(t.background)
          .p(6)
          .gap(2)
          .overflow_y_scrollbar()
          .track_scroll(this.scroll)
          .when(this.loading && list.length === 0, (el) =>
            el.child(div().p(12).text_size(12).text_color(t.dim).child(tr("正在扫描项目目录…", "Scanning project folders…"))),
          )
          .when(!this.loading && list.length === 0, (el) =>
            el.child(
              div()
                .p(12)
                .text_size(12)
                .text_color(t.dim)
                .child(
                  tr(
                    "未找到匹配文件夹，请点击左上角「浏览本地文件夹…」直接选择",
                    'No matching folders found. Click "Browse local folder…" above to choose one.',
                  ),
                ),
            ),
          )
          .children(
            list.map((it, idx) => {
              const sel = idx === this.at;
              return h_flex()
                .id(`sn-item-${idx}`)
                .h(36)
                .flex_none()
                .px(10)
                .gap(9)
                .items_center()
                .rounded(7)
                .cursor_pointer()
                .when(sel, (el) => el.bg(t.selected))
                .hover((s) => s.bg(t.hover))
                .on_click(() => this.activateItem(it, false))
                .child(
                  svg(`mods/plus-space-new/assets/${it.git ? "git-branch" : "folder"}.svg`)
                    .size(14)
                    .flex_none()
                    .text_color(it.git ? t.accent : t.muted),
                )
                .child(
                  v_flex()
                    .flex_1()
                    .min_w(0)
                    .gap(1)
                    .child(
                      h_flex()
                        .gap(6)
                        .items_center()
                        .child(div().font_medium().truncate().text_color(t.foreground).child(it.name))
                        .when(it.recent, (el) =>
                          el.child(
                            div()
                              .px(4)
                              .rounded(4)
                              .bg(t.raised)
                              .text_size(10)
                              .text_color(t.dim)
                              .child(tr("最近", "Recent")),
                          ),
                        ),
                    )
                    .child(div().text_size(11).truncate().text_color(t.dim).child(shortPath(dirName(it.path)))),
                )
                .when(Boolean(it.openSpace) && !isRebind, (el) =>
                  el
                    .child(
                      div()
                        .px(6)
                        .py(2)
                        .rounded(5)
                        .bg(withAlpha(t.ansi2, "22"))
                        .text_size(10.5)
                        .text_color(t.ansi2)
                        .child(tr("已打开 · 跳转", "Open · Switch")),
                    )
                    .child(
                      div()
                        .id(`sn-dup-${idx}`)
                        .px(6)
                        .py(2)
                        .rounded(5)
                        .bg(t.raised)
                        .text_size(10.5)
                        .text_color(t.muted)
                        .hover((s) => s.bg(t.hover).text_color(t.foreground))
                        .on_click((_e, cx) => {
                          cx.stop_propagation();
                          this.activateItem(it, true);
                        })
                        .child(tr("+ 副本", "+ Duplicate")),
                    ),
                );
            }),
          ),
      )
      .when(!isRebind, (el) =>
        el
          .child(
            v_flex()
              .gap(8)
              .flex_none()
              .child(
                h_flex()
                  .gap(6)
                  .items_center()
                  .flex_wrap()
                  .child(div().text_size(11.5).text_color(t.dim).child(tr("新建后默认启动：", "Launch on open:")))
                  .children(
                    launchChoices.map((a) => {
                      const active = this.launchKey === a.key;
                      return h_flex()
                        .id(`sn-launch-${a.key}`)
                        .h(26)
                        .px(8)
                        .gap(5)
                        .items_center()
                        .rounded(6)
                        .border_1()
                        .border_color(active ? t.accent : t.border)
                        .bg(active ? withAlpha(t.accent, "22") : t.raised)
                        .text_size(11.5)
                        .text_color(active ? t.foreground : t.muted)
                        .cursor_pointer()
                        .hover((s) => s.bg(t.hover))
                        .on_click((_e, cx) => {
                          this.launchKey = a.key;
                          setShared("plus.spaceNew.launchKey", a.key);
                          cx.notify();
                        })
                        .when(Boolean(a.icon), (x) =>
                          x.child(a.tint ? svg(a.icon).size(12.5).text_color(active ? t.accent : t.muted) : image(a.icon).size(12.5)),
                        )
                        .child(a.name);
                    }),
                  ),
              )
              .when(Boolean(selectedAgent), (box) =>
                box.child(
                  h_flex()
                    .h(32)
                    .px(10)
                    .rounded(7)
                    .border_1()
                    .border_color(t.border)
                    .bg(t.background)
                    .child(Input.new(this.taskInput).flex_1().h_full().text_size(12).text_color(t.foreground)),
                ),
              ),
          ),
      );
  }
}
