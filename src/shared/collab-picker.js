import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Popup } from "gpui-base";
import { tr } from "./i18n.js";
import { withAlpha } from "./utils.js";
import {
  findInstalledAgent,
  formatCommandLine,
  formatEffortShort,
  formatModelShortLabel,
  formatModeShort,
  getEffortOptionsForCli,
  getModelOptionsForCli,
  getRunModeOptionsForRole,
  normalizeCliKey,
  resolveCliCommand,
} from "./cli-collab.js";

/**
 * Prevents GPUI Popup `on_mouse_down_out` + trigger `on_click` bounce when clicking an open trigger to close it.
 */
export function createPopupToggleGuard() {
  const closedAt = new Map();
  return {
    markClosed(key) {
      closedAt.set(key, Date.now());
    },
    shouldIgnoreReopen(key) {
      const ts = closedAt.get(key) ?? 0;
      if (ts && Date.now() - ts < 220) {
        closedAt.delete(key);
        return true;
      }
      return false;
    },
  };
}

function renderItemIcon(icon, tint, size, color) {
  if (!icon) return null;
  return tint
    ? svg(icon).size(size).flex_none().text_color(color)
    : image(icon).size(size).flex_none();
}

/**
 * Generic GPUI floating dropdown menu backed by `Popup`.
 */
export function renderSelectDropdown({
  t,
  id,
  open,
  trigger,
  width = 240,
  maxHeight = 220,
  header = null,
  items = [],
  selectedId = "",
  onSelect,
  onClose,
  assetFn,
}) {
  const hasDesc = items.some((it) => Boolean(it.desc));
  const rowH = hasDesc ? 44 : 30;
  const estH = items.length * (rowH + 2) + 4;
  const needsScroll = estH > maxHeight;

  const renderRow = (item, idx) => {
    const active = item.id === selectedId;
    const disabled = Boolean(item.disabled);
    const toneColor = item.danger ? t.blocked : active ? t.accent : t.muted;

    return h_flex()
      .id(`${id}-opt-${idx}`)
      .w_full()
      .min_h(hasDesc ? 40 : 28)
      .px(8)
      .py(hasDesc ? 5 : 4)
      .gap(7)
      .items_center()
      .rounded(6)
      .bg(active ? withAlpha(item.danger ? t.blocked : t.accent, "1c") : "#00000000")
      .when(!disabled, (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(t.hover)),
      )
      .when(Boolean(item.tooltip), (el) => el.tooltip(item.tooltip))
      .when(!disabled, (el) =>
        el.on_click((_e, cx) => {
          onSelect?.(item.id, cx);
        }),
      )
      .when(Boolean(item.icon), (el) => el.child(renderItemIcon(item.icon, item.tint !== false, 13, toneColor)))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(
            h_flex()
              .gap(5)
              .items_center()
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_size(12)
                  .when(active, (el) => el.font_medium())
                  .text_color(disabled ? t.dim : item.danger && active ? t.blocked : active ? t.foreground : t.muted)
                  .child(item.label),
              )
              .when(Boolean(item.fast), (el) => el.child(div().text_size(10).text_color(t.ansi2).child("⚡")))
              .when(Boolean(item.badge), (el) =>
                el.child(
                  div()
                    .px(4)
                    .py(1)
                    .rounded(4)
                    .bg(withAlpha(item.badgeColor || t.accent, "1c"))
                    .text_size(9.5)
                    .text_color(item.badgeColor || t.accent)
                    .child(item.badge),
                ),
              ),
          )
          .when(Boolean(item.desc), (el) =>
            el.child(div().w_full().truncate().text_size(10.5).text_color(t.dim).child(item.desc)),
          ),
      )
      .when(active && Boolean(assetFn), (el) =>
        el.child(svg(assetFn("check")).size(12).flex_none().text_color(item.danger ? t.blocked : t.accent)),
      );
  };

  const listBox = v_flex()
    .id(`${id}-list`)
    .w_full()
    .gap(2)
    .when(needsScroll, (el) => el.h(maxHeight).overflow_y_scrollbar())
    .children(items.map(renderRow));

  const panel = v_flex()
    .id(`${id}-panel`)
    .w(width)
    .mt(4)
    .p(5)
    .gap(4)
    .rounded(9)
    .border_1()
    .border_color(t.border)
    .bg(t.popover)
    .shadow_md()
    .on_mouse_down_out((_e, cx) => onClose?.(cx))
    .on_scroll_wheel((_e, cx) => cx.stop_propagation())
    .when(Boolean(header), (el) =>
      el.child(
        v_flex()
          .w_full()
          .pb(4)
          .border_b(1)
          .border_color(t.border)
          .child(header),
      ),
    )
    .child(listBox);

  return Popup.new(id, trigger).when(open, (el) => el.content(panel));
}

/**
 * Compact role summary pill used as the trigger for `renderRoleConfigPopover`.
 */
export function renderRoleTriggerCard({
  t,
  id,
  role,
  roleLabel,
  cliKey,
  modelId,
  effort,
  mode,
  disabled = false,
  open = false,
  installedAgents = [],
  compact = false,
  assetFn,
  onClick,
}) {
  const ag = cliKey ? findInstalledAgent(installedAgents, cliKey) : null;
  const baseName = disabled ? tr("关闭", "Off") : ag ? ag.name : cliKey || "—";
  const modelShort = !disabled && ag && modelId ? formatModelShortLabel(cliKey, modelId) : "";
  const effortShort = !disabled && ag ? formatEffortShort(effort) : "";
  const isFull = !disabled && role !== "reviewer" && mode === "full";
  const isDecision = !disabled && role === "reviewer";

  return h_flex()
    .id(id)
    .h(26)
    .px(8)
    .gap(5)
    .flex_none()
    .items_center()
    .rounded(7)
    .border_1()
    .border_color(open ? t.accent : isFull ? withAlpha(t.blocked, "66") : t.border)
    .bg(open ? withAlpha(t.accent, "1e") : t.raised)
    .text_size(11.2)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_click(onClick)
    .child(div().text_size(10.5).text_color(t.dim).whitespace_nowrap().child(roleLabel))
    .when(!disabled && Boolean(ag), (el) => el.child(renderItemIcon(ag.icon, ag.tint, 12, t.foreground)))
    .child(
      div()
        .font_medium()
        .whitespace_nowrap()
        .text_color(!disabled && ag ? t.foreground : t.dim)
        .child(baseName),
    )
    .when(Boolean(modelShort) && !compact, (el) =>
      el.child(div().text_size(10.5).whitespace_nowrap().text_color(t.accent).child(`· ${modelShort}`)),
    )
    .when(Boolean(effortShort), (el) =>
      el.child(
        div()
          .px(4)
          .py(1)
          .rounded(4)
          .bg(withAlpha(t.accent, "18"))
          .text_size(9.5)
          .whitespace_nowrap()
          .text_color(t.accent)
          .child(effortShort),
      ),
    )
    .when(isFull, (el) =>
      el.child(
        div()
          .px(4)
          .py(1)
          .rounded(4)
          .bg(withAlpha(t.blocked, "22"))
          .text_size(9.5)
          .font_medium()
          .whitespace_nowrap()
          .text_color(t.blocked)
          .child("FullAccess"),
      ),
    )
    .when(isDecision && Boolean(assetFn), (el) =>
      el.child(svg(assetFn("shield")).size(10.5).flex_none().text_color(t.ansi2)),
    )
    .when(Boolean(assetFn), (el) =>
      el.child(svg(assetFn("chevron-down")).size(10).flex_none().text_color(open ? t.accent : t.dim)),
    );
}

/**
 * Floating Popup configuration panel for a single collab role (CLI, Model, Thinking Effort, Run Mode).
 */
export function renderRoleConfigPopover({
  t,
  idPrefix,
  role,
  roles,
  installedAgents = [],
  modelsLoading = false,
  assetFn,
  onPickCli,
  onPickModel,
  onPickEffort,
  onPickMode,
  onToggleReviewer,
  onRefreshModels,
  onClose,
}) {
  const cliKey = roles[role] || "";
  const normCli = normalizeCliKey(cliKey);
  const curModel = roles.models?.[role] || "";
  const curEffort = roles.efforts?.[role] ?? (role === "reviewer" ? "low" : "");
  const curMode = role === "reviewer" ? "decision" : roles.modes?.[role] || "review";

  const modelCatalog = cliKey ? getModelOptionsForCli(cliKey) : { models: [], defaultModel: "" };
  const effortOpts = getEffortOptionsForCli(cliKey, curModel);
  const modeOpts = getRunModeOptionsForRole(role, cliKey);

  const selectedAg = cliKey ? findInstalledAgent(installedAgents, cliKey) : null;
  const previewCmd = selectedAg
    ? formatCommandLine(resolveCliCommand(selectedAg, role, curModel, { effort: curEffort, mode: curMode }))
    : "";

  const roleTitle =
    role === "planner"
      ? tr("规划者配置 (Planner)", "Planner Config")
      : role === "executor"
        ? tr("执行者配置 (Executor)", "Executor Config")
        : tr("审核者配置 (Reviewer)", "Reviewer Config");

  const sectionLabel = (text, rightEl = null) =>
    h_flex()
      .w_full()
      .items_center()
      .justify_between()
      .child(div().text_size(10.5).font_semibold().text_color(t.dim).child(text))
      .when(Boolean(rightEl), (el) => el.child(rightEl));

  const modelCount = 1 + modelCatalog.models.length;
  const modelListH = Math.min(148, modelCount * 29 + 4);

  return v_flex()
    .id(`${idPrefix}-popover-${role}`)
    .w(332)
    .mt(4)
    .p(10)
    .gap(9)
    .rounded(10)
    .border_1()
    .border_color(t.border)
    .bg(t.popover)
    .shadow_md()
    .on_mouse_down_out((_e, cx) => onClose?.(cx))
    .on_scroll_wheel((_e, cx) => cx.stop_propagation())
    // Header
    .child(
      h_flex()
        .w_full()
        .gap(6)
        .items_center()
        .pb(6)
        .border_b(1)
        .border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(12.2).font_semibold().text_color(t.foreground).child(roleTitle))
        .when(role === "reviewer", (el) =>
          el.child(
            h_flex()
              .id(`${idPrefix}-pop-rev-toggle`)
              .h(22)
              .px(7)
              .items_center()
              .rounded(5)
              .border_1()
              .border_color(!roles.reviewerEnabled ? withAlpha(t.ansi1, "66") : withAlpha(t.ansi2, "66"))
              .bg(!roles.reviewerEnabled ? withAlpha(t.ansi1, "18") : withAlpha(t.ansi2, "18"))
              .text_size(10.5)
              .font_medium()
              .text_color(!roles.reviewerEnabled ? t.ansi1 : t.ansi2)
              .cursor_pointer()
              .hover((s) => s.opacity(0.85))
              .on_click((_e, cx) => onToggleReviewer?.(!roles.reviewerEnabled, cx))
              .child(roles.reviewerEnabled ? tr("已开启", "ON") : tr("已关闭", "OFF")),
          ),
        )
        .when(Boolean(assetFn), (el) =>
          el.child(
            h_flex()
              .id(`${idPrefix}-pop-refresh`)
              .h(22)
              .px(6)
              .gap(4)
              .items_center()
              .rounded(5)
              .border_1()
              .border_color(t.border)
              .bg(t.raised)
              .text_size(10.5)
              .text_color(t.muted)
              .cursor_pointer()
              .tooltip(tr("重新读取各 CLI 模型列表", "Refresh CLI model lists"))
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => onRefreshModels?.(true, cx))
              .child(modelsLoading ? svg(assetFn("spinner")).size(10.5).spin(900) : svg(assetFn("refresh")).size(10.5))
              .child(tr("刷新", "Refresh")),
          ),
        )
        .when(Boolean(assetFn), (el) =>
          el.child(
            div()
              .id(`${idPrefix}-pop-close`)
              .size(22)
              .flex()
              .items_center()
              .justify_center()
              .rounded(5)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => onClose?.(cx))
              .child(svg(assetFn("close")).size(11)),
          ),
        ),
    )
    // 1. CLI Selection
    .child(
      v_flex()
        .w_full()
        .gap(5)
        .child(sectionLabel(tr("CLI 工具", "CLI Tool")))
        .child(
          h_flex()
            .w_full()
            .gap(5)
            .flex_wrap()
            .children(
              installedAgents.map((a) => {
                const active = Boolean(cliKey && findInstalledAgent([a], cliKey));
                return h_flex()
                  .id(`${idPrefix}-pop-cli-${role}-${a.key}`)
                  .h(26)
                  .px(8)
                  .gap(5)
                  .items_center()
                  .rounded(6)
                  .border_1()
                  .border_color(active ? t.accent : t.border)
                  .bg(active ? withAlpha(t.accent, "20") : t.raised)
                  .text_size(11.5)
                  .text_color(active ? t.foreground : t.muted)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => onPickCli?.(role, a.key, cx))
                  .child(renderItemIcon(a.icon, a.tint, 12, active ? t.accent : t.muted))
                  .child(div().whitespace_nowrap().child(a.name));
              }),
            ),
        ),
    )
    // 2. Model Selection (scrollable list, no page crowding)
    .child(
      v_flex()
        .w_full()
        .gap(4)
        .child(
          sectionLabel(
            tr("模型", "Model"),
            modelCatalog.defaultModel
              ? div()
                  .max_w(180)
                  .truncate()
                  .text_size(10)
                  .text_color(t.dim)
                  .child(tr(`默认: ${modelCatalog.defaultModel}`, `Default: ${modelCatalog.defaultModel}`))
              : null,
          ),
        )
        .child(
          v_flex()
            .id(`${idPrefix}-pop-models-${role}`)
            .w_full()
            .when(modelCount > 5, (el) => el.h(modelListH).overflow_y_scrollbar())
            .p(3)
            .gap(2)
            .rounded(7)
            .border_1()
            .border_color(t.border)
            .bg(t.background)
            .child(
              h_flex()
                .id(`${idPrefix}-pop-mod-${role}-def`)
                .w_full()
                .h(26)
                .px(7)
                .gap(6)
                .items_center()
                .rounded(5)
                .bg(!curModel ? withAlpha(t.accent, "1c") : "#00000000")
                .text_size(11.5)
                .text_color(!curModel ? t.foreground : t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => onPickModel?.(role, "", cx))
                .child(div().flex_1().truncate().child(tr("跟随 CLI 默认", "CLI Default")))
                .when(!curModel && Boolean(assetFn), (el) =>
                  el.child(svg(assetFn("check")).size(11.5).flex_none().text_color(t.accent)),
                ),
            )
            .children(
              modelCatalog.models.map((m, idx) => {
                const active = curModel === m.id;
                return h_flex()
                  .id(`${idPrefix}-pop-mod-${role}-${idx}`)
                  .w_full()
                  .h(26)
                  .px(7)
                  .gap(5)
                  .items_center()
                  .rounded(5)
                  .bg(active ? withAlpha(t.accent, "1c") : "#00000000")
                  .text_size(11.5)
                  .text_color(active ? t.foreground : t.muted)
                  .cursor_pointer()
                  .tooltip(m.description ? `${m.id} — ${m.description}` : m.id)
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => onPickModel?.(role, m.id, cx))
                  .child(div().flex_1().min_w(0).truncate().child(m.label || m.id))
                  .when(Boolean(m.fast), (el) => el.child(div().text_size(10).text_color(t.ansi2).child("⚡")))
                  .when(active && Boolean(assetFn), (el) =>
                    el.child(svg(assetFn("check")).size(11.5).flex_none().text_color(t.accent)),
                  );
              }),
            ),
        ),
    )
    // 3. Thinking Effort
    .when(effortOpts.length > 0, (box) =>
      box.child(
        v_flex()
          .w_full()
          .gap(5)
          .child(sectionLabel(tr("思考强度", "Thinking Effort")))
          .child(
            h_flex()
              .w_full()
              .gap(4)
              .flex_wrap()
              .child(
                h_flex()
                  .id(`${idPrefix}-pop-eff-${role}-def`)
                  .h(24)
                  .px(7)
                  .items_center()
                  .rounded(5)
                  .border_1()
                  .border_color(!curEffort ? t.accent : t.border)
                  .bg(!curEffort ? withAlpha(t.accent, "20") : t.raised)
                  .text_size(11)
                  .text_color(!curEffort ? t.foreground : t.muted)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => onPickEffort?.(role, "", cx))
                  .child(tr("默认", "Default")),
              )
              .children(
                effortOpts.map((opt) => {
                  const active = curEffort === opt.id;
                  return h_flex()
                    .id(`${idPrefix}-pop-eff-${role}-${opt.id}`)
                    .h(24)
                    .px(7)
                    .items_center()
                    .rounded(5)
                    .border_1()
                    .border_color(active ? t.accent : t.border)
                    .bg(active ? withAlpha(t.accent, "20") : t.raised)
                    .text_size(11)
                    .text_color(active ? t.foreground : t.muted)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .on_click((_e, cx) => onPickEffort?.(role, opt.id, cx))
                    .child(opt.label);
                }),
              ),
          ),
      ),
    )
    // 4. Run Mode
    .when(modeOpts.length > 0, (box) =>
      box.child(
        v_flex()
          .w_full()
          .gap(5)
          .child(sectionLabel(tr("运行模式", "Run Mode")))
          .when(role === "reviewer", (el) => {
            const opt = modeOpts[0];
            return el.child(
              h_flex()
                .w_full()
                .px(8)
                .py(6)
                .gap(7)
                .items_center()
                .rounded(7)
                .border_1()
                .border_color(withAlpha(t.ansi2, "55"))
                .bg(withAlpha(t.ansi2, "14"))
                .when(Boolean(assetFn), (row) =>
                  row.child(svg(assetFn("shield")).size(13).flex_none().text_color(t.ansi2)),
                )
                .child(
                  v_flex()
                    .flex_1()
                    .min_w(0)
                    .gap(1)
                    .child(div().text_size(11.5).font_medium().text_color(t.ansi2).child(tr(opt.zh, opt.en)))
                    .child(div().text_size(10.2).text_color(t.dim).child(tr(opt.descZh, opt.descEn))),
                ),
            );
          })
          .when(role !== "reviewer", (el) =>
            el.child(
              h_flex()
                .w_full()
                .gap(5)
                .children(
                  modeOpts.map((opt) => {
                    const active = curMode === opt.id;
                    const tone = opt.danger ? t.blocked : t.accent;
                    return v_flex()
                      .id(`${idPrefix}-pop-mode-${role}-${opt.id}`)
                      .flex_1()
                      .min_w(0)
                      .px(8)
                      .py(6)
                      .gap(2)
                      .rounded(7)
                      .border_1()
                      .border_color(active ? tone : t.border)
                      .bg(active ? withAlpha(tone, "1c") : t.raised)
                      .cursor_pointer()
                      .tooltip(tr(opt.descZh, opt.descEn))
                      .hover((s) => s.bg(t.hover))
                      .on_click((_e, cx) => onPickMode?.(role, opt.id, cx))
                      .child(
                        div()
                          .text_size(11.3)
                          .font_medium()
                          .truncate()
                          .text_color(active ? (opt.danger ? t.blocked : t.foreground) : t.muted)
                          .child(tr(opt.zh, opt.en)),
                      )
                      .child(
                        div()
                          .text_size(9.8)
                          .truncate()
                          .text_color(t.dim)
                          .child(
                            opt.id === "full"
                              ? normCli === "codex"
                                ? "FullAccess"
                                : "skip-permissions"
                              : normCli === "codex"
                                ? "workspace-write"
                                : "acceptEdits",
                          ),
                      );
                  }),
                ),
            ),
          ),
      ),
    )
    // Footer preview
    .when(Boolean(previewCmd), (el) =>
      el.child(
        div()
          .w_full()
          .pt(6)
          .border_t(1)
          .border_color(t.border)
          .truncate()
          .text_size(10.5)
          .text_color(t.dim)
          .tooltip(previewCmd)
          .child(previewCmd),
      ),
    );
}
