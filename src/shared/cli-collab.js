import { agents, exec, hc, home, knownAgents, notify, panes, run, setShared, shared, spaces, terminals, theme } from "herdr";
import { effectiveSpaceFolder, execPwsh, isWindows, joinPath, normalizeHexColor, syncActiveDisplayTheme, toNativePath } from "./utils.js";
import { daemonExePath } from "./herd-client.js";
import { tr } from "./i18n.js";

export const COLLAB_ROLES_KEY = "plus.collab.roles";
export const COLLAB_SKILL_SYNCED_KEY = "plus.collab.skillSyncedAt";
export const COLLAB_SKILL_VERSION = 3;
export const COLLAB_SKILL_VER_KEY = "plus.collab.skillVersion";
export const COLLAB_TPL_SYNCED_KEY = "plus.collab.templatesSyncedAt";
export const COLLAB_AUTO_REVIEW_KEY = "plus.collab.autoNotifyPlanner";
export const COLLAB_BLOCKED_NOTIFIED_KEY = "plus.collab.blockedNotified";
export const COLLAB_REVIEW_HISTORY_KEY = "plus.collab.reviewHistory";

export function isAutoPlannerReviewEnabled() {
  return shared(COLLAB_AUTO_REVIEW_KEY) !== false;
}

export function setAutoPlannerReviewEnabled(enabled) {
  setShared(COLLAB_AUTO_REVIEW_KEY, Boolean(enabled));
}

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
    const out = baseRun.includes("--no-daemon")
      ? [...baseRun]
      : [baseRun[0], "--no-daemon", ...baseRun.slice(1)];
    const hasSandbox = out.includes("--sandbox") || out.includes("-s") || out.includes("--dangerously-bypass-approvals-and-sandbox");
    const hasApproval = out.includes("--ask-for-approval") || out.includes("-a") || out.includes("--dangerously-bypass-approvals-and-sandbox");
    if (role === "explorer") {
      if (!hasSandbox) out.push("-s", "read-only");
      if (!hasApproval) out.push("-a", "on-request");
    } else if (role === "executor") {
      // Auto-execute edits & verification inside workspace; pause with `blocked` for Planner review on escalations
      if (!hasSandbox) out.push("-s", "workspace-write");
      if (!hasApproval) out.push("-a", "on-request");
    }
    return out;
  }

  if (key === "claude") {
    const hasPerm = baseRun.includes("--permission-mode") || baseRun.includes("--dangerously-skip-permissions");
    if (role === "explorer") {
      if (!hasPerm) return [...baseRun, "--permission-mode", "plan"];
    } else if (role === "executor") {
      if (!hasPerm) return [...baseRun, "--permission-mode", "acceptEdits"];
    }
    return baseRun;
  }

  if (key === "antigravity") {
    const hasMode = baseRun.includes("--mode") || baseRun.includes("--dangerously-skip-permissions");
    if (role === "explorer") {
      if (!hasMode) return [...baseRun, "--mode", "plan"];
    } else if (role === "executor") {
      if (!hasMode) return [...baseRun, "--mode", "accept-edits"];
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
export function buildInteractiveLaunch(agentObj, { role = "executor", task = "", singleLine = false } = {}) {
  const baseArgv = resolveCliCommand(agentObj, role);
  let cleanTask = String(task ?? "").trim();
  if (!cleanTask) return { argv: baseArgv };
  const key = normalizeCliKey(agentObj?.key || baseArgv[0] || "");
  // Windows npm CLI wrappers (.cmd/.bat, e.g. codex.cmd / claude.cmd) reject arguments containing line breaks.
  const needsSingleLine = singleLine || (isWindows() && key !== "antigravity");
  if (needsSingleLine) {
    cleanTask = cleanTask
      .replace(/\r\n/g, "\n")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .join(" | ");
  }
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
    "- On Windows, use PowerShell 7 (`pwsh`) or Herdr `hc` terminals — never invoke legacy Windows PowerShell 5.1 (`powershell.exe`).",
    "- When finished or blocked, output a concise final summary (changed files, verification results, or exact blockers) directly in your response and end your turn. Do NOT attempt to invoke `hc` inside a sandboxed shell; the parent Planner automatically detects turn completion via `hc wait` and reads your response via `hc read`.",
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
    "- On Windows, use PowerShell 7 (`pwsh`) or Herdr `hc` terminals — never invoke legacy Windows PowerShell 5.1 (`powershell.exe`).",
    "- Output concise, high-signal findings (exact file paths, line numbers, symbols) directly in your response and end your turn. Do NOT invoke `hc` inside a sandboxed shell; your parent Planner automatically detects completion via `hc wait` and reads your output via `hc read`.",
    "",
  ].join("\n");
}

function buildDirectRoleLaunchHint(agentObj, role = "executor", { cwdHint = "", windows = false } = {}) {
  const baseArgv = resolveCliCommand(agentObj, role);
  const key = normalizeCliKey(agentObj?.key || baseArgv[0] || "");
  const taskFlag = key === "antigravity" ? " -i" : key === "opencode" ? " --prompt" : "";
  const cliPart = `${formatCommandLine(baseArgv)}${taskFlag}`;
  const labelArg = ` --label role=${role} --label auto_review=planner`;
  if (windows) {
    return `& "$env:USERPROFILE\\.herdr\\bin\\plus-daemon.exe" spawn --bg --name <short-slug>${cwdHint}${labelArg} -- ${cliPart} "<single-line task>"`;
  }
  return `"$HOME/.herdr/bin/plus-daemon" spawn --bg --name <short-slug>${cwdHint}${labelArg} -- ${cliPart} "<single-line task>"`;
}

export function buildHerdrCollabSkillMd({
  executorAgent = null,
  explorerAgent = null,
  windows = isWindows(),
} = {}) {
  const execCmdWin = buildDirectRoleLaunchHint(executorAgent ?? { key: "codex", run: ["codex", "--no-daemon"] }, "executor", {
    cwdHint: ' --cwd "C:\\path\\to\\repo"',
    windows: true,
  });
  const explCmdWin = explorerAgent
    ? buildDirectRoleLaunchHint(explorerAgent, "explorer", { cwdHint: ' --cwd "C:\\path\\to\\repo"', windows: true })
    : null;
  const execCmdUnix = buildDirectRoleLaunchHint(executorAgent ?? { key: "codex", run: ["codex", "--no-daemon"] }, "executor", {
    cwdHint: ' --cwd "/path/to/repo"',
    windows: false,
  });

  return [
    "---",
    "name: herdr-collab",
    "description: Coordinate Planner and Executor CLI sub-agents natively inside Herdr using herdr-core (hc).",
    "---",
    `<!-- herdr-collab-version: ${COLLAB_SKILL_VERSION} -->`,
    "# Herdr Multi-CLI Collaboration (`hc`)",
    "",
    "When running inside a Herdr terminal (Windows PowerShell: `$env:HC_TERMINAL_ID`; Unix/macOS: `$HC_TERMINAL_ID`), you can act as **Planner** and delegate bounded work to CLI-bound sub-agents via `hc` without hardcoding models.",
    "",
    "## Available Roles",
    "- `executor`: Implementation & verification worker CLI (configured for automatic workspace execution; pauses for Planner review only when escalation/approval is required).",
    "- `explorer` *(optional, only when enabled)*: Read-only codebase exploration CLI.",
    "- Run `hc templates --json` to inspect configured templates (note: on Windows without `sh` on the `herdr-core` daemon `PATH`, launching by template name can fail with `cannot start \"sh\"`; always use direct `-- <cli>` argv + `--label role=executor` on Windows!).",
    "",
    "## Critical Reliability Rules (Learned from Production Runs)",
    "1. **Theme-Matched Sub-Agent Spawning (`plus-daemon spawn` preferred, `hc run --bg` fallback)**:",
    "   - Always prefer `plus-daemon spawn` over raw `hc run --bg`: it passes Herdr's live active light/dark terminal palette (`display.fg`/`display.bg`) via `hc connect` from millisecond 0, preventing dark-on-light contrast bugs in Codex/Claude TUIs, and automatically links `--parent $HC_TERMINAL_ID`:",
    "     ```powershell",
    `     ${execCmdWin}`,
    ...(explCmdWin ? [`     # Explorer (read-only):`, `     ${explCmdWin}`] : []),
    "     ```",
    "   - On macOS/Linux (or remote Unix hosts):",
    "     ```sh",
    `     ${execCmdUnix}`,
    "     ```",
    "   - If `plus-daemon` is absent on a remote host, fall back to `hc run --bg --name <slug> --cwd <repo> --label role=executor -- <cli-argv> \"<single-line task>\"`.",
    "2. **Always Use Short Single-Line Launch & Follow-up Prompts (< 350 chars, ZERO line breaks)**:",
    "   - Windows `.cmd`/`.bat` CLI wrappers (`codex.cmd`, `claude.cmd`) **reject any argument containing newlines** (`can't take an argument with a line break`).",
    "   - Large inline pastes (> ~800 chars) into `hc send` can fold into an unsubmitted `[Pasted Content ...]` draft in TUI composers (returning `{\"started\":false,\"status\":\"idle\"}`).",
    "   - **Best Practice**: For any multi-step or multi-file task, write the detailed specification to a scratch/temp markdown file first, then dispatch a short 1-line pointer:",
    '     `"Read and execute <abs-spec-path>. Stay strictly within the listed files, run <verify-cmd>, do not spawn sub-agents, and output a concise final summary."`',
    "3. **Do NOT Require Sandboxed Workers to Run `hc send` on Completion**:",
    "   - Sandboxed CLIs (such as Codex workspace-write sandbox) cannot access `hc.exe` outside the repo and will stall on an approval dialog (`status: blocked`) if told to run `hc send`.",
    "   - Instead, tell workers to output a concise final summary directly in their response and end their turn. `hc wait --children any` automatically wakes up when a child transitions to `done`, `blocked`, or `error`, and you inspect output with `hc read --lines 80 <name>`.",
    "4. **Event-Driven Wait Loop (`--children any`) & Instant Out-of-Band Approval Review**:",
    "   - **Always wait with `--children any` in a loop** (NOT `--children all`) until all workers finish, so you react **immediately** whenever ANY child hits `blocked`, `done`, or `error` while sibling workers keep running:",
    "     ```powershell",
    "     hc wait --children any --timeout 300",
    "     ```",
    "   - When you are busy (`working`), Herdr Plus automatically runs an **out-of-band Planner Review (`plus-daemon review`)** using your configured Planner CLI (never queueing prompts behind your active turn) and immediately sends approval/rejection keys via `hc keys` so sub-agents never stall.",
    "   - If `hc wait --children any` wakes you directly on a `blocked` child:",
    "     1. Inspect the exact confirmation/approval dialog via `hc read --lines 40 <child>`.",
    "     2. **Review** whether the requested command, file edit, or workspace trust prompt is safe and within the assigned task scope:",
    "        - **Approved**: immediately confirm it so the sub-agent resumes execution automatically — e.g. `hc keys <child> enter` (or the matching menu option + enter, such as `hc keys <child> 1 enter` or `hc keys <child> y enter`), then confirm it returned to `working` via `hc read --lines 20 <child>`.",
    "        - **Rejected / Unsafe / Out of Scope**: reject via `hc keys <child> esc` (or the reject option) and steer the worker with `hc send <child> \"<safe alternative>\"`.",
    "        - Only pause and ask the human user if the action is truly irreversible or destructive outside project scope (e.g. `git push --force`, deleting user data, modifying credentials/system files).",
    "5. **Follow-up & Draft Recovery (`hc send --json`)**:",
    "   ```powershell",
    '   hc send --json <name> "Read and apply the 2 follow-up fixes in <spec-path>, run tests, and summarize."',
    "   ```",
    "   - Check the JSON response: if `\"started\": false` (a TUI folded the paste as an unsubmitted draft), press Enter once with `hc keys <name> enter` and re-check `hc read --lines 30 <name>`. If still stuck, clean up (`hc kill <name>; hc rm <name>`) and spawn a fresh worker pointing to the spec file.",
    "6. **Modern Shell Standard (PowerShell 7 `pwsh` / Herdr `hc`, No PowerShell 5.1)**:",
    windows
      ? "   - On Windows, prefer **PowerShell 7 (`pwsh`)** or Herdr `hc` terminals (Herdr's default shell is `pwsh` 7); do NOT invoke legacy `powershell.exe` (5.1). Use `$env:HC_TERMINAL_ID` and clean up with `hc kill <name>; hc rm <name>` (works in `pwsh` 7 and every PowerShell host)."
      : "   - Unix/macOS: `hc kill <name> && hc rm <name>`. On Windows hosts, prefer PowerShell 7 (`pwsh`) or Herdr `hc` terminals (never legacy `powershell.exe` 5.1) with `$env:HC_TERMINAL_ID` and `hc kill <name>; hc rm <name>`.",
    "",
    "## General Rules",
    "- Never run one-shot print modes (`-p`); always keep sub-agent CLIs interactive so users can peek, split, and steer them.",
    "- After reviewing and approving a blocked child, continue your `hc wait --children any` loop until every active worker reaches `done` or exits.",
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
    const contentVarByText = new Map();
    let contentVarIdx = 0;
    for (const spec of fileSpecs) {
      const targets = [];
      if (spec.pathRelAppData) {
        targets.push(`(Join-Path $env:APPDATA '${spec.pathRelAppData.replace(/'/g, "''")}')`);
      }
      if (spec.pathRelHome) {
        targets.push(`(Join-Path $env:USERPROFILE '${spec.pathRelHome.replace(/'/g, "''")}')`);
      }
      let varName = null;
      if (spec.content !== null) {
        if (contentVarByText.has(spec.content)) {
          varName = contentVarByText.get(spec.content);
        } else {
          varName = `$c${contentVarIdx++}`;
          contentVarByText.set(spec.content, varName);
          const b64 = utf8ToBase64(spec.content);
          scriptLines.push(`${varName} = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'))`);
        }
      }
      for (const expr of targets) {
        if (spec.content === null) {
          const marker = (spec.managedMarker ?? "Herdr Plus").replace(/'/g, "''");
          scriptLines.push(
            `$p = ${expr}; if (Test-Path -LiteralPath $p) { $raw = Get-Content -LiteralPath $p -Raw -ErrorAction SilentlyContinue; if ($raw -and $raw.Contains('${marker}')) { Remove-Item -LiteralPath $p -Force } }`,
          );
        } else {
          scriptLines.push(
            `$p = ${expr}; $d = Split-Path -Parent $p; if ($d) { New-Item -ItemType Directory -Force -Path $d | Out-Null }; [System.IO.File]::WriteAllText($p, ${varName}, $utf8)`,
          );
        }
      }
    }
    const r = await execPwsh(["-NoProfile", "-Command", scriptLines.join("; ")], { timeout: 15000 });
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

export async function syncCliCollabSkills({ roles = null, installedAgents = null, on = null } = {}) {
  let installed = Array.isArray(installedAgents) ? installedAgents.filter((a) => a.installed !== false) : [];
  if (!installed.length) {
    try {
      installed = (await knownAgents({ on })).filter((a) => a.installed);
    } catch {}
  }
  const r = roles ?? getCollabRoles(installed);
  const execAg = findInstalledAgent(installed, r.executor) ?? installed[0] ?? { key: r.executor || "codex", run: null };
  const explAg = r.explorer ? findInstalledAgent(installed, r.explorer) : null;

  const skillMd = buildHerdrCollabSkillMd({
    executorAgent: execAg,
    explorerAgent: explAg,
    windows: !on && isWindows(),
  });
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
    setShared(COLLAB_SKILL_VER_KEY, COLLAB_SKILL_VERSION);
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
      const r = await execPwsh(["-NoProfile", "-Command", cmd], { timeout: 8000 });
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

export function buildPlannerBootstrapTask({
  userTask = "",
  executorAgent = null,
  explorerAgent = null,
  executorName = "Executor",
  explorerName = null,
  folder = "",
  machine = null,
} = {}) {
  const win = !machine && isWindows();
  const termVar = win ? "$env:HC_TERMINAL_ID" : "$HC_TERMINAL_ID";
  const cleanupCmd = win ? "hc kill <name>; hc rm <name>" : "hc kill <name> && hc rm <name>";
  const cwdHint = folder ? ` --cwd "${folder.replace(/"/g, '\\"')}"` : "";
  const execLaunch = buildDirectRoleLaunchHint(
    executorAgent ?? { key: executorName, run: null },
    "executor",
    { cwdHint, windows: win },
  );
  const explLaunch = explorerName
    ? buildDirectRoleLaunchHint(explorerAgent ?? { key: explorerName, run: null }, "explorer", {
        cwdHint,
        windows: win,
      })
    : null;

  const lines = [
    "[Herdr Multi-CLI Planner Mode]",
    `You are acting as the **Planner** in Herdr terminal ${termVar}.`,
    `- Executor CLI: ${executorName} (auto-executes workspace edits & checks; pauses for your review on escalations/approvals).`,
    ...(explorerName ? [`- Explorer CLI: ${explorerName} (read-only codebase inspection).`] : []),
    "- Spawn background workers (uses plus-daemon spawn to match Herdr's live light/dark terminal theme):",
    `  \`${execLaunch}\``,
    ...(explLaunch ? [`  (Explorer: \`${explLaunch}\`)`] : []),
    "- Reliability & Auto-Review Rules:",
    "  1. Keep every spawn task and `hc send` message **short & single-line (< 350 chars, zero newlines)**. For detailed/multi-file specs, write a scratch markdown file first and pass a 1-line pointer (`\"Read and execute <spec-path>. Stay strictly within the listed files, run <verify-cmd>, do not spawn sub-agents, and output a concise summary.\"`).",
    "  2. Do NOT tell sandboxed workers (e.g. Codex) to run `hc send` on completion — let them output a concise final summary and end their turn. Wait in a loop with **`hc wait --children any --timeout 300`** (NOT `--children all`) until all workers finish.",
    "  3. **Instant Approval Review**: Herdr Plus runs an out-of-band Planner reviewer (`plus-daemon review`) when a child blocks while you are busy (so prompts never queue behind your turn). If `hc wait --children any` wakes you directly on a `blocked` child, inspect with `hc read --lines 40 <child>`: approve safe in-scope actions immediately via `hc keys <child> enter` (or matching option + enter), reject out-of-scope actions with `hc keys <child> esc` + `hc send`, and escalate only truly destructive actions to the human.",
    "  4. Inspect finished results with `hc read --lines 80 <name>`. For follow-ups use `hc send --json <name> \"<short 1-line msg>\"`: if `started` is `false`, submit with `hc keys <name> enter`. Clean up accepted workers with `" + cleanupCmd + "`.",
    ...(win
      ? [
          "  5. Shell standard on Windows: use PowerShell 7 (`pwsh`) or Herdr `hc` terminals (never invoke legacy `powershell.exe` 5.1); remind sub-agents to use `pwsh` / Herdr tools rather than Windows PowerShell 5.1.",
        ]
      : []),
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
    if (!targetMachine && shared(COLLAB_SKILL_SYNCED_KEY)) {
      await syncCliCollabSkills({ roles, installedAgents: installed, on: null }).catch(() => {});
    }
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
    executorAgent: execAg,
    explorerAgent: explAg,
    executorName: execAg?.name || roles.executor,
    explorerName: explAg ? explAg.name || roles.explorer : null,
    folder: targetFolder,
    machine: targetMachine,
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

async function writeTempSpecFile(workerName, content, { on = null } = {}) {
  const b64 = utf8ToBase64(content);
  if (!on && isWindows()) {
    const safeName = `${workerName}-${Date.now()}.md`.replace(/[^A-Za-z0-9._-]/g, "-");
    const cmd = [
      "$ErrorActionPreference = 'Stop'",
      "$dir = Join-Path ([System.IO.Path]::GetTempPath()) 'herdr-plus-tasks'",
      "New-Item -ItemType Directory -Force -Path $dir | Out-Null",
      `$p = Join-Path $dir '${safeName}'`,
      `$utf8 = [System.Text.UTF8Encoding]::new($false)`,
      `[System.IO.File]::WriteAllText($p, [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')), $utf8)`,
      "Write-Output $p",
    ].join("; ");
    const r = await execPwsh(["-NoProfile", "-Command", cmd], { timeout: 8000 });
    if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
    return null;
  }
  const safeName = `${workerName}-${Date.now()}.md`.replace(/[^A-Za-z0-9._-]/g, "-");
  const sh = `set -e; d="\${TMPDIR:-/tmp}/herdr-plus-tasks"; mkdir -p "$d"; p="$d/${safeName}"; printf '%s' '${b64}' | base64 -d > "$p"; printf '%s' "$p"`;
  const r = await exec("sh", ["-c", sh], { on, timeout: 8000 });
  if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
  return null;
}

function parseHcError(r) {
  let msg = r.stderr || r.stdout || `exit ${r.code}`;
  try {
    const errObj = JSON.parse(r.stderr || r.stdout);
    msg = errObj?.error?.message || msg;
  } catch {}
  return msg;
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

  const workerKey = role === "explorer" ? roles.explorer : roles.executor;
  const workerAg = findInstalledAgent(installed, workerKey) ?? installed[0] ?? { key: workerKey || "codex", run: null };

  // Keep hc templates synced for Unix/macOS & `hc templates` visibility
  try {
    await syncHcTemplates({ roles, installedAgents: installed, on: machine });
  } catch {}

  const workerName = sanitizeHcName(name, role === "explorer" ? "expl" : "exec");
  const win = !machine && isWindows();
  const shellHint = win ? " Use PowerShell 7 (pwsh) or Herdr terminals, never legacy powershell.exe 5.1." : "";
  const roleGuard =
    role === "explorer"
      ? `Read-only exploration: do not edit files or spawn sub-agents.${shellHint} Output concise findings with file paths and line numbers, then end your turn.`
      : `Stay within scope, do not spawn sub-agents, verify your changes.${shellHint} Output a concise final summary before ending your turn.`;

  let launchTask = "";
  const isLongOrMultiline = cleanTask.length > 360 || /[\r\n]/.test(cleanTask);
  if (isLongOrMultiline) {
    const specPath = await writeTempSpecFile(workerName, `# Task (${role})\n\n${cleanTask}\n`, { on: machine }).catch(() => null);
    if (specPath) {
      launchTask = `Read and execute the task spec in ${specPath}. ${roleGuard}`;
    } else {
      const flat = cleanTask.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();
      launchTask = `${flat} ${roleGuard}`;
    }
  } else {
    launchTask = `${cleanTask} ${roleGuard}`;
  }

  // Keep live display.json synced so spawned sub-agents match Herdr's current light/dark theme from millisecond 0
  const disp = syncActiveDisplayTheme(theme());
  const fgColor = disp?.fg || normalizeHexColor(theme()?.foreground);
  const bgColor = disp?.bg || normalizeHexColor(theme()?.background);
  const cursorColor = disp?.cursor || normalizeHexColor(theme()?.cursor) || fgColor;

  const baseArgs = ["run", "--bg", "--json", "--name", workerName, "--label", `role=${role}`];
  if (parent) baseArgs.push("--label", "auto_review=planner");
  if (folder) baseArgs.push("--cwd", folder);
  if (machine) baseArgs.push("--on", machine);
  if (parent) baseArgs.push("--parent", parent);
  else baseArgs.push("--no-parent");

  const { argv: directArgv } = buildInteractiveLaunch(workerAg, { role, task: launchTask, singleLine: true });

  const runViaPlusDaemon = async () => {
    const exe = daemonExePath();
    const spawnArgs = ["spawn", "--bg", "--name", workerName, "--label", `role=${role}`];
    if (parent) spawnArgs.push("--label", "auto_review=planner");
    if (folder) spawnArgs.push("--cwd", folder);
    if (machine) spawnArgs.push("--on", machine);
    if (parent) spawnArgs.push("--parent", parent);
    else spawnArgs.push("--no-parent");
    if (fgColor) spawnArgs.push("--fg-color", fgColor);
    if (bgColor) spawnArgs.push("--bg-color", bgColor);
    if (cursorColor) spawnArgs.push("--cursor-color", cursorColor);
    spawnArgs.push("--", ...directArgv);
    try {
      return await exec(exe, spawnArgs, { timeout: 20000 });
    } catch (e) {
      return { code: -1, stdout: "", stderr: String(e?.message ?? e) };
    }
  };

  const runDirectHc = async () => hc([...baseArgs, "--", ...directArgv]);

  // Prefer `plus-daemon spawn` so herdr-core receives Herdr's active light/dark `display` palette at startup
  let r = await runViaPlusDaemon();
  if (r.code !== 0) {
    if (win) {
      // On Windows, herdr-core v0.1.x template runner invokes `sh -c` which fails when sh is not on daemon PATH.
      // Direct `-- <cli-argv>` uses native Windows CreateProcess/PATHEXT resolution and preserves agent status tracking.
      r = await runDirectHc();
    } else {
      r = await hc([...baseArgs, role, launchTask]);
      if (r.code !== 0 && /cannot start "sh"/i.test(`${r.stderr || ""} ${r.stdout || ""}`)) {
        r = await runDirectHc();
      }
    }
  }

  if (r.code !== 0) {
    return { ok: false, error: parseHcError(r) };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {}
  const termObj = parsed?.terminal ?? parsed ?? null;
  const addr = parsed?.address ?? termObj?.address ?? null;
  if (addr && termObj?.first_message?.started === false) {
    try {
      await hc(["keys", addr, "enter"]);
    } catch {}
  }
  return { ok: true, name: workerName, address: addr, terminal: termObj };
}

function stripAnsiQuick(raw) {
  return String(raw ?? "")
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\r/g, "");
}

function compactBlockedExcerpt(screenRaw, maxChars = 140) {
  const lines = stripAnsiQuick(screenRaw)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .filter(
      (l) =>
        !/^\[hc\]/.test(l) &&
        !/^(←|<-)\s+for agents/i.test(l) &&
        !/^Tip:\s*Type \//i.test(l) &&
        !/^›\s*Ask Codex/i.test(l),
    );
  if (!lines.length) return "";
  const tail = lines.slice(-5).join(" | ").replace(/\s+/g, " ").trim();
  return tail.length > maxChars ? tail.slice(tail.length - maxChars) : tail;
}

function recordReviewHistory(entry) {
  const prev = Array.isArray(shared(COLLAB_REVIEW_HISTORY_KEY)) ? shared(COLLAB_REVIEW_HISTORY_KEY) : [];
  const next = [entry, ...prev].slice(0, 20);
  setShared(COLLAB_REVIEW_HISTORY_KEY, next);
}

/**
 * Performs an immediate out-of-band Planner CLI review (`plus-daemon review`) for a blocked sub-agent.
 * Unlike typing into a busy Planner's TUI via `hc send` (which gets trapped in the Planner's wait queue),
 * this invokes the Planner's configured CLI in fast non-interactive read-only mode in parallel, immediately
 * approving/rejecting the blocked sub-agent via `hc keys` without interrupting or queueing behind the Planner.
 */
export async function reviewBlockedSubagentInstant(child, { force = false, cooldownMs = 90000 } = {}) {
  const addr = child?.address;
  const parent = child?.parent ?? null;
  if (!addr) {
    return { ok: false, skipped: true, reason: "missing-terminal" };
  }

  const allTerms = terminals();
  const allAgents = agents();
  const parentTerm = parent ? allTerms.find((t) => t.address === parent) : null;
  const parentLive = Boolean(parentTerm && parentTerm.state === "live");
  const parentStatus = parentLive
    ? (allAgents.find((a) => a.address === parent)?.status ?? parentTerm.status ?? null)
    : null;

  let excerpt = "";
  try {
    const r = await hc(["read", "--lines", "25", addr]);
    if (r.code === 0) {
      excerpt = compactBlockedExcerpt(r.stdout, 140);
    }
  } catch {}

  const sig = `${addr}::${excerpt}`;
  const now = Date.now();
  const prevMap = { ...(shared(COLLAB_BLOCKED_NOTIFIED_KEY) ?? {}) };
  const prevEntry = prevMap[addr];
  if (!force && prevEntry && prevEntry.sig === sig && now - Number(prevEntry.at ?? 0) < cooldownMs) {
    return { ok: false, skipped: true, reason: "cooldown" };
  }

  const labelName = child.name || child.template || addr;
  const roles = getCollabRoles();
  const plannerCli = normalizeCliKey(parentTerm?.program?.key || roles.planner || "antigravity");

  // Mark as reviewing so concurrent ticks don't re-trigger on the same prompt
  prevMap[addr] = { sig, at: now, parent, decision: "reviewing" };
  setShared(COLLAB_BLOCKED_NOTIFIED_KEY, prevMap);

  const exe = daemonExePath();
  const args = ["review", "--terminal", addr, "--timeout", "45"];
  if (parentLive && parent) args.push("--parent", parent);
  if (plannerCli) args.push("--planner-cli", plannerCli);
  if (force) args.push("--force");

  let daemonRes = null;
  let daemonMissing = false;
  try {
    const r = await exec(exe, args, { timeout: 65000 });
    const raw = (r.stdout || r.stderr || "").trim();
    if (raw) {
      try {
        daemonRes = JSON.parse(raw);
      } catch {}
    }
    if (!daemonRes && r.code !== 0) {
      if (/enoent|not found|cannot find|cannot start/i.test(raw)) {
        daemonMissing = true;
      } else {
        daemonRes = { ok: false, decision: "escalate", applied: false, reason: raw || `plus-daemon exited ${r.code}` };
      }
    }
  } catch (e) {
    const msg = String(e?.message ?? e);
    if (/enoent|not found|cannot find|cannot start/i.test(msg)) {
      daemonMissing = true;
    } else {
      daemonRes = { ok: false, decision: "escalate", applied: false, reason: msg };
    }
  }

  // Only fall back to sending a prompt directly to the parent Planner if plus-daemon is absent
  // AND the parent Planner is completely idle/done (NEVER inject into a working Planner's wait queue!).
  if (daemonMissing) {
    if (parentLive && parent && (parentStatus === "idle" || parentStatus === "done")) {
      const excerptPart = excerpt ? ` Prompt: "${excerpt.replace(/"/g, "'")}".` : "";
      const msg =
        `[Sub-agent Review Needed] "${labelName}" (${addr}) is blocked awaiting approval.${excerptPart} ` +
        `Run \`hc read --lines 40 ${addr}\` to review safety & scope: if approved, execute via \`hc keys ${addr} enter\` (or option key + enter); ` +
        `if unsafe/out-of-scope, reject with \`hc keys ${addr} esc\` and guide via \`hc send ${addr} "..."\`.`;
      const sendRes = await sendMessageToTerminal(parent, msg);
      const updated = { ...(shared(COLLAB_BLOCKED_NOTIFIED_KEY) ?? {}) };
      updated[addr] = { sig, at: Date.now(), parent, decision: sendRes?.ok ? "forwarded" : "escalate" };
      setShared(COLLAB_BLOCKED_NOTIFIED_KEY, updated);
      return {
        ...sendRes,
        decision: sendRes?.ok ? "forwarded" : "escalate",
        applied: false,
        addr,
        parent,
        labelName,
        excerpt,
      };
    }
    const updated = { ...(shared(COLLAB_BLOCKED_NOTIFIED_KEY) ?? {}) };
    updated[addr] = { sig, at: Date.now(), parent, decision: "escalate" };
    setShared(COLLAB_BLOCKED_NOTIFIED_KEY, updated);
    return {
      ok: true,
      decision: "escalate",
      applied: false,
      addr,
      parent,
      labelName,
      excerpt,
      reason: tr("未检测到 plus-daemon 且规划者忙碌，请人工确认", "plus-daemon unavailable while Planner is busy; manual confirmation needed"),
    };
  }

  const finalDecision = daemonRes?.decision || "escalate";
  const updated = { ...(shared(COLLAB_BLOCKED_NOTIFIED_KEY) ?? {}) };
  if (finalDecision === "approve" && daemonRes?.applied && daemonRes?.after_status && daemonRes.after_status !== "blocked") {
    // Unblocked cleanly: clear entry so any subsequent future prompt can be reviewed immediately
    delete updated[addr];
  } else {
    updated[addr] = {
      sig,
      at: Date.now(),
      parent,
      decision: finalDecision,
      reason: daemonRes?.reason || "",
      reviewerCli: daemonRes?.reviewer_cli || plannerCli,
    };
  }
  setShared(COLLAB_BLOCKED_NOTIFIED_KEY, updated);

  if (finalDecision !== "skipped") {
    recordReviewHistory({
      at: Date.now(),
      terminal: addr,
      name: labelName,
      parent,
      reviewerCli: daemonRes?.reviewer_cli || plannerCli,
      decision: finalDecision,
      applied: Boolean(daemonRes?.applied),
      keys: daemonRes?.keys ?? [],
      reason: daemonRes?.reason || "",
      afterStatus: daemonRes?.after_status || "",
      elapsedMs: daemonRes?.elapsed_ms ?? 0,
    });
  }

  return {
    ok: Boolean(daemonRes?.ok),
    decision: finalDecision,
    applied: Boolean(daemonRes?.applied),
    keys: daemonRes?.keys ?? [],
    reason: daemonRes?.reason || "",
    guidance: daemonRes?.guidance || "",
    reviewerCli: daemonRes?.reviewer_cli || plannerCli,
    afterStatus: daemonRes?.after_status || "",
    addr,
    parent,
    labelName,
    excerpt,
  };
}

export const notifyPlannerForBlockedSubagent = reviewBlockedSubagentInstant;

export async function ensureCollabSkillsUpToDate() {
  if (Number(shared(COLLAB_SKILL_VER_KEY) ?? 0) >= COLLAB_SKILL_VERSION) return false;
  try {
    const st = await checkCliCollabSkills();
    if (!st.claude && !st.agents) {
      setShared(COLLAB_SKILL_VER_KEY, COLLAB_SKILL_VERSION);
      return false;
    }
    await syncHcTemplates();
    await syncCliCollabSkills();
    return true;
  } catch {
    return false;
  }
}

export async function sendMessageToTerminal(target, rawText) {
  const clean = String(rawText ?? "")
    .replace(/\r?\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!target || !clean) return { ok: false, error: "empty" };

  const r = await hc(["send", "--json", target, clean]);
  if (r.code !== 0) {
    return { ok: false, error: parseHcError(r) };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {}

  if (parsed && parsed.started === false) {
    // TUI composers (e.g. Codex bracketed paste folding) occasionally leave the pasted text as an unsubmitted draft.
    // Nudge once with Enter so the turn starts cleanly.
    try {
      await hc(["keys", target, "enter"]);
      return { ok: true, started: false, recovered: true, status: parsed.status ?? null };
    } catch {}
  }
  return { ok: true, started: parsed?.started ?? true, recovered: false, status: parsed?.status ?? null };
}
