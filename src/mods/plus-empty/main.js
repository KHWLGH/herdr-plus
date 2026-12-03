import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  spaces,
  panes,
  knownAgents,
  run,
  openOverlay,
  theme,
  props,
  shared,
  setShared,
  notify,
  nextCommand,
  checking,
} from "herdr";
import {
  closeWorkspaceExplicitly,
  effectiveSpaceFolder,
  openDiffTab,
  openInExplorer,
  shortPath,
  withAlpha,
} from "./shared/utils.js";
import { tr } from "./shared/i18n.js";
import { agentDef, buildResumeArgv, listAllSessions } from "./shared/session-client.js";
import {
  buildInteractiveLaunch,
  findInstalledAgent,
  getCollabRoles,
  launchPlannerTab,
  setCollabRoles,
  syncHcTemplates,
} from "./shared/cli-collab.js";

const I = (name) => `mods/plus-empty/assets/${name}.svg`;
const KNOWN_CACHE_KEY = "new-menu.agents";
const MARK = {
  ansi6: "#22a99a",
  ansi3: "#e3814f",
  ansi4: "#5b8def",
  ansi5: "#8b7cf6",
  ansi2: "#3fae6a",
  ansi1: "#d9649a",
};
const EMOJI =
  /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\uFE0F|\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

function spaceAvatar(name) {
  return EMOJI.exec(name ?? "")?.[0] ?? ([...(name ?? "")][0]?.toUpperCase() ?? "?");
}

function relativeTime(ms) {
  if (!ms) return "";
  const diff = Math.max(0, Date.now() - ms);
  const min = Math.floor(diff / 60000);
  if (min < 1) return tr("刚刚", "just now");
  if (min < 60) return tr(`${min}分前`, `${min}m ago`);
  const hr = Math.floor(min / 60);
  if (hr < 24) return tr(`${hr}小时前`, `${hr}h ago`);
  const day = Math.floor(hr / 24);
  return tr(`${day}天前`, `${day}d ago`);
}

function cliIcon(ag, size, color) {
  if (!ag?.icon) return svg(I("terminal")).size(size).flex_none().text_color(color);
  return ag.tint
    ? svg(ag.icon).size(size).flex_none().text_color(color)
    : image(ag.icon).size(size).flex_none();
}

export default class PlusEmpty extends View {
  init(_props, cx) {
    const p = props() ?? {};
    const machine = p.machine ?? spaces().find((s) => s.active)?.machine ?? null;
    const where = machine ?? "";

    this.mode = shared("plus.empty.launchMode") === "collab" ? "collab" : "single";
    this.launchKey = shared("plus.defaultSpaceAgent") ?? "terminal";
    this.agents = (shared(KNOWN_CACHE_KEY)?.[where] ?? []).filter((a) => a.installed);
    this.loadedMachine = null;
    this.loadingAgents = this.agents.length === 0;
    this.recentSessions = [];
    this.sessionsLoadedKey = "";
    this.pickingRole = null; // "planner" | "executor" | "explorer" | null
    this.launching = false;
    this.inputFocused = false;

    this.taskInput = InputState.new({
      placeholder: tr(
        "输入首条任务指令（可选），按 Enter 直接启动…",
        "Initial task prompt (optional), press Enter to launch…",
      ),
    });
    this.taskInput.on("focus", (_e, cx) => {
      this.inputFocused = true;
      cx.notify();
    });
    this.taskInput.on("blur", (_e, cx) => {
      this.inputFocused = false;
      cx.notify();
    });
    this.taskInput.on("submit", (_e, cx) => {
      this.launchCurrent(cx);
    });

    this.handle = cx.focus_handle();
    if (checking()) {
      this.loadingAgents = false;
      return;
    }

    this.ensureAgentsLoaded(machine, cx);
    const space = this.resolveSpace();
    const folder = this.resolveFolder(space);
    if (folder) this.ensureRecentSessions(folder, machine, cx);

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") this.handle.focus();
        cx.notify();
      }
    });
  }

  resolveSpace() {
    const p = props() ?? {};
    const sp = spaces();
    if (p.spaceId) {
      const byId = sp.find((s) => s.id === p.spaceId);
      if (byId) return byId;
    }
    return sp.find((s) => s.active) ?? sp[0] ?? null;
  }

  resolveFolder(space) {
    const p = props() ?? {};
    return effectiveSpaceFolder(space, panes()) || p.folder || "";
  }

  ensureAgentsLoaded(machine, cx) {
    const key = machine ?? "";
    if (this.loadedMachine === key && this.agents.length > 0) return;
    this.loadedMachine = key;
    this.loadingAgents = true;
    cx.spawn(async (cx) => {
      try {
        const list = await knownAgents({ on: machine });
        setShared(KNOWN_CACHE_KEY, { ...(shared(KNOWN_CACHE_KEY) ?? {}), [key]: list });
        this.agents = list.filter((a) => a.installed);
      } catch {
        // keep cached list
      } finally {
        this.loadingAgents = false;
        cx.notify();
      }
    });
  }

  ensureRecentSessions(folder, machine, cx) {
    if (!folder) return;
    const key = `${machine ?? ""}::${folder.toLowerCase()}`;
    if (this.sessionsLoadedKey === key) return;
    this.sessionsLoadedKey = key;
    cx.spawn(async (cx) => {
      try {
        const res = await listAllSessions({ cwd: folder, limit: 3, on: machine });
        this.recentSessions = (res?.sessions ?? []).slice(0, 3);
      } catch {
        this.recentSessions = [];
      }
      cx.notify();
    });
  }

  launchSingle(keyOverride = null) {
    const space = this.resolveSpace();
    if (!space) return;
    const folder = this.resolveFolder(space);
    const chosenKey = keyOverride ?? this.launchKey;
    const task = this.taskInput.value().trim();

    if (chosenKey === "terminal") {
      run("tab.new", { space: space.id, ...(folder ? { folder } : {}) });
      return;
    }

    const ag = findInstalledAgent(this.agents, chosenKey);
    if (!ag) {
      run("tab.new", { space: space.id, ...(folder ? { folder } : {}) });
      return;
    }
    const { argv } = buildInteractiveLaunch(ag, { role: "executor", task });
    run("tab.new", {
      name: ag.name,
      space: space.id,
      ...(folder ? { folder } : {}),
      argv,
    });
  }

  launchCollab(cx) {
    if (this.launching) return;
    const space = this.resolveSpace();
    if (!space) return;
    const folder = this.resolveFolder(space);
    const machine = space.machine ?? null;
    const userTask = this.taskInput.value().trim();
    this.launching = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await launchPlannerTab({
          spaceId: space.id,
          folder,
          machine,
          userTask,
          installedAgents: this.agents,
        });
      } finally {
        this.launching = false;
        cx.notify();
      }
    });
  }

  launchCurrent(cx) {
    if (this.mode === "collab") {
      this.launchCollab(cx);
    } else {
      this.launchSingle();
    }
  }

  pickRoleCli(role, cliKey, cx) {
    const space = this.resolveSpace();
    const machine = space?.machine ?? null;
    setCollabRoles({ [role]: cliKey });
    this.pickingRole = null;
    cx.notify();
    if (role === "executor" || role === "explorer") {
      cx.spawn(async (cx) => {
        try {
          await syncHcTemplates({ installedAgents: this.agents, on: machine });
        } catch (e) {
          notify({
            title: tr("更新 hc 模板失败", "Failed to update hc template"),
            body: String(e?.message ?? e),
            level: "warning",
          });
        }
        cx.notify();
      });
    }
  }

  resumeRecent(s) {
    const space = this.resolveSpace();
    if (!space || !s) return;
    const folder = s.cwd || this.resolveFolder(space);
    const argv = buildResumeArgv(s);
    const title = (s.title || agentDef(s.agent).name || "Session").slice(0, 32);
    run("tab.new", {
      name: title,
      space: space.id,
      ...(folder ? { folder } : {}),
      argv,
    });
  }

  openPanel(childId) {
    run("layout.select", { stack: "panel-body", child: childId });
    run("layout.show", { id: "panel" });
  }

  renderRoleSelector(t, roles) {
    const roleChip = (role, labelText, selectedKey, allowOff = false) => {
      const ag = selectedKey ? findInstalledAgent(this.agents, selectedKey) : null;
      const open = this.pickingRole === role;
      const display = ag ? ag.name : allowOff && !selectedKey ? tr("关闭", "Off") : selectedKey || "—";
      return h_flex()
        .id(`pe-role-${role}`)
        .h(30)
        .px(10)
        .gap(6)
        .items_center()
        .rounded(7)
        .border_1()
        .border_color(open ? t.accent : t.border)
        .bg(open ? withAlpha(t.accent, "1f") : t.raised)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          this.pickingRole = open ? null : role;
          cx.notify();
        })
        .child(div().text_size(11).text_color(t.dim).child(labelText))
        .when(Boolean(ag), (el) => el.child(cliIcon(ag, 13, t.foreground)))
        .child(
          div()
            .text_size(12)
            .font_medium()
            .text_color(ag ? t.foreground : t.dim)
            .child(display),
        )
        .child(svg(I(open ? "chevron-down" : "chevron-right")).size(11).text_color(t.dim));
    };

    const pickerList = this.pickingRole
      ? h_flex()
          .gap(6)
          .flex_wrap()
          .p(8)
          .rounded(8)
          .border_1()
          .border_color(withAlpha(t.accent, "44"))
          .bg(t.surface)
          .when(this.pickingRole === "explorer", (el) => {
            const isOff = !roles.explorer;
            return el.child(
              h_flex()
                .id("pe-pick-off")
                .h(26)
                .px(9)
                .gap(5)
                .items_center()
                .rounded(6)
                .border_1()
                .border_color(isOff ? t.accent : t.border)
                .bg(isOff ? withAlpha(t.accent, "22") : t.raised)
                .text_size(11.5)
                .text_color(isOff ? t.foreground : t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => this.pickRoleCli("explorer", null, cx))
                .child(tr("关闭（不启用浏览者）", "Off (Disable Explorer)")),
            );
          })
          .children(
            this.agents.map((a) => {
              const cur = roles[this.pickingRole];
              const active = cur && findInstalledAgent([a], cur);
              return h_flex()
                .id(`pe-pick-${this.pickingRole}-${a.key}`)
                .h(26)
                .px(9)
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
                .on_click((_e, cx) => this.pickRoleCli(this.pickingRole, a.key, cx))
                .child(cliIcon(a, 12.5, active ? t.accent : t.muted))
                .child(a.name);
            }),
          )
      : null;

    return v_flex()
      .gap(8)
      .child(
        h_flex()
          .gap(8)
          .flex_wrap()
          .items_center()
          .child(roleChip("planner", tr("规划者", "Planner"), roles.planner, false))
          .child(div().text_size(12).text_color(t.dim).child("→"))
          .child(roleChip("executor", tr("执行者", "Executor"), roles.executor, false))
          .child(roleChip("explorer", tr("浏览者(可选)", "Explorer (Opt)"), roles.explorer, true)),
      )
      .when(Boolean(pickerList), (el) => el.child(pickerList))
      .child(
        div()
          .text_size(11.5)
          .text_color(t.dim)
          .child(
            tr(
              "按 CLI 角色绑定（不写死模型），启动规划者时自动同步 hc 执行者模板并注入调度指令。",
              "CLI-bound roles (no hardcoded models). Launching Planner syncs hc templates automatically.",
            ),
          ),
      );
  }

  render() {
    const t = theme();
    const space = this.resolveSpace();
    const folder = this.resolveFolder(space);
    const machine = space?.machine ?? null;
    const colors = shared("space.colors") ?? {};
    const colorKey = (space && colors[space.id]) || "ansi6";
    const fill = colorKey.startsWith("#") ? colorKey : (MARK[colorKey] ?? t[colorKey] ?? t.accent);
    const roles = getCollabRoles(this.agents);

    const singleChoices = [
      { key: "terminal", name: tr("终端", "Terminal"), icon: I("terminal"), tint: true },
      ...this.agents.slice(0, 8),
    ];
    const selectedSingleAgent =
      this.launchKey !== "terminal" ? findInstalledAgent(this.agents, this.launchKey) : null;

    const quickCard = (id, iconName, titleText, subText, onClick) =>
      h_flex()
        .id(id)
        .flex_1()
        .min_w(130)
        .p(10)
        .gap(9)
        .items_center()
        .rounded(9)
        .border_1()
        .border_color(t.border)
        .bg(t.surface)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).border_color(t.input))
        .on_click(onClick)
        .child(
          h_flex()
            .size(28)
            .flex_none()
            .rounded(7)
            .bg(t.raised)
            .items_center()
            .justify_center()
            .child(svg(I(iconName)).size(14).text_color(t.accent)),
        )
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .gap(1)
            .child(div().text_size(12.5).font_medium().truncate().text_color(t.foreground).child(titleText))
            .child(div().text_size(11).truncate().text_color(t.dim).child(subText)),
        );

    return v_flex()
      .id("plus-empty-root")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .on_key_down((e, cx) => {
        if (this.inputFocused) return;
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        if (/^[1-9]$/.test(e.key)) {
          const idx = Number(e.key) - 1;
          const ag = this.agents[idx];
          if (ag) {
            this.launchSingle(ag.key);
            cx.stop_propagation();
          }
        }
      })
      // Top Workspace Header Strip
      .child(
        h_flex()
          .flex_none()
          .px(20)
          .py(12)
          .gap(10)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .bg(t.surface)
          .child(
            h_flex()
              .size(28)
              .flex_none()
              .rounded(7)
              .bg(fill)
              .items_center()
              .justify_center()
              .text_size(13)
              .font_bold()
              .text_color("#ffffff")
              .child(spaceAvatar(space?.name || "W")),
          )
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(2)
              .child(
                h_flex()
                  .gap(8)
                  .items_center()
                  .child(
                    div()
                      .id("pe-rename-space")
                      .text_size(15)
                      .font_semibold()
                      .truncate()
                      .cursor_pointer()
                      .tooltip(tr("点击重命名工作区", "Click to rename workspace"))
                      .hover((s) => s.text_color(t.accent))
                      .on_click(() => space && run("space.rename", { id: space.id }))
                      .child(space?.name || tr("工作区", "Workspace")),
                  )
                  .when(Boolean(machine), (el) =>
                    el.child(
                      h_flex()
                        .px(6)
                        .h(18)
                        .gap(4)
                        .items_center()
                        .rounded(5)
                        .bg(t.raised)
                        .text_size(10.5)
                        .text_color(t.muted)
                        .child(svg(I("server")).size(10.5))
                        .child(machine),
                    ),
                  )
                  .when(Boolean(space?.branch), (el) =>
                    el.child(
                      h_flex()
                        .px(6)
                        .h(18)
                        .gap(4)
                        .items_center()
                        .rounded(5)
                        .bg(withAlpha(t.accent, "1c"))
                        .text_size(10.5)
                        .text_color(t.accent)
                        .child(svg(I("git-branch")).size(10.5))
                        .child(space.branch),
                    ),
                  ),
              )
              .child(
                h_flex()
                  .gap(8)
                  .items_center()
                  .child(
                    div()
                      .id("pe-folder-path")
                      .text_size(11.5)
                      .text_color(t.dim)
                      .truncate()
                      .cursor_pointer()
                      .tooltip(folder || tr("未绑定目录", "No folder bound"))
                      .hover((s) => s.text_color(t.foreground))
                      .on_click(() => {
                        if (folder && !machine) openInExplorer(folder, null);
                      })
                      .child(folder ? shortPath(folder) : tr("未绑定目录", "No folder bound")),
                  )
                  .when(Boolean(space) && !machine, (el) =>
                    el.child(
                      div()
                        .id("pe-rebind-folder")
                        .px(5)
                        .py(1)
                        .rounded(4)
                        .text_size(10.5)
                        .text_color(t.muted)
                        .bg(t.raised)
                        .cursor_pointer()
                        .hover((s) => s.bg(t.hover).text_color(t.foreground))
                        .on_click(() =>
                          openOverlay({
                            mod: "plus-space-new",
                            kind: "dialog",
                            width: 620,
                            height: 520,
                            props: { mode: "rebind", spaceId: space.id },
                          }),
                        )
                        .child(tr("更改目录", "Change")),
                    ),
                  ),
              ),
          )
          .child(
            h_flex()
              .id("pe-close-workspace")
              .h(30)
              .px(11)
              .gap(6)
              .flex_none()
              .items_center()
              .rounded(7)
              .border_1()
              .border_color(withAlpha(t.ansi1, "55"))
              .bg(withAlpha(t.ansi1, "14"))
              .text_size(12)
              .font_medium()
              .text_color(t.ansi1)
              .cursor_pointer()
              .tooltip(tr("关闭并移除当前工作区", "Close and remove this workspace"))
              .hover((s) => s.bg(withAlpha(t.ansi1, "28")))
              .on_click(() => space && closeWorkspaceExplicitly(space.id))
              .child(svg(I("x")).size(12.5))
              .child(tr("关闭工作区", "Close Workspace")),
          ),
      )
      // Main Scrollable Centered Body
      .child(
        v_flex()
          .id("pe-scroll-body")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .items_center()
          .px(24)
          .py(26)
          .child(
            v_flex()
              .w_full()
              .max_w(720)
              .gap(16)
              // Empty state banner hint
              .child(
                v_flex()
                  .gap(4)
                  .child(
                    div()
                      .text_size(18)
                      .font_semibold()
                      .text_color(t.foreground)
                      .child(tr("工作区已就绪 · 当前无打开的标签页", "Workspace Ready · No Open Tabs")),
                  )
                  .child(
                    div()
                      .text_size(12.5)
                      .text_color(t.muted)
                      .child(
                        tr(
                          "关闭全部标签页会保留当前工作区。在此快速启动终端、CLI 智能体或规划者/执行者协同会话。",
                          "Closing all tabs keeps this workspace alive. Launch a terminal, CLI agent, or Planner → Executor session below.",
                        ),
                      ),
                  ),
              )
              // Primary Launch Card
              .child(
                v_flex()
                  .p(16)
                  .gap(13)
                  .rounded(12)
                  .border_1()
                  .border_color(t.border)
                  .bg(t.surface)
                  // Mode switcher
                  .child(
                    h_flex()
                      .gap(6)
                      .items_center()
                      .child(
                        h_flex()
                          .id("pe-mode-single")
                          .h(28)
                          .px(10)
                          .gap(6)
                          .items_center()
                          .rounded(7)
                          .border_1()
                          .border_color(this.mode === "single" ? t.accent : t.border)
                          .bg(this.mode === "single" ? withAlpha(t.accent, "20") : t.raised)
                          .text_size(12)
                          .font_medium()
                          .text_color(this.mode === "single" ? t.foreground : t.muted)
                          .cursor_pointer()
                          .hover((s) => s.bg(t.hover))
                          .on_click((_e, cx) => {
                            this.mode = "single";
                            this.pickingRole = null;
                            setShared("plus.empty.launchMode", "single");
                            cx.notify();
                          })
                          .child(svg(I("terminal")).size(13))
                          .child(tr("单 CLI / 终端启动", "Single CLI / Terminal")),
                      )
                      .child(
                        h_flex()
                          .id("pe-mode-collab")
                          .h(28)
                          .px(10)
                          .gap(6)
                          .items_center()
                          .rounded(7)
                          .border_1()
                          .border_color(this.mode === "collab" ? t.accent : t.border)
                          .bg(this.mode === "collab" ? withAlpha(t.accent, "20") : t.raised)
                          .text_size(12)
                          .font_medium()
                          .text_color(this.mode === "collab" ? t.foreground : t.muted)
                          .cursor_pointer()
                          .hover((s) => s.bg(t.hover))
                          .on_click((_e, cx) => {
                            this.mode = "collab";
                            setShared("plus.empty.launchMode", "collab");
                            cx.notify();
                          })
                          .child(svg(I("layers")).size(13))
                          .child(tr("规划者 → 执行者协同", "Planner → Executor Collab")),
                      )
                      .child(div().flex_1())
                      .when(this.mode === "single", (el) =>
                        el.child(
                          div()
                            .text_size(11)
                            .text_color(t.dim)
                            .child(tr("未聚焦输入框时可按 1-9 秒启 CLI", "Press 1-9 to quick-launch CLI")),
                        ),
                      ),
                  )
                  // Single CLI chooser
                  .when(this.mode === "single", (card) =>
                    card.child(
                      h_flex()
                        .gap(7)
                        .flex_wrap()
                        .children(
                          singleChoices.map((a, idx) => {
                            const active = this.launchKey === a.key;
                            const numHint = a.key !== "terminal" && idx <= 9 ? String(idx) : "";
                            return h_flex()
                              .id(`pe-cli-${a.key}`)
                              .h(32)
                              .px(10)
                              .gap(6)
                              .items_center()
                              .rounded(8)
                              .border_1()
                              .border_color(active ? t.accent : t.border)
                              .bg(active ? withAlpha(t.accent, "22") : t.raised)
                              .text_size(12.2)
                              .text_color(active ? t.foreground : t.muted)
                              .cursor_pointer()
                              .hover((s) => s.bg(t.hover).text_color(t.foreground))
                              .on_click((_e, cx) => {
                                this.launchKey = a.key;
                                setShared("plus.defaultSpaceAgent", a.key);
                                cx.notify();
                              })
                              .child(cliIcon(a, 14, active ? t.accent : t.muted))
                              .child(a.name)
                              .when(Boolean(numHint), (el) =>
                                el.child(div().text_size(10).text_color(t.dim).child(numHint)),
                              );
                          }),
                        ),
                    ),
                  )
                  // Collab role selector
                  .when(this.mode === "collab", (card) => card.child(this.renderRoleSelector(t, roles)))
                  // Task prompt + Launch button
                  .child(
                    h_flex()
                      .gap(8)
                      .items_center()
                      .when(this.mode === "collab" || Boolean(selectedSingleAgent), (row) =>
                        row.child(
                          h_flex()
                            .flex_1()
                            .h(36)
                            .px(11)
                            .items_center()
                            .rounded(8)
                            .border_1()
                            .border_color(this.inputFocused ? t.accent : t.input)
                            .bg(t.background)
                            .child(Input.new(this.taskInput).flex_1().h_full().text_size(12.5).text_color(t.foreground)),
                        ),
                      )
                      .child(
                        h_flex()
                          .id("pe-launch-btn")
                          .h(36)
                          .px(16)
                          .gap(7)
                          .flex_none()
                          .items_center()
                          .rounded(8)
                          .bg(t.solid)
                          .text_color(t.solid_foreground)
                          .text_size(12.8)
                          .font_semibold()
                          .cursor_pointer()
                          .hover((s) => s.opacity(0.9))
                          .on_click((_e, cx) => this.launchCurrent(cx))
                          .child(
                            this.launching
                              ? svg(I("spinner")).size(13).spin(900)
                              : svg(I("play")).size(13),
                          )
                          .child(
                            this.mode === "collab"
                              ? this.launching
                                ? tr("正在启动规划者…", "Launching Planner…")
                                : tr("启动规划者", "Start Planner")
                              : selectedSingleAgent
                                ? tr(`启动 ${selectedSingleAgent.name}`, `Launch ${selectedSingleAgent.name}`)
                                : tr("新建终端", "New Terminal"),
                          ),
                      ),
                  ),
              )
              // Quick Actions Grid
              .child(
                h_flex()
                  .gap(8)
                  .flex_wrap()
                  .child(
                    quickCard(
                      "pe-qa-term",
                      "terminal",
                      tr("新建终端", "New Terminal"),
                      "Ctrl+Shift+T",
                      () => space && run("tab.new", { space: space.id, ...(folder ? { folder } : {}) }),
                    ),
                  )
                  .child(
                    quickCard(
                      "pe-qa-files",
                      "files",
                      tr("文件浏览", "Explorer"),
                      tr("展开右侧文件树", "Open files sidebar"),
                      () => this.openPanel("files"),
                    ),
                  )
                  .child(
                    quickCard(
                      "pe-qa-subagents",
                      "layers",
                      tr("子智能体协同", "Sub-agents"),
                      "Ctrl+Shift+A",
                      () => this.openPanel("subagents"),
                    ),
                  )
                  .child(
                    quickCard(
                      "pe-qa-git",
                      "git-branch",
                      tr("Git 差异 / 提交树", "Git Diff & Graph"),
                      "Ctrl+Shift+G",
                      () => openDiffTab(space?.id),
                    ),
                  ),
              )
              // Recent Project Conversations
              .when(this.recentSessions.length > 0, (col) =>
                col.child(
                  v_flex()
                    .p(14)
                    .gap(8)
                    .rounded(12)
                    .border_1()
                    .border_color(t.border)
                    .bg(t.surface)
                    .child(
                      h_flex()
                        .items_center()
                        .justify_between()
                        .child(
                          h_flex()
                            .gap(6)
                            .items_center()
                            .child(svg(I("messages")).size(13.5).text_color(t.accent))
                            .child(
                              div()
                                .text_size(12.5)
                                .font_semibold()
                                .text_color(t.foreground)
                                .child(tr("该项目最近对话", "Recent Project Conversations")),
                            ),
                        )
                        .child(
                          div()
                            .id("pe-all-sessions")
                            .px(7)
                            .py(2)
                            .rounded(5)
                            .text_size(11.5)
                            .text_color(t.muted)
                            .cursor_pointer()
                            .hover((s) => s.bg(t.hover).text_color(t.foreground))
                            .on_click(() =>
                              openOverlay({
                                mod: "plus-sessions",
                                kind: "dialog",
                                width: 980,
                                height: 650,
                                props: { scope: "workspace", machine },
                              }),
                            )
                            .child(tr("查看全部 →", "View all →")),
                        ),
                    )
                    .children(
                      this.recentSessions.map((s, idx) => {
                        const def = agentDef(s.agent);
                        return h_flex()
                          .id(`pe-sess-${idx}`)
                          .h(36)
                          .px(10)
                          .gap(9)
                          .items_center()
                          .rounded(8)
                          .bg(t.background)
                          .border_1()
                          .border_color(t.border)
                          .cursor_pointer()
                          .hover((st) => st.bg(t.hover).border_color(t.input))
                          .on_click(() => this.resumeRecent(s))
                          .child(
                            def.tint
                              ? svg(def.icon).size(14).flex_none().text_color(def.color || t.foreground)
                              : image(def.icon).size(14).flex_none(),
                          )
                          .child(
                            div()
                              .flex_1()
                              .min_w(0)
                              .truncate()
                              .text_size(12.5)
                              .text_color(t.foreground)
                              .child(s.title || s.preview || s.id),
                          )
                          .child(div().flex_none().text_size(11).text_color(t.dim).child(relativeTime(s.updated_at)))
                          .child(
                            div()
                              .flex_none()
                              .px(7)
                              .py(2)
                              .rounded(5)
                              .bg(t.raised)
                              .text_size(11)
                              .text_color(t.accent)
                              .child(tr("恢复", "Resume")),
                          );
                      }),
                    ),
                ),
              ),
          ),
      );
  }
}
