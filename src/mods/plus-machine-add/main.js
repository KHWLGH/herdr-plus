import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView } from "gpui-base";
import { mkdir, writeFile } from "fs/promises";
import {
  appHome,
  hc,
  exec,
  home,
  readTextFile,
  run,
  theme,
  props,
  closeOverlay,
  notify,
  checking,
} from "herdr";
import { createSpaceWithNewTab, withAlpha } from "./shared/utils.js";
import { tr } from "./shared/i18n.js";
import {
  createHerdInvite,
  getHerdStatus,
  initHerd,
  installEasyTierSidecar,
  joinHerd,
  leaveHerd,
  revokeHerdPeer,
  setHerdMountPolicy,
  startHerdDaemon,
  stopHerdDaemon,
  triggerHerdReconcile,
  wakeHerdMachine,
} from "./shared/herd-client.js";
import { renderQRCodeSVG } from "./shared/qrcode.js";
import { backoffMultiplier, isWindowVisible } from "./shared/perf-guard.js";

const I = (name) => `mods/plus-machine-add/assets/${name}.svg`;
const shellArg = (target) =>
  /^[a-z0-9_@%+=:,./-]+$/i.test(target) ? target : "'" + target.replace(/'/g, "'\\''") + "'";

const POLICIES = [
  { id: "full-mesh", zh: "全网对等互挂", en: "Full-Mesh" },
  { id: "server-only", zh: "仅作为被控主机", en: "Server-Only" },
  { id: "controller-only", zh: "仅作为主控端", en: "Controller-Only" },
];

const PEER_STATES = {
  MOUNTED: { zh: "已挂载", en: "Mounted", tone: "ansi2" },
  MOUNTING: { zh: "挂载中…", en: "Mounting…", tone: "working" },
  PROBING: { zh: "双向验签…", en: "Probing…", tone: "working" },
  DISCOVERED: { zh: "拓扑防抖…", en: "Discovered", tone: "muted" },
  DEGRADED: { zh: "重连中…", en: "Reconnecting…", tone: "blocked" },
  OFFLINE: { zh: "离线保留", en: "Offline", tone: "dim" },
  REVOKED: { zh: "已吊销", en: "Revoked", tone: "blocked" },
};

async function includeFiles(value) {
  const paths = (value.match(/"[^"]*"|\S+/g) ?? [])
    .map((p) => p.replace(/^"|"$/g, ""))
    .map((p) =>
      p.startsWith("~/")
        ? `${home()}/${p.slice(2)}`
        : p.startsWith("/") || /^[a-z]:[\\/]/i.test(p)
          ? p
          : `${home()}/.ssh/${p}`,
    );
  const files = [];
  for (const p of paths) {
    if (!/[*?[]/.test(p)) {
      files.push(p);
      continue;
    }
    const glob = /^[a-z]:/i.test(p) ? p.replace(/\\/g, "/") : p;
    const r = await exec("sh", [
      "-c",
      'IFS=; for p in "$@"; do for f in $p; do [ -f "$f" ] && printf "%s\\n" "$f"; done; done',
      "sh",
      glob,
    ]).catch(() => null);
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
      const names =
        key === "host"
          ? value
              .split(/\s+/)
              .filter((h) => h && !/[*?!]/.test(h) && !hosts.some((x) => x.alias === h || x.aliases.includes(h)))
          : [];
      cur = names.length ? { alias: names[0], aliases: names.slice(1), hostname: null, user: null } : null;
      if (cur) hosts.push(cur);
    } else if (key === "include" && depth < 16) {
      for (const f of await includeFiles(value)) {
        await parseConfig(await readTextFile(f).catch(() => null), hosts, depth + 1);
      }
    } else if (cur && key === "hostname") cur.hostname = value;
    else if (cur && key === "user") cur.user = value;
  }
  return hosts;
}

export default class PlusMachineAdd extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.tab = p.tab === "ssh" ? "ssh" : "herd"; // "herd" | "ssh"

    // Herd state
    this.herdStatus = null;
    this.lastHerdRefreshAt = 0;
    this.lastHerdSubprocessAt = 0;
    this.herdRefreshId = 0;
    this.herdBusy = false;
    this.herdError = null;
    this.installingSidecar = false;
    this.inviteURI = "";
    this.inviteRole = "";
    this.qrAssetRel = null;
    this.qrPaintRev = 0;
    this.qrSettleTimers = [];
    this.showInviteCard = false;
    this.copiedKey = null;
    this.confirmRevokeId = null;
    this.confirmLeave = false;
    this.newPolicy = "full-mesh";

    this.aliasInput = InputState.new({
      placeholder: tr("本机设备别名（如 home-win、mbp-work，留空自动使用主机名）", "Device alias (e.g. home-win, mbp-work)"),
    });
    this.joinTokenInput = InputState.new({
      placeholder: tr("粘贴入群口令 herdr-plus://join?v=1&t=... 回车入群", "Paste herdr-plus://join?v=1&t=... invite URI"),
    });
    this.joinTokenInput.on("submit", (_e, cx) => this.doJoinHerd(cx));

    // SSH state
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
    this.inputFocused = false;
    this.input.on("focus", (_e, cx) => {
      this.inputFocused = true;
      cx.notify();
    });
    this.input.on("blur", (_e, cx) => {
      this.inputFocused = false;
      cx.notify();
    });
    this.macs = {};
    this.opened = {};
    this.handle = cx.focus_handle();

    if (checking()) return;

    this.refreshing = true;
    cx.spawn(async (cx) => {
      try {
        await Promise.all([
          this.refreshHerd(cx),
          (async () => {
            this.hosts = await parseConfig(await readTextFile(`${home()}/.ssh/config`).catch(() => null));
            await this.refreshSSH();
          })(),
        ]);
        cx.notify();
      } finally {
        this.refreshing = false;
      }
    });

    cx.timer.every(2500, (cx) => {
      if (!isWindowVisible() || this.refreshing) return;
      const herdTab = this.tab === "herd";
      if (herdTab) {
        if (this.herdBusy || this.installingSidecar) return;
        if (this.herdStatus && !this.herdStatus.daemon_running &&
            Date.now() - this.lastHerdRefreshAt < 10000 * backoffMultiplier()) return;
      } else if (!this.pending.size && !this.added.length) {
        return;
      }
      this.refreshing = true;
      cx.spawn(async (cx) => {
        try {
          if (!isWindowVisible() || (this.tab === "herd") !== herdTab) return;
          if (herdTab) {
            const previous = JSON.stringify(this.herdStatus);
            await this.refreshHerd(cx, { background: true });
            if (JSON.stringify(this.herdStatus) !== previous) cx.notify();
          } else {
            const snapshot = () => JSON.stringify([this.added, this.state, [...this.pending], this.macs, this.typed]);
            const previous = snapshot();
            await this.refreshSSH();
            if (snapshot() !== previous) cx.notify();
          }
        } finally {
          this.refreshing = false;
        }
      });
    });
  }

  // =========================================================================
  // One-Herd Actions
  // =========================================================================

  async refreshHerd(cx, { background = false } = {}) {
    const id = ++this.herdRefreshId;
    const now = Date.now();
    this.lastHerdRefreshAt = now;
    const allowSubprocess = !background ||
      (!this.herdStatus?.daemon_running && now - this.lastHerdSubprocessAt >= 90000);
    if (allowSubprocess) this.lastHerdSubprocessAt = now;
    const status = await getHerdStatus({ allowSubprocess });
    if (id !== this.herdRefreshId) return;
    const previous = this.herdStatus;
    if (status) this.herdStatus = status;
    else if (previous?.daemon_running) this.herdStatus = { ...previous, daemon_running: false };

    const wasOwner = previous?.herd_joined && previous?.is_owner;
    if ((!background || !wasOwner) && this.herdStatus?.herd_joined && this.herdStatus?.is_owner &&
        !this.inviteURI && this.showInviteCard) {
      await this.generateInvite(this.inviteRole, background ? undefined : cx);
    }
  }

  cancelQrSettleTimers() {
    for (const tm of this.qrSettleTimers ?? []) tm?.cancel?.();
    this.qrSettleTimers = [];
  }

  async writeQRImage(uri, cx = null) {
    this.cancelQrSettleTimers();
    try {
      const svgXml = renderQRCodeSVG(uri, { margin: 3, dark: "#0f172a", light: "#ffffff" });
      const dir = `${appHome()}/data`;
      await mkdir(dir, { recursive: true });
      const fileName = `plus-herd-qr-${Date.now() % 10000}.svg`;
      await writeFile(`${dir}/${fileName}`, svgXml, "utf8");
      this.qrAssetRel = `data/${fileName}`;
      if (cx) {
        for (const ms of [80, 260]) {
          this.qrSettleTimers.push(
            cx.timer.after(ms, (cx) => {
              this.qrPaintRev = (this.qrPaintRev ?? 0) + 1;
              cx.notify();
            }),
          );
        }
      }
    } catch {
      this.qrAssetRel = null;
    }
  }

  async generateInvite(role = "", cx) {
    this.herdError = null;
    try {
      const res = await createHerdInvite({ role, ttlHours: 168 });
      this.inviteRole = role;
      this.inviteURI = res.invite_uri || "";
      if (this.inviteURI) await this.writeQRImage(this.inviteURI, cx);
      this.showInviteCard = true;
    } catch (e) {
      this.herdError = String(e?.message ?? e);
    }
    cx?.notify();
  }

  doCreateHerd(cx) {
    if (this.herdBusy) return;
    this.herdBusy = true;
    this.herdError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await initHerd({
          alias: this.aliasInput.value(),
          policy: this.newPolicy,
        });
        if (res.invite_uri) {
          this.inviteURI = res.invite_uri;
          await this.writeQRImage(this.inviteURI, cx);
          this.showInviteCard = true;
        }
        await this.refreshHerd(cx);
        notify({
          title: tr("个人设备群已创建", "Personal Herd initialized"),
          body: `${res.alias} · VIP ${res.vip}`,
          level: "success",
          timeout: 3200,
        });
      } catch (e) {
        this.herdError = String(e?.message ?? e);
      } finally {
        this.herdBusy = false;
        cx.notify();
      }
    });
  }

  doJoinHerd(cx) {
    const token = this.joinTokenInput.value().trim();
    if (!token || this.herdBusy) return;
    this.herdBusy = true;
    this.herdError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await joinHerd({
          token,
          alias: this.aliasInput.value(),
          policy: this.newPolicy,
        });
        this.joinTokenInput.set_value("");
        await this.refreshHerd(cx);
        notify({
          title: tr("已成功加入设备群", "Joined Herd successfully"),
          body: `${res.alias} · VIP ${res.vip}`,
          level: "success",
          timeout: 3200,
        });
      } catch (e) {
        this.herdError = String(e?.message ?? e);
      } finally {
        this.herdBusy = false;
        cx.notify();
      }
    });
  }

  doToggleDaemon(cx) {
    if (this.herdBusy) return;
    const running = Boolean(this.herdStatus?.daemon_running);
    this.herdBusy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if (running) await stopHerdDaemon();
        else await startHerdDaemon();
        await this.refreshHerd(cx);
      } catch (e) {
        this.herdError = String(e?.message ?? e);
      } finally {
        this.herdBusy = false;
        cx.notify();
      }
    });
  }

  doCyclePolicy(cx) {
    const cur = this.herdStatus?.mount_policy ?? "full-mesh";
    const idx = POLICIES.findIndex((p) => p.id === cur);
    const next = POLICIES[(idx + 1) % POLICIES.length].id;
    cx.spawn(async (cx) => {
      try {
        await setHerdMountPolicy(next);
        await this.refreshHerd(cx);
      } catch (e) {
        this.herdError = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  doInstallSidecar(cx) {
    if (this.installingSidecar) return;
    this.installingSidecar = true;
    this.herdError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await installEasyTierSidecar();
        await triggerHerdReconcile();
        await this.refreshHerd(cx);
        notify({
          title: tr("EasyTier 用户态引擎已就绪", "EasyTier userspace engine installed"),
          body: res.installed_dir || "~/.herdr/bin",
          level: "success",
        });
      } catch (e) {
        this.herdError = String(e?.message ?? e);
      } finally {
        this.installingSidecar = false;
        cx.notify();
      }
    });
  }

  doRevokePeer(peer, cx) {
    if (this.confirmRevokeId !== peer.node_id) {
      this.confirmRevokeId = peer.node_id;
      cx.timer.after(4000, (cx) => {
        if (this.confirmRevokeId === peer.node_id) {
          this.confirmRevokeId = null;
          cx.notify();
        }
      });
      cx.notify();
      return;
    }
    this.confirmRevokeId = null;
    cx.spawn(async (cx) => {
      try {
        await revokeHerdPeer(peer.node_id, "ui_revoke");
        await this.refreshHerd(cx);
        notify({
          title: tr("已签发全群吊销令", "Device revoked from Herd"),
          body: `${peer.alias || peer.node_id} (4401)`,
          level: "warning",
        });
      } catch (e) {
        this.herdError = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  doLeaveHerd(cx) {
    if (!this.confirmLeave) {
      this.confirmLeave = true;
      cx.timer.after(4000, (cx) => {
        this.confirmLeave = false;
        cx.notify();
      });
      cx.notify();
      return;
    }
    this.confirmLeave = false;
    cx.spawn(async (cx) => {
      try {
        await leaveHerd();
        this.inviteURI = "";
        this.qrAssetRel = null;
        this.showInviteCard = false;
        await this.refreshHerd(cx);
      } catch (e) {
        this.herdError = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  // =========================================================================
  // SSH Hosts Actions (preserved 100%)
  // =========================================================================

  async refreshSSH() {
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
      const r = await hc(["machine", "add", target, "--json"]).catch((e) => ({
        code: 1,
        stderr: String(e),
        stdout: "",
      }));
      let why = null;
      try {
        why =
          r.code === 0
            ? null
            : (JSON.parse(r.stdout || r.stderr).error ?? { message: (r.stderr || r.stdout).trim() });
      } catch {
        why = { message: (r.stderr || r.stdout || tr("未响应", "No response")).trim() };
      }
      if (!why) {
        delete this.state[target];
        this.input.set_value("");
        this.typed = "";
        await this.refreshSSH();
        await this.checkMac(target);
      } else if (
        ["hc_missing", "incompatible", "login_needed", "auth_failed", "host_key"].includes(why.kind) ||
        /password|passphrase|host key|permission denied|login/i.test(why.message ?? "")
      ) {
        const quoted = shellArg(target);
        this.pending.add(target);
        this.state[target] = tr(
          `未能自动添加 ${target}：需要交互确认（密码、新主机密钥或安装 herdr-core）。请在终端执行 \`hc machine add ${quoted}\`。`,
          `Could not add ${target} automatically: interactive confirmation is required. Run \`hc machine add ${quoted}\` in a terminal.`,
        );
      } else {
        this.state[target] = why.message || tr("添加失败", "Failed to add");
      }
      await this.refreshSSH();
      cx.notify();
    });
  }

  async checkMac(target) {
    const m = this.added.find((x) => x.target === target || x.name === target);
    if (!m) return;
    const r = await exec(
      "sh",
      ["-c", 'uname; command -v herdr-core || echo "$HOME/.local/bin/herdr-core"'],
      { on: m.name },
    ).catch(() => null);
    const [os, core] = (r?.stdout ?? "").trim().split("\n");
    if (os === "Darwin") this.macs[target] = { name: m.name, core: core ?? "~/.local/bin/herdr-core" };
  }

  close() {
    this.cancelQrSettleTimers();
    closeOverlay(props().overlay);
  }

  key(e, cx) {
    if (e.key === "escape") {
      this.close();
      cx.stop_propagation();
    }
  }

  // =========================================================================
  // One-Herd UI Renderers
  // =========================================================================

  linkPill(t, mode, latMs) {
    if (!mode) return null;
    const tone = mode === "LAN" ? t.ansi2 : mode === "Relay" ? t.ansi3 : t.accent;
    const rtt = latMs > 0 ? ` ${Math.round(latMs)}ms` : "";
    return div()
      .px(6)
      .py(1)
      .rounded(5)
      .bg(withAlpha(tone, "22"))
      .text_size(10.5)
      .font_semibold()
      .text_color(tone)
      .child(`${mode}${rtt}`);
  }

  renderHerdOnboarding(t) {
    return v_flex()
      .flex_1()
      .min_h(0)
      .gap(12)
      .overflow_y_scrollbar()
      .child(
        v_flex()
          .p(13)
          .gap(6)
          .rounded(10)
          .border_1()
          .border_color(withAlpha(t.accent, "44"))
          .bg(withAlpha(t.accent, "0e"))
          .child(
            div()
              .font_semibold()
              .text_size(13)
              .text_color(t.foreground)
              .child(tr("One-Herd 一码入群 · 免公网 / 免虚拟网卡互联", "One-Herd Zero-Config Multi-Machine Mesh")),
          )
          .child(
            div()
              .text_size(12)
              .line_height("18px")
              .text_color(t.muted)
              .child(
                tr(
                  "基于用户态 smoltcp 组网与 Ed25519 群根证书：无需公网 VPS、无需配置 Windows OpenSSH、无需安装 wintun 虚拟网卡驱动，任意新电脑或手机扫码/粘贴口令一次即可自动发现群内全部主机并 2 秒无感重连。",
                  "Pure userspace smoltcp mesh + Ed25519 Herd certificates: no public VPS, no sshd setup, no TUN/VPN conflict. Pair once to auto-discover all machines with <2s reconnect.",
                ),
              ),
          ),
      )
      .child(
        v_flex()
          .gap(6)
          .child(
            div()
              .text_size(11.5)
              .font_medium()
              .text_color(t.dim)
              .child(tr("1. 设置本机标识与挂载策略", "1. Device Alias & Mount Policy")),
          )
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(
                h_flex()
                  .flex_1()
                  .h(33)
                  .px(10)
                  .items_center()
                  .rounded(8)
                  .border_1()
                  .border_color(t.input)
                  .bg(t.background)
                  .child(Input.new(this.aliasInput).flex_1().text_size(12.8).text_color(t.foreground)),
              )
              .children(
                POLICIES.map((pol) => {
                  const on = this.newPolicy === pol.id;
                  return div()
                    .id(`pol-init-${pol.id}`)
                    .h(33)
                    .px(9)
                    .flex()
                    .items_center()
                    .rounded(7)
                    .border_1()
                    .border_color(on ? t.accent : t.border)
                    .bg(on ? withAlpha(t.accent, "20") : t.raised)
                    .text_size(11.5)
                    .text_color(on ? t.foreground : t.muted)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click((_e, cx) => {
                      this.newPolicy = pol.id;
                      cx.notify();
                    })
                    .child(tr(pol.zh, pol.en));
                }),
              ),
          ),
      )
      .child(
        v_flex()
          .p(13)
          .gap(8)
          .rounded(10)
          .border_1()
          .border_color(t.border)
          .bg(t.surface)
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .child(
                v_flex()
                  .gap(3)
                  .child(
                    div()
                      .font_semibold()
                      .text_size(13)
                      .text_color(t.foreground)
                      .child(tr("方式 A：作为首台电脑创建新设备群", "Option A: Initialize a New Herd")),
                  )
                  .child(
                    div()
                      .text_size(11.8)
                      .text_color(t.dim)
                      .child(tr("自动生成 Ed25519 群根密钥、确定性 10.144.x.y 虚拟 IP 与入群二维码。", "Generates Ed25519 HerdRootKey, deterministic 10.144.x.y VIP, and join QR code.")),
                  ),
              )
              .child(
                div()
                  .id("herd-btn-create")
                  .h(33)
                  .px(14)
                  .flex()
                  .items_center()
                  .gap(6)
                  .rounded(8)
                  .bg(t.solid)
                  .text_color(t.solid_foreground)
                  .text_size(12.5)
                  .font_medium()
                  .cursor_pointer()
                  .hover((s) => s.opacity(0.9))
                  .on_click((_e, cx) => this.doCreateHerd(cx))
                  .child(svg(I("network")).size(13.5))
                  .child(this.herdBusy ? tr("初始化中…", "Initializing…") : tr("创建我的设备群", "Create My Herd")),
              ),
          ),
      )
      .child(
        v_flex()
          .p(13)
          .gap(8)
          .rounded(10)
          .border_1()
          .border_color(t.border)
          .bg(t.surface)
          .child(
            div()
              .font_semibold()
              .text_size(13)
              .text_color(t.foreground)
              .child(tr("方式 B：输入离线口令加入已有设备群", "Option B: Join an Existing Herd")),
          )
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(
                h_flex()
                  .flex_1()
                  .h(33)
                  .px(10)
                  .items_center()
                  .rounded(8)
                  .border_1()
                  .border_color(t.input)
                  .bg(t.background)
                  .child(Input.new(this.joinTokenInput).flex_1().text_size(12.5).text_color(t.foreground)),
              )
              .child(
                div()
                  .id("herd-btn-join")
                  .h(33)
                  .px(14)
                  .flex()
                  .items_center()
                  .rounded(8)
                  .border_1()
                  .border_color(t.input)
                  .bg(t.raised)
                  .text_size(12.5)
                  .font_medium()
                  .text_color(t.foreground)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => this.doJoinHerd(cx))
                  .child(tr("加入设备群", "Join Herd")),
              ),
          ),
      )
      .when(Boolean(this.herdError), (el) =>
        el.child(
          div()
            .p(10)
            .rounded(8)
            .bg(withAlpha(t.blocked, "18"))
            .border_1()
            .border_color(withAlpha(t.blocked, "44"))
            .text_size(12)
            .text_color(t.blocked)
            .child(this.herdError),
        ),
      );
  }

  renderHerdDashboard(t, st) {
    const peers = st.peers ?? [];
    const mobiles = st.mobile_peers ?? [];
    const polObj = POLICIES.find((p) => p.id === st.mount_policy) ?? POLICIES[0];
    const sc = st.sidecar ?? {};

    return v_flex()
      .flex_1()
      .min_h(0)
      .gap(10)
      .overflow_y_scrollbar()
      // 1. Self Node & Daemon Control Card
      .child(
        v_flex()
          .p(12)
          .gap(8)
          .rounded(10)
          .border_1()
          .border_color(t.border)
          .bg(t.surface)
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(svg(I("monitor")).size(15).text_color(t.accent))
              .child(
                div()
                  .font_semibold()
                  .text_size(13.5)
                  .text_color(t.foreground)
                  .child(`hp-${st.alias || "local"}`),
              )
              .child(
                div()
                  .px(6)
                  .py(1)
                  .rounded(4)
                  .bg(t.raised)
                  .text_size(11)
                  .text_color(t.muted)
                  .child(`VIP ${st.vip}`),
              )
              .child(
                div()
                  .px(6)
                  .py(1)
                  .rounded(4)
                  .bg(withAlpha(st.daemon_running ? t.ansi2 : t.blocked, "22"))
                  .text_size(10.8)
                  .font_medium()
                  .text_color(st.daemon_running ? t.ansi2 : t.blocked)
                  .child(st.daemon_running ? tr("守护进程运行中", "Daemon Active") : tr("守护进程未运行", "Daemon Stopped")),
              )
              .child(div().flex_1())
              .child(
                div()
                  .id("herd-cycle-policy")
                  .h(26)
                  .px(8)
                  .flex()
                  .items_center()
                  .rounded(6)
                  .border_1()
                  .border_color(t.border)
                  .bg(t.raised)
                  .text_size(11.5)
                  .text_color(t.muted)
                  .cursor_pointer()
                  .tooltip(tr("点击切换挂载策略", "Click to cycle mount policy"))
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click((_e, cx) => this.doCyclePolicy(cx))
                  .child(tr(`策略：${polObj.zh}`, `Policy: ${polObj.en}`)),
              )
              .child(
                div()
                  .id("herd-toggle-daemon")
                  .h(26)
                  .px(9)
                  .flex()
                  .items_center()
                  .rounded(6)
                  .border_1()
                  .border_color(t.input)
                  .bg(t.raised)
                  .text_size(11.5)
                  .text_color(t.foreground)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => this.doToggleDaemon(cx))
                  .child(st.daemon_running ? tr("停止服务", "Stop") : tr("启动服务", "Start")),
              )
              .when(Boolean(st.is_owner), (el) =>
                el.child(
                  h_flex()
                    .id("herd-toggle-qr")
                    .h(26)
                    .px(10)
                    .gap(5)
                    .items_center()
                    .rounded(6)
                    .bg(t.solid)
                    .text_color(t.solid_foreground)
                    .text_size(11.5)
                    .font_medium()
                    .cursor_pointer()
                    .hover((s) => s.opacity(0.9))
                    .on_click((_e, cx) => {
                      this.showInviteCard = !this.showInviteCard;
                      if (this.showInviteCard && !this.inviteURI) {
                        cx.spawn(async (cx) => {
                          await this.generateInvite("", cx);
                        });
                      }
                      cx.notify();
                    })
                    .child(svg(I("qrcode")).size(12.5))
                    .child(this.showInviteCard ? tr("收起二维码", "Hide QR") : tr("邀请新设备", "Invite Device")),
                ),
              ),
          )
          // EasyTier Sidecar Status Bar
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .text_size(11.5)
              .text_color(t.dim)
              .child(div().child(`${tr("群网络", "Mesh")}: ${st.network_name} · NodeID: ${st.node_id}`))
              .child(div().flex_1())
              .child(
                sc.installed && (sc.running || !sc.last_error)
                  ? div()
                      .text_color(sc.running ? t.ansi2 : t.muted)
                      .child(
                        sc.running
                          ? tr("● EasyTier smoltcp 用户态隧道已就绪 (:25888)", "● EasyTier smoltcp mesh active (:25888)")
                          : tr("○ EasyTier 已安装（随守护进程启动）", "○ EasyTier installed"),
                      )
                  : h_flex()
                      .gap(6)
                      .items_center()
                      .child(div().text_color(t.ansi3).child(sc.last_error || tr("未检测到 easytier-core", "easytier-core not installed")))
                      .child(
                        div()
                          .id("herd-install-et")
                          .px(8)
                          .py(2)
                          .rounded(5)
                          .bg(withAlpha(t.accent, "24"))
                          .text_color(t.accent)
                          .font_medium()
                          .cursor_pointer()
                          .hover((s) => s.bg(withAlpha(t.accent, "36")))
                          .on_click((_e, cx) => this.doInstallSidecar(cx))
                          .child(
                            this.installingSidecar
                              ? tr("正在下载安装…", "Downloading…")
                              : sc.installed ? tr("修复组网引擎", "Repair mesh engine") : tr("安装组网引擎", "Install mesh engine"),
                          ),
                      ),
              ),
          ),
      )
      // 2. Invite QR Code & Token Card
      .when(this.showInviteCard && Boolean(st.is_owner), (el) =>
        el.child(
          h_flex()
            .p(12)
            .gap(14)
            .items_center()
            .rounded(10)
            .border_1()
            .border_color(withAlpha(t.accent, "55"))
            .bg(withAlpha(t.accent, "0c"))
            .when(Boolean(this.qrAssetRel), (qEl) =>
              qEl.child(
                div()
                  .p(4)
                  .rounded(8)
                  .bg("#ffffff")
                  .flex_none()
                  .child(
                    div()
                      .id(`qr-im-${this.qrPaintRev ?? 0}`)
                      .flex_none()
                      .child(image(this.qrAssetRel).w(124).h(124)),
                  ),
              ),
            )
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .gap(7)
                .child(
                  div()
                    .font_semibold()
                    .text_size(13)
                    .text_color(t.foreground)
                    .child(tr("扫码或复制口令添加新电脑 / 手机（7天有效）", "Scan QR or Copy Token to Pair New Device (7d TTL)")),
                )
                .child(
                  div()
                    .text_size(11.8)
                    .line_height("17px")
                    .text_color(t.muted)
                    .child(
                      tr(
                        "口令内置受根密钥签名的临时入群凭证（不暴露群私钥），在另一台电脑打开本面板粘贴即可自动完成双向验签与 `hc machine add --via` 挂载。",
                        "Contains a time-bounded enrollment delegation signed by HerdRootKey (root private key never leaves this PC).",
                      ),
                    ),
                )
                .child(
                  h_flex()
                    .gap(6)
                    .items_center()
                    .child(
                      div()
                        .flex_1()
                        .min_w(0)
                        .px(8)
                        .py(4)
                        .rounded(6)
                        .bg(t.background)
                        .border_1()
                        .border_color(t.border)
                        .truncate()
                        .text_size(11)
                        .text_color(t.dim)
                        .child(this.inviteURI || "…"),
                    )
                    .child(
                      div()
                        .id("herd-copy-invite")
                        .h(27)
                        .px(10)
                        .flex()
                        .items_center()
                        .rounded(6)
                        .bg(t.solid)
                        .text_color(t.solid_foreground)
                        .text_size(11.5)
                        .font_medium()
                        .cursor_pointer()
                        .on_click((_e, cx) => {
                          if (!this.inviteURI) return;
                          cx.write_to_clipboard(this.inviteURI);
                          this.copiedKey = "invite";
                          cx.notify();
                        })
                        .child(this.copiedKey === "invite" ? tr("已复制口令", "Copied!") : tr("复制入群口令", "Copy Token")),
                    )
                    .child(
                      div()
                        .id("herd-regen-invite")
                        .h(27)
                        .px(8)
                        .flex()
                        .items_center()
                        .rounded(6)
                        .bg(t.raised)
                        .text_size(11.5)
                        .text_color(t.muted)
                        .cursor_pointer()
                        .hover((s) => s.bg(t.hover).text_color(t.foreground))
                        .on_click((_e, cx) => {
                          cx.spawn(async (cx) => await this.generateInvite(this.inviteRole, cx));
                        })
                        .child(tr("重签", "Rotate")),
                    ),
                ),
            ),
        ),
      )
      // 3. PeerCenter Topology Section
      .child(
        h_flex()
          .pt(2)
          .items_center()
          .justify_between()
          .child(
            div()
              .text_size(11.5)
              .font_medium()
              .text_color(t.dim)
              .child(
                tr(
                  `群内发现的设备拓扑 (${peers.length} 台桌面端 · ${mobiles.length} 台移动端)`,
                  `Discovered Herd Topology (${peers.length} desktop · ${mobiles.length} mobile)`,
                ),
              ),
          )
          .child(
            div()
              .id("herd-manual-probe")
              .px(7)
              .py(2)
              .rounded(5)
              .text_size(11)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => {
                cx.spawn(async (cx) => {
                  await triggerHerdReconcile();
                  await this.refreshHerd(cx);
                  cx.notify();
                });
              })
              .child(tr("立即巡检拓扑", "Probe Now")),
          ),
      )
      .when(peers.length === 0 && mobiles.length === 0, (el) =>
        el.child(
          v_flex()
            .p(16)
            .gap(5)
            .items_center()
            .rounded(9)
            .border_1()
            .border_color(t.border)
            .bg(t.surface)
            .text_color(t.dim)
            .child(div().text_size(12.5).text_color(t.muted).child(tr("等待群内其他设备上线…", "Waiting for other Herd devices to come online…")))
            .child(
              div()
                .text_size(11.5)
                .child(
                  tr(
                    "另一台电脑入群并启动守护进程后，PeerCenter 将在 2~4 秒内自动发现并完成免密挂载。",
                    "Once another machine joins this Herd, PeerCenter will auto-discover and mount it within 2~4s.",
                  ),
                ),
            ),
        ),
      )
      .children(
        peers.map((p) => {
          const stMeta = PEER_STATES[p.state] ?? { zh: p.state, en: p.state, tone: "dim" };
          const stColor = t[stMeta.tone] ?? t.dim;
          return h_flex()
            .id(`herd-peer-${p.node_id}`)
            .px(12)
            .py(9)
            .gap(10)
            .items_center()
            .rounded(9)
            .border_1()
            .border_color(t.border)
            .bg(t.surface)
            .child(svg(I("server")).size(15).text_color(p.state === "MOUNTED" ? t.ansi2 : t.muted))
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
                        .font_medium()
                        .text_size(13)
                        .text_color(t.foreground)
                        .child(p.alias || `hp-${p.remote_alias || p.node_id}`),
                    )
                    .when(Boolean(p.link_mode), (el) => el.child(this.linkPill(t, p.link_mode, p.lat_ms)))
                    .child(
                      div()
                        .px(6)
                        .py(1)
                        .rounded(4)
                        .bg(withAlpha(stColor, "20"))
                        .text_size(10.5)
                        .text_color(stColor)
                        .child(tr(stMeta.zh, stMeta.en)),
                    ),
                )
                .child(
                  div()
                    .text_size(11)
                    .text_color(t.dim)
                    .truncate()
                    .child(
                      [
                        `VIP ${p.vip}`,
                        p.local_slot ? `127.0.0.1:${p.local_slot}` : null,
                        p.os_platform || null,
                        p.tunnel_proto ? p.tunnel_proto.toUpperCase() : null,
                        p.last_error ? `⚠ ${p.last_error}` : null,
                      ]
                        .filter(Boolean)
                        .join(" · "),
                    ),
                ),
            )
            .when(p.state === "MOUNTED" && Boolean(p.alias), (el) =>
              el.child(
                div()
                  .id(`herd-open-space-${p.node_id}`)
                  .h(26)
                  .px(9)
                  .flex()
                  .items_center()
                  .rounded(6)
                  .bg(t.solid)
                  .text_color(t.solid_foreground)
                  .text_size(11.5)
                  .cursor_pointer()
                  .on_click(() => {
                    this.close();
                    createSpaceWithNewTab({ machine: p.alias });
                  })
                  .child(tr("新建工作区", "New Space")),
              ),
            )
            .when((p.state === "DEGRADED" || p.state === "OFFLINE") && Boolean(p.alias), (el) =>
              el.child(
                div()
                  .id(`herd-wake-${p.node_id}`)
                  .h(26)
                  .px(8)
                  .flex()
                  .items_center()
                  .rounded(6)
                  .bg(t.raised)
                  .text_size(11.5)
                  .text_color(t.foreground)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => {
                    cx.spawn(async (cx) => {
                      await wakeHerdMachine(p.alias);
                      await this.refreshHerd(cx);
                      cx.notify();
                    });
                  })
                  .child(tr("唤醒重连", "Wake")),
              ),
            )
            .when(Boolean(st.is_owner) && p.state !== "REVOKED", (el) =>
              el.child(
                div()
                  .id(`herd-revoke-${p.node_id}`)
                  .h(26)
                  .px(8)
                  .flex()
                  .items_center()
                  .rounded(6)
                  .bg(this.confirmRevokeId === p.node_id ? withAlpha(t.blocked, "28") : t.raised)
                  .text_size(11)
                  .text_color(this.confirmRevokeId === p.node_id ? t.blocked : t.dim)
                  .cursor_pointer()
                  .hover((s) => s.text_color(t.blocked))
                  .on_click((_e, cx) => this.doRevokePeer(p, cx))
                  .child(this.confirmRevokeId === p.node_id ? tr("确认吊销", "Confirm") : tr("吊销", "Revoke")),
              ),
            );
        }),
      )
      .children(
        mobiles.map((m) =>
          h_flex()
            .id(`herd-mob-${m.node_id}`)
            .px(12)
            .py(8)
            .gap(10)
            .items_center()
            .rounded(9)
            .border_1()
            .border_color(t.border)
            .bg(t.surface)
            .child(svg(I("sparkles")).size(14).text_color(t.accent))
            .child(div().font_medium().text_size(12.5).child(m.hostname))
            .child(this.linkPill(t, m.link_mode, m.lat_ms))
            .child(div().flex_1().text_size(11).text_color(t.dim).child(tr("移动端控制器（仅入站访问 :17501）", "Mobile Controller (inbound :17501 only)"))),
        ),
      )
      .when(Boolean(this.herdError), (el) =>
        el.child(
          div()
            .p(9)
            .rounded(8)
            .bg(withAlpha(t.blocked, "18"))
            .text_size(12)
            .text_color(t.blocked)
            .child(this.herdError),
        ),
      )
      .child(
        h_flex()
          .pt(4)
          .justify_end()
          .child(
            div()
              .id("herd-leave-btn")
              .px(8)
              .py(3)
              .rounded(5)
              .text_size(11)
              .text_color(this.confirmLeave ? t.blocked : t.dim)
              .cursor_pointer()
              .hover((s) => s.text_color(t.blocked))
              .on_click((_e, cx) => this.doLeaveHerd(cx))
              .child(
                this.confirmLeave
                  ? tr("再次点击确认解绑并退出当前设备群", "Click again to unbind & leave Herd")
                  : tr("退出当前设备群…", "Leave Herd…"),
              ),
          ),
      );
  }

  // =========================================================================
  // SSH UI Renderers
  // =========================================================================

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
      .child(
        div()
          .text_size(12.8)
          .font_semibold()
          .text_color(t.foreground)
          .child(tr(`断开连接后 ${m.name} 上的智能体会停止`, `Agents on ${m.name} will stop after disconnect`)),
      )
      .child(
        div()
          .text_size(12.5)
          .line_height("18px")
          .text_color(t.muted)
          .child(
            tr(
              "当最后一个登录会话结束（如笔记本休眠）时，该服务器会终止后台进程。",
              "This server terminates background processes when your last login session ends.",
            ),
          ),
      )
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
      .child(
        div()
          .text_size(12.8)
          .font_semibold()
          .text_color(t.foreground)
          .child(tr(`${mac.name} 为 macOS：请授予完全磁盘访问权限`, `${mac.name} is macOS: grant Full Disk Access`)),
      )
      .child(
        div()
          .px(8)
          .py(4)
          .rounded(6)
          .bg(t.background)
          .border_1()
          .border_color(t.border)
          .text_size(12)
          .text_color(t.foreground)
          .child(mac.core),
      )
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
              .on_click((_e, cx) => {
                exec("open", ["x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"], {
                  on: mac.name,
                }).catch(() => null);
                this.opened[target] = true;
                cx.notify();
              })
              .child(tr(`在 ${mac.name} 打开系统设置`, `Open System Settings on ${mac.name}`)),
          ),
      );
  }

  message(t, target) {
    const text = String(this.state[target]).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const command = `hc machine add ${shellArg(target)}`;
    return v_flex()
      .gap(5)
      .child(
        div()
          .text_size(12)
          .text_color(t.blocked)
          .child(TextView.html(`ma-message-${target}`, `<span>${text}</span>`).selectable(true)),
      )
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

  sshRow(t, target, label, sub) {
    const st = this.state[target];
    const done = this.isAdded(target);
    const machine = this.added.find((m) => m.target === target || m.name === target || m.host === target);
    const right = done
      ? h_flex()
          .gap(5)
          .items_center()
          .text_size(12)
          .text_color(t.ansi2)
          .child(svg(I("circle-check")).size(13))
          .child(tr("已添加", "Added"))
      : st === "adding"
        ? h_flex()
            .gap(6)
            .items_center()
            .text_size(12)
            .text_color(t.muted)
            .child(svg(I("spinner")).size(12).text_color(t.working).spin(900))
            .child(tr("连接中…", "Connecting…"))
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
          .h(38)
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
      .when(typeof st === "string" && st !== "adding", (el) =>
        el.child(div().px(35).pb(6).child(this.message(t, target))),
      )
      .when(Boolean(this.macs[target]), (el) => el.child(this.macCard(t, target)))
      .when(machine?.keeps_running_after_logout === false, (el) => el.child(this.logoutCard(t, machine)));
  }

  renderSSHTab(t) {
    const hosts = this.hosts ?? [];
    return v_flex()
      .flex_1()
      .min_h(0)
      .gap(8)
      .child(
        div()
          .text_size(12.5)
          .text_color(t.muted)
          .child(
            tr(
              "通过传统 SSH 连接已开放公网或内网端口的远程 Linux / macOS 开发服务器：",
              "Connect remote servers or dev boxes reachable directly over SSH:",
            ),
          ),
      )
      .child(
        div()
          .pt(4)
          .text_size(11.5)
          .font_medium()
          .text_color(t.dim)
          .child(
            hosts.length
              ? tr("来自 ~/.ssh/config 的主机", "Hosts from ~/.ssh/config")
              : tr("未在 ~/.ssh/config 中发现主机配置", "No hosts found in ~/.ssh/config"),
          ),
      )
      .child(
        v_flex()
          .id("ma-hosts")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .children([
            ...(this.hosts === null
              ? [div().px(10).py(8).text_size(12.5).text_color(t.dim).child(tr("正在读取 ~/.ssh/config…", "Reading ~/.ssh/config…"))]
              : hosts
                  .filter((h) => !this.isAdded(h.alias))
                  .map((h) =>
                    this.sshRow(
                      t,
                      h.alias,
                      h.alias,
                      [h.user, h.hostname].filter(Boolean).join("@") ||
                        (h.aliases.length ? tr(`别名 ${h.aliases.join(", ")}`, `Alias ${h.aliases.join(", ")}`) : ""),
                    ),
                  )),
            ...this.added.map((m) => this.sshRow(t, m.target, m.name, m.target)),
          ]),
      )
      .child(
        div()
          .pt(4)
          .text_size(11.5)
          .font_medium()
          .text_color(t.dim)
          .child(tr("或直接输入 SSH 地址 (user@host)", "Or enter an SSH target (user@host)")),
      )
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
      .when(Boolean(this.typed.trim() && this.state[this.typed.trim()]), (el) =>
        el.child(div().pt(4).child(this.message(t, this.typed.trim()))),
      );
  }

  render() {
    const t = theme();
    const tabBtn = (id, iconName, labelText) => {
      const on = this.tab === id;
      return h_flex()
        .id(`ma-tab-${id}`)
        .h(30)
        .px(12)
        .gap(6)
        .items_center()
        .rounded(7)
        .cursor_pointer()
        .bg(on ? t.selected : "#00000000")
        .text_color(on ? t.foreground : t.muted)
        .font_medium()
        .text_size(12.5)
        .hover((s) => s.bg(on ? t.selected : t.hover))
        .on_click((_e, cx) => {
          this.tab = id;
          if (id === "ssh") cx.timer.after(80, () => this.input.focus());
          cx.notify();
        })
        .child(svg(I(iconName)).size(13.5).text_color(on ? t.accent : t.muted))
        .child(labelText);
    };

    return v_flex()
      .id("plus-machine-add")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .min_h(0)
      .p(18)
      .gap(12)
      .bg(t.popover)
      .text_color(t.foreground)
      .child(
        h_flex()
          .items_center()
          .gap(10)
          .child(
            h_flex()
              .p(3)
              .gap(3)
              .rounded(9)
              .bg(t.chrome)
              .border_1()
              .border_color(t.border)
              .child(tabBtn("herd", "network", tr("我的设备群 (One-Herd)", "My Herd (P2P Mesh)")))
              .child(tabBtn("ssh", "server", tr("SSH 传统主机", "SSH Hosts"))),
          )
          .child(div().flex_1())
          .child(
            div()
              .id("ma-esc")
              .px(7)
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
      .child(
        this.tab === "ssh"
          ? this.renderSSHTab(t)
          : this.herdStatus?.herd_joined
            ? this.renderHerdDashboard(t, this.herdStatus)
            : this.renderHerdOnboarding(t),
      );
  }
}
