import { lruSet } from "./perf-guard.js";

function untab(text) {
  let tab = text.indexOf("\t");
  if (tab === -1) return text;
  let out = "";
  let start = 0;
  while (tab !== -1) {
    const chunk = text.slice(start, tab);
    out += chunk + " ".repeat(4 - (chunk.length % 4));
    start = tab + 1;
    tab = text.indexOf("\t", start);
  }
  return out + text.slice(start);
}

const HUNK_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/;

export function parseUnifiedDiff(rawDiffText, { maxBytes = 600000, maxLines = 6000 } = {}) {
  const text = String(rawDiffText ?? "");
  const cutAt = text.length > maxBytes ? text.slice(0, maxBytes).lastIndexOf("\n") + 1 : text.length;
  const lines = text.slice(0, cutAt).replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const hunks = [];
  let truncated = cutAt < text.length;
  let rowCount = 0;
  let current = null;
  let oldNo = 0;
  let newNo = 0;

  for (const raw of lines) {
    if (raw.startsWith("@@")) {
      const header = raw.length > 4000 ? raw.slice(0, 4000) + "…" : raw;
      const m = HUNK_RE.exec(header);
      if (m) {
        if (rowCount >= maxLines) {
          truncated = true;
          break;
        }
        oldNo = Number(m[1]);
        newNo = Number(m[3]);
        current = {
          index: hunks.length,
          header,
          oldStart: oldNo,
          oldLines: m[2] !== undefined ? Number(m[2]) : 1,
          newStart: newNo,
          newLines: m[4] !== undefined ? Number(m[4]) : 1,
          funcContext: (m[5] || "").trim(),
          rawLines: [],
          rows: [],
        };
        if (header !== raw) {
          current.rawHeader = raw;
          truncated = true;
        }
        hunks.push(current);
        continue;
      }
    }
    if (!current) continue;
    if (raw.startsWith("\\ No newline at end of file")) {
      current.rawLines.push(raw);
      continue;
    }
    const kind = raw[0];
    if (kind === "-" || kind === "+" || kind === " ") {
      if (rowCount >= maxLines) {
        current.truncated = true;
        truncated = true;
        break;
      }
      rowCount++;
      // Keep the original patch line for hunk actions even when the display is shortened.
      current.rawLines.push(raw);
      let text = untab(raw.slice(1, 4001));
      if (raw.length > 4001 || text.length > 4000) {
        text = text.slice(0, 4000) + "…";
        truncated = true;
      }
      if (kind === "-") {
        current.rows.push({ kind: "-", oldNo: oldNo++, newNo: null, text, raw });
      } else if (kind === "+") {
        current.rows.push({ kind: "+", oldNo: null, newNo: newNo++, text, raw });
      } else {
        current.rows.push({ kind: " ", oldNo: oldNo++, newNo: newNo++, text, raw });
      }
    }
  }
  if (cutAt < text.length && current) {
    const missingRows = oldNo - current.oldStart < current.oldLines || newNo - current.newStart < current.newLines;
    if (missingRows || text.startsWith("\\ No newline at end of file", cutAt)) current.truncated = true;
  }
  hunks.truncated = truncated;
  return hunks;
}

function tokenizeWords(text) {
  if (!text) return [];
  return text.match(/(\s+|[A-Za-z0-9_$]+|[^\sA-Za-z0-9_$])/g) ?? [text];
}

function mergeSpans(tokens, flags) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    const ch = Boolean(flags[i]);
    if (out.length && out[out.length - 1].changed === ch) {
      out[out.length - 1].text += tokens[i];
    } else {
      out.push({ text: tokens[i], changed: ch });
    }
  }
  return out;
}

export function computeIntraLineTokens(delText, addText) {
  if (delText.length > 280 || addText.length > 280) {
    return {
      left: delText ? [{ text: delText, changed: true }] : [],
      right: addText ? [{ text: addText, changed: true }] : [],
    };
  }
  if (delText === addText) {
    return {
      left: delText ? [{ text: delText, changed: false }] : [],
      right: addText ? [{ text: addText, changed: false }] : [],
    };
  }
  const a = tokenizeWords(delText);
  const b = tokenizeWords(addText);
  let start = 0;
  let endA = a.length;
  let endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const leftChanged = new Array(a.length).fill(false).fill(true, start, endA);
  const rightChanged = new Array(b.length).fill(false).fill(true, start, endB);
  const n = endA - start;
  const m = endB - start;
  if (n > 0 && m > 0 && n <= 96 && m <= 96) {
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        if (a[start + i] === b[start + j]) dp[i][j] = dp[i + 1][j + 1] + 1;
        else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) {
        leftChanged[start + i] = false;
        rightChanged[start + j] = false;
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        i++;
      } else {
        j++;
      }
    }
  }
  return {
    left: mergeSpans(a, leftChanged),
    right: mergeSpans(b, rightChanged),
  };
}

export function buildSideBySideRows(hunks, { maxIntraLines = 220 } = {}) {
  const out = [];
  let intraCount = 0;
  for (const hunk of hunks) {
    out.push({ type: "hunk", hunk });
    const rows = hunk.rows;
    let i = 0;
    while (i < rows.length) {
      const row = rows[i];
      if (row.kind === " ") {
        out.push({
          type: "pair",
          hunkIndex: hunk.index,
          left: { kind: " ", no: row.oldNo, text: row.text, tokens: null },
          right: { kind: " ", no: row.newNo, text: row.text, tokens: null },
        });
        i++;
        continue;
      }
      const dels = [];
      const adds = [];
      while (i < rows.length && rows[i].kind === "-") {
        dels.push(rows[i]);
        i++;
      }
      while (i < rows.length && rows[i].kind === "+") {
        adds.push(rows[i]);
        i++;
      }
      const pairCount = Math.max(dels.length, adds.length);
      for (let k = 0; k < pairCount; k++) {
        const d = dels[k] ?? null;
        const a = adds[k] ?? null;
        let leftTokens = null;
        let rightTokens = null;
        if (d && a && intraCount < maxIntraLines) {
          intraCount++;
          const intra = computeIntraLineTokens(d.text, a.text);
          leftTokens = intra.left;
          rightTokens = intra.right;
        }
        out.push({
          type: "pair",
          hunkIndex: hunk.index,
          left: d ? { kind: "-", no: d.oldNo, text: d.text, tokens: leftTokens } : null,
          right: a ? { kind: "+", no: a.newNo, text: a.text, tokens: rightTokens } : null,
        });
      }
    }
  }
  return out;
}

export function buildUnifiedRows(hunks, { maxIntraLines = 220 } = {}) {
  const out = [];
  let intraCount = 0;
  for (const hunk of hunks) {
    out.push({ type: "hunk", hunk });
    const rows = hunk.rows;
    let i = 0;
    while (i < rows.length) {
      if (rows[i].kind === " ") {
        out.push({ type: "line", hunkIndex: hunk.index, ...rows[i], tokens: null });
        i++;
        continue;
      }
      const dels = [];
      const adds = [];
      while (i < rows.length && rows[i].kind === "-") {
        dels.push({ ...rows[i], tokens: null });
        i++;
      }
      while (i < rows.length && rows[i].kind === "+") {
        adds.push({ ...rows[i], tokens: null });
        i++;
      }
      const paired = Math.min(dels.length, adds.length);
      for (let k = 0; k < paired && intraCount < maxIntraLines; k++) {
        intraCount++;
        const intra = computeIntraLineTokens(dels[k].text, adds[k].text);
        dels[k].tokens = intra.left;
        adds[k].tokens = intra.right;
      }
      for (const d of dels) out.push({ type: "line", hunkIndex: hunk.index, ...d });
      for (const a of adds) out.push({ type: "line", hunkIndex: hunk.index, ...a });
    }
  }
  return out;
}

export function buildHunkPatch(fileRelPath, hunk) {
  const clean = String(fileRelPath ?? "").replace(/\\/g, "/");
  const lines = [
    `diff --git a/${clean} b/${clean}`,
    `--- a/${clean}`,
    `+++ b/${clean}`,
    hunk.rawHeader ?? hunk.header,
    ...hunk.rawLines,
  ];
  return lines.join("\n") + "\n";
}

const SYNTAX_RE = /\/\/.*$|#.*$|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|return|if|else|for|while|switch|case|break|continue|import|export|from|default|class|extends|async|await|try|catch|finally|throw|new|typeof|true|false|null|undefined|fn|pub|struct|enum|impl|match|use|mod|def|elif|with|as|in|not|and|or)\b|\b\d+(?:\.\d+)?\b/gm;
const SYNTAX_CACHE = new Map();

export function tokenizeCodeSyntax(text) {
  if (!text) return [{ text: " ", role: "plain" }];
  if (text.length > 500) return [{ text, role: "plain" }];
  const cached = SYNTAX_CACHE.get(text);
  if (cached) {
    lruSet(SYNTAX_CACHE, text, cached, 800);
    return cached;
  }
  const spans = [];
  let last = 0;
  SYNTAX_RE.lastIndex = 0;
  let m;
  while ((m = SYNTAX_RE.exec(text)) !== null) {
    if (m.index > last) spans.push({ text: text.slice(last, m.index), role: "plain" });
    const tok = m[0];
    let role = "keyword";
    if (tok.startsWith("//") || tok.startsWith("#") || tok.startsWith("/*")) role = "comment";
    else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) role = "string";
    else if (/^\d/.test(tok)) role = "number";
    spans.push({ text: tok, role });
    last = m.index + tok.length;
  }
  if (last < text.length) spans.push({ text: text.slice(last), role: "plain" });
  lruSet(SYNTAX_CACHE, text, spans, 800);
  return spans;
}
