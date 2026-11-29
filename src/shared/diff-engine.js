const untab = (text) =>
  String(text ?? "").replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - ((s.length - 1) % 4) + 4));

const HUNK_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@(.*)$/;

export function parseUnifiedDiff(rawDiffText) {
  const lines = String(rawDiffText ?? "").replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const hunks = [];
  let current = null;
  let oldNo = 0;
  let newNo = 0;

  for (const raw of lines) {
    if (raw.startsWith("@@")) {
      const m = HUNK_RE.exec(raw);
      if (m) {
        oldNo = Number(m[1]);
        newNo = Number(m[3]);
        current = {
          index: hunks.length,
          header: raw,
          oldStart: oldNo,
          oldLines: m[2] !== undefined ? Number(m[2]) : 1,
          newStart: newNo,
          newLines: m[4] !== undefined ? Number(m[4]) : 1,
          funcContext: (m[5] || "").trim(),
          rawLines: [],
          rows: [],
        };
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
      current.rawLines.push(raw);
      const text = untab(raw.slice(1));
      if (kind === "-") {
        current.rows.push({ kind: "-", oldNo: oldNo++, newNo: null, text, raw });
      } else if (kind === "+") {
        current.rows.push({ kind: "+", oldNo: null, newNo: newNo++, text, raw });
      } else {
        current.rows.push({ kind: " ", oldNo: oldNo++, newNo: newNo++, text, raw });
      }
    }
  }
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
  if (delText === addText) {
    return {
      left: delText ? [{ text: delText, changed: false }] : [],
      right: addText ? [{ text: addText, changed: false }] : [],
    };
  }
  const a = tokenizeWords(delText);
  const b = tokenizeWords(addText);
  if (a.length > 160 || b.length > 160 || a.length === 0 || b.length === 0) {
    return {
      left: delText ? [{ text: delText, changed: true }] : [],
      right: addText ? [{ text: addText, changed: true }] : [],
    };
  }
  const n = a.length;
  const m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
    }
  }
  const leftChanged = new Array(n).fill(true);
  const rightChanged = new Array(m).fill(true);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      leftChanged[i] = false;
      rightChanged[j] = false;
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return {
    left: mergeSpans(a, leftChanged),
    right: mergeSpans(b, rightChanged),
  };
}

export function buildSideBySideRows(hunks) {
  const out = [];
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
        if (d && a) {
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

export function buildUnifiedRows(hunks) {
  const out = [];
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
        dels.push({ ...rows[i] });
        i++;
      }
      while (i < rows.length && rows[i].kind === "+") {
        adds.push({ ...rows[i] });
        i++;
      }
      const paired = Math.min(dels.length, adds.length);
      for (let k = 0; k < paired; k++) {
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
    hunk.header,
    ...hunk.rawLines,
  ];
  return lines.join("\n") + "\n";
}

const SYNTAX_RE = /\/\/.*$|#.*$|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|return|if|else|for|while|switch|case|break|continue|import|export|from|default|class|extends|async|await|try|catch|finally|throw|new|typeof|true|false|null|undefined|fn|pub|struct|enum|impl|match|use|mod|def|elif|with|as|in|not|and|or)\b|\b\d+(?:\.\d+)?\b/gm;

export function tokenizeCodeSyntax(text) {
  if (!text) return [{ text: " ", role: "plain" }];
  if (text.length > 500) return [{ text, role: "plain" }];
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
  return spans.length ? spans : [{ text: " ", role: "plain" }];
}
