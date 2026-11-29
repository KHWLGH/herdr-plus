import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { hc, exec, home, readTextFile, theme, props, closeOverlay, checking } from "herdr";
import { withAlpha } from "./shared/utils.js";
import { tr } from "./shared/i18n.js";

const I = (name) => `mods/plus-machine-add/assets/${name}.svg`;
const shellArg = (target) => (/^[a-z0-9_@%+=:,./-]+$/i.test(target) ? target : "'" + target.replace(/'/g, "'\\''") + "'");

async function includeFiles(value) {
  const paths = (value.match(/"[^"]*"|\S+/g) ?? [])
    .map((p) => p.replace(/^"|"$/g, ""))
    .map((p) => (p.startsWith("~/") ? `${home()}/${p.slice(2)}` : p.startsWith("/") || /^[a-z]:[\\/]/i.test(p) ? p : `${home()}/.ssh/${p}`));
  const files = [];
  for (const p of paths) {
    if (!/[*?[]/.test(p)) {
      files.push(p);
      continue;
    }
    const glob = /^[a-z]:/i.test(p) ? p.replace(/\\/g, "/") : p;
    const r = await exec("sh", ["-c", 'IFS=; for p in "$@"; do for f in $p; do [ -f "$f" ] && printf "%s\\n" "$f"; done; done', "sh", glob]).catch(() => null);
    files.push(...(r?.stdout ?? "").split("\n").filter(Boolean));
  }
  return files;
}

async function parseConfig(text, hosts = [], depth = 0) {
  let cur = null;
  for (const raw of (text ?? "").split("\n")) {
    const m = raw.trim().match(/^([^\s#=]+)\s*=?\s*(.*)$/);
    if (!m) continue;
    const [key, value] = [m[1].toLowerCase(), m[2].trim()];
    if (key === "host" || key === "match") {
      const names = key === "host" ? value.split(/\s+/).filter((h) => h && !/[*?!]/.test(h) && !hosts.some((x) => x.alias === h || x.aliases.includes(h))) : [];
      cur = names.length ? { alias: names[0], aliases: names.slice(1), hostname: null, user: null } : null;
      if (cur) hosts.push(cur);
    } else if (key === "include" && depth < 16) {
      for (const f of await includeFiles(value)) await parseConfig(await readTextFile(f).catch(() => null), hosts, depth + 1);
    } else if (cur && key === "hostname") cur.hostname = value;
    else if (cur && key === "user") cur.user = value;
  }
  return hosts;
}

export default class PlusMachineAdd extends View {
  init(_props, cx) {
    this.hosts = null;
    this.added = [];
    this.state = {};
    this.pending = new Set();
    this.refreshing = false;
    this.typed = "";
    this.input = InputState.new({ placeholder: tr("user@host 或 SSH 别名", "user@host or SSH alias") });
    this.input.on("change", (_e, cx) => {
      this.typed = this.input.value();
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.add(this.typed, cx));
    this.inputFocused = true;
    this.input.on("focus", (_e, cx) => {
      this.inputFocused = true;
      cx.notify();
    });
    this.input.on("blur", (_e, cx) => {
      this.inputFocused = false;
      cx.notify();
    });
    this.input.focus();
    this.macs = {};
    this.opened = {};
    this.handle = cx.focus_handle();
    if (checking()) return;

    cx.timer.after(600, () => this.input.focus());
    cx.spawn(async (cx) => {
      this.hosts = await parseConfig(await readTextFile(`${home()}/.ssh/config`).catch(() => null));
      await this.refresh();
      cx.notify();
    });
    cx.timer.every(3000, (cx) => {
      if ((!this.pending.size && !this.added.length) || this.refreshing) return;
      this.refreshing = true;
      cx.spawn(async (cx) => {
        try {
          await this.refresh();
          cx.notify();
        } finally {
          this.refreshing = false;
        }
      });
    });
  }

  async refresh() {
    const r = await hc(["machine", "ls", "--json"]).catch(() => null);
    try {
      this.added = r?.code === 0 ? (JSON.parse(r.stdout).machines ?? []).filter((m) => !m.temporary) : [];
    } catch {
      this.added = [];
    }
    for (const target of this.pending) {
      if (!this.isAdded(target)) continue;
      this.pending.delete(target);
      delete this.state[target];
      if (this.typed.trim() === target) {
        this.input.set_value("");
        this.typed = "";
      }
      await this.checkMac(target);
    }
  }

  isAdded(target) {
    return this.added.some((m) => m.target === target || m.name === target || m.host === target);
  }

  add(target, cx) {
    target = target.trim();
    if (!target || this.state[target] === "adding") return;
    this.pending.delete(target);
    this.state[target] = "adding";
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await hc(["machine", "add", target, "--json"]).catch((e) => ({ code: 1, stderr: String(e), stdout: "" }));
      let why = null;
      try {
        why = r.code === 0 ? null : (JSON.parse(r.stdout || r.stderr).error ?? { message: (r.stderr || r.stdout).trim() });
      } catch {
        why = { message: (r.stderr || r.stdout || tr("未响应", "No response")).trim() };
      }
      if (!why) {
        delete this.state[target];
        this.input.set_value("");
        this.typed = "";
        await this.refresh();
        await this.checkMac(target);
      } else if (
        ["hc_missing", "incompatible", "login_needed", "auth_failed", "host_key"].includes(why.kind) ||
        /password|passphrase|host key|permission denied|login/i.test(why.message ?? "")
      ) {
        const quoted = shellArg(target);
        this.pending.add(target);
        this.state[target] = tr(
          `未能自动添加 ${target}：需要交互确认（密码、新主机密钥或安装 herdr-core）。请在终端执行 \`hc machine add ${quoted}\`。`,
          `Could not add ${target} automatically: interactive confirmation is required (password, host key, or herdr-core setup). Run \`hc machine add ${quoted}\` in a terminal.`,
        );
      } else {
        this.state[target] = why.message || tr("添加失败", "Failed to add");
      }
      await this.refresh();
      cx.notify();
    });
  }

  async checkMac(target) {
    const m = this.added.find((x) => x.target === target || x.name === target);
    if (!m) return;
    const r = await exec("sh", ["-c", 'uname; command -v herdr-core || echo "$HOME/.local/bin/herdr-core"'], { on: m.name }).catch(() => null);
    const [os, core] = (r?.stdout ?? "").trim().split("\n");
    if (os === "Darwin") this.macs[target] = { name: m.name, core: core ?? "~/.local/bin/herdr-core" };
  }

  logoutCard(t, m) {
    const command = `sudo loginctl enable-linger -- ${shellArg(m.logout_linger_user ?? "<user>")}`;
    return v_flex()
      .id(`ma-logout-${m.name}`)
      .mx(10)
      .mb(8)
      .p(12)
      .gap(8)
      .rounded(10)
      .bg(withAlpha(t.blocked, "14"))
      .border_1()
      .border_color(withAlpha(t.blocked, "40"))
      .child(div().text_size(12.8).font_semibold().text_color(t.foreground).child(tr(`断开连接后 ${m.name} 上的智能体会停止`, `Agents on ${m.name} will stop after disconnect`)))
      .child(div().text_size(12.5).line_height("18px").text_color(t.muted).child(tr("当最后一个登录会话结束（如笔记本休眠）时，该服务器会终止后台进程。", "This server terminates background processes when your last login session ends (e.g. when your laptop sleeps).")))
      .child(div().text_size(12.5).text_color(t.muted).child(tr(`请在 ${m.name} 上执行一次以下命令启用驻留：`, `Run this once on ${m.name} to enable lingering:`)))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().flex_1().min_w(0).text_size(12).text_color(t.foreground).child(command))
          .child(
            div()
              .id(`ma-logout-copy-${m.name}`)
              .px(10)
              .py(4)
              .rounded(6)
              .bg(t.raised)
              .text_color(t.foreground)
              .text_size(12)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => {
                cx.write_to_clipboard(command);
                this.copiedCommand = command;
                cx.notify();
              })
              .child(this.copiedCommand === command ? tr("已复制", "Copied") : tr("复制", "Copy")),
          ),
      );
  }

  macCard(t, target) {
    const mac = this.macs[target];
    return v_flex()
      .mx(10)
      .mb(8)
      .p(12)
      .gap(8)
      .rounded(10)
      .bg(withAlpha(t.blocked, "14"))
      .border_1()
      .border_color(withAlpha(t.blocked, "40"))
      .child(div().text_size(12.8).font_semibold().text_color(t.foreground).child(tr(`${mac.name} 为 macOS：请授予完全磁盘访问权限`, `${mac.name} is macOS: grant Full Disk Access`)))
      .child(
        div()
          .text_size(12.5)
          .line_height("18px")
          .text_color(t.muted)
          .child(tr("读取桌面/文稿/下载目录时 macOS 会弹窗授权，请在列表中添加以下可执行文件：", "macOS prompts for permission when accessing Desktop/Documents/Downloads. Add this executable to the list:")),
      )
      .child(div().px(8).py(4).rounded(6).bg(t.background).border_1().border_color(t.border).text_size(12).text_color(t.foreground).child(mac.core))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            div()
              .id(`ma-mac-${target}`)
              .h(28)
              .px(12)
              .flex()
              .items_center()
              .rounded(7)
              .bg(t.solid)
              .text_color(t.solid_foreground)
              .text_size(12)
              .font_medium()
              .cursor_pointer()
              .hover((s) => s.opacity(0.88))
              .on_click((_e, cx) => {
                exec("open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"], { on: mac.name }).catch(() => null);
                this.opened[target] = true;
                cx.notify();
              })
              .child(tr(`在 ${mac.name} 打开系统设置`, `Open System Settings on ${mac.name}`)),
          )
          .when(Boolean(this.opened[target]), (el) => el.child(div().text_size(12).text_color(t.dim).child(tr("已在远程 Mac 上打开设置窗口。", "Opened System Settings on the remote Mac.")))),
      );
  }

  close() {
    closeOverlay(props().overlay);
  }

  key(e, cx) {
    if (e.key === "escape") {
      this.close();
      cx.stop_propagation();
    }
  }

  message(t, target) {
    const text = String(this.state[target]).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const command = `hc machine add ${shellArg(target)}`;
    return v_flex()
      .gap(5)
      .child(div().text_size(12).text_color(t.blocked).child(TextView.html(`ma-message-${target}`, `<span>${text}</span>`).selectable(true)))
      .when(this.pending.has(target), (el) =>
        el.child(
          h_flex().child(
            div()
              .id(`ma-copy-${target}`)
              .px(10)
              .py(4)
              .rounded(6)
              .bg(t.raised)
              .text_color(t.foreground)
              .text_size(12)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => {
                cx.write_to_clipboard(command);
                this.copiedCommand = command;
                cx.notify();
              })
              .child(this.copiedCommand === command ? tr("已复制", "Copied") : tr("复制命令", "Copy Command")),
          ),
        ),
      );
  }

  row(t, target, label, sub) {
    const st = this.state[target];
    const done = this.isAdded(target);
    const machine = this.added.find((m) => m.target === target || m.name === target || m.host === target);
    const right = done
      ? h_flex().gap(5).items_center().text_size(12).text_color(t.ansi2).child(svg(I("circle-check")).size(13)).child(tr("已添加", "Added"))
      : st === "adding"
        ? h_flex().gap(6).items_center().text_size(12).text_color(t.muted).child(svg(I("spinner")).size(12).text_color(t.working).spin(900)).child(tr("连接中…", "Connecting…"))
        : div()
            .id(`ma-add-${target}`)
            .px(10)
            .h(26)
            .flex()
            .items_center()
            .rounded(7)
            .border_1()
            .border_color(t.input)
            .bg(t.raised)
            .text_size(12)
            .font_medium()
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.add(target, cx))
            .child(tr("添加", "Add"));
    const idle = !done && !st;
    return v_flex()
      .flex_none()
      .child(
        h_flex()
          .id(`ma-row-${target}`)
          .h(40)
          .px(10)
          .gap(10)
          .items_center()
          .rounded(8)
          .hover((s) => s.bg(t.hover))
          .when(idle, (el) => el.cursor_pointer().on_click((_e, cx) => this.add(target, cx)))
          .child(svg(I("server")).size(15).text_color(t.muted))
          .child(div().flex_none().text_size(13).text_color(t.foreground).child(label))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(sub ?? ""))
          .child(right),
      )
      .when(typeof st === "string" && st !== "adding", (el) => el.child(div().px(35).pb(6).child(this.message(t, target))))
      .when(Boolean(this.macs[target]), (el) => el.child(this.macCard(t, target)))
      .when(machine?.keeps_running_after_logout === false, (el) => el.child(this.logoutCard(t, machine)));
  }

  render() {
    const t = theme();
    const hosts = this.hosts ?? [];
    return v_flex()
      .id("plus-machine-add")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .w_full()
      .min_h(0)
      .p(18)
      .bg(t.popover)
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .child(div().flex_1().text_size(15).font_semibold().child(tr("添加远程主机", "Add Remote Machine")))
          .child(div().id("ma-esc").px(6).py(2).rounded(5).text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.close()).child("Esc")),
      )
      .child(
        div()
          .pt(6)
          .text_size(12.8)
          .line_height("19px")
          .text_color(t.muted)
          .child(tr("通过 SSH 连接远程服务器、Mac 或开发机；即使本机休眠，远程主机上的智能体也会继续运行。", "Connect a remote server, Mac, or dev box over SSH. Agents keep running there even when this computer sleeps.")),
      )
      .child(
        div()
          .pt(16)
          .pb(6)
          .text_size(11.5)
          .font_medium()
          .text_color(t.dim)
          .child(hosts.length ? tr("来自 ~/.ssh/config 的主机", "Hosts from ~/.ssh/config") : tr("未在 ~/.ssh/config 中发现主机配置", "No hosts found in ~/.ssh/config")),
      )
      .child(
        v_flex()
          .id("ma-hosts")
          .max_h(280)
          .min_h(0)
          .flex_shrink(1)
          .overflow_y_scroll()
          .children(
            this.hosts === null
              ? [div().px(10).py(8).text_size(12.5).text_color(t.dim).child(tr("正在读取 ~/.ssh/config…", "Reading ~/.ssh/config…"))]
              : hosts
                  .filter((h) => !this.isAdded(h.alias))
                  .map((h) =>
                    this.row(
                      t,
                      h.alias,
                      h.alias,
                      [h.user, h.hostname].filter(Boolean).join("@") || (h.aliases.length ? tr(`别名 ${h.aliases.join(", ")}`, `Alias ${h.aliases.join(", ")}`) : ""),
                    ),
                  ),
          ),
      )
      .when(this.added.length > 0, (el) =>
        el.child(
          v_flex()
            .id("ma-added")
            .max_h(280)
            .min_h(0)
            .overflow_y_scroll()
            .children(this.added.map((m) => this.row(t, m.target, m.name, m.target))),
        ),
      )
      .child(div().pt(14).pb(6).text_size(11.5).font_medium().text_color(t.dim).child(tr("或直接输入 SSH 地址 (user@host)", "Or enter an SSH target (user@host)")))
      .child(
        h_flex()
          .gap(8)
          .child(
            Input.new(this.input)
              .flex_1()
              .h(34)
              .px(10)
              .gap(6)
              .items_center()
              .rounded(8)
              .border_1()
              .border_color(this.inputFocused ? t.accent : t.input)
              .bg(t.background)
              .text_size(13)
              .text_color(t.foreground),
          )
          .child(
            div()
              .id("ma-add-typed")
              .h(34)
              .px(14)
              .flex()
              .items_center()
              .rounded(8)
              .bg(t.solid)
              .text_color(t.solid_foreground)
              .text_size(12.5)
              .font_medium()
              .when(!this.typed.trim(), (el) => el.opacity(0.4))
              .cursor_pointer()
              .on_click((_e, cx) => this.add(this.typed, cx))
              .child(tr("添加", "Add")),
          ),
      )
      .when(Boolean(this.typed.trim() && this.state[this.typed.trim()]), (el) => el.child(div().pt(6).child(this.message(t, this.typed.trim()))));
  }
}
