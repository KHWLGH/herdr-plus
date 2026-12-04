import { agents, exec, hc, home, knownAgents, notify, panes, run, setShared, shared, spaces, terminals, theme } from "herdr";
import { effectiveSpaceFolder, execPwsh, isWindows, joinPath, normalizeHexColor, syncActiveDisplayTheme, toNativePath } from "./utils.js";
import {
  daemonExePath,
  daemonHcKeys,
  daemonHcSend,
  ensureDaemonRunning,
  getCliModels,
  getCollabBrief,
  postDaemonReview,
  postDaemonSpawn,
  prewarmReviewer,
  syncCollabConfig,
  syncReviewerConfig,
} from "./herd-client.js";
import { tr } from "./i18n.js";

export const COLLAB_ROLES_KEY = "plus.collab.roles";
export const COLLAB_SKILL_SYNCED_KEY = "plus.collab.skillSyncedAt";
export const COLLAB_SKILL_VERSION = 8;
export const COLLAB_SKILL_VER_KEY = "plus.collab.skillVersion";
export const COLLAB_TPL_SYNCED_KEY = "plus.collab.templatesSyncedAt";
export const COLLAB_TPL_SIG_KEY = "plus.collab.templatesSig";
export const COLLAB_SKILL_SIG_KEY = "plus.collab.skillSig";
export const COLLAB_AUTO_REVIEW_KEY = "plus.collab.autoNotifyPlanner";
export const COLLAB_BLOCKED_NOTIFIED_KEY = "plus.collab.blockedNotified";
export const COLLAB_REVIEW_HISTORY_KEY = "plus.collab.reviewHistory";
export const COLLAB_MODELS_CACHE_KEY = "plus.collab.cliModels";

export const EFFORT_LABELS = {
  minimal: { zh: "极简", en: "Minimal" },
  low: { zh: "低", en: "Low" },
  medium: { zh: "中", en: "Medium" },
  high: { zh: "高", en: "High" },
  xhigh: { zh: "极高", en: "XHigh" },
  max: { zh: "最大", en: "Max" },
  ultra: { zh: "极致", en: "Ultra" },
};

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

export function normalizeEffort(raw) {
  const k = String(raw ?? "").trim().toLowerCase();
  if (!k) return "";
  if (["minimal", "low", "medium", "high", "xhigh", "max", "ultra"].includes(k)) return k;
  return "";
}

export function normalizeRunMode(role, raw) {
  if (role === "reviewer") return "decision";
  const k = String(raw ?? "").trim().toLowerCase();
  if (k === "full" || k === "bypass" || k === "full-access" || k === "fullaccess") return "full";
  return "review";
}

function mapEffortForCli(cliKey, rawEffort) {
  const eff = normalizeEffort(rawEffort);
  if (!eff) return "";
  if (cliKey === "claude" || cliKey === "antigravity") {
    if (eff === "minimal") return "low";
    if (eff === "ultra") return "max";
  }
  return eff;
}

function flattenOneLine(str) {
  return String(str ?? "")
    .replace(/\r?\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripConflictingFlags(
  argv,
  {
    stripModel = false,
    stripEffort = false,
    stripMode = false,
    stripSystemPrompt = false,
  } = {},
) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i] ?? "");
    if (stripModel) {
      if (a === "--model" || a === "-m") {
        i++;
        continue;
      }
      if (a.startsWith("--model=") || a.startsWith("-m=")) continue;
    }
    if (stripEffort) {
      if (a === "--effort") {
        i++;
        continue;
      }
      if (a.startsWith("--effort=")) continue;
      if ((a === "-c" || a === "--config") && i + 1 < argv.length && /^model_reasoning_effort\s*=/.test(String(argv[i + 1] ?? "").trim())) {
        i++;
        continue;
      }
      if (/^(?:-c|--config)=model_reasoning_effort=/.test(a)) continue;
    }
    if (stripSystemPrompt) {
      if (a === "--append-system-prompt") {
        i++;
        continue;
      }
      if (a.startsWith("--append-system-prompt=")) continue;
      if ((a === "-c" || a === "--config") && i + 1 < argv.length && /^developer_instructions\s*=/.test(String(argv[i + 1] ?? "").trim())) {
        i++;
        continue;
      }
      if (/^(?:-c|--config)=developer_instructions=/.test(a)) continue;
    }
    if (stripMode) {
      if (
        a === "--permission-mode" ||
        a === "--allowedTools" ||
        a === "--allowed-tools" ||
        a === "--disallowedTools" ||
        a === "--disallowed-tools" ||
        a === "-s" ||
        a === "--sandbox" ||
        a === "-a" ||
        a === "--ask-for-approval" ||
        a === "--mode"
      ) {
        i++;
        continue;
      }
      if (
        a.startsWith("--permission-mode=") ||
        a.startsWith("--allowedTools=") ||
        a.startsWith("--allowed-tools=") ||
        a.startsWith("--disallowedTools=") ||
        a.startsWith("--disallowed-tools=") ||
        a.startsWith("-s=") ||
        a.startsWith("--sandbox=") ||
        a.startsWith("-a=") ||
        a.startsWith("--ask-for-approval=") ||
        a.startsWith("--mode=") ||
        a === "--dangerously-skip-permissions" ||
        a === "--dangerously-bypass-approvals-and-sandbox" ||
        a === "--approve-for-me"
      ) {
        continue;
      }
    }
    out.push(a);
  }
  return out;
}

/**
 * CLI launch adapter supporting per-role permissions, thinking effort, run mode, and per-role model overrides.
 * When `model` or `effort` is empty, respects the CLI tool's own default config.
 */
export function resolveCliCommand(
  agentObj,
  role = "executor",
  model = "",
  { effort = "", mode = "", systemPrompt = "" } = {},
) {
  const key = normalizeCliKey(agentObj?.key || agentObj?.run?.[0] || "");
  const rawRun =
    Array.isArray(agentObj?.run) && agentObj.run.length
      ? [...agentObj.run]
      : key === "antigravity"
        ? ["agy"]
        : key === "codex"
          ? ["codex", "--no-daemon"]
          : key
            ? [key]
            : ["claude"];

  const cleanModel = String(model ?? "").trim();
  const cleanEffort = mapEffortForCli(key, effort);
  const cleanSystemPrompt = role === "planner" ? flattenOneLine(systemPrompt) : "";
  const explicitMode = String(mode ?? "").trim().toLowerCase();
  const effMode = role === "reviewer" ? "decision" : normalizeRunMode(role, explicitMode || "review");
  const shouldApplyMode = role === "reviewer" || role === "executor" || (role === "planner" && Boolean(explicitMode));

  const baseRun = stripConflictingFlags(rawRun, {
    stripModel: Boolean(cleanModel),
    stripEffort: Boolean(cleanEffort),
    stripMode: shouldApplyMode,
    stripSystemPrompt: Boolean(cleanSystemPrompt),
  });

  if (key === "codex") {
    const out = baseRun.includes("--no-daemon")
      ? [...baseRun]
      : [baseRun[0], "--no-daemon", ...baseRun.slice(1)];
    if (cleanModel) out.push("-m", cleanModel);
    if (cleanEffort) out.push("-c", `model_reasoning_effort=${cleanEffort}`);
    if (cleanSystemPrompt) out.push("-c", `developer_instructions=${JSON.stringify(cleanSystemPrompt)}`);
    if (role === "reviewer") {
      out.push("-s", "read-only", "-a", "never");
    } else if (shouldApplyMode) {
      if (effMode === "full") {
        out.push("--dangerously-bypass-approvals-and-sandbox");
      } else {
        out.push("-s", "workspace-write", "-a", "on-request");
      }
    }
    return out;
  }

  if (key === "claude") {
    const out = [...baseRun];
    if (cleanModel) out.push("--model", cleanModel);
    if (cleanEffort) out.push("--effort", cleanEffort);
    if (cleanSystemPrompt) out.push("--append-system-prompt", cleanSystemPrompt);
    if (role === "reviewer") {
      out.push(
        "--permission-mode",
        "dontAsk",
        "--allowedTools",
        "Read,Glob,Grep,Bash(git status*),Bash(git diff*),Bash(git log*),Bash(git show*)",
        "--disallowedTools",
        "Edit,Write,NotebookEdit",
      );
    } else if (shouldApplyMode) {
      if (effMode === "full") {
        out.push("--dangerously-skip-permissions");
      } else {
        out.push("--permission-mode", "acceptEdits");
      }
    }
    return out;
  }

  if (key === "antigravity") {
    const out = [...baseRun];
    if (cleanModel) out.push("--model", cleanModel);
    if (cleanEffort) out.push("--effort", cleanEffort);
    if (role === "reviewer") {
      out.push("--mode", "plan");
    } else if (shouldApplyMode) {
      if (effMode === "full") {
        out.push("--dangerously-skip-permissions");
      } else {
        out.push("--mode", "accept-edits");
      }
    }
    return out;
  }

  if (key === "opencode") {
    return cleanModel ? [...baseRun, "-m", cleanModel] : baseRun;
  }

  return cleanModel ? [...baseRun, "--model", cleanModel] : baseRun;
}

/**
 * Builds the exact interactive launch argv for a CLI tool with an optional initial prompt, model, effort & mode.
 */
export function buildInteractiveLaunch(
  agentObj,
  { role = "executor", model = "", effort = "", mode = "", task = "", singleLine = false, systemPrompt = "" } = {},
) {
  const baseArgv = resolveCliCommand(agentObj, role, model, { effort, mode, systemPrompt });
  let cleanTask = String(task ?? "").trim();
  if (!cleanTask) return { argv: baseArgv };
  const key = normalizeCliKey(agentObj?.key || baseArgv[0] || "");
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

function readRoleCliValue(v) {
  if (v && typeof v === "object") return String(v.cli ?? "").trim() || null;
  if (typeof v === "string" && v.trim()) return v.trim();
  return null;
}

function readRoleModelValue(obj, role) {
  const direct = obj?.models && typeof obj.models === "object" ? obj.models[role] : "";
  if (typeof direct === "string" && direct.trim()) return direct.trim();
  const nested = obj?.[role] && typeof obj[role] === "object" ? obj[role].model : "";
  return typeof nested === "string" ? nested.trim() : "";
}

function readRoleEffortValue(obj, role) {
  if (obj?.efforts && typeof obj.efforts === "object" && Object.prototype.hasOwnProperty.call(obj.efforts, role)) {
    return normalizeEffort(obj.efforts[role]);
  }
  if (obj?.[role] && typeof obj[role] === "object" && Object.prototype.hasOwnProperty.call(obj[role], "effort")) {
    return normalizeEffort(obj[role].effort);
  }
  return role === "reviewer" ? "low" : "";
}

function readRoleModeValue(obj, role) {
  if (role === "reviewer") return "decision";
  const direct = obj?.modes && typeof obj.modes === "object" ? obj.modes[role] : "";
  if (typeof direct === "string" && direct.trim()) return normalizeRunMode(role, direct);
  const nested = obj?.[role] && typeof obj[role] === "object" ? obj[role].mode : "";
  return normalizeRunMode(role, nested);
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

  let planner = readRoleCliValue(obj.planner);
  if (list.length) {
    const hit = findInstalledAgent(list, planner);
    planner = hit ? hit.key : pickFirst(["claude", "antigravity", "codex", "pi", "opencode"]);
  } else if (!planner) {
    planner = "claude";
  }

  let executor = readRoleCliValue(obj.executor);
  if (list.length) {
    const hit = findInstalledAgent(list, executor);
    executor = hit ? hit.key : pickFirst(["codex", "claude", "antigravity", "pi", "opencode"], planner);
  } else if (!executor) {
    executor = "codex";
  }

  // Reviewer replaces Explorer and is enabled by default
  let reviewer = readRoleCliValue(obj.reviewer);
  if (list.length) {
    const hit = findInstalledAgent(list, reviewer);
    reviewer = hit ? hit.key : pickFirst(["antigravity", "claude", "codex", "opencode", "pi"]);
  } else if (!reviewer) {
    reviewer = "antigravity";
  }

  let reviewerEnabled = true;
  if (typeof obj.reviewerEnabled === "boolean") {
    reviewerEnabled = obj.reviewerEnabled;
  } else if (obj.reviewer && typeof obj.reviewer === "object" && typeof obj.reviewer.enabled === "boolean") {
    reviewerEnabled = obj.reviewer.enabled;
  } else if (shared(COLLAB_AUTO_REVIEW_KEY) === false) {
    reviewerEnabled = false;
  }

  const fastPath = obj.fastPath !== false;
  const contextAnchor = obj.contextAnchor !== false;
  const models = {
    planner: readRoleModelValue(obj, "planner"),
    executor: readRoleModelValue(obj, "executor"),
    reviewer: readRoleModelValue(obj, "reviewer"),
  };
  const efforts = {
    planner: readRoleEffortValue(obj, "planner"),
    executor: readRoleEffortValue(obj, "executor"),
    reviewer: readRoleEffortValue(obj, "reviewer"),
  };
  const modes = {
    planner: readRoleModeValue(obj, "planner"),
    executor: readRoleModeValue(obj, "executor"),
    reviewer: "decision",
  };

  return { planner, executor, reviewer, reviewerEnabled, fastPath, contextAnchor, models, efforts, modes };
}

export function buildCollabDaemonConfig(roles = null, installedAgents = []) {
  const r = roles ?? getCollabRoles(installedAgents);
  const findRun = (cliKey) => {
    const hit = findInstalledAgent(installedAgents, cliKey);
    return Array.isArray(hit?.run) && hit.run.length ? hit.run : undefined;
  };
  const anchorOn = r.contextAnchor !== false;
  return {
    planner: {
      cli: normalizeCliKey(r.planner),
      model: r.models?.planner || "",
      effort: r.efforts?.planner || "",
      mode: r.modes?.planner || "",
      ...(findRun(r.planner) ? { run: findRun(r.planner) } : {}),
    },
    executor: {
      cli: normalizeCliKey(r.executor),
      model: r.models?.executor || "",
      effort: r.efforts?.executor || "",
      mode: r.modes?.executor || "review",
      ...(findRun(r.executor) ? { run: findRun(r.executor) } : {}),
    },
    reviewer: {
      cli: normalizeCliKey(r.reviewer),
      model: r.models?.reviewer || "",
      effort: r.efforts?.reviewer || "",
      mode: "decision",
      ...(findRun(r.reviewer) ? { run: findRun(r.reviewer) } : {}),
    },
    reviewer_enabled: r.reviewerEnabled !== false,
    anchor: {
      enabled: anchorOn,
      tool_response_anchor: anchorOn,
      persist_ledger: anchorOn,
    },
  };
}

export function setCollabRoles(patch) {
  const cur = shared(COLLAB_ROLES_KEY);
  const base = cur && typeof cur === "object" && !Array.isArray(cur) ? cur : {};
  const nextModels = {
    ...(base.models && typeof base.models === "object" ? base.models : {}),
    ...(patch?.models && typeof patch.models === "object" ? patch.models : {}),
  };
  const baseEfforts =
    base.efforts && typeof base.efforts === "object"
      ? base.efforts
      : { reviewer: readRoleEffortValue(base, "reviewer") };
  const nextEfforts = {
    ...baseEfforts,
    ...(patch?.efforts && typeof patch.efforts === "object" ? patch.efforts : {}),
  };
  const nextModes = {
    ...(base.modes && typeof base.modes === "object" ? base.modes : {}),
    ...(patch?.modes && typeof patch.modes === "object" ? patch.modes : {}),
    reviewer: "decision",
  };
  const next = {
    ...base,
    ...patch,
    models: nextModels,
    efforts: nextEfforts,
    modes: nextModes,
  };
  // Clean up deprecated explorer / hooksOptOut fields on save
  if ("explorer" in next) delete next.explorer;
  if ("hooksOptOut" in next) delete next.hooksOptOut;

  setShared(COLLAB_ROLES_KEY, next);
  if (typeof next.reviewerEnabled === "boolean") {
    setShared(COLLAB_AUTO_REVIEW_KEY, next.reviewerEnabled);
  }

  const resolved = getCollabRoles();
  syncReviewerConfig({
    enabled: resolved.reviewerEnabled,
    cli: normalizeCliKey(resolved.reviewer),
    model: resolved.models.reviewer || "",
    effort: resolved.efforts.reviewer || "",
    fast_path: resolved.fastPath,
  }).catch(() => {});
  syncCollabConfig(buildCollabDaemonConfig(resolved)).catch(() => {});

  return resolved;
}

export function isReviewerEnabled() {
  return getCollabRoles().reviewerEnabled;
}

export function setReviewerEnabled(enabled) {
  return setCollabRoles({ reviewerEnabled: Boolean(enabled) });
}

export function isAutoPlannerReviewEnabled() {
  return isReviewerEnabled();
}

export function setAutoPlannerReviewEnabled(enabled) {
  return setReviewerEnabled(enabled);
}

export function getCachedCliModels() {
  const raw = shared(COLLAB_MODELS_CACHE_KEY);
  if (raw && typeof raw === "object" && raw.catalogs && typeof raw.catalogs === "object") {
    return raw.catalogs;
  }
  return {};
}

export async function loadCliModels({ cli = "", refresh = false } = {}) {
  const normFilter = normalizeCliKey(cli);
  const res = await getCliModels({ cli: normFilter, refresh });
  const prev = getCachedCliModels();
  const next = { ...prev };
  for (const cat of res?.catalogs ?? []) {
    const k = normalizeCliKey(cat?.cli);
    if (k) next[k] = cat;
  }
  setShared(COLLAB_MODELS_CACHE_KEY, { updatedAt: Date.now(), catalogs: next });
  return next;
}

export function getModelOptionsForCli(cliKey) {
  const k = normalizeCliKey(cliKey);
  const cat = getCachedCliModels()[k];
  return {
    models: Array.isArray(cat?.models) ? cat.models : [],
    defaultModel: String(cat?.default_model ?? "").trim(),
    source: cat?.source ?? "",
    error: cat?.error ?? "",
  };
}

export function getEffortOptionsForCli(cliKey, modelId = "") {
  const k = normalizeCliKey(cliKey);
  const { models } = getModelOptionsForCli(k);
  const cleanModel = String(modelId ?? "").trim();
  const hit = cleanModel ? models.find((m) => m.id === cleanModel) : null;
  let list = Array.isArray(hit?.reasoning_efforts) && hit.reasoning_efforts.length ? [...hit.reasoning_efforts] : null;
  if (!list) {
    if (k === "claude" || k === "antigravity") list = ["low", "medium", "high", "xhigh", "max"];
    else if (k === "codex") list = ["minimal", "low", "medium", "high", "xhigh"];
    else list = [];
  }
  return list.map((id) => {
    const loc = EFFORT_LABELS[id] ?? { zh: id, en: id };
    return { id, label: tr(loc.zh, loc.en) };
  });
}

export function getRunModeOptionsForRole(role, cliKey) {
  const k = normalizeCliKey(cliKey);
  if (role === "reviewer") {
    return [
      {
        id: "decision",
        zh: "免审 · 仅决策",
        en: "No-Approval · Decision",
        locked: true,
        descZh: "不弹出审批确认，严格限制为只读与决策",
        descEn: "Never prompts for approval; strictly read-only & decision-only",
      },
    ];
  }
  if (k === "claude" || k === "codex" || k === "antigravity") {
    return [
      {
        id: "review",
        zh: "需要审核",
        en: "Requires Approval",
        descZh:
          k === "codex"
            ? "沙盒写工作区 + 按需审核 (-s workspace-write -a on-request)"
            : k === "claude"
              ? "自动允许编辑，命令需确认 (--permission-mode acceptEdits)"
              : "自动允许编辑，命令需确认 (--mode accept-edits)",
        descEn:
          k === "codex"
            ? "Workspace-write sandbox + on-request approval"
            : k === "claude"
              ? "Auto-accept edits, prompts for commands (acceptEdits)"
              : "Auto-accept edits, prompts for commands (accept-edits)",
      },
      {
        id: "full",
        zh: k === "codex" ? "不审核 (FullAccess)" : "不审核 (全权限)",
        en: "No Approval (FullAccess)",
        danger: true,
        descZh:
          k === "codex"
            ? "跳过全部确认并解除沙盒 (--dangerously-bypass-approvals-and-sandbox)"
            : "跳过全部权限确认 (--dangerously-skip-permissions)",
        descEn:
          k === "codex"
            ? "Bypass all approvals and sandbox (FullAccess)"
            : "Skip all permission prompts (--dangerously-skip-permissions)",
      },
    ];
  }
  return [];
}

export function formatEffortShort(effort) {
  const norm = normalizeEffort(effort);
  if (!norm) return "";
  const loc = EFFORT_LABELS[norm];
  return loc ? tr(loc.zh, loc.en) : norm;
}

export function formatModeShort(role, mode, cliKey) {
  const k = normalizeCliKey(cliKey);
  if (role === "reviewer") return tr("仅决策", "Decision");
  if (k !== "claude" && k !== "codex" && k !== "antigravity") return "";
  const norm = normalizeRunMode(role, mode);
  if (norm === "full") return tr("FullAccess", "FullAccess");
  return tr("需审核", "Approval");
}

export function formatModelShortLabel(cliKey, modelId) {
  const clean = String(modelId ?? "").trim();
  if (!clean) return "";
  const { models } = getModelOptionsForCli(cliKey);
  const hit = models.find((m) => m.id === clean);
  let text = hit?.label || clean;
  // Strip noisy gateway suffixes like " · Custom Gateway"
  const dotIdx = text.indexOf(" · ");
  if (dotIdx > 0) text = text.slice(0, dotIdx);
  text = text.replace(/^Gemini\s+/i, "").replace(/^Claude\s+/i, "");
  return text.length > 20 ? text.slice(0, 19) + "…" : text;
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

export function buildReviewerTemplateMd(commandLine) {
  return [
    "---",
    "name: reviewer",
    "description: Herdr Plus Reviewer read-only sub-agent (CLI-adapted, diff & quality review)",
    `command: ${commandLine}`,
    "---",
    "You are the **Reviewer** read-only sub-agent running inside a managed `herdr-core` (`hc`) terminal.",
    "- Inspect git diffs, modified files, and test results to verify correctness, edge cases, and adherence to scope.",
    "- NEVER edit, write, or delete project files, and do NOT spawn nested sub-agents.",
    "- On Windows, use PowerShell 7 (`pwsh`) or Herdr `hc` terminals — never invoke legacy Windows PowerShell 5.1 (`powershell.exe`).",
    "- Output concise, actionable review findings (severity, exact file/line, concrete fix if needed) directly in your response and end your turn. Do NOT invoke `hc` inside a sandboxed shell; your parent Planner automatically detects completion via `hc wait` and reads your output via `hc read`.",
    "",
  ].join("\n");
}

function buildDirectRoleLaunchHint(
  agentObj,
  role = "executor",
  { model = "", effort = "", mode = "", cwdHint = "", windows = false } = {},
) {
  const baseArgv = resolveCliCommand(agentObj, role, model, { effort, mode });
  const key = normalizeCliKey(agentObj?.key || baseArgv[0] || "");
  const taskFlag = key === "antigravity" ? " -i" : key === "opencode" ? " --prompt" : "";
  const cliPart = `${formatCommandLine(baseArgv)}${taskFlag}`;
  const labelArg = ` --no-notify --label role=${role} --label auto_review=reviewer`;
  if (windows) {
    return `& "$env:USERPROFILE\\.herdr\\bin\\plus-daemon.exe" spawn --bg --name <short-slug>${cwdHint}${labelArg} -- ${cliPart} "<single-line task>"`;
  }
  return `"$HOME/.herdr/bin/plus-daemon" spawn --bg --name <short-slug>${cwdHint}${labelArg} -- ${cliPart} "<single-line task>"`;
}

export function buildHerdrCollabSkillMd({
  executorAgent = null,
  reviewerAgent = null,
  executorModel = "",
  reviewerModel = "",
  executorEffort = "",
  reviewerEffort = "",
  executorMode = "review",
  reviewerEnabled = true,
  windows = isWindows(),
} = {}) {
  const pd = windows ? '& "$env:USERPROFILE\\.herdr\\bin\\plus-daemon.exe"' : '"$HOME/.herdr/bin/plus-daemon"';
  const execCollabWin = `& "$env:USERPROFILE\\.herdr\\bin\\plus-daemon.exe" collab spawn executor --name <short-slug> "<single-line task>"`;
  const revCollabWin = `& "$env:USERPROFILE\\.herdr\\bin\\plus-daemon.exe" collab spawn reviewer --name <short-slug> "<single-line task>"`;
  const execCollabUnix = `"$HOME/.herdr/bin/plus-daemon" collab spawn executor --name <short-slug> "<single-line task>"`;
  const execCmdWin = buildDirectRoleLaunchHint(executorAgent ?? { key: "codex", run: ["codex", "--no-daemon"] }, "executor", {
    model: executorModel,
    effort: executorEffort,
    mode: executorMode,
    cwdHint: ' --cwd "C:\\path\\to\\repo"',
    windows: true,
  });
  const revCmdWin = reviewerEnabled && reviewerAgent
    ? buildDirectRoleLaunchHint(reviewerAgent, "reviewer", {
        model: reviewerModel,
        effort: reviewerEffort,
        mode: "decision",
        cwdHint: ' --cwd "C:\\path\\to\\repo"',
        windows: true,
      })
    : null;
  const execCmdUnix = buildDirectRoleLaunchHint(executorAgent ?? { key: "codex", run: ["codex", "--no-daemon"] }, "executor", {
    model: executorModel,
    effort: executorEffort,
    mode: executorMode,
    cwdHint: ' --cwd "/path/to/repo"',
    windows: false,
  });

  return [
    "---",
    "name: herdr-collab",
    "description: Coordinate Planner, Executor, and Reviewer CLI sub-agents natively inside Herdr using herdr-core (hc).",
    "---",
    `<!-- herdr-collab-version: ${COLLAB_SKILL_VERSION} -->`,
    "# Herdr Multi-CLI Collaboration (`hc`)",
    "",
    "When running inside a Herdr terminal (Windows PowerShell: `$env:HC_TERMINAL_ID`; Unix/macOS: `$HC_TERMINAL_ID`), you can act as **Planner** and delegate bounded work to CLI-bound sub-agents via `hc` while the **Reviewer** automatically handles blocked approval gates out-of-band.",
    "",
    "## Available Roles",
    "- `executor`: Implementation & verification worker CLI (automatically resolves your latest configured CLI, model, effort, and sandbox mode).",
    ...(reviewerEnabled
      ? ["- `reviewer` *(enabled by default)*: Independent Reviewer CLI — handles fast-path + warm out-of-band approval gating when workers block, and can also be spawned read-only (`collab spawn reviewer`) to review git diffs/changes."]
      : ["- `reviewer` *(currently disabled in settings)*: Independent read-only approval & diff Reviewer CLI."]),
    "",
    "## Critical Reliability Rules (Collaboration Ledger + Tool Anchoring)",
    "1. **Live-Config Sub-Agent Spawning (`plus-daemon collab spawn` preferred, `plus-daemon spawn` / `hc run --bg` remote fallback)**:",
    "   - Always prefer `plus-daemon collab spawn`: it reads live configured roles/models from `plus-daemon`, matches Herdr's light/dark theme, auto-offloads long/multiline tasks to spec files, sets `--no-notify --label auto_review=reviewer`, links `--parent $HC_TERMINAL_ID`, updates the durable Collaboration Ledger, and returns a compact `[Collab State]` anchor:",
    "     ```powershell",
    `     ${execCollabWin}`,
    ...(reviewerEnabled ? [`     # Reviewer (read-only diff/quality review):`, `     ${revCollabWin}`] : []),
    "     ```",
    "   - On macOS/Linux (or local Unix hosts):",
    "     ```sh",
    `     ${execCollabUnix}`,
    "     ```",
    "   - Direct `plus-daemon spawn` / remote fallback (when on a remote SSH host without local daemon):",
    "     ```powershell",
    `     ${execCmdWin}`,
    ...(revCmdWin ? [`     ${revCmdWin}`] : []),
    "     ```",
    "     Unix fallback: `" + execCmdUnix + "` or `hc run --bg --no-notify --name <slug> --cwd <repo> --label role=executor --label auto_review=reviewer -- <cli-argv> \"<single-line task>\"`.",
    "2. **Always Use Short Single-Line Prompts (< 350 chars, ZERO line breaks) or `--spec <file>`**:",
    "   - Windows `.cmd`/`.bat` CLI wrappers reject arguments containing newlines, and large inline pastes (> ~800 chars) into `hc send` can fold into an unsubmitted draft.",
    "   - Pass `--spec <abs-spec-path>` to `collab spawn`, or pass a 1-line pointer (`\"Read and execute <abs-spec-path>. Stay strictly within the listed files, run <verify-cmd>, do not spawn sub-agents, and output a concise final summary.\"`).",
    "3. **Do NOT Require Sandboxed Workers to Run `hc send` on Completion**:",
    "   - Sandboxed CLIs cannot access `hc.exe` outside the repo and will stall on an approval dialog if told to run `hc send`. Let workers output a concise final summary directly and end their turn.",
    "4. **Closed-Loop Wait, Compact Read, Follow-up & Close (Tool-Response Anchored)**:",
    `   - **Wait** (event-driven, updates Ledger + anchor; fallback \`hc wait --children any --timeout 300\`): \`${pd} collab wait --children any --timeout 300\`.`,
    `   - **Read** (ANSI-stripped, bounded, updates Ledger + appends \`[Collab State]\` anchor; fallback \`hc read --lines 80 <name>\`): \`${pd} collab read <name>\`.`,
    `   - **Follow-up** (auto-recovers \`started: false\` Enter drafts): \`${pd} collab send <name> "Apply the 2 fixes in <spec-path>, run tests, and summarize."\`.`,
    `   - **Close** (cross-platform kill + rm + Ledger update; fallback \`${windows ? "hc kill <name>; hc rm <name>" : "hc kill <name> && hc rm <name>"}\`): \`${pd} collab close <name>\`.`,
    "5. **Durable State Checkpointing & Post-Compaction Recovery**:",
    `   - Record your high-level plan, constraints, key decisions, and next step at phase milestones or before compaction: \`${pd} collab checkpoint --goal "<objective>" --decision "<why>" --next "<next step>"\`.`,
    `   - **After any context compaction or session resume**, run \`${pd} collab brief\` as your FIRST step to reload your durable Goal, Constraints, Decisions, Live Roles, and Active/Recent Workers.`,
    "   - Optional standard MCP interface: `plus-daemon` also exposes the same 7 tools (`collab_brief`, `collab_checkpoint`, `collab_spawn`, `collab_wait`, `collab_read`, `collab_send`, `collab_close`) and `herdr://collab/ledger` over Streamable HTTP (`http://127.0.0.1:17502/mcp`) and stdio (`plus-daemon mcp`).",
    "6. **Modern Shell Standard (PowerShell 7 `pwsh` / Herdr `hc`, No PowerShell 5.1)**:",
    windows
      ? "   - On Windows, prefer **PowerShell 7 (`pwsh`)** or Herdr `hc` terminals; do NOT invoke legacy `powershell.exe` (5.1)."
      : "   - Unix/macOS: prefer `plus-daemon collab close <name>` (or `hc kill <name> && hc rm <name>`). On Windows hosts, prefer PowerShell 7 (`pwsh`) or Herdr `hc` terminals (never legacy `powershell.exe` 5.1).",
    "",
    "## General Rules",
    "- Never run one-shot print modes (`-p`) inside interactive worker tabs; always keep sub-agent CLIs interactive so users can peek, split, and steer them.",
    "- After an executor finishes substantial edits, consider spawning a read-only `reviewer` sub-agent to audit `git diff` and verification output before finalizing.",
    "",
  ].join("\n");
}

async function writeExternalFiles(fileSpecs, { on = null } = {}) {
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

function computeCollabSyncSig(roles, execAg, revAg, win) {
  return JSON.stringify({
    v: COLLAB_SKILL_VERSION,
    win: Boolean(win),
    exec: execAg?.key || roles.executor || "",
    execRun: execAg?.run || null,
    execModel: roles.models?.executor || "",
    execEffort: roles.efforts?.executor || "",
    execMode: roles.modes?.executor || "review",
    revEnabled: roles.reviewerEnabled !== false,
    rev: revAg?.key || roles.reviewer || "",
    revRun: revAg?.run || null,
    revModel: roles.models?.reviewer || "",
    revEffort: roles.efforts?.reviewer || "",
  });
}

export async function syncHcTemplates({ roles = null, installedAgents = null, on = null, force = false } = {}) {
  let installed = Array.isArray(installedAgents) ? installedAgents.filter((a) => a.installed !== false) : [];
  if (!installed.length) {
    try {
      installed = (await knownAgents({ on })).filter((a) => a.installed);
    } catch {}
  }
  const r = roles ?? getCollabRoles(installed);
  const execAg = findInstalledAgent(installed, r.executor) ?? installed[0] ?? { key: r.executor || "codex", run: null };
  const execCmd = formatCommandLine(
    resolveCliCommand(execAg, "executor", r.models?.executor, {
      effort: r.efforts?.executor || "",
      mode: r.modes?.executor || "review",
    }),
  );
  const executorMd = buildExecutorTemplateMd(execCmd);

  const revAg = r.reviewerEnabled && r.reviewer ? findInstalledAgent(installed, r.reviewer) : null;
  const revCmd = revAg
    ? formatCommandLine(
        resolveCliCommand(revAg, "reviewer", r.models?.reviewer, {
          effort: r.efforts?.reviewer || "",
          mode: "decision",
        }),
      )
    : "";
  const reviewerMd = revCmd ? buildReviewerTemplateMd(revCmd) : null;

  const sig = computeCollabSyncSig(r, execAg, revAg, !on && isWindows());
  if (!force && !on && shared(COLLAB_TPL_SIG_KEY) === sig && shared(COLLAB_TPL_SYNCED_KEY)) {
    return { ok: true, cached: true, roles: r, execCmd, revCmd, reviewerEnabled: Boolean(reviewerMd), templates: [] };
  }

  await writeExternalFiles(
    [
      {
        pathRelAppData: "herdr-core\\templates\\executor.md",
        pathRelHome: ".config/herdr-core/templates/executor.md",
        content: executorMd,
      },
      {
        pathRelAppData: "herdr-core\\templates\\reviewer.md",
        pathRelHome: ".config/herdr-core/templates/reviewer.md",
        content: reviewerMd,
        managedMarker: "Herdr Plus",
      },
      // Clean up deprecated Explorer template if previously managed by Herdr Plus
      {
        pathRelAppData: "herdr-core\\templates\\explorer.md",
        pathRelHome: ".config/herdr-core/templates/explorer.md",
        content: null,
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
    setShared(COLLAB_TPL_SIG_KEY, sig);
  }
  return { ok: true, roles: r, execCmd, revCmd, reviewerEnabled: Boolean(reviewerMd), templates };
}

export async function syncCliCollabSkills({ roles = null, installedAgents = null, on = null, force = false } = {}) {
  let installed = Array.isArray(installedAgents) ? installedAgents.filter((a) => a.installed !== false) : [];
  if (!installed.length) {
    try {
      installed = (await knownAgents({ on })).filter((a) => a.installed);
    } catch {}
  }
  const r = roles ?? getCollabRoles(installed);
  const execAg = findInstalledAgent(installed, r.executor) ?? installed[0] ?? { key: r.executor || "codex", run: null };
  const revAg = r.reviewer ? findInstalledAgent(installed, r.reviewer) : null;
  const win = !on && isWindows();
  const sig = computeCollabSyncSig(r, execAg, revAg, win);
  if (
    !force &&
    !on &&
    shared(COLLAB_SKILL_SIG_KEY) === sig &&
    Number(shared(COLLAB_SKILL_VER_KEY) ?? 0) >= COLLAB_SKILL_VERSION
  ) {
    return {
      ok: true,
      cached: true,
      paths: [
        toNativePath(joinPath(home(), ".claude/skills/herdr-collab/SKILL.md")),
        toNativePath(joinPath(home(), ".agents/skills/herdr-collab/SKILL.md")),
      ],
    };
  }

  const skillMd = buildHerdrCollabSkillMd({
    executorAgent: execAg,
    reviewerAgent: revAg,
    executorModel: r.models?.executor || "",
    reviewerModel: r.models?.reviewer || "",
    executorEffort: r.efforts?.executor || "",
    reviewerEffort: r.efforts?.reviewer || "",
    executorMode: r.modes?.executor || "review",
    reviewerEnabled: r.reviewerEnabled !== false,
    windows: win,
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
    setShared(COLLAB_SKILL_SIG_KEY, sig);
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

export function buildPlannerSystemPrompt({
  executorName = "Executor",
  reviewerName = null,
  executorModel = "",
  reviewerModel = "",
  reviewerEnabled = true,
  windows = isWindows(),
  remote = false,
} = {}) {
  const execDesc = executorModel ? `${executorName} (${executorModel})` : executorName;
  const revDesc = reviewerName ? (reviewerModel ? `${reviewerName} (${reviewerModel})` : reviewerName) : "";
  const pd = windows ? '& "$env:USERPROFILE\\.herdr\\bin\\plus-daemon.exe"' : '"$HOME/.herdr/bin/plus-daemon"';
  const cleanup = remote ? (windows ? "hc kill <name>; hc rm <name>" : "hc kill <name> && hc rm <name>") : `${pd} collab close <name>`;
  const spawnCmd = remote
    ? "hc run --bg --no-notify --name <slug> --label role=executor --label auto_review=reviewer"
    : `${pd} collab spawn executor --name <slug> <1-line-task>`;
  const waitCmd = remote ? "hc wait --children any --timeout 300" : `${pd} collab wait --children any --timeout 300`;
  const readCmd = remote ? "hc read --lines 80 <name>" : `${pd} collab read <name>`;
  const recoveryHint = remote
    ? ""
    : `Persist plan/decisions with ${pd} collab checkpoint --goal <goal> --decision <why> --next <step>. After any context compaction or resume, run ${pd} collab brief first to reload live roles, goal, decisions, and active workers.`;
  return flattenOneLine(
    [
      "You are the Planner inside a Herdr terminal.",
      `Delegate code edits/verification to Executor (${execDesc})${reviewerEnabled && revDesc ? ` and read-only diff audits to Reviewer (${revDesc})` : ""}.`,
      `Spawn: ${spawnCmd} (or --spec <file> for long specs).`,
      `Wait in a loop with ${waitCmd} (never --children all).`,
      `Read results with ${readCmd}; do not instruct sandboxed workers to run hc send; clean up finished workers with ${cleanup}.`,
      recoveryHint,
      windows ? "On Windows use pwsh or Herdr terminals, never legacy powershell.exe 5.1." : "",
    ]
      .filter(Boolean)
      .join(" "),
  );
}

export function buildPlannerBootstrapTask({
  userTask = "",
  executorAgent = null,
  reviewerAgent = null,
  executorName = "Executor",
  reviewerName = null,
  executorModel = "",
  reviewerModel = "",
  executorEffort = "",
  reviewerEffort = "",
  executorMode = "review",
  reviewerEnabled = true,
  folder = "",
  machine = null,
} = {}) {
  const win = !machine && isWindows();
  const termVar = win ? "$env:HC_TERMINAL_ID" : "$HC_TERMINAL_ID";
  const cleanupCmd = win ? "hc kill <name>; hc rm <name>" : "hc kill <name> && hc rm <name>";
  const pd = win ? '& "$env:USERPROFILE\\.herdr\\bin\\plus-daemon.exe"' : '"$HOME/.herdr/bin/plus-daemon"';
  const cwdHint = folder ? ` --cwd "${folder.replace(/"/g, '\\"')}"` : "";

  const execDesc = executorModel ? `${executorName} (${executorModel})` : executorName;
  const revDesc = reviewerName ? (reviewerModel ? `${reviewerName} (${reviewerModel})` : reviewerName) : "";

  const lines = [
    "[Herdr Multi-CLI Planner Mode]",
    `You are acting as the **Planner** in Herdr terminal ${termVar}.`,
    `- Executor: ${execDesc} | Reviewer: ${reviewerEnabled && revDesc ? `${revDesc} (auto-gate ON)` : "disabled"}.`,
  ];

  if (!machine) {
    lines.push(
      `- Spawn Executor (live config + theme-matched + ledger): \`${pd} collab spawn executor --name <slug> "<1-line task>"\` (or \`--spec <abs-spec-path>\` for multi-file specs).`,
    );
    if (reviewerEnabled && revDesc) {
      lines.push(`- Spawn Reviewer (read-only diff audit): \`${pd} collab spawn reviewer --name <slug> "<1-line task>"\`.`);
    }
    lines.push(
      `- Wait, Read, Follow-up & Close: \`${pd} collab wait --children any --timeout 300\`, \`${pd} collab read <name>\`, \`${pd} collab send <name> "<1-line msg>"\`, \`${pd} collab close <name>\` (each returns a compact \`[Collab State]\` anchor).`,
      `- Durable State: checkpoint key goals/decisions with \`${pd} collab checkpoint --goal "<goal>" --decision "<why>" --next "<step>"\`. After compaction or resume, run \`${pd} collab brief\` first.`,
    );
  } else {
    const execLaunch = buildDirectRoleLaunchHint(
      executorAgent ?? { key: executorName, run: null },
      "executor",
      { model: executorModel, effort: executorEffort, mode: executorMode, cwdHint, windows: win },
    );
    const revLaunch = reviewerEnabled && reviewerName
      ? buildDirectRoleLaunchHint(reviewerAgent ?? { key: reviewerName, run: null }, "reviewer", {
          model: reviewerModel,
          effort: reviewerEffort,
          mode: "decision",
          cwdHint,
          windows: win,
        })
      : null;
    lines.push(
      `- Spawn Executor: \`${execLaunch}\``,
      ...(revLaunch ? [`- Spawn Reviewer: \`${revLaunch}\``] : []),
      "- Wait & Inspect: loop `hc wait --children any --timeout 300` (never `--children all`) and inspect with `hc read --lines 80 <name>`.",
    );
  }

  lines.push(
    "- Guardrails: keep inline prompts single-line (< 350 chars, zero newlines; use `--spec` or a scratch markdown file for complex specs), do NOT tell sandboxed workers to run `hc send`, follow up with `hc send --json <name> \"<1-line msg>\"` (`hc keys <name> enter` if `started: false`), and clean up with `" +
      cleanupCmd +
      "`." +
      (win ? " On Windows, use `pwsh` or Herdr terminals (never `powershell.exe` 5.1)." : ""),
  );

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
  const revAg = roles.reviewer ? findInstalledAgent(installed, roles.reviewer) : null;

  if (!targetMachine) {
    try {
      const ok = await ensureDaemonRunning();
      if (ok) {
        syncReviewerConfig({
          enabled: roles.reviewerEnabled,
          cli: normalizeCliKey(roles.reviewer),
          model: roles.models?.reviewer || "",
          effort: roles.efforts?.reviewer || "",
          fast_path: roles.fastPath,
        }).catch(() => {});
        syncCollabConfig(buildCollabDaemonConfig(roles, installed)).catch(() => {});
        if (roles.reviewerEnabled) {
          prewarmReviewer(targetFolder).catch(() => {});
        }
      }
    } catch {}
  }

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

  const systemPrompt = buildPlannerSystemPrompt({
    executorName: execAg?.name || roles.executor,
    reviewerName: revAg ? revAg.name || roles.reviewer : null,
    executorModel: roles.models?.executor || "",
    reviewerModel: roles.models?.reviewer || "",
    reviewerEnabled: roles.reviewerEnabled,
    windows: !targetMachine && isWindows(),
    remote: Boolean(targetMachine),
  });

  const task = buildPlannerBootstrapTask({
    userTask,
    executorAgent: execAg,
    reviewerAgent: revAg,
    executorName: execAg?.name || roles.executor,
    reviewerName: revAg ? revAg.name || roles.reviewer : null,
    executorModel: roles.models?.executor || "",
    reviewerModel: roles.models?.reviewer || "",
    executorEffort: roles.efforts?.executor || "",
    reviewerEffort: roles.efforts?.reviewer || "",
    executorMode: roles.modes?.executor || "review",
    reviewerEnabled: roles.reviewerEnabled,
    folder: targetFolder,
    machine: targetMachine,
  });
  const { argv } = buildInteractiveLaunch(plannerAg, {
    role: "planner",
    model: roles.models?.planner || "",
    effort: roles.efforts?.planner || "",
    mode: roles.modes?.planner || "review",
    task,
    systemPrompt,
  });

  const modelSuffix = roles.models?.planner ? ` · ${formatModelShortLabel(plannerAg.key, roles.models.planner)}` : "";
  run("tab.new", {
    name: `${tr("规划", "Planner")} · ${plannerAg.name || roles.planner}${modelSuffix}`,
    ...(targetSpace ? { space: targetSpace.id } : {}),
    ...(targetFolder ? { folder: targetFolder } : {}),
    argv,
  });

  return { ok: true, planner: plannerAg, executor: execAg, reviewer: revAg };
}

export async function reanchorPlannerTerminal(addr, { installedAgents = [] } = {}) {
  const cleanAddr = String(addr ?? "").trim();
  if (!cleanAddr) return { ok: false, error: "missing-terminal" };
  let text = "";
  try {
    const res = await getCollabBrief(cleanAddr, false);
    if (res?.ok && res.brief) {
      text = String(res.brief).trim();
    }
  } catch {}
  if (!text) {
    const roles = getCollabRoles(installedAgents);
    const execDesc = roles.models?.executor ? `${roles.executor}(${roles.models.executor})` : roles.executor;
    const revDesc = roles.models?.reviewer ? `${roles.reviewer}(${roles.models.reviewer})` : roles.reviewer;
    const win = isWindows();
    const pd = win ? '& "$env:USERPROFILE\\.herdr\\bin\\plus-daemon.exe"' : '"$HOME/.herdr/bin/plus-daemon"';
    text = `[Herdr Planner Context] Terminal ${cleanAddr} | Role: Planner. Live roles: executor=${execDesc}, reviewer=${revDesc} (${roles.reviewerEnabled ? "auto-gate ON" : "OFF"}). Spawn: ${pd} collab spawn executor --name <slug> "<1-line task>" | Wait: ${pd} collab wait --children any --timeout 300 | Read: ${pd} collab read <name> | Send: ${pd} collab send <name> "<1-line>" | Close: ${pd} collab close <name> | Checkpoint: ${pd} collab checkpoint --goal "..." --decision "..." --next "..." | Recovery: ${pd} collab brief. Do not instruct sandboxed workers to run hc send.`;
  }
  return await sendMessageToTerminal(cleanAddr, text);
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
  if (role === "reviewer" && !roles.reviewerEnabled) {
    return { ok: false, error: tr("审核者角色当前已关闭，请先在角色栏开启审核者", "Reviewer role is currently disabled. Enable Reviewer first.") };
  }

  const workerKey = role === "reviewer" ? roles.reviewer : roles.executor;
  const workerModel = role === "reviewer" ? (roles.models?.reviewer || "") : (roles.models?.executor || "");
  const workerEffort = role === "reviewer" ? (roles.efforts?.reviewer || "") : (roles.efforts?.executor || "");
  const workerMode = role === "reviewer" ? "decision" : (roles.modes?.executor || "review");
  const workerAg = findInstalledAgent(installed, workerKey) ?? installed[0] ?? { key: workerKey || "codex", run: null };

  if (!machine && roles.reviewerEnabled) {
    prewarmReviewer(folder).catch(() => {});
  }

  try {
    await syncHcTemplates({ roles, installedAgents: installed, on: machine });
  } catch {}

  const workerName = sanitizeHcName(name, role === "reviewer" ? "rev" : "exec");
  const win = !machine && isWindows();
  const shellHint = win ? " Use PowerShell 7 (pwsh) or Herdr terminals, never legacy powershell.exe 5.1." : "";
  const roleGuard =
    role === "reviewer"
      ? `Read-only review: inspect diffs, code, and test results without editing files or spawning sub-agents.${shellHint} Output concise findings with file paths and line numbers, then end your turn.`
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

  const disp = syncActiveDisplayTheme(theme());
  const fgColor = disp?.fg || normalizeHexColor(theme()?.foreground);
  const bgColor = disp?.bg || normalizeHexColor(theme()?.background);
  const cursorColor = disp?.cursor || normalizeHexColor(theme()?.cursor) || fgColor;

  const baseArgs = ["run", "--bg", "--json", "--name", workerName, "--label", `role=${role}`];
  if (parent) {
    baseArgs.push("--no-notify", "--label", "auto_review=reviewer");
  }
  if (folder) baseArgs.push("--cwd", folder);
  if (machine) baseArgs.push("--on", machine);
  if (parent) baseArgs.push("--parent", parent);
  else baseArgs.push("--no-parent");

  const { argv: directArgv } = buildInteractiveLaunch(workerAg, {
    role,
    model: workerModel,
    effort: workerEffort,
    mode: workerMode,
    task: launchTask,
    singleLine: true,
  });

  const spawnLabels = { role };
  if (parent) {
    spawnLabels.auto_review = "reviewer";
  }

  let parsed = null;
  let r = null;

  if (!machine) {
    try {
      const httpRes = await postDaemonSpawn({
        name: workerName,
        cwd: folder || "",
        parent: parent || "",
        no_parent: !parent,
        no_notify: Boolean(parent),
        fg: fgColor || "",
        bg: bgColor || "",
        cursor: cursorColor || "",
        labels: spawnLabels,
        argv: directArgv,
      });
      if (httpRes?.ok && httpRes.terminal) {
        parsed = httpRes;
      }
    } catch {}
  }

  if (!parsed) {
    const runViaPlusDaemon = async () => {
      const exe = daemonExePath();
      const spawnArgs = ["spawn", "--bg", "--name", workerName, "--label", `role=${role}`];
      if (parent) {
        spawnArgs.push("--no-notify", "--label", "auto_review=reviewer");
      }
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

    r = await runViaPlusDaemon();
    if (r.code !== 0) {
      if (win) {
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
    try {
      parsed = JSON.parse(r.stdout);
    } catch {}
  }

  const termObj = parsed?.terminal ?? parsed ?? null;
  const addr = parsed?.address ?? termObj?.address ?? null;
  if (addr && termObj?.first_message?.started === false) {
    try {
      await daemonHcKeys(addr, ["enter"]);
    } catch {
      try {
        await hc(["keys", addr, "enter"]);
      } catch {}
    }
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
 * Performs an immediate out-of-band Reviewer evaluation for a blocked sub-agent.
 * Prefers the running `plus-daemon` HTTP `/api/review` (warm persistent worker + fast-path + persistent hc connect),
 * falling back to `plus-daemon review` subprocess if the daemon is not running yet.
 */
export async function reviewBlockedSubagentInstant(child, { force = false, cooldownMs = 60000 } = {}) {
  const addr = child?.address;
  const parent = child?.parent ?? null;
  if (!addr) {
    return { ok: false, skipped: true, reason: "missing-terminal" };
  }

  const labelName = child.name || child.template || addr;
  const roles = getCollabRoles();
  const reviewerCli = normalizeCliKey(roles.reviewer || "antigravity");
  const reviewerModel = roles.models?.reviewer || "";
  const reviewerEffort = roles.efforts?.reviewer || "";

  let daemonRes = null;
  let daemonMissing = false;

  try {
    daemonRes = await postDaemonReview({
      terminal: addr,
      parent: parent || "",
      reviewer_cli: reviewerCli,
      model: reviewerModel,
      effort: reviewerEffort,
      no_fast_path: !roles.fastPath,
      force: Boolean(force),
      timeout_sec: 45,
    });
  } catch {
    // Daemon not reachable via HTTP; wake it up in background for subsequent reviews and run one-shot CLI fallback
    ensureDaemonRunning().catch(() => {});

    let excerpt = "";
    try {
      const r = await hc(["read", "--lines", "25", addr]);
      if (r.code === 0) excerpt = compactBlockedExcerpt(r.stdout, 140);
    } catch {}
    const sig = `${addr}::${excerpt}`;
    const now = Date.now();
    const prevMap = { ...(shared(COLLAB_BLOCKED_NOTIFIED_KEY) ?? {}) };
    const prevEntry = prevMap[addr];
    if (!force && prevEntry && prevEntry.sig === sig && now - Number(prevEntry.at ?? 0) < cooldownMs) {
      return { ok: false, skipped: true, reason: "cooldown" };
    }
    prevMap[addr] = { sig, at: now, parent, decision: "reviewing" };
    setShared(COLLAB_BLOCKED_NOTIFIED_KEY, prevMap);

    const exe = daemonExePath();
    const args = ["review", "--terminal", addr, "--timeout", "45"];
    if (parent) args.push("--parent", parent);
    if (reviewerCli) args.push("--reviewer-cli", reviewerCli);
    if (reviewerModel) args.push("--model", reviewerModel);
    if (reviewerEffort) args.push("--effort", reviewerEffort);
    if (!roles.fastPath) args.push("--no-fast-path");
    if (force) args.push("--force");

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
  }

  if (daemonMissing) {
    return {
      ok: true,
      decision: "escalate",
      applied: false,
      addr,
      parent,
      labelName,
      reason: tr("未检测到 plus-daemon，请人工确认", "plus-daemon unavailable; manual confirmation needed"),
    };
  }

  const finalDecision = daemonRes?.decision || "escalate";
  const updated = { ...(shared(COLLAB_BLOCKED_NOTIFIED_KEY) ?? {}) };
  if (finalDecision === "approve" && daemonRes?.applied && daemonRes?.after_status && daemonRes.after_status !== "blocked") {
    delete updated[addr];
  } else {
    updated[addr] = {
      sig: daemonRes?.screen_hash || addr,
      at: Date.now(),
      parent,
      decision: finalDecision,
      reason: daemonRes?.reason || "",
      reviewerCli: daemonRes?.reviewer_cli || reviewerCli,
    };
  }
  setShared(COLLAB_BLOCKED_NOTIFIED_KEY, updated);

  if (finalDecision !== "skipped") {
    recordReviewHistory({
      at: Date.now(),
      terminal: addr,
      name: labelName,
      parent,
      reviewerCli: daemonRes?.reviewer_cli || reviewerCli,
      reviewerModel: daemonRes?.reviewer_model || reviewerModel,
      fastPath: Boolean(daemonRes?.fast_path),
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
    fastPath: Boolean(daemonRes?.fast_path),
    keys: daemonRes?.keys ?? [],
    reason: daemonRes?.reason || "",
    guidance: daemonRes?.guidance || "",
    reviewerCli: daemonRes?.reviewer_cli || reviewerCli,
    reviewerModel: daemonRes?.reviewer_model || reviewerModel,
    afterStatus: daemonRes?.after_status || "",
    addr,
    parent,
    labelName,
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

  try {
    const httpRes = await daemonHcSend(target, clean);
    if (httpRes?.ok) {
      if (httpRes.started === false) {
        try {
          await daemonHcKeys(target, ["enter"]);
          return { ok: true, started: false, recovered: true, status: httpRes.status ?? null };
        } catch {}
      }
      return { ok: true, started: httpRes.started ?? true, recovered: false, status: httpRes.status ?? null };
    }
  } catch {}

  const r = await hc(["send", "--json", target, clean]);
  if (r.code !== 0) {
    return { ok: false, error: parseHcError(r) };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {}

  if (parsed && parsed.started === false) {
    try {
      await hc(["keys", target, "enter"]);
      return { ok: true, started: false, recovered: true, status: parsed.status ?? null };
    } catch {}
  }
  return { ok: true, started: parsed?.started ?? true, recovered: false, status: parsed?.status ?? null };
}
