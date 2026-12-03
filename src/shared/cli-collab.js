import { exec, hc, home, knownAgents, notify, panes, run, setShared, shared, spaces } from "herdr";
import { effectiveSpaceFolder, isWindows, joinPath, toNativePath } from "./utils.js";
import { tr } from "./i18n.js";

export const COLLAB_ROLES_KEY = "plus.collab.roles";
export const COLLAB_SKILL_SYNCED_KEY = "plus.collab.skillSyncedAt";
export const COLLAB_TPL_SYNCED_KEY = "plus.collab.templatesSyncedAt";

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function utf8ToBase64(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(++i);
      code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    out += B64_CHARS[b0 >> 2];
    out += B64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
    out += has1 ? B64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += has2 ? B64_CHARS[b2 & 63] : "=";
  }
  return out;
}

export function normalizeCliKey(raw) {
  const k = String(raw ?? "").trim().toLowerCase();
  if (!k) return "";
  if (k === "claude-code" || k === "claude") return "claude";
  if (k === "codex" || k === "openai-codex") return "codex";
  if (k === "agy" || k === "antigravity" || k === "antigravity-cli") return "antigravity";
  if (k === "pi" || k === "pi-coding-agent") return "pi";
  if (k === "opencode") return "opencode";
  return k;
}

export function findInstalledAgent(installedAgents, key) {
  if (!key || !Array.isArray(installedAgents) || !installedAgents.length) return null;
  const target = normalizeCliKey(key);
  return (
    installedAgents.find((a) => a.key === key) ??
    installedAgents.find((a) => normalizeCliKey(a.key) === target) ??
    installedAgents.find((a) => normalizeCliKey(a.run?.[0]) === target) ??
    null
  );
}

/**
 * Pure CLI launch adapter (zero model hardcoding).
 * Respects user's own model/provider config inside each CLI tool while applying
 * Herdr `hc`-compatible interactive / read-only CLI flags.
 */
export function resolveCliCommand(agentObj, role = "executor") {
  const key = normalizeCliKey(agentObj?.key || agentObj?.run?.[0] || "");
  const baseRun =
    Array.isArray(agentObj?.run) && agentObj.run.length
      ? [...agentObj.run]
      : key === "antigravity"
        ? ["agy"]
        : key === "codex"
          ? ["codex", "--no-daemon"]
          : key
            ? [key]
            : ["claude"];

  if (key === "codex") {
    const withNoDaemon = baseRun.includes("--no-daemon")
      ? [...baseRun]
      : [baseRun[0], "--no-daemon", ...baseRun.slice(1)];
    if (role === "explorer") {
      if (!withNoDaemon.includes("--sandbox") && !withNoDaemon.includes("-s")) {
        return [...withNoDaemon, "--sandbox", "read-only"];
      }
    }
    return withNoDaemon;
  }

  if (key === "claude") {
    if (role === "explorer") {
      if (!baseRun.includes("--permission-mode")) {
        return [...baseRun, "--permission-mode", "plan"];
      }
    }
    return baseRun;
  }

  if (key === "antigravity") {
    if (role === "explorer") {
      if (!baseRun.includes("--mode")) {
        return [...baseRun, "--mode", "plan"];
      }
    }
    return baseRun;
  }

  // pi, opencode, cursor/agent, etc.: always keep interactive argv (never -p / one-shot print)
  return baseRun;
}

/**
 * Builds the exact interactive launch argv for a CLI tool with an optional initial prompt.
 * Avoids `herdr-app`'s bare positional `task` append which breaks CLIs like `agy` (requires `-i`)
 * and `opencode` (requires `--prompt`).
 */
export function buildInteractiveLaunch(agentObj, { role = "executor", task = "" } = {}) {
  const baseArgv = resolveCliCommand(agentObj, role);
  const cleanTask = String(task ?? "").trim();
  if (!cleanTask) return { argv: baseArgv };
  const key = normalizeCliKey(agentObj?.key || baseArgv[0] || "");
  if (key === "antigravity") {
    return { argv: [...baseArgv, "-i", cleanTask] };
  }
  if (key === "opencode") {
    return { argv: [...baseArgv, "--prompt", cleanTask] };
  }
  return { argv: [...baseArgv, cleanTask] };
}

export function formatCommandLine(argv) {
  return (argv ?? [])
    .map((arg) => {
      const s = String(arg ?? "");
      if (/^[A-Za-z0-9_./:@=-]+$/.test(s)) return s;
      return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    })
    .join(" ");
}

export function getCollabRoles(installedAgents = []) {
  const saved = shared(COLLAB_ROLES_KEY);
  const obj = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  const list = Array.isArray(installedAgents) ? installedAgents.filter((a) => a.installed !== false) : [];

  const pickFirst = (preferred, excludeKey = null) => {
    for (const k of preferred) {
      if (excludeKey && normalizeCliKey(k) === normalizeCliKey(excludeKey)) continue;
      const hit = findInstalledAgent(list, k);
      if (hit) return hit.key;
    }
    const other = excludeKey ? list.find((a) => normalizeCliKey(a.key) !== normalizeCliKey(excludeKey)) : null;
    return other?.key ?? list[0]?.key ?? preferred[0];
  };

  let planner = obj.planner ?? null;
  if (list.length) {
    const hit = findInstalledAgent(list, planner);
    planner = hit ? hit.key : pickFirst(["claude", "antigravity", "codex", "pi", "opencode"]);
  } else if (!planner) {
    planner = "claude";
  }

  let executor = obj.executor ?? null;
  if (list.length) {
    const hit = findInstalledAgent(list, executor);
    executor = hit ? hit.key : pickFirst(["codex", "claude", "antigravity", "pi", "opencode"], planner);
  } else if (!executor) {
    executor = "codex";
  }

  // Explorer is optional and disabled (null) by default
  let explorer = obj.explorer ?? null;
  if (explorer && list.length) {
    const hit = findInstalledAgent(list, explorer);
    explorer = hit ? hit.key : null;
  }

  return { planner, executor, explorer };
}

export function setCollabRoles(patch) {
  const cur = shared(COLLAB_ROLES_KEY);
  const base = cur && typeof cur === "object" && !Array.isArray(cur) ? cur : {};
  const next = { ...base, ...patch };
  setShared(COLLAB_ROLES_KEY, next);
  return next;
}

export function buildExecutorTemplateMd(commandLine) {
  return [
    "---",
    "name: executor",
    "description: Herdr Plus Executor sub-agent (CLI-adapted, implementation & verification)",
    `command: ${commandLine}`,
    "---",
    "You are the **Executor** sub-agent running inside a managed `herdr-core` (`hc`) terminal.",
    "- Focus strictly on the concrete coding, fixing, or verification task assigned by your parent Planner.",
    "- Stay within the requested files and scope. Do NOT spawn nested sub-agents unless explicitly instructed.",
    "- Keep your session interactive and concise. When finished or blocked, report back to your parent terminal using the `hc send <parent_id> \"<summary>\"` instruction from the `<hc>` envelope (list changed files, test results, or exact blockers), then wait idle for follow-up turns.",
    "",
  ].join("\n");
}

export function buildExplorerTemplateMd(commandLine) {
  return [
    "---",
    "name: explorer",
    "description: Herdr Plus Explorer read-only sub-agent (CLI-adapted, codebase research)",
    `command: ${commandLine}`,
    "---",
    "You are the **Explorer** read-only sub-agent running inside a managed `herdr-core` (`hc`) terminal.",
    "- Inspect files, trace symbols, and run strictly read-only commands to answer your parent Planner's question.",
    "- NEVER edit, write, or delete project files, and do NOT spawn nested sub-agents.",
    "- Report concise, high-signal findings (exact file paths, line numbers, symbols) back to your parent via `hc send <parent_id> \"<findings>\"`.",
    "",
  ].join("\n");
}

export function buildHerdrCollabSkillMd() {
  return [
    "---",
    "name: herdr-collab",
    "description: Coordinate Planner and Executor CLI sub-agents natively inside Herdr using herdr-core (hc).",
    "---",
    "# Herdr Multi-CLI Collaboration (`hc`)",
    "",
    "When running inside a Herdr terminal (`$HC_TERMINAL_ID` is set), you can act as **Planner** and delegate bounded work to CLI-bound sub-agents via `hc` templates without hardcoding models.",
    "",
    "## Available Role Templates",
    "Run `hc templates` to verify active templates configured by Herdr Plus:",
    "- `executor`: Implementation & verification worker CLI.",
    "- `explorer` *(optional, only when enabled)*: Read-only codebase exploration CLI.",
    "",
    "## Delegation Workflow",
    "1. **Spawn in background** (always use `--bg`, give a short slug `--name`, explicit `--cwd`, and a clear file/task scope):",
    "   ```sh",
    "   hc run --bg --name fix-auth --cwd /path/to/repo executor \"Fix token refresh in src/auth.ts and run unit tests. Do not touch unrelated files or spawn sub-agents. Report back with hc send $HC_TERMINAL_ID when done or stuck.\"",
    "   ```",
    "2. **Wait without polling or sleeping** (never loop `hc wait` in one shell command):",
    "   ```sh",
    "   hc wait --children all",
    "   ```",
    "   Use `hc wait --children any` if you want to react as each worker finishes.",
    "3. **Inspect or follow up**:",
    "   ```sh",
    "   hc read --lines 80 fix-auth",
    "   hc send fix-auth \"Please also add a regression test for expired tokens.\"",
    "   ```",
    "4. **Clean up once accepted**:",
    "   ```sh",
    "   hc kill fix-auth && hc rm fix-auth",
    "   ```",
    "",
    "## Rules",
    "- Never run one-shot print modes (`-p`); `hc` templates launch interactive CLIs so users can peek, split, and steer them.",
    "- If a child reports `blocked`, inspect via `hc read <name>` and notify the user rather than forcing `--force` through permission prompts.",
    "",
  ].join("\n");
}

async function writeExternalFiles(fileSpecs, { on = null } = {}) {
  // fileSpecs: [{ pathRelHome?, pathRelAppData?, content: string | null, managedMarker?: string }]
  if (!on && isWindows()) {
    const scriptLines = [
      "$ErrorActionPreference = 'Stop'",
      "$utf8 = [System.Text.UTF8Encoding]::new($false)",
    ];
    for (const spec of fileSpecs) {
      const targets = [];
      if (spec.pathRelAppData) {
        targets.push(`(Join-Path $env:APPDATA '${spec.pathRelAppData.replace(/'/g, "''")}')`);
      }
      if (spec.pathRelHome) {
        targets.push(`(Join-Path $env:USERPROFILE '${spec.pathRelHome.replace(/'/g, "''")}')`);
      }
      for (const expr of targets) {
        if (spec.content === null) {
          const marker = (spec.managedMarker ?? "Herdr Plus").replace(/'/g, "''");
          scriptLines.push(
            `$p = ${expr}; if (Test-Path -LiteralPath $p) { $raw = Get-Content -LiteralPath $p -Raw -ErrorAction SilentlyContinue; if ($raw -and $raw.Contains('${marker}')) { Remove-Item -LiteralPath $p -Force } }`,
          );
        } else {
          const b64 = utf8ToBase64(spec.content);
          scriptLines.push(
            `$p = ${expr}; $d = Split-Path -Parent $p; if ($d) { New-Item -ItemType Directory -Force -Path $d | Out-Null }; [System.IO.File]::WriteAllText($p, [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')), $utf8)`,
          );
        }
      }
    }
    const r = await exec("powershell", ["-NoProfile", "-Command", scriptLines.join("; ")], { timeout: 10000 });
    if (r.code !== 0) {
      throw new Error(r.stderr || r.stdout || `exit ${r.code}`);
    }
    return;
  }

  // Unix local or remote SSH/Herd machine
  const shLines = ["set -e"];
  for (const spec of fileSpecs) {
    if (!spec.pathRelHome) continue;
    const rel = spec.pathRelHome.replace(/\\/g, "/").replace(/'/g, "'\\''");
    const target = `"$HOME/${rel}"`;
    if (spec.content === null) {
      const marker = (spec.managedMarker ?? "Herdr Plus").replace(/'/g, "'\\''");
      shLines.push(`if [ -f ${target} ] && grep -q '${marker}' ${target} 2>/dev/null; then rm -f ${target}; fi`);
    } else {
      const b64 = utf8ToBase64(spec.content);
      shLines.push(
        `mkdir -p "$(dirname ${target})" && printf '%s' '${b64}' | base64 -d > ${target}`,
      );
    }
  }
  const r = await exec("sh", ["-c", shLines.join("\n")], { on, timeout: 12000 });
  if (r.code !== 0) {
    throw new Error(r.stderr || r.stdout || `exit ${r.code}`);
  }
}

export async function syncHcTemplates({ roles = null, installedAgents = null, on = null } = {}) {
  let installed = Array.isArray(installedAgents) ? installedAgents.filter((a) => a.installed !== false) : [];
  if (!installed.length) {
    try {
      installed = (await knownAgents({ on })).filter((a) => a.installed);
    } catch {}
  }
  const r = roles ?? getCollabRoles(installed);
  const execAg = findInstalledAgent(installed, r.executor) ?? installed[0] ?? { key: r.executor || "codex", run: null };
  const execCmd = formatCommandLine(resolveCliCommand(execAg, "executor"));
  const executorMd = buildExecutorTemplateMd(execCmd);

  const explAg = r.explorer ? findInstalledAgent(installed, r.explorer) : null;
  const explorerMd = explAg ? buildExplorerTemplateMd(formatCommandLine(resolveCliCommand(explAg, "explorer"))) : null;

  await writeExternalFiles(
    [
      {
        pathRelAppData: "herdr-core\\templates\\executor.md",
        pathRelHome: ".config/herdr-core/templates/executor.md",
        content: executorMd,
      },
      {
        pathRelAppData: "herdr-core\\templates\\explorer.md",
        pathRelHome: ".config/herdr-core/templates/explorer.md",
        content: explorerMd,
        managedMarker: "Herdr Plus",
      },
    ],
    { on },
  );

  let templates = [];
  if (!on) {
    try {
      const res = await hc(["templates", "--json"]);
      if (res.code === 0 && res.stdout.trim()) {
        templates = JSON.parse(res.stdout).templates ?? [];
      }
    } catch {}
    setShared(COLLAB_TPL_SYNCED_KEY, Date.now());
  }
  return { ok: true, roles: r, execCmd, explorerEnabled: Boolean(explorerMd), templates };
}

export async function syncCliCollabSkills({ on = null } = {}) {
  const skillMd = buildHerdrCollabSkillMd();
  await writeExternalFiles(
    [
      {
        pathRelHome: ".claude/skills/herdr-collab/SKILL.md",
        content: skillMd,
      },
      {
        pathRelHome: ".agents/skills/herdr-collab/SKILL.md",
        content: skillMd,
      },
    ],
    { on },
  );
  if (!on) {
    setShared(COLLAB_SKILL_SYNCED_KEY, Date.now());
  }
  return {
    ok: true,
    paths: [
      toNativePath(joinPath(home(), ".claude/skills/herdr-collab/SKILL.md")),
      toNativePath(joinPath(home(), ".agents/skills/herdr-collab/SKILL.md")),
    ],
  };
}

export async function checkCliCollabSkills({ on = null } = {}) {
  if (!on && isWindows()) {
    const cmd = [
      "$c = Test-Path -LiteralPath (Join-Path $env:USERPROFILE '.claude\\skills\\herdr-collab\\SKILL.md');",
      "$a = Test-Path -LiteralPath (Join-Path $env:USERPROFILE '.agents\\skills\\herdr-collab\\SKILL.md');",
      "@{ claude = $c; agents = $a } | ConvertTo-Json -Compress",
    ].join(" ");
    try {
      const r = await exec("powershell", ["-NoProfile", "-Command", cmd], { timeout: 4000 });
      if (r.code === 0 && r.stdout.trim()) return JSON.parse(r.stdout.trim());
    } catch {}
    return { claude: false, agents: false };
  }
  try {
    const r = await exec(
      "sh",
      [
        "-c",
        'c=0; [ -f "$HOME/.claude/skills/herdr-collab/SKILL.md" ] && c=1; a=0; [ -f "$HOME/.agents/skills/herdr-collab/SKILL.md" ] && a=1; printf \'{"claude":%s,"agents":%s}\' "$c" "$a"',
      ],
      { on, timeout: 4000 },
    );
    if (r.code === 0 && r.stdout.trim()) {
      const parsed = JSON.parse(r.stdout.trim());
      return { claude: Boolean(parsed.claude), agents: Boolean(parsed.agents) };
    }
  } catch {}
  return { claude: false, agents: false };
}

export function buildPlannerBootstrapTask({ userTask = "", executorName = "Executor", explorerName = null, folder = "" } = {}) {
  const cwdHint = folder ? ` --cwd "${folder.replace(/"/g, '\\"')}"` : "";
  const lines = [
    "[Herdr Multi-CLI Planner Mode]",
    `You are acting as the **Planner** in Herdr terminal $HC_TERMINAL_ID.`,
    `- Executor template: \`executor\` (CLI: ${executorName}) — delegates scoped implementation, fixes, and test runs.`,
    ...(explorerName
      ? [`- Explorer template: \`explorer\` (CLI: ${explorerName}, read-only) — delegates read-only code inspection.`]
      : []),
    "- Delegate via background hc terminals:",
    `  \`hc run --bg --name <short-slug>${cwdHint} executor "<scoped task>. Do not spawn sub-agents. Report back with hc send $HC_TERMINAL_ID when done or stuck."\``,
    "- Wait without polling/sleeping: `hc wait --children all` (or `any`), inspect with `hc read --lines 80 <name>`, steer with `hc send <name> \"...\"`, and clean up accepted workers with `hc kill <name> && hc rm <name>`.",
  ];
  const cleanTask = String(userTask ?? "").trim();
  if (cleanTask) {
    lines.push("", "User Task:", cleanTask);
  } else {
    lines.push("", "Confirm briefly that you are ready in Planner mode and wait for my first instruction.");
  }
  return lines.join("\n");
}

export async function launchPlannerTab({
  spaceId = null,
  folder = "",
  machine = null,
  userTask = "",
  installedAgents = null,
} = {}) {
  const sp = spaces();
  const targetSpace = (spaceId ? sp.find((s) => s.id === spaceId) : null) ?? sp.find((s) => s.active) ?? null;
  const targetMachine = machine !== undefined && machine !== null ? machine : (targetSpace?.machine ?? null);
  const targetFolder = folder || effectiveSpaceFolder(targetSpace, panes());

  let installed = Array.isArray(installedAgents) ? installedAgents.filter((a) => a.installed !== false) : [];
  if (!installed.length) {
    try {
      installed = (await knownAgents({ on: targetMachine })).filter((a) => a.installed);
    } catch {}
  }

  const roles = getCollabRoles(installed);
  const plannerAg = findInstalledAgent(installed, roles.planner) ?? installed[0];
  if (!plannerAg) {
    notify({
      title: tr("未检测到已安装的 CLI 智能体", "No installed CLI agents found"),
      body: tr("请先安装 Claude Code、Codex、Antigravity 或 Pi 等 CLI 工具", "Install Claude Code, Codex, Antigravity, or Pi CLI first"),
      level: "warning",
    });
    return { ok: false };
  }

  const execAg = findInstalledAgent(installed, roles.executor) ?? plannerAg;
  const explAg = roles.explorer ? findInstalledAgent(installed, roles.explorer) : null;

  try {
    await syncHcTemplates({ roles, installedAgents: installed, on: targetMachine });
  } catch (e) {
    notify({
      title: tr("同步 hc 协作模板失败", "Failed to sync hc templates"),
      body: String(e?.message ?? e),
      level: "warning",
      timeout: 3500,
    });
  }

  const task = buildPlannerBootstrapTask({
    userTask,
    executorName: execAg?.name || roles.executor,
    explorerName: explAg ? explAg.name || roles.explorer : null,
    folder: targetFolder,
  });
  const { argv } = buildInteractiveLaunch(plannerAg, { role: "planner", task });

  run("tab.new", {
    name: `${tr("规划", "Planner")} · ${plannerAg.name || roles.planner}`,
    ...(targetSpace ? { space: targetSpace.id } : {}),
    ...(targetFolder ? { folder: targetFolder } : {}),
    argv,
  });

  return { ok: true, planner: plannerAg, executor: execAg, explorer: explAg };
}

export function sanitizeHcName(raw, prefix = "exec") {
  const clean = String(raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 22);
  const suffix = Math.random().toString(36).slice(2, 6);
  const base = clean || `${prefix}-${suffix}`;
  return /^[a-z0-9]/.test(base) ? base.slice(0, 32) : `${prefix}-${base}`.slice(0, 32);
}

export async function spawnSubagentWorker({
  role = "executor",
  task = "",
  name = "",
  folder = "",
  machine = null,
  parent = null,
  installedAgents = null,
} = {}) {
  const cleanTask = String(task ?? "").trim();
  if (!cleanTask) {
    return { ok: false, error: tr("请输入要派发给子智能体的任务内容", "Please enter a task for the sub-agent") };
  }

  let installed = Array.isArray(installedAgents) ? installedAgents.filter((a) => a.installed !== false) : [];
  if (!installed.length) {
    try {
      installed = (await knownAgents({ on: machine })).filter((a) => a.installed);
    } catch {}
  }

  const roles = getCollabRoles(installed);
  if (role === "explorer" && !roles.explorer) {
    return { ok: false, error: tr("浏览者角色当前未启用，请先在角色条中为其选择 CLI", "Explorer role is currently disabled. Select a CLI for it first.") };
  }

  await syncHcTemplates({ roles, installedAgents: installed, on: machine });

  const workerName = sanitizeHcName(name, role === "explorer" ? "expl" : "exec");
  const finalTask = parent
    ? `${cleanTask}\n\nReport concise results back with: hc send ${parent} "<summary>" when done or stuck.`
    : cleanTask;

  const args = ["run", "--bg", "--json", "--name", workerName];
  if (folder) args.push("--cwd", folder);
  if (machine) args.push("--on", machine);
  if (parent) args.push("--parent", parent);
  else args.push("--no-parent");
  args.push(role, finalTask);

  const r = await hc(args);
  if (r.code !== 0) {
    let msg = r.stderr || r.stdout || `exit ${r.code}`;
    try {
      const errObj = JSON.parse(r.stderr || r.stdout);
      msg = errObj?.error?.message || msg;
    } catch {}
    return { ok: false, error: msg };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {}
  return { ok: true, name: workerName, terminal: parsed?.terminal ?? parsed ?? null };
}
