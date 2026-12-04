// Pure-JS Mermaid Diagram Parser & Vector SVG Renderer.
// Zero host/herdr imports so it runs identically in Herdr QuickJS and Node.js tests.
// Emits pure SVG 1.1 primitives (<rect>, <path>, <polygon>, <circle>, <ellipse>, <line>, <text>)
// with NO <foreignObject> or CSS-only styling so GPUI / resvg renders every diagram crisply.

const FONT_SANS = "'Segoe UI', 'Microsoft YaHei UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', 'Helvetica Neue', Arial, sans-serif";
const FONT_MONO = "'Cascadia Mono', 'JetBrains Mono', 'Consolas', 'Microsoft YaHei UI', monospace";

const BASIC_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  mdash: "—", ndash: "–", middot: "·", rarr: "→", larr: "←", harr: "↔",
  times: "×", plusmn: "±", le: "≤", ge: "≥", ne: "≠",
};

function decodeEntities(str) {
  if (!str || !String(str).includes("&")) return String(str ?? "");
  return String(str).replace(/&(?:#x([0-9a-fA-F]{1,6})|#(\d{1,7})|([A-Za-z][A-Za-z0-9]{1,12}));/g, (m, hex, dec, name) => {
    if (hex) {
      const cp = parseInt(hex, 16);
      if (cp > 0 && cp <= 0x10ffff) try { return String.fromCodePoint(cp); } catch { return m; }
      return m;
    }
    if (dec) {
      const cp = parseInt(dec, 10);
      if (cp > 0 && cp <= 0x10ffff) try { return String.fromCodePoint(cp); } catch { return m; }
      return m;
    }
    return BASIC_ENTITIES[name] ?? m;
  });
}

function escXml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function r1(n) {
  return Math.round(n * 10) / 10;
}

function measureTextPx(str, fontSize = 13) {
  let px = 0;
  for (const ch of String(str ?? "")) {
    const cp = ch.codePointAt(0) ?? 0;
    if (
      (cp >= 0x2e80 && cp <= 0x9fff) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      cp >= 0x1f300
    ) {
      px += fontSize * 1.04;
    } else if ("WM@%".includes(ch)) {
      px += fontSize * 0.82;
    } else if (cp >= 65 && cp <= 90) {
      px += fontSize * 0.68;
    } else if ("ilI1.,:;'!|· ".includes(ch)) {
      px += fontSize * 0.34;
    } else {
      px += fontSize * 0.57;
    }
  }
  return px;
}

function cleanLabelText(raw) {
  let s = String(raw ?? "").trim();
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    s = s.slice(1, -1);
  }
  s = s.replace(/\\n/g, "\n");
  s = s.replace(/<br\s*\/?>/gi, "\n");
  s = s.replace(/<\/?(?:b|strong|i|em|code|small|span|u|s|del|sub|sup)\b[^>]*>/gi, "");
  return decodeEntities(s);
}

function wrapLabelLines(rawLabel, maxPx = 240, fontSize = 13) {
  const cleaned = cleanLabelText(rawLabel);
  const rawLines = cleaned.split("\n").map((l) => l.trim()).filter((l, idx, arr) => l.length > 0 || arr.length === 1);
  const out = [];
  for (const line of rawLines) {
    if (!maxPx || measureTextPx(line, fontSize) <= maxPx) {
      out.push(line);
      continue;
    }
    // Wrap gracefully at spaces, middot, slash, or CJK boundaries
    let cur = "";
    const tokens = line.match(/[\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]|\s+|[^\s\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]+/g) ?? [line];
    for (const tok of tokens) {
      if (!cur) {
        cur = tok.trimStart();
        continue;
      }
      if (measureTextPx(cur + tok, fontSize) <= maxPx) {
        cur += tok;
      } else {
        out.push(cur.trimEnd());
        cur = tok.trimStart();
      }
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out.length ? out : [""];
}

function renderTextLines(lines, cx, cy, fontSize, fill, { anchor = "middle", weight = "500", family = FONT_SANS, lineMult = 1.38 } = {}) {
  const arr = Array.isArray(lines) ? lines : [String(lines ?? "")];
  const lh = fontSize * lineMult;
  const totalH = (arr.length - 1) * lh;
  const startY = cy - totalH / 2 + fontSize * 0.35;
  return arr
    .map((ln, idx) =>
      `<text x="${r1(cx)}" y="${r1(startY + idx * lh)}" text-anchor="${anchor}" font-family="${family}" font-size="${fontSize}" font-weight="${weight}" fill="${fill}">${escXml(ln)}</text>`,
    )
    .join("");
}

function arrowPolygon(x, y, dx, dy, size = 8, fill = "#59636e") {
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  const bx = x - ux * size;
  const by = y - uy * size;
  const half = size * 0.48;
  const p1 = `${r1(x)},${r1(y)}`;
  const p2 = `${r1(bx + px * half)},${r1(by + py * half)}`;
  const p3 = `${r1(bx - px * half)},${r1(by - py * half)}`;
  return `<polygon points="${p1} ${p2} ${p3}" fill="${fill}"/>`;
}

function openArrowPath(x, y, dx, dy, size = 9, stroke = "#59636e", strokeWidth = 1.6) {
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  const bx = x - ux * size;
  const by = y - uy * size;
  const half = size * 0.5;
  return `<path d="M ${r1(bx + px * half)} ${r1(by + py * half)} L ${r1(x)} ${r1(y)} L ${r1(bx - px * half)} ${r1(by - py * half)}" fill="none" stroke="${stroke}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

function hollowTrianglePolygon(x, y, dx, dy, size = 10, fill = "#ffffff", stroke = "#59636e") {
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  const bx = x - ux * size;
  const by = y - uy * size;
  const half = size * 0.55;
  const p1 = `${r1(x)},${r1(y)}`;
  const p2 = `${r1(bx + px * half)},${r1(by + py * half)}`;
  const p3 = `${r1(bx - px * half)},${r1(by - py * half)}`;
  return `<polygon points="${p1} ${p2} ${p3}" fill="${fill}" stroke="${stroke}" stroke-width="1.5" stroke-linejoin="round"/>`;
}

function diamondMarkerPolygon(x, y, dx, dy, size = 11, fill = "#59636e", stroke = "#59636e") {
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const px = -uy;
  const py = ux;
  const mx = x - ux * (size * 0.5);
  const my = y - uy * (size * 0.5);
  const bx = x - ux * size;
  const by = y - uy * size;
  const half = size * 0.36;
  const pts = [
    `${r1(x)},${r1(y)}`,
    `${r1(mx + px * half)},${r1(my + py * half)}`,
    `${r1(bx)},${r1(by)}`,
    `${r1(mx - px * half)},${r1(my - py * half)}`,
  ].join(" ");
  return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="1.4" stroke-linejoin="round"/>`;
}

function buildPalette(theme = {}) {
  const dark = Boolean(theme.dark);
  if (dark) {
    return {
      dark: true,
      bg: theme.surface || "#161b22",
      canvasBg: theme.surface || "#161b22",
      fg: theme.foreground || "#e6edf3",
      muted: theme.muted || "#9198a1",
      border: theme.border || "#3d444d",
      accent: theme.accent || "#4493f8",
      nodeFill: "#1c2432",
      nodeStroke: "#4493f8",
      decisionFill: "#2a2214",
      decisionStroke: "#d29922",
      dbFill: "#221b33",
      dbStroke: "#a371f7",
      roundFill: "#172623",
      roundStroke: "#3fb950",
      subgraphFill: "#1b2028",
      subgraphStroke: "#484f58",
      subgraphHeaderBg: "#222933",
      edgeStroke: "#8b949e",
      edgeLabelBg: "#161b22",
      edgeLabelBorder: "#3d444d",
      edgeLabelFg: "#e6edf3",
      noteFill: "#2b2412",
      noteStroke: "#d29922",
      frameFill: "#1b212a",
      frameStroke: "#484f58",
      frameTagFill: "#263040",
      gridStroke: "#2b323b",
      series: ["#4493f8", "#3fb950", "#a371f7", "#d29922", "#f85149", "#58a6ff", "#56d364", "#f0883e"],
    };
  }
  return {
    dark: false,
    bg: theme.surface || "#ffffff",
    canvasBg: theme.surface || "#ffffff",
    fg: theme.foreground || "#1f2328",
    muted: theme.muted || "#59636e",
    border: theme.border || "#d1d9e0",
    accent: theme.accent || "#0969da",
    nodeFill: "#f2f8ff",
    nodeStroke: "#0969da",
    decisionFill: "#fff8e6",
    decisionStroke: "#bf8700",
    dbFill: "#f5f0ff",
    dbStroke: "#8250df",
    roundFill: "#eefaf1",
    roundStroke: "#1a7f37",
    subgraphFill: "#f6f8fa",
    subgraphStroke: "#b8c2cc",
    subgraphHeaderBg: "#eaeef2",
    edgeStroke: "#59636e",
    edgeLabelBg: "#ffffff",
    edgeLabelBorder: "#d1d9e0",
    edgeLabelFg: "#1f2328",
    noteFill: "#fff8c5",
    noteStroke: "#d4a72c",
    frameFill: "#f6f8fa",
    frameStroke: "#afb8c1",
    frameTagFill: "#eaeef2",
    gridStroke: "#e4e9ee",
    series: ["#0969da", "#1a7f37", "#8250df", "#bf8700", "#cf222e", "#0550ae", "#0e8a16", "#bc4c00"],
  };
}

// =========================================================================
// Frontmatter & Directive Preprocessor
// =========================================================================

function preprocessMermaidSource(code) {
  let raw = String(code ?? "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  // Strip %%{init: ...}%% directives (single or multi-line)
  raw = raw.replace(/%%\{[\s\S]*?\}%%/g, "");

  const rawLines = raw.split("\n");
  let idx = 0;
  while (idx < rawLines.length && !rawLines[idx].trim()) idx++;

  const config = {};
  let title = "";

  // YAML frontmatter: --- ... ---
  if (idx < rawLines.length && rawLines[idx].trim() === "---") {
    let end = -1;
    for (let j = idx + 1; j < rawLines.length; j++) {
      if (rawLines[j].trim() === "---") { end = j; break; }
    }
    if (end > idx) {
      const fmLines = rawLines.slice(idx + 1, end);
      let section = "";
      for (const fl of fmLines) {
        const trimmed = fl.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const indent = fl.length - fl.trimStart().length;
        const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
        if (!kv) continue;
        const k = kv[1];
        const v = kv[2].trim().replace(/^["']|["']$/g, "");
        if (k === "title" && indent === 0 && v) {
          title = v;
        } else if (!v) {
          section = k;
        } else {
          const parsedVal = v === "true" ? true : v === "false" ? false : /^-?\d+(?:\.\d+)?$/.test(v) ? Number(v) : v;
          if (section && section !== "config") config[`${section}.${k}`] = parsedVal;
          else config[k] = parsedVal;
        }
      }
      idx = end + 1;
    }
  }

  const lines = [];
  for (let i = idx; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    // Strip %% comments outside quotes
    let stripped = "";
    let inQuote = null;
    for (let c = 0; c < rawLine.length; c++) {
      const ch = rawLine[c];
      if (inQuote) {
        if (ch === "\\" && c + 1 < rawLine.length) { stripped += ch + rawLine[c + 1]; c++; continue; }
        if (ch === inQuote) inQuote = null;
        stripped += ch;
      } else {
        if (ch === '"' || ch === "'") { inQuote = ch; stripped += ch; continue; }
        if (ch === "%" && rawLine[c + 1] === "%") break;
        stripped += ch;
      }
    }
    const trimmed = stripped.trim();
    if (!trimmed) continue;
    if (/^(?:accTitle|accDescr)\b/i.test(trimmed)) continue;
    lines.push({ text: trimmed, indent: rawLine.length - rawLine.trimStart().length, raw: stripped });
  }

  return { lines, config, title };
}

// =========================================================================
// 1. Flowchart / Graph Parser
// =========================================================================

function parseFlowchartNodeToken(rawToken) {
  let tok = String(rawToken ?? "").trim();
  if (!tok) return null;
  let className = null;
  const clsM = /^(.*):::([A-Za-z0-9_-]+)$/.exec(tok);
  if (clsM) {
    tok = clsM[1].trim();
    className = clsM[2];
  }

  const shapes = [
    [/^([A-Za-z0-9_.-]+)\s*\(\(\(([\s\S]+?)\)\)\)$/, "doublecircle"],
    [/^([A-Za-z0-9_.-]+)\s*\(\[([\s\S]+?)\]\)$/, "stadium"],
    [/^([A-Za-z0-9_.-]+)\s*\[\(([\s\S]+?)\)\]$/, "cylinder"],
    [/^([A-Za-z0-9_.-]+)\s*\(\(([\s\S]+?)\)\)$/, "circle"],
    [/^([A-Za-z0-9_.-]+)\s*\[\[([\s\S]+?)\]\]$/, "subroutine"],
    [/^([A-Za-z0-9_.-]+)\s*\{\{([\s\S]+?)\}\}$/, "hexagon"],
    [/^([A-Za-z0-9_.-]+)\s*\[\/([\s\S]+?)\/\]$/, "parallelogram"],
    [/^([A-Za-z0-9_.-]+)\s*\[\\([\s\S]+?)\\\]$/, "parallelogram_alt"],
    [/^([A-Za-z0-9_.-]+)\s*\[\/([\s\S]+?)\\\]$/, "trapezoid"],
    [/^([A-Za-z0-9_.-]+)\s*\[\\([\s\S]+?)\/\]$/, "trapezoid_alt"],
    [/^([A-Za-z0-9_.-]+)\s*\[([\s\S]+?)\]$/, "rect"],
    [/^([A-Za-z0-9_.-]+)\s*\(([\s\S]+?)\)$/, "round"],
    [/^([A-Za-z0-9_.-]+)\s*\{([\s\S]+?)\}$/, "diamond"],
    [/^([A-Za-z0-9_.-]+)\s*>([\s\S]+?)\]$/, "flag"],
  ];

  for (const [re, shape] of shapes) {
    const m = re.exec(tok);
    if (m) {
      const label = cleanLabelText(m[2]);
      return { id: m[1], label, shape, className };
    }
  }
  if (/^[A-Za-z0-9_.-]+$/.test(tok)) {
    return { id: tok, label: tok, shape: "rect", className };
  }
  return null;
}

// Match an arrow operator at position `pos` in a flowchart line (outside quotes/brackets)
function matchFlowchartArrowAt(line, pos) {
  const rest = line.slice(pos);
  // 1) Inline text arrows: -- text --> / -. text .-> / == text ==> / -- text --- / <-- text -->
  const inlineRules = [
    [/^(<--)\s+([^->|]+?)\s+(-->)/, "solid", "both"],
    [/^(--)\s+([^->|]+?)\s+(--+>|---+)/, "solid", null],
    [/^(-\.)\s+([^->|]+?)\s+(\.+->|\.-+)/, "dashed", null],
    [/^(==)\s+([^=>|]+?)\s+(==+>|===+)/, "thick", null],
  ];
  for (const [re, style, forcedDir] of inlineRules) {
    const m = re.exec(rest);
    if (m) {
      const dir = forcedDir ?? (m[3].endsWith(">") ? "forward" : "none");
      return { length: m[0].length, label: cleanLabelText(m[2]), style, dir };
    }
  }

  // 2) Standard / bidirectional / invisible arrows, optionally followed by |label|
  const opM = /^(<--+>|<-\.+->|<==+>|o--+o|x--+x|--+>|-\.+->|==+>|~~~+|---+|\.-+\.|===+|<--|<-+\.-|<==|--+o|--+x)(?:\s*\|([^|]*)\|)?/.exec(rest);
  if (!opM) return null;
  const op = opM[1];
  const label = opM[2] !== undefined ? cleanLabelText(opM[2]) : "";

  let style = "solid";
  if (op.startsWith("~")) style = "invisible";
  else if (op.includes(".")) style = "dashed";
  else if (op.includes("=")) style = "thick";

  let dir = "forward";
  if (style === "invisible") dir = "invisible";
  else if ((op.startsWith("<") && op.endsWith(">")) || (op.startsWith("o") && op.endsWith("o")) || (op.startsWith("x") && op.endsWith("x"))) {
    dir = "both";
  } else if (op.startsWith("<")) {
    dir = "reverse";
  } else if (op.endsWith(">") || op.endsWith("o") || op.endsWith("x")) {
    dir = "forward";
  } else {
    dir = "none";
  }

  return { length: opM[0].length, label, style, dir };
}

function splitFlowchartEdgeChain(line) {
  const segments = [];
  const conns = [];
  let inQuote = null;
  let sq = 0;
  let par = 0;
  let cur = 0;
  let segStart = 0;
  const n = line.length;

  let i = 0;
  while (i < n) {
    const ch = line[i];
    if (inQuote) {
      if (ch === "\\" && i + 1 < n) { i += 2; continue; }
      if (ch === inQuote) inQuote = null;
      i++;
      continue;
    }
    if (ch === '"') { inQuote = ch; i++; continue; }
    if (ch === "[") { sq++; i++; continue; }
    if (ch === "]") { sq = Math.max(0, sq - 1); i++; continue; }
    if (ch === "(") { par++; i++; continue; }
    if (ch === ")") { par = Math.max(0, par - 1); i++; continue; }
    if (ch === "{") { cur++; i++; continue; }
    if (ch === "}") { cur = Math.max(0, cur - 1); i++; continue; }

    if (sq === 0 && par === 0 && cur === 0) {
      if ("-<>=~ox".includes(ch)) {
        const beforeOk = i === 0 || /\s|[\])}]/.test(line[i - 1]);
        const arrow = beforeOk ? matchFlowchartArrowAt(line, i) : null;
        if (arrow) {
          const left = line.slice(segStart, i).trim();
          if (left) {
            segments.push(left);
            conns.push(arrow);
            i += arrow.length;
            segStart = i;
            continue;
          }
        }
      }
    }
    i++;
  }
  const tail = line.slice(segStart).trim();
  if (tail) segments.push(tail);
  return { segments, conns };
}

function splitAmpersandGroup(seg) {
  const out = [];
  let inQuote = null;
  let sq = 0, par = 0, cur = 0;
  let start = 0;
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    if (inQuote) {
      if (ch === "\\" && i + 1 < seg.length) { i++; continue; }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"') { inQuote = ch; continue; }
    if (ch === "[") sq++;
    else if (ch === "]") sq = Math.max(0, sq - 1);
    else if (ch === "(") par++;
    else if (ch === ")") par = Math.max(0, par - 1);
    else if (ch === "{") cur++;
    else if (ch === "}") cur = Math.max(0, cur - 1);
    else if (ch === "&" && sq === 0 && par === 0 && cur === 0) {
      const part = seg.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const tail = seg.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function parseInlineStyleSpec(spec) {
  const st = {};
  for (const part of String(spec ?? "").split(",")) {
    const idx = part.indexOf(":");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim().toLowerCase();
    const v = part.slice(idx + 1).trim();
    if (k === "fill" && v) st.fill = v;
    else if (k === "stroke" && v) st.stroke = v;
    else if (k === "color" && v) st.color = v;
    else if (k === "stroke-width" && v) st.strokeWidth = parseFloat(v) || undefined;
  }
  return st;
}

function parseFlowchart(lines, config, title) {
  const first = lines[0].text;
  const fm = /^(?:flowchart|graph)(?:\s+(TD|TB|BT|LR|RL))?\b/i.exec(first);
  if (!fm) return null;
  const direction = (fm[1] || "TD").toUpperCase();

  const nodes = new Map();
  const edges = [];
  const subgraphs = [];
  const sgStack = [];
  const classDefs = new Map();
  const nodeStyles = new Map();
  let groupSeq = 1;

  const currentSubgraphId = () => sgStack.length ? sgStack[sgStack.length - 1].id : null;

  const registerNode = (parsed) => {
    if (!parsed) return null;
    const sgId = currentSubgraphId();
    const existing = nodes.get(parsed.id);
    if (!existing) {
      nodes.set(parsed.id, {
        id: parsed.id,
        label: parsed.label,
        shape: parsed.shape,
        subgraph: sgId,
        className: parsed.className || null,
      });
    } else {
      if (parsed.label !== parsed.id) existing.label = parsed.label;
      if (parsed.shape !== "rect") existing.shape = parsed.shape;
      if (sgId && !existing.subgraph) existing.subgraph = sgId;
      if (parsed.className) existing.className = parsed.className;
    }
    return parsed.id;
  };

  for (let i = 1; i < lines.length; i++) {
    const rawLine = lines[i].text.replace(/;+$/, "").trim();
    if (!rawLine) continue;

    // Style & class directives
    const cdM = /^classDef\s+([A-Za-z0-9_-]+)\s+(.+)$/i.exec(rawLine);
    if (cdM) { classDefs.set(cdM[1], parseInlineStyleSpec(cdM[2])); continue; }
    const clsM = /^class\s+([A-Za-z0-9_.,\s-]+?)\s+([A-Za-z0-9_-]+)$/i.exec(rawLine);
    if (clsM) {
      for (const nid of clsM[1].split(",").map((s) => s.trim()).filter(Boolean)) {
        const nd = nodes.get(nid);
        if (nd) nd.className = clsM[2];
      }
      continue;
    }
    const stM = /^style\s+([A-Za-z0-9_.-]+)\s+(.+)$/i.exec(rawLine);
    if (stM) { nodeStyles.set(stM[1], parseInlineStyleSpec(stM[2])); continue; }
    if (/^(?:linkStyle|click|direction)\b/i.test(rawLine)) continue;

    // Subgraph open
    const sgM = /^subgraph\s+(?:([A-Za-z0-9_.-]+)\s*\[([\s\S]+?)\]|"([^"]+)"|([A-Za-z0-9_.-]+)(?:\s+(.+))?)$/i.exec(rawLine);
    if (sgM) {
      const id = sgM[1] || sgM[4] || `sg_${subgraphs.length}`;
      const label = cleanLabelText(sgM[2] || sgM[3] || sgM[5] || sgM[1] || sgM[4] || "Group");
      const sg = { id, label, parent: currentSubgraphId() };
      subgraphs.push(sg);
      sgStack.push(sg);
      continue;
    }
    if (/^end$/i.test(rawLine)) {
      sgStack.pop();
      continue;
    }

    const { segments, conns } = splitFlowchartEdgeChain(rawLine);
    if (conns.length > 0 && segments.length >= 2) {
      for (let pi = 0; pi < conns.length && pi + 1 < segments.length; pi++) {
        const leftIds = splitAmpersandGroup(segments[pi]).map((t) => registerNode(parseFlowchartNodeToken(t))).filter(Boolean);
        const rightIds = splitAmpersandGroup(segments[pi + 1]).map((t) => registerNode(parseFlowchartNodeToken(t))).filter(Boolean);
        const conn = conns[pi];
        const multiCount = leftIds.length * rightIds.length;
        const bundleId = multiCount > 1 && conn.label ? groupSeq++ : null;
        let bundleIdx = 0;
        const midIdx = Math.floor((multiCount - 1) / 2);
        for (const lid of leftIds) {
          for (const rid of rightIds) {
            const isRev = conn.dir === "reverse";
            edges.push({
              from: isRev ? rid : lid,
              to: isRev ? lid : rid,
              label: bundleId && bundleIdx !== midIdx ? "" : conn.label,
              rawLabel: conn.label,
              style: conn.style,
              dir: isRev ? "forward" : conn.dir,
              bundleId,
            });
            bundleIdx++;
          }
        }
      }
    } else {
      const solo = parseFlowchartNodeToken(rawLine);
      if (solo) registerNode(solo);
    }
  }

  if (!nodes.size) return null;

  // Apply custom classDef / style colors onto nodes
  for (const nd of nodes.values()) {
    const cls = nd.className ? classDefs.get(nd.className) : null;
    const direct = nodeStyles.get(nd.id);
    if (cls || direct) nd.customStyle = { ...(cls ?? {}), ...(direct ?? {}) };
  }

  return {
    kind: "flowchart",
    direction,
    title,
    config,
    nodes: [...nodes.values()],
    edges,
    subgraphs,
  };
}

// =========================================================================
// 2. XY Chart Parser (xychart-beta)
// =========================================================================

function parseArrayLiteral(str) {
  const items = [];
  const inner = String(str ?? "").trim().replace(/^\[|\]$/g, "");
  let cur = "";
  let inQuote = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inQuote) {
      if (ch === "\\" && i + 1 < inner.length) { cur += inner[i + 1]; i++; continue; }
      if (ch === inQuote) inQuote = null;
      else cur += ch;
    } else {
      if (ch === '"' || ch === "'") inQuote = ch;
      else if (ch === ",") {
        if (cur.trim()) items.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
  }
  if (cur.trim()) items.push(cur.trim());
  return items;
}

function parseXYChart(lines, config, fmTitle) {
  const first = lines[0].text;
  if (!/^xychart(?:-beta)?\b/i.test(first)) return null;
  const horizontal = /\bhorizontal\b/i.test(first);
  let title = fmTitle || "";
  let xTitle = "";
  let xCategories = [];
  let xRange = null;
  let yTitle = "";
  let yRange = null;
  const series = [];

  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i].text;
    const tm = /^title\s+(?:"([^"]+)"|'([^']+)'|(.+))$/i.exec(ln);
    if (tm) { title = decodeEntities((tm[1] ?? tm[2] ?? tm[3] ?? "").trim()); continue; }

    const xm = /^x-axis\s+(.*)$/i.exec(ln);
    if (xm) {
      let rest = xm[1].trim();
      const qTitle = /^(?:"([^"]+)"|'([^']+)')\s*(.*)$/.exec(rest);
      if (qTitle) {
        xTitle = decodeEntities(qTitle[1] ?? qTitle[2] ?? "");
        rest = qTitle[3].trim();
      }
      const arrM = /(\[[\s\S]+\])/.exec(rest);
      if (arrM) {
        xCategories = parseArrayLiteral(arrM[1]).map(decodeEntities);
      } else {
        const rangeM = /(-?\d+(?:\.\d+)?)\s*-->\s*(-?\d+(?:\.\d+)?)/.exec(rest);
        if (rangeM) xRange = [Number(rangeM[1]), Number(rangeM[2])];
      }
      continue;
    }

    const ym = /^y-axis\s+(.*)$/i.exec(ln);
    if (ym) {
      let rest = ym[1].trim();
      const qTitle = /^(?:"([^"]+)"|'([^']+)')\s*(.*)$/.exec(rest);
      if (qTitle) {
        yTitle = decodeEntities(qTitle[1] ?? qTitle[2] ?? "");
        rest = qTitle[3].trim();
      }
      const rangeM = /(-?\d+(?:\.\d+)?)\s*-->\s*(-?\d+(?:\.\d+)?)/.exec(rest);
      if (rangeM) yRange = [Number(rangeM[1]), Number(rangeM[2])];
      else if (!yTitle && rest) yTitle = decodeEntities(rest);
      continue;
    }

    const sm = /^(bar|line)\s+(?:"([^"]+)"\s+)?(\[[\s\S]+\])$/i.exec(ln);
    if (sm) {
      const vals = parseArrayLiteral(sm[3]).map((v) => Number(v)).filter((n) => Number.isFinite(n));
      if (vals.length) {
        series.push({ type: sm[1].toLowerCase(), name: sm[2] ? decodeEntities(sm[2]) : "", values: vals });
      }
    }
  }

  if (!series.length) return null;
  if (!xCategories.length && xRange) {
    const count = Math.max(...series.map((s) => s.values.length));
    const [lo, hi] = xRange;
    const step = count > 1 ? (hi - lo) / (count - 1) : 1;
    xCategories = Array.from({ length: count }, (_, idx) => String(Math.round((lo + idx * step) * 100) / 100));
  } else if (!xCategories.length) {
    const count = Math.max(...series.map((s) => s.values.length));
    xCategories = Array.from({ length: count }, (_, idx) => String(idx + 1));
  }

  return { kind: "xychart", horizontal, title, xTitle, xCategories, yTitle, yRange, series, config };
}

// =========================================================================
// 3. Sequence Diagram Parser
// =========================================================================

function parseSequence(lines, config, title) {
  if (!/^sequenceDiagram\b/i.test(lines[0].text)) return null;
  const participants = [];
  const seen = new Set();
  const ensurePart = (id, label = null, isActor = false) => {
    const cleanId = id.trim();
    if (!cleanId) return;
    if (!seen.has(cleanId)) {
      seen.add(cleanId);
      participants.push({ id: cleanId, label: label ? cleanLabelText(label) : cleanId, isActor });
    } else if (label) {
      const found = participants.find((p) => p.id === cleanId);
      if (found) { found.label = cleanLabelText(label); if (isActor) found.isActor = true; }
    }
  };

  let autonumber = false;
  let msgSeq = 0;
  const items = [];
  const frameStack = [];
  const frames = [];

  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i].text;
    if (/^autonumber\b/i.test(ln)) { autonumber = true; continue; }
    if (/^(?:activate|deactivate|box|create|destroy)\b/i.test(ln)) continue;

    const pm = /^(participant|actor)\s+([^\s]+)(?:\s+as\s+(.+))?$/i.exec(ln);
    if (pm) { ensurePart(pm[2], pm[3] || pm[2], pm[1].toLowerCase() === "actor"); continue; }

    const nm = /^Note\s+(over|left of|right of)\s+([^:]+):\s*(.*)$/i.exec(ln);
    if (nm) {
      const targets = nm[2].split(",").map((s) => s.trim()).filter(Boolean);
      for (const t of targets) ensurePart(t);
      items.push({ type: "note", pos: nm[1].toLowerCase(), targets, text: cleanLabelText(nm[3]) });
      continue;
    }

    const openFrameM = /^(alt|opt|loop|par|critical|break|rect)\b(.*)$/i.exec(ln);
    if (openFrameM) {
      const frame = {
        kind: openFrameM[1].toLowerCase(),
        label: cleanLabelText(openFrameM[2].trim()),
        startItem: items.length,
        endItem: items.length,
        dividers: [],
        depth: frameStack.length,
      };
      frameStack.push(frame);
      frames.push(frame);
      items.push({ type: "frame_header", frame });
      continue;
    }

    const divFrameM = /^(else|and|option)\b(.*)$/i.exec(ln);
    if (divFrameM && frameStack.length) {
      const top = frameStack[frameStack.length - 1];
      const divider = { kind: divFrameM[1].toLowerCase(), label: cleanLabelText(divFrameM[2].trim()), itemIdx: items.length };
      top.dividers.push(divider);
      items.push({ type: "frame_divider", frame: top, divider });
      continue;
    }

    if (/^end$/i.test(ln)) {
      const closed = frameStack.pop();
      if (closed) {
        closed.endItem = items.length;
        items.push({ type: "frame_end", frame: closed });
      }
      continue;
    }

    const mm = /^([^\s:-]+)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*([+-]?)([^\s:]+)\s*:\s*(.*)$/.exec(ln);
    if (mm) {
      ensurePart(mm[1]);
      ensurePart(mm[4]);
      msgSeq++;
      const op = mm[2];
      items.push({
        type: "msg",
        from: mm[1].trim(),
        to: mm[4].trim(),
        dashed: op.startsWith("--"),
        head: op.endsWith("x") ? "cross" : op.endsWith(">>") ? "filled" : op.endsWith(")") ? "async" : "open",
        label: cleanLabelText(mm[5]),
        num: autonumber ? msgSeq : null,
      });
    }
  }

  // Close any unclosed frames gracefully
  while (frameStack.length) {
    const f = frameStack.pop();
    f.endItem = items.length;
  }

  if (!participants.length) return null;
  return { kind: "sequence", title, config, participants, items, frames };
}

// =========================================================================
// 4. State Diagram Parser
// =========================================================================

function parseStateDiagram(lines, config, title) {
  if (!/^stateDiagram(?:-v2)?\b/i.test(lines[0].text)) return null;
  let direction = "TD";
  const states = new Map();
  const edges = [];
  const subgraphs = [];
  const sgStack = [];
  let starCount = 0;

  const ensureState = (id, label = null, shape = "round") => {
    const key = id.trim();
    const sgId = sgStack.length ? sgStack[sgStack.length - 1].id : null;
    if (!states.has(key)) {
      states.set(key, { id: key, label: label ?? key, shape, subgraph: sgId });
    } else {
      const st = states.get(key);
      if (label && st.label === st.id) st.label = label;
      else if (label && label !== key) st.label = `${st.label}\n${label}`;
      if (sgId && !st.subgraph) st.subgraph = sgId;
    }
    return key;
  };

  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i].text;
    const dirM = /^direction\s+(TD|TB|BT|LR|RL)$/i.exec(ln);
    if (dirM) { direction = dirM[1].toUpperCase(); continue; }
    if (/^note\b/i.test(ln)) continue;

    const compM = /^state\s+(?:"([^"]+)"\s+as\s+)?([A-Za-z0-9_.-]+)\s*\{$/i.exec(ln);
    if (compM) {
      const sg = { id: compM[2], label: cleanLabelText(compM[1] || compM[2]), parent: sgStack.at(-1)?.id ?? null };
      subgraphs.push(sg);
      sgStack.push(sg);
      continue;
    }
    if (ln === "}") { sgStack.pop(); continue; }

    const aliasM = /^state\s+"([^"]+)"\s+as\s+([A-Za-z0-9_.-]+)$/i.exec(ln);
    if (aliasM) { ensureState(aliasM[2], cleanLabelText(aliasM[1])); continue; }

    const em = /^(\[\*\]|[A-Za-z0-9_.-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_.-]+)(?:\s*:\s*(.+))?$/.exec(ln);
    if (em) {
      const fromId = em[1] === "[*]" ? `__start_${++starCount}` : em[1];
      const toId = em[2] === "[*]" ? `__end_${++starCount}` : em[2];
      if (em[1] === "[*]") ensureState(fromId, "", "state_start");
      else ensureState(fromId);
      if (em[2] === "[*]") ensureState(toId, "", "state_end");
      else ensureState(toId);
      edges.push({ from: fromId, to: toId, label: cleanLabelText(em[3] || ""), style: "solid", dir: "forward" });
      continue;
    }

    const dm = /^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(ln);
    if (dm) ensureState(dm[1], cleanLabelText(dm[2]));
  }

  if (!states.size) return null;
  return { kind: "state", direction, title, config, nodes: [...states.values()], edges, subgraphs };
}

// =========================================================================
// 5. Pie Chart Parser
// =========================================================================

function parsePieChart(lines, config, fmTitle) {
  const first = lines[0].text;
  if (!/^pie\b/i.test(first)) return null;
  const showData = /\bshowData\b/i.test(first);
  let title = fmTitle || first.replace(/^pie\s*(?:showData\s*)?(?:title\s*)?/i, "").trim();
  const items = [];
  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i].text;
    const tm = /^title\s+(.+)$/i.exec(ln);
    if (tm) { title = cleanLabelText(tm[1]); continue; }
    const sm = /^"([^"]+)"\s*:\s*([\d.]+)$/.exec(ln);
    if (sm) {
      const value = parseFloat(sm[2]);
      if (Number.isFinite(value) && value >= 0) items.push({ label: decodeEntities(sm[1]), value });
    }
  }
  if (!items.length) return null;
  const total = items.reduce((acc, it) => acc + it.value, 0) || 1;
  return {
    kind: "pie",
    title,
    showData,
    total,
    config,
    items: items.map((it) => ({ ...it, pct: (it.value / total) * 100 })),
  };
}

// =========================================================================
// 6. Class Diagram Parser
// =========================================================================

function parseClassDiagram(lines, config, title) {
  if (!/^classDiagram\b/i.test(lines[0].text)) return null;
  let direction = "TD";
  const classes = new Map();
  const relations = [];
  let active = null;
  const ensureClass = (name) => {
    const clean = name.replace(/~([^~]+)~/g, "<$1>").trim();
    if (!classes.has(clean)) classes.set(clean, { id: clean, name: clean, stereotype: "", fields: [], methods: [] });
    return classes.get(clean);
  };
  const pushMember = (cls, raw) => {
    const m = raw.trim();
    if (!m) return;
    if (/^<<[^>]+>>$/.test(m)) { cls.stereotype = m; return; }
    if (m.includes("(")) cls.methods.push(m);
    else cls.fields.push(m);
  };

  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i].text;
    if (active) {
      if (ln === "}") { active = null; continue; }
      pushMember(active, ln);
      continue;
    }
    const dirM = /^direction\s+(TD|TB|BT|LR|RL)$/i.exec(ln);
    if (dirM) { direction = dirM[1].toUpperCase(); continue; }
    const cm = /^class\s+([A-Za-z0-9_~<>-]+)(?:\s+"([^"]+)")?\s*(\{)?$/.exec(ln);
    if (cm) {
      const c = ensureClass(cm[1]);
      if (cm[2]) c.name = cleanLabelText(cm[2]);
      if (cm[3]) active = c;
      continue;
    }
    const stM = /^<<([^>]+)>>\s+([A-Za-z0-9_~<>-]+)$/.exec(ln);
    if (stM) { ensureClass(stM[2]).stereotype = `<<${stM[1]}>>`; continue; }

    const rm = /^([A-Za-z0-9_~-]+)(?:\s+"([^"]*)")?\s*(<\|--|--\|>|\*--|--\*|o--|--o|<--|-->|\.\.\|>|<\|\.\.|\.\.>|<\.\.|--|\.\.)\s*(?:"([^"]*)"\s+)?([A-Za-z0-9_~-]+)(?:\s*:\s*(.+))?$/.exec(ln);
    if (rm) {
      const a = ensureClass(rm[1]);
      const b = ensureClass(rm[5]);
      relations.push({ from: a.id, to: b.id, arrow: rm[3], label: cleanLabelText(rm[6] || ""), cardA: rm[2] || "", cardB: rm[4] || "" });
      continue;
    }
    const memM = /^([A-Za-z0-9_~-]+)\s*:\s*(.+)$/.exec(ln);
    if (memM) pushMember(ensureClass(memM[1]), memM[2]);
  }
  if (!classes.size) return null;
  return { kind: "class", direction, title, config, classes: [...classes.values()], relations };
}

// =========================================================================
// 7. ER Diagram Parser
// =========================================================================

function parseErDiagram(lines, config, title) {
  if (!/^erDiagram\b/i.test(lines[0].text)) return null;
  const entities = new Map();
  const relations = [];
  let active = null;
  const ensureEnt = (name) => {
    const clean = name.trim().replace(/^"|"$/g, "");
    if (!entities.has(clean)) entities.set(clean, { id: clean, name: clean, attrs: [] });
    return entities.get(clean);
  };

  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i].text;
    if (active) {
      if (ln === "}") { active = null; continue; }
      const am = /^(\S+)\s+(\S+)(?:\s+(PK|FK|UK))?(?:\s+"([^"]*)")?$/i.exec(ln);
      if (am) active.attrs.push({ type: am[1], name: am[2], key: (am[3] || "").toUpperCase(), comment: am[4] || "" });
      continue;
    }
    const openM = /^([A-Za-z0-9_-]+|"[^"]+")\s*\{$/.exec(ln);
    if (openM) { active = ensureEnt(openM[1]); continue; }

    const rm = /^([A-Za-z0-9_-]+|"[^"]+")\s+([|}o]{1,2}(?:--|\.\.)[|{o]{1,2})\s+([A-Za-z0-9_-]+|"[^"]+")\s*:\s*(.+)$/.exec(ln);
    if (rm) {
      const a = ensureEnt(rm[1]);
      const b = ensureEnt(rm[3]);
      relations.push({ from: a.id, to: b.id, rel: rm[2], dashed: rm[2].includes(".."), label: cleanLabelText(rm[4]) });
    }
  }
  if (!entities.size) return null;
  return { kind: "er", title, config, entities: [...entities.values()], relations };
}

// =========================================================================
// 8. Mindmap / Timeline / Gantt / GitGraph Parsers
// =========================================================================

function parseMindmap(lines, config, title) {
  if (!/^mindmap\b/i.test(lines[0].text)) return null;
  const stack = [];
  let root = null;
  const stripShape = (s) => {
    const patterns = [/^\(\((.+)\)\)$/, /^\((.+)\)$/, /^\[(.+)\]$/, /^\{\{(.+)\}\}$/, /^root\((.+)\)$/i, /^root\(\((.+)\)\)$/i];
    for (const re of patterns) {
      const m = re.exec(s);
      if (m) return cleanLabelText(m[1]);
    }
    return cleanLabelText(s.replace(/^[A-Za-z0-9_-]+\s*(?=[\[(])/, "").replace(/^[\[(]|[\])]$/g, ""));
  };
  for (let i = 1; i < lines.length; i++) {
    const { text, indent } = lines[i];
    if (/^::icon\(/i.test(text)) continue;
    const node = { label: stripShape(text), indent, children: [] };
    if (!root) {
      root = node;
      stack.push(node);
    } else {
      while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
      stack[stack.length - 1].children.push(node);
      stack.push(node);
    }
  }
  if (!root) return null;
  return { kind: "mindmap", title, config, root };
}

function parseTimeline(lines, config, fmTitle) {
  if (!/^timeline\b/i.test(lines[0].text)) return null;
  let title = fmTitle || "";
  let section = "";
  const periods = [];
  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i].text;
    const tm = /^title\s+(.+)$/i.exec(ln);
    if (tm) { title = cleanLabelText(tm[1]); continue; }
    const sm = /^section\s+(.+)$/i.exec(ln);
    if (sm) { section = cleanLabelText(sm[1]); continue; }
    if (ln.startsWith(":") && periods.length) {
      periods[periods.length - 1].events.push(cleanLabelText(ln.slice(1)));
      continue;
    }
    const parts = ln.split(":").map((p) => cleanLabelText(p)).filter(Boolean);
    if (parts.length) {
      periods.push({ period: parts[0], section, events: parts.slice(1) });
    }
  }
  if (!periods.length) return null;
  return { kind: "timeline", title, config, periods };
}

function parseGantt(lines, config, fmTitle) {
  if (!/^gantt\b/i.test(lines[0].text)) return null;
  let title = fmTitle || "";
  let section = "Tasks";
  const tasks = [];
  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i].text;
    if (/^(?:dateFormat|axisFormat|excludes|includes|todayMarker|tickInterval|weekday)\b/i.test(ln)) continue;
    const tm = /^title\s+(.+)$/i.exec(ln);
    if (tm) { title = cleanLabelText(tm[1]); continue; }
    const sm = /^section\s+(.+)$/i.exec(ln);
    if (sm) { section = cleanLabelText(sm[1]); continue; }
    const colon = ln.indexOf(":");
    if (colon > 0) {
      const label = cleanLabelText(ln.slice(0, colon));
      const meta = ln.slice(colon + 1).split(",").map((s) => s.trim()).filter(Boolean);
      const tags = new Set();
      let id = "";
      let after = "";
      let durDays = 3;
      let startDate = null;
      for (const tok of meta) {
        if (/^(?:done|active|crit|milestone)$/i.test(tok)) tags.add(tok.toLowerCase());
        else if (/^after\s+/i.test(tok)) after = tok.replace(/^after\s+/i, "").trim().split(/\s+/)[0];
        else if (/^\d{4}-\d{2}-\d{2}/.test(tok)) startDate = tok;
        else if (/^(\d+)(d|w|h)$/i.test(tok)) {
          const dm = /^(\d+)(d|w|h)$/i.exec(tok);
          durDays = dm[2].toLowerCase() === "w" ? Number(dm[1]) * 7 : dm[2].toLowerCase() === "h" ? Math.max(0.5, Number(dm[1]) / 24) : Number(dm[1]);
        } else if (!id && /^[A-Za-z0-9_-]+$/.test(tok)) {
          id = tok;
        }
      }
      tasks.push({ label, section, id, after, startDate, durDays, tags });
    }
  }
  if (!tasks.length) return null;
  return { kind: "gantt", title, config, tasks };
}

function parseGitGraph(lines, config, title) {
  if (!/^gitGraph\b/i.test(lines[0].text)) return null;
  const branches = ["main"];
  let current = "main";
  const commits = [];
  for (let i = 1; i < lines.length; i++) {
    const ln = lines[i].text;
    const brM = /^branch\s+([^\s]+)/i.exec(ln);
    if (brM) {
      const name = brM[1].replace(/^"|"$/g, "");
      if (!branches.includes(name)) branches.push(name);
      current = name;
      continue;
    }
    const coM = /^(?:checkout|switch)\s+([^\s]+)/i.exec(ln);
    if (coM) {
      const name = coM[1].replace(/^"|"$/g, "");
      if (!branches.includes(name)) branches.push(name);
      current = name;
      continue;
    }
    const mgM = /^merge\s+([^\s]+)/i.exec(ln);
    if (mgM) {
      const from = mgM[1].replace(/^"|"$/g, "");
      const idM = /\bid\s*:\s*"([^"]+)"/i.exec(ln);
      const tagM = /\btag\s*:\s*"([^"]+)"/i.exec(ln);
      commits.push({ branch: current, mergeFrom: from, id: idM?.[1] || `merge ${from}`, tag: tagM?.[1] || "", type: "merge" });
      continue;
    }
    if (/^(?:commit|cherry-pick)\b/i.test(ln)) {
      const idM = /\bid\s*:\s*"([^"]+)"/i.exec(ln);
      const tagM = /\btag\s*:\s*"([^"]+)"/i.exec(ln);
      const typeM = /\btype\s*:\s*(NORMAL|REVERSE|HIGHLIGHT)/i.exec(ln);
      commits.push({ branch: current, id: idM?.[1] || "", tag: tagM?.[1] || "", type: (typeM?.[1] || "NORMAL").toLowerCase() });
    }
  }
  if (!commits.length) return null;
  return { kind: "gitGraph", title, config, branches, commits };
}

export function parseMermaidDiagram(code) {
  const { lines, config, title } = preprocessMermaidSource(code);
  if (!lines.length) return null;
  return (
    parseFlowchart(lines, config, title) ||
    parseXYChart(lines, config, title) ||
    parseSequence(lines, config, title) ||
    parseStateDiagram(lines, config, title) ||
    parsePieChart(lines, config, title) ||
    parseClassDiagram(lines, config, title) ||
    parseErDiagram(lines, config, title) ||
    parseMindmap(lines, config, title) ||
    parseTimeline(lines, config, title) ||
    parseGantt(lines, config, title) ||
    parseGitGraph(lines, config, title) ||
    null
  );
}

// =========================================================================
// Layered Graph Layout Engine (Flowchart / State / Class / ER)
// =========================================================================

function layoutLayeredGraph(nodes, edges, subgraphs, direction, { rankGapBase = 64, crossGap = 28 } = {}) {
  const horizontal = direction === "LR" || direction === "RL";
  const reversed = direction === "RL" || direction === "BT";
  const nodeIds = nodes.map((n) => n.id);
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const declOrder = new Map(nodeIds.map((id, i) => [id, i]));

  // Build adjacency for DFS cycle breaking
  const outAdj = new Map(nodeIds.map((id) => [id, []]));
  const inCount = new Map(nodeIds.map((id) => [id, 0]));
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    if (e.from === e.to || !nodeMap.has(e.from) || !nodeMap.has(e.to)) continue;
    outAdj.get(e.from).push({ to: e.to, ei });
    inCount.set(e.to, (inCount.get(e.to) ?? 0) + 1);
  }

  // DFS to mark back-edges (so rank assignment is guaranteed acyclic)
  const color = new Map(); // 0=unvisited, 1=visiting, 2=done
  const backEdges = new Set();
  const dfs = (u) => {
    color.set(u, 1);
    for (const { to, ei } of outAdj.get(u) ?? []) {
      const c = color.get(to) ?? 0;
      if (c === 1) backEdges.add(ei);
      else if (c === 0) dfs(to);
    }
    color.set(u, 2);
  };
  // Visit true sources first, then remaining nodes in declaration order
  for (const id of nodeIds) if ((inCount.get(id) ?? 0) === 0 && !color.get(id)) dfs(id);
  for (const id of nodeIds) if (!color.get(id)) dfs(id);

  // Longest-path rank assignment on DAG edges
  const dagOut = new Map(nodeIds.map((id) => [id, []]));
  const dagIn = new Map(nodeIds.map((id) => [id, []]));
  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    if (e.from === e.to || !nodeMap.has(e.from) || !nodeMap.has(e.to) || backEdges.has(ei)) continue;
    dagOut.get(e.from).push(e.to);
    dagIn.get(e.to).push(e.from);
  }

  const rank = new Map(nodeIds.map((id) => [id, 0]));
  for (let iter = 0; iter < nodeIds.length; iter++) {
    let changed = false;
    for (const u of nodeIds) {
      const ru = rank.get(u);
      for (const v of dagOut.get(u)) {
        if (rank.get(v) < ru + 1) {
          rank.set(v, ru + 1);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }

  // Pull isolated source nodes closer to their children so roots don't strand on rank 0 unnecessarily
  for (const u of nodeIds) {
    if (dagIn.get(u).length === 0 && dagOut.get(u).length > 0) {
      const minChild = Math.min(...dagOut.get(u).map((v) => rank.get(v)));
      if (minChild > 1) rank.set(u, minChild - 1);
    }
  }

  let maxRank = Math.max(0, ...rank.values());
  if (reversed) {
    for (const id of nodeIds) rank.set(id, maxRank - rank.get(id));
  }

  // Group into layers
  const layers = Array.from({ length: maxRank + 1 }, () => []);
  for (const id of nodeIds) layers[rank.get(id)].push(id);

  // Subgraph ordering helper: keep members of same subgraph contiguous within a layer
  const sgOrder = new Map(subgraphs.map((s, i) => [s.id, i + 1]));
  const sortLayer = (layer, scoreFn) => {
    const sgScores = new Map();
    for (const id of layer) {
      const sg = nodeMap.get(id).subgraph || "";
      if (!sgScores.has(sg)) sgScores.set(sg, []);
      sgScores.get(sg).push(scoreFn(id));
    }
    const sgAvg = new Map();
    for (const [sg, arr] of sgScores.entries()) {
      sgAvg.set(sg, arr.reduce((a, b) => a + b, 0) / arr.length);
    }
    layer.sort((a, b) => {
      const sa = nodeMap.get(a).subgraph || "";
      const sb = nodeMap.get(b).subgraph || "";
      if (sa !== sb) {
        const diff = (sgAvg.get(sa) ?? 0) - (sgAvg.get(sb) ?? 0);
        if (Math.abs(diff) > 0.05) return diff;
        return (sgOrder.get(sa) ?? 999) - (sgOrder.get(sb) ?? 999);
      }
      const d = scoreFn(a) - scoreFn(b);
      if (Math.abs(d) > 0.05) return d;
      return declOrder.get(a) - declOrder.get(b);
    });
  };

  // Barycenter sweeps to reduce crossings
  const posInLayer = new Map();
  const refreshPos = () => {
    for (const layer of layers) layer.forEach((id, idx) => posInLayer.set(id, idx));
  };
  refreshPos();

  for (let sweep = 0; sweep < 4; sweep++) {
    for (let r = 1; r < layers.length; r++) {
      sortLayer(layers[r], (id) => {
        const preds = dagIn.get(id);
        if (!preds.length) return posInLayer.get(id) ?? 0;
        return preds.reduce((acc, p) => acc + (posInLayer.get(p) ?? 0), 0) / preds.length;
      });
      refreshPos();
    }
    for (let r = layers.length - 2; r >= 0; r--) {
      sortLayer(layers[r], (id) => {
        const succs = dagOut.get(id);
        if (!succs.length) return posInLayer.get(id) ?? 0;
        return succs.reduce((acc, s) => acc + (posInLayer.get(s) ?? 0), 0) / succs.length;
      });
      refreshPos();
    }
  }

  // Compute rank-to-rank gap taking edge labels into account!
  const rankGaps = Array(Math.max(0, layers.length - 1)).fill(rankGapBase);
  for (const e of edges) {
    if (e.style === "invisible" || !nodeMap.has(e.from) || !nodeMap.has(e.to)) continue;
    const ra = rank.get(e.from);
    const rb = rank.get(e.to);
    if (Math.abs(rb - ra) === 1 && e.label) {
      const gapIdx = Math.min(ra, rb);
      const labelLines = wrapLabelLines(e.label, 180, 11.5);
      const lw = Math.max(...labelLines.map((l) => measureTextPx(l, 11.5))) + 24;
      const lh = labelLines.length * 15 + 14;
      const needed = horizontal ? Math.max(rankGapBase, lw + 42) : Math.max(rankGapBase, lh + 34);
      if (needed > rankGaps[gapIdx]) rankGaps[gapIdx] = needed;
    }
    // Add extra gap when crossing subgraph boundary (accounts for subgraph padding + title bar!)
    if (Math.abs(rb - ra) === 1 && nodeMap.get(e.from).subgraph !== nodeMap.get(e.to).subgraph) {
      const gapIdx = Math.min(ra, rb);
      const entersSubgraphTop = !horizontal && nodeMap.get(e.to).subgraph && nodeMap.get(e.from).subgraph !== nodeMap.get(e.to).subgraph;
      const extra = entersSubgraphTop ? 44 : 26;
      rankGaps[gapIdx] = Math.max(rankGaps[gapIdx] + (e.label ? 24 : 0), (horizontal ? 84 : 76) + extra);
    }
  }

  // Compute primary-axis sizes per layer
  const layerPrimarySize = layers.map((layer) =>
    Math.max(40, ...layer.map((id) => (horizontal ? nodeMap.get(id).w : nodeMap.get(id).h))),
  );

  // Assign primary-axis centers
  const layerCenter = [];
  let cursor = 0;
  for (let r = 0; r < layers.length; r++) {
    layerCenter.push(cursor + layerPrimarySize[r] / 2);
    cursor += layerPrimarySize[r] + (rankGaps[r] ?? 0);
  }

  // Assign cross-axis positions per layer (with extra breathing space between different subgraphs)
  const layerCrossTotals = layers.map((layer) => {
    let total = 0;
    let prevSg = null;
    for (let i = 0; i < layer.length; i++) {
      const nd = nodeMap.get(layer[i]);
      const sz = horizontal ? nd.h : nd.w;
      if (i > 0) total += crossGap + (nd.subgraph !== prevSg ? 20 : 0);
      total += sz;
      prevSg = nd.subgraph;
    }
    return total;
  });
  const maxCross = Math.max(100, ...layerCrossTotals);

  const coords = new Map(); // id -> { cx, cy, w, h }
  for (let r = 0; r < layers.length; r++) {
    const layer = layers[r];
    let cPos = (maxCross - layerCrossTotals[r]) / 2;
    let prevSg = null;
    for (let i = 0; i < layer.length; i++) {
      const id = layer[i];
      const nd = nodeMap.get(id);
      const sz = horizontal ? nd.h : nd.w;
      if (i > 0) cPos += crossGap + (nd.subgraph !== prevSg ? 20 : 0);
      const center = cPos + sz / 2;
      coords.set(id, horizontal
        ? { cx: layerCenter[r], cy: center, w: nd.w, h: nd.h }
        : { cx: center, cy: layerCenter[r], w: nd.w, h: nd.h });
      cPos += sz;
      prevSg = nd.subgraph;
    }
  }

  // Gentle cross-axis alignment pass (forward + backward sweeps so single-node chains align cleanly)
  const alignLayer = (r) => {
    const layer = layers[r];
    if (layer.length >= 4) return;
    const targets = layer.map((id) => {
      const nbrs = [...dagIn.get(id), ...dagOut.get(id)].filter((x) => coords.has(x));
      if (!nbrs.length) return horizontal ? coords.get(id).cy : coords.get(id).cx;
      return nbrs.reduce((acc, x) => acc + (horizontal ? coords.get(x).cy : coords.get(x).cx), 0) / nbrs.length;
    });
    let prevEnd = -Infinity;
    let prevSg = null;
    for (let i = 0; i < layer.length; i++) {
      const id = layer[i];
      const c = coords.get(id);
      const nd = nodeMap.get(id);
      const half = (horizontal ? c.h : c.w) / 2;
      const minCenter = i === 0 ? targets[i] : Math.max(targets[i], prevEnd + crossGap + (nd.subgraph !== prevSg ? 20 : 0) + half);
      if (horizontal) c.cy = minCenter;
      else c.cx = minCenter;
      prevEnd = minCenter + half;
      prevSg = nd.subgraph;
    }
  };
  for (let pass = 0; pass < 3; pass++) {
    for (let r = 0; r < layers.length; r++) alignLayer(r);
    for (let r = layers.length - 1; r >= 0; r--) alignLayer(r);
  }

  // Compute subgraph bounding boxes (inner to outer)
  const sgBoxes = new Map();
  const sgChildren = new Map(subgraphs.map((s) => [s.id, []]));
  for (const s of subgraphs) {
    if (s.parent && sgChildren.has(s.parent)) sgChildren.get(s.parent).push(s.id);
  }
  const computeSgBox = (sgId) => {
    if (sgBoxes.has(sgId)) return sgBoxes.get(sgId);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const nd of nodes) {
      if (nd.subgraph === sgId) {
        const c = coords.get(nd.id);
        minX = Math.min(minX, c.cx - c.w / 2);
        minY = Math.min(minY, c.cy - c.h / 2);
        maxX = Math.max(maxX, c.cx + c.w / 2);
        maxY = Math.max(maxY, c.cy + c.h / 2);
      }
    }
    for (const childId of sgChildren.get(sgId) ?? []) {
      const cb = computeSgBox(childId);
      if (cb) {
        minX = Math.min(minX, cb.x);
        minY = Math.min(minY, cb.y);
        maxX = Math.max(maxX, cb.x + cb.w);
        maxY = Math.max(maxY, cb.y + cb.h);
      }
    }
    if (!Number.isFinite(minX)) return null;
    const sgObj = subgraphs.find((s) => s.id === sgId);
    const titleW = measureTextPx(sgObj?.label || "", 12) + 36;
    const padX = 18;
    const padTop = 34;
    const padBottom = 16;
    const rawW = (maxX - minX) + padX * 2;
    const finalW = Math.max(rawW, titleW);
    const extraW = (finalW - rawW) / 2;
    const box = {
      id: sgId,
      label: sgObj?.label || sgId,
      x: minX - padX - extraW,
      y: minY - padTop,
      w: finalW,
      h: (maxY - minY) + padTop + padBottom,
    };
    sgBoxes.set(sgId, box);
    return box;
  };
  for (const s of subgraphs) computeSgBox(s.id);

  return { coords, rank, sgBoxes, horizontal };
}

// =========================================================================
// SVG Renderers per Diagram Kind
// =========================================================================

function drawFlowNodeSvg(nd, c, pal) {
  const x = c.cx - c.w / 2;
  const y = c.cy - c.h / 2;
  const custom = nd.customStyle ?? {};
  const isDec = nd.shape === "diamond" || nd.shape === "hexagon";
  const isDb = nd.shape === "cylinder";
  const isRound = nd.shape === "round" || nd.shape === "stadium" || nd.shape === "circle" || nd.shape === "doublecircle";

  let fill = custom.fill || (isDec ? pal.decisionFill : isDb ? pal.dbFill : isRound ? pal.roundFill : pal.nodeFill);
  let stroke = custom.stroke || (isDec ? pal.decisionStroke : isDb ? pal.dbStroke : isRound ? pal.roundStroke : pal.nodeStroke);
  let textColor = custom.color || pal.fg;
  const sw = custom.strokeWidth || 1.5;

  if (nd.shape === "state_start") {
    return `<circle cx="${r1(c.cx)}" cy="${r1(c.cy)}" r="10" fill="${pal.accent}"/>`;
  }
  if (nd.shape === "state_end") {
    return `<circle cx="${r1(c.cx)}" cy="${r1(c.cy)}" r="12" fill="none" stroke="${pal.accent}" stroke-width="2"/><circle cx="${r1(c.cx)}" cy="${r1(c.cy)}" r="7" fill="${pal.accent}"/>`;
  }

  let shapeSvg = "";
  let textCy = c.cy;

  if (nd.shape === "diamond") {
    const pts = `${r1(c.cx)},${r1(y)} ${r1(x + c.w)},${r1(c.cy)} ${r1(c.cx)},${r1(y + c.h)} ${r1(x)},${r1(c.cy)}`;
    shapeSvg = `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  } else if (nd.shape === "hexagon") {
    const inset = 14;
    const pts = [
      `${r1(x + inset)},${r1(y)}`,
      `${r1(x + c.w - inset)},${r1(y)}`,
      `${r1(x + c.w)},${r1(c.cy)}`,
      `${r1(x + c.w - inset)},${r1(y + c.h)}`,
      `${r1(x + inset)},${r1(y + c.h)}`,
      `${r1(x)},${r1(c.cy)}`,
    ].join(" ");
    shapeSvg = `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  } else if (nd.shape === "cylinder") {
    const ry = 9;
    const rx = c.w / 2;
    const bodyTop = y + ry;
    const bodyBot = y + c.h - ry;
    const pathD = `M ${r1(x)} ${r1(bodyTop)} L ${r1(x)} ${r1(bodyBot)} A ${r1(rx)} ${ry} 0 0 0 ${r1(x + c.w)} ${r1(bodyBot)} L ${r1(x + c.w)} ${r1(bodyTop)} Z`;
    shapeSvg =
      `<path d="${pathD}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>` +
      `<ellipse cx="${r1(c.cx)}" cy="${r1(bodyTop)}" rx="${r1(rx)}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
    textCy = c.cy + 4;
  } else if (nd.shape === "circle" || nd.shape === "doublecircle") {
    const rad = Math.min(c.w, c.h) / 2;
    shapeSvg = `<circle cx="${r1(c.cx)}" cy="${r1(c.cy)}" r="${r1(rad)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
    if (nd.shape === "doublecircle") {
      shapeSvg += `<circle cx="${r1(c.cx)}" cy="${r1(c.cy)}" r="${r1(Math.max(4, rad - 4))}" fill="none" stroke="${stroke}" stroke-width="1.2"/>`;
    }
  } else if (nd.shape === "stadium") {
    shapeSvg = `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(c.w)}" height="${r1(c.h)}" rx="${r1(c.h / 2)}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
  } else if (nd.shape === "subroutine") {
    shapeSvg =
      `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(c.w)}" height="${r1(c.h)}" rx="5" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>` +
      `<line x1="${r1(x + 9)}" y1="${r1(y)}" x2="${r1(x + 9)}" y2="${r1(y + c.h)}" stroke="${stroke}" stroke-width="1.2"/>` +
      `<line x1="${r1(x + c.w - 9)}" y1="${r1(y)}" x2="${r1(x + c.w - 9)}" y2="${r1(y + c.h)}" stroke="${stroke}" stroke-width="1.2"/>`;
  } else if (nd.shape === "parallelogram" || nd.shape === "parallelogram_alt") {
    const skew = nd.shape === "parallelogram" ? 12 : -12;
    const pts = `${r1(x + Math.max(0, skew))},${r1(y)} ${r1(x + c.w + Math.min(0, skew))},${r1(y)} ${r1(x + c.w - Math.max(0, skew))},${r1(y + c.h)} ${r1(x - Math.min(0, skew))},${r1(y + c.h)}`;
    shapeSvg = `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>`;
  } else {
    const rx = nd.shape === "round" ? 12 : 7;
    shapeSvg = `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(c.w)}" height="${r1(c.h)}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
  }

  return shapeSvg + renderTextLines(nd.lines, c.cx, textCy, 12.5, textColor, { weight: "500" });
}

function renderFlowchartSvg(parsed, pal) {
  const wrapW = Number(parsed.config?.["flowchart.wrappingWidth"]) || (parsed.direction === "LR" || parsed.direction === "RL" ? 210 : 250);
  const measuredNodes = parsed.nodes.map((nd) => {
    if (nd.shape === "state_start" || nd.shape === "state_end") {
      return { ...nd, lines: [""], w: 26, h: 26 };
    }
    const lines = wrapLabelLines(nd.label, wrapW, 12.5);
    const maxLineW = Math.max(36, ...lines.map((l) => measureTextPx(l, 12.5)));
    const textH = lines.length * 17.5;
    let w = maxLineW + 30;
    let h = textH + 22;
    if (nd.shape === "diamond") {
      w = Math.max(w * 1.28, maxLineW + 52);
      h = Math.max(h * 1.32, textH + 40);
    } else if (nd.shape === "cylinder") {
      h += 18;
      w += 10;
    } else if (nd.shape === "hexagon") {
      w += 22;
    } else if (nd.shape === "circle" || nd.shape === "doublecircle") {
      const d = Math.max(46, Math.hypot(maxLineW, textH) + 22);
      w = d; h = d;
    } else if (nd.shape === "subroutine") {
      w += 16;
    }
    return { ...nd, lines, w: Math.round(w), h: Math.round(h) };
  });

  const { coords, rank, sgBoxes, horizontal } = layoutLayeredGraph(
    measuredNodes,
    parsed.edges,
    parsed.subgraphs ?? [],
    parsed.direction,
    {
      rankGapBase: horizontalEdgeGap(parsed.direction),
      crossGap: Number(parsed.config?.["flowchart.nodeSpacing"]) ? Math.min(48, Math.max(20, Number(parsed.config["flowchart.nodeSpacing"]) * 0.5)) : 28,
    },
  );

  const nodeById = new Map(measuredNodes.map((n) => [n.id, n]));
  const hasInterveningNode = (fromId, toId) => {
    const ra = rank.get(fromId);
    const rb = rank.get(toId);
    if (ra === undefined || rb === undefined || Math.abs(rb - ra) < 2) return false;
    const lo = Math.min(ra, rb);
    const hi = Math.max(ra, rb);
    const a = coords.get(fromId);
    const b = coords.get(toId);
    const midCross = horizontal ? (a.cy + b.cy) / 2 : (a.cx + b.cx) / 2;
    for (const nd of measuredNodes) {
      const rn = rank.get(nd.id);
      if (rn > lo && rn < hi) {
        const c = coords.get(nd.id);
        const half = horizontal ? c.h / 2 : c.w / 2;
        const center = horizontal ? c.cy : c.cx;
        if (Math.abs(center - midCross) < half + 18) return true;
      }
    }
    return false;
  };

  // Track edge fan-out / fan-in slots on each side of each node to avoid overlapping anchors
  const portSlots = new Map();
  const regPort = (nodeId, side, key) => {
    const k = `${nodeId}:${side}`;
    if (!portSlots.has(k)) portSlots.set(k, []);
    portSlots.get(k).push(key);
  };
  const visibleEdges = parsed.edges.filter((e) => e.style !== "invisible" && coords.has(e.from) && coords.has(e.to));

  const edgeEndpoints = visibleEdges.map((e, ei) => {
    const a = coords.get(e.from);
    const b = coords.get(e.to);
    const dx = b.cx - a.cx;
    const dy = b.cy - a.cy;
    const detour = hasInterveningNode(e.from, e.to);
    let sideA, sideB;
    if (e.from === e.to) {
      sideA = "right"; sideB = "bottom";
    } else if (detour) {
      sideA = horizontal ? "bottom" : "right";
      sideB = horizontal ? "bottom" : "right";
    } else if (horizontal ? Math.abs(dx) >= Math.abs(dy) * 0.35 : Math.abs(dx) > Math.abs(dy) * 1.6) {
      sideA = dx >= 0 ? "right" : "left";
      sideB = dx >= 0 ? "left" : "right";
    } else {
      sideA = dy >= 0 ? "bottom" : "top";
      sideB = dy >= 0 ? "top" : "bottom";
    }
    regPort(e.from, sideA, { ei, sortKey: sideA === "left" || sideA === "right" ? b.cy : b.cx });
    regPort(e.to, sideB, { ei, sortKey: sideB === "left" || sideB === "right" ? a.cy : a.cx });
    return { e, ei, a, b, sideA, sideB, detour };
  });

  for (const arr of portSlots.values()) arr.sort((u, v) => u.sortKey - v.sortKey);

  const anchorFor = (nodeId, c, side, ei, isDiamond = false) => {
    const arr = portSlots.get(`${nodeId}:${side}`) ?? [];
    const idx = arr.findIndex((x) => x.ei === ei);
    const count = arr.length;
    const frac = count <= 1 || isDiamond ? 0 : ((idx / (count - 1)) - 0.5) * 0.58;
    if (side === "right") return { x: c.cx + c.w / 2, y: c.cy + c.h * frac };
    if (side === "left") return { x: c.cx - c.w / 2, y: c.cy + c.h * frac };
    if (side === "bottom") return { x: c.cx + c.w * frac, y: c.cy + c.h / 2 };
    return { x: c.cx + c.w * frac, y: c.cy - c.h / 2 };
  };

  const nodeShapeMap = new Map(measuredNodes.map((n) => [n.id, n.shape]));

  // Precompute curves and edge label pills (and de-overlap label pills!)
  const renderedEdges = [];
  const labelBoxes = [];
  let detourLane = 0;

  for (const ep of edgeEndpoints) {
    const { e, ei, a, b, sideA, sideB, detour } = ep;
    const p1 = anchorFor(e.from, a, sideA, ei, nodeShapeMap.get(e.from) === "diamond");
    const p2 = anchorFor(e.to, b, sideB, ei, nodeShapeMap.get(e.to) === "diamond");

    let d, midX, midY, startDx, startDy, endDx, endDy;
    let detourExtent = null;
    if (e.from === e.to) {
      const lx = p1.x + 36;
      const ly = p2.y + 28;
      d = `M ${r1(p1.x)} ${r1(p1.y)} C ${r1(lx)} ${r1(p1.y)}, ${r1(lx)} ${r1(ly)}, ${r1(p2.x)} ${r1(p2.y)}`;
      midX = lx - 4; midY = (p1.y + ly) / 2;
      startDx = -1; startDy = 0; endDx = 0; endDy = -1;
    } else if (detour) {
      const laneOffset = 34 + (detourLane++) * 18;
      if (horizontal) {
        const ra = rank.get(e.from);
        const rb = rank.get(e.to);
        const lo = Math.min(ra, rb);
        const hi = Math.max(ra, rb);
        let maxY = Math.max(p1.y, p2.y);
        for (const nd of measuredNodes) {
          const rn = rank.get(nd.id);
          if (rn >= lo && rn <= hi) {
            const c = coords.get(nd.id);
            maxY = Math.max(maxY, c.cy + c.h / 2);
          }
        }
        const routeY = maxY + laneOffset;
        d = `M ${r1(p1.x)} ${r1(p1.y)} C ${r1(p1.x)} ${r1(routeY)}, ${r1(p2.x)} ${r1(routeY)}, ${r1(p2.x)} ${r1(p2.y)}`;
        midX = (p1.x + p2.x) / 2;
        midY = (p1.y + 3 * routeY + 3 * routeY + p2.y) / 8;
        startDx = 0; startDy = -1; endDx = 0; endDy = -1;
        detourExtent = [Math.min(p1.x, p2.x), Math.min(p1.y, p2.y), Math.max(p1.x, p2.x), routeY];
      } else {
        const ra = rank.get(e.from);
        const rb = rank.get(e.to);
        const lo = Math.min(ra, rb);
        const hi = Math.max(ra, rb);
        let maxX = Math.max(p1.x, p2.x);
        for (const nd of measuredNodes) {
          const rn = rank.get(nd.id);
          if (rn >= lo && rn <= hi) {
            const c = coords.get(nd.id);
            maxX = Math.max(maxX, c.cx + c.w / 2);
            const sg = nd.subgraph ? sgBoxes.get(nd.subgraph) : null;
            if (sg) maxX = Math.max(maxX, sg.x + sg.w);
          }
        }
        const routeX = maxX + laneOffset;
        d = `M ${r1(p1.x)} ${r1(p1.y)} C ${r1(routeX)} ${r1(p1.y)}, ${r1(routeX)} ${r1(p2.y)}, ${r1(p2.x)} ${r1(p2.y)}`;
        midX = (p1.x + 3 * routeX + 3 * routeX + p2.x) / 8;
        midY = (p1.y + p2.y) / 2;
        startDx = -1; startDy = 0; endDx = -1; endDy = 0;
        detourExtent = [Math.min(p1.x, p2.x), Math.min(p1.y, p2.y), routeX, Math.max(p1.y, p2.y)];
      }
    } else if (sideA === "right" && sideB === "left" || sideA === "left" && sideB === "right") {
      const dist = Math.max(24, Math.abs(p2.x - p1.x) * 0.45);
      const sgn = sideA === "right" ? 1 : -1;
      const c1x = p1.x + sgn * dist;
      const c1y = p1.y;
      const c2x = p2.x - sgn * dist;
      const c2y = p2.y;
      d = `M ${r1(p1.x)} ${r1(p1.y)} C ${r1(c1x)} ${r1(c1y)}, ${r1(c2x)} ${r1(c2y)}, ${r1(p2.x)} ${r1(p2.y)}`;
      const tPos = e.bundleId ? 0.5 : (Math.abs(p2.y - p1.y) > 90 ? 0.36 : 0.5);
      const mt = 1 - tPos;
      midX = mt * mt * mt * p1.x + 3 * mt * mt * tPos * c1x + 3 * mt * tPos * tPos * c2x + tPos * tPos * tPos * p2.x;
      midY = mt * mt * mt * p1.y + 3 * mt * mt * tPos * c1y + 3 * mt * tPos * tPos * c2y + tPos * tPos * tPos * p2.y;
      startDx = p1.x - c1x; startDy = p1.y - c1y;
      endDx = p2.x - c2x; endDy = p2.y - c2y;
    } else {
      const dist = Math.max(24, Math.abs(p2.y - p1.y) * 0.45);
      const sgn = sideA === "bottom" ? 1 : -1;
      const c1x = p1.x;
      const c1y = p1.y + sgn * dist;
      const c2x = p2.x;
      const c2y = p2.y - sgn * dist;
      d = `M ${r1(p1.x)} ${r1(p1.y)} C ${r1(c1x)} ${r1(c1y)}, ${r1(c2x)} ${r1(c2y)}, ${r1(p2.x)} ${r1(p2.y)}`;
      const entersSubgraphTop = nodeById.get(e.to)?.subgraph && nodeById.get(e.from)?.subgraph !== nodeById.get(e.to)?.subgraph;
      const tPos = entersSubgraphTop ? 0.3 : 0.5;
      const mt = 1 - tPos;
      midX = mt * mt * mt * p1.x + 3 * mt * mt * tPos * c1x + 3 * mt * tPos * tPos * c2x + tPos * tPos * tPos * p2.x;
      midY = mt * mt * mt * p1.y + 3 * mt * mt * tPos * c1y + 3 * mt * tPos * tPos * c2y + tPos * tPos * tPos * p2.y;
      startDx = p1.x - c1x; startDy = p1.y - c1y;
      endDx = p2.x - c2x; endDy = p2.y - c2y;
    }

    let labelBox = null;
    if (e.label) {
      const lLines = wrapLabelLines(e.label, 175, 11);
      const lw = Math.max(28, ...lLines.map((l) => measureTextPx(l, 11))) + 14;
      const lh = lLines.length * 14.5 + 8;
      let lx = midX;
      let ly = midY;
      for (let attempt = 0; attempt < 8; attempt++) {
        const hit = labelBoxes.find((ob) =>
          Math.abs(lx - ob.cx) < (lw + ob.w) / 2 + 4 && Math.abs(ly - ob.cy) < (lh + ob.h) / 2 + 4,
        );
        if (!hit) break;
        ly += (attempt % 2 === 0 ? 1 : -1) * (lh + 6);
      }
      labelBox = { cx: lx, cy: ly, w: lw, h: lh, lines: lLines };
      labelBoxes.push(labelBox);
    }

    renderedEdges.push({ e, d, p1, p2, startDx, startDy, endDx, endDy, labelBox, detourExtent });
  }

  // Compute global bounding box across nodes, subgraphs, detour arcs, and edge label pills
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const expand = (x1, y1, x2, y2) => {
    minX = Math.min(minX, x1); minY = Math.min(minY, y1);
    maxX = Math.max(maxX, x2); maxY = Math.max(maxY, y2);
  };
  for (const c of coords.values()) expand(c.cx - c.w / 2, c.cy - c.h / 2, c.cx + c.w / 2, c.cy + c.h / 2);
  for (const b of sgBoxes.values()) expand(b.x, b.y, b.x + b.w, b.y + b.h);
  for (const re of renderedEdges) if (re.detourExtent) expand(...re.detourExtent);
  for (const lb of labelBoxes) expand(lb.cx - lb.w / 2, lb.cy - lb.h / 2, lb.cx + lb.w / 2, lb.cy + lb.h / 2);
  if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 400; maxY = 200; }

  const titleH = parsed.title ? 34 : 0;
  const pad = 26;
  const ox = pad - minX;
  const oy = pad + titleH - minY;
  const width = Math.max(280, Math.ceil(maxX - minX + pad * 2));
  const height = Math.max(120, Math.ceil(maxY - minY + pad * 2 + titleH));

  const parts = [];
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${pal.canvasBg}"/>`);
  if (parsed.title) {
    parts.push(`<text x="${r1(width / 2)}" y="26" text-anchor="middle" font-family="${FONT_SANS}" font-size="14.5" font-weight="600" fill="${pal.fg}">${escXml(parsed.title)}</text>`);
  }

  parts.push(`<g transform="translate(${r1(ox)},${r1(oy)})">`);

  // 1) Subgraph containers (outer first)
  for (const sg of parsed.subgraphs ?? []) {
    const b = sgBoxes.get(sg.id);
    if (!b) continue;
    parts.push(
      `<rect x="${r1(b.x)}" y="${r1(b.y)}" width="${r1(b.w)}" height="${r1(b.h)}" rx="10" fill="${pal.subgraphFill}" stroke="${pal.subgraphStroke}" stroke-width="1.25" stroke-dasharray="5,3"/>`,
      `<text x="${r1(b.x + 12)}" y="${r1(b.y + 20)}" text-anchor="start" font-family="${FONT_SANS}" font-size="11.5" font-weight="600" fill="${pal.muted}">${escXml(b.label)}</text>`,
    );
  }

  // 2) Edges (lines + arrowheads)
  for (const re of renderedEdges) {
    const sw = re.e.style === "thick" ? 2.6 : 1.5;
    const dash = re.e.style === "dashed" ? ' stroke-dasharray="6,4"' : "";
    parts.push(`<path d="${re.d}" fill="none" stroke="${pal.edgeStroke}" stroke-width="${sw}"${dash} stroke-linecap="round"/>`);
    if (re.e.dir === "forward" || re.e.dir === "both") {
      parts.push(arrowPolygon(re.p2.x, re.p2.y, re.endDx, re.endDy, 8.5, pal.edgeStroke));
    }
    if (re.e.dir === "both") {
      parts.push(arrowPolygon(re.p1.x, re.p1.y, re.startDx, re.startDy, 8.5, pal.edgeStroke));
    }
  }

  // 3) Nodes
  for (const nd of measuredNodes) {
    const c = coords.get(nd.id);
    if (c) parts.push(drawFlowNodeSvg(nd, c, pal));
  }

  // 4) Edge label pills (top layer so always readable!)
  for (const re of renderedEdges) {
    const lb = re.labelBox;
    if (!lb) continue;
    parts.push(
      `<rect x="${r1(lb.cx - lb.w / 2)}" y="${r1(lb.cy - lb.h / 2)}" width="${r1(lb.w)}" height="${r1(lb.h)}" rx="4" fill="${pal.edgeLabelBg}" fill-opacity="0.95" stroke="${pal.edgeLabelBorder}" stroke-width="1"/>`,
      renderTextLines(lb.lines, lb.cx, lb.cy, 11, pal.edgeLabelFg, { weight: "500", lineMult: 1.32 }),
    );
  }

  parts.push("</g>");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join("")}</svg>`;
  return { svg, width, height, kind: parsed.kind, title: parsed.title || "" };
}

function horizontalEdgeGap(direction) {
  return direction === "LR" || direction === "RL" ? 68 : 54;
}

// =========================================================================
// XY Chart SVG Renderer (xychart-beta)
// =========================================================================

function niceAxisBounds(values, explicitRange) {
  let min = explicitRange ? explicitRange[0] : Math.min(0, ...values);
  let max = explicitRange ? explicitRange[1] : Math.max(...values);
  if (min === max) max = min + 10;
  const span = max - min;
  const rawStep = span / 5;
  const pow10 = Math.pow(10, Math.floor(Math.log10(rawStep || 1)));
  const norm = rawStep / pow10;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = niceNorm * pow10;
  if (!explicitRange) {
    min = Math.floor(min / step) * step;
    max = Math.ceil(max / step) * step;
  }
  const ticks = [];
  for (let v = min; v <= max + step * 0.001; v += step) {
    ticks.push(Math.round(v * 1000) / 1000);
    if (ticks.length > 12) break;
  }
  return { min, max, ticks };
}

function renderXYChartSvg(parsed, pal) {
  const cats = parsed.xCategories;
  const count = Math.max(1, cats.length);
  const allVals = parsed.series.flatMap((s) => s.values);
  const { min, max, ticks } = niceAxisBounds(allVals, parsed.yRange);
  const span = max - min || 1;
  const barSeries = parsed.series.filter((s) => s.type === "bar");
  const lineSeries = parsed.series.filter((s) => s.type === "line");

  const padTop = parsed.title ? 66 : 36;
  const padRight = 32;
  const padBottom = parsed.xTitle ? 74 : 52;
  const padLeft = parsed.yTitle ? 78 : 56;
  const catStep = Math.max(92, Math.min(145, Math.max(...cats.map((c) => measureTextPx(c, 12))) + 28));
  const plotW = Math.max(460, count * catStep);
  const plotH = 260;
  const width = Math.ceil(padLeft + plotW + padRight);
  const height = Math.ceil(padTop + plotH + padBottom);

  const parts = [];
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${pal.canvasBg}"/>`);

  if (parsed.title) {
    parts.push(`<text x="${r1(width / 2)}" y="28" text-anchor="middle" font-family="${FONT_SANS}" font-size="15" font-weight="600" fill="${pal.fg}">${escXml(parsed.title)}</text>`);
  }

  // Horizontal gridlines & Y ticks
  for (const tv of ticks) {
    const frac = (tv - min) / span;
    const y = padTop + plotH * (1 - frac);
    parts.push(
      `<line x1="${padLeft}" y1="${r1(y)}" x2="${padLeft + plotW}" y2="${r1(y)}" stroke="${pal.gridStroke}" stroke-width="1" stroke-dasharray="${tv === min ? "" : "4,3"}"/>`,
      `<text x="${padLeft - 10}" y="${r1(y + 4)}" text-anchor="end" font-family="${FONT_SANS}" font-size="11.5" fill="${pal.muted}">${escXml(String(tv))}</text>`,
    );
  }

  // Axes
  parts.push(
    `<line x1="${padLeft}" y1="${padTop}" x2="${padLeft}" y2="${padTop + plotH}" stroke="${pal.border}" stroke-width="1.3"/>`,
    `<line x1="${padLeft}" y1="${padTop + plotH}" x2="${padLeft + plotW}" y2="${padTop + plotH}" stroke="${pal.border}" stroke-width="1.3"/>`,
  );

  // Y axis title
  if (parsed.yTitle) {
    const yMid = padTop + plotH / 2;
    parts.push(`<text x="22" y="${r1(yMid)}" text-anchor="middle" transform="rotate(-90, 22, ${r1(yMid)})" font-family="${FONT_SANS}" font-size="12" font-weight="500" fill="${pal.muted}">${escXml(parsed.yTitle)}</text>`);
  }
  // X axis title
  if (parsed.xTitle) {
    parts.push(`<text x="${r1(padLeft + plotW / 2)}" y="${height - 12}" text-anchor="middle" font-family="${FONT_SANS}" font-size="12" font-weight="500" fill="${pal.muted}">${escXml(parsed.xTitle)}</text>`);
  }

  const slotW = plotW / count;
  const zeroY = padTop + plotH * (1 - (Math.max(min, Math.min(max, 0)) - min) / span);

  // Bar series
  if (barSeries.length > 0) {
    const groupW = Math.min(slotW * 0.62, Math.max(36, barSeries.length * 46));
    const barGap = barSeries.length > 1 ? 4 : 0;
    const barW = Math.max(12, (groupW - barGap * (barSeries.length - 1)) / barSeries.length);

    barSeries.forEach((ser, si) => {
      const col = pal.series[si % pal.series.length];
      for (let ci = 0; ci < count; ci++) {
        const val = ser.values[ci];
        if (!Number.isFinite(val)) continue;
        const cx = padLeft + (ci + 0.5) * slotW;
        const bx = cx - groupW / 2 + si * (barW + barGap);
        const vy = padTop + plotH * (1 - (val - min) / span);
        const top = Math.min(vy, zeroY);
        const bh = Math.max(2, Math.abs(zeroY - vy));
        parts.push(
          `<rect x="${r1(bx)}" y="${r1(top)}" width="${r1(barW)}" height="${r1(bh)}" rx="4" fill="${col}" fill-opacity="${pal.dark ? "0.88" : "0.9"}"/>`,
        );
        // Value label above bar (always outside bar so high values like 97.3 / 99 stay crisp)
        const labelY = val >= 0 ? top - 7 : top + bh + 14;
        parts.push(
          `<text x="${r1(bx + barW / 2)}" y="${r1(labelY)}" text-anchor="middle" font-family="${FONT_SANS}" font-size="11.5" font-weight="600" fill="${pal.fg}">${escXml(String(val))}</text>`,
        );
      }
    });
  }

  // Line series
  lineSeries.forEach((ser, li) => {
    const col = pal.series[(barSeries.length + li) % pal.series.length];
    const pts = [];
    for (let ci = 0; ci < count; ci++) {
      const val = ser.values[ci];
      if (!Number.isFinite(val)) continue;
      const x = padLeft + (ci + 0.5) * slotW;
      const y = padTop + plotH * (1 - (val - min) / span);
      pts.push({ x, y, val });
    }
    if (pts.length >= 2) {
      const pathD = pts.map((p, idx) => `${idx === 0 ? "M" : "L"} ${r1(p.x)} ${r1(p.y)}`).join(" ");
      parts.push(`<path d="${pathD}" fill="none" stroke="${col}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>`);
    }
    for (const p of pts) {
      parts.push(`<circle cx="${r1(p.x)}" cy="${r1(p.y)}" r="4.5" fill="${pal.canvasBg}" stroke="${col}" stroke-width="2.2"/>`);
      if (!barSeries.length) {
        parts.push(`<text x="${r1(p.x)}" y="${r1(Math.max(padTop + 12, p.y - 9))}" text-anchor="middle" font-family="${FONT_SANS}" font-size="11" font-weight="600" fill="${pal.fg}">${escXml(String(p.val))}</text>`);
      }
    }
  });

  // X category labels
  for (let ci = 0; ci < count; ci++) {
    const cx = padLeft + (ci + 0.5) * slotW;
    const catLines = wrapLabelLines(cats[ci], slotW - 8, 12);
    parts.push(renderTextLines(catLines, cx, padTop + plotH + 20, 12, pal.fg, { weight: "500" }));
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join("")}</svg>`;
  return { svg, width, height, kind: "xychart", title: parsed.title || "" };
}

// =========================================================================
// Sequence Diagram SVG Renderer
// =========================================================================

function renderSequenceSvg(parsed, pal) {
  const parts = parsed.participants;
  const pIndex = new Map(parts.map((p, i) => [p.id, i]));
  const mirrorActors = parsed.config?.["sequence.mirrorActors"] !== false;

  // Measure participant boxes
  const pBoxes = parts.map((p) => {
    const lines = wrapLabelLines(p.label, 160, 12.5);
    const w = Math.max(106, Math.max(...lines.map((l) => measureTextPx(l, 12.5))) + 26);
    const h = Math.max(36, lines.length * 17 + 16);
    return { ...p, lines, w, h };
  });
  const headerH = Math.max(38, ...pBoxes.map((p) => p.h));

  // Compute minimum spacing between adjacent lifelines considering message labels
  const minGap = Array(Math.max(0, parts.length - 1)).fill(155);
  for (let i = 0; i < parts.length - 1; i++) {
    minGap[i] = Math.max(minGap[i], (pBoxes[i].w + pBoxes[i + 1].w) / 2 + 28);
  }
  for (const it of parsed.items) {
    if (it.type !== "msg" || it.from === it.to) continue;
    const ia = pIndex.get(it.from);
    const ib = pIndex.get(it.to);
    if (ia === undefined || ib === undefined) continue;
    const lo = Math.min(ia, ib);
    const hi = Math.max(ia, ib);
    const labelLines = wrapLabelLines(it.num ? `${it.num}. ${it.label}` : it.label, 240, 11.5);
    const lw = Math.max(...labelLines.map((l) => measureTextPx(l, 11.5))) + 34;
    const spanCols = hi - lo;
    const perCol = lw / spanCols;
    for (let c = lo; c < hi; c++) {
      if (perCol > minGap[c]) minGap[c] = perCol;
    }
  }

  // Lifeline X coordinates
  const marginX = 36;
  const colX = [];
  let cxCursor = marginX + pBoxes[0].w / 2;
  for (let i = 0; i < parts.length; i++) {
    colX.push(cxCursor);
    if (i < parts.length - 1) cxCursor += minGap[i];
  }

  // Extra right margin if last participant has self-calls
  let extraRight = pBoxes[parts.length - 1].w / 2 + marginX;
  for (const it of parsed.items) {
    if (it.type === "msg" && it.from === it.to) {
      const idx = pIndex.get(it.from);
      if (idx !== undefined) {
        const lLines = wrapLabelLines(it.num ? `${it.num}. ${it.label}` : it.label, 210, 11.5);
        const lw = Math.max(...lLines.map((l) => measureTextPx(l, 11.5))) + 64;
        const neededRight = colX[idx] + lw;
        const curRight = colX[parts.length - 1] + extraRight;
        if (neededRight > curRight) extraRight += neededRight - curRight;
      }
    }
  }

  // Assign Y coordinates to every item row
  const titleH = parsed.title ? 34 : 0;
  const topY = 20 + titleH;
  let y = topY + headerH + 22;
  const itemY = [];
  const itemLayout = [];

  for (let i = 0; i < parsed.items.length; i++) {
    const it = parsed.items[i];
    if (it.type === "frame_header") {
      it.frame.yTop = y;
      itemY.push(y);
      itemLayout.push(null);
      y += 28;
    } else if (it.type === "frame_divider") {
      it.divider.y = y;
      itemY.push(y);
      itemLayout.push(null);
      y += 24;
    } else if (it.type === "frame_end") {
      it.frame.yBottom = y + 4;
      itemY.push(y);
      itemLayout.push(null);
      y += 14;
    } else if (it.type === "note") {
      const nLines = wrapLabelLines(it.text, 220, 11.5);
      const nh = nLines.length * 15.5 + 16;
      itemY.push(y);
      itemLayout.push({ nLines, nh });
      y += nh + 14;
    } else if (it.type === "msg") {
      const isSelf = it.from === it.to;
      const text = it.num ? `${it.num}. ${it.label}` : it.label;
      const mLines = wrapLabelLines(text, isSelf ? 200 : 250, 11.5);
      const lh = mLines.length * 15.5;
      const rowH = isSelf ? Math.max(46, lh + 22) : Math.max(38, lh + 22);
      itemY.push(y);
      itemLayout.push({ mLines, lh, isSelf, rowH });
      y += rowH;
    }
  }

  for (const f of parsed.frames) {
    if (f.yTop === undefined) f.yTop = topY + headerH + 16;
    if (f.yBottom === undefined) f.yBottom = y;
  }

  const lifelineEndY = y + 12;
  const bottomBoxH = mirrorActors ? headerH + 20 : 18;
  const width = Math.max(360, Math.ceil(colX[parts.length - 1] + extraRight));
  const height = Math.ceil(lifelineEndY + bottomBoxH);

  const svgParts = [];
  svgParts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${pal.canvasBg}"/>`);
  if (parsed.title) {
    svgParts.push(`<text x="${r1(width / 2)}" y="26" text-anchor="middle" font-family="${FONT_SANS}" font-size="14.5" font-weight="600" fill="${pal.fg}">${escXml(parsed.title)}</text>`);
  }

  // 1) Control frames (alt/else/opt/loop...) behind lifelines/messages
  const maxDepth = Math.max(0, ...parsed.frames.map((f) => f.depth));
  for (const f of parsed.frames) {
    const inset = f.depth * 10;
    const fx = Math.max(12, colX[0] - pBoxes[0].w / 2 - 8 + inset);
    const fw = Math.min(width - fx - 12, (colX[parts.length - 1] + pBoxes[parts.length - 1].w / 2 + 8 - inset) - fx + (maxDepth > 0 ? 12 : 0));
    const fh = Math.max(28, f.yBottom - f.yTop);
    const tagW = Math.max(42, measureTextPx(f.kind, 11) + 18);
    svgParts.push(
      `<rect x="${r1(fx)}" y="${r1(f.yTop)}" width="${r1(fw)}" height="${r1(fh)}" rx="6" fill="${pal.frameFill}" fill-opacity="${pal.dark ? "0.45" : "0.55"}" stroke="${pal.frameStroke}" stroke-width="1.2"/>`,
      `<path d="M ${r1(fx)} ${r1(f.yTop + 20)} L ${r1(fx + tagW - 6)} ${r1(f.yTop + 20)} L ${r1(fx + tagW)} ${r1(f.yTop + 13)} L ${r1(fx + tagW)} ${r1(f.yTop)} L ${r1(fx + 5)} ${r1(f.yTop)} Q ${r1(fx)} ${r1(f.yTop)} ${r1(fx)} ${r1(f.yTop + 5)} Z" fill="${pal.frameTagFill}" stroke="${pal.frameStroke}" stroke-width="1"/>`,
      `<text x="${r1(fx + (tagW - 4) / 2)}" y="${r1(f.yTop + 13.5)}" text-anchor="middle" font-family="${FONT_SANS}" font-size="10.5" font-weight="700" fill="${pal.accent}">${escXml(f.kind)}</text>`,
    );
    if (f.label) {
      svgParts.push(`<text x="${r1(fx + tagW + 8)}" y="${r1(f.yTop + 14)}" text-anchor="start" font-family="${FONT_SANS}" font-size="11" font-weight="600" fill="${pal.muted}">[${escXml(f.label)}]</text>`);
    }
    for (const d of f.dividers) {
      svgParts.push(`<line x1="${r1(fx)}" y1="${r1(d.y)}" x2="${r1(fx + fw)}" y2="${r1(d.y)}" stroke="${pal.frameStroke}" stroke-width="1.1" stroke-dasharray="5,3"/>`);
      const divLabel = d.label ? `[${d.kind}: ${d.label}]` : `[${d.kind}]`;
      svgParts.push(`<text x="${r1(fx + 10)}" y="${r1(d.y + 15)}" text-anchor="start" font-family="${FONT_SANS}" font-size="11" font-weight="600" fill="${pal.muted}">${escXml(divLabel)}</text>`);
    }
  }

  // 2) Lifelines
  for (let i = 0; i < parts.length; i++) {
    svgParts.push(
      `<line x1="${r1(colX[i])}" y1="${r1(topY + headerH)}" x2="${r1(colX[i])}" y2="${r1(lifelineEndY)}" stroke="${pal.border}" stroke-width="1.4" stroke-dasharray="5,4"/>`,
    );
  }

  // 3) Top (and optional bottom) participant boxes
  const drawParticipantBox = (p, cx, yBox) => {
    const x = cx - p.w / 2;
    return (
      `<rect x="${r1(x)}" y="${r1(yBox)}" width="${r1(p.w)}" height="${r1(headerH)}" rx="7" fill="${pal.nodeFill}" stroke="${pal.nodeStroke}" stroke-width="1.5"/>` +
      renderTextLines(p.lines, cx, yBox + headerH / 2, 12.2, pal.fg, { weight: "600" })
    );
  };
  for (let i = 0; i < parts.length; i++) {
    svgParts.push(drawParticipantBox(pBoxes[i], colX[i], topY));
    if (mirrorActors) svgParts.push(drawParticipantBox(pBoxes[i], colX[i], lifelineEndY));
  }

  // 4) Messages & notes
  for (let i = 0; i < parsed.items.length; i++) {
    const it = parsed.items[i];
    const lay = itemLayout[i];
    if (!lay) continue;
    const rowY = itemY[i];

    if (it.type === "note") {
      const idxs = it.targets.map((t) => pIndex.get(t)).filter((v) => v !== undefined);
      const minC = idxs.length ? Math.min(...idxs) : 0;
      const maxC = idxs.length ? Math.max(...idxs) : 0;
      const nw = Math.max(110, Math.max(...lay.nLines.map((l) => measureTextPx(l, 11.5))) + 24);
      let nx;
      if (it.pos === "left of") nx = colX[minC] - nw - 14;
      else if (it.pos === "right of") nx = colX[maxC] + 14;
      else nx = (colX[minC] + colX[maxC]) / 2 - nw / 2;
      nx = Math.max(10, Math.min(width - nw - 10, nx));
      svgParts.push(
        `<rect x="${r1(nx)}" y="${r1(rowY)}" width="${r1(nw)}" height="${r1(lay.nh)}" rx="5" fill="${pal.noteFill}" stroke="${pal.noteStroke}" stroke-width="1.2"/>`,
        renderTextLines(lay.nLines, nx + nw / 2, rowY + lay.nh / 2, 11.5, pal.fg, { weight: "500" }),
      );
      continue;
    }

    if (it.type === "msg") {
      const ia = pIndex.get(it.from);
      const ib = pIndex.get(it.to);
      if (ia === undefined || ib === undefined) continue;
      const x1 = colX[ia];
      const x2 = colX[ib];
      const dash = it.dashed ? ' stroke-dasharray="6,4"' : "";

      if (lay.isSelf) {
        const y1 = rowY + 8;
        const y2 = rowY + Math.max(30, lay.lh + 8);
        const loopX = x1 + 36;
        svgParts.push(
          `<path d="M ${r1(x1)} ${r1(y1)} L ${r1(loopX)} ${r1(y1)} L ${r1(loopX)} ${r1(y2)} L ${r1(x1)} ${r1(y2)}" fill="none" stroke="${pal.edgeStroke}" stroke-width="1.5"${dash} stroke-linejoin="round"/>`,
          arrowPolygon(x1, y2, -1, 0, 8, pal.edgeStroke),
        );
        const lw = Math.max(...lay.mLines.map((l) => measureTextPx(l, 11.5))) + 12;
        const textCy = (y1 + y2) / 2;
        svgParts.push(
          `<rect x="${r1(loopX + 5)}" y="${r1(textCy - lay.lh / 2 - 4)}" width="${r1(lw)}" height="${r1(lay.lh + 8)}" rx="4" fill="${pal.canvasBg}" fill-opacity="0.9"/>`,
          renderTextLines(lay.mLines, loopX + 11, textCy, 11.5, pal.fg, { anchor: "start", weight: "500" }),
        );
      } else {
        const arrowY = rowY + lay.lh + 12;
        const midX = (x1 + x2) / 2;
        svgParts.push(
          `<line x1="${r1(x1)}" y1="${r1(arrowY)}" x2="${r1(x2)}" y2="${r1(arrowY)}" stroke="${pal.edgeStroke}" stroke-width="1.5"${dash}/>`,
        );
        const dirX = x2 >= x1 ? 1 : -1;
        if (it.head === "cross") {
          svgParts.push(
            `<line x1="${r1(x2 - 5)}" y1="${r1(arrowY - 5)}" x2="${r1(x2 + 5)}" y2="${r1(arrowY + 5)}" stroke="${pal.edgeStroke}" stroke-width="1.7"/>`,
            `<line x1="${r1(x2 + 5)}" y1="${r1(arrowY - 5)}" x2="${r1(x2 - 5)}" y2="${r1(arrowY + 5)}" stroke="${pal.edgeStroke}" stroke-width="1.7"/>`,
          );
        } else if (it.head === "open" || it.head === "async") {
          svgParts.push(openArrowPath(x2, arrowY, dirX, 0, 8.5, pal.edgeStroke));
        } else {
          svgParts.push(arrowPolygon(x2, arrowY, dirX, 0, 8.5, pal.edgeStroke));
        }

        // Background pill behind label so vertical lifelines don't cut through text
        const lw = Math.max(...lay.mLines.map((l) => measureTextPx(l, 11.5))) + 12;
        const labelCy = arrowY - lay.lh / 2 - 5;
        svgParts.push(
          `<rect x="${r1(midX - lw / 2)}" y="${r1(labelCy - lay.lh / 2 - 2)}" width="${r1(lw)}" height="${r1(lay.lh + 4)}" rx="3" fill="${pal.canvasBg}" fill-opacity="0.92"/>`,
          renderTextLines(lay.mLines, midX, labelCy, 11.5, pal.fg, { weight: "500" }),
        );
      }
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${svgParts.join("")}</svg>`;
  return { svg, width, height, kind: "sequence", title: parsed.title || "" };
}

// =========================================================================
// Pie Chart SVG Renderer
// =========================================================================

function renderPieSvg(parsed, pal) {
  const titleH = parsed.title ? 40 : 14;
  const radius = 108;
  const cx = 148;
  const cy = titleH + radius + 18;
  const legendX = cx + radius + 42;
  const maxLegendW = Math.max(150, ...parsed.items.map((it) => measureTextPx(`${it.label} (${it.pct.toFixed(1)}%)`, 12.5))) + 34;
  const width = Math.ceil(legendX + maxLegendW + 24);
  const legendH = parsed.items.length * 26;
  const height = Math.ceil(Math.max(cy + radius + 24, titleH + legendH + 40));

  const parts = [];
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${pal.canvasBg}"/>`);
  if (parsed.title) {
    parts.push(`<text x="${r1(width / 2)}" y="28" text-anchor="middle" font-family="${FONT_SANS}" font-size="15" font-weight="600" fill="${pal.fg}">${escXml(parsed.title)}</text>`);
  }

  let angle = -Math.PI / 2;
  parsed.items.forEach((it, idx) => {
    const col = pal.series[idx % pal.series.length];
    const sweep = (it.value / parsed.total) * Math.PI * 2;
    if (parsed.items.length === 1 || sweep >= Math.PI * 1.999) {
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${radius}" fill="${col}" stroke="${pal.canvasBg}" stroke-width="2"/>`);
    } else if (sweep > 0.001) {
      const x1 = cx + Math.cos(angle) * radius;
      const y1 = cy + Math.sin(angle) * radius;
      const x2 = cx + Math.cos(angle + sweep) * radius;
      const y2 = cy + Math.sin(angle + sweep) * radius;
      const large = sweep > Math.PI ? 1 : 0;
      parts.push(
        `<path d="M ${cx} ${cy} L ${r1(x1)} ${r1(y1)} A ${radius} ${radius} 0 ${large} 1 ${r1(x2)} ${r1(y2)} Z" fill="${col}" stroke="${pal.canvasBg}" stroke-width="2" stroke-linejoin="round"/>`,
      );
    }
    if (it.pct >= 7) {
      const mid = angle + sweep / 2;
      const lx = cx + Math.cos(mid) * (radius * 0.64);
      const ly = cy + Math.sin(mid) * (radius * 0.64) + 4;
      parts.push(`<text x="${r1(lx)}" y="${r1(ly)}" text-anchor="middle" font-family="${FONT_SANS}" font-size="11.5" font-weight="700" fill="#ffffff">${it.pct.toFixed(0)}%</text>`);
    }
    angle += sweep;
  });

  // Legend
  const legStartY = Math.max(titleH + 16, cy - legendH / 2);
  parsed.items.forEach((it, idx) => {
    const col = pal.series[idx % pal.series.length];
    const ly = legStartY + idx * 26;
    const text = parsed.showData ? `${it.label}: ${it.value} (${it.pct.toFixed(1)}%)` : `${it.label} (${it.pct.toFixed(1)}%)`;
    parts.push(
      `<rect x="${legendX}" y="${r1(ly)}" width="13" height="13" rx="3" fill="${col}"/>`,
      `<text x="${legendX + 21}" y="${r1(ly + 11)}" text-anchor="start" font-family="${FONT_SANS}" font-size="12.5" fill="${pal.fg}">${escXml(text)}</text>`,
    );
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join("")}</svg>`;
  return { svg, width, height, kind: "pie", title: parsed.title || "" };
}

// =========================================================================
// Class Diagram SVG Renderer
// =========================================================================

function renderClassSvg(parsed, pal) {
  const measured = parsed.classes.map((c) => {
    const headerLines = c.stereotype ? [c.stereotype, c.name] : [c.name];
    const allLines = [...headerLines, ...c.fields, ...c.methods];
    const w = Math.max(150, ...allLines.map((l) => measureTextPx(l, 12))) + 28;
    const headH = c.stereotype ? 44 : 30;
    const fieldH = c.fields.length ? c.fields.length * 18 + 12 : 0;
    const methH = c.methods.length ? c.methods.length * 18 + 12 : 0;
    return { ...c, w: Math.round(w), h: Math.round(headH + fieldH + methH), headH, fieldH, methH };
  });

  const edges = parsed.relations.map((r) => ({
    from: r.from,
    to: r.to,
    label: r.label,
    arrow: r.arrow,
    style: r.arrow.includes("..") ? "dashed" : "solid",
    dir: "forward",
  }));

  const { coords } = layoutLayeredGraph(measured, edges, [], parsed.direction || "TD", { rankGapBase: 64, crossGap: 32 });

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of coords.values()) {
    minX = Math.min(minX, c.cx - c.w / 2); minY = Math.min(minY, c.cy - c.h / 2);
    maxX = Math.max(maxX, c.cx + c.w / 2); maxY = Math.max(maxY, c.cy + c.h / 2);
  }
  const pad = 28;
  const ox = pad - minX;
  const oy = pad - minY;
  const width = Math.max(300, Math.ceil(maxX - minX + pad * 2));
  const height = Math.max(140, Math.ceil(maxY - minY + pad * 2));

  const parts = [`<rect x="0" y="0" width="${width}" height="${height}" fill="${pal.canvasBg}"/><g transform="translate(${r1(ox)},${r1(oy)})">`];

  // Edges
  for (const e of edges) {
    const a = coords.get(e.from);
    const b = coords.get(e.to);
    if (!a || !b) continue;
    const dx = b.cx - a.cx;
    const dy = b.cy - a.cy;
    const vertical = Math.abs(dy) >= Math.abs(dx);
    const x1 = vertical ? a.cx : a.cx + (dx >= 0 ? a.w / 2 : -a.w / 2);
    const y1 = vertical ? a.cy + (dy >= 0 ? a.h / 2 : -a.h / 2) : a.cy;
    const x2 = vertical ? b.cx : b.cx + (dx >= 0 ? -b.w / 2 : b.w / 2);
    const y2 = vertical ? b.cy + (dy >= 0 ? -b.h / 2 : b.h / 2) : b.cy;
    const dash = e.style === "dashed" ? ' stroke-dasharray="6,4"' : "";
    parts.push(`<line x1="${r1(x1)}" y1="${r1(y1)}" x2="${r1(x2)}" y2="${r1(y2)}" stroke="${pal.edgeStroke}" stroke-width="1.5"${dash}/>`);

    const tdx = x2 - x1;
    const tdy = y2 - y1;
    if (e.arrow.startsWith("<|")) parts.push(hollowTrianglePolygon(x1, y1, -tdx, -tdy, 11, pal.canvasBg, pal.edgeStroke));
    else if (e.arrow.endsWith("|>")) parts.push(hollowTrianglePolygon(x2, y2, tdx, tdy, 11, pal.canvasBg, pal.edgeStroke));
    else if (e.arrow.startsWith("*")) parts.push(diamondMarkerPolygon(x1, y1, -tdx, -tdy, 12, pal.edgeStroke, pal.edgeStroke));
    else if (e.arrow.endsWith("*")) parts.push(diamondMarkerPolygon(x2, y2, tdx, tdy, 12, pal.edgeStroke, pal.edgeStroke));
    else if (e.arrow.startsWith("o")) parts.push(diamondMarkerPolygon(x1, y1, -tdx, -tdy, 12, pal.canvasBg, pal.edgeStroke));
    else if (e.arrow.endsWith("o")) parts.push(diamondMarkerPolygon(x2, y2, tdx, tdy, 12, pal.canvasBg, pal.edgeStroke));
    else if (e.arrow.endsWith(">")) parts.push(openArrowPath(x2, y2, tdx, tdy, 9, pal.edgeStroke));
    else if (e.arrow.startsWith("<")) parts.push(openArrowPath(x1, y1, -tdx, -tdy, 9, pal.edgeStroke));

    if (e.label) {
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const lw = measureTextPx(e.label, 11) + 12;
      parts.push(
        `<rect x="${r1(mx - lw / 2)}" y="${r1(my - 10)}" width="${r1(lw)}" height="20" rx="4" fill="${pal.edgeLabelBg}" stroke="${pal.edgeLabelBorder}" stroke-width="1"/>`,
        `<text x="${r1(mx)}" y="${r1(my + 4)}" text-anchor="middle" font-family="${FONT_SANS}" font-size="11" fill="${pal.edgeLabelFg}">${escXml(e.label)}</text>`,
      );
    }
  }

  // Class cards
  for (const cls of measured) {
    const c = coords.get(cls.id);
    const x = c.cx - c.w / 2;
    const y = c.cy - c.h / 2;
    parts.push(
      `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(cls.w)}" height="${r1(cls.h)}" rx="7" fill="${pal.canvasBg}" stroke="${pal.nodeStroke}" stroke-width="1.5"/>`,
      `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(cls.w)}" height="${r1(cls.headH)}" rx="7" fill="${pal.nodeFill}"/>`,
      `<line x1="${r1(x)}" y1="${r1(y + cls.headH)}" x2="${r1(x + cls.w)}" y2="${r1(y + cls.headH)}" stroke="${pal.nodeStroke}" stroke-width="1.1"/>`,
    );
    if (cls.stereotype) {
      parts.push(
        `<text x="${r1(c.cx)}" y="${r1(y + 15)}" text-anchor="middle" font-family="${FONT_SANS}" font-size="10.5" fill="${pal.muted}">${escXml(cls.stereotype)}</text>`,
        `<text x="${r1(c.cx)}" y="${r1(y + 33)}" text-anchor="middle" font-family="${FONT_SANS}" font-size="12.5" font-weight="700" fill="${pal.fg}">${escXml(cls.name)}</text>`,
      );
    } else {
      parts.push(`<text x="${r1(c.cx)}" y="${r1(y + 20)}" text-anchor="middle" font-family="${FONT_SANS}" font-size="12.5" font-weight="700" fill="${pal.fg}">${escXml(cls.name)}</text>`);
    }
    let curY = y + cls.headH;
    if (cls.fields.length) {
      cls.fields.forEach((f, fi) => {
        parts.push(`<text x="${r1(x + 12)}" y="${r1(curY + 18 + fi * 18)}" text-anchor="start" font-family="${FONT_MONO}" font-size="11.5" fill="${pal.fg}">${escXml(f)}</text>`);
      });
      curY += cls.fieldH;
      if (cls.methods.length) {
        parts.push(`<line x1="${r1(x)}" y1="${r1(curY)}" x2="${r1(x + cls.w)}" y2="${r1(curY)}" stroke="${pal.border}" stroke-width="1"/>`);
      }
    }
    if (cls.methods.length) {
      cls.methods.forEach((m, mi) => {
        parts.push(`<text x="${r1(x + 12)}" y="${r1(curY + 18 + mi * 18)}" text-anchor="start" font-family="${FONT_MONO}" font-size="11.5" fill="${pal.fg}">${escXml(m)}</text>`);
      });
    }
  }

  parts.push("</g>");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join("")}</svg>`;
  return { svg, width, height, kind: "class", title: parsed.title || "" };
}

// =========================================================================
// ER Diagram SVG Renderer
// =========================================================================

function renderErSvg(parsed, pal) {
  const measured = parsed.entities.map((e) => {
    const attrLines = e.attrs.map((a) => `${a.type} ${a.name}${a.key ? " " + a.key : ""}`);
    const w = Math.max(145, measureTextPx(e.name, 13) + 32, ...attrLines.map((l) => measureTextPx(l, 11.5) + 32));
    const h = 32 + (e.attrs.length ? e.attrs.length * 20 + 8 : 6);
    return { ...e, w: Math.round(w), h: Math.round(h) };
  });
  const edges = parsed.relations.map((r) => ({ from: r.from, to: r.to, label: r.label, rel: r.rel, style: r.dashed ? "dashed" : "solid", dir: "none" }));
  const { coords } = layoutLayeredGraph(measured, edges, [], "LR", { rankGapBase: 92, crossGap: 34 });

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of coords.values()) {
    minX = Math.min(minX, c.cx - c.w / 2); minY = Math.min(minY, c.cy - c.h / 2);
    maxX = Math.max(maxX, c.cx + c.w / 2); maxY = Math.max(maxY, c.cy + c.h / 2);
  }
  const pad = 28;
  const ox = pad - minX;
  const oy = pad - minY;
  const width = Math.max(320, Math.ceil(maxX - minX + pad * 2));
  const height = Math.max(140, Math.ceil(maxY - minY + pad * 2));

  const parts = [`<rect x="0" y="0" width="${width}" height="${height}" fill="${pal.canvasBg}"/><g transform="translate(${r1(ox)},${r1(oy)})">`];

  for (const e of edges) {
    const a = coords.get(e.from);
    const b = coords.get(e.to);
    if (!a || !b) continue;
    const dx = b.cx - a.cx;
    const dy = b.cy - a.cy;
    const horiz = Math.abs(dx) >= Math.abs(dy);
    const x1 = horiz ? a.cx + (dx >= 0 ? a.w / 2 : -a.w / 2) : a.cx;
    const y1 = horiz ? a.cy : a.cy + (dy >= 0 ? a.h / 2 : -a.h / 2);
    const x2 = horiz ? b.cx + (dx >= 0 ? -b.w / 2 : b.w / 2) : b.cx;
    const y2 = horiz ? b.cy : b.cy + (dy >= 0 ? -b.h / 2 : b.h / 2);
    const dash = e.style === "dashed" ? ' stroke-dasharray="6,4"' : "";
    parts.push(`<line x1="${r1(x1)}" y1="${r1(y1)}" x2="${r1(x2)}" y2="${r1(y2)}" stroke="${pal.edgeStroke}" stroke-width="1.5"${dash}/>`);
    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const badge = e.label ? `${e.label} (${e.rel})` : e.rel;
    const lw = measureTextPx(badge, 11) + 14;
    parts.push(
      `<rect x="${r1(mx - lw / 2)}" y="${r1(my - 10)}" width="${r1(lw)}" height="20" rx="4" fill="${pal.edgeLabelBg}" stroke="${pal.edgeLabelBorder}" stroke-width="1"/>`,
      `<text x="${r1(mx)}" y="${r1(my + 4)}" text-anchor="middle" font-family="${FONT_SANS}" font-size="11" fill="${pal.edgeLabelFg}">${escXml(badge)}</text>`,
    );
  }

  for (const ent of measured) {
    const c = coords.get(ent.id);
    const x = c.cx - c.w / 2;
    const y = c.cy - c.h / 2;
    parts.push(
      `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(ent.w)}" height="${r1(ent.h)}" rx="6" fill="${pal.canvasBg}" stroke="${pal.dbStroke}" stroke-width="1.5"/>`,
      `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(ent.w)}" height="30" rx="6" fill="${pal.dbFill}"/>`,
      `<text x="${r1(c.cx)}" y="${r1(y + 19.5)}" text-anchor="middle" font-family="${FONT_SANS}" font-size="12.5" font-weight="700" fill="${pal.fg}">${escXml(ent.name)}</text>`,
    );
    ent.attrs.forEach((a, ai) => {
      const ay = y + 32 + ai * 20;
      if (ai % 2 === 1) parts.push(`<rect x="${r1(x + 1)}" y="${r1(ay)}" width="${r1(ent.w - 2)}" height="20" fill="${pal.subgraphFill}"/>`);
      parts.push(`<text x="${r1(x + 10)}" y="${r1(ay + 14)}" text-anchor="start" font-family="${FONT_MONO}" font-size="11" fill="${pal.muted}">${escXml(a.type)}</text>`);
      const typeW = measureTextPx(a.type, 11) + 18;
      parts.push(`<text x="${r1(x + typeW)}" y="${r1(ay + 14)}" text-anchor="start" font-family="${FONT_SANS}" font-size="11.5" font-weight="500" fill="${pal.fg}">${escXml(a.name)}</text>`);
      if (a.key) {
        parts.push(`<text x="${r1(x + ent.w - 10)}" y="${r1(ay + 14)}" text-anchor="end" font-family="${FONT_MONO}" font-size="10.5" font-weight="700" fill="${pal.accent}">${escXml(a.key)}</text>`);
      }
    });
  }

  parts.push("</g>");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join("")}</svg>`;
  return { svg, width, height, kind: "er", title: parsed.title || "" };
}

// =========================================================================
// Mindmap, Timeline, Gantt, GitGraph SVG Renderers
// =========================================================================

function renderMindmapSvg(parsed, pal) {
  const leafH = 40;
  const colGap = 46;
  const measureTree = (node, depth = 0, branchIdx = 0) => {
    const fs = depth === 0 ? 14 : depth === 1 ? 12.5 : 12;
    const lines = wrapLabelLines(node.label, 180, fs);
    const w = Math.max(72, Math.max(...lines.map((l) => measureTextPx(l, fs))) + 24);
    const h = Math.max(30, lines.length * (fs * 1.38) + 14);
    const children = node.children.map((ch, ci) => measureTree(ch, depth + 1, depth === 0 ? ci : branchIdx));
    const subH = children.length ? children.reduce((a, c) => a + c.subH, 0) + (children.length - 1) * 10 : Math.max(leafH, h);
    return { ...node, lines, fs, w, h, depth, branchIdx, children, subH };
  };
  const tree = measureTree(parsed.root);
  const placed = [];
  const place = (node, x, yTop) => {
    const cy = yTop + node.subH / 2;
    node.x = x; node.cy = cy;
    placed.push(node);
    let cyChild = yTop;
    for (const ch of node.children) {
      place(ch, x + node.w + colGap, cyChild);
      cyChild += ch.subH + 10;
    }
  };
  place(tree, 28, 24);

  const width = Math.max(320, Math.ceil(Math.max(...placed.map((n) => n.x + n.w)) + 32));
  const height = Math.max(140, Math.ceil(tree.subH + 48));
  const parts = [`<rect x="0" y="0" width="${width}" height="${height}" fill="${pal.canvasBg}"/>`];

  const drawLinks = (node) => {
    for (const ch of node.children) {
      const col = pal.series[ch.branchIdx % pal.series.length];
      const x1 = node.x + node.w;
      const y1 = node.cy;
      const x2 = ch.x;
      const y2 = ch.cy;
      const mx = (x1 + x2) / 2;
      parts.push(`<path d="M ${r1(x1)} ${r1(y1)} C ${r1(mx)} ${r1(y1)}, ${r1(mx)} ${r1(y2)}, ${r1(x2)} ${r1(y2)}" fill="none" stroke="${col}" stroke-width="1.8" stroke-opacity="0.75"/>`);
      drawLinks(ch);
    }
  };
  drawLinks(tree);

  for (const n of placed) {
    const col = n.depth === 0 ? pal.accent : pal.series[n.branchIdx % pal.series.length];
    const fill = n.depth === 0 ? col : pal.nodeFill;
    const fg = n.depth === 0 ? "#ffffff" : pal.fg;
    parts.push(
      `<rect x="${r1(n.x)}" y="${r1(n.cy - n.h / 2)}" width="${r1(n.w)}" height="${r1(n.h)}" rx="${n.depth === 0 ? 16 : 8}" fill="${fill}" stroke="${col}" stroke-width="1.5"/>`,
      renderTextLines(n.lines, n.x + n.w / 2, n.cy, n.fs, fg, { weight: n.depth <= 1 ? "600" : "500" }),
    );
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join("")}</svg>`;
  return { svg, width, height, kind: "mindmap", title: parsed.title || "" };
}

function renderTimelineSvg(parsed, pal) {
  const titleH = parsed.title ? 40 : 16;
  const colW = 166;
  const gap = 16;
  const padX = 26;
  const axisY = titleH + 54;
  const maxEvents = Math.max(1, ...parsed.periods.map((p) => p.events.length));
  const width = Math.max(360, padX * 2 + parsed.periods.length * colW + (parsed.periods.length - 1) * gap);
  const height = axisY + 34 + maxEvents * 54 + 20;

  const parts = [`<rect x="0" y="0" width="${width}" height="${height}" fill="${pal.canvasBg}"/>`];
  if (parsed.title) {
    parts.push(`<text x="${r1(width / 2)}" y="28" text-anchor="middle" font-family="${FONT_SANS}" font-size="15" font-weight="600" fill="${pal.fg}">${escXml(parsed.title)}</text>`);
  }
  parts.push(`<line x1="${padX}" y1="${axisY}" x2="${width - padX}" y2="${axisY}" stroke="${pal.border}" stroke-width="2.5"/>`);

  parsed.periods.forEach((p, pi) => {
    const col = pal.series[pi % pal.series.length];
    const x = padX + pi * (colW + gap);
    const cx = x + colW / 2;
    parts.push(
      `<rect x="${r1(x + 12)}" y="${r1(titleH + 6)}" width="${colW - 24}" height="30" rx="15" fill="${col}"/>`,
      `<text x="${r1(cx)}" y="${r1(titleH + 25)}" text-anchor="middle" font-family="${FONT_SANS}" font-size="12" font-weight="600" fill="#ffffff">${escXml(p.period)}</text>`,
      `<circle cx="${r1(cx)}" cy="${axisY}" r="5.5" fill="${col}" stroke="${pal.canvasBg}" stroke-width="2"/>`,
    );
    p.events.forEach((ev, ei) => {
      const ey = axisY + 22 + ei * 52;
      const lines = wrapLabelLines(ev, colW - 20, 11.5);
      parts.push(
        `<rect x="${r1(x)}" y="${r1(ey)}" width="${colW}" height="44" rx="6" fill="${pal.subgraphFill}" stroke="${pal.border}" stroke-width="1"/>`,
        renderTextLines(lines.slice(0, 2), cx, ey + 22, 11.5, pal.fg, { weight: "500" }),
      );
    });
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join("")}</svg>`;
  return { svg, width, height, kind: "timeline", title: parsed.title || "" };
}

function renderGanttSvg(parsed, pal) {
  const titleH = parsed.title ? 40 : 14;
  const labelW = Math.min(220, Math.max(120, ...parsed.tasks.map((t) => measureTextPx(t.label, 12))) + 24);
  const rowH = 30;
  // Compute simple logical timeline offsets
  const endById = new Map();
  let curStart = 0;
  const scheduled = parsed.tasks.map((t) => {
    const start = t.after && endById.has(t.after) ? endById.get(t.after) : curStart;
    const dur = Math.max(1, t.durDays || 3);
    const end = start + dur;
    if (t.id) endById.set(t.id, end);
    curStart = end;
    return { ...t, start, end };
  });
  const totalUnits = Math.max(5, ...scheduled.map((t) => t.end));
  const chartW = 480;
  const width = Math.ceil(labelW + chartW + 40);
  const height = Math.ceil(titleH + scheduled.length * rowH + 30);

  const parts = [`<rect x="0" y="0" width="${width}" height="${height}" fill="${pal.canvasBg}"/>`];
  if (parsed.title) {
    parts.push(`<text x="${r1(width / 2)}" y="26" text-anchor="middle" font-family="${FONT_SANS}" font-size="14.5" font-weight="600" fill="${pal.fg}">${escXml(parsed.title)}</text>`);
  }

  const secColors = new Map();
  scheduled.forEach((t, idx) => {
    if (!secColors.has(t.section)) secColors.set(t.section, pal.series[secColors.size % pal.series.length]);
    const col = t.tags.has("crit") ? pal.series[4] : t.tags.has("done") ? pal.muted : secColors.get(t.section);
    const y = titleH + idx * rowH;
    if (idx % 2 === 1) parts.push(`<rect x="12" y="${y}" width="${width - 24}" height="${rowH}" fill="${pal.subgraphFill}"/>`);
    parts.push(`<text x="${labelW - 10}" y="${r1(y + 19)}" text-anchor="end" font-family="${FONT_SANS}" font-size="11.5" fill="${pal.fg}">${escXml(t.label)}</text>`);
    const bx = labelW + (t.start / totalUnits) * chartW;
    const bw = Math.max(12, ((t.end - t.start) / totalUnits) * chartW);
    parts.push(`<rect x="${r1(bx)}" y="${r1(y + 6)}" width="${r1(bw)}" height="18" rx="4" fill="${col}" fill-opacity="0.88"/>`);
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join("")}</svg>`;
  return { svg, width, height, kind: "gantt", title: parsed.title || "" };
}

function renderGitGraphSvg(parsed, pal) {
  const laneH = 44;
  const stepW = 74;
  const padL = 104;
  const padT = parsed.title ? 46 : 24;
  const width = Math.max(340, padL + parsed.commits.length * stepW + 40);
  const height = padT + parsed.branches.length * laneH + 28;
  const laneY = (b) => padT + parsed.branches.indexOf(b) * laneH + laneH / 2;

  const parts = [`<rect x="0" y="0" width="${width}" height="${height}" fill="${pal.canvasBg}"/>`];
  if (parsed.title) {
    parts.push(`<text x="${r1(width / 2)}" y="26" text-anchor="middle" font-family="${FONT_SANS}" font-size="14.5" font-weight="600" fill="${pal.fg}">${escXml(parsed.title)}</text>`);
  }

  parsed.branches.forEach((b, bi) => {
    const col = pal.series[bi % pal.series.length];
    const y = laneY(b);
    parts.push(
      `<rect x="14" y="${r1(y - 11)}" width="78" height="22" rx="11" fill="${col}" fill-opacity="0.18" stroke="${col}" stroke-width="1"/>`,
      `<text x="53" y="${r1(y + 4)}" text-anchor="middle" font-family="${FONT_MONO}" font-size="11" font-weight="600" fill="${col}">${escXml(b)}</text>`,
      `<line x1="${padL}" y1="${r1(y)}" x2="${width - 28}" y2="${r1(y)}" stroke="${col}" stroke-width="2" stroke-opacity="0.35"/>`,
    );
  });

  const lastPos = new Map();
  parsed.commits.forEach((c, ci) => {
    const x = padL + ci * stepW + 24;
    const y = laneY(c.branch);
    const col = pal.series[parsed.branches.indexOf(c.branch) % pal.series.length];
    const prev = lastPos.get(c.branch);
    if (prev) parts.push(`<line x1="${r1(prev.x)}" y1="${r1(prev.y)}" x2="${r1(x)}" y2="${r1(y)}" stroke="${col}" stroke-width="2.4"/>`);
    if (c.mergeFrom && lastPos.has(c.mergeFrom)) {
      const mp = lastPos.get(c.mergeFrom);
      const mCol = pal.series[parsed.branches.indexOf(c.mergeFrom) % pal.series.length];
      parts.push(`<path d="M ${r1(mp.x)} ${r1(mp.y)} C ${r1((mp.x + x) / 2)} ${r1(mp.y)}, ${r1((mp.x + x) / 2)} ${r1(y)}, ${r1(x)} ${r1(y)}" fill="none" stroke="${mCol}" stroke-width="2" stroke-dasharray="4,2"/>`);
    }
    parts.push(`<circle cx="${r1(x)}" cy="${r1(y)}" r="7" fill="${c.type === "merge" ? pal.canvasBg : col}" stroke="${col}" stroke-width="2.5"/>`);
    if (c.id) {
      parts.push(`<text x="${r1(x)}" y="${r1(y + 20)}" text-anchor="middle" font-family="${FONT_MONO}" font-size="10" fill="${pal.muted}">${escXml(c.id)}</text>`);
    }
    if (c.tag) {
      const tw = measureTextPx(c.tag, 10) + 12;
      parts.push(
        `<rect x="${r1(x - tw / 2)}" y="${r1(y - 26)}" width="${r1(tw)}" height="16" rx="4" fill="${pal.noteFill}" stroke="${pal.noteStroke}" stroke-width="1"/>`,
        `<text x="${r1(x)}" y="${r1(y - 14.5)}" text-anchor="middle" font-family="${FONT_MONO}" font-size="9.5" font-weight="600" fill="${pal.fg}">${escXml(c.tag)}</text>`,
      );
    }
    lastPos.set(c.branch, { x, y });
  });

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join("")}</svg>`;
  return { svg, width, height, kind: "gitGraph", title: parsed.title || "" };
}

// =========================================================================
// Public Entrypoint: renderMermaidToSvg(code, theme)
// =========================================================================

export function renderMermaidToSvg(code, theme = {}) {
  const parsed = parseMermaidDiagram(code);
  if (!parsed) return null;
  const pal = buildPalette(theme);
  switch (parsed.kind) {
    case "flowchart":
    case "state":
      return renderFlowchartSvg(parsed, pal);
    case "xychart":
      return renderXYChartSvg(parsed, pal);
    case "sequence":
      return renderSequenceSvg(parsed, pal);
    case "pie":
      return renderPieSvg(parsed, pal);
    case "class":
      return renderClassSvg(parsed, pal);
    case "er":
      return renderErSvg(parsed, pal);
    case "mindmap":
      return renderMindmapSvg(parsed, pal);
    case "timeline":
      return renderTimelineSvg(parsed, pal);
    case "gantt":
      return renderGanttSvg(parsed, pal);
    case "gitGraph":
      return renderGitGraphSvg(parsed, pal);
    default:
      return null;
  }
}
