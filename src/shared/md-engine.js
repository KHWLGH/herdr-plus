import * as fs from "fs/promises";
import { appHome, exec } from "herdr";
import { dirName, isWindows, joinPath, toNativePath, toSlash } from "./utils.js";

function fnv1aHex(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= c + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

function readU16BE(u8, off) {
  return ((u8[off] << 8) | u8[off + 1]) >>> 0;
}
function readU16LE(u8, off) {
  return (u8[off] | (u8[off + 1] << 8)) >>> 0;
}
function readU32BE(u8, off) {
  return (((u8[off] << 24) >>> 0) + (u8[off + 1] << 16) + (u8[off + 2] << 8) + u8[off + 3]) >>> 0;
}
function readU32LE(u8, off) {
  return (u8[off] + (u8[off + 1] << 8) + (u8[off + 2] << 16) + ((u8[off + 3] << 24) >>> 0)) >>> 0;
}

function bytesToAscii(u8, max = 8192) {
  const len = Math.min(u8.length, max);
  let out = "";
  for (let i = 0; i < len; i++) out += String.fromCharCode(u8[i]);
  return out;
}

function base64ToBytes(b64) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const clean = String(b64 || "").replace(/[^A-Za-z0-9+/=]/g, "");
  const len = clean.length;
  const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const out = new Uint8Array(((len * 3) >> 2) - pad);
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const a = chars.indexOf(clean[i]);
    const b = chars.indexOf(clean[i + 1]);
    const c = chars.indexOf(clean[i + 2]);
    const d = chars.indexOf(clean[i + 3]);
    const n = (a << 18) | (b << 12) | ((c < 0 ? 0 : c) << 6) | (d < 0 ? 0 : d);
    out[p++] = (n >> 16) & 255;
    if (c >= 0 && p < out.length) out[p++] = (n >> 8) & 255;
    if (d >= 0 && p < out.length) out[p++] = n & 255;
  }
  return out;
}

export function parseImageDimensions(u8, ext, utf8Text = null) {
  const lower = String(ext || "").toLowerCase();
  try {
    if (lower === "svg") {
      const txt = utf8Text ?? bytesToAscii(u8, 8192);
      const vb = /viewBox\s*=\s*["']\s*[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(txt);
      if (vb && Number(vb[1]) > 0 && Number(vb[2]) > 0) {
        return { width: Number(vb[1]), height: Number(vb[2]) };
      }
      const w = /\bwidth\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(txt);
      const h = /\bheight\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(txt);
      if (w && h && Number(w[1]) > 0 && Number(h[1]) > 0) {
        return { width: Number(w[1]), height: Number(h[1]) };
      }
      return { width: 800, height: 420 };
    }
    if (!u8 || u8.length < 16) return { width: 800, height: 450 };
    // PNG
    if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47 && u8.length >= 24) {
      const width = readU32BE(u8, 16);
      const height = readU32BE(u8, 20);
      if (width > 0 && height > 0) return { width, height };
    }
    // GIF
    if (u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46 && u8.length >= 10) {
      const width = readU16LE(u8, 6);
      const height = readU16LE(u8, 8);
      if (width > 0 && height > 0) return { width, height };
    }
    // BMP
    if (u8[0] === 0x42 && u8[1] === 0x4d && u8.length >= 26) {
      const width = readU32LE(u8, 18);
      const height = Math.abs((readU32LE(u8, 22) | 0));
      if (width > 0 && height > 0) return { width, height };
    }
    // WEBP
    if (u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 && u8.length >= 30) {
      const chunk = String.fromCharCode(u8[12], u8[13], u8[14], u8[15]);
      if (chunk === "VP8X") {
        const width = 1 + (u8[24] | (u8[25] << 8) | (u8[26] << 16));
        const height = 1 + (u8[27] | (u8[28] << 8) | (u8[29] << 16));
        return { width, height };
      }
      if (chunk === "VP8 " && u8.length >= 30) {
        const width = readU16LE(u8, 26) & 0x3fff;
        const height = readU16LE(u8, 28) & 0x3fff;
        if (width > 0 && height > 0) return { width, height };
      }
      if (chunk === "VP8L" && u8.length >= 25) {
        const b = readU32LE(u8, 21);
        const width = (b & 0x3fff) + 1;
        const height = ((b >> 14) & 0x3fff) + 1;
        return { width, height };
      }
    }
    // JPEG
    if (u8[0] === 0xff && u8[1] === 0xd8) {
      let i = 2;
      while (i + 9 < u8.length) {
        if (u8[i] !== 0xff) { i++; continue; }
        const marker = u8[i + 1];
        if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        const segLen = readU16BE(u8, i + 2);
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          const height = readU16BE(u8, i + 5);
          const width = readU16BE(u8, i + 7);
          if (width > 0 && height > 0) return { width, height };
        }
        if (segLen < 2) break;
        i += 2 + segLen;
      }
    }
  } catch {}
  return { width: 800, height: 450 };
}

function guessExt(src) {
  const clean = String(src || "").split("?")[0].split("#")[0];
  const m = /\.([A-Za-z0-9]{2,5})$/.exec(clean);
  return m ? m[1].toLowerCase() : "png";
}

export async function stageImageToAppCache(srcPathOrUrl, baseDir, on = null) {
  const raw = String(srcPathOrUrl ?? "").trim();
  if (!raw) throw new Error("Empty image source");
  const isRemoteUrl = /^https?:\/\//i.test(raw);
  const resolved = isRemoteUrl ? raw : joinPath(baseDir, raw);
  const ext = guessExt(resolved);
  const hash = fnv1aHex(`v2:${on ?? "local"}:${resolved}`);
  const relDir = "data/plus-viewer/media";
  const relPath = `${relDir}/${hash}.${ext}`;
  const cacheDir = `${toSlash(appHome())}/${relDir}`;
  const dstPath = `${cacheDir}/${hash}.${ext}`;

  await fs.mkdir(cacheDir, { recursive: true });

  let bytes = null;
  if (isRemoteUrl) {
    if (isWindows()) {
      const dstWin = toNativePath(dstPath).replace(/'/g, "''");
      const urlEsc = resolved.replace(/'/g, "''");
      const r = await exec("powershell", [
        "-NoProfile",
        "-Command",
        `Invoke-WebRequest -UseBasicParsing -Uri '${urlEsc}' -OutFile '${dstWin}'`,
      ]);
      if (r.code !== 0) throw new Error(r.stderr || "Download image failed");
    } else {
      const r = await exec("curl", ["-fsSL", "-o", dstPath, resolved]);
      if (r.code !== 0) throw new Error(r.stderr || "Download image failed");
    }
    bytes = await fs.readFile(dstPath);
  } else if (on) {
    const r = await exec("base64", [resolved], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot read remote image");
    const cleanB64 = r.stdout.replace(/[^A-Za-z0-9+/=]/g, "");
    if (isWindows()) {
      const dstWin = toNativePath(dstPath).replace(/'/g, "''");
      const ps = `[IO.File]::WriteAllBytes('${dstWin}', [Convert]::FromBase64String('${cleanB64}'))`;
      const wr = await exec("powershell", ["-NoProfile", "-Command", ps]);
      if (wr.code !== 0) throw new Error(wr.stderr || "Write remote image failed");
      bytes = await fs.readFile(dstPath);
    } else {
      bytes = base64ToBytes(cleanB64);
      await fs.writeFile(dstPath, bytes);
    }
  } else {
    if (isWindows()) {
      const srcWin = toNativePath(resolved).replace(/'/g, "''");
      const dstWin = toNativePath(dstPath).replace(/'/g, "''");
      const r = await exec("powershell", [
        "-NoProfile",
        "-Command",
        `Copy-Item -LiteralPath '${srcWin}' -Destination '${dstWin}' -Force`,
      ]);
      if (r.code !== 0) throw new Error(r.stderr || "Copy image failed");
      bytes = await fs.readFile(dstPath);
    } else {
      const r = await exec("cp", [resolved, dstPath]);
      if (r.code !== 0) throw new Error(r.stderr || "Copy image failed");
      bytes = await fs.readFile(dstPath);
    }
  }

  const utf8 = ext === "svg" ? bytesToAscii(bytes, 8192) : null;
  const dims = parseImageDimensions(bytes, ext, utf8);
  return {
    relPath,
    absPath: dstPath,
    width: dims.width,
    height: dims.height,
    byteLength: bytes.length,
    source: resolved,
  };
}

function splitInlineImagesFromLine(line) {
  const segments = [];
  const re = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)|<img\b[^>]*>/gi;
  let last = 0;
  let m;
  while ((m = re.exec(line)) !== null) {
    const before = line.slice(last, m.index).trim();
    if (before) segments.push({ type: "prose_line", text: before });
    if (m[2] !== undefined) {
      segments.push({ type: "image", alt: m[1] || "", src: m[2], title: m[3] || "" });
    } else {
      const tag = m[0];
      const srcM = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag);
      const altM = /\balt\s*=\s*["']([^"']*)["']/i.exec(tag);
      if (srcM) segments.push({ type: "image", alt: altM?.[1] || "", src: srcM[1], title: "" });
    }
    last = m.index + m[0].length;
  }
  const tail = line.slice(last).trim();
  if (tail && segments.length > 0) segments.push({ type: "prose_line", text: tail });
  return segments.length ? segments : null;
}

function isTableSeparator(line) {
  return /^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$/.test(line);
}

function splitTableRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s
    .replace(/\\\|/g, "\u0001")
    .split("|")
    .map((c) => c.replace(/\u0001/g, "|").trim());
}

export function parseMarkdownBlocks(mdText) {
  const lines = String(mdText ?? "").replace(/\r\n/g, "\n").split("\n");
  const blocks = [];
  const headings = [];
  let proseBuf = [];

  const flushProse = () => {
    const text = proseBuf.join("\n").replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, "");
    if (text) blocks.push({ type: "prose", text });
    proseBuf = [];
  };

  let i = 0;

  // YAML frontmatter
  if (lines.length >= 3 && lines[0].trim() === "---") {
    let end = -1;
    const limit = Math.min(lines.length - 1, 40);
    for (let j = 1; j <= limit; j++) {
      if (lines[j].trim() === "---") {
        end = j;
        break;
      }
    }
    if (end > 0) {
      const entries = [];
      for (let j = 1; j < end; j++) {
        const ln = lines[j].trim();
        if (!ln || ln.startsWith("#")) continue;
        const colon = ln.indexOf(":");
        if (colon > 0) {
          entries.push([ln.slice(0, colon).trim(), ln.slice(colon + 1).trim()]);
        }
      }
      if (entries.length) blocks.push({ type: "frontmatter", entries });
      i = end + 1;
    }
  }

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fenceM = /^\s*(```+|~~~+)(.*)$/.exec(line);
    if (fenceM) {
      flushProse();
      const fenceChar = fenceM[1][0];
      const fenceLen = fenceM[1].length;
      const lang = fenceM[2].trim();
      const codeLines = [];
      i++;
      while (i < lines.length) {
        const endM = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
        if (endM.test(lines[i])) { i++; break; }
        codeLines.push(lines[i]);
        i++;
      }
      blocks.push({ type: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    // HTML comment block (outside code blocks)
    if (line.trim().startsWith("<!--")) {
      flushProse();
      if (line.includes("-->")) {
        i++;
        continue;
      }
      i++;
      while (i < lines.length && !lines[i].includes("-->")) i++;
      i++;
      continue;
    }

    const cleanLine = line.replace(/<!--.*?-->/g, "");

    // Horizontal rule
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(cleanLine)) {
      flushProse();
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // ATX Heading
    const headM = /^(#{1,6})\s+(.+?)\s*#*$/.exec(cleanLine);
    if (headM) {
      flushProse();
      const level = headM[1].length;
      const text = headM[2].trim();
      const idx = blocks.length;
      blocks.push({ type: "heading", level, text, line: i + 1 });
      headings.push({ level, text, blockIndex: idx, line: i + 1 });
      i++;
      continue;
    }

    // GitHub Alert Blockquote (> [!NOTE] ...)
    const alertM = /^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(cleanLine);
    if (alertM) {
      flushProse();
      const alertType = alertM[1].toUpperCase();
      const bodyLines = [];
      if (alertM[2].trim()) bodyLines.push(alertM[2].trim());
      i++;
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        bodyLines.push(lines[i].replace(/^\s*>\s?/, "").replace(/<!--.*?-->/g, ""));
        i++;
      }
      blocks.push({ type: "alert", alertType, body: bodyLines.join("\n").trim() });
      continue;
    }

    // GFM Table
    if (i + 1 < lines.length && cleanLine.includes("|") && isTableSeparator(lines[i + 1])) {
      flushProse();
      const headers = splitTableRow(cleanLine);
      const sepCells = splitTableRow(lines[i + 1]);
      const aligns = sepCells.map((c) => {
        if (c.startsWith(":") && c.endsWith(":")) return "center";
        if (c.endsWith(":")) return "right";
        return "left";
      });
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        rows.push(splitTableRow(lines[i].replace(/<!--.*?-->/g, "")));
        i++;
      }
      blocks.push({ type: "table", headers, aligns, rows });
      continue;
    }

    // Images (standalone or embedded in a line)
    if (cleanLine.includes("![") || /<img\b/i.test(cleanLine)) {
      const segs = splitInlineImagesFromLine(cleanLine);
      if (segs) {
        for (const s of segs) {
          if (s.type === "prose_line") proseBuf.push(s.text);
          else {
            flushProse();
            blocks.push(s);
          }
        }
        i++;
        continue;
      }
    }

    proseBuf.push(cleanLine);
    i++;
  }
  flushProse();

  return { blocks, headings };
}

export function resolveRelativeLink(url, currentFileAbsPath) {
  if (!url) return { kind: "empty" };
  if (/^https?:\/\//i.test(url)) return { kind: "web", url };
  if (url.startsWith("#")) return { kind: "anchor", anchor: url.slice(1) };
  const cleanUrl = url.split("#")[0].split("?")[0];
  const base = dirName(currentFileAbsPath);
  const abs = joinPath(base, decodeURIComponent(cleanUrl));
  return { kind: "file", path: abs };
}
