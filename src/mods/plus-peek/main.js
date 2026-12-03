import { View, div, image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import {
  agents,
  terminals,
  panes,
  spaces,
  run,
  hc,
  theme,
  props,
  closeOverlay,
  shared,
  setShared,
  notify,
  checking,
} from "herdr";
import { openSubagentPeek, resolvePeekBackdrop, shortPath, withAlpha } from "./shared/utils.js";
import { reviewBlockedSubagentInstant } from "./shared/cli-collab.js";
import { tr } from "./shared/i18n.js";
import { backoffMultiplier, isWindowVisible } from "./shared/perf-guard.js";

const I = (name) => `mods/plus-peek/assets/${name}.svg`;

function cliIcon(program, size, color) {
  if (!program?.icon) return svg(I("terminal")).size(size).flex_none().text_color(color);
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(color)
    : image(program.icon).w(size).h(size).flex_none();
}

function inferRole(k) {
  const roleLabel = String(k?.labels?.role || "").toLowerCase();
  if (k?.template === "executor" || roleLabel === "executor") {
    return { key: "executor", zh: "执行者", en: "Executor" };
  }
  if (k?.template === "explorer" || roleLabel === "explorer") {
    return { key: "explorer", zh: "浏览者", en: "Explorer" };
  }
  if (k?.parent) return { key: "sub", zh: "子智能体", en: "Sub-agent" };
  return { key: "agent", zh: "智能体", en: "Agent" };
}

function statusMeta(st, state, t) {
  if (state === "finished") return { text: tr("已结束", "Finished"), color: t.dim };
  if (st === "working") return { text: tr("运行中", "Working"), color: t.working };
  if (st === "blocked") return { text: tr("待确认", "Needs You"), color: t.blocked };
  if (st === "done") return { text: tr("已完成", "Done"), color: t.done };
  if (st === "error") return { text: tr("错误", "Error"), color: t.ansi1 };
  if (st === "idle") return { text: tr("空闲", "Idle"), color: t.muted };
  return { text: tr("运行中", "Live"), color: t.dim };
}

function parentDisplayName(parentAddr, allTerms, allPanes, allSpaces) {
  if (!parentAddr) return "";
  const pTerm = allTerms.find((x) => x.address === parentAddr);
  if (pTerm?.name) return pTerm.name;
  const pPane = allPanes.find((p) => p.terminal === parentAddr);
  if (pPane) {
    for (const sp of allSpaces) {
      const tb = (sp.tabs ?? []).find((t) => t.id === pPane.tab);
      if (tb?.name) return tb.name;
    }
    if (pPane.name) return pPane.name;
  }
  return pTerm?.program?.name || parentAddr;
}

export default class PlusPeek extends View {
  init(_props, cx) {
    this.busyAction = false;
    if (checking()) return;
    // Keep status/title synced smoothly even if terminal updates quietly
    cx.timer.every(5000, (cx) => {
      if (!isWindowVisible() || backoffMultiplier() >= 5) return;
      cx.notify();
    });
  }

  keepSpace(terminal, parent, allSpaces, allPanes, allTerms) {
    const machine = terminal?.includes("/") ? terminal.split("/")[0] : null;
    const shown = allSpaces.find((s) => s.active) ?? allSpaces[0];
    if ((shown?.machine ?? null) === machine) return shown;
    const there = allSpaces.filter((s) => (s.machine ?? null) === machine);
    if (there.length < 2) return there[0] ?? null;
    const seen = new Set();
    let cur = parent;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const tab = allPanes.find((p) => p.terminal === cur)?.tab;
      const space = there.find((s) => (s.tabs ?? []).some((c) => c.id === tab));
      if (space) return space;
      cur = allTerms.find((t) => t.address === cur)?.parent;
    }
    return there[0] ?? null;
  }

  actionPill(t, id, iconName, label, onClick, { primary = false, danger = false, tip = "" } = {}) {
    return h_flex()
      .id(id)
      .h(26)
      .px(8)
      .gap(4)
      .flex_none()
      .items_center()
      .rounded(6)
      .border_1()
      .border_color(
        danger
          ? withAlpha(t.ansi1, "44")
          : primary
            ? withAlpha(t.blocked, "66")
            : t.border,
      )
      .bg(
        danger
          ? withAlpha(t.ansi1, "14")
          : primary
            ? withAlpha(t.blocked, "22")
            : t.raised,
      )
      .text_size(11.2)
      .font_medium()
      .text_color(danger ? t.ansi1 : primary ? t.blocked : t.muted)
      .cursor_pointer()
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .hover((s) =>
        s
          .bg(danger ? withAlpha(t.ansi1, "26") : primary ? withAlpha(t.blocked, "33") : t.hover)
          .text_color(danger ? t.ansi1 : primary ? t.blocked : t.foreground),
      )
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(onClick)
      .child(svg(I(iconName)).size(12).flex_none())
      .when(Boolean(label), (el) => el.child(label));
  }

  iconBtn(t, id, iconName, tip, onClick, { active = false, danger = false } = {}) {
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
      .hover((s) =>
        s
          .bg(danger ? withAlpha(t.ansi1, "1e") : t.hover)
          .text_color(danger ? t.ansi1 : t.foreground),
      )
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(onClick)
      .child(svg(I(iconName)).size(13).flex_none());
  }

  renderHeader(t, { addr, overlay, term, status, allTerms, allPanes, allSpaces }) {
    const role = inferRole(term);
    const sm = statusMeta(status, term?.state ?? "live", t);
    const parentLabel = parentDisplayName(term?.parent, allTerms, allPanes, allSpaces);
    const hasPane = allPanes.some((p) => p.terminal === addr);
    const keepTargetSpace = hasPane ? null : this.keepSpace(addr, term?.parent, allSpaces, allPanes, allTerms);
    const backdrop = resolvePeekBackdrop(addr, t);
    const darkTerm = backdrop.dark;
    const displayName = term?.name || term?.template || term?.program?.name || addr || "";

    const doKeep = (place) => {
      if (keepTargetSpace && !keepTargetSpace.active) {
        run("space.select", { id: keepTargetSpace.id });
      }
      run("terminal.keep", { terminal: addr, place });
      closeOverlay(overlay);
    };

    return h_flex()
      .id("plus-peek-header")
      .size_full()
      .px(12)
      .gap(8)
      .items_center()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(7)
          .items_center()
          .child(cliIcon(term?.program, 15, t.foreground))
          .child(
            div()
              .max_w(220)
              .min_w(0)
              .truncate()
              .text_size(12.8)
              .font_semibold()
              .text_color(t.foreground)
              .child(displayName),
          )
          .child(
            div()
              .px(5)
              .py(1)
              .flex_none()
              .rounded(4)
              .bg(role.key === "executor" ? withAlpha(t.accent, "1f") : t.raised)
              .text_size(10)
              .font_medium()
              .text_color(role.key === "executor" ? t.accent : t.muted)
              .child(tr(role.zh, role.en)),
          )
          .child(
            h_flex()
              .px(6)
              .py(1.5)
              .gap(4)
              .flex_none()
              .items_center()
              .rounded(5)
              .bg(withAlpha(sm.color, "1e"))
              .text_size(10.5)
              .font_medium()
              .text_color(sm.color)
              .when(status === "working" && term?.state !== "finished", (el) =>
                el.child(svg(I("spinner")).size(10.5).flex_none().text_color(sm.color).spin(900)),
              )
              .when(status !== "working" || term?.state === "finished", (el) =>
                el.child(div().size(6).flex_none().rounded(3).bg(sm.color)),
              )
              .child(sm.text),
          )
          .when(Boolean(parentLabel), (el) =>
            el.child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(11)
                .text_color(t.dim)
                .child(tr(`来自 ${parentLabel}`, `from ${parentLabel}`)),
            ),
          ),
      )
      .child(
        h_flex()
          .flex_none()
          .gap(5)
          .items_center()
          .when(!hasPane && Boolean(keepTargetSpace), (el) =>
            el
              .child(
                this.actionPill(t, "pk-split", "split-right", tr("右分屏", "Split"), () => doKeep("right"), {
                  tip: tr("拉到右侧分屏持续监看", "Keep in right split pane"),
                }),
              )
              .child(
                this.actionPill(t, "pk-tab", "columns", tr("提为标签", "Tab"), () => doKeep("tab"), {
                  tip: tr("提为独立标签页", "Keep as a new tab"),
                }),
              ),
          )
          .when(hasPane, (el) =>
            el.child(
              this.actionPill(
                t,
                "pk-goto",
                "terminal",
                tr("前往分屏", "Go to Pane"),
                () => {
                  run("pane.focus", { terminal: addr });
                  closeOverlay(overlay);
                },
              ),
            ),
          )
          .child(
            this.iconBtn(
              t,
              "pk-contrast",
              "palette",
              darkTerm
                ? backdrop.auto
                  ? tr("终端背景：已自动适配深色（防黑底白字冲突，点击切换浅色）", "Terminal backdrop: Auto-Dark (prevents contrast clash, click for light)")
                  : tr("终端背景：深色护眼（点击切换浅色）", "Terminal backdrop: Dark (click for light)")
                : tr("终端背景：浅色 / 跟随主主题（点击切换深色）", "Terminal backdrop: Light / Theme (click for dark)"),
              () => {
                const overrides = { ...(shared("plus.peek.contrastOverrides") ?? {}) };
                overrides[addr] = darkTerm ? "light" : "dark";
                setShared("plus.peek.contrastOverrides", overrides);
                openSubagentPeek(addr);
              },
              { active: darkTerm },
            ),
          )
          .child(
            this.iconBtn(
              t,
              "pk-panel",
              "layers",
              tr("在协同面板中管理", "Open in Sub-agents panel"),
              () => {
                setShared("plus.subagents.select", { terminal: addr, at: Date.now() });
                run("layout.select", { stack: "panel-body", child: "subagents" });
                run("layout.show", { id: "panel" });
                closeOverlay(overlay);
              },
            ),
          )
          .child(div().w(1).h(14).mx(1).flex_none().bg(t.border))
          .child(
            this.iconBtn(t, "pk-close", "x", tr("关闭预览窗口", "Close peek window"), () => closeOverlay(overlay), {
              danger: true,
            }),
          ),
      );
  }

  renderFooter(t, { addr, overlay, term, status }, cx) {
    const live = (term?.state ?? "live") === "live";
    const cwdText = term?.cwd ? shortPath(term.cwd) : "";
    const cliName = term?.program?.name || "";

    return h_flex()
      .id("plus-peek-footer")
      .size_full()
      .px(12)
      .gap(8)
      .items_center()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(6)
          .items_center()
          .text_size(11)
          .text_color(t.dim)
          .when(Boolean(cwdText), (el) => el.child(div().min_w(0).truncate().child(cwdText)))
          .when(Boolean(cwdText && addr), (el) => el.child(div().flex_none().child("·")))
          .child(div().flex_none().child(addr || ""))
          .when(Boolean(cliName), (el) => el.child(div().flex_none().child(`· ${cliName}`))),
      )
      .when(live, (el) =>
        el.child(
          h_flex()
            .flex_none()
            .gap(5)
            .items_center()
            .when(
              status === "blocked" &&
                (Boolean(term?.parent) ||
                  term?.template === "executor" ||
                  term?.template === "explorer" ||
                  term?.labels?.role === "executor" ||
                  term?.labels?.role === "explorer"),
              (row) =>
                row.child(
                  this.actionPill(
                    t,
                    "pk-ask-planner",
                    "shield",
                    this.busyAction ? tr("审核中…", "Reviewing…") : tr("规划者立即审核", "Planner Review"),
                    (_e, cx) => {
                      if (this.busyAction) return;
                      this.busyAction = true;
                      cx.notify();
                      cx.spawn(async (cx) => {
                        try {
                          const res = await reviewBlockedSubagentInstant(term, { force: true });
                          if (res?.decision === "approve" && res?.applied) {
                            notify({
                              title: tr("规划者审核通过并已放行", "Planner approved & executed"),
                              body: res.reason || tr("子智能体已恢复执行", "Sub-agent resumed execution"),
                              level: "success",
                              timeout: 3000,
                            });
                          } else if (res?.decision === "reject" && res?.applied) {
                            notify({
                              title: tr("规划者审核已拒绝", "Planner rejected"),
                              body: res.reason || tr("已拒绝并引导子智能体修正", "Rejected and steered sub-agent"),
                              level: "warning",
                              timeout: 3400,
                            });
                          } else {
                            notify({
                              title: tr("需要人工确认", "Manual confirmation needed"),
                              body: String(res?.reason || res?.error || ""),
                              level: "warning",
                              timeout: 3800,
                            });
                          }
                        } finally {
                          this.busyAction = false;
                          cx.notify();
                        }
                      });
                    },
                    { tip: tr("带外调用规划者 CLI 立即审核（不进入规划者等待队列），通过后自动执行", "Run instant out-of-band Planner CLI review (bypasses Planner wait queue) and execute if approved") },
                  ),
                ),
            )
            .when(status === "blocked", (row) =>
              row.child(
                this.actionPill(
                  t,
                  "pk-approve",
                  "check",
                  tr("回车确认", "Send Enter"),
                  (_e, cx) => {
                    if (this.busyAction) return;
                    this.busyAction = true;
                    cx.notify();
                    cx.spawn(async (cx) => {
                      try {
                        await hc(["keys", addr, "enter"]);
                      } finally {
                        this.busyAction = false;
                        cx.notify();
                      }
                    });
                  },
                  { primary: true, tip: tr("向待确认的子智能体发送 Enter 键", "Send Enter key to confirm prompt") },
                ),
              ),
            )
            .child(
              this.actionPill(
                t,
                "pk-int",
                "square",
                tr("中断", "Interrupt"),
                (_e, cx) => {
                  if (this.busyAction) return;
                  this.busyAction = true;
                  cx.notify();
                  cx.spawn(async (cx) => {
                    try {
                      const r = await hc(["interrupt", addr]);
                      if (r.code === 0) {
                        notify({ title: tr("已发送中断信号", "Interrupted"), body: term?.name || addr, level: "info", timeout: 1800 });
                      }
                    } finally {
                      this.busyAction = false;
                      cx.notify();
                    }
                  });
                },
                { tip: tr("中断当前执行轮 (Ctrl+C / Esc)", "Interrupt current turn") },
              ),
            )
            .child(
              this.actionPill(
                t,
                "pk-kill",
                "trash",
                tr("终止", "Kill"),
                () => {
                  run("terminal.kill", { terminal: addr });
                  closeOverlay(overlay);
                },
                { danger: true, tip: tr("终止该子智能体进程", "Kill this sub-agent terminal") },
              ),
            ),
        ),
      );
  }

  render(cx) {
    const t = theme();
    const p = props() ?? {};
    const addr = p.terminal;
    const overlay = p.overlay;
    const part = p.part || "header";
    const allTerms = terminals();
    const allPanes = panes();
    const allSpaces = spaces();
    const term = allTerms.find((x) => x.address === addr) ?? null;
    const status = agents().find((a) => a.address === addr)?.status ?? term?.status ?? null;

    if (part === "footer") {
      return this.renderFooter(t, { addr, overlay, term, status }, cx);
    }
    return this.renderHeader(t, { addr, overlay, term, status, allTerms, allPanes, allSpaces });
  }
}
