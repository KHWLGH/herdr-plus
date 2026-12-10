import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, InputState, Input, Popup } from "gpui-base";
import {
  hc,
  exec,
  run,
  theme,
  themes,
  fonts,
  updates,
  telemetry,
  settings,
  layout,
  layoutOptions,
  layouts,
  shared,
  appHome,
  readTextFile,
  writeTextFile,
  playSound,
  props,
  closeOverlay,
  knownAgents,
  notify,
  window,
  checking,
} from "herdr";
import * as herdrMod from "herdr";
import { getLang, isEn, setLang, tr } from "./shared/i18n.js";
import { backoffMultiplier, isWindowVisible } from "./shared/perf-guard.js";
import { withAlpha } from "./shared/utils.js";
import {
  getCollabMcpStatus,
  getCollabStatus,
  getReviewerStatus,
  installCollabMcp,
  removeCollabMcp,
  resetCollabLedger,
  resetReviewerWorker,
} from "./shared/herd-client.js";
import {
  checkCliCollabSkills,
  findInstalledAgent,
  formatCommandLine,
  formatEffortShort,
  getCollabRoles,
  getEffortOptionsForCli,
  getModelOptionsForCli,
  getRunModeOptionsForRole,
  loadCliModels,
  normalizeCliKey,
  normalizeRunMode,
  resolveCliCommand,
  setCollabRoles,
  setReviewerEnabled,
  syncCliCollabSkills,
  syncHcTemplates,
} from "./shared/cli-collab.js";
import { createPopupToggleGuard, renderSelectDropdown } from "./shared/collab-picker.js";

const I = (name) => `mods/plus-settings/assets/${name}.svg`;

const SECTIONS = [
  { id: "look", zh: "外观与语言", en: "Look & Language", icon: "palette" },
  { id: "collab", zh: "多 Agent 协作", en: "Multi-Agent", icon: "layers" },
  ...(window()?.platform === "macos" ? [{ id: "keyboard", zh: "键盘 (Option)", en: "Keyboard (Option)", icon: "keyboard" }] : []),
  { id: "machines", zh: "远程主机与环境", en: "Machines", icon: "server" },
  { id: "alerts", zh: "通知与提示音", en: "Alerts & Sounds", icon: "bell" },
  { id: "updates", zh: "软件更新", en: "Updates", icon: "refresh" },
  { id: "privacy", zh: "隐私与数据", en: "Privacy", icon: "shield" },
];

const LOOKS = {
  "herdr-plus": { zh: "Herdr Plus", en: "Herdr Plus" },
  main: { zh: "Herdr 原版", en: "Herdr" },
  terminals: { zh: "极简终端", en: "Terminals" },
  win98: { zh: "Herdr 98", en: "Herdr 98" },
};

const LAYOUT_OPTION_LABELS = {
  pane_gaps: {
    label: ["分屏间距", "Pane gaps"],
    desc: ["分屏窗格之间的留白间距。", "Space between split panes."],
    choices: { off: ["关闭", "Off"], 4: ["4", "4"], 8: ["8", "8"], 12: ["12", "12"] },
  },
  sidebar_button: {
    label: ["侧栏按钮行为", "Sidebar button"],
    desc: ["点击左上角侧栏按钮时的行为。", "What clicking the sidebar button does."],
    choices: { rail: ["折叠为窄条", "Fold to rail"], hide: ["隐藏", "Hide"] },
  },
  space_marks: {
    label: ["工作区标记", "Space marks"],
    desc: ["工作区在侧边栏中的标识方式。", "How spaces are marked in the sidebar."],
    choices: { color: ["色点", "Color"], letter: ["首字母", "Letter"] },
  },
  helpers: {
    label: ["子智能体助手", "Helpers"],
    desc: ["智能体列表中子助手的默认展开方式，会保留你的手动折叠状态。", "How an agent's helpers start in the agents list. Your own folds are kept."],
    choices: { show: ["展开", "Show"], folded: ["折叠", "Folded"] },
  },
  status_bar: {
    label: ["底部状态栏", "Status bar"],
    desc: ["显示底部状态栏，或隐藏以获得简洁边缘。", "Show the bottom status bar or hide it for a clean Sheet edge."],
    choices: { show: ["显示", "Show"], hide: ["隐藏", "Hide"] },
  },
};

const THEME_LABELS = {
  paper: { zh: "纸张浅色", en: "Paper" },
  daylight: { zh: "日光浅色", en: "Daylight" },
  linen: { zh: "亚麻暖白", en: "Linen" },
  graphite: { zh: "石墨黑", en: "Graphite" },
  ink: { zh: "深墨蓝", en: "Ink" },
  moss: { zh: "苔藓绿", en: "Moss" },
  "atom-one-dark": { zh: "Atom One Dark", en: "Atom One Dark" },
};

const LANGUAGES = [
  ["zh", "简体中文"],
  ["en", "English"],
];

const DEFAULT_FONT = "JetBrains Mono";
const DEFAULT_UI_FONT = "Geist";

function machineStateLabel(st) {
  const clean = String(st ?? "unknown").replace(/[_-]/g, " ");
  const map = {
    connected: ["已连接", "Connected"],
    online: ["在线", "Online"],
    connecting: ["连接中", "Connecting"],
    reconnecting: ["重连中", "Reconnecting"],
    asleep: ["休眠", "Asleep"],
    unreachable: ["无法连接", "Unreachable"],
    "needs login": ["需要登录", "Needs login"],
    unknown: ["未知", "Unknown"],
  };
  const hit = map[clean];
  return hit ? (isEn() ? hit[1] : hit[0]) : clean;
}

export default class PlusSettings extends View {
  init(_props, cx) {
    const asked = props()?.section;
    this.section = SECTIONS.some((s) => s.id === asked) ? asked : "look";
    this.picking = null;
    this.filter = "";
    this.fontInput = this.createFontInput("");
    this.renameInput = InputState.new();
    this.renameInput.on("focus", (_e, cx) => {
      this.renameFocused = true;
      cx.notify();
    });
    this.renameInput.on("blur", (_e, cx) => {
      this.renameFocused = false;
      cx.notify();
    });
    this.renameInput.on("change", (_e, cx) => {
      if (this.machineEdit?.action === "rename") this.machineEdit.name = this.renameInput.value();
      cx.notify();
    });
    this.renameInput.on("submit", (_e, cx) => {
      const edit = this.machineEdit;
      if (edit?.action === "rename") this.machineAction(edit.machine, "rename", cx, edit.name);
    });
    this.person = {};
    this.raw = null;
    this.previews = Object.create(null);
    this.previewsOf = "";
    this.layoutTitles = Object.create(null);
    this.showData = false;
    this.asked = null;
    this.updateChecking = false;
    this.machineList = null;
    this.machineLoading = false;
    this.lastMachineLoadAt = 0;
    this.machineError = null;
    this.machineBusy = {};
    this.machineResults = {};
    this.machineEdit = null;
    this.machineNotice = null;
    this.wslDistros = [];
    this.wslListError = null;
    this.installedClis = (shared("new-menu.agents")?.[""] ?? []).filter((a) => a.installed);
    this.collabSkills = { claude: false, agents: false };
    this.collabStatus = null;
    this.collabMcp = null;
    this.collabBusy = false;
    this.ledgerBusy = false;
    this.mcpBusy = false;
    this.modelsLoading = false;
    this.reviewerStatus = null;
    this.collabGuard = createPopupToggleGuard();
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking()) return;

    cx.spawn(async (cx) => {
      await this.load();
      if (this.section === "machines") await this.loadMachines();
      if (this.section === "collab") await this.loadCollabInfo();
      cx.notify();
    });
    cx.timer.every(300, (cx) => {
      if (!this.asked || !isWindowVisible()) return;
      const updateChecking = updates().checking;
      const now = Date.now();
      if (updateChecking) this.asked = now;
      else if (now - this.asked >= 3000) this.asked = null;
      if (updateChecking !== this.updateChecking || this.asked === null) cx.notify();
      this.updateChecking = updateChecking;
    });
    cx.timer.every(3000, (cx) => {
      if (this.section !== "machines" || !isWindowVisible() || this.machineLoading) return;
      if (Date.now() - this.lastMachineLoadAt < 3000 * backoffMultiplier()) return;
      cx.spawn(async (cx) => {
        const previous = this.machineSnapshot();
        await this.loadMachines();
        if (this.machineSnapshot() !== previous) cx.notify();
      });
    });
  }

  createFontInput(val = "") {
    const inp = InputState.new({
      placeholder: tr("输入字体名称搜索…", "Search font families…"),
      value: val,
    });
    inp.on("change", (_e, cx) => {
      this.filter = this.fontInput.value();
      cx.notify();
    });
    return inp;
  }

  file() {
    return `${appHome()}/settings.json`;
  }

  loadPreviews(names, cx) {
    const key = names.join("\n");
    this.previewsOf = key;
    if (checking()) return;
    cx.spawn(async (cx) => {
      const previews = Object.create(null);
      const titles = Object.create(null);
      for (const name of names) {
        try {
          const { title, preview } = JSON.parse((await readTextFile(`${appHome()}/layouts/${name}.json`)) ?? "{}");
          if (typeof preview === "string" && preview) previews[name] = preview;
          if (typeof title === "string" && title.trim()) titles[name] = title.trim();
        } catch {}
      }
      if (this.previewsOf !== key) return;
      this.previews = previews;
      this.layoutTitles = titles;
      cx.notify();
    });
  }

  async load() {
    this.raw = await readTextFile(this.file());
    try {
      const person = this.raw ? JSON.parse(this.raw) : {};
      this.broken = !person || typeof person !== "object" || Array.isArray(person);
      this.person = this.broken ? {} : person;
    } catch {
      this.person = {};
      this.broken = true;
    }
  }

  change(edit, cx) {
    cx.spawn(async (cx) => {
      const failed = await this.save(edit);
      if (failed) notify({ ...failed, level: "error" });
      cx.notify();
    });
  }

  async save(edit) {
    let error;
    for (let attempt = 0; attempt < 3; attempt++) {
      let next;
      try {
        await this.load();
        if (this.broken) {
          return { title: tr("settings.json 存在语法错误，请先修复", "settings.json has invalid JSON syntax") };
        }
        next = JSON.parse(JSON.stringify(this.person));
        edit(next);
      } catch (e) {
        return { title: tr("无法读取 settings.json", "Failed to read settings.json"), body: String(e?.message ?? e) };
      }
      try {
        await writeTextFile(this.file(), JSON.stringify(next, null, 2) + "\n", this.raw);
        this.person = next;
        return null;
      } catch (e) {
        error = e;
      }
    }
    return { title: tr("未能写入 settings.json", "Failed to write settings.json"), body: String(error?.message ?? error) };
  }

  async loadCollabInfo() {
    try {
      const list = await knownAgents({});
      this.installedClis = list.filter((a) => a.installed);
    } catch {}
    try {
      this.collabSkills = await checkCliCollabSkills();
    } catch {}
    try {
      await loadCliModels({ refresh: false });
    } catch {}
    try {
      this.reviewerStatus = await getReviewerStatus();
    } catch {}
    try {
      this.collabStatus = await getCollabStatus();
    } catch {}
    try {
      this.collabMcp = await getCollabMcpStatus();
    } catch {}
  }

  refreshCollabModels(forceRefresh, cx) {
    if (this.modelsLoading) return;
    this.modelsLoading = true;
    cx.notify();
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

  collab(t, cx) {
    const roles = getCollabRoles(this.installedClis);

    const syncTemplatesAsync = (role, cx) => {
      if (role !== "executor" && role !== "reviewer") return;
      cx.spawn(async (cx) => {
        try {
          await syncHcTemplates({ installedAgents: this.installedClis });
        } catch {}
        cx.notify();
      });
    };

    const labeledControl = (label, ctrl) =>
      v_flex()
        .gap(4)
        .min_w(0)
        .child(div().text_size(11).font_medium().text_color(t.dim).child(label))
        .child(ctrl);

    const dropdownButton = (id, open, text, { icon = null, tint = true, danger = false, minW = 140, maxW = 210, tooltip = null, onClick }) =>
      h_flex()
        .id(id)
        .h(30)
        .min_w(minW)
        .max_w(maxW)
        .px(9)
        .gap(6)
        .items_center()
        .justify_between()
        .rounded(7)
        .border_1()
        .border_color(open ? t.accent : danger ? withAlpha(t.blocked, "66") : t.border)
        .bg(t.raised)
        .cursor_pointer()
        .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
        .hover((s) => s.bg(t.hover))
        .on_click(onClick)
        .child(
          h_flex()
            .flex_1()
            .min_w(0)
            .gap(6)
            .items_center()
            .when(Boolean(icon), (el) =>
              el.child(tint ? svg(icon).size(13).flex_none().text_color(t.foreground) : image(icon).size(13).flex_none()),
            )
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(12.2)
                .text_color(danger ? t.blocked : t.foreground)
                .child(text),
            ),
        )
        .child(svg(I("chevron-down")).size(11.5).flex_none().text_color(open ? t.accent : t.muted));

    const roleGroup = (role, title, about, isReviewer = false) => {
      const cur = roles[role];
      const curModel = roles.models?.[role] || "";
      const curEffort = roles.efforts?.[role] ?? (isReviewer ? "low" : "");
      const curMode = isReviewer ? "decision" : roles.modes?.[role] || "review";

      const selectedAg = cur ? findInstalledAgent(this.installedClis, cur) : null;
      const modelCatalog = cur ? getModelOptionsForCli(cur) : { models: [], defaultModel: "" };
      const effortOpts = getEffortOptionsForCli(cur, curModel);
      const modeOpts = getRunModeOptionsForRole(role, cur);
      const previewCmd = selectedAg
        ? formatCommandLine(resolveCliCommand(selectedAg, role, curModel, { effort: curEffort, mode: curMode }))
        : null;

      // 1. CLI Dropdown
      const cliPickKey = `col-${role}-cli`;
      const cliOpen = this.picking === cliPickKey;
      const cliItems = this.installedClis.map((a) => ({
        id: a.key,
        label: a.name,
        icon: a.icon,
        tint: a.tint,
      }));
      const cliDropdown = renderSelectDropdown({
        t,
        id: `st-dd-${cliPickKey}`,
        open: cliOpen,
        width: 210,
        maxHeight: 220,
        items: cliItems,
        selectedId: selectedAg?.key || cur,
        assetFn: I,
        onSelect: (targetKey, cx) => {
          const cliChanged = normalizeCliKey(roles[role]) !== normalizeCliKey(targetKey);
          setCollabRoles({
            [role]: targetKey,
            ...(isReviewer ? { reviewerEnabled: true } : {}),
            ...(cliChanged ? { models: { [role]: "" } } : {}),
          });
          this.picking = null;
          this.handle.focus();
          cx.notify();
          syncTemplatesAsync(role, cx);
        },
        onClose: (cx) => {
          if (this.picking !== cliPickKey) return;
          this.collabGuard.markClosed(cliPickKey);
          this.picking = null;
          this.handle.focus();
          cx.notify();
        },
        trigger: dropdownButton(`st-btn-${cliPickKey}`, cliOpen, selectedAg?.name || cur || "—", {
          icon: selectedAg?.icon,
          tint: selectedAg?.tint,
          minW: 132,
          maxW: 165,
          onClick: (_e, cx) => {
            if (!cliOpen && this.collabGuard.shouldIgnoreReopen(cliPickKey)) return;
            this.picking = cliOpen ? null : cliPickKey;
            this.handle.focus();
            cx.notify();
          },
        }),
      });

      // 2. Model Dropdown
      const modPickKey = `col-${role}-model`;
      const modOpen = this.picking === modPickKey;
      const selectedModelObj = curModel ? modelCatalog.models.find((m) => m.id === curModel) : null;
      const modDisplay = curModel
        ? selectedModelObj?.label || curModel
        : modelCatalog.defaultModel
          ? tr(`默认 (${modelCatalog.defaultModel})`, `Default (${modelCatalog.defaultModel})`)
          : tr("跟随 CLI 默认", "CLI Default");
      const modItems = [
        {
          id: "",
          label: tr("跟随 CLI 默认", "CLI Default"),
          desc: modelCatalog.defaultModel ? tr(`当前默认: ${modelCatalog.defaultModel}`, `Default: ${modelCatalog.defaultModel}`) : "",
        },
        ...modelCatalog.models.map((m) => ({
          id: m.id,
          label: m.label || m.id,
          fast: Boolean(m.fast),
          desc: m.description || (m.id !== m.label ? m.id : ""),
          tooltip: m.description ? `${m.id} — ${m.description}` : m.id,
        })),
      ];
      const modHeader = h_flex()
        .w_full()
        .px(4)
        .py(2)
        .items_center()
        .justify_between()
        .child(div().text_size(11).font_medium().text_color(t.dim).child(tr("选择模型", "Select Model")))
        .child(
          h_flex()
            .id(`st-mod-refresh-${role}`)
            .h(22)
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
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => this.refreshCollabModels(true, cx))
            .child(this.modelsLoading ? svg(I("spinner")).size(10.5).spin(900) : svg(I("refresh")).size(10.5))
            .child(tr("刷新列表", "Refresh")),
        );
      const modelDropdown = renderSelectDropdown({
        t,
        id: `st-dd-${modPickKey}`,
        open: modOpen,
        width: 290,
        maxHeight: 220,
        header: modHeader,
        items: modItems,
        selectedId: curModel,
        assetFn: I,
        onSelect: (modelId, cx) => {
          setCollabRoles({ models: { [role]: modelId || "" } });
          this.picking = null;
          this.handle.focus();
          cx.notify();
          syncTemplatesAsync(role, cx);
        },
        onClose: (cx) => {
          if (this.picking !== modPickKey) return;
          this.collabGuard.markClosed(modPickKey);
          this.picking = null;
          this.handle.focus();
          cx.notify();
        },
        trigger: dropdownButton(`st-btn-${modPickKey}`, modOpen, modDisplay, {
          minW: 170,
          maxW: 235,
          tooltip: curModel || modDisplay,
          onClick: (_e, cx) => {
            if (!modOpen && this.collabGuard.shouldIgnoreReopen(modPickKey)) return;
            this.picking = modOpen ? null : modPickKey;
            this.handle.focus();
            cx.notify();
          },
        }),
      });

      // 3. Thinking Effort Dropdown
      const effPickKey = `col-${role}-effort`;
      const effOpen = this.picking === effPickKey;
      const effDisplay = curEffort ? formatEffortShort(curEffort) : tr("跟随 CLI 默认", "CLI Default");
      const effortControl = effortOpts.length
        ? renderSelectDropdown({
            t,
            id: `st-dd-${effPickKey}`,
            open: effOpen,
            width: 190,
            maxHeight: 220,
            items: [
              { id: "", label: tr("跟随 CLI 默认", "CLI Default") },
              ...effortOpts.map((o) => ({ id: o.id, label: `${o.label} (${o.id})` })),
            ],
            selectedId: curEffort,
            assetFn: I,
            onSelect: (effId, cx) => {
              setCollabRoles({ efforts: { [role]: effId || "" } });
              this.picking = null;
              this.handle.focus();
              cx.notify();
              syncTemplatesAsync(role, cx);
            },
            onClose: (cx) => {
              if (this.picking !== effPickKey) return;
              this.collabGuard.markClosed(effPickKey);
              this.picking = null;
              this.handle.focus();
              cx.notify();
            },
            trigger: dropdownButton(`st-btn-${effPickKey}`, effOpen, effDisplay, {
              minW: 116,
              maxW: 148,
              onClick: (_e, cx) => {
                if (!effOpen && this.collabGuard.shouldIgnoreReopen(effPickKey)) return;
                this.picking = effOpen ? null : effPickKey;
                this.handle.focus();
                cx.notify();
              },
            }),
          })
        : h_flex()
            .h(30)
            .px(10)
            .items_center()
            .rounded(7)
            .border_1()
            .border_color(t.border)
            .bg(t.background)
            .text_size(12)
            .text_color(t.dim)
            .child(tr("不支持设置", "N/A"));

      // 4. Run Mode Dropdown (or locked Decision-Only pill for Reviewer)
      const modePickKey = `col-${role}-mode`;
      const modeOpen = this.picking === modePickKey;
      let modeControl = null;
      if (isReviewer) {
        const revOpt = modeOpts[0];
        modeControl = h_flex()
          .h(30)
          .px(10)
          .gap(6)
          .items_center()
          .rounded(7)
          .border_1()
          .border_color(withAlpha(t.ansi2, "55"))
          .bg(withAlpha(t.ansi2, "14"))
          .text_size(12)
          .text_color(t.ansi2)
          .tooltip(tr(revOpt.descZh, revOpt.descEn))
          .child(svg(I("shield")).size(12).flex_none().text_color(t.ansi2))
          .child(div().whitespace_nowrap().child(tr(revOpt.zh, revOpt.en)));
      } else if (modeOpts.length > 0) {
        const curModeObj = modeOpts.find((o) => o.id === curMode) ?? modeOpts[0];
        modeControl = renderSelectDropdown({
          t,
          id: `st-dd-${modePickKey}`,
          open: modeOpen,
          width: 280,
          maxHeight: 200,
          items: modeOpts.map((o) => ({
            id: o.id,
            label: tr(o.zh, o.en),
            desc: tr(o.descZh, o.descEn),
            danger: Boolean(o.danger),
          })),
          selectedId: curMode,
          assetFn: I,
          onSelect: (modeId, cx) => {
            setCollabRoles({ modes: { [role]: normalizeRunMode(role, modeId) } });
            this.picking = null;
            this.handle.focus();
            cx.notify();
            syncTemplatesAsync(role, cx);
          },
          onClose: (cx) => {
            if (this.picking !== modePickKey) return;
            this.collabGuard.markClosed(modePickKey);
            this.picking = null;
            this.handle.focus();
            cx.notify();
          },
          trigger: dropdownButton(`st-btn-${modePickKey}`, modeOpen, tr(curModeObj.zh, curModeObj.en), {
            danger: Boolean(curModeObj.danger),
            minW: 150,
            maxW: 200,
            tooltip: tr(curModeObj.descZh, curModeObj.descEn),
            onClick: (_e, cx) => {
              if (!modeOpen && this.collabGuard.shouldIgnoreReopen(modePickKey)) return;
              this.picking = modeOpen ? null : modePickKey;
              this.handle.focus();
              cx.notify();
            },
          }),
        });
      }

      return v_flex()
        .px(16)
        .py(13)
        .gap(10)
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .gap(2)
                .child(div().text_size(13.5).font_medium().text_color(t.foreground).child(title))
                .child(div().text_size(12).line_height("17px").text_color(t.muted).child(about)),
            )
            .when(isReviewer, (el) =>
              el.child(
                this.toggle(t, "st-col-rev-enabled", roles.reviewerEnabled, (_e, cx) => {
                  setReviewerEnabled(!roles.reviewerEnabled);
                  cx.notify();
                  syncTemplatesAsync("reviewer", cx);
                }),
              ),
            ),
        )
        .child(
          h_flex()
            .w_full()
            .gap(10)
            .flex_wrap()
            .items_end()
            .child(labeledControl(tr("CLI 工具", "CLI Tool"), cliDropdown))
            .child(labeledControl(tr("模型", "Model"), modelDropdown))
            .child(labeledControl(tr("思考强度", "Thinking Effort"), effortControl))
            .when(Boolean(modeControl), (el) => el.child(labeledControl(tr("运行模式", "Run Mode"), modeControl))),
        )
        .when(Boolean(previewCmd), (el) =>
          el.child(
            div()
              .w_full()
              .px(8)
              .py(5)
              .rounded(6)
              .bg(t.background)
              .border_1()
              .border_color(t.border)
              .truncate()
              .text_size(11)
              .text_color(t.dim)
              .tooltip(previewCmd)
              .child(previewCmd),
          ),
        );
    };

    const skillsOn = this.collabSkills.claude || this.collabSkills.agents;
    const roleRows = [
      roleGroup(
        "planner",
        tr("规划者 CLI (Planner)", "Planner CLI"),
        tr("负责分析需求、拆解方案并通过 hc 将具体任务派发给执行者。", "Leads planning and delegates scoped tasks to Executor via hc."),
        false,
      ),
      roleGroup(
        "executor",
        tr("执行者 CLI (Executor)", "Executor CLI"),
        tr("自动同步到 herdr-core 模板 `executor.md`，供规划者随时通过 `hc run --bg executor` 调用。", "Synced to herdr-core template `executor.md` for `hc run --bg executor`."),
        false,
      ),
      roleGroup(
        "reviewer",
        tr("审核者 CLI (Reviewer · 默认开启)", "Reviewer CLI (Default ON)"),
        tr("常驻零冷启动审核：免审核且仅限只读决策，自动处理子智能体 blocked 审批门禁。", "Warm persistent Reviewer: no-approval decision-only mode, auto-gates blocked sub-agent prompts."),
        true,
      ),
    ];

    const worker = this.reviewerStatus?.worker;
    const workerSummary = worker?.running
      ? tr(
          `常驻运行中 (${worker.cli}${worker.model ? ` · ${worker.model}` : ""}${worker.effort ? ` · ${formatEffortShort(worker.effort)}` : ""}) · 已审 ${worker.turns}/16 轮 · ${worker.tokens} tokens`,
          `Warm running (${worker.cli}${worker.model ? ` · ${worker.model}` : ""}${worker.effort ? ` · ${worker.effort}` : ""}) · ${worker.turns}/16 turns · ${worker.tokens} tokens`,
        )
      : tr(
          "待机中（协作启动时自动预热，达 16 轮或空闲 10 分钟自动轮换并清理临时会话）",
          "Standby (auto-prewarms when collab starts; auto-rotates & cleans ephemeral session at 16 turns or 10m idle)",
        );

    const reviewerEngineRows = [
      this.row(
        t,
        tr("协同账本与工具响应锚定", "Collab Ledger & Tool Anchors"),
        tr(
          "将规划者的目标、约束、决策与子体状态持久化到 plus-daemon 账本，并在 collab 工具输出末尾附带轻量状态锚点，长会话或上下文压缩后执行 collab brief 即可恢复。",
          "Persists Planner goals, constraints, decisions, and worker states in plus-daemon's ledger and appends compact anchors to collab tool outputs; recover after compaction with collab brief.",
        ),
        this.toggle(t, "st-col-anchor", roles.contextAnchor !== false, (_e, cx) => {
          setCollabRoles({ contextAnchor: !(roles.contextAnchor !== false) });
          cx.notify();
        }),
      ),
      this.row(
        t,
        tr("确定性快路径（安全操作秒批）", "Deterministic Fast-Path"),
        tr("在调用模型前先以规则引擎 <20ms 处理工作区信任、只读/测试白名单及高危命令升级。", "Handles workspace trust, safe read/test commands, and dangerous blacklists in <20ms before invoking the Reviewer LLM."),
        this.toggle(t, "st-rev-fastpath", roles.fastPath, (_e, cx) => {
          setCollabRoles({ fastPath: !roles.fastPath });
          cx.notify();
        }),
      ),
      this.row(
        t,
        tr("常驻审核者上下文与临时会话", "Warm Reviewer Context & Ephemeral Session"),
        workerSummary,
        this.button(t, "st-rev-reset", tr("重置上下文", "Reset Context"), (_e, cx) => {
          cx.spawn(async (cx) => {
            const st = await resetReviewerWorker();
            if (st) this.reviewerStatus = st;
            notify({ title: tr("已重置审核者上下文并清理临时会话", "Reviewer context reset & ephemeral session cleaned"), level: "success", timeout: 2200 });
            cx.notify();
          });
        }),
      ),
    ];

    const syncRows = [
      this.row(
        t,
        tr("同步 hc 协作模板", "Sync hc Role Templates"),
        tr("将当前 CLI 与模型绑定写入 herdr-core templates 目录（executor.md / reviewer.md，并清理旧 explorer.md）。", "Write current CLI & model bindings into herdr-core templates (`executor.md` / `reviewer.md`)."),
        this.button(t, "st-sync-tpl", this.collabBusy ? tr("同步中…", "Syncing…") : tr("立即同步", "Sync Now"), (_e, cx) => {
          if (this.collabBusy) return;
          this.collabBusy = true;
          cx.notify();
          cx.spawn(async (cx) => {
            try {
              const res = await syncHcTemplates({ installedAgents: this.installedClis, force: true });
              notify({
                title: tr("已同步 hc 角色模板", "Synced hc templates"),
                body: `executor → ${res.execCmd}`,
                level: "success",
                timeout: 2400,
              });
            } catch (e) {
              notify({ title: tr("同步失败", "Sync failed"), body: String(e?.message ?? e), level: "error" });
            } finally {
              this.collabBusy = false;
              cx.notify();
            }
          });
        }),
      ),
      this.row(
        t,
        tr("同步 CLI 原生协作 Skill", "Sync Native CLI Collab Skill"),
        tr(
          skillsOn
            ? "已安装至 ~/.claude/skills 与 ~/.agents/skills，普通终端启动的 CLI 也可直接按 hc 协议派活。"
            : "写入 ~/.claude/skills/herdr-collab 与 ~/.agents/skills/herdr-collab，让各 CLI 原生认识 hc 规划-执行-审核协议。",
          skillsOn
            ? "Installed in ~/.claude/skills & ~/.agents/skills so normal CLI sessions know the hc protocol."
            : "Installs herdr-collab skill into ~/.claude/skills & ~/.agents/skills for all CLIs.",
        ),
        this.button(
          t,
          "st-sync-skill",
          skillsOn ? tr("重新同步 Skill", "Resync Skill") : tr("安装协作 Skill", "Install Skill"),
          (_e, cx) => {
            if (this.collabBusy) return;
            this.collabBusy = true;
            cx.notify();
            cx.spawn(async (cx) => {
              try {
                await syncCliCollabSkills({ installedAgents: this.installedClis, force: true });
                await syncHcTemplates({ installedAgents: this.installedClis, force: true });
                this.collabSkills = await checkCliCollabSkills();
                notify({
                  title: tr("CLI 协作 Skill 同步完成", "CLI Collab Skills synced"),
                  body: "~/.claude/skills & ~/.agents/skills",
                  level: "success",
                  timeout: 2600,
                });
              } catch (e) {
                notify({ title: tr("同步失败", "Sync failed"), body: String(e?.message ?? e), level: "error" });
              } finally {
                this.collabBusy = false;
                cx.notify();
              }
            });
          },
        ),
      ),
      this.row(
        t,
        tr("协同账本状态", "Collaboration Ledger"),
        tr(
          `当前已记录 ${this.collabStatus?.ledgers_tracked ?? 0} 个规划者会话账本（包含目标、约束、决策与子体记录，超过 7 天自动清理）。`,
          `Tracking ${this.collabStatus?.ledgers_tracked ?? 0} Planner session ledger(s) (goals, constraints, decisions, and workers; auto-pruned after 7 days).`,
        ),
        this.button(
          t,
          "st-ledger-reset",
          this.ledgerBusy ? tr("处理中…", "Working…") : tr("清空账本", "Clear Ledgers"),
          (_e, cx) => {
            if (this.ledgerBusy) return;
            this.ledgerBusy = true;
            cx.notify();
            cx.spawn(async (cx) => {
              try {
                const res = await resetCollabLedger("");
                const st = await getCollabStatus();
                if (st) this.collabStatus = st;
                notify({
                  title: res
                    ? tr(`已清空协同账本 (${res.removed ?? 0})`, `Cleared collab ledgers (${res.removed ?? 0})`)
                    : tr("plus-daemon 未运行", "plus-daemon unavailable"),
                  level: res ? "info" : "warning",
                  timeout: 2200,
                });
              } finally {
                this.ledgerBusy = false;
                cx.notify();
              }
            });
          },
        ),
      ),
      (() => {
        const mcpTargets = Array.isArray(this.collabMcp?.targets) ? this.collabMcp.targets : [];
        const visibleTargets = mcpTargets.filter((item) => item.installed || item.configured);
        const anyConfigured = mcpTargets.some((item) => item.configured);
        const mcpUrl = this.collabMcp?.endpoint || this.collabStatus?.mcp_endpoint || "http://127.0.0.1:17502/mcp";
        const cliDisplayName = (k) =>
          k === "claude" ? "Claude" : k === "codex" ? "Codex" : k === "antigravity" ? "Antigravity" : k === "opencode" ? "OpenCode" : k;

        const runMcpAction = (mode, targetList, cx) => {
          if (this.mcpBusy) return;
          this.mcpBusy = true;
          cx.notify();
          cx.spawn(async (cx) => {
            try {
              const st = mode === "remove" ? await removeCollabMcp(targetList) : await installCollabMcp(targetList);
              if (st) this.collabMcp = st;
              const failed = (st?.targets ?? []).filter((x) => x.error);
              const configuredNames = (st?.targets ?? [])
                .filter((x) => x.configured)
                .map((x) => cliDisplayName(x.cli));
              if (!st) {
                notify({ title: tr("配置 MCP 失败：plus-daemon 不可用", "MCP setup failed: plus-daemon unavailable"), level: "warning" });
              } else if (failed.length) {
                notify({
                  title: tr("部分 CLI 配置 MCP 失败", "Some CLIs failed MCP setup"),
                  body: failed.map((x) => `${cliDisplayName(x.cli)}: ${x.error}`).join(" · "),
                  level: "warning",
                  timeout: 3600,
                });
              } else if (mode === "remove") {
                notify({
                  title: tr("已移除 herdr-collab MCP 配置", "Removed herdr-collab MCP config"),
                  body: targetList.length ? targetList.map(cliDisplayName).join(" · ") : tr("已从全部 CLI 移除", "Removed from all CLIs"),
                  level: "info",
                  timeout: 2400,
                });
              } else {
                notify({
                  title: tr("已完成 MCP 快速配置", "MCP Quick Setup complete"),
                  body: configuredNames.length ? `${configuredNames.join(" · ")} → ${mcpUrl}` : mcpUrl,
                  level: "success",
                  timeout: 2800,
                });
              }
            } finally {
              this.mcpBusy = false;
              cx.notify();
            }
          });
        };

        return v_flex()
          .px(16)
          .py(13)
          .gap(10)
          .child(
            h_flex()
              .gap(12)
              .items_center()
              .child(
                v_flex()
                  .flex_1()
                  .min_w(0)
                  .gap(2)
                  .child(div().text_size(13.5).font_medium().text_color(t.foreground).child(tr("快速配置 MCP（herdr-collab）", "Quick Configure MCP (herdr-collab)")))
                  .child(
                    div()
                      .text_size(12)
                      .line_height("17px")
                      .text_color(t.muted)
                      .child(
                        tr(
                          `一键将本机 MCP 服务端 (${mcpUrl}) 写入已安装的 CLI，点击下方单个 CLI 标签可单独启用或移除。`,
                          `Register local MCP server (${mcpUrl}) into installed CLIs in one click, or click individual CLI pills below to toggle.`,
                        ),
                      ),
                  ),
              )
              .child(
                h_flex()
                  .gap(6)
                  .flex_none()
                  .items_center()
                  .child(
                    this.button(
                      t,
                      "st-mcp-setup",
                      this.mcpBusy ? tr("配置中…", "Configuring…") : tr("一键配置 MCP", "Quick Setup MCP"),
                      (_e, cx) => runMcpAction("install", [], cx),
                    ),
                  )
                  .when(anyConfigured, (el) =>
                    el.child(
                      this.button(t, "st-mcp-remove", tr("移除全部", "Remove All"), (_e, cx) => runMcpAction("remove", [], cx)),
                    ),
                  )
                  .child(
                    this.button(t, "st-mcp-copy", tr("复制 JSON", "Copy JSON"), (_e, cx) => {
                      const snippet = JSON.stringify(
                        {
                          mcpServers: {
                            "herdr-collab": {
                              type: "http",
                              url: mcpUrl,
                            },
                          },
                        },
                        null,
                        2,
                      );
                      cx?.write_to_clipboard(snippet);
                      notify({
                        title: tr("已复制 MCP 配置 JSON", "Copied MCP JSON config"),
                        body: mcpUrl,
                        level: "success",
                        timeout: 2200,
                      });
                    }),
                  ),
              ),
          )
          .when(visibleTargets.length > 0, (box) =>
            box.child(
              h_flex()
                .gap(6)
                .flex_wrap()
                .items_center()
                .children(
                  visibleTargets.map((item) =>
                    h_flex()
                      .id(`st-mcp-cli-${item.cli}`)
                      .h(26)
                      .px(9)
                      .gap(5)
                      .items_center()
                      .rounded(6)
                      .border_1()
                      .border_color(item.configured ? withAlpha(t.ansi2, "66") : t.border)
                      .bg(item.configured ? withAlpha(t.ansi2, "16") : t.raised)
                      .text_size(11.5)
                      .text_color(item.configured ? t.ansi2 : t.muted)
                      .cursor_pointer()
                      .tooltip(
                        item.configured
                          ? tr(`已配置 (${item.endpoint || mcpUrl})，点击移除`, `Configured (${item.endpoint || mcpUrl}), click to remove`)
                          : tr(`点击为 ${cliDisplayName(item.cli)} 配置 herdr-collab MCP`, `Click to configure herdr-collab MCP for ${cliDisplayName(item.cli)}`),
                      )
                      .hover((s) => s.bg(t.hover))
                      .on_click((_e, cx) => runMcpAction(item.configured ? "remove" : "install", [item.cli], cx))
                      .child(svg(I(item.configured ? "check" : "plus")).size(11))
                      .child(cliDisplayName(item.cli)),
                  ),
                ),
            ),
          );
      })(),
    ];
    return v_flex().w_full().gap(26)
      .child(this.group(t, tr("CLI 角色与模型绑定（动态读取各 CLI）", "CLI Role & Model Binding"), roleRows))
      .child(this.group(t, tr("审核者引擎与上下文控制", "Reviewer Engine & Context Control"), reviewerEngineRows))
      .child(this.group(t, tr("模板与 CLI 原生 Skill 同步", "Templates & Native CLI Skills"), syncRows));
  }

  close() {
    closeOverlay(props().overlay);
  }

  heading(t, text, count) {
    return h_flex().items_center().gap(6).px(2).pb(8).text_size(13).font_semibold().text_color(t.foreground)
      .child(text)
      .when(count !== undefined, (el) => el.child(div().text_color(t.muted).font_medium().child(String(count))));
  }

  caption(t, text) {
    return div().px(2).pt(8).text_size(12).line_height("17px").text_color(t.muted).child(text);
  }

  rows(t, rows) {
    return v_flex().w_full().children(rows.map((row, i) => i ? row.border_t(1).border_color(t.border) : row));
  }

  card(t, rows) {
    return this.rows(t, rows).rounded(11).border_1().border_color(t.border).bg(t.surface);
  }

  group(t, title, rows, caption) {
    return v_flex().w_full()
      .child(this.heading(t, title))
      .child(this.card(t, rows))
      .when(Boolean(caption), (el) => el.child(this.caption(t, caption)));
  }

  row(t, title, about, control) {
    return h_flex()
      .w_full()
      .min_h(52)
      .px(16)
      .py(12)
      .gap(12)
      .items_center()
      .flex_wrap()
      .child(
        v_flex()
          .flex_grow(1)
          .flex_basis(130)
          .min_w(0)
          .gap(3)
          .child(div().text_size(13.5).text_color(t.foreground).child(title))
          .when(Boolean(about), (el) => el.child(div().text_size(12).line_height("17px").text_color(t.muted).child(about))),
      )
      .child(div().flex_none().max_w_full().child(control));
  }

  button(t, id, label, onClick) {
    return div()
      .id(id)
      .flex_none()
      .whitespace_nowrap()
      .px(12)
      .py(5)
      .rounded(7)
      .border_1()
      .border_color(t.border)
      .bg(t.raised)
      .cursor_pointer()
      .text_size(13)
      .text_color(t.foreground)
      .hover((s) => s.bg(t.hover))
      .on_click(onClick)
      .child(label);
  }

  primaryButton(t, id, label, onClick) {
    return div().id(id).px(12).py(5).rounded(7).cursor_pointer().bg(t.accent).text_color(t.accent_foreground)
      .text_size(13).font_semibold().hover((s) => s.opacity(0.9)).on_click(onClick).child(label);
  }

  stepper(t, id, value, onMinus, onPlus) {
    const b = (k, label, f) =>
      div()
        .id(`${id}-${k}`)
        .w(28)
        .h(28)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .text_size(15)
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(f)
        .child(label);
    return h_flex()
      .items_center()
      .rounded(7)
      .border_1()
      .border_color(t.border)
      .bg(t.raised)
      .overflow_hidden()
      .child(b("minus", "\u2212", onMinus))
      .child(div().w(54).text_size(13).text_color(t.foreground).flex().justify_center().child(value))
      .child(b("plus", "+", onPlus));
  }

  toggle(t, id, on, onClick) {
    return div()
      .id(id)
      .w(36)
      .h(20)
      .rounded(10)
      .p(2)
      .cursor_pointer()
      .bg(on ? t.accent : t.hover)
      .flex()
      .when(on, (el) => el.justify_end())
      .on_click(onClick)
      .child(div().w(16).h(16).rounded(8).bg(on ? t.accent_foreground : t.muted));
  }

  languagePicker(t) {
    const cur = getLang();
    return h_flex()
      .p(2)
      .gap(2)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.background)
      .children(
        LANGUAGES.map(([code, label]) =>
          div()
            .id(`st-lang-${code}`)
            .px(12)
            .py(4)
            .rounded(6)
            .text_size(13)
            .cursor_pointer()
            .when(cur === code, (el) => el.bg(t.raised).text_color(t.foreground).border_1().border_color(t.border))
            .when(cur !== code, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
            .on_click((_e, cx) => {
              if (cur === code) return;
              setLang(code);
              const val = this.fontInput?.value() ?? "";
              this.fontInput?.release();
              this.fontInput = this.createFontInput(val);
              cx.notify();
            })
            .child(label),
        ),
      );
  }

  preview(t, name) {
    const row = () => div().flex().flex_row();
    const col = () => div().flex().flex_col();
    const term = (bg = t.background, edge = t.border) => div().flex_1().rounded(2).bg(bg).border_1().border_color(edge);
    const line = (w, c = t.dim) => div().h(3).w(w).flex_none().rounded(2).bg(c);
    const lines = (n, c) => col().gap(4).p(5).children([...Array(n)].map((_, i) => line(i % 2 ? 22 : 32, c)));
    const frame = (el) => el.size_full().rounded(6).overflow_hidden().border_1().border_color(t.border).bg(t.surface);
    if (name === "main") {
      return frame(row()).bg(t.chrome)
        .child(col().w(36).child(lines(4)))
        .child(
          col().flex_1().min_w(0).pr(5).pb(6)
            .child(
              row().h(14).items_end().gap(4).pl(8)
                .child(div().w(24).h(10).rounded_t(3).bg(t.background))
                .child(line(14).self_center()),
            )
            .child(
              row().flex_1().rounded(3).overflow_hidden().bg(t.background)
                .child(col().flex_1().border_r(1).border_color(t.border).child(lines(2)))
                .child(col().flex_1().child(lines(2))),
            ),
        );
    }
    if (name === "terminals") {
      const card = () =>
        col()
          .flex_1()
          .rounded(4)
          .border_1()
          .border_color("#2c2f34")
          .bg("#17191c")
          .child(row().h(7).px(3).items_center().border_b(1).border_color("#25282c").child(line(14, "#5d6168")));
      return frame(col())
        .bg("#131619")
        .p(4)
        .gap(4)
        .child(row().h(10).gap(3).p(1).rounded(4).bg("#1d1f22").child(div().w(30).rounded(3).bg("#34373c").border_1().border_color("#4a4d53")).child(div().w(30)))
        .child(row().flex_1().gap(4).child(card()).child(card()));
    }
    return frame(col()).child(row().h(11).border_b(1).border_color(t.border)).child(row().flex_1().p(4).child(term()));
  }

  pickerTile(t, selected) {
    return v_flex().gap(4).p(3).rounded(8).border_2()
      .border_color(selected ? t.accent : "#00000000")
      .cursor_pointer()
      .hover((s) => s.bg(t.hover));
  }

  layoutTitle(name) {
    const loc = Object.hasOwn(LOOKS, name) ? LOOKS[name] : null;
    return this.layoutTitles[name] ?? (loc ? tr(loc.zh, loc.en) : name);
  }

  layoutThumbnail(t, name, height) {
    const preview = this.previews[name];
    return div().w_full().h(height).overflow_hidden().child(
      preview ? image(preview).w_full().h(height).rounded(6).border_1().border_color(t.border) : this.preview(t, name),
    );
  }

  layoutPicker(t, cx) {
    const current = shared("layout") ?? "main";
    const shipped = Object.keys(LOOKS);
    const rank = (name) => shipped.includes(name) ? shipped.indexOf(name) : shipped.length;
    const names = [...layouts()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    const details = names.includes(current) ? names : [...names, current];
    if (details.join("\n") !== this.previewsOf) this.loadPreviews(details, cx);

    const others = names.filter((name) => name !== current);
    const shown = layout();
    const title = shown?.title?.trim() || this.layoutTitle(current);
    const inUse = tr("使用中", "In use");
    const options = this.layoutOptionRows(t, current, shown, title);
    const active = h_flex().w_full().px(16).py(14).gap(16).items_center().flex_wrap()
      .child(
        this.pickerTile(t, true)
          .id(`st-l-${current}`)
          .w(162)
          .max_w_full()
          .role("button")
          .accessibility_label(tr(`${title}，使用中`, `${title}, in use`))
          .tooltip(title)
          .child(this.layoutThumbnail(t, current, 86)),
      )
      .child(v_flex().flex_grow(1).flex_basis(125).min_w(0).gap(5)
        .child(h_flex().items_center().flex_wrap().gap(8)
          .child(div().text_size(15).font_semibold().text_color(t.foreground).child(title))
          .child(div().px(7).py(2).rounded(6).bg(t.hover).text_size(11).font_medium().text_color(t.accent).child(inUse)))
        .when(!options, (el) => el.child(div().text_size(12).text_color(t.muted).child(tr("此布局没有可配置选项。", "This layout has no options.")))));
    return v_flex().w_full().gap(26)
      .child(this.group(t, tr("布局", "Layout"), options ? [active, options] : [active]))
      .when(others.length > 0, (el) => el.child(v_flex().w_full()
        .child(this.heading(t, tr("其他布局", "Other layouts"), others.length))
        .child(h_flex().w_full().flex_wrap().gap(6)
          .children(others.map((name) => {
            const label = this.layoutTitle(name);
            return this.pickerTile(t, false)
              .id(`st-l-${name}`)
              .w(98)
              .max_w_full()
              .role("button")
              .accessibility_label(label)
              .tooltip(label)
              .on_click((_e, cx) => { run("layout.switch", { name }); cx.notify(); })
              .child(this.layoutThumbnail(t, name, 50))
              .child(div().w_full().truncate().text_size(12).text_color(t.muted).child(label));
          })))));
  }

  layoutOptionRows(t, name, shown, title) {
    const entries = Object.entries(shown?.options ?? {}).filter(([, option]) => option.kind === "switch" || option.kind === "choice");
    if (!entries.length) return null;

    const active = layoutOptions();
    const unavailable = typeof herdrMod.unavailableLayoutOptions === "function" ? herdrMod.unavailableLayoutOptions() : {};
    const change = (key, edit, cx) => this.change((p) => {
      const ensureMap = (value, path) => {
        if (value !== undefined && (!value || typeof value !== "object" || Array.isArray(value))) {
          throw new Error(tr(`${path} 必须是对象`, `${path} must be an object`));
        }
      };
      const all = p.layouts;
      ensureMap(all, "layouts");
      const previous = all && Object.hasOwn(all, name) ? all[name] : undefined;
      ensureMap(previous, `layouts.${name}`);
      const saved = previous && Object.hasOwn(previous, key) ? previous[key] : undefined;
      p.layouts = { ...all, [name]: { ...previous, [key]: edit(saved) } };
    }, cx);

    const rows = entries.map(([key, option]) => {
      const id = `st-opt-${key}`;
      const loc = Object.hasOwn(LAYOUT_OPTION_LABELS, key) ? LAYOUT_OPTION_LABELS[key] : null;
      const label = loc ? tr(...loc.label) : option.label;
      const value = Object.hasOwn(active, key) ? active[key] : option.default;
      const availability = Object.hasOwn(unavailable, key) ? unavailable[key] : null;
      const blocked = availability?.blocked ?? {};
      const missing = [...new Set(Object.values(blocked).flat())].join(", ");
      const baseDesc = loc?.desc ? tr(...loc.desc) : option.description;
      const description = [baseDesc, missing && tr(`需要模块：${missing}。`, `Requires mod: ${missing}.`)].filter(Boolean).join(" ");
      const isSwitch = option.kind === "switch";
      if (isSwitch && !availability) {
        return this.row(t, label, description, this.toggle(t, id, value, (_e, cx) =>
          change(key, (saved) => !(typeof saved === "boolean" ? saved : option.default), cx)));
      }

      const choices = isSwitch
        ? [{ value: "off", label: tr("关闭", "Off") }, { value: "on", label: tr("开启", "On") }]
        : option.choices.map(({ value, label }) => ({
            value,
            label: loc && Object.hasOwn(loc.choices, value) ? tr(...loc.choices[value]) : label,
          }));
      const choose = (next, cx) => change(key, () => isSwitch ? next === "on" : next, cx);
      return this.row(t, label, description, this.segmentedPicker(t, id, choices, availability ? availability.active : value, choose, blocked));
    });

    return v_flex().w_full()
      .child(
        h_flex()
          .px(16)
          .pt(10)
          .gap(8)
          .flex_wrap()
          .items_center()
          .child(div().text_size(12).font_medium().text_color(t.muted).child(tr(`${title} 选项`, `${title} options`)))
          .child(div().text_size(12).text_color(t.muted).child(tr("仅对当前布局生效。", "Only affects this layout."))),
      )
      .child(this.rows(t, rows));
  }

  segmentedPicker(t, id, choices, selected, choose, blocked = {}, maxW = 256) {
    const picker = h_flex().flex_wrap().p(2).gap(2).rounded(8).border_1().border_color(t.border).bg(t.background);
    if (maxW !== null) picker.max_w(maxW);
    return picker.children(choices.map(({ value, label }, index) => {
      const on = selected === value;
      const enabled = !Object.hasOwn(blocked, value);
      return div().id(`${id}-${index}`).max_w(240).truncate().tooltip(label).px(12).py(4).rounded(6).text_size(13)
        .when(on, (el) => el.bg(t.raised).text_color(t.foreground).border_1().border_color(t.border))
        .when(!on, (el) => el.text_color(enabled ? t.muted : t.dim))
        .when(enabled, (el) => el.cursor_pointer()
          .when(!on, (el) => el.hover((s) => s.text_color(t.foreground)))
          .on_click((_e, cx) => choose(value, cx)))
        .child(label);
    }));
  }

  appearancePicker(t) {
    const now = this.person.appearance ?? null;
    const appearances = [
      { value: null, label: tr("跟随系统", "System") },
      { value: "light", label: tr("浅色", "Light") },
      { value: "dark", label: tr("深色", "Dark") },
    ];
    return this.segmentedPicker(t, "st-ap", appearances, now, (value, cx) => this.change((p) => {
      if (value === null) delete p.appearance;
      else p.appearance = value;
    }, cx), {}, null);
  }

  themePicker(t, light) {
    const s = settings();
    const current = light ? s.theme_light : s.theme_dark;
    return h_flex()
      .max_w_full()
      .flex_wrap()
      .gap(6)
      .children(
        themes()
          .filter((x) => Boolean(x.light) === light && (x.name === shared("layout") || !layouts().includes(x.name)))
          .map(({ name, colors: c }) => {
            const on = name === current;
            const loc = THEME_LABELS[name];
            const label = loc ? tr(loc.zh, loc.en) : name.replace(/-/g, " ");
            const dot = (color) => div().w(6).h(6).rounded(3).bg(color);
            return this.pickerTile(t, on)
              .id(`st-t-${name}`)
              .w(90)
              .role("button")
              .accessibility_label(label)
              .aria_selected(on)
              .tooltip(label)
              .on_click((_e, cx) => {
                run("app.theme", { name });
                cx.notify();
              })
              .child(
                v_flex()
                  .h(30)
                  .w_full()
                  .p(5)
                  .gap(3)
                  .justify_end()
                  .rounded(6)
                  .border_1()
                  .border_color(t.border)
                  .bg(c.background)
                  .child(div().h(3).w(36).rounded(2).bg(c.terminal_foreground))
                  .child(h_flex().gap(4).child(dot(c.accent)).child(dot(c.ansi1)).child(dot(c.ansi2)).child(dot(c.ansi3)).child(dot(c.ansi5))),
              )
              .child(
                div().w_full().truncate().text_center().text_size(11).text_color(on ? t.foreground : t.muted).child(label),
              );
          }),
      );
  }

  fontButton(t, which, family, def) {
    const open = this.picking === which;
    const trigger = div()
      .id(`st-f-${which}`)
      .w(200)
      .max_w_full()
      .px(12)
      .py(6)
      .rounded(7)
      .border_1()
      .border_color(open ? t.accent : t.border)
      .bg(t.raised)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.picking = open ? null : which;
        this.filter = "";
        this.fontInput.set_value("");
        if (this.picking) this.fontInput.focus();
        else this.handle.focus();
        cx.notify();
      })
      .child(div().font_family(family).text_size(13.5).text_color(t.foreground).child(family));
    return Popup.new(`st-fp-${which}`, trigger).when(open, (el) => el.content(this.fontList(t, which, def)));
  }

  fontList(t, which, def) {
    const q = this.filter.toLowerCase();
    const matches = fonts().filter((f) => f.toLowerCase().includes(q)).slice(0, 200);
    const choose = (name, cx) => {
      this.change((p) => {
        if (name === null) delete p[which];
        else p[which] = name;
      }, cx);
      this.picking = null;
      this.handle.focus();
      cx.notify();
    };
    const item = (id, label, family, onClick) =>
      div()
        .id(id)
        .px(10)
        .py(5)
        .rounded(6)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(onClick)
        .child(div().font_family(family).text_size(13.5).text_color(t.foreground).child(label));
    return v_flex()
      .id(`st-font-list-${which}`)
      .w(360)
      .on_mouse_down_out((_e, cx) => {
        this.picking = null;
        this.handle.focus();
        cx.notify();
      })
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.background)
      .on_scroll_wheel((_e, cx) => cx.stop_propagation())
      .child(
        div()
          .px(12)
          .py(8)
          .border_b(1)
          .border_color(t.border)
          .text_size(13)
          .child(Input.new(this.fontInput).h(28).text_color(t.foreground)),
      )
      .child(
        div()
          .id(`st-fl-${which}`)
          .h(200)
          .p(4)
          .overflow_y_scrollbar()
          .when(!q, (el) => el.child(item(`st-fd-${which}`, tr(`默认 (${def})`, `Default (${def})`), def, (_e, cx) => choose(null, cx))))
          .children(matches.map((f, i) => item(`st-fi-${which}-${i}`, f, f, (_e, cx) => choose(f, cx)))),
      );
  }

  look(t, cx) {
    const s = settings();
    const p = this.person;
    const same = (a, b) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-4 : a === b);
    const own = (key, composed, def) => !same(p[key] ?? def, composed);
    const size = (key, value, d, cx) => this.change((q) => (q[key] = Math.max(8, Math.min(32, (q[key] ?? value) + d))), cx);
    const step = (key, value, d, lo, hi, cx) =>
      this.change((q) => (q[key] = Math.round(Math.max(lo, Math.min(hi, (q[key] ?? value) + d)) * 100) / 100), cx);
    const ownHint = tr(
      "当前布局已单独指定此项；你的设置将在其他布局中生效。",
      "Overridden by the current layout; your setting applies to other layouts.",
    );
    const fontRow = (which, sizeKey, title, family, def, sizeNow) =>
      this.row(t, title, own(which, family, def) ? ownHint : null,
        h_flex().max_w_full().gap(8).items_center().flex_wrap()
          .child(this.fontButton(t, which, family, def))
          .when(Boolean(sizeKey), (el) => el.child(this.stepper(
            t, `st-${sizeKey}`, `${Math.round(sizeNow)}`,
            (_e, cx) => size(sizeKey, sizeNow, -1, cx),
            (_e, cx) => size(sizeKey, sizeNow, 1, cx),
          ))));
    const weightRow = (key, title, def) => {
      const value = s[key] ?? p[key] ?? def;
      return this.row(t, title, own(key, value, def) ? ownHint : null, this.stepper(
        t, `st-${key}`, String(value),
        (_e, cx) => step(key, value, -100, 100, 900, cx),
        (_e, cx) => step(key, value, 100, 100, 900, cx),
      ));
    };
    const terminalToggle = (key, title, about, def) => {
      const value = p[key] ?? s[key] ?? def;
      return this.row(t, title, about, this.toggle(t, `st-${key}`, value, (_e, cx) =>
        this.change((q) => { q[key] = !(q[key] ?? value); }, cx)));
    };
    const typography = [
      this.row(t, tr("全局缩放", "Zoom"), tr("同时缩放终端、侧栏面板与界面文字。", "Scales terminals, panels, and interface text."),
        h_flex().max_w_full().gap(8).items_center().flex_wrap()
          .child(this.stepper(t, "st-zoom", `${Math.round(s.zoom * 100)}%`, () => run("app.zoom_out"), () => run("app.zoom_in")))
          .child(this.button(t, "st-zoom-reset", tr("重置", "Reset"), () => run("app.zoom_reset")))),
      fontRow("font", "font_size", tr("终端字体", "Terminal font"), s.font_family, DEFAULT_FONT, s.font_size),
      weightRow("font_weight", tr("终端常规字重", "Terminal font weight"), 500),
      weightRow("font_weight_bold", tr("终端粗体字重", "Terminal bold weight"), 700),
      ...[
        ["terminal_line_height", tr("终端行高", "Terminal line height"), 0.8, 2, 0.1],
        ["terminal_cell_width", tr("终端字符宽度", "Terminal cell width"), 0.8, 2, 0.05],
        ["terminal_scroll_speed", tr("终端滚动速度", "Terminal scroll speed"), 0.1, 5, 0.1],
      ].map(([key, title, min, max, increment]) => {
        const value = s[key] ?? p[key] ?? 1;
        const by = (delta) => (_e, cx) => this.change((q) => {
          const snapped = Math.round(((q[key] ?? value) + delta) / increment) * increment;
          q[key] = Math.max(min, Math.min(max, Math.round(snapped * 100) / 100));
        }, cx);
        return this.row(t, title, own(key, value, 1) ? ownHint : null,
          this.stepper(t, `st-${key}`, `${Math.round(value * 100)}%`, by(-increment), by(increment)));
      }),
      terminalToggle("font_ligatures", tr("终端字体连字", "Font ligatures"),
        tr("启用编程字体连字（如 ->、===）。", "Enable programming ligatures such as -> and ===."), false),
      terminalToggle("terminal_rtl", tr("从右到左文本支持", "RTL text support"),
        tr("从右到左显示希伯来语与阿拉伯语文本。", "Render Hebrew and Arabic text from right to left."), false),
      terminalToggle("pane_scrollbars", tr("终端滚动条", "Terminal scrollbars"), null, true),
      terminalToggle("copy_on_select", tr("选中即复制", "Copy on select"), null, true),
      fontRow("ui_font", null, tr("界面字体", "Interface font"), s.ui_font_family, DEFAULT_UI_FONT),
    ];
    return v_flex().w_full().gap(26)
      .child(this.layoutPicker(t, cx))
      .child(this.group(t, tr("主题配色", "Theme"), [
        this.row(t, tr("外观模式", "Appearance"), tr("浅色、深色，或跟随系统当前外观。", "Light or dark, or as your system is now."), this.appearancePicker(t)),
        this.row(t, tr("深色主题", "Dark themes"), null, this.themePicker(t, false)),
        this.row(t, tr("浅色主题", "Light themes"), null, this.themePicker(t, true)),
      ], tr("每个布局独立保存各自的浅色与深色主题。", "Each layout remembers its own light and dark themes.")))
      .child(this.group(t, tr("界面语言", "Language"), [
        this.row(t, tr("显示语言", "Display language"), null, this.languagePicker(t)),
      ]))
      .child(this.group(t, tr("缩放与字体", "Size and fonts"), typography));
  }

  keyboard(t) {
    const choices = [
      ["auto", tr("自动（美式键盘下作为 Alt）", "Auto (Alt on US layouts)")],
      ["on", tr("始终作为 Alt", "Always as Alt")],
      ["off", tr("输入特殊字符", "Type special characters")],
      ["left", tr("左 Option 作为 Alt", "Left Option as Alt")],
      ["right", tr("右 Option 作为 Alt", "Right Option as Alt")],
    ];
    const rows = choices.map(([value, label], i) => {
      const on = (this.person.option_as_alt ?? "auto") === value;
      return h_flex().id(`st-option-${value}`).min_h(52).gap(10).px(16).py(12).items_center()
        .when(i === 0, (el) => el.rounded_t(10))
        .when(i === choices.length - 1, (el) => el.rounded_b(10))
        .cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.change((p) => { p.option_as_alt = value; }, cx))
        .child(div().text_color(on ? t.accent : t.muted).child(on ? "◉" : "○"))
        .child(div().text_size(13.5).text_color(t.foreground).child(label));
    });
    return this.group(t, tr("Option 键行为", "Option Key Behavior"), rows,
      tr("使用 Option 键触发终端快捷键或输入重音及特殊字符。", "Use Option for terminal shortcuts or to type accented and special characters."));
  }

  machineSnapshot() {
    return JSON.stringify([this.machineList, this.machineError, this.wslDistros, this.wslListError]);
  }

  async loadMachines() {
    if (this.machineLoading) return;
    this.machineLoading = true;
    this.lastMachineLoadAt = Date.now();
    try {
      await Promise.all([this.loadWslDistros(), this.loadRemoteMachines()]);
    } finally {
      this.machineLoading = false;
    }
  }

  async loadWslDistros() {
    if (window()?.platform !== "windows") return;
    try {
      const result = await exec("wsl.exe", ["--list", "--quiet"]);
      const clean = (text) => text.replace(/\0/g, "").trim();
      if (result.code !== 0) throw new Error(clean(result.stderr) || clean(result.stdout) || `wsl.exe (${result.code})`);
      const seen = new Set(["docker-desktop", "docker-desktop-data"]);
      this.wslDistros = clean(result.stdout).split(/\r?\n/).map((line) => line.trim()).filter((name) => {
        const key = name.toLowerCase();
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      this.wslListError = null;
    } catch (e) {
      const message = String(e?.message ?? e);
      this.wslListError = tr(`无法列出 WSL 发行版：${message}`, `Could not list WSL distributions: ${message}`);
    }
  }

  async loadRemoteMachines() {
    try {
      const r = await hc(["machine", "ls", "--json"]);
      if (r.code !== 0) throw new Error(r.stderr || r.stdout || tr("无法读取远程主机列表。", "Failed to load machines."));
      const list = JSON.parse(r.stdout).machines;
      if (!Array.isArray(list)) throw new Error(tr("无法读取远程主机列表。", "Failed to load machines."));
      this.machineList = list.filter((m) => !m.temporary);
      this.machineError = null;
    } catch (e) {
      this.machineError = String(e);
    }
  }

  machineAction(machine, action, cx, name) {
    if (this.machineBusy[machine]) return;
    if (action === "rename" && (!name?.trim() || name.trim() === machine)) return;
    this.machineBusy[machine] = action;
    delete this.machineResults[machine];
    this.machineEdit = null;
    this.handle.focus();
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const args = ["machine", action, machine];
        if (action === "rename") args.push(name.trim());
        const r = await hc(args);
        let payload = null;
        try {
          payload = JSON.parse(r.stdout || r.stderr);
        } catch {}
        if (r.code !== 0) throw new Error(payload?.error?.message || (r.stderr || r.stdout || tr("操作失败。", "Action failed.")).trim());
        const message =
          action === "update"
            ? tr(
                `已更新 ${machine}${payload?.version ? ` 至 hc ${payload.version}` : ""}；原有终端继续运行。`,
                `Updated ${machine}${payload?.version ? ` to hc ${payload.version}` : ""}; running terminals stay alive.`,
              )
            : action === "rename"
              ? tr(`已将 ${machine} 重命名为 ${name.trim()}。`, `Renamed ${machine} to ${name.trim()}.`)
              : tr(
                  `已移除 ${machine}；远程端上的终端将继续保持运行。`,
                  `Removed ${machine}; remote terminals will keep running.`,
                );
        if (action === "update") this.machineResults[machine] = { message, ok: true };
        else this.machineNotice = message;
      } catch (e) {
        this.machineResults[machine] = { message: String(e), ok: false };
      } finally {
        delete this.machineBusy[machine];
      }
      await this.loadMachines();
      cx.notify();
    });
  }

  olderCore(remote, local) {
    const parse = (v) => /^(\d+)\.(\d+)\.(\d+)(?:-([^+]+))?(?:\+.*)?$/.exec(v ?? "");
    const a = parse(remote);
    const b = parse(local);
    if (!a || !b) return false;
    for (let i = 1; i <= 3; i++) {
      if (+a[i] !== +b[i]) return +a[i] < +b[i];
    }
    if (!a[4] || !b[4]) return Boolean(a[4] && !b[4]);
    const x = a[4].split(".");
    const y = b[4].split(".");
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      if (x[i] === y[i]) continue;
      if (x[i] === undefined || y[i] === undefined) return x[i] === undefined;
      const xn = /^\d+$/.test(x[i]);
      const yn = /^\d+$/.test(y[i]);
      return xn && yn ? +x[i] < +y[i] : xn !== yn ? xn : x[i] < y[i];
    }
    return false;
  }

  machineRow(t, m, localVersion) {
    const busy = this.machineBusy[m.name];
    const edit = this.machineEdit?.machine === m.name ? this.machineEdit : null;
    const state = machineStateLabel(m.state);
    const color = ["connected", "online"].includes(m.state) ? t.ansi2 : ["connecting", "reconnecting"].includes(m.state) ? t.working : t.blocked;
    const result = this.machineResults[m.name];
    const controls = h_flex().gap(6).items_center().flex_wrap().max_w_full();
    if (busy) {
      controls
        .child(svg(I("spinner")).size(12).text_color(t.working).spin(900))
        .child(
          div()
            .text_size(12)
            .text_color(t.muted)
            .child(
              busy === "update"
                ? tr("正在更新…", "Updating…")
                : busy === "rename"
                  ? tr("正在重命名…", "Renaming…")
                  : tr("正在移除…", "Removing…"),
            ),
        );
    } else {
      if (this.olderCore(m.version, localVersion)) {
        controls.child(this.button(t, `st-m-update-${m.name}`, tr("更新核心", "Update Core"), (_e, cx) => this.machineAction(m.name, "update", cx)));
      }
      for (const [action, label] of [
        ["rename", tr("重命名", "Rename")],
        ["rm", tr("移除", "Remove")],
      ]) {
        controls.child(
          this.button(t, `st-m-${action}-${m.name}`, label, (_e, cx) => {
            this.machineEdit = { machine: m.name, action, name: m.name };
            if (action === "rename") {
              this.renameInput.set_value(m.name);
              this.renameInput.set_selected_range({ start: 0, end: encodeURIComponent(m.name).replace(/%[0-9A-F]{2}/g, "_").length });
              this.renameFocused = true;
              this.renameInput.focus();
            }
            cx.notify();
          }),
        );
      }
    }
    const row = v_flex()
      .w_full()
      .px(16)
      .py(12)
      .gap(8)
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .flex_wrap()
          .child(div().w(7).h(7).flex_none().rounded(4).bg(color))
          .child(
            v_flex()
              .flex_grow(1)
              .flex_basis(130)
              .min_w(0)
              .gap(3)
              .child(div().text_size(13.5).text_color(t.foreground).child(m.name))
              .child(
                div()
                  .text_size(12)
                  .line_height("17px")
                  .text_color(t.muted)
                  .child(`${m.target ?? ""} · ${state} · ${m.version ? `hc ${m.version}` : tr("hc 版本未知", "hc unknown")}`),
              ),
          )
          .when(m.keeps_running_after_logout === false, (el) =>
            el.child(
              div()
                .id(`st-m-logout-${m.name}`)
                .text_color(t.blocked)
                .cursor_pointer()
                .tooltip(tr("断开连接后智能体会停止运行，点击查看解决方案", "Agents stop after disconnect; click for instructions"))
                .on_click(() => {
                  closeOverlay(props()?.overlay);
                  run("mod.open", { name: "plus-machine-add" });
                })
                .child("⚠"),
            ),
          )
          .child(controls.flex_none()),
      );
    if (m.state === "needs_login") {
      const command = `hc machine login ${m.name}`;
      row.child(
        v_flex()
          .gap(5)
          .child(div().text_size(12.5).text_color(t.blocked).child(tr("需要登录，请在终端执行：", "Login required — run in terminal:")))
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).child(command))
              .child(
                this.button(
                  t,
                  `st-m-login-copy-${m.name}`,
                  this.copiedLogin === command ? tr("已复制", "Copied") : tr("复制", "Copy"),
                  (_e, cx) => {
                    cx.write_to_clipboard(command);
                    this.copiedLogin = command;
                    cx.notify();
                  },
                ),
              ),
          ),
      );
    }
    if (busy === "update") {
      row.child(
        div()
          .text_size(12.5)
          .text_color(t.dim)
          .child(tr("正在推送本机 herdr-core，原有终端会继续运行。", "Pushing local herdr-core; running terminals stay alive.")),
      );
    }
    if (edit && !busy) {
      const cancel = this.button(t, `st-m-cancel-${m.name}`, tr("取消", "Cancel"), (_e, cx) => {
        this.machineEdit = null;
        this.handle.focus();
        cx.notify();
      });
      if (edit.action === "rm") {
        row.child(
          v_flex()
            .gap(8)
            .child(
              div()
                .text_size(12.5)
                .text_color(t.muted)
                .child(
                  tr(
                    `确认移除 ${m.name}？远程端正在运行的终端不会终止。`,
                    `Remove ${m.name}? Remote terminals will keep running.`,
                  ),
                ),
            )
            .child(
              h_flex()
                .gap(6)
                .child(cancel)
                .child(this.button(t, `st-m-confirm-${m.name}`, tr("确认移除", "Remove"), (_e, cx) => this.machineAction(m.name, "rm", cx))),
            ),
        );
      } else {
        row.child(
          v_flex()
            .gap(6)
            .child(
              div()
                .text_size(12)
                .text_color(t.dim)
                .child(tr("新主机名称（改名后使用旧前缀的地址将失效）", "New machine name (old address prefix will change)")),
            )
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .child(
                  Input.new(this.renameInput)
                    .flex_1()
                    .min_w(0)
                    .h(32)
                    .px(10)
                    .rounded(7)
                    .border_1()
                    .border_color(this.renameFocused ? t.accent : t.input)
                    .bg(t.background)
                    .text_size(13)
                    .text_color(t.foreground),
                )
                .child(cancel)
                .child(this.button(t, `st-m-save-${m.name}`, tr("保存", "Save"), (_e, cx) => this.machineAction(m.name, "rename", cx, edit.name))),
            ),
        );
      }
    }
    if (result) row.child(div().text_size(12.5).text_color(result.ok ? t.ansi2 : t.blocked).child(result.message));
    return row;
  }

  selectWsl(value, cx) {
    this.picking = null;
    this.handle.focus();
    if ((this.person.wsl ?? null) !== value) {
      this.change((p) => {
        if (value === null) delete p.wsl;
        else p.wsl = value;
      }, cx);
    }
    cx.notify();
  }

  wslButton(t) {
    const open = this.picking === "wsl";
    const label = this.person.wsl ? `${this.person.wsl} (WSL)` : "Windows";
    const trigger = h_flex().id("st-wsl-button").min_w(140).px(12).py(5).gap(8)
      .items_center().justify_between().rounded(7).border_1().border_color(open ? t.accent : t.border)
      .bg(t.raised).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.picking = open ? null : "wsl";
        this.handle.focus();
        cx.notify();
      })
      .child(div().text_size(13).text_color(t.foreground).child(label))
      .child(svg(I("chevron-down")).size(12).text_color(t.muted));
    return Popup.new("st-wsl-popover", trigger).when(open, (el) => el.content(this.wslList(t)));
  }

  wslList(t) {
    const selected = this.person.wsl ?? null;
    const distros = [...this.wslDistros];
    if (typeof selected === "string" && selected) {
      const index = distros.findIndex((name) => name.toLowerCase() === selected.toLowerCase());
      if (index === -1) distros.unshift(selected);
      else distros[index] = selected;
    }
    const choices = [[null, "Windows"], ...distros.map((name) => [name, `${name} (WSL)`])];
    return v_flex().id("st-wsl-list").min_w(140).mt(4).p(4).rounded(8).border_1().border_color(t.border).bg(t.popover).shadow_md()
      .on_mouse_down_out((_e, cx) => {
        if (this.picking !== "wsl") return;
        this.picking = null;
        this.handle.focus();
        cx.notify();
      })
      .children(choices.map(([value, label], index) => {
        const on = selected === value;
        return h_flex().id(`st-wsl-option-${index}`).px(10).py(6).gap(12).items_center().justify_between().rounded(6)
          .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.selectWsl(value, cx))
          .child(div().text_size(13).text_color(on ? t.foreground : t.muted).child(label))
          .when(on, (el) => el.child(svg(I("check")).size(12).text_color(t.accent)));
      }));
  }

  machines(t) {
    const version = updates().core.version;
    const activeWsl = settings()?.wsl ?? null;
    const selectedWsl = this.person.wsl ?? null;
    const hasWsl = window()?.platform === "windows" && (this.wslDistros.length > 0 || Boolean(selectedWsl) || Boolean(activeWsl));
    const pendingRestart = hasWsl && selectedWsl !== activeWsl;
    const target = selectedWsl ?? "Windows";
    const localAbout = [
      activeWsl && `WSL (${activeWsl})`,
      (version || !hasWsl) && tr("已连接", "Connected"),
      version ? `hc ${version}` : tr("hc 版本未知", "hc version unknown"),
      pendingRestart && tr(`重启以切换至 ${target}`, `Restart to switch to ${target}`),
    ].filter(Boolean).join(" · ");
    const statusDot = div().w(7).h(7).rounded(4).bg(t.ansi2);
    const localControl = hasWsl
      ? h_flex().max_w_full().gap(8).items_center().flex_wrap()
          .child(this.wslButton(t))
          .when(pendingRestart, (el) => el.child(this.primaryButton(t, "st-wsl-restart", tr("重启生效", "Restart"), () => run("app.restart"))))
          .when(Boolean(version), (el) => el.child(statusDot))
      : statusDot;
    const rows = [
      this.row(t, tr("本机", "This computer"), localAbout, localControl).id("st-local-machine"),
      ...(hasWsl && this.wslListError ? [this.row(t, "WSL", this.wslListError, div())] : []),
      ...(this.machineList ?? []).map((m) => this.machineRow(t, m, version)),
    ];
    const mesh = this.card(t, [
        h_flex()
          .w_full()
          .min_w(0)
          .px(16)
          .py(12)
          .gap(12)
          .items_center()
          .flex_wrap()
          .child(svg(I("network")).size(16).flex_none().text_color(t.accent))
          .child(
            v_flex()
              .flex_grow(1)
              .flex_basis(130)
              .min_w(0)
              .gap(3)
              .child(
                div()
                  .text_size(13.5)
                  .font_semibold()
                  .text_color(t.foreground)
                  .child(tr("我的设备群 (One-Herd 多机自发现互联)", "My Herd (One-Herd P2P Mesh)")),
              )
              .child(
                div()
                  .text_size(12)
                  .line_height("18px")
                  .text_color(t.muted)
                  .child(
                    tr(
                      "管理群二维码、查看 PeerCenter 拓扑链路延迟、自动挂载与设备吊销。",
                      "Manage join QR codes, inspect PeerCenter link RTT, auto-mounting, and device revocation.",
                    ),
                  ),
              ),
          )
          .child(
            this.button(t, "st-open-herd", tr("打开设备群面板", "Open My Herd"), () => {
              closeOverlay(props()?.overlay);
              run("mod.open", { name: "plus-machine-add" });
            }),
          ),
    ]);
    const footer = v_flex().w_full().px(16).py(12).gap(8)
      .when(this.machineList === null && !this.machineError, (el) =>
        el.child(
          h_flex()
            .gap(8)
            .items_center()
            .child(svg(I("spinner")).size(12).text_color(t.working).spin(900))
            .child(div().text_size(12.5).text_color(t.dim).child(tr("正在读取远程主机…", "Loading machines…"))),
        ),
      )
      .when(this.machineList?.length === 0, (el) =>
        el.child(div().text_size(12.5).text_color(t.muted).child(tr("暂未添加其他远程主机。", "No remote machines added yet."))),
      )
      .when(Boolean(this.machineError), (el) => el.child(div().text_size(12.5).text_color(t.blocked).child(this.machineError)))
      .when(Boolean(this.machineNotice), (el) => el.child(div().text_size(12.5).text_color(t.ansi2).child(this.machineNotice)))
      .child(
        h_flex()
          .child(
            this.button(t, "st-m-add", tr("添加远程主机", "Add Machine"), () => {
              closeOverlay(props()?.overlay);
              run("mod.open", { name: "plus-machine-add" });
            }),
          ),
      );
    return v_flex().w_full().gap(26)
      .child(mesh)
      .child(this.group(t, tr("远程主机与环境", "Machines"), [...rows, footer],
        tr("通过 SSH 连接远程主机，断开连接后终端仍会运行。", "SSH connects to remote machines. Their terminals keep running when you disconnect.")));
  }

  alerts(t) {
    const sounds = this.person.sounds ?? {};
    const on = sounds.enabled !== false;
    const file = (f) => (f ? f.split(/[\\/]/).pop() : tr("Herdr 默认音效", "Herdr default sound"));
    return this.group(t, tr("提示音", "Sounds"), [
      this.row(t, tr("播放提示音", "Play alert sounds"),
        tr("当智能体需要你确认或在后台完成任务时播放音效（角落通知始终显示）。",
          "Play audio cues when an agent needs input or finishes in the background (toasts stay on)."),
        this.toggle(t, "st-sounds", on, (_e, cx) => this.change((p) => (p.sounds = { ...(p.sounds ?? {}), enabled: !on }), cx))),
      this.row(t, tr("智能体待确认时", "When an agent needs input"), file(sounds.blocked), this.button(t, "st-play-blocked", tr("试听", "Play"), () => playSound("blocked"))),
      this.row(t, tr("智能体完成任务时", "When an agent finishes"), file(sounds.done), this.button(t, "st-play-done", tr("试听", "Play"), () => playSound("done"))),
    ], tr("在 settings.json 中将 sounds.done 和 sounds.blocked 指向 MP3 文件，即可自定义提示音。",
      "To use custom sounds, point sounds.done and sounds.blocked in settings.json to your own MP3 files."));
  }

  updates(t) {
    const u = updates();
    const a = u.app ?? {};
    const c = u.core ?? {};
    const mode = u.mode ?? "auto";
    const checks = !u.off_because && u.checks !== false;
    const at = (secs) => {
      const d = new Date(secs * 1000);
      return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    };
    const asked = this.asked && Date.now() - this.asked < 3000;
    const current = !a.ready && !a.available && !c.ready;
    const result = u.checking
      ? null
      : u.checked
        ? `${current ? `${asked ? "✓ " : ""}${tr("已是最新版本。", "Up to date.")} ` : ""}${tr(`上次检查 ${at(u.checked)}。`, `Checked at ${at(u.checked)}.`)}`
        : u.check_failed
          ? tr("暂未完成检查，请检查网络连接后重试。", "No successful check. Check your connection and try again.")
          : mode === "off"
            ? tr("自动检查已关闭。", "Automatic checks are off.")
            : tr("每小时自动检查一次更新。", "Checks for updates every hour.");
    const check = u.checking
      ? div().px(12).py(5).text_size(13).text_color(t.dim).child(tr("正在检查…", "Checking…"))
      : this.button(t, "st-check-updates", tr("立即检查", "Check now"), (_e, cx) => {
          this.asked = Date.now();
          this.updateChecking = updates().checking;
          run("app.check_updates");
          cx.notify();
        });
    const primary = (id, label, f) => this.primaryButton(t, id, label, f);
    const disabled = tr(
      `已通过环境变量 ${u.off_because || "HERDR_APP_NO_UPDATE"} 关闭更新。`,
      `Updates are turned off by ${u.off_because || "HERDR_APP_NO_UPDATE"}.`,
    );
    const ready = !u.off_because && a.updates && a.ready;
    const staged = !ready
      ? null
      : mode === "auto"
        ? tr(`新版本 ${ready} 已就绪，退出或重启时将自动安装。`, `${ready} is ready. It installs when you quit or restart.`)
        : tr(`新版本 ${ready} 已就绪，请重启以安装更新。`, `${ready} is ready. Restart to install it.`);
    let app;
    if (u.off_because) {
      app = [disabled, null];
    } else if (!a.updates) {
      app = [tr("源码构建版本：请通过 Git 拉取更新。", "This build updates with git."), null];
    } else if (a.downloading) {
      app = [
        a.available
          ? tr(`正在下载 ${a.available}…`, `Downloading ${a.available}…`)
          : tr("正在下载更新…", "Downloading…"),
        null,
      ];
    } else if (a.available || a.error) {
      app = [
        a.error
          ? tr(`下载失败：${a.error}`, `Download failed. ${a.error}`)
          : tr(`已有新版本 ${a.available} 可供下载。`, `${a.available} is available.`),
        a.available
          ? primary("st-app-download", a.error ? tr("重试", "Try again") : tr("下载更新", "Download"), () =>
              run("app.download_update"),
            )
          : null,
      ];
    } else {
      app = [null, null];
    }
    const core = u.off_because
      ? [tr("应用内核心更新已关闭。", "In-app core updates are off."), null]
      : c.managed
        ? [
            tr(
              `由 ${c.managed} 托管：请通过包管理器更新。${c.ready ? ` 已有新版本 ${c.ready}。` : ""}`,
              `Managed by ${c.managed}.${c.ready ? ` ${c.ready} is available.` : ""}`,
            ),
            null,
          ]
        : c.updating
          ? [tr("正在更新…你的终端会保持运行。", "Updating… your terminals stay running."), null]
          : c.error
            ? [
                tr(`更新失败：${c.error}`, `The update failed: ${c.error}`),
                primary("st-core-retry", tr("重试", "Retry"), () => run("app.update_core")),
              ]
            : c.ready
              ? [
                  tr(
                    `新版本 ${c.ready} 已就绪，更新期间终端保持运行。`,
                    `${c.ready} is available. Your terminals keep running through the update.`,
                  ),
                  primary("st-core-update", tr("更新 herdr-core", "Update herdr-core"), () => run("app.update_core")),
                ]
              : checks
                ? [null, null]
                : [tr("当前构建不自动检查核心更新。", "This build does not check for new core releases."), null];

    const descriptions = {
      auto: tr("每小时检查一次，并在退出或重启时自动安装已下载的更新。", "Checks hourly and installs downloaded updates when you quit or restart."),
      notify: tr("每小时检查一次，由你决定何时下载与重启。", "Checks hourly. You choose when to download and restart."),
      off: tr("仅在你点击「立即检查」时检查更新。", "Checks only when you choose Check now."),
    };
    const modeChoices = [
      { value: "auto", label: tr("自动", "Automatic") },
      { value: "notify", label: tr("仅提醒", "Notify only") },
      { value: "off", label: tr("关闭", "Off") },
    ];
    return v_flex()
      .w_full()
      .gap(26)
      .when(checks, (el) =>
        el.child(
          this.group(t, tr("更新策略", "Update mode"), [
            this.row(
              t,
              tr("客户端更新", "App updates"),
              descriptions[mode] ?? descriptions.auto,
              this.segmentedPicker(
                t,
                "st-updates",
                modeChoices,
                mode,
                (value, cx) =>
                  this.change((p) => {
                    if (value === "auto") delete p.updates;
                    else p.updates = value;
                  }, cx),
                {},
                null,
              ),
            ),
            this.row(t, tr("检查更新", "Check for updates"), result, check),
          ]),
        ),
      )
      .child(
        this.group(t, tr("Herdr 客户端", "Herdr"), [
          this.row(
            t,
            `Herdr ${a.version ?? ""}`,
            [app[0], staged].filter(Boolean).join(" "),
            h_flex()
              .max_w_full()
              .flex_wrap()
              .gap(8)
              .child(
                this.button(t, "st-whats-new", tr("更新日志", "What's new"), () => {
                  closeOverlay(props()?.overlay);
                  run("app.whats_new");
                }),
              )
              .when(Boolean(app[1]), (el) => el.child(app[1]))
              .when(Boolean(ready), (el) =>
                el.child(primary("st-app-update", tr("重启并更新", "Restart to update"), () => run("app.update"))),
              ),
          ),
        ]),
      )
      .child(
        this.group(
          t,
          tr("herdr-core 后台核心", "herdr-core"),
          [this.row(t, `herdr-core ${c.version ?? ""}`, core[0], core[1] ?? div())],
          tr(
            "herdr-core 负责托管终端进程，更新期间终端会继续运行。",
            "herdr-core keeps terminal processes running during updates.",
          ),
        ),
      );
  }

  report(t, id, title, about, report) {
    const lines = JSON.stringify(report, null, 2).split("\n");
    return v_flex()
      .w_full()
      .px(16)
      .py(12)
      .gap(4)
      .child(div().text_size(13.5).text_color(t.foreground).child(title))
      .when(Boolean(about), (el) => el.child(div().text_size(12.5).text_color(t.dim).child(about)))
      .child(
        v_flex()
          .id(id)
          .mt(4)
          .w_full()
          .p(10)
          .overflow_x_scrollbar()
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .bg(t.background)
          .children(lines.map((l) => div().font_family(DEFAULT_FONT).text_size(12).line_height("17px").text_color(t.muted).whitespace_nowrap().child(l || " "))),
      );
  }

  privacy(t) {
    const s = telemetry();
    const on = s ? s.setting : this.person.telemetry !== false;
    const at = (secs) => new Date(secs * 1000).toLocaleString();
    const why = s?.off_because ? tr(`已通过环境变量关闭：${s.off_because}。`, `Disabled by environment variable: ${s.off_because}.`) : null;
    const rows = [
        this.row(
          t,
          tr("分享匿名使用统计", "Share anonymous usage data"),
          why ??
            tr(
              "每天一次：仅统计使用的智能体、功能、工作区数量及系统/版本信息；绝不采集终端内容、文件名或目录路径。",
              "Once daily: counts of agents, features, spaces, and OS/version only. Never terminal content, filenames, or paths.",
            ),
          this.toggle(t, "st-telemetry", on, (_e, cx) =>
            this.change((p) => {
              if (on) p.telemetry = false;
              else delete p.telemetry;
            }, cx),
          ),
        ),
        this.row(
          t,
          tr("发送的数据内容", "Inspect payload"),
          s && !s.sends
            ? tr("当前为源码构建，不会实际发送；但你仍可查看上报格式。", "Source builds never send telemetry; you can still inspect the format.")
            : tr("查看从本机发出的完整统计数据结构。", "Inspect the exact reports queued or sent from this machine."),
          this.button(t, "st-telemetry-show", this.showData ? tr("收起", "Hide") : tr("查看", "View"), (_e, cx) => {
            this.showData = !this.showData;
            cx.notify();
          }),
        ),
    ];
    let caption;
    if (this.showData && s?.enabled) {
      for (const [i, report] of s.queued.entries()) {
        rows.push(this.report(t, `st-tq-${i}`, tr(`待发送：${report.day}`, `Queued: ${report.day}`),
          tr("稍后将按原样发出。", "Will be sent as shown."), report));
      }
      if (s.draft) rows.push(this.report(t, "st-td", tr("今日草稿", "Today's draft"),
        tr("当天 (UTC) 结束前会持续更新，日终发出。", "Updates through the end of the UTC day."), s.draft));
      if (s.last_sent) rows.push(this.report(t, "st-tl", tr(`上次发送：${s.last_sent.report.day}`, `Last sent: ${s.last_sent.report.day}`),
        tr(`发送于 ${at(s.last_sent.at)}。`, `Sent at ${at(s.last_sent.at)}.`), s.last_sent.report));
    } else if (this.showData) {
      caption = tr("已关闭匿名统计，当前未收集或发送任何数据。", "Telemetry is off. Nothing is collected or sent.");
    }
    return this.group(t, tr("匿名使用统计", "Anonymous Telemetry"), rows, caption);
  }

  render(cx) {
    const t = theme();
    const u = updates();
    const waiting = Boolean(
      u.app?.ready ||
      (u.app?.available && !(u.mode === "auto" && u.app?.downloading)) ||
      (u.core?.ready && !u.core?.managed),
    );
    const viewport = globalThis.window.viewport_size();
    const zoom = settings().zoom ?? 1;
    const compact = viewport.width / zoom < 700;
    const nav = v_flex()
      .min_h_full()
      .p(10)
      .gap(2)
      .child(
        div()
          .px(10)
          .pt(6)
          .pb(12)
          .text_size(16)
          .font_semibold()
          .text_color(t.foreground)
          .child(tr("设置", "Settings")),
      )
      .children(
        SECTIONS.map((s) => {
          const on = s.id === this.section;
          return h_flex()
            .id(`st-s-${s.id}`)
            .gap(10)
            .px(10)
            .py(7)
            .items_center()
            .rounded(7)
            .cursor_pointer()
            .bg(on ? t.raised : "#00000000")
            .hover((st) => st.bg(t.hover))
            .on_click((_e, cx) => {
              this.section = s.id;
              this.picking = null;
              this.machineEdit = null;
              this.handle.focus();
              if (s.id === "machines") {
                cx.spawn(async (cx) => {
                  await this.loadMachines();
                  cx.notify();
                });
              } else if (s.id === "collab") {
                cx.spawn(async (cx) => {
                  await this.loadCollabInfo();
                  cx.notify();
                });
              }
              cx.notify();
            })
            .child(svg(I(s.icon)).size(15).flex_none().text_color(on ? t.accent : t.dim))
            .child(div().flex_1().min_w(0).text_size(compact ? 12.5 : 13.5).text_color(on ? t.foreground : t.muted).child(tr(s.zh, s.en)))
            .when(s.id === "updates" && waiting, (el) => el.child(div().w(7).h(7).rounded(4).bg(t.accent)));
        }),
      );
    return h_flex()
      .id("plus-settings")
      .track_focus(this.handle)
      .when(Boolean(this.picking), (el) =>
        el.on_action("overlay.close", (_e, cx) => {
          this.picking = null;
          this.handle.focus();
          cx.stop_propagation();
          cx.notify();
        }),
      )
      .w_full()
      .h(Math.max(1, Math.min(620, viewport.height * 0.85 / zoom - 2)))
      .min_h(0)
      .items_start()
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        if (this.picking) this.picking = null;
        else if (this.machineEdit) this.machineEdit = null;
        else return this.close();
        this.handle.focus();
        cx.stop_propagation();
        cx.notify();
      })
      .child(
        div().id("st-nav").flex_none().w(compact ? 148 : 190).h_full().min_h(0)
          .border_r(1).border_color(t.border).overflow_y_scrollbar()
          .child(
            nav.child(div().flex_1()).child(
              v_flex().gap(6)
                .child(this.button(t, "st-help", tr("快捷键列表", "Shortcuts"), () => {
                  closeOverlay(props()?.overlay);
                  run("mod.open", { name: "plus-help" });
                }))
                .child(this.button(t, "st-feedback", tr("提交反馈", "Send feedback"), () => {
                  closeOverlay(props()?.overlay);
                  run("app.feedback");
                })),
            ),
          ),
      )
      .child(
        div()
          .relative()
          .flex_1()
          .min_w(0)
          .h_full()
          .child(
            div()
              .id("st-body")
              .size_full()
              .overflow_y_scroll()
              .child(
                div()
                  .w_full()
                  .min_w(0)
                  .px(compact ? 14 : 28)
                  .py(compact ? 16 : 22)
                  .child(
                    this.section === "look"
                      ? this.look(t, cx)
                      : this.section === "collab"
                        ? this.collab(t, cx)
                        : this.section === "keyboard"
                          ? this.keyboard(t)
                          : this.section === "machines"
                            ? this.machines(t)
                            : this.section === "alerts"
                              ? this.alerts(t)
                              : this.section === "privacy"
                                ? this.privacy(t)
                                : this.updates(t),
                  ),
              ),
          )
          .child(Scrollbar.vertical("st-body").mode("always").absolute().inset_0()),
      );
  }
}
