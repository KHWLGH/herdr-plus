import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { run, props, closeOverlay, theme, spaces, panes, terminals, exec, home, appHome, readTextFile, checking } from "herdr";
import { baseName, createSpaceWithNewTab, effectiveSpaceFolder, execPwsh } from "./shared/utils.js";
import { tr } from "./shared/i18n.js";

function place(s, all = panes()) {
  return effectiveSpaceFolder(s, all) || null;
}

async function root(userHome) {
  const raw = await readTextFile(`${appHome()}/settings.json`);
  const directory = (raw === null ? {} : JSON.parse(raw))?.worktrees?.directory ?? "~/.herdr/worktrees";
  if (typeof directory !== "string" || !directory.trim()) throw new Error(tr("worktrees.directory 必须为非空路径。", "worktrees.directory must be a non-empty path."));
  let path = directory.replace(/\\/g, "/");
  if (path === "~" || path.startsWith("~/")) path = userHome.replace(/\\/g, "/").replace(/\/$/, "") + path.slice(1);
  if (!path.startsWith("/") && !/^[A-Za-z]:\//.test(path)) throw new Error(tr("worktrees.directory 必须为绝对路径或以 ~/ 开头。", "worktrees.directory must be an absolute path or start with ~/."));
  return path.replace(/\/+$/, "");
}

const tilde = (path, userHome) => {
  const [p, h] = [path, userHome].map((s) => s.replace(/\\/g, "/"));
  return p.startsWith(h) ? `~${p.slice(h.length)}` : path;
};

const slug = (branch) => {
  const normalized = branch.normalize("NFC");
  const name = normalized.replace(/[^\p{L}\p{M}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "");
  if (name) return name;
  let hash = 2166136261;
  for (const char of normalized) hash = Math.imul(hash ^ char.codePointAt(0), 16777619);
  return `branch-${(hash >>> 0).toString(16).padStart(8, "0")}`;
};

const ago = (s) => {
  const d = Date.now() / 1000 - s;
  if (d < 3600) {
    const m = Math.max(1, Math.round(d / 60));
    return tr(`${m}分`, `${m}m`);
  }
  if (d < 86400) {
    const h = Math.round(d / 3600);
    return tr(`${h}小时`, `${h}h`);
  }
  if (d < 86400 * 60) {
    const days = Math.round(d / 86400);
    return tr(`${days}天`, `${days}d`);
  }
  const mo = Math.round(d / 86400 / 30);
  return tr(`${mo}个月`, `${mo}mo`);
};

async function git(cwd, args, on, timeout) {
  const r = await exec("git", args, { cwd, on, ...(timeout === undefined ? {} : { timeout }) });
  return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? r.stdout ?? "").trim() };
}

async function checkouts(repo, on) {
  const [list, refs] = await Promise.all([
    git(repo.main, ["worktree", "list", "--porcelain"], on),
    git(repo.main, ["for-each-ref", "--format=%(refname:short)%09%(committerdate:unix)", "refs/heads"], on),
  ]);
  if (!list.ok) throw new Error(list.err || tr("git worktree list 执行失败。", "git worktree list failed."));
  const when = new Map(refs.out.split("\n").map((l) => l.split("\t")).map(([b, at]) => [b, Number(at) || 0]));
  const out = [];
  for (const block of list.out.split(/\n\n+/)) {
    const lines = block.split("\n");
    const path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    if (!path || lines.some((l) => l === "bare" || l.startsWith("prunable"))) continue;
    const branch = lines.find((l) => l.startsWith("branch "))?.slice(7).replace(/^refs\/heads\//, "") ?? null;
    out.push({ path, branch, main: out.length === 0, at: branch ? (when.get(branch) ?? 0) : 0 });
  }
  return out.sort((a, b) => b.main - a.main || b.at - a.at);
}

function spaceOf(path, all, on, spaceList, paneList) {
  const inside = (p, dir) => p === dir || p.startsWith(dir + "/");
  return spaceList.find(
    (s) =>
      (s.machine ?? null) === (on ?? null) &&
      (() => {
        const at = place(s, paneList)?.replace(/\\/g, "/");
        if (!at || !inside(at, path)) return false;
        return !all.some((c) => c.path !== path && c.path.length > path.length && inside(at, c.path));
      })(),
  );
}

async function modules(gitDir, config, on, out = [], parent = "") {
  const keys = await git(gitDir, ["--git-dir", gitDir, "config", ...config, "-z", "--get-regexp", "^submodule\\..*\\.path$"], on);
  if (!keys.ok) return out;
  for (const record of keys.out.split("\0").filter(Boolean)) {
    const at = record.indexOf("\n");
    const name = record.slice("submodule.".length, at - ".path".length);
    const dir = `${gitDir}/modules/${name}`;
    if (!(await git(gitDir, ["--git-dir", dir, "rev-parse", "--git-dir"], on)).ok) continue;
    const pinned = await git(gitDir, ["--git-dir", gitDir, "rev-parse", `HEAD:${record.slice(at + 1)}`], on);
    out.push({ name: parent + name, dir, pinned: pinned.ok ? pinned.out : "" });
    if ((await git(gitDir, ["--git-dir", dir, "cat-file", "-e", "HEAD:.gitmodules"], on)).ok) {
      await modules(dir, ["--blob", "HEAD:.gitmodules"], on, out, `${parent + name}/`);
    }
  }
  return out;
}

async function submodules(top, on) {
  const gitDir = await git(top, ["rev-parse", "--absolute-git-dir"], on);
  if (!gitDir.ok) throw new Error(gitDir.err || tr("git rev-parse 执行失败。", "git rev-parse failed."));
  const mods = await modules(gitDir.out, ["--file", `${top}/.gitmodules`], on);
  const unpushed = [];
  for (const m of mods) {
    const local = await git(gitDir.out, ["--git-dir", m.dir, "rev-list", "-n1", "--all", "--not", "--remotes", ...(m.pinned ? [m.pinned] : [])], on);
    if (!local.ok) throw new Error(local.err || tr(`无法检查子模块 ${m.name}。`, `Could not inspect submodule ${m.name}.`));
    if (local.out) unpushed.push(m.name);
  }
  return { mods, unpushed };
}

async function repoOf(folder, on) {
  const [top, common] = await Promise.all([
    git(folder, ["rev-parse", "--show-toplevel"], on),
    git(folder, ["rev-parse", "--path-format=absolute", "--git-common-dir"], on),
  ]);
  if (!top.ok) {
    if (/^fatal: not a git repository\b/i.test(top.err)) return null;
    throw new Error(top.err || tr("git rev-parse --show-toplevel 执行失败。", "git rev-parse --show-toplevel failed."));
  }
  if (!common.ok) {
    throw new Error(common.err || tr("git rev-parse --git-common-dir 执行失败。", "git rev-parse --git-common-dir failed."));
  }
  const main = common.out.endsWith("/.git") ? common.out.slice(0, -5) : common.out;
  const parts = main.split("/");
  const name = parts.at(-1) === ".bare" ? parts.at(-2) : parts.at(-1);
  return { top: top.out, main, name, linked: main !== top.out };
}

export default class PlusWorktree extends View {
  init(_props, cx) {
    this.on = this.space()?.machine;
    this.userHome = this.on ? null : home();
    this.opening = props()?.action === "open";
    this.text = props()?.branch ?? "";
    this.list = undefined;
    this.at = 0;
    this.input = InputState.new({
      value: this.text,
      placeholder: this.opening ? tr("筛选工作树…", "Filter worktrees…") : tr("输入分支名称…", "Branch name…"),
    });
    this.input.on("change", (_e, cx) => {
      this.text = this.input.value();
      this.error = "";
      this.at = 0;
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.go(cx));
    this.inputFocused = true;
    this.input.on("focus", (_e, cx) => {
      this.inputFocused = true;
      cx.notify();
    });
    this.input.on("blur", (_e, cx) => {
      this.inputFocused = false;
      cx.notify();
    });
    this.handle = cx.focus_handle();
    this.handle.focus();
    if (props()?.action !== "remove") this.input.focus();
    this.busy = false;
    this.error = "";
    this.repo = undefined;
    this.dirty = false;
    this.unpushed = [];
    if (checking()) return;

    cx.spawn(async (cx) => {
      try {
        if (this.on) {
          let result;
          try { result = await exec("sh", ["-c", 'printf %s "$HOME"'], { on: this.on }); } catch {}
          if (!result || result.code !== 0 || !result.stdout.trim()) {
            result = await execPwsh(["-NoProfile", "-Command", "[Console]::Write($HOME)"], { on: this.on });
          }
          if (result.code !== 0 || !result.stdout.trim()) throw new Error(tr("无法获取远程主机的用户目录。", "Could not resolve home directory on remote machine."));
          this.userHome = result.stdout.trim().replace(/\\/g, "/");
        }
        if (!this.opening && props()?.action !== "remove") this.root = await root(this.userHome);
        this.folder = props()?.folder || place(this.space()) || this.userHome;
        const repo = await repoOf(this.folder, this.on);
        if (repo && props().action === "remove") {
          this.dirty = (await git(repo.top, ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain"], this.on)).out !== "";
          this.unpushed = (await submodules(repo.top, this.on)).unpushed;
        }
        if (repo && this.opening) this.list = await checkouts(repo, this.on);
        this.repo = repo;
        cx.notify();
        this.handle.focus();
        if (props().action !== "remove") cx.timer.after(100, () => this.input.focus());
        if (props().branch) await this.work(cx);
      } catch (error) {
        this.repo = null;
        this.error = String(error);
        cx.notify();
      }
    });
  }

  space() {
    const p = props() ?? {};
    return spaces().find((s) => s.id === p.space) ?? (p.folder ? { folder: p.folder, machine: p.machine ?? null, name: "" } : undefined);
  }

  close() {
    closeOverlay(props().overlay);
  }

  go(cx) {
    if (this.busy || !this.repo) return;
    cx.spawn(async (cx) => this.work(cx));
  }

  async work(cx) {
    const remove = props()?.action === "remove";
    if (this.busy || !this.repo || (remove && !this.repo.linked)) return;
    this.busy = true;
    this.error = "";
    cx.notify();
    try {
      this.error = remove ? await this.remove(cx) : await this.create();
    } catch (error) {
      this.error = String(error);
    }
    this.busy = false;
    if (!this.error) this.close();
    cx.notify();
  }

  async create() {
    const branch = this.text.trim();
    if (!branch) return tr("请输入分支名称。", "Enter a branch name.");
    const path = `${this.root}/${this.repo.name}/${slug(branch)}`;
    const exists = (await git(this.repo.main, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], this.on)).ok;
    const add = exists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, "HEAD"];
    const r = await git(this.repo.top, add, this.on, 600_000);
    if (!r.ok) return r.err || tr("git worktree add 执行失败。", "git worktree add failed.");
    const p = props();
    if (p.argv) {
      run("space.new", { folder: path, machine: this.on ?? "", tab: p.tab, argv: p.argv });
    } else {
      createSpaceWithNewTab({ folder: path, name: baseName(path), machine: this.on ?? null });
    }
    return "";
  }

  shown() {
    const f = this.text.trim().toLowerCase();
    return (this.list ?? []).filter((c) => !f || `${c.branch ?? ""} ${c.path}`.toLowerCase().includes(f));
  }

  open(c) {
    if (!c) return;
    this.close();
    const s = spaceOf(c.path, this.list, this.on, spaces(), panes());
    if (s) run("space.select", { id: s.id });
    else createSpaceWithNewTab({ folder: c.path, name: baseName(c.path), machine: this.on ?? null });
  }

  async remove(cx) {
    const s = this.space();
    const status = await git(this.repo.top, ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain"], this.on);
    if (!status.ok) return status.err || tr("git status 执行失败。", "git status failed.");
    const { mods, unpushed } = await submodules(this.repo.top, this.on);
    const changed = (status.out && !this.dirty) || unpushed.some((name) => !this.unpushed.includes(name));
    this.dirty ||= status.out !== "";
    this.unpushed = [...new Set([...this.unpushed, ...unpushed])];
    if (changed) return tr("工作区刚有新改动，再次按 Enter 将继续强制移除。", "New changes detected; press Enter again to force remove.");
    const list = await git(this.repo.main, ["-c", "core.quotePath=false", "worktree", "list", "--porcelain"], this.on);
    if (!list.ok) return list.err || tr("git worktree list 执行失败。", "git worktree list failed.");
    const checkout = list.out.split(/\n\n+/).map((record) => record.split("\n")).find(([path]) => path === `worktree ${this.repo.top}`);
    const lock = checkout?.find((field) => field === "locked" || field.startsWith("locked "));
    if (lock) return lock === "locked" ? tr("该工作树已被锁定。", "This worktree is locked.") : tr(`该工作树已被锁定：${lock.slice(7)}`, `This worktree is locked: ${lock.slice(7)}`);

    if (s?.id) {
      const tabs = new Set(s.tabs.map((tab) => tab.id));
      this.closingTerminals = new Set(panes().filter((p) => p.terminal && tabs.has(p.tab)).map((p) => p.terminal));
      run("space.close", { id: s.id, confirmed: true });
    }
    const deadline = Date.now() + 10_000;
    while (this.closingTerminals?.size && terminals().some((t) => t.state === "live" && this.closingTerminals.has(t.address))) {
      if (Date.now() >= deadline) return tr("工作区终端尚未完全退出，请按 Enter 重试。", "Workspace terminals are still closing; press Enter to retry.");
      await cx.sleep(50);
    }
    const force = this.dirty || mods.length > 0;
    const r = await git(this.repo.main, ["worktree", "remove", ...(force ? ["--force"] : []), this.repo.top], this.on, 600_000);
    if (!r.ok) return r.err || tr("git worktree remove 执行失败。", "git worktree remove failed.");
    return "";
  }

  key(e, cx) {
    if (e.key === "escape") return this.close();
    if (this.opening) {
      const n = this.shown().length;
      if (e.key === "enter") this.open(this.shown()[this.at]);
      else if ((e.key === "down" || e.key === "up") && n) this.at = (this.at + (e.key === "down" ? 1 : n - 1)) % n;
      else return;
      cx.stop_propagation();
      return cx.notify();
    }
    if (e.key === "enter" && props()?.action === "remove") return this.go(cx);
  }

  renderOpen(t) {
    const r = this.repo;
    const rows = this.shown();
    const all = this.list ?? [];
    const spaceList = spaces();
    const paneList = panes();
    const row = (c, i) => {
      const on = i === this.at;
      const there = spaceOf(c.path, all, this.on, spaceList, paneList);
      return v_flex()
        .id(`wt-${i}`)
        .flex_none()
        .h(44)
        .px(10)
        .justify_center()
        .rounded(7)
        .cursor_pointer()
        .when(on, (el) => el.bg(t.selected))
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click(() => this.open(c))
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(c.branch ?? tr("游离 HEAD", "Detached HEAD")))
            .when(c.main, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(tr("主工作区", "Main"))))
            .when(Boolean(there), (el) => el.child(div().flex_none().text_size(11).text_color(t.accent).child(tr("已打开", "Open"))))
            .when(!there && c.at > 0, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(ago(c.at)))),
        )
        .child(div().truncate().text_size(11.5).text_color(t.dim).child(tilde(c.path, this.userHome ?? "")));
    };
    const count =
      rows.length === all.length
        ? tr(`共 ${all.length} 个工作树`, `${all.length} ${all.length === 1 ? "worktree" : "worktrees"}`)
        : tr(`${rows.length}/${all.length} 个工作树`, `${rows.length}/${all.length} worktrees`);
    return v_flex()
      .id("plus-worktree")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex().child(div().flex_1().font_semibold().text_color(t.foreground).child(tr(`打开 Git 工作树${r ? ` · ${r.name}` : ""}`, `Open Git Worktree${r ? ` · ${r.name}` : ""}`))).child(div().text_size(11).text_color(t.dim).child(r ? count : "")))
      .when(r === undefined || (r && this.list === undefined), (el) => el.child(div().text_color(t.muted).child(tr("正在加载…", "Loading…"))))
      .when(r === null && !this.error, (el) => el.child(div().text_color(t.muted).child(tr(`${this.folder ? tilde(this.folder, this.userHome ?? "") : "当前目录"} 不在 Git 仓库中。`, `${this.folder ? tilde(this.folder, this.userHome ?? "") : "Current folder"} is not inside a Git repository.`))))
      .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
      .when(Boolean(r && this.list), (el) =>
        el
          .child(Input.new(this.input).h(32).px(10).items_center().rounded(6).border(1).border_color(this.inputFocused ? t.accent : t.input).bg(t.background).text_color(t.foreground))
          .child(
            div()
              .relative()
              .flex_1()
              .min_h(0)
              .child(
                v_flex()
                  .id("wt-list")
                  .size_full()
                  .overflow_y_scroll()
                  .children(rows.map(row))
                  .when(rows.length === 0, (el) => el.child(div().p(10).text_color(t.dim).child(tr("没有匹配的工作树。", "No matching worktrees.")))),
              )
              .child(Scrollbar.vertical("wt-list").absolute().inset_0()),
          ),
      )
      .child(h_flex().justify_end().text_size(11).text_color(t.dim).child(tr("↑↓ 选择 · ↵ 打开 · Esc 关闭", "↑↓ select · ↵ open · Esc close")));
  }

  render() {
    const t = theme();
    if (this.opening) return this.renderOpen(t);
    const remove = props()?.action === "remove";
    const s = this.space();
    const r = this.repo;
    const title = remove
      ? tr(`移除工作树 ${s?.name ?? ""}？`, `Remove worktree ${s?.name ?? ""}?`)
      : tr(`新建 Git 工作树${r ? ` · ${r.name}` : ""}`, `New Git Worktree${r ? ` · ${r.name}` : ""}`);
    const detail =
      r === undefined
        ? tr("正在读取仓库信息…", "Reading repository…")
        : r === null
          ? tr(`${this.folder ? tilde(this.folder, this.userHome ?? "") : "当前目录"} 不在 Git 仓库中。`, `${this.folder ? tilde(this.folder, this.userHome ?? "") : "Current folder"} is not inside a Git repository.`)
          : remove
            ? !r.linked
              ? tr("当前是仓库主目录，不是附加工作树。", "This is the main repository checkout, not a linked worktree.")
              : tr(`将关闭该工作区并删除目录 ${tilde(r.top, this.userHome ?? "")}，分支本身仍保留。`, `Closes this workspace and deletes ${tilde(r.top, this.userHome ?? "")}. The branch itself is kept.`)
            : tr(`将在 ${tilde(this.root, this.userHome ?? "")}/${r.name}/ 下创建工作树并打开新工作区；已有分支将直接检出。`, `Creates a worktree under ${tilde(this.root, this.userHome ?? "")}/${r.name}/ in a new workspace; existing branches are checked out directly.`);
    const blocked = !r || (remove && !r.linked);
    return v_flex()
      .id("plus-worktree")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(div().font_semibold().text_color(t.foreground).child(title))
      .when(r !== null || !this.error, (el) => el.child(div().text_color(t.muted).child(detail)))
      .when(remove && this.dirty, (el) => el.child(div().text_color(t.blocked).child(tr("工作树包含未提交修改，移除后将丢失。", "This worktree has uncommitted changes that will be lost."))))
      .when(remove && this.unpushed.length > 0, (el) => el.child(div().text_color(t.blocked).child(tr(`子模块 ${this.unpushed.join(", ")} 存在未推送的提交，移除后可能丢失。`, `Submodules ${this.unpushed.join(", ")} have unpushed commits that may be lost.`))))
      .when(!remove && !blocked, (el) =>
        el.child(
          Input.new(this.input)
            .h(32)
            .px(10)
            .items_center()
            .rounded(6)
            .border(1)
            .border_color(this.inputFocused ? t.accent : t.input)
            .bg(t.background)
            .text_color(t.foreground),
        ),
      )
      .when(Boolean(this.error), (el) => el.child(div().text_color(t.blocked).child(this.error)))
      .child(div().flex_1())
      .child(
        h_flex()
          .justify_end()
          .text_size(11)
          .text_color(t.dim)
          .gap(6)
          .when(this.busy, (el) => el.child(div().frames(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"], 90)))
          .child(this.busy ? tr("正在处理…", "Working…") : blocked ? tr("Esc 关闭", "Esc close") : remove ? tr("↵ 确认移除 · Esc 取消", "↵ remove · Esc cancel") : tr("↵ 创建 · Esc 取消", "↵ create · Esc cancel")),
      );
  }
}
