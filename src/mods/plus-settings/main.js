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
  notify,
  window,
  checking,
} from "herdr";

const I = (name) => `mods/plus-settings/assets/${name}.svg`;

const SECTIONS = [
  { id: "look", title: "外观与字体", icon: "palette" },
  ...(window()?.platform === "macos" ? [{ id: "keyboard", title: "键盘 (Option)", icon: "keyboard" }] : []),
  { id: "machines", title: "远程主机", icon: "server" },
  { id: "alerts", title: "通知与提示音", icon: "bell" },
  { id: "updates", title: "软件更新", icon: "refresh" },
  { id: "privacy", title: "隐私与数据", icon: "shield" },
];

const LOOKS = {
  "herdr-plus": "Herdr Plus",
  main: "Herdr 原版",
  terminals: "极简终端",
  win98: "Herdr 98",
};

const THEMES_ZH = {
  paper: "纸张浅色",
  daylight: "日光浅色",
  linen: "亚麻暖白",
  graphite: "石墨黑",
  ink: "深墨蓝",
  moss: "苔藓绿",
  "atom-one-dark": "Atom One Dark",
};

const APPEARANCES = [
  [null, "跟随系统"],
  ["light", "浅色"],
  ["dark", "深色"],
];

const DEFAULT_FONT = "JetBrains Mono";
const DEFAULT_UI_FONT = "Geist";

function machineStateLabel(st) {
  const clean = String(st ?? "unknown").replace(/[_-]/g, " ");
  const map = {
    connected: "已连接",
    online: "在线",
    connecting: "连接中",
    reconnecting: "重连中",
    asleep: "休眠",
    unreachable: "无法连接",
    "needs login": "需要登录",
    unknown: "未知",
  };
  return map[clean] ?? clean;
}

export default class PlusSettings extends View {
  init(_props, cx) {
    const asked = props()?.section;
    this.section = SECTIONS.some((s) => s.id === asked) ? asked : "look";
    this.picking = null;
    this.filter = "";
    this.fontInput = InputState.new({ placeholder: "输入字体名称搜索…" });
    this.fontInput.on("change", (_e, cx) => {
      this.filter = this.fontInput.value();
      cx.notify();
    });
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
    this.machineList = null;
    this.machineLoading = false;
    this.machineError = null;
    this.machineBusy = {};
    this.machineResults = {};
    this.machineEdit = null;
    this.machineNotice = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (checking()) return;

    cx.spawn(async (cx) => {
      await this.load();
      if (this.section === "machines") await this.loadMachines();
      cx.notify();
    });
    cx.timer.every(300, (cx) => {
      if (!this.asked) return;
      if (updates().checking) this.asked = Date.now();
      else if (Date.now() - this.asked >= 3000) this.asked = null;
      cx.notify();
    });
    cx.timer.every(3000, (cx) => {
      if (this.section !== "machines") return;
      cx.spawn(async (cx) => {
        await this.loadMachines();
        cx.notify();
      });
    });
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
        if (this.broken) return { title: "settings.json 存在语法错误，请先修复" };
        next = JSON.parse(JSON.stringify(this.person));
        edit(next);
      } catch (e) {
        return { title: "无法读取 settings.json", body: String(e?.message ?? e) };
      }
      try {
        await writeTextFile(this.file(), JSON.stringify(next, null, 2) + "\n", this.raw);
        this.person = next;
        return null;
      } catch (e) {
        error = e;
      }
    }
    return { title: "未能写入 settings.json", body: String(error?.message ?? error) };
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
                .child(div().text_size(12.5).text_color(on ? t.foreground : t.muted).child(LOOKS[name] ?? name))
                .when(on, (el) => el.child(svg(I("check")).size(12).text_color(t.accent))),
            );
        }),
      );
  }

  appearancePicker(t, cx) {
    const now = this.person.appearance ?? null;
    return h_flex()
      .p(2)
      .gap(2)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.background)
      .children(
        APPEARANCES.map(([value, label], idx) =>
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
            const label = THEMES_ZH[name] ?? name.replace(/-/g, " ");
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
          .when(!q, (el) => el.child(item(`st-fd-${which}`, `默认 (${def})`, def, (_e, cx) => choose(null, cx))))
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
    const fontRow = (which, sizeKey, title, family, def, sizeNow) =>
      v_flex()
        .w_full()
        .child(
          this.row(
            t,
            title,
            own(which, family, def) ? "当前布局已单独指定此项；你的设置将在其他布局中生效。" : null,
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
      .child(this.heading(t, "界面布局"))
      .child(this.layoutPicker(t, cx))
      .child(div().h(18))
      .child(this.heading(t, "主题配色"))
      .child(this.row(t, "外观模式", "选择浅色、深色或跟随系统当前外观。", this.appearancePicker(t, cx)))
      .child(div().pt(12).pb(8).text_size(12.5).text_color(t.dim).child("针对当前正在使用的布局生效：每个布局独立保存各自的浅色与深色主题。"))
      .child(div().pb(6).text_size(12.5).font_medium().text_color(t.muted).child("深色主题"))
      .child(this.themePicker(t, false))
      .child(div().pt(10).pb(6).text_size(12.5).font_medium().text_color(t.muted).child("浅色主题"))
      .child(this.themePicker(t, true))
      .child(div().h(18))
      .child(this.heading(t, "缩放与字体"))
      .child(
        this.row(
          t,
          "全局缩放",
          "同时缩放终端、侧栏面板与界面文字。",
          h_flex()
            .gap(8)
            .items_center()
            .child(this.stepper(t, "st-zoom", `${Math.round(s.zoom * 100)}%`, () => run("app.zoom_out"), () => run("app.zoom_in")))
            .child(this.button(t, "st-zoom-reset", "重置", () => run("app.zoom_reset"))),
        ),
      )
      .child(fontRow("font", "font_size", "终端字体", s.font_family, DEFAULT_FONT, s.font_size))
      .child(
        this.row(
          t,
          "终端字体连字",
          "启用编程字体连字特性（如 ->、=== 连写）。",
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
          "终端字重",
          own("font_weight", s.font_weight, 500)
            ? "当前布局已单独指定此项；你的设置将在其他布局中生效。"
            : `粗体字重为 ${s.font_weight_bold ?? 700}（可在 settings.json 配置 font_weight_bold）。`,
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
          ["terminal_line_height", "终端行高", 0.8, 2, 0.1],
          ["terminal_cell_width", "终端字符宽度", 0.8, 2, 0.05],
          ["terminal_scroll_speed", "终端滚动速度", 0.1, 5, 0.1],
        ].map(([key, title, min, max, st]) => {
          const by = (d) => (_e, cx) =>
            this.change((q) => (q[key] = Math.max(min, Math.min(max, Math.round(Math.round(((q[key] ?? s[key]) + d) / st) * st * 100) / 100))), cx);
          return this.row(
            t,
            title,
            own(key, s[key], 1) ? "当前布局已单独指定此项；你的设置将在其他布局中生效。" : null,
            this.stepper(t, `st-${key}`, `${Math.round(s[key] * 100)}%`, by(-st), by(st)),
          );
        }),
      )
      .child(fontRow("ui_font", null, "界面字体", s.ui_font_family, DEFAULT_UI_FONT));
  }

  keyboard(t) {
    const choices = [
      ["auto", "自动（美式键盘下作为 Alt）"],
      ["on", "始终作为 Alt"],
      ["off", "输入特殊字符"],
      ["left", "左 Option 作为 Alt"],
      ["right", "右 Option 作为 Alt"],
    ];
    return v_flex()
      .w_full()
      .child(this.heading(t, "Option 键行为"))
      .child(div().pb(12).text_size(13).text_color(t.dim).child("选择将 Option 键用作终端快捷键 (Alt)，或用于输入重音及特殊字符。"))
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
    try {
      const r = await hc(["machine", "ls", "--json"]);
      if (r.code !== 0) throw new Error(r.stderr || r.stdout || "无法读取远程主机列表。");
      const list = JSON.parse(r.stdout).machines;
      if (!Array.isArray(list)) throw new Error("无法读取远程主机列表。");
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
        if (r.code !== 0) throw new Error(payload?.error?.message || (r.stderr || r.stdout || "操作失败。").trim());
        const message =
          action === "update"
            ? `已更新 ${machine}${payload?.version ? ` 至 hc ${payload.version}` : ""}；原有终端继续运行。`
            : action === "rename"
              ? `已将 ${machine} 重命名为 ${name.trim()}。`
              : `已移除 ${machine}；远程端上的终端将继续保持运行。`;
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
        .child(div().text_size(12).text_color(t.muted).child(busy === "update" ? "正在更新…" : busy === "rename" ? "正在重命名…" : "正在移除…"));
    } else {
      if (this.olderCore(m.version, localVersion)) {
        controls.child(this.button(t, `st-m-update-${m.name}`, "更新核心", (_e, cx) => this.machineAction(m.name, "update", cx)));
      }
      for (const [action, label] of [
        ["rename", "重命名"],
        ["rm", "移除"],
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
              .child(div().text_size(12.5).text_color(t.dim).child(`${m.target ?? ""} · ${state} · ${m.version ? `hc ${m.version}` : "hc 版本未知"}`)),
          )
          .when(m.keeps_running_after_logout === false, (el) =>
            el.child(
              div()
                .id(`st-m-logout-${m.name}`)
                .text_color(t.blocked)
                .cursor_pointer()
                .tooltip("断开连接后智能体会停止运行，点击查看解决方案")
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
          .child(div().text_size(12.5).text_color(t.blocked).child("需要登录，请在终端执行："))
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).child(command))
              .child(
                this.button(t, `st-m-login-copy-${m.name}`, this.copiedLogin === command ? "已复制" : "复制", (_e, cx) => {
                  cx.write_to_clipboard(command);
                  this.copiedLogin = command;
                  cx.notify();
                }),
              ),
          ),
      );
    }
    if (busy === "update") row.child(div().text_size(12.5).text_color(t.dim).child("正在推送本机 herdr-core，原有终端会继续运行。"));
    if (edit && !busy) {
      const cancel = this.button(t, `st-m-cancel-${m.name}`, "取消", (_e, cx) => {
        this.machineEdit = null;
        this.handle.focus();
        cx.notify();
      });
      if (edit.action === "rm") {
        row.child(
          v_flex()
            .gap(8)
            .child(div().text_size(12.5).text_color(t.muted).child(`确认移除 ${m.name}？远程端正在运行的终端不会终止。`))
            .child(h_flex().gap(6).child(cancel).child(this.button(t, `st-m-confirm-${m.name}`, "确认移除", (_e, cx) => this.machineAction(m.name, "rm", cx)))),
        );
      } else {
        row.child(
          v_flex()
            .gap(6)
            .child(div().text_size(12).text_color(t.dim).child("新主机名称（改名后使用旧前缀的地址将失效）"))
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .child(Input.new(this.renameInput).flex_1().min_w(0).h(32).px(10).rounded(7).border_1().border_color(this.renameFocused ? t.accent : t.input).bg(t.background).text_size(13).text_color(t.foreground))
                .child(cancel)
                .child(this.button(t, `st-m-save-${m.name}`, "保存", (_e, cx) => this.machineAction(m.name, "rename", cx, edit.name))),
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
      .child(this.heading(t, "远程主机"))
      .child(div().pb(8).text_size(12.5).line_height("18px").text_color(t.dim).child("通过 SSH 连接远程服务器或开发机；断开连接后远程终端仍继续运行。"))
      .child(this.row(t, "本机", `已连接 · ${version ? `hc ${version}` : "hc 版本未知"}`, div().w(7).h(7).rounded(4).bg(t.ansi2)))
      .children((this.machineList ?? []).map((m) => this.machineRow(t, m, version)))
      .when(this.machineList === null && !this.machineError, (el) =>
        el.child(h_flex().py(14).gap(8).items_center().child(svg(I("spinner")).size(12).text_color(t.working).spin(900)).child(div().text_size(12.5).text_color(t.dim).child("正在读取远程主机…"))),
      )
      .when(this.machineList?.length === 0, (el) => el.child(div().py(14).text_size(12.5).text_color(t.dim).child("暂未添加其他远程主机。")))
      .when(Boolean(this.machineError), (el) => el.child(div().py(10).text_size(12.5).text_color(t.blocked).child(this.machineError)))
      .when(Boolean(this.machineNotice), (el) => el.child(div().py(10).text_size(12.5).text_color(t.ansi2).child(this.machineNotice)))
      .child(
        h_flex()
          .pt(16)
          .child(
            this.button(t, "st-m-add", "添加远程主机", () => {
              closeOverlay(props()?.overlay);
              run("mod.open", { name: "plus-machine-add" });
            }),
          ),
      );
  }

  alerts(t) {
    const sounds = this.person.sounds ?? {};
    const on = sounds.enabled !== false;
    const file = (f) => (f ? f.split(/[\\/]/).pop() : "Herdr 默认音效");
    return v_flex()
      .w_full()
      .child(this.heading(t, "提示音"))
      .child(
        this.row(
          t,
          "播放提示音",
          "当智能体需要你确认或在后台完成任务时播放音效（角落通知始终显示）。",
          this.toggle(t, "st-sounds", on, (_e, cx) => this.change((p) => (p.sounds = { ...(p.sounds ?? {}), enabled: !on }), cx)),
        ),
      )
      .child(this.row(t, "智能体待确认时", file(sounds.blocked), this.button(t, "st-play-blocked", "试听", () => playSound("blocked"))))
      .child(this.row(t, "智能体完成任务时", file(sounds.done), this.button(t, "st-play-done", "试听", () => playSound("done"))))
      .child(div().pt(12).text_size(12.5).line_height("18px").text_color(t.dim).child("想使用自定义提示音？在 settings.json 中将 sounds.done 和 sounds.blocked 指向你的 MP3 文件即可。"));
  }

  updates(t) {
    const u = updates();
    const at = (secs) => {
      const d = new Date(secs * 1000);
      return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    };
    const checked = u.checked ? ` 上次检查 ${at(u.checked)}。` : "";
    const result = u.checking ? "正在检查更新…" : u.checked ? `已是最新版本。${checked}` : "暂未完成检查，请检查网络连接后重试。";
    const asked = this.asked && Date.now() - this.asked < 3000;
    const check = (id) =>
      !u.checks
        ? null
        : u.checking && this.asked
          ? div().px(12).py(5).text_size(13).text_color(t.dim).child("正在检查…")
          : asked && u.checked && !u.checking
            ? div().px(12).py(5).text_size(13).text_color(t.ansi2).child("✓ 已是最新")
            : this.button(t, id, "立即检查", (_e, cx) => {
                this.asked = Date.now();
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
      ? ["源码构建版本：请通过 Git 拉取更新。", null]
      : u.app.ready
        ? [`新版本 ${u.app.ready} 已就绪，可立即重启更新（或退出时自动更新）。`, primary("st-app-update", "重启并更新", () => run("app.update"))]
        : [result, check("st-check-app")];
    const c = u.core;
    const core = c.managed
      ? [`由 ${c.managed} 托管：请通过包管理器更新。${c.ready ? ` 已有新版本 ${c.ready}。` : ""}`, u.checks ? check("st-check-core") : null]
      : c.updating
        ? ["正在更新…你的终端会保持运行。", null]
        : c.error
          ? [`更新失败：${c.error}`, primary("st-core-retry", "重试", () => run("app.update_core"))]
          : c.ready
            ? [`新版本 ${c.ready} 已就绪，更新期间终端保持运行。`, primary("st-core-update", "更新 herdr-core", () => run("app.update_core"))]
            : u.checks
              ? [result, check("st-check-core")]
              : ["未检查：源码构建版本不自动检查更新。", null];
    return v_flex()
      .w_full()
      .child(this.heading(t, "Herdr 客户端"))
      .child(
        this.row(
          t,
          `Herdr ${u.app.version}`,
          app[0],
          h_flex()
            .gap(8)
            .flex_none()
            .child(
              this.button(t, "st-whats-new", "更新日志", () => {
                closeOverlay(props()?.overlay);
                run("app.whats_new");
              }),
            )
            .when(Boolean(app[1]), (el) => el.child(app[1])),
        ),
      )
      .child(div().h(18))
      .child(this.heading(t, "herdr-core 后台核心"))
      .child(this.row(t, `herdr-core ${c.version ?? ""}`, core[0], core[1] ?? div()))
      .child(div().pt(12).text_size(12.5).line_height("18px").text_color(t.dim).child("Herdr 每小时自动检测客户端与核心更新；herdr-core 负责托管终端进程，更新过程不会中断正在运行的终端。"));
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
    const why = s?.off_because ? `已通过环境变量关闭：${s.off_because}。` : null;
    const body = v_flex()
      .w_full()
      .child(this.heading(t, "匿名使用统计"))
      .child(
        this.row(
          t,
          "分享匿名使用统计",
          why ?? "每天一次：仅统计使用的智能体、功能、工作区数量及系统/版本信息；绝不采集终端内容、文件名或目录路径。",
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
          "发送的数据内容",
          s && !s.sends ? "当前为源码构建，不会实际发送；但你仍可查看上报格式。" : "查看从本机发出的完整统计数据结构。",
          this.button(t, "st-telemetry-show", this.showData ? "收起" : "查看", (_e, cx) => {
            this.showData = !this.showData;
            cx.notify();
          }),
        ),
      );
    if (!this.showData) return body;
    if (!s?.enabled) return body.child(div().pt(14).text_size(13).text_color(t.dim).child("已关闭匿名统计，当前未收集或发送任何数据。"));
    return body
      .children(s.queued.map((r, i) => this.report(t, `st-tq-${i}`, `待发送：${r.day}`, "稍后将按原样发出。", r)))
      .when(Boolean(s.draft), (el) => el.child(this.report(t, "st-td", "今日草稿", "当天 (UTC) 结束前会持续更新，日终发出。", s.draft)))
      .when(Boolean(s.last_sent), (el) => el.child(this.report(t, "st-tl", `上次发送：${s.last_sent.report.day}`, `发送于 ${at(s.last_sent.at)}。`, s.last_sent.report)));
  }

  render(cx) {
    const t = theme();
    const u = updates();
    const waiting = Boolean(u.app.ready || (u.core.ready && !u.core.managed));
    const nav = v_flex()
      .flex_none()
      .w(190)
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
          .child(div().text_size(16).font_semibold().text_color(t.foreground).child("设置"))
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
              }
              cx.notify();
            })
            .child(svg(I(s.icon)).size(15).text_color(on ? t.accent : t.dim))
            .child(div().flex_1().text_size(13.5).text_color(on ? t.foreground : t.muted).child(s.title))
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
                this.button(t, "st-help", "快捷键列表", () => {
                  closeOverlay(props()?.overlay);
                  run("mod.open", { name: "plus-help" });
                }),
              )
              .child(
                this.button(t, "st-feedback", "发送反馈", () => {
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
                  .px(28)
                  .py(22)
                  .child(
                    this.section === "look"
                      ? this.look(t, cx)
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
