import { exec, home } from "herdr";
import { daemonExePath, ensureDaemonRunning } from "./herd-client.js";
import { baseName, isWindows, joinPath, shortPath, toNativePath, toSlash } from "./utils.js";

const ADMIN_BASE = "http://127.0.0.1:17502";
let daemonHttpDeadUntil = 0;

async function fetchWithTimeout(url, opts = {}, timeoutMs = 3000) {
  const controller = typeof AbortController === "function" && typeof setTimeout === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, controller ? { ...opts, signal: controller.signal } : opts);
  } finally {
    if (timer !== null && typeof clearTimeout === "function") clearTimeout(timer);
  }
}

async function fetchSessionsHTTP(path, opts, timeoutMs) {
  try {
    const res = await fetchWithTimeout(`${ADMIN_BASE}${path}`, opts, timeoutMs);
    if (res.ok) daemonHttpDeadUntil = 0;
    return res;
  } catch {
    const now = Date.now();
    if (now >= daemonHttpDeadUntil) {
      daemonHttpDeadUntil = now + 12000;
      ensureDaemonRunning().catch(() => {});
    }
    return null;
  }
}

export const AGENT_DEFS = [
  { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: false, color: "#d97757" },
  { key: "codex", name: "Codex", icon: "icons/codex.svg", tint: false, color: "#6366f1" },
  { key: "antigravity", name: "Antigravity", icon: "icons/antigravity.svg", tint: false, color: "#6366f1" },
  { key: "pi", name: "Pi", icon: "icons/pi.svg", tint: true, color: "#eab308" },
  { key: "opencode", name: "OpenCode", icon: "icons/opencode.svg", tint: true, color: "#0ea5e9" },
];

export function agentDef(key) {
  return AGENT_DEFS.find((a) => a.key === key) ?? AGENT_DEFS[0];
}

function shellQuote(arg) {
  const s = String(arg ?? "");
  if (/^[A-Za-z0-9_./:@=-]+$/.test(s)) return s;
  if (isWindows()) return `"${s.replace(/"/g, '\\"')}"`;
  return `'${s.replace(/'/g, "'\\''")}'`;
}

export function buildResumeArgv(session, { fork = false } = {}) {
  const id = session?.id ?? "";
  const fp = session?.file_path ?? "";
  switch (session?.agent) {
    case "claude":
      return fork ? ["claude", "--resume", id, "--fork-session"] : ["claude", "--resume", id];
    case "codex":
      return fork ? ["codex", "--no-daemon", "fork", id] : ["codex", "--no-daemon", "resume", id];
    case "antigravity":
      return ["agy", "--resume", id];
    case "pi":
      return fork ? ["pi", "--fork", fp || id] : ["pi", "--session", fp || id];
    case "opencode":
      return ["opencode", "--session", id];
    default:
      return [session?.agent || "claude", "--resume", id];
  }
}

export function supportsFork(agentKey) {
  return agentKey === "claude" || agentKey === "codex" || agentKey === "pi";
}

export function formatResumeCommand(session, { fork = false } = {}) {
  return buildResumeArgv(session, { fork }).map(shellQuote).join(" ");
}

// Portable Python3 scanner script used when querying remote Herdr machines (`on != null`)
// or as fallback if `plus-daemon` binary hasn't been compiled yet.
const REMOTE_PY_SCANNER = `
import glob, json, os, re, shutil, sqlite3, sys, time

mode = sys.argv[1]
home = os.path.expanduser("~")

def clean_prompt(raw):
    if not raw: return ""
    m = re.search(r"<USER_REQUEST>\\s*(.*?)\\s*</USER_REQUEST>", raw, re.S)
    if m: raw = m.group(1)
    raw = re.sub(r"<(?:environment_context|permissions instructions|system-reminder|user_information|ADDITIONAL_METADATA)[^>]*>.*?</(?:environment_context|permissions instructions|system-reminder|user_information|ADDITIONAL_METADATA)>", " ", raw, flags=re.S)
    lines = [l.strip() for l in raw.splitlines() if l.strip()][:3]
    s = " ".join(lines)
    return (s[:140] + "…") if len(s) > 140 else s

def proj_name(p):
    if not p: return ""
    s = p.replace("\\\\", "/").rstrip("/")
    return s.split("/")[-1] if "/" in s else s

if mode == "list":
    cwd_filter = sys.argv[2].replace("\\\\", "/").rstrip("/").lower() if len(sys.argv) > 2 else ""
    limit = int(sys.argv[3]) if len(sys.argv) > 3 else 200
    sessions = []
    counts = {k: 0 for k in ("claude", "codex", "antigravity", "pi", "opencode")}

    # 1. Claude
    c_proj = os.path.join(home, ".claude", "projects")
    if os.path.isdir(c_proj):
        files = []
        for root, _, fns in os.walk(c_proj):
            for fn in fns:
                if fn.endswith(".jsonl") and not fn.startswith("agent-"):
                    fp = os.path.join(root, fn)
                    try: files.append((os.path.getmtime(fp), fp, os.path.getsize(fp)))
                    except: pass
        files.sort(reverse=True)
        for mt, fp, sz in files[:200]:
            sid = os.path.basename(fp)[:-6]
            cwd, branch, model, title, preview, mc = "", "", "", "", "", 0
            try:
                with open(fp, "r", encoding="utf-8", errors="ignore") as f:
                    for i, line in enumerate(f):
                        if i < 60 or '"custom-title"' in line:
                            o = json.loads(line)
                            cwd = cwd or o.get("cwd", "")
                            branch = branch or o.get("gitBranch", "")
                            if o.get("type") == "custom-title": title = o.get("customTitle", "") or title
                            msg = o.get("message") or {}
                            if msg.get("role") in ("user", "assistant"): mc += 1
                            model = model or msg.get("model", "")
                            if o.get("type") == "user" and not o.get("isMeta") and not preview:
                                c = msg.get("content", "")
                                txt = c if isinstance(c, str) else " ".join(x.get("text","") for x in c if isinstance(x, dict) and x.get("type")=="text")
                                t = clean_prompt(txt)
                                if t and not t.startswith("<command-name>"): preview = t
                        elif '"type":"user"' in line or '"type":"assistant"' in line:
                            mc += 1
            except: continue
            if mc == 0 and not title: continue
            counts["claude"] += 1
            sessions.append({"id":sid,"agent":"claude","title":(title or preview or sid)[:72],"preview":preview,"cwd":cwd,"project":proj_name(cwd),"git_branch":branch,"model":model,"file_path":fp,"created_at":int(mt*1000),"updated_at":int(mt*1000),"message_count":mc,"size_bytes":sz})

    # 2. Codex
    x_root = os.path.join(home, ".codex")
    for sub, arch in (("sessions", False), ("archived_sessions", True)):
        sdir = os.path.join(x_root, sub)
        if not os.path.isdir(sdir): continue
        for root, _, fns in os.walk(sdir):
            for fn in fns:
                if not fn.endswith(".jsonl"): continue
                fp = os.path.join(root, fn)
                try: mt, sz = os.path.getmtime(fp), os.path.getsize(fp)
                except: continue
                sid = fn[:-6]
                m = re.search(r"([0-9a-fA-F-]{36})\\.jsonl$", fn)
                if m: sid = m.group(1)
                cwd, branch, model, preview, mc = "", "", "", "", 0
                try:
                    with open(fp, "r", encoding="utf-8", errors="ignore") as f:
                        for i, line in enumerate(f):
                            if i < 50:
                                o = json.loads(line)
                                p = o.get("payload") or {}
                                if o.get("type") == "session_meta":
                                    sid = p.get("id") or p.get("session_id") or sid
                                    cwd = p.get("cwd") or cwd
                                    branch = (p.get("git") or {}).get("branch") or branch
                                elif o.get("type") == "turn_context":
                                    model = model or p.get("model", "")
                                elif o.get("type") == "response_item" and p.get("type") == "message":
                                    if p.get("role") in ("user", "assistant"): mc += 1
                                    if p.get("role") == "user" and not preview:
                                        txts = [clean_prompt(c.get("text","")) for c in (p.get("content") or []) if c.get("text")]
                                        txts = [t for t in txts if t and not t.startswith("# AGENTS.md")]
                                        if txts: preview = txts[-1]
                            elif '"type":"message"' in line:
                                mc += 1
                except: continue
                counts["codex"] += 1
                sessions.append({"id":sid,"agent":"codex","title":(preview or sid)[:72],"preview":preview,"cwd":cwd,"project":proj_name(cwd),"git_branch":branch,"model":model,"file_path":fp,"created_at":int(mt*1000),"updated_at":int(mt*1000),"message_count":mc,"archived":arch,"size_bytes":sz})

    # 3. Antigravity
    for sub in ("antigravity-cli", "antigravity"):
        aroot = os.path.join(home, ".gemini", sub)
        bdir = os.path.join(aroot, "brain")
        if not os.path.isdir(bdir): continue
        hints = {}
        hp = os.path.join(aroot, "history.jsonl")
        if os.path.isfile(hp):
            try:
                with open(hp, "r", encoding="utf-8", errors="ignore") as f:
                    for line in f:
                        o = json.loads(line)
                        cid = o.get("conversationId")
                        if cid: hints[cid] = (o.get("workspace",""), o.get("display",""))
            except: pass
        for cid in os.listdir(bdir):
            tp = os.path.join(bdir, cid, ".system_generated", "logs", "transcript.jsonl")
            if not os.path.isfile(tp): continue
            mt, sz = os.path.getmtime(tp), os.path.getsize(tp)
            ws, disp = hints.get(cid, ("", ""))
            preview = clean_prompt(disp)
            counts["antigravity"] += 1
            sessions.append({"id":cid,"agent":"antigravity","title":(preview or cid)[:72],"preview":preview,"cwd":ws,"project":proj_name(ws),"file_path":tp,"created_at":int(mt*1000),"updated_at":int(mt*1000),"message_count":1,"size_bytes":sz})

    # 4. Pi
    pi_dir = os.path.join(home, ".pi", "agent", "sessions")
    if os.path.isdir(pi_dir):
        for root, _, fns in os.walk(pi_dir):
            for fn in fns:
                if not fn.endswith(".jsonl"): continue
                fp = os.path.join(root, fn)
                mt, sz = os.path.getmtime(fp), os.path.getsize(fp)
                sid, cwd, name, preview, mc = fn[:-6], "", "", "", 0
                try:
                    with open(fp, "r", encoding="utf-8", errors="ignore") as f:
                        for line in f:
                            o = json.loads(line)
                            if o.get("type") == "session": sid, cwd = o.get("id", sid), o.get("cwd", "")
                            elif o.get("type") == "session_info": name = o.get("name") or name
                            elif o.get("type") == "message":
                                m = o.get("message") or {}
                                if m.get("role") in ("user", "assistant"): mc += 1
                                if m.get("role") == "user" and not preview:
                                    c = m.get("content", "")
                                    preview = clean_prompt(c if isinstance(c, str) else "")
                except: continue
                counts["pi"] += 1
                sessions.append({"id":sid,"agent":"pi","title":(name or preview or sid)[:72],"preview":preview,"cwd":cwd,"project":proj_name(cwd),"file_path":fp,"created_at":int(mt*1000),"updated_at":int(mt*1000),"message_count":mc,"size_bytes":sz})

    # 5. OpenCode
    for oc_dir in [os.path.join(home, ".local", "share", "opencode"), os.path.join(os.environ.get("LOCALAPPDATA",""), "opencode")]:
        dbp = os.path.join(oc_dir, "opencode.db")
        if os.path.isfile(dbp):
            try:
                con = sqlite3.connect(f"file:{dbp}?mode=ro", uri=True, timeout=1.5)
                for r in con.execute("SELECT id, COALESCE(title,''), COALESCE(directory,''), COALESCE(time_updated,0) FROM session ORDER BY time_updated DESC LIMIT 100"):
                    counts["opencode"] += 1
                    sessions.append({"id":r[0],"agent":"opencode","title":(r[1] or r[0])[:72],"cwd":r[2],"project":proj_name(r[2]),"file_path":dbp,"created_at":int(r[3]),"updated_at":int(r[3]),"message_count":1})
            except: pass

    if cwd_filter:
        sessions = [s for s in sessions if s.get("cwd","").replace("\\\\","/").rstrip("/").lower().startswith(cwd_filter)]
    sessions.sort(key=lambda s: s.get("updated_at", 0), reverse=True)
    agents = [
        {"key":"claude","name":"Claude Code","binary":"claude","installed":bool(shutil.which("claude")),"count":counts["claude"]},
        {"key":"codex","name":"Codex","binary":"codex","installed":bool(shutil.which("codex")),"count":counts["codex"]},
        {"key":"antigravity","name":"Antigravity","binary":"agy","installed":bool(shutil.which("agy")),"count":counts["antigravity"]},
        {"key":"pi","name":"Pi","binary":"pi","installed":bool(shutil.which("pi")),"count":counts["pi"]},
        {"key":"opencode","name":"OpenCode","binary":"opencode","installed":bool(shutil.which("opencode")),"count":counts["opencode"]},
    ]
    print(json.dumps({"agents":agents,"sessions":sessions[:limit],"scanned":len(sessions),"took_ms":0}))
`;

export async function listAllSessions({
  cwd = "",
  agent = "",
  query = "",
  includeArchived = false,
  limit = 220,
  on = null,
  fresh = false,
} = {}) {
  if (!on) {
    if (Date.now() >= daemonHttpDeadUntil) {
      try {
        const qs = new URLSearchParams();
        if (cwd) qs.set("cwd", cwd);
        if (agent && agent !== "all") qs.set("agent", agent);
        if (query) qs.set("query", query);
        if (includeArchived) qs.set("include_archived", "1");
        if (fresh) qs.set("fresh", "1");
        qs.set("limit", String(limit));
        const res = await fetchSessionsHTTP(`/api/sessions/list?${qs}`, {}, 3500);
        if (res?.ok) return await res.json();
      } catch {}
    }

    // 2. Try compiled `plus-daemon sessions list` CLI (`< 25ms`)
    try {
      const args = ["sessions", "list", "--limit", String(limit)];
      if (cwd) args.push("--cwd", cwd);
      if (agent && agent !== "all") args.push("--agent", agent);
      if (query) args.push("--query", query);
      if (includeArchived) args.push("--include-archived");
      const r = await exec(daemonExePath(), args, { timeout: 8000 });
      if (r.code === 0 && r.stdout.trim()) {
        return JSON.parse(r.stdout.trim());
      }
    } catch {}
  }

  // 3. Remote Herdr Machine (`on != null`) or Python3 fallback
  for (const py of ["python3", "python"]) {
    try {
      const r = await exec(py, ["-c", REMOTE_PY_SCANNER, "list", cwd || "", String(limit)], {
        on,
        timeout: 12000,
      });
      if (r.code === 0 && r.stdout.trim()) {
        const parsed = JSON.parse(r.stdout.trim());
        let list = parsed.sessions ?? [];
        if (agent && agent !== "all") list = list.filter((s) => s.agent === agent);
        if (!includeArchived) list = list.filter((s) => !s.archived);
        if (query) {
          const q = query.toLowerCase();
          list = list.filter((s) =>
            `${s.title} ${s.preview || ""} ${s.project || ""} ${s.cwd || ""} ${s.id}`.toLowerCase().includes(q),
          );
        }
        parsed.sessions = list;
        return parsed;
      }
    } catch {}
  }

  return { agents: [], sessions: [], scanned: 0, took_ms: 0 };
}

export async function readSessionTranscript(session, { on = null, maxMessages = 120 } = {}) {
  if (!session) return { summary: null, turns: [] };
  const withSessionSummary = (detail) => ({ ...detail, summary: { ...detail.summary, ...session } });
  if (!on) {
    if (Date.now() >= daemonHttpDeadUntil) {
      try {
        const qs = new URLSearchParams({
          agent: session.agent,
          id: session.id,
          path: session.file_path || "",
          max_messages: String(maxMessages),
        });
        const res = await fetchSessionsHTTP(`/api/sessions/read?${qs}`, {}, 4000);
        if (res?.ok) return withSessionSummary(await res.json());
      } catch {}
    }

    try {
      const args = [
        "sessions",
        "read",
        "--agent",
        session.agent,
        "--id",
        session.id,
        "--max-messages",
        String(maxMessages),
      ];
      if (session.file_path) args.push("--path", session.file_path);
      const r = await exec(daemonExePath(), args, { timeout: 8000 });
      if (r.code === 0 && r.stdout.trim()) return withSessionSummary(JSON.parse(r.stdout.trim()));
    } catch {}
  }

  // Fallback minimal preview turn when reading remote without plus-daemon
  const turns = session.preview
    ? [{ role: "user", text: session.preview, timestamp: session.created_at }]
    : [];
  return { summary: session, turns };
}

export async function deleteSessionRecord(session, { on = null } = {}) {
  if (!session) return false;
  if (!on) {
    if (Date.now() >= daemonHttpDeadUntil) {
      const res = await fetchSessionsHTTP("/api/sessions/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent: session.agent, id: session.id, path: session.file_path || "" }),
      }, 5000);
      if (res?.ok) return true;
      if (res) {
        const parsed = await res.json().catch(() => null);
        if (parsed?.error) throw new Error(parsed.error);
      }
    }
    const args = ["sessions", "delete", "--agent", session.agent, "--id", session.id];
    if (session.file_path) args.push("--path", session.file_path);
    const r = await exec(daemonExePath(), args, { timeout: 8000 });
    if (r.code !== 0) {
      let msg = r.stderr || r.stdout;
      try { msg = JSON.parse(r.stdout).error || msg; } catch {}
      throw new Error(msg || "Delete failed");
    }
    return true;
  }
  if (session.file_path && (session.file_path.endsWith(".jsonl") || session.file_path.endsWith(".json"))) {
    const r = await exec("rm", ["-f", session.file_path], { on, timeout: 6000 });
    return r.code === 0;
  }
  throw new Error("Remote deletion requires plus-daemon or JSONL path");
}

export function formatSessionMarkdown(detail) {
  const s = detail?.summary ?? {};
  const turns = detail?.turns ?? [];
  const def = agentDef(s.agent);
  const lines = [
    `# ${s.title || s.id || "Session Transcript"}`,
    "",
    `- **Agent**: ${def.name} (\`${s.agent}\`)`,
    `- **Session ID**: \`${s.id}\``,
    ...(s.cwd ? [`- **Workspace**: \`${toSlash(s.cwd)}\``] : []),
    ...(s.git_branch ? [`- **Branch**: \`${s.git_branch}\``] : []),
    ...(s.model ? [`- **Model**: \`${s.model}\``] : []),
    `- **Updated**: ${s.updated_at ? new Date(s.updated_at).toLocaleString() : "-"}`,
    `- **Resume Command**: \`${formatResumeCommand(s)}\``,
    "",
    "---",
    "",
  ];
  for (const turn of turns) {
    const badge = turn.role === "user" ? "🧑 User" : "🤖 Assistant";
    const ts = turn.timestamp ? ` · _${new Date(turn.timestamp).toLocaleTimeString()}_` : "";
    lines.push(`### ${badge}${ts}`);
    lines.push("");
    if (turn.tools?.length) {
      lines.push(`> **Tools**: ${turn.tools.map((x) => `\`${x}\``).join(", ")}`);
      lines.push("");
    }
    if (turn.text) {
      lines.push(turn.text);
      lines.push("");
    }
  }
  return lines.join("\n");
}

export function buildCrossAgentHandoffPrompt(detail, maxChars = 6000) {
  const s = detail?.summary ?? {};
  const turns = detail?.turns ?? [];
  const def = agentDef(s.agent);
  const recent = turns.slice(-10);
  const chunks = [];
  for (const t of recent) {
    const who = t.role === "user" ? "User" : "Assistant";
    const body = (t.text || "").trim().slice(0, 900);
    if (body) chunks.push(`[${who}]: ${body}`);
  }
  let transcriptSnippet = chunks.join("\n\n");
  if (transcriptSnippet.length > maxChars) {
    transcriptSnippet = "…\n" + transcriptSnippet.slice(transcriptSnippet.length - maxChars);
  }
  return [
    `Continue the previous ${def.name} session (${s.id})${s.cwd ? ` in ${shortPath(s.cwd)}` : ""}.`,
    `Original topic: ${s.title || "Coding session"}`,
    "",
    "--- Context Handoff (Recent Turns) ---",
    transcriptSnippet || s.preview || "(No transcript text captured)",
    "--- End Context Handoff ---",
    "",
    "Please review the context above and wait for or proceed with my next instruction.",
  ].join("\n");
}

export function resolveExportDir() {
  const h = home();
  return h ? toNativePath(joinPath(h, ".herdr/exports")) : ".";
}

export function safeSlug(text) {
  return (
    baseName(String(text || "session"))
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, "-")
      .replace(/\s+/g, "-")
      .slice(0, 48)
      .replace(/^-+|-+$/g, "") || "session"
  );
}
