import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import {
  theme,
  run,
  props,
  window,
  updates,
  layout,
  spaces,
  machines,
  keys,
  hc,
  openOverlay,
  closeOverlay,
  shared,
  checking,
} from "herdr";
import {
  createSpaceWithNewTab,
  DEFAULT_SIDEBAR_WIDTH,
  findLayoutNode,
  formatShortcutLabel,
  rememberSidebarWidth,
  SETTINGS_OVERLAY,
  sidebarButtonMode,
  sidebarExpanded,
  toggleSidebarSheet,
} from "./shared/utils.js";
import { tr } from "./shared/i18n.js";

const I = (name) => `mods/plus-chrome/assets/${name}.svg`;

export default class PlusChrome extends View {
  init(_props, cx) {
    const options = props();
    if (options?.menu !== "machines") return;
    this.menu = "machines";
    this.at = 0;
    this.scroll = ScrollHandle.new();
    this.focus = cx.focus_handle();
    this.focus.focus();
    this.coreMachines = [];
    if (checking()) return;
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["machine", "ls", "--json"]);
        if (r?.code === 0 && r.stdout) {
          const list = JSON.parse(r.stdout).machines ?? [];
          this.coreMachines = list.filter((m) => !m.temporary);
          cx.notify();
        }
      } catch {}
    });
  }

  button(t, id, glyph, label, action) {
    return h_flex()
      .id(id)
      .size(26)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(7)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .cursor_pointer()
      .tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(action)
      .child(svg(I(glyph)).size(15).flex_none());
  }

  search(t, mac, width) {
    const b = keys().find(
      (k) => k.section === "global" && (k.action === "mod.open:plus-palette" || k.action === "app.palette"),
    );
    const hint = formatShortcutLabel(b?.keys, mac);
    return h_flex()
      .id("sheet-search")
      .h(28)
      .flex_1()
      .min_w(0)
      .items_center()
      .px(9)
      .gap(8)
      .rounded(7)
      .bg(t.hover)
      .text_color(t.dim)
      .hover((s) => s.bg(t.selected).text_color(t.foreground))
      .cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(() => run("mod.open", { name: "plus-palette" }))
      .child(image("frame/welcome/herdr.png").size(16).rounded(4).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).child(tr("搜索或运行", "Search or run")))
      .when(Boolean(hint) && width >= 210, (el) => el.child(div().flex_none().text_size(11).child(hint)));
  }

  top(t, collapsed, mac, width) {
    const label = collapsed
      ? tr("展开侧栏", "Expand sidebar")
      : sidebarButtonMode() === "hide"
        ? tr("隐藏侧栏", "Hide sidebar")
        : tr("折叠侧栏", "Fold sidebar");
    const toggle = this.button(t, "sheet-sidebar-toggle", "sidebar", label, toggleSidebarSheet);
    const hasLights = mac && !window()?.fullscreen;
    if (collapsed) {
      const rail = h_flex().size_full().bg(t.chrome).justify_center();
      return hasLights && window()?.titlebar === "none" ? rail : rail.pt(11).items_center().child(toggle);
    }

    if (hasLights) return h_flex().size_full().bg(t.chrome).pt(11).pr(8).items_center().justify_end().child(toggle);
    return h_flex()
      .size_full()
      .bg(t.chrome)
      .pt(11)
      .pl(10)
      .pr(8)
      .gap(3)
      .items_center()
      .child(this.search(t, mac, width))
      .child(toggle);
  }

  footer(t, collapsed) {
    const machine = spaces().find((s) => s.active)?.machine ?? null;
    const label = machine ?? tr("本机", "This computer");
    const openMachines = () =>
      openOverlay({
        mod: "plus-chrome",
        kind: "popup",
        width: 220,
        height: 320,
        props: { menu: "machines" },
      });
    const { app, core, mode } = updates();
    const updateReady = Boolean(
      app?.ready ||
      (app?.available && !(mode === "auto" && app?.downloading)) ||
      (core?.ready && !core?.managed),
    );
    const settingsBtn = this.button(t, "sheet-settings", "settings", tr("设置", "Settings"), () =>
      run("mod.open", { name: "plus-settings" }),
    )
      .relative()
      .when(updateReady, (el) => el.child(div().absolute().top(3).right(3).size(5).rounded_full().bg(t.accent)));

    if (collapsed) {
      return h_flex()
        .size_full()
        .bg(t.chrome)
        .items_center()
        .justify_center()
        .child(this.button(t, "sheet-machines", machine ? "server" : "monitor", label, openMachines).w(22))
        .child(settingsBtn.w(22));
    }

    return h_flex()
      .size_full()
      .bg(t.chrome)
      .px(8)
      .items_center()
      .justify_between()
      .border_t(1)
      .border_color(t.border)
      .child(
        h_flex()
          .id("sheet-machines")
          .h(28)
          .min_w(0)
          .px(8)
          .gap(9)
          .items_center()
          .rounded(7)
          .text_size(12.5)
          .text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .cursor_pointer()
          .on_click(openMachines)
          .child(svg(I(machine ? "server" : "monitor")).size(15).flex_none())
          .child(div().min_w(0).truncate().child(label))
          .child(svg(I("chevron-down")).size(13).flex_none()),
      )
      .child(settingsBtn);
  }

  machineItems() {
    const close = () => closeOverlay(props().overlay);
    const herdSummary = shared("plus.herd.summary") ?? null;
    const selfHerdAlias = herdSummary?.alias ? `hp-${herdSummary.alias}` : null;
    const isVisibleMachine = (mName) => !mName || (!String(mName).includes("/") && mName !== selfHerdAlias);

    const activeRaw = spaces().find((s) => s.active)?.machine ?? null;
    const active = isVisibleMachine(activeRaw) ? activeRaw : null;

    const next = new Map([[null, null]]);
    for (const space of spaces()) {
      const name = space.machine ?? null;
      if (!isVisibleMachine(name)) continue;
      if (!next.get(name) || space.active) next.set(name, space);
    }
    const names = new Set(
      [...machines(), ...(this.coreMachines ?? [])]
        .map((m) => m.name)
        .filter((name) => name && isVisibleMachine(name)),
    );
    for (const remote of [...names].sort()) {
      if (!next.has(remote)) next.set(remote, null);
    }

    return [
      ...[...next].map(([name, space]) => ({
        label: name ?? tr("本机", "This computer"),
        icon: name ? "server" : "monitor",
        checked: name === active,
        action: () => {
          close();
          if (space) {
            run("space.select", { id: space.id });
          } else if (name) {
            createSpaceWithNewTab({ machine: name });
          } else {
            openOverlay({
              mod: "plus-space-new",
              kind: "dialog",
              width: 620,
              height: 540,
              props: { mode: "create", machine: null },
            });
          }
        },
      })),
      {
        label: tr("添加主机 / 我的设备群", "Add machine / My Herd"),
        icon: "plus",
        separated: true,
        action: () => {
          close();
          run("mod.open", { name: "plus-machine-add" });
        },
      },
      {
        label: tr("管理远程主机", "Manage machines"),
        icon: "settings",
        action: () => {
          close();
          openOverlay({
            mod: "plus-settings",
            kind: "dialog",
            ...SETTINGS_OVERLAY,
            props: { section: "machines" },
          });
        },
      },
    ];
  }

  renderMachinesMenu(t) {
    const menu = this.machineItems();
    return v_flex()
      .id("plus-chrome-machines-menu")
      .track_focus(this.focus)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .when(menu.length > 9, (el) => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          closeOverlay(props().overlay);
        } else if (e.key === "up" || e.key === "down") {
          this.at = (this.at + (e.key === "down" ? 1 : menu.length - 1)) % menu.length;
          this.scroll?.scroll_to_item(this.at);
        } else if (e.key === "enter") {
          menu[this.at]?.action();
        } else {
          return;
        }
        cx.stop_propagation();
        cx.notify();
      })
      .children(
        menu.flatMap((item, i) => {
          const row = h_flex()
            .id(`menu-item-${i}`)
            .h(31)
            .px(8)
            .gap(9)
            .rounded(7)
            .items_center()
            .flex_none()
            .text_color(t.foreground)
            .when(i === this.at, (el) => el.bg(t.selected))
            .hover((s) => s.bg(t.hover))
            .cursor_pointer()
            .on_click((_e, cx) => {
              this.at = i;
              item.action();
              cx.notify();
            })
            .child(svg(I(item.icon)).size(14).flex_none().text_color(t.muted))
            .child(div().flex_1().truncate().child(item.label))
            .when(Boolean(item.checked), (el) => el.child(svg(I("check")).size(14).flex_none()));
          if (item.separated) {
            return [v_flex().flex_none().child(div().mx(7).my(4).h(1).bg(t.border)).child(row)];
          }
          return [row];
        }),
      );
  }

  render() {
    const t = theme();
    if (this.menu === "machines" || props()?.menu === "machines") {
      return this.renderMachinesMenu(t);
    }

    const root = layout();
    const sidebar = findLayoutNode(root, "sidebar");
    const width = sidebar?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const collapsed = !sidebarExpanded(width);
    if (!props()?.footer) rememberSidebarWidth(root, sidebar);

    if (props()?.footer) return this.footer(t, collapsed);
    return this.top(t, collapsed, window()?.platform === "macos", width);
  }
}
