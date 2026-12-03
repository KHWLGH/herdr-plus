import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, InputState, Input, Popup } from "gpui-base";
import {
  hc,
  run,
  theme,
  themes,
  fonts,
  updates,
  telemetry,
  settings,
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
import { getLang, isEn, setLang, tr } from "./shared/i18n.js";
import { backoffMultiplier, isWindowVisible } from "./shared/perf-guard.js";
import { withAlpha } from "./shared/utils.js";
import {
  checkCliCollabSkills,
  findInstalledAgent,
  formatCommandLine,
  getCollabRoles,
  resolveCliCommand,
  setCollabRoles,
  syncCliCollabSkills,
  syncHcTemplates,
} from "./shared/cli-collab.js";

const I = (name) => `mods/plus-settings/assets/${name}.svg`;

const SECTIONS = [
  { id: "look", zh: "外观与语言", en: "Look & Language", icon: "palette" },
  { id: "collab", zh: "多 Agent 协作", en: "Multi-Agent", icon: "layers" },
  ...(window()?.platform === "macos" ? [{ id: "keyboard", zh: "键盘 (Option)", en: "Keyboard (Option)", icon: "keyboard" }] : []),
  { id: "machines", zh: "远程主机", en: "Machines", icon: "server" },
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
    this.previews = {};
    this.previewsOf = "";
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
    this.installedClis = (shared("new-menu.agents")?.[""] ?? []).filter((a) => a.installed);
    this.collabSkills = { claude: false, agents: false };
    this.collabBusy = false;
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
        const previous = JSON.stringify(this.machineList);
        await this.loadMachines();
        if (JSON.stringify(this.machineList) !== previous) cx.notify();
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
    this.previewsOf = names.join("\n");
    if (checking()) return;
    cx.spawn(async (cx) => {
      const found = {};
      for (const name of names) {
        try {
          const preview = JSON.parse((await readTextFile(`${appHome()}/layouts/${name}.json`)) ?? "{}").preview;
          if (typeof preview === "string" && preview) found[name] = preview;
        } catch {}
      }
      this.previews = found;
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
  }

  collab(t, cx) {
    const roles = getCollabRoles(this.installedClis);
    const cliChip = (role, cliObj, active, labelOverride = null, cliKeyOverride = undefined) => {
      const targetKey = cliKeyOverride !== undefined ? cliKeyOverride : cliObj?.key;
      const text = labelOverride ?? cliObj?.name ?? String(targetKey ?? "");
      return h_flex()
        .id(`st-col-${role}-${targetKey ?? "off"}`)
        .h(28)
        .px(10)
        .gap(6)
        .items_center()
        .rounded(7)
        .border_1()
        .border_color(active ? t.accent : t.border)
        .bg(active ? withAlpha(t.accent, "22") : t.raised)
        .text_size(12.2)
        .text_color(active ? t.foreground : t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          setCollabRoles({ [role]: targetKey });
          cx.notify();
          if (role === "executor" || role === "explorer") {
            cx.spawn(async (cx) => {
              try {
                await syncHcTemplates({ installedAgents: this.installedClis });
              } catch {}
              cx.notify();
            });
          }
        })
        .when(Boolean(cliObj?.icon), (el) =>
          el.child(cliObj.tint ? svg(cliObj.icon).size(13).text_color(active ? t.accent : t.muted) : image(cliObj.icon).size(13)),
        )
        .child(text);
    };

    const roleGroup = (role, title, about, allowOff = false) => {
      const cur = roles[role];
      const selectedAg = cur ? findInstalledAgent(this.installedClis, cur) : null;
      const previewCmd = selectedAg ? formatCommandLine(resolveCliCommand(selectedAg, role)) : null;
      return v_flex()
        .py(12)
        .gap(8)
        .border_b(1)
        .border_color(t.border)
        .child(div().text_size(14).text_color(t.foreground).child(title))
        .child(div().text_size(12.5).line_height("18px").text_color(t.dim).child(about))
        .child(
          h_flex()
            .gap(6)
            .flex_wrap()
            .when(allowOff, (el) => el.child(cliChip(role, null, !cur, tr("关闭（不启用）", "Off (Disabled)"), null)))
            .children(
              this.installedClis.map((a) => {
                const active = Boolean(cur && findInstalledAgent([a], cur));
                return cliChip(role, a, active);
              }),
            ),
        )
        .when(Boolean(previewCmd), (el) =>
          el.child(
            div()
              .text_size(11.5)
              .text_color(t.dim)
              .child(tr(`适配命令：${previewCmd}（复用该 CLI 内部模型设置）`, `CLI command: ${previewCmd} (uses CLI's own model config)`)),
          ),
        );
    };

    const skillsOn = this.collabSkills.claude || this.collabSkills.agents;

    return v_flex()
      .w_full()
      .child(this.heading(t, tr("CLI 角色绑定（不写死模型）", "CLI Role Binding (No Hardcoded Models)")))
      .child(
        roleGroup(
          "planner",
          tr("规划者 CLI (Planner)", "Planner CLI"),
          tr("负责分析需求、拆解方案并通过 hc 将具体任务派发给执行者。", "Leads planning and delegates scoped tasks to Executor via hc."),
          false,
        ),
      )
      .child(
        roleGroup(
          "executor",
          tr("执行者 CLI (Executor)", "Executor CLI"),
          tr("自动同步到 herdr-core 模板 `executor.md`，供规划者随时通过 `hc run --bg executor` 调用。", "Synced to herdr-core template `executor.md` for `hc run --bg executor`."),
          false,
        ),
      )
      .child(
        roleGroup(
          "explorer",
          tr("浏览者 CLI (Explorer · 可选)", "Explorer CLI (Optional)"),
          tr("默认关闭以保持双角色极简；开启后自动生成只读模板 `explorer.md`。", "Disabled by default for minimal 2-role flow; enables read-only `explorer.md` when set."),
          true,
        ),
      )
      .child(this.heading(t, tr("模板与 CLI 原生 Skill 同步", "Templates & Native CLI Skills")))
      .child(
        this.row(
          t,
          tr("同步 hc 协作模板", "Sync hc Role Templates"),
          tr("将当前 CLI 绑定写入 herdr-core templates 目录（executor.md / 可选 explorer.md）。", "Write current CLI bindings into herdr-core templates directory."),
          this.button(t, "st-sync-tpl", this.collabBusy ? tr("同步中…", "Syncing…") : tr("立即同步", "Sync Now"), (_e, cx) => {
            if (this.collabBusy) return;
            this.collabBusy = true;
            cx.notify();
            cx.spawn(async (cx) => {
              try {
                const res = await syncHcTemplates({ installedAgents: this.installedClis });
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
      )
      .child(
        this.row(
          t,
          tr("同步 CLI 原生协作 Skill", "Sync Native CLI Collab Skill"),
          tr(
            skillsOn
              ? "已安装至 ~/.claude/skills 与 ~/.agents/skills，普通终端启动的 CLI 也可直接按 hc 协议派活。"
              : "写入 ~/.claude/skills/herdr-collab 与 ~/.agents/skills/herdr-collab，让各 CLI 原生认识 hc 规划-执行协议。",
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
                  await syncCliCollabSkills({ installedAgents: this.installedClis });
                  await syncHcTemplates({ installedAgents: this.installedClis });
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
      );
  }

  close() {
    closeOverlay(props().overlay);
  }

  heading(t, text) {
    return div().pt(6).pb(8).text_size(12).font_semibold().text_color(t.dim).child(text);
  }

  row(t, title, about, control) {
    return h_flex()
      .w_full()
      .gap(16)
      .py(12)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(3)
          .child(div().text_size(14).text_color(t.foreground).child(title))
          .when(Boolean(about), (el) => el.child(div().text_size(12.5).line_height("18px").text_color(t.dim).child(about))),
      )
      .child(div().flex_none().child(control));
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
      return frame(row())
        .child(col().w(42).border_r(1).border_color(t.border).child(lines(4)))
        .child(
          col()
            .flex_1()
            .child(
              row()
                .h(11)
                .gap(2)
                .p(2)
                .border_b(1)
                .border_color(t.border)
                .child(div().w(20).rounded(2).bg(t.accent))
                .child(div().w(16).rounded(2).bg(t.raised))
                .child(div().w(16).rounded(2).bg(t.raised)),
            )
            .child(row().flex_1().p(4).gap(3).child(term()).child(term())),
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

  layoutPicker(t, cx) {
    const current = shared("layout") ?? "main";
    const shipped = Object.keys(LOOKS);
    const rank = (n) => (shipped.includes(n) ? shipped.indexOf(n) : shipped.length);
    const names = [...layouts()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
    if (names.join("\n") !== this.previewsOf) this.loadPreviews(names, cx);
    return h_flex()
      .w_full()
      .flex_wrap()
      .gap(8)
      .children(
        names.map((name) => {
          const on = name === current;
          const loc = LOOKS[name];
          const label = loc ? tr(loc.zh, loc.en) : name;
          return v_flex()
            .id(`st-l-${name}`)
            .w(124)
            .gap(6)
            .p(6)
            .rounded(10)
            .border_2()
            .border_color(on ? t.accent : "#00000000")
            .bg(on ? t.raised : "#00000000")
            .cursor_pointer()
            .hover((s) => s.bg(t.raised))
            .on_click((_e, cx) => {
              run("layout.switch", { name });
              cx.notify();
            })
            .child(
              div()
                .h(62)
                .w_full()
                .overflow_hidden()
                .child(
                  this.previews[name]
                    ? image(this.previews[name]).w_full().h(62).rounded(6).border_1().border_color(t.border)
                    : this.preview(t, name),
                ),
            )
            .child(
              h_flex()
                .gap(5)
                .items_center()
                .child(div().text_size(12.5).text_color(on ? t.foreground : t.muted).child(label))
                .when(on, (el) => el.child(svg(I("check")).size(12).text_color(t.accent))),
            );
        }),
      );
  }

  appearancePicker(t) {
    const now = this.person.appearance ?? null;
    const appearances = [
      [null, tr("跟随系统", "System")],
      ["light", tr("浅色", "Light")],
      ["dark", tr("深色", "Dark")],
    ];
    return h_flex()
      .p(2)
      .gap(2)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.background)
      .children(
        appearances.map(([value, label], idx) =>
          div()
            .id(`st-ap-${idx}`)
            .px(12)
            .py(4)
            .rounded(6)
            .text_size(13)
            .cursor_pointer()
            .when(now === value, (el) => el.bg(t.raised).text_color(t.foreground).border_1().border_color(t.border))
            .when(now !== value, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
            .on_click((_e, cx) =>
              this.change((p) => {
                if (value === null) delete p.appearance;
                else p.appearance = value;
              }, cx),
            )
            .child(label),
        ),
      );
  }

  themePicker(t, light) {
    const s = settings();
    const current = light ? s.theme_light : s.theme_dark;
    return h_flex()
      .w_full()
      .flex_wrap()
      .gap(8)
      .children(
        themes()
          .filter((x) => Boolean(x.light) === light && (x.name === shared("layout") || !layouts().includes(x.name)))
          .map(({ name, colors: c }) => {
            const on = name === current;
            const loc = THEME_LABELS[name];
            const label = loc ? tr(loc.zh, loc.en) : name.replace(/-/g, " ");
            const dot = (color) => div().w(8).h(8).rounded(4).bg(color);
            return v_flex()
              .id(`st-t-${name}`)
              .w(124)
              .gap(6)
              .p(6)
              .rounded(10)
              .border_2()
              .border_color(on ? t.accent : "#00000000")
              .cursor_pointer()
              .hover((s) => s.bg(t.raised))
              .on_click((_e, cx) => {
                run("app.theme", { name });
                cx.notify();
              })
              .child(
                v_flex()
                  .h(46)
                  .w_full()
                  .p(7)
                  .gap(6)
                  .rounded(6)
                  .border_1()
                  .border_color(t.border)
                  .bg(c.background)
                  .child(div().h(4).w(44).rounded(2).bg(c.terminal_foreground))
                  .child(h_flex().gap(4).child(dot(c.accent)).child(dot(c.ansi1)).child(dot(c.ansi2)).child(dot(c.ansi3)).child(dot(c.ansi5))),
              )
              .child(
                h_flex()
                  .w_full()
                  .min_w(0)
                  .gap(5)
                  .items_center()
                  .child(div().min_w(0).truncate().tooltip(label).text_size(12.5).text_color(on ? t.foreground : t.muted).child(label))
                  .when(on, (el) => el.child(svg(I("check")).size(12).flex_none().text_color(t.accent))),
              );
          }),
      );
  }

  fontButton(t, which, family, def) {
    const open = this.picking === which;
    const trigger = div()
      .id(`st-f-${which}`)
      .w(220)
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
      v_flex()
        .w_full()
        .child(
          this.row(
            t,
            title,
            own(which, family, def) ? ownHint : null,
            h_flex()
              .gap(8)
              .items_center()
              .child(this.fontButton(t, which, family, def))
              .when(Boolean(sizeKey), (el) =>
                el.child(
                  this.stepper(
                    t,
                    `st-${sizeKey}`,
                    `${Math.round(sizeNow)}`,
                    (_e, cx) => size(sizeKey, sizeNow, -1, cx),
                    (_e, cx) => size(sizeKey, sizeNow, 1, cx),
                  ),
                ),
              ),
          ),
        );
    const ligOn = Boolean(p.font_ligatures);
    return v_flex()
      .w_full()
      .child(this.heading(t, tr("界面语言 / Language", "Language / 界面语言")))
      .child(
        this.row(
          t,
          tr("显示语言", "Display Language"),
          tr("即时切换 Herdr Plus 所有面板、菜单与命令面板语言，无需重启。", "Switch language across all Herdr Plus panels, menus, and command palette instantly."),
          this.languagePicker(t),
        ),
      )
      .child(div().h(18))
      .child(this.heading(t, tr("界面布局", "Layout")))
      .child(this.layoutPicker(t, cx))
      .child(div().h(18))
      .child(this.heading(t, tr("主题配色", "Theme")))
      .child(
        this.row(
          t,
          tr("外观模式", "Appearance"),
          tr("选择浅色、深色或跟随系统当前外观。", "Choose light, dark, or match your system appearance."),
          this.appearancePicker(t),
        ),
      )
      .child(
        div()
          .pt(12)
          .pb(8)
          .text_size(12.5)
          .text_color(t.dim)
          .child(
            tr(
              "针对当前正在使用的布局生效：每个布局独立保存各自的浅色与深色主题。",
              "Applies to the active layout: each layout remembers its own light and dark themes.",
            ),
          ),
      )
      .child(div().pb(6).text_size(12.5).font_medium().text_color(t.muted).child(tr("深色主题", "Dark Themes")))
      .child(this.themePicker(t, false))
      .child(div().pt(10).pb(6).text_size(12.5).font_medium().text_color(t.muted).child(tr("浅色主题", "Light Themes")))
      .child(this.themePicker(t, true))
      .child(div().h(18))
      .child(this.heading(t, tr("缩放与字体", "Zoom & Fonts")))
      .child(
        this.row(
          t,
          tr("全局缩放", "Interface Zoom"),
          tr("同时缩放终端、侧栏面板与界面文字。", "Scales terminals, panels, and UI typography together."),
          h_flex()
            .gap(8)
            .items_center()
            .child(this.stepper(t, "st-zoom", `${Math.round(s.zoom * 100)}%`, () => run("app.zoom_out"), () => run("app.zoom_in")))
            .child(this.button(t, "st-zoom-reset", tr("重置", "Reset"), () => run("app.zoom_reset"))),
        ),
      )
      .child(fontRow("font", "font_size", tr("终端字体", "Terminal Font"), s.font_family, DEFAULT_FONT, s.font_size))
      .child(
        this.row(
          t,
          tr("终端字体连字", "Font Ligatures"),
          tr("启用编程字体连字特性（如 ->、=== 连写）。", "Enable programming ligatures such as -> and ===."),
          this.toggle(t, "st-ligatures", ligOn, (_e, cx) =>
            this.change((q) => {
              q.font_ligatures = !ligOn;
            }, cx),
          ),
        ),
      )
      .child(
        this.row(
          t,
          tr("终端字重", "Terminal Font Weight"),
          own("font_weight", s.font_weight, 500)
            ? ownHint
            : tr(
                `粗体字重为 ${s.font_weight_bold ?? 700}（可在 settings.json 配置 font_weight_bold）。`,
                `Bold weight is ${s.font_weight_bold ?? 700} (set font_weight_bold in settings.json).`,
              ),
          this.stepper(
            t,
            "st-font_weight",
            `${s.font_weight}`,
            (_e, cx) => step("font_weight", s.font_weight, -100, 100, 900, cx),
            (_e, cx) => step("font_weight", s.font_weight, 100, 100, 900, cx),
          ),
        ),
      )
      .children(
        [
          ["terminal_line_height", tr("终端行高", "Line Height"), 0.8, 2, 0.1],
          ["terminal_cell_width", tr("终端字符宽度", "Cell Width"), 0.8, 2, 0.05],
          ["terminal_scroll_speed", tr("终端滚动速度", "Scroll Speed"), 0.1, 5, 0.1],
        ].map(([key, title, min, max, st]) => {
          const by = (d) => (_e, cx) =>
            this.change((q) => (q[key] = Math.max(min, Math.min(max, Math.round(Math.round(((q[key] ?? s[key]) + d) / st) * st * 100) / 100))), cx);
          return this.row(
            t,
            title,
            own(key, s[key], 1) ? ownHint : null,
            this.stepper(t, `st-${key}`, `${Math.round(s[key] * 100)}%`, by(-st), by(st)),
          );
        }),
      )
      .child(fontRow("ui_font", null, tr("界面字体", "UI Font"), s.ui_font_family, DEFAULT_UI_FONT));
  }

  keyboard(t) {
    const choices = [
      ["auto", tr("自动（美式键盘下作为 Alt）", "Auto (Alt on US layouts)")],
      ["on", tr("始终作为 Alt", "Always as Alt")],
      ["off", tr("输入特殊字符", "Type special characters")],
      ["left", tr("左 Option 作为 Alt", "Left Option as Alt")],
      ["right", tr("右 Option 作为 Alt", "Right Option as Alt")],
    ];
    return v_flex()
      .w_full()
      .child(this.heading(t, tr("Option 键行为", "Option Key Behavior")))
      .child(
        div()
          .pb(12)
          .text_size(13)
          .text_color(t.dim)
          .child(
            tr(
              "选择将 Option 键用作终端快捷键 (Alt)，或用于输入重音及特殊字符。",
              "Choose whether Option acts as terminal Alt or types accented/special characters.",
            ),
          ),
      )
      .children(
        choices.map(([value, label]) => {
          const on = (this.person.option_as_alt ?? "auto") === value;
          return h_flex()
            .id(`st-option-${value}`)
            .gap(10)
            .px(12)
            .py(10)
            .rounded(7)
            .items_center()
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) =>
              this.change((p) => {
                p.option_as_alt = value;
              }, cx),
            )
            .child(div().text_color(on ? t.accent : t.muted).child(on ? "◉" : "○"))
            .child(div().text_size(14).text_color(t.foreground).child(label));
        }),
      );
  }

  async loadMachines() {
    if (this.machineLoading) return;
    this.machineLoading = true;
    this.lastMachineLoadAt = Date.now();
    try {
      const r = await hc(["machine", "ls", "--json"]);
      if (r.code !== 0) throw new Error(r.stderr || r.stdout || tr("无法读取远程主机列表。", "Failed to load machines."));
      const list = JSON.parse(r.stdout).machines;
      if (!Array.isArray(list)) throw new Error(tr("无法读取远程主机列表。", "Failed to load machines."));
      this.machineList = list.filter((m) => !m.temporary);
      this.machineError = null;
    } catch (e) {
      this.machineError = String(e);
    } finally {
      this.machineLoading = false;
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
    const controls = h_flex().gap(6).items_center();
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
      .py(12)
      .gap(8)
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .child(div().w(7).h(7).flex_none().rounded(4).bg(color))
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(3)
              .child(div().text_size(14).text_color(t.foreground).child(m.name))
              .child(
                div()
                  .text_size(12.5)
                  .text_color(t.dim)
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

  machines(t) {
    const version = updates().core.version;
    return v_flex()
      .w_full()
      .child(this.heading(t, tr("多机互联与远程主机", "Multi-Machine & Remote Hosts")))
      .child(
        div()
          .pb(10)
          .text_size(12.5)
          .line_height("18px")
          .text_color(t.dim)
          .child(
            tr(
              "支持 One-Herd 一码入群去中心化无感互联（免公网 VPS / 免虚拟网卡驱动）及传统 SSH 服务器直连。",
              "Connect peers seamlessly via One-Herd userspace P2P mesh (zero VPS / zero TUN driver) or standard SSH.",
            ),
          ),
      )
      .child(
        h_flex()
          .w_full()
          .min_w(0)
          .mb(10)
          .p(12)
          .gap(12)
          .items_center()
          .rounded(9)
          .border_1()
          .border_color(t.border)
          .bg(t.raised)
          .child(svg(I("network")).size(16).flex_none().text_color(t.accent))
          .child(
            v_flex()
              .flex_1()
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
      )
      .child(
        this.row(
          t,
          tr("本机", "Local Machine"),
          `${tr("已连接", "Connected")} · ${version ? `hc ${version}` : tr("hc 版本未知", "hc unknown")}`,
          div().w(7).h(7).rounded(4).bg(t.ansi2),
        ),
      )
      .children((this.machineList ?? []).map((m) => this.machineRow(t, m, version)))
      .when(this.machineList === null && !this.machineError, (el) =>
        el.child(
          h_flex()
            .py(14)
            .gap(8)
            .items_center()
            .child(svg(I("spinner")).size(12).text_color(t.working).spin(900))
            .child(div().text_size(12.5).text_color(t.dim).child(tr("正在读取远程主机…", "Loading machines…"))),
        ),
      )
      .when(this.machineList?.length === 0, (el) =>
        el.child(div().py(14).text_size(12.5).text_color(t.dim).child(tr("暂未添加其他远程主机。", "No remote machines added yet."))),
      )
      .when(Boolean(this.machineError), (el) => el.child(div().py(10).text_size(12.5).text_color(t.blocked).child(this.machineError)))
      .when(Boolean(this.machineNotice), (el) => el.child(div().py(10).text_size(12.5).text_color(t.ansi2).child(this.machineNotice)))
      .child(
        h_flex()
          .pt(16)
          .child(
            this.button(t, "st-m-add", tr("添加远程主机", "Add Machine"), () => {
              closeOverlay(props()?.overlay);
              run("mod.open", { name: "plus-machine-add" });
            }),
          ),
      );
  }

  alerts(t) {
    const sounds = this.person.sounds ?? {};
    const on = sounds.enabled !== false;
    const file = (f) => (f ? f.split(/[\\/]/).pop() : tr("Herdr 默认音效", "Herdr default sound"));
    return v_flex()
      .w_full()
      .child(this.heading(t, tr("提示音", "Sounds")))
      .child(
        this.row(
          t,
          tr("播放提示音", "Play alert sounds"),
          tr(
            "当智能体需要你确认或在后台完成任务时播放音效（角落通知始终显示）。",
            "Play audio cues when an agent needs input or finishes in the background (toasts stay on).",
          ),
          this.toggle(t, "st-sounds", on, (_e, cx) => this.change((p) => (p.sounds = { ...(p.sounds ?? {}), enabled: !on }), cx)),
        ),
      )
      .child(this.row(t, tr("智能体待确认时", "When an agent needs input"), file(sounds.blocked), this.button(t, "st-play-blocked", tr("试听", "Play"), () => playSound("blocked"))))
      .child(this.row(t, tr("智能体完成任务时", "When an agent finishes"), file(sounds.done), this.button(t, "st-play-done", tr("试听", "Play"), () => playSound("done"))))
      .child(
        div()
          .pt(12)
          .text_size(12.5)
          .line_height("18px")
          .text_color(t.dim)
          .child(
            tr(
              "想使用自定义提示音？在 settings.json 中将 sounds.done 和 sounds.blocked 指向你的 MP3 文件即可。",
              "Want custom sounds? Point sounds.done and sounds.blocked in settings.json to your own MP3 files.",
            ),
          ),
      );
  }

  updates(t) {
    const u = updates();
    const at = (secs) => {
      const d = new Date(secs * 1000);
      return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    };
    const checked = u.checked ? tr(` 上次检查 ${at(u.checked)}。`, ` Last checked at ${at(u.checked)}.`) : "";
    const result = u.checking
      ? tr("正在检查更新…", "Checking for updates…")
      : u.checked
        ? tr(`已是最新版本。${checked}`, `Up to date.${checked}`)
        : tr("暂未完成检查，请检查网络连接后重试。", "Not checked yet — check your connection and try again.");
    const asked = this.asked && Date.now() - this.asked < 3000;
    const check = (id) =>
      !u.checks
        ? null
        : u.checking && this.asked
          ? div().px(12).py(5).text_size(13).text_color(t.dim).child(tr("正在检查…", "Checking…"))
          : asked && u.checked && !u.checking
            ? div().px(12).py(5).text_size(13).text_color(t.ansi2).child(tr("✓ 已是最新", "✓ Up to date"))
            : this.button(t, id, tr("立即检查", "Check now"), (_e, cx) => {
                this.asked = Date.now();
                this.updateChecking = updates().checking;
                run("app.check_updates");
                cx.notify();
              });
    const primary = (id, label, f) =>
      div()
        .id(id)
        .px(12)
        .py(5)
        .rounded(7)
        .cursor_pointer()
        .bg(t.accent)
        .text_color(t.accent_foreground)
        .text_size(13)
        .font_semibold()
        .hover((s) => s.opacity(0.9))
        .on_click(f)
        .child(label);
    const app = !u.app.updates
      ? [tr("源码构建版本：请通过 Git 拉取更新。", "Built from source — pull updates via Git."), null]
      : u.app.ready
        ? [
            tr(`新版本 ${u.app.ready} 已就绪，可立即重启更新（或退出时自动更新）。`, `Version ${u.app.ready} is ready to install on restart.`),
            primary("st-app-update", tr("重启并更新", "Restart & Update"), () => run("app.update")),
          ]
        : [result, check("st-check-app")];
    const c = u.core;
    const core = c.managed
      ? [
          tr(
            `由 ${c.managed} 托管：请通过包管理器更新。${c.ready ? ` 已有新版本 ${c.ready}。` : ""}`,
            `Managed by ${c.managed}: update via your package manager.${c.ready ? ` ${c.ready} available.` : ""}`,
          ),
          u.checks ? check("st-check-core") : null,
        ]
      : c.updating
        ? [tr("正在更新…你的终端会保持运行。", "Updating… your terminals stay running."), null]
        : c.error
          ? [tr(`更新失败：${c.error}`, `Update failed: ${c.error}`), primary("st-core-retry", tr("重试", "Retry"), () => run("app.update_core"))]
          : c.ready
            ? [
                tr(`新版本 ${c.ready} 已就绪，更新期间终端保持运行。`, `Version ${c.ready} is ready; terminals stay alive during update.`),
                primary("st-core-update", tr("更新 herdr-core", "Update herdr-core"), () => run("app.update_core")),
              ]
            : u.checks
              ? [result, check("st-check-core")]
              : [tr("未检查：源码构建版本不自动检查更新。", "Not checked: source builds do not auto-check updates."), null];
    return v_flex()
      .w_full()
      .child(this.heading(t, tr("Herdr 客户端", "Herdr App")))
      .child(
        this.row(
          t,
          `Herdr ${u.app.version}`,
          app[0],
          h_flex()
            .gap(8)
            .flex_none()
            .child(
              this.button(t, "st-whats-new", tr("更新日志", "What's New"), () => {
                closeOverlay(props()?.overlay);
                run("app.whats_new");
              }),
            )
            .when(Boolean(app[1]), (el) => el.child(app[1])),
        ),
      )
      .child(div().h(18))
      .child(this.heading(t, tr("herdr-core 后台核心", "herdr-core Daemon")))
      .child(this.row(t, `herdr-core ${c.version ?? ""}`, core[0], core[1] ?? div()))
      .child(
        div()
          .pt(12)
          .text_size(12.5)
          .line_height("18px")
          .text_color(t.dim)
          .child(
            tr(
              "Herdr 每小时自动检测客户端与核心更新；herdr-core 负责托管终端进程，更新过程不会中断正在运行的终端。",
              "Herdr checks for app and core updates hourly; herdr-core hosts terminal processes so updates keep terminals alive.",
            ),
          ),
      );
  }

  report(t, id, title, about, report) {
    const lines = JSON.stringify(report, null, 2).split("\n");
    return v_flex()
      .w_full()
      .pt(14)
      .gap(4)
      .child(div().text_size(13.5).text_color(t.foreground).child(title))
      .when(Boolean(about), (el) => el.child(div().text_size(12.5).text_color(t.dim).child(about)))
      .child(
        v_flex()
          .id(id)
          .mt(4)
          .w_full()
          .p(10)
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
    const body = v_flex()
      .w_full()
      .child(this.heading(t, tr("匿名使用统计", "Anonymous Telemetry")))
      .child(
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
      )
      .child(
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
      );
    if (!this.showData) return body;
    if (!s?.enabled) {
      return body.child(
        div()
          .pt(14)
          .text_size(13)
          .text_color(t.dim)
          .child(tr("已关闭匿名统计，当前未收集或发送任何数据。", "Telemetry is off; nothing is collected or sent.")),
      );
    }
    return body
      .children(
        s.queued.map((r, i) =>
          this.report(t, `st-tq-${i}`, tr(`待发送：${r.day}`, `Queued: ${r.day}`), tr("稍后将按原样发出。", "Will be sent as shown."), r),
        ),
      )
      .when(Boolean(s.draft), (el) =>
        el.child(
          this.report(
            t,
            "st-td",
            tr("今日草稿", "Today's draft"),
            tr("当天 (UTC) 结束前会持续更新，日终发出。", "Updates through the end of the UTC day."),
            s.draft,
          ),
        ),
      )
      .when(Boolean(s.last_sent), (el) =>
        el.child(
          this.report(
            t,
            "st-tl",
            tr(`上次发送：${s.last_sent.report.day}`, `Last sent: ${s.last_sent.report.day}`),
            tr(`发送于 ${at(s.last_sent.at)}。`, `Sent at ${at(s.last_sent.at)}.`),
            s.last_sent.report,
          ),
        ),
      );
  }

  render(cx) {
    const t = theme();
    const u = updates();
    const waiting = Boolean(u.app.ready || (u.core.ready && !u.core.managed));
    const nav = v_flex()
      .flex_none()
      .w(204)
      .p(10)
      .gap(2)
      .border_r(1)
      .border_color(t.border)
      .child(
        h_flex()
          .px(10)
          .pt(6)
          .pb(12)
          .items_center()
          .justify_between()
          .child(div().text_size(16).font_semibold().text_color(t.foreground).child(tr("设置", "Settings")))
          .child(
            div()
              .id("st-esc")
              .px(5)
              .py(2)
              .rounded(5)
              .text_size(11)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => this.close())
              .child("Esc"),
          ),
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
            .hover((st) => st.bg(t.raised))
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
            .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(on ? t.foreground : t.muted).child(tr(s.zh, s.en)))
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
      .h(620)
      .min_h(0)
      .bg(t.popover)
      .items_start()
      .on_key_down((e, cx) => {
        const k = e.key;
        if (this.machineEdit) {
          if (k === "escape") this.machineEdit = null;
          else return;
          this.handle.focus();
          cx.stop_propagation();
          cx.notify();
          return;
        }
        if (k === "escape") {
          if (this.picking) this.picking = null;
          else return this.close();
          this.handle.focus();
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(
        nav
          .h_full()
          .child(div().flex_1())
          .child(
            v_flex()
              .gap(6)
              .child(
                this.button(t, "st-help", tr("快捷键列表", "Shortcuts"), () => {
                  closeOverlay(props()?.overlay);
                  run("mod.open", { name: "plus-help" });
                }),
              )
              .child(
                this.button(t, "st-feedback", tr("发送反馈", "Send Feedback"), () => {
                  closeOverlay(props()?.overlay);
                  run("app.feedback");
                }),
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
                  .px(28)
                  .py(22)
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
