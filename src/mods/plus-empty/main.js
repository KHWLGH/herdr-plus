import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Popup } from "gpui-base";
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
  effectiveSpaceFolder,
  isEmptyModTab,
  openInExplorer,
  shortPath,
} from "./shared/utils.js";
import { getLang, tr } from "./shared/i18n.js";
import { agentDef, buildResumeArgv, listAllSessions } from "./shared/session-client.js";
import {
  buildInteractiveLaunch,
  findInstalledAgent,
  getCollabRoles,
  launchPlannerTab,
  loadCliModels,
  normalizeCliKey,
  setCollabRoles,
  setReviewerEnabled,
  syncHcTemplates,
} from "./shared/cli-collab.js";
import {
  createPopupToggleGuard,
  renderRoleConfigPopover,
  renderRoleTriggerCard,
} from "./shared/collab-picker.js";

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
    this.recentSessions = [];
    this.sessionsLoadedKey = "";
    this.pickingRole = null;
    this.popupGuard = createPopupToggleGuard();
    this.launching = false;
    this.modelsLoading = false;
    this.inputFocused = false;
    this.lang = getLang();
    this.rebuildingInput = false;
    this.closeSelfTimer = null;
    this.taskInput = this.createTaskInput("");

    this.handle = cx.focus_handle();
    if (checking()) return;

    this.ensureAgentsLoaded(machine, cx);
    this.refreshModels(false, cx);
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

  createTaskInput(value = "") {
    const inp = InputState.new({
      placeholder: tr("输入首条任务指令（可选），回车启动…", "Optional initial prompt, press Enter to launch…"),
      value,
    });
    inp.on("focus", (_e, cx) => {
      this.inputFocused = true;
      cx.notify();
    });
    inp.on("blur", (_e, cx) => {
      this.inputFocused = false;
      cx.notify();
    });
    inp.on("submit", (_e, cx) => {
      this.launchCurrent(cx);
    });
    return inp;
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
    cx.spawn(async (cx) => {
      try {
        const list = await knownAgents({ on: machine });
        setShared(KNOWN_CACHE_KEY, { ...(shared(KNOWN_CACHE_KEY) ?? {}), [key]: list });
        this.agents = list.filter((a) => a.installed);
      } catch {}
      cx.notify();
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

  close() {
    this.closeSelfTimer?.cancel?.();
    this.closeSelfTimer = null;
    this.taskInput?.release?.();
    this.taskInput = null;
  }

  closeSelfTabSafely(spaceId, selfTabId, cx) {
    if (!selfTabId || !spaceId) return;
    const tabs = spaces().find((s) => s.id === spaceId)?.tabs ?? [];
    if (tabs.length > 1) {
      run("tab.close", { id: selfTabId, confirmed: true });
      return;
    }
    if (!cx?.timer) return;
    this.closeSelfTimer?.cancel?.();
    let tries = 0;
    const poll = () => {
      tries++;
      const curTabs = spaces().find((s) => s.id === spaceId)?.tabs ?? [];
      if (curTabs.length > 1 && curTabs.some((t) => t.id === selfTabId)) {
        this.closeSelfTimer = null;
        run("tab.close", { id: selfTabId, confirmed: true });
        return;
      }
      if (!curTabs.some((t) => t.id === selfTabId) || tries >= 50) {
        this.closeSelfTimer = null;
        return;
      }
      this.closeSelfTimer = cx.timer.after(60, poll);
    };
    this.closeSelfTimer = cx.timer.after(60, poll);
  }

  resolveSelfTabId(space) {
    if (!space) return null;
    const ps = panes();
    const activeTab = (space.tabs ?? []).find((tb) => tb.active);
    if (activeTab && isEmptyModTab(activeTab, ps)) return activeTab.id;
    return null;
  }

  launchSingle(keyOverride = null, cx = null) {
    const space = this.resolveSpace();
    if (!space) return;
    const folder = this.resolveFolder(space);
    const chosenKey = keyOverride ?? this.launchKey;
    const task = this.taskInput.value().trim();
    const selfTabId = this.resolveSelfTabId(space);

    if (chosenKey === "terminal") {
      run("tab.new", { space: space.id, ...(folder ? { folder } : {}) });
      this.closeSelfTabSafely(space.id, selfTabId, cx);
      return;
    }

    const ag = findInstalledAgent(this.agents, chosenKey);
    if (!ag) {
      run("tab.new", { space: space.id, ...(folder ? { folder } : {}) });
      this.closeSelfTabSafely(space.id, selfTabId, cx);
      return;
    }
    const { argv } = buildInteractiveLaunch(ag, { role: "interactive", task });
    run("tab.new", {
      name: ag.name,
      space: space.id,
      ...(folder ? { folder } : {}),
      argv,
    });
    this.closeSelfTabSafely(space.id, selfTabId, cx);
  }

  launchCollab(cx) {
    if (this.launching) return;
    const space = this.resolveSpace();
    if (!space) return;
    const folder = this.resolveFolder(space);
    const machine = space.machine ?? null;
    const userTask = this.taskInput.value().trim();
    const selfTabId = this.resolveSelfTabId(space);
    this.launching = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await launchPlannerTab({
          spaceId: space.id,
          folder,
          machine,
          userTask,
          installedAgents: this.agents,
        });
        if (res?.ok && selfTabId) {
          this.closeSelfTabSafely(space.id, selfTabId, cx);
        }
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
      this.launchSingle(null, cx);
    }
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

  pickRoleCli(role, cliKey, cx) {
    const space = this.resolveSpace();
    const machine = space?.machine ?? null;
    const prev = getCollabRoles(this.agents);
    const cliChanged = normalizeCliKey(prev[role]) !== normalizeCliKey(cliKey);
    setCollabRoles({
      [role]: cliKey,
      ...(role === "reviewer" ? { reviewerEnabled: true } : {}),
      ...(cliChanged ? { models: { [role]: "" } } : {}),
    });
    cx.notify();
    if (role === "executor" || role === "reviewer") {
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

  pickRoleModel(role, modelId, cx) {
    const space = this.resolveSpace();
    const machine = space?.machine ?? null;
    setCollabRoles({ models: { [role]: modelId || "" } });
    cx.notify();
    if (role === "executor" || role === "reviewer") {
      cx.spawn(async (cx) => {
        try {
          await syncHcTemplates({ installedAgents: this.agents, on: machine });
        } catch {}
        cx.notify();
      });
    }
  }

  pickRoleEffort(role, effort, cx) {
    const space = this.resolveSpace();
    const machine = space?.machine ?? null;
    setCollabRoles({ efforts: { [role]: effort || "" } });
    cx.notify();
    if (role === "executor" || role === "reviewer") {
      cx.spawn(async (cx) => {
        try {
          await syncHcTemplates({ installedAgents: this.agents, on: machine });
        } catch {}
        cx.notify();
      });
    }
  }

  pickRoleMode(role, mode, cx) {
    const space = this.resolveSpace();
    const machine = space?.machine ?? null;
    setCollabRoles({ modes: { [role]: mode || "review" } });
    cx.notify();
    if (role === "executor") {
      cx.spawn(async (cx) => {
        try {
          await syncHcTemplates({ installedAgents: this.agents, on: machine });
        } catch {}
        cx.notify();
      });
    }
  }

  toggleReviewerRole(enabled, cx) {
    const space = this.resolveSpace();
    const machine = space?.machine ?? null;
    setReviewerEnabled(enabled);
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await syncHcTemplates({ installedAgents: this.agents, on: machine });
      } catch {}
      cx.notify();
    });
  }

  resumeRecent(s, cx = null) {
    const space = this.resolveSpace();
    if (!space || !s) return;
    const folder = s.cwd || this.resolveFolder(space);
    const argv = buildResumeArgv(s);
    const title = (s.title || agentDef(s.agent).name || "Session").slice(0, 32);
    const selfTabId = this.resolveSelfTabId(space);
    run("tab.new", {
      name: title,
      space: space.id,
      ...(folder ? { folder } : {}),
      argv,
    });
    this.closeSelfTabSafely(space.id, selfTabId, cx);
  }

  renderCollabFooter(t, roles) {
    const roleDropdown = (role, label, selectedKey, disabled = false) => {
      const open = this.pickingRole === role;
      const trigger = renderRoleTriggerCard({
        t,
        id: `pe-role-${role}`,
        role,
        roleLabel: label,
        cliKey: selectedKey,
        modelId: roles.models?.[role] || "",
        effort: roles.efforts?.[role] ?? (role === "reviewer" ? "low" : ""),
        mode: role === "reviewer" ? "decision" : roles.modes?.[role] || "review",
        disabled,
        open,
        installedAgents: this.agents,
        compact: false,
        assetFn: I,
        onClick: (_e, cx) => {
          if (!open && this.popupGuard.shouldIgnoreReopen(role)) return;
          this.pickingRole = open ? null : role;
          cx.notify();
        },
      });
      return Popup.new(`pe-pop-${role}`, trigger).when(open, (el) =>
        el.content(
          renderRoleConfigPopover({
            t,
            idPrefix: "pe",
            role,
            roles,
            installedAgents: this.agents,
            modelsLoading: this.modelsLoading,
            assetFn: I,
            onPickCli: (r, k, cx) => this.pickRoleCli(r, k, cx),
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

    return h_flex()
      .w_full()
      .min_w(0)
      .gap(6)
      .flex_wrap()
      .items_center()
      .child(roleDropdown("planner", tr("规划", "Plan"), roles.planner, false))
      .child(div().text_size(11).text_color(t.dim).child("→"))
      .child(roleDropdown("executor", tr("执行", "Exec"), roles.executor, false))
      .child(div().mx(2).h(12).w(1).bg(t.border))
      .child(roleDropdown("reviewer", tr("审核", "Rev"), roles.reviewer, !roles.reviewerEnabled));
  }

  render(cx) {
    if (!checking() && this.lang !== getLang() && !this.rebuildingInput && cx?.spawn) {
      this.rebuildingInput = true;
      cx.spawn(async (cx) => {
        try {
          await cx.sleep(1);
          const val = this.taskInput?.value?.() ?? "";
          const wasFocused = this.inputFocused;
          const oldInput = this.taskInput;
          const nextInput = this.createTaskInput(val);
          this.taskInput = nextInput;
          if (wasFocused) nextInput.focus();
          oldInput?.release?.();
          this.lang = getLang();
        } finally {
          this.rebuildingInput = false;
          cx.notify();
        }
      });
    }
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
    const showInput = this.mode === "collab" || Boolean(selectedSingleAgent);

    const segItem = (id, active, labelText, onClick) =>
      div()
        .id(id)
        .px(10)
        .py(3)
        .rounded(6)
        .text_size(12)
        .font_medium()
        .whitespace_nowrap()
        .cursor_pointer()
        .when(active, (el) => el.bg(t.popover).text_color(t.foreground).border_1().border_color(t.border))
        .when(!active, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
        .on_click(onClick)
        .child(labelText);

    return v_flex()
      .id("plus-empty-root")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.pickingRole) {
          this.pickingRole = null;
          cx.stop_propagation();
          cx.notify();
          return;
        }
        if (this.inputFocused) return;
        if (e.modifiers.control || e.modifiers.platform || e.modifiers.alt) return;
        if (/^[1-9]$/.test(e.key)) {
          const idx = Number(e.key) - 1;
          const ag = this.agents[idx];
          if (ag) {
            this.launchSingle(ag.key, cx);
            cx.stop_propagation();
          }
        }
      })
      .child(
        v_flex()
          .id("pe-scroll-body")
          .flex_1()
          .w_full()
          .min_h(0)
          .overflow_y_scrollbar()
          .items_center()
          .px(28)
          .py(32)
          .child(
            v_flex()
              .w_full()
              .max_w(560)
              .gap(20)
              // 1. Quiet Borderless Workspace Identity Header
              .child(
                h_flex()
                  .w_full()
                  .min_w(0)
                  .gap(12)
                  .items_center()
                  .child(
                    h_flex()
                      .size(34)
                      .flex_none()
                      .rounded(9)
                      .bg(fill)
                      .items_center()
                      .justify_center()
                      .text_size(15)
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
                          .gap(7)
                          .items_center()
                          .child(
                            div()
                              .id("pe-rename-space")
                              .text_size(18)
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
                                .flex_none()
                                .items_center()
                                .rounded(5)
                                .bg(t.raised)
                                .text_size(10.5)
                                .text_color(t.muted)
                                .child(svg(I("server")).size(10.5).flex_none())
                                .child(machine),
                            ),
                          )
                          .when(Boolean(space?.branch), (el) =>
                            el.child(
                              h_flex()
                                .px(6)
                                .h(18)
                                .gap(4)
                                .flex_none()
                                .items_center()
                                .rounded(5)
                                .bg(t.raised)
                                .text_size(10.5)
                                .text_color(t.muted)
                                .child(svg(I("git-branch")).size(10.5).flex_none())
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
                              .min_w(0)
                              .truncate()
                              .text_size(12)
                              .text_color(t.dim)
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
                                .flex_none()
                                .text_size(11.5)
                                .text_color(t.dim)
                                .cursor_pointer()
                                .hover((s) => s.text_color(t.foreground))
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
                  ),
              )
              // 2. Single Clean Native Composer Card (Herdr / Codex style)
              .child(
                v_flex()
                  .w_full()
                  .min_w(0)
                  .rounded(12)
                  .border_1()
                  .border_color(this.inputFocused ? t.accent : t.border)
                  .bg(t.surface)
                  // Top bar inside card: Native segmented mode switcher
                  .child(
                    h_flex()
                      .w_full()
                      .min_w(0)
                      .px(12)
                      .py(10)
                      .gap(8)
                      .items_center()
                      .justify_between()
                      .child(
                        h_flex()
                          .p(2)
                          .gap(2)
                          .flex_none()
                          .rounded(8)
                          .border_1()
                          .border_color(t.border)
                          .bg(t.chrome)
                          .child(
                            segItem("pe-mode-single", this.mode === "single", tr("终端 / CLI", "Terminal / CLI"), (_e, cx) => {
                              this.mode = "single";
                              this.pickingRole = null;
                              setShared("plus.empty.launchMode", "single");
                              cx.notify();
                            }),
                          )
                          .child(
                            segItem("pe-mode-collab", this.mode === "collab", tr("规划者协同", "Planner Collab"), (_e, cx) => {
                              this.mode = "collab";
                              setShared("plus.empty.launchMode", "collab");
                              cx.notify();
                            }),
                          ),
                      )
                      .when(this.mode === "single", (el) =>
                        el.child(
                          div()
                            .text_size(11)
                            .text_color(t.dim)
                            .whitespace_nowrap()
                            .child(tr("按 1-9 秒启 CLI", "Keys 1-9 to launch")),
                        ),
                      ),
                  )
                  // Middle: Prompt input + primary launch button
                  .child(
                    h_flex()
                      .w_full()
                      .min_w(0)
                      .px(12)
                      .pb(12)
                      .gap(8)
                      .items_center()
                      .when(showInput, (row) =>
                        row.child(
                          h_flex()
                            .flex_1()
                            .min_w(0)
                            .h(36)
                            .px(10)
                            .items_center()
                            .rounded(8)
                            .border_1()
                            .border_color(t.input)
                            .bg(t.background)
                            .child(Input.new(this.taskInput).flex_1().h_full().text_size(12.8).text_color(t.foreground)),
                        ),
                      )
                      .when(!showInput, (row) =>
                        row.child(
                          div()
                            .flex_1()
                            .min_w(0)
                            .text_size(12.5)
                            .text_color(t.muted)
                            .child(tr("在当前项目目录打开交互式终端", "Open an interactive shell in this workspace")),
                        ),
                      )
                      .child(
                        h_flex()
                          .id("pe-launch-btn")
                          .h(36)
                          .px(14)
                          .gap(6)
                          .flex_none()
                          .items_center()
                          .rounded(8)
                          .bg(t.solid)
                          .text_color(t.solid_foreground)
                          .text_size(12.5)
                          .font_medium()
                          .cursor_pointer()
                          .hover((s) => s.opacity(0.9))
                          .on_click((_e, cx) => this.launchCurrent(cx))
                          .child(
                            this.launching
                              ? svg(I("spinner")).size(12.5).flex_none().spin(900)
                              : svg(I(showInput ? "play" : "terminal")).size(12.5).flex_none(),
                          )
                          .child(
                            div()
                              .whitespace_nowrap()
                              .child(
                                this.mode === "collab"
                                  ? this.launching
                                    ? tr("启动中…", "Starting…")
                                    : tr("启动规划者", "Start Planner")
                                  : selectedSingleAgent
                                    ? tr(`启动 ${selectedSingleAgent.name}`, `Start ${selectedSingleAgent.name}`)
                                    : tr("新建终端", "New Terminal"),
                              ),
                          ),
                      ),
                  )
                  // Footer strip inside card: CLI chips or Collab roles
                  .child(
                    v_flex()
                      .w_full()
                      .min_w(0)
                      .px(12)
                      .py(8)
                      .rounded_b(11)
                      .border_t(1)
                      .border_color(t.border)
                      .bg(t.chrome)
                      .when(this.mode === "single", (box) =>
                        box.child(
                          h_flex()
                            .w_full()
                            .min_w(0)
                            .gap(4)
                            .flex_wrap()
                            .items_center()
                            .children(
                              singleChoices.map((a, idx) => {
                                const active = this.launchKey === a.key;
                                const numHint = a.key !== "terminal" && idx <= 9 ? String(idx) : "";
                                return h_flex()
                                  .id(`pe-cli-${a.key}`)
                                  .h(26)
                                  .px(8)
                                  .gap(5)
                                  .flex_none()
                                  .items_center()
                                  .rounded(6)
                                  .border_1()
                                  .border_color(active ? t.border : "#00000000")
                                  .bg(active ? t.popover : "#00000000")
                                  .text_size(12)
                                  .text_color(active ? t.foreground : t.muted)
                                  .cursor_pointer()
                                  .hover((s) => s.bg(active ? t.popover : t.hover).text_color(t.foreground))
                                  .on_click((_e, cx) => {
                                    this.launchKey = a.key;
                                    setShared("plus.defaultSpaceAgent", a.key);
                                    cx.notify();
                                  })
                                  .child(cliIcon(a, 13, active ? t.accent : t.muted))
                                  .child(div().whitespace_nowrap().child(a.name))
                                  .when(Boolean(numHint), (el) =>
                                    el.child(div().text_size(10).text_color(t.dim).child(numHint)),
                                  );
                              }),
                            ),
                        ),
                      )
                      .when(this.mode === "collab", (box) => box.child(this.renderCollabFooter(t, roles))),
                  ),
              )
              // 3. Clean Borderless Recent Project Conversations
              .when(this.recentSessions.length > 0, (col) =>
                col.child(
                  v_flex()
                    .w_full()
                    .min_w(0)
                    .pt(6)
                    .gap(4)
                    .border_t(1)
                    .border_color(t.border)
                    .child(
                      h_flex()
                        .w_full()
                        .px(6)
                        .py(4)
                        .items_center()
                        .justify_between()
                        .child(
                          div()
                            .text_size(11.5)
                            .font_medium()
                            .text_color(t.dim)
                            .child(tr("最近对话", "Recent Conversations")),
                        )
                        .child(
                          div()
                            .id("pe-all-sessions")
                            .px(5)
                            .py(1)
                            .rounded(5)
                            .text_size(11.5)
                            .text_color(t.dim)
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
                            .child(tr("全部 →", "All →")),
                        ),
                    )
                    .children(
                      this.recentSessions.map((s, idx) => {
                        const def = agentDef(s.agent);
                        return h_flex()
                          .id(`pe-sess-${idx}`)
                          .w_full()
                          .min_w(0)
                          .h(34)
                          .px(8)
                          .gap(9)
                          .items_center()
                          .rounded(7)
                          .cursor_pointer()
                          .hover((st) => st.bg(t.hover))
                          .on_click((_e, cx) => this.resumeRecent(s, cx))
                          .child(
                            def.tint
                              ? svg(def.icon).size(13.5).flex_none().text_color(def.color || t.foreground)
                              : image(def.icon).size(13.5).flex_none(),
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
                          .child(
                            div()
                              .flex_none()
                              .whitespace_nowrap()
                              .text_size(11)
                              .text_color(t.dim)
                              .child(relativeTime(s.updated_at)),
                          );
                      }),
                    ),
                ),
              ),
          ),
      );
  }
}
