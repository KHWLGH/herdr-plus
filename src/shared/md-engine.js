import * as fs from "fs/promises";
import { appHome, exec, readTextFile } from "herdr";
import { execPwsh, isWindowsExec, joinPath, toNativePath, toSlash } from "./utils.js";
import { tr } from "./i18n.js";
import { lruSet } from "./perf-guard.js";
import { renderMermaidToSvg } from "./mermaid-svg.js";

const CACHE_VER = "v6";
const REL_MEDIA_DIR = "data/plus-viewer/media";
const MAX_ASSET_SAFE_BYTES = 15 * 1024 * 1024;
const MAX_TRANSCODED_PNG_BYTES = 14 * 1024 * 1024;
const TRANSCODE_MAX_EDGE = 2560;

export const IMAGE_EXTS = new Set([
  "png", "apng", "jpg", "jpeg", "jpe", "jfif", "webp", "gif", "svg",
  "bmp", "dib", "ico", "cur", "tif", "tiff",
  "avif", "heic", "heif", "jxl",
  "dds", "tga", "qoi", "psd", "exr", "hdr", "jxr", "wdp", "hdp", "kra", "ora",
  "pbm", "pgm", "ppm", "pam", "pnm",
  "cr2", "cr3", "nef", "arw", "dng", "raf", "orf", "rw2", "pef", "srw", "rwl",
]);
const KNOWN_EXTS = IMAGE_EXTS;
const RAW_EXTS = new Set(["cr2", "cr3", "nef", "arw", "dng", "raf", "orf", "rw2", "pef", "srw", "rwl"]);
const GPUI_DIRECT_EXTS = new Set(["png", "jpg", "gif", "svg"]);
const GPUI_NATIVE_FALLBACK_EXTS = new Set([
  "webp", "bmp", "ico", "tif", "tga", "dds", "exr", "hdr", "pnm", "ppm", "pgm", "pbm", "pam", "qoi",
]);

const MEM_CACHE = new Map();
const IN_FLIGHT = new Map();
const MERMAID_MEM_CACHE = new Map();
const MERMAID_IN_FLIGHT = new Map();
let cleanedOnce = false;
let pilCmdState = null;

function createConcurrencyLimiter(limit) {
  let active = 0;
  const queue = [];
  return function runLimited(fn) {
    return new Promise((resolve, reject) => {
      const run = async () => {
        active++;
        try {
          resolve(await fn());
        } catch (e) {
          reject(e);
        } finally {
          active--;
          const next = queue.shift();
          if (next) next();
        }
      };
      if (active < limit) run();
      else queue.push(run);
    });
  };
}

const withLocalConcurrency = createConcurrencyLimiter(4);
const withRemoteConcurrency = createConcurrencyLimiter(4);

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

function bytesFingerprint(u8) {
  const len = u8?.length ?? 0;
  let h1 = (0x811c9dc5 ^ len) >>> 0;
  let h2 = (0x01000193 ^ (len * 31)) >>> 0;
  if (len > 0) {
    // Hash head, tail, and up to 2048 evenly spaced samples (fast even for 20MB PNGs)
    const head = Math.min(len, 512);
    for (let i = 0; i < head; i++) {
      h1 = Math.imul(h1 ^ u8[i], 0x01000193) >>> 0;
    }
    const step = Math.max(1, Math.floor(len / 2048));
    for (let i = 0; i < len; i += step) {
      h2 = Math.imul(h2 ^ (u8[i] + (i & 0xff)), 0x85ebca6b) >>> 0;
    }
    const tailStart = Math.max(head, len - 256);
    for (let i = tailStart; i < len; i++) {
      h1 = Math.imul(h1 ^ u8[i], 0x01000193) >>> 0;
    }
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
  if (!u8 || !u8.length) return "";
  const len = Math.min(u8.length, max);
  let out = "";
  for (let i = 0; i < len; i++) out += String.fromCharCode(u8[i]);
  return out;
}

function normalizeExt(ext) {
  const lower = String(ext || "").trim().toLowerCase().replace(/^\./, "");
  if (!lower) return "";
  if (lower === "jpeg" || lower === "jpe" || lower === "jfif") return "jpg";
  if (lower === "apng") return "png";
  if (lower === "tiff") return "tif";
  return KNOWN_EXTS.has(lower) ? lower : "";
}

function rawExtFromSrc(src) {
  const clean = String(src || "").split("?")[0].split("#")[0];
  const m = /\.([A-Za-z0-9]{2,5})$/.exec(clean);
  return m ? m[1].toLowerCase() : "";
}

function resolveOrigExt(hintExt, realExt) {
  const hint = String(hintExt || "").toLowerCase();
  if (hint === "apng" && realExt === "png") return "apng";
  if (hint === "heif" && realExt === "heic") return "heif";
  return realExt;
}

function findAsciiSeq(u8, seq, maxScan = 65536) {
  if (!u8 || u8.length < seq.length) return -1;
  const limit = Math.min(u8.length - seq.length, maxScan);
  const codes = [];
  for (let i = 0; i < seq.length; i++) codes.push(seq.charCodeAt(i));
  outer: for (let i = 0; i <= limit; i++) {
    if (u8[i] !== codes[0]) continue;
    for (let j = 1; j < codes.length; j++) {
      if (u8[i + j] !== codes[j]) continue outer;
    }
    return i;
  }
  return -1;
}

export function detectImageFormat(u8, fallbackExt = "png") {
  const normFallback = normalizeExt(fallbackExt) || "png";
  if (!u8 || u8.length < 4) return normFallback;

  // 1. PNG / APNG
  if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) return "png";
  // 2. JPEG
  if (u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return "jpg";
  // 3. GIF
  if (u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x38) return "gif";
  // 4. WEBP (RIFF....WEBP)
  if (
    u8.length >= 12 &&
    u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&
    u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50
  ) {
    return "webp";
  }
  // 5. BMP
  if (u8[0] === 0x42 && u8[1] === 0x4d) return "bmp";
  // 6. ICO
  if (u8[0] === 0x00 && u8[1] === 0x00 && u8[2] === 0x01 && u8[3] === 0x00) return "ico";
  // 7. CUR
  if (u8[0] === 0x00 && u8[1] === 0x00 && u8[2] === 0x02 && u8[3] === 0x00) return "cur";
  // 8. JPEG XR (WDP / HDP / JXR)
  if (u8[0] === 0x49 && u8[1] === 0x49 && u8[2] === 0xbc && u8[3] === 0x01) return "jxr";
  // 9. TIFF & TIFF-container Camera RAW (CR2 / NEF / ARW / DNG / ORF / RW2 / PEF / SRW / RWL)
  if (
    (u8[0] === 0x49 && u8[1] === 0x49 && u8[2] === 0x2a && u8[3] === 0x00) ||
    (u8[0] === 0x4d && u8[1] === 0x4d && u8[2] === 0x00 && u8[3] === 0x2a) ||
    (u8[0] === 0x49 && u8[1] === 0x49 && u8[2] === 0x52 && u8[3] === 0x4f) ||
    (u8[0] === 0x49 && u8[1] === 0x49 && u8[2] === 0x55 && u8[3] === 0x00)
  ) {
    return RAW_EXTS.has(normFallback) ? normFallback : "tif";
  }
  // 10. Fujifilm RAF
  if (u8.length >= 15 && bytesToAscii(u8, 15) === "FUJIFILMCCD-RAW") return "raf";
  // 11. ISO BMFF ftyp box (AVIF / HEIC / HEIF / CR3)
  if (u8.length >= 16 && u8[4] === 0x66 && u8[5] === 0x74 && u8[6] === 0x79 && u8[7] === 0x70) {
    const rawBoxLen = readU32BE(u8, 0);
    const boxEnd = Math.min(u8.length, rawBoxLen >= 16 ? Math.min(rawBoxLen, 256) : u8.length);
    const brands = [String.fromCharCode(u8[8], u8[9], u8[10], u8[11])];
    for (let i = 16; i + 4 <= boxEnd; i += 4) {
      brands.push(String.fromCharCode(u8[i], u8[i + 1], u8[i + 2], u8[i + 3]));
    }
    if (brands.some((b) => b === "avif" || b === "avis")) return "avif";
    if (brands.some((b) => b === "crx ")) return "cr3";
    if (brands.some((b) => b === "heic" || b === "heix" || b === "hevc" || b === "hevx")) return "heic";
    if (brands.some((b) => b === "mif1" || b === "msf1" || b === "heif")) return "heif";
  }
  // 12. JPEG XL (codestream or ISOBMFF container)
  if (
    (u8[0] === 0xff && u8[1] === 0x0a) ||
    (u8.length >= 12 &&
      u8[0] === 0x00 && u8[1] === 0x00 && u8[2] === 0x00 && u8[3] === 0x0c &&
      u8[4] === 0x4a && u8[5] === 0x58 && u8[6] === 0x4c && u8[7] === 0x20 &&
      u8[8] === 0x0d && u8[9] === 0x0a && u8[10] === 0x87 && u8[11] === 0x0a)
  ) {
    return "jxl";
  }
  // 13. OpenEXR
  if (u8[0] === 0x76 && u8[1] === 0x2f && u8[2] === 0x31 && u8[3] === 0x01) return "exr";
  // 14. DDS
  if (u8[0] === 0x44 && u8[1] === 0x44 && u8[2] === 0x53 && u8[3] === 0x20) return "dds";
  // 15. QOI
  if (u8[0] === 0x71 && u8[1] === 0x6f && u8[2] === 0x69 && u8[3] === 0x66) return "qoi";
  // 16. PSD
  if (u8[0] === 0x38 && u8[1] === 0x42 && u8[2] === 0x50 && u8[3] === 0x53) return "psd";
  // 17. Radiance HDR
  if (/^#\?(?:RADIANCE|RGBE)\b/.test(bytesToAscii(u8, 16))) return "hdr";
  // 18. ZIP-based Krita / OpenRaster
  if (u8[0] === 0x50 && u8[1] === 0x4b && u8[2] === 0x03 && u8[3] === 0x04 && (normFallback === "kra" || normFallback === "ora")) {
    return normFallback;
  }
  // 19. Netpbm PNM (P1..P7)
  if (
    u8[0] === 0x50 &&
    u8[1] >= 0x31 && u8[1] <= 0x37 &&
    (u8[2] === 0x0a || u8[2] === 0x0d || u8[2] === 0x20 || u8[2] === 0x09)
  ) {
    return ["pbm", "pgm", "ppm", "pam", "pnm"].includes(normFallback) ? normFallback : "pnm";
  }
  // 20. Headerless DIB
  if (normFallback === "dib" && u8.length >= 16) {
    const hdrSize = readU32LE(u8, 0);
    if (hdrSize === 12 || hdrSize === 40 || hdrSize === 52 || hdrSize === 56 || hdrSize === 108 || hdrSize === 124) {
      return "dib";
    }
  }

  // 21. Text-based formats: SVG vs HTML error pages
  const head = bytesToAscii(u8, 2048).replace(/^\uFEFF/, "").trimStart();
  if (/^<(?:!doctype\s+html|html\b|head\b|body\b)/i.test(head)) return "html";
  if (/^(?:<\?xml\b|<!--[\s\S]*?-->\s*|<svg\b)/i.test(head) && /<svg\b/i.test(head)) return "svg";
  if (/<svg\b[^>]*xmlns=/i.test(head)) return "svg";

  return normFallback;
}

export function parseImageDimensions(u8, ext, utf8Text = null) {
  const lower = String(ext || "").toLowerCase();
  try {
    if (lower === "svg") {
      const txt = utf8Text ?? bytesToAscii(u8, 12288);
      const openSvg = /<svg(?=[\s>])(?:"[^"]*"|'[^']*'|[^'">])*>/i.exec(txt.replace(/<!--[\s\S]*?-->/g, ""))?.[0] ?? "";
      const attrs = new Map();
      for (const match of openSvg.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        attrs.set(match[1].toLowerCase(), (match[2] ?? match[3]).trim());
      }
      const viewBox = (attrs.get("viewbox") ?? "").split(/[\s,]+/).map(Number);
      const [, , vw, vh] = viewBox;
      const pixels = (key) => Number(/^([\d.]+)(?:px)?$/i.exec(attrs.get(key) ?? "")?.[1]) || 0;
      const wNum = pixels("width");
      const hNum = pixels("height");
      if (wNum > 0 && hNum > 0) return { width: Math.round(wNum), height: Math.round(hNum) };
      if (viewBox.length === 4 && viewBox.every(Number.isFinite) && vw > 0 && vh > 0) {
        if (attrs.get("width")?.endsWith("%") || attrs.get("height")?.endsWith("%")) {
          return { width: Math.max(1, Math.round(vw)), height: Math.max(1, Math.round(vh)) };
        }
        if (wNum > 0) return { width: Math.round(wNum), height: Math.max(1, Math.round((wNum * vh) / vw)) };
        if (hNum > 0) return { width: Math.max(1, Math.round((hNum * vw) / vh)), height: Math.round(hNum) };
        return { width: Math.max(1, Math.round(vw)), height: Math.max(1, Math.round(vh)) };
      }
      return { width: 800, height: 420 };
    }
    if (!u8 || u8.length < 10) return { width: 800, height: 450 };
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
      const height = Math.abs(readU32LE(u8, 22) | 0);
      if (width > 0 && height > 0) return { width, height };
    }
    // ICO / CUR (select largest frame)
    if (u8[0] === 0x00 && u8[1] === 0x00 && (u8[2] === 0x01 || u8[2] === 0x02) && u8[3] === 0x00 && u8.length >= 22) {
      const count = Math.min(readU16LE(u8, 4), Math.floor((u8.length - 6) / 16));
      let bestW = 0;
      let bestH = 0;
      for (let i = 0; i < count; i++) {
        const off = 6 + i * 16;
        const ew = u8[off] || 256;
        const eh = u8[off + 1] || 256;
        if (ew * eh > bestW * bestH) {
          bestW = ew;
          bestH = eh;
        }
      }
      if (bestW > 0 && bestH > 0) return { width: bestW, height: bestH };
    }
    // QOI
    if (u8[0] === 0x71 && u8[1] === 0x6f && u8[2] === 0x69 && u8[3] === 0x66 && u8.length >= 14) {
      const width = readU32BE(u8, 4);
      const height = readU32BE(u8, 8);
      if (width > 0 && height > 0) return { width, height };
    }
    // DDS
    if (u8[0] === 0x44 && u8[1] === 0x44 && u8[2] === 0x53 && u8[3] === 0x20 && u8.length >= 20) {
      const height = readU32LE(u8, 12);
      const width = readU32LE(u8, 16);
      if (width > 0 && height > 0) return { width, height };
    }
    // PSD
    if (u8[0] === 0x38 && u8[1] === 0x42 && u8[2] === 0x50 && u8[3] === 0x53 && u8.length >= 22) {
      const height = readU32BE(u8, 14);
      const width = readU32BE(u8, 18);
      if (width > 0 && height > 0) return { width, height };
    }
    // OpenEXR
    if (u8[0] === 0x76 && u8[1] === 0x2f && u8[2] === 0x31 && u8[3] === 0x01) {
      for (const attr of ["displayWindow\0box2i\0", "dataWindow\0box2i\0"]) {
        const idx = findAsciiSeq(u8, attr, 65536);
        const valStart = idx >= 0 ? idx + attr.length + 4 : -1;
        if (idx >= 0 && valStart + 16 <= u8.length && readU32LE(u8, idx + attr.length) === 16) {
          const xMin = readU32LE(u8, valStart) | 0;
          const yMin = readU32LE(u8, valStart + 4) | 0;
          const xMax = readU32LE(u8, valStart + 8) | 0;
          const yMax = readU32LE(u8, valStart + 12) | 0;
          const width = xMax - xMin + 1;
          const height = yMax - yMin + 1;
          if (width > 0 && width <= 65536 && height > 0 && height <= 65536) return { width, height };
        }
      }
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
        while (i + 1 < u8.length && u8[i + 1] === 0xff) i++;
        if (i + 9 >= u8.length) break;
        const marker = u8[i + 1];
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          i += 2;
          continue;
        }
        const segLen = readU16BE(u8, i + 2);
        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof) {
          const height = readU16BE(u8, i + 5);
          const width = readU16BE(u8, i + 7);
          if (width > 0 && height > 0) return { width, height };
        }
        if (segLen < 2) break;
        i += 2 + segLen;
      }
    }
    // TGA
    if (lower === "tga" && u8.length >= 18) {
      const imgType = u8[2];
      if ([0, 1, 2, 3, 9, 10, 11].includes(imgType)) {
        const width = readU16LE(u8, 12);
        const height = readU16LE(u8, 14);
        if (width > 0 && width <= 32768 && height > 0 && height <= 32768) return { width, height };
      }
    }
  } catch {}
  return { width: 800, height: 450 };
}

function guessExt(src) {
  return normalizeExt(rawExtFromSrc(src));
}

function safeDecodeLocalPath(raw) {
  const clean = String(raw || "").split("?")[0].split("#")[0];
  try {
    return decodeURIComponent(clean);
  } catch {
    return clean;
  }
}

function fileUriToPath(raw) {
  const s = String(raw ?? "").trim();
  if (!/^file:\/\//i.test(s)) return s;
  const clean = s.split("?")[0].split("#")[0];
  let p = clean.replace(/^file:\/\//i, "");
  if (/^localhost\//i.test(p)) p = p.slice(9);
  if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1);
  return safeDecodeLocalPath(p);
}

const B64_LOOKUP = (() => {
  const tbl = new Int16Array(256).fill(-1);
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < chars.length; i++) tbl[chars.charCodeAt(i)] = i;
  return tbl;
})();

function decodeBase64ToUint8Array(b64) {
  const clean = String(b64 || "").replace(/[^A-Za-z0-9+/=]/g, "").replace(/=+$/, "");
  const len = clean.length;
  const outLen = (len * 3) >> 2;
  const out = new Uint8Array(outLen);
  let p = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64_LOOKUP[clean.charCodeAt(i)];
    const b = B64_LOOKUP[clean.charCodeAt(i + 1)];
    const c = i + 2 < len ? B64_LOOKUP[clean.charCodeAt(i + 2)] : -1;
    const d = i + 3 < len ? B64_LOOKUP[clean.charCodeAt(i + 3)] : -1;
    if (a < 0 || b < 0) break;
    out[p++] = (a << 2) | (b >> 4);
    if (c >= 0) out[p++] = ((b & 0x0f) << 4) | (c >> 2);
    if (d >= 0) out[p++] = ((c & 0x03) << 6) | d;
  }
  return p === outLen ? out : out.subarray(0, p);
}

function encodeUtf8Base64(str) {
  const s = String(str ?? "");
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    let code = s.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + (((code - 0xd800) << 10) | (next - 0xdc00));
        i++;
        bytes.push(
          0xf0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3f),
          0x80 | ((code >> 6) & 0x3f),
          0x80 | (code & 0x3f),
        );
      } else {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    out += chars[b0 >> 2];
    out += chars[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += has1 ? chars[((b1 & 0x0f) << 2) | (b2 >> 6)] : "=";
    out += has2 ? chars[b2 & 0x3f] : "=";
  }
  return out;
}

async function probeLocalImageHeader(filePath) {
  if (isWindowsExec(null)) {
    const pB64 = encodeUtf8Base64(toNativePath(filePath));
    const ps = [
      "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);",
      `$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${pB64}'));`,
      "if(!(Test-Path -LiteralPath $p -PathType Leaf)){exit 2};",
      "$fi=[IO.FileInfo]::new($p);",
      "$n=[Math]::Min(65536,[int][Math]::Min($fi.Length,65536));",
      "$buf=New-Object byte[] $n;",
      "if($n -gt 0){$fs=[IO.File]::OpenRead($p);try{$off=0;while($off -lt $n){$r=$fs.Read($buf,$off,$n-$off);if($r -le 0){break};$off+=$r};if($off -eq 0){$buf=[byte[]]@()}elseif($off -lt $n){$buf=$buf[0..($off-1)]}}finally{$fs.Dispose()}};",
      "[pscustomobject]@{size=$fi.Length;mtime=$fi.LastWriteTimeUtc.Ticks;headB64=[Convert]::ToBase64String($buf)}|ConvertTo-Json -Compress",
    ].join("");
    const pr = await execPwsh(["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 15000 }).catch(() => null);
    if (!pr || pr.code !== 0 || !pr.stdout?.trim()) return null;
    try {
      const parsed = JSON.parse(pr.stdout.trim());
      if (!parsed || !(parsed.size > 0)) return null;
      return {
        size: Number(parsed.size),
        mtime: String(parsed.mtime ?? ""),
        headBytes: decodeBase64ToUint8Array(parsed.headB64 || ""),
      };
    } catch {
      return null;
    }
  }
  const shScript =
    'p="$1"; [ -f "$p" ] || exit 2; sz=$(wc -c < "$p" | tr -d " "); mt=$(stat -c "%Y" "$p" 2>/dev/null || stat -f "%m" "$p" 2>/dev/null || echo 0); b64=$(head -c 65536 "$p" | base64 | tr -d "\\n\\r"); printf "%s\\n%s\\n%s" "$sz" "$mt" "$b64"';
  const r = await exec("sh", ["-c", shScript, "_", filePath], { timeout: 15000 }).catch(() => null);
  if (!r || r.code !== 0 || !r.stdout) return null;
  const [szStr, mtStr, b64] = r.stdout.split("\n");
  const size = Number(szStr);
  if (!Number.isFinite(size) || size <= 0) return null;
  return {
    size,
    mtime: String(mtStr ?? ""),
    headBytes: decodeBase64ToUint8Array(b64 || ""),
  };
}

async function copyLocalFileBinary(srcPath, dstPath, { verifyRead = true } = {}) {
  const verifyDst = async () => {
    if (verifyRead) {
      const chk = await fs.readFile(dstPath).catch(() => null);
      return chk && chk.length > 0 ? chk : null;
    }
    return (await fs.exists(dstPath).catch(() => false)) ? true : null;
  };
  if (isWindowsExec(null)) {
    const srcWin = toNativePath(srcPath);
    const dstWin = toNativePath(dstPath);
    const hasSpecial = /[&^%!<>|+,;=()]/.test(srcWin) || /[&^%!<>|+,;=()]/.test(dstWin) || /[^\x20-\x7e]/.test(srcWin) || /[^\x20-\x7e]/.test(dstWin);
    if (!hasSpecial) {
      const r = await exec("cmd", ["/d", "/c", "copy", "/y", "/b", srcWin, dstWin], { timeout: 15000 }).catch(() => null);
      if (r && r.code === 0) {
        const chk = await verifyDst();
        if (chk) return chk;
      }
    }
    const sB64 = encodeUtf8Base64(srcWin);
    const dB64 = encodeUtf8Base64(dstWin);
    const ps = `$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${sB64}'));$d=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${dB64}'));[IO.File]::Copy($s,$d,$true)`;
    const pr = await execPwsh(
      ["-NoProfile", "-NonInteractive", "-Command", ps],
      { timeout: 20000 },
    );
    if (pr.code !== 0) throw new Error(pr.stderr || pr.stdout || tr("复制本地图片失败", "Failed to copy local image"));
    const chk = await verifyDst();
    if (!chk) throw new Error(tr("图片内容为空", "Image file is empty"));
    return chk;
  }
  const r = await exec("cp", ["-f", srcPath, dstPath], { timeout: 15000 });
  if (r.code !== 0) throw new Error(r.stderr || r.stdout || tr("复制本地图片失败", "Failed to copy local image"));
  const chk = await verifyDst();
  if (!chk) throw new Error(tr("图片内容为空", "Image file is empty"));
  return chk;
}

async function writeBase64Binary(cleanB64, dstPath) {
  const b64Path = `${dstPath}.b64`;
  await fs.writeFile(b64Path, cleanB64);
  try {
    if (isWindowsExec(null)) {
      const b64Win = toNativePath(b64Path);
      const dstWin = toNativePath(dstPath);
      let ok = false;
      if (!/[^\x20-\x7e]/.test(b64Win) && !/[^\x20-\x7e]/.test(dstWin)) {
        const cr = await exec("certutil", ["-f", "-decode", b64Win, dstWin], { timeout: 20000 }).catch(() => null);
        if (cr && cr.code === 0) {
          const chk = await fs.readFile(dstPath).catch(() => null);
          if (chk && chk.length > 0) ok = true;
        }
      }
      if (!ok) {
        const bB64 = encodeUtf8Base64(b64Win);
        const dB64 = encodeUtf8Base64(dstWin);
        const ps = `$b=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${bB64}'));$d=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${dB64}'));[IO.File]::WriteAllBytes($d,[Convert]::FromBase64String([IO.File]::ReadAllText($b)))`;
        const pr = await execPwsh(["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 25000 });
        if (pr.code !== 0) throw new Error(pr.stderr || tr("解码图片失败", "Failed to decode image"));
      }
    } else {
      const r = await exec(
        "sh",
        ["-c", 'base64 -d "$1" > "$2" 2>/dev/null || base64 -D "$1" > "$2"', "_", b64Path, dstPath],
        { timeout: 20000 },
      );
      if (r.code !== 0) throw new Error(r.stderr || tr("解码图片失败", "Failed to decode image"));
    }
    const bytes = await fs.readFile(dstPath);
    if (!bytes || bytes.length === 0) throw new Error(tr("解码后图片为空", "Decoded image is empty"));
    return bytes;
  } finally {
    await fs.unlink(b64Path).catch(() => {});
  }
}

async function cleanupZeroByteCache(cacheDir) {
  if (cleanedOnce) return;
  cleanedOnce = true;
  try {
    const names = await fs.readdir(cacheDir);
    for (const name of names) {
      if (name.endsWith(".meta") || name.endsWith(".tmp") || name.endsWith(".b64")) continue;
      const full = `${cacheDir}/${name}`;
      const b = await fs.readFile(full).catch(() => null);
      if (b && b.length === 0) await fs.unlink(full).catch(() => {});
    }
  } catch {}
}

async function readMeta(metaPath) {
  try {
    const raw = await fs.readFile(metaPath, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.ext === "string" && parsed.byteLength > 0) return parsed;
  } catch {}
  return null;
}

export function normalizeSvgForGpui(svgText) {
  let out = String(svgText ?? "");
  if (!out) return out;

  // 1) Neutralize <filter> blocks using <feDisplacementMap> (e.g., star-history.com's #xkcdify):
  // resvg evaluates feTurbulence+feDisplacementMap in linearRGB with mean != 0.5, shifting filtered
  // axes/boxes ~8-10px down-right directly across chart labels.
  const dispFilterIds = [];
  out = out.replace(/<filter\b([^>]*)>([\s\S]*?)<\/filter>/gi, (full, fAttrs, fBody) => {
    if (!/<feDisplacementMap\b/i.test(fBody)) return full;
    const idM = /\bid\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(fAttrs);
    if (idM) dispFilterIds.push(idM[1] || idM[2]);
    return "";
  });
  for (const fid of dispFilterIds) {
    const escId = fid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`\\s+filter\\s*=\\s*(?:"url\\(#${escId}\\)"|'url\\(#${escId}\\)')`, "gi"), "");
    out = out.replace(new RegExp(`filter\\s*:\\s*url\\(#${escId}\\)\\s*;?`, "gi"), "");
  }

  // 2) Add sans-serif fallback for embedded @font-face custom fonts (resvg ignores CSS @font-face WOFF/WOFF2
  // and otherwise falls back to Times New Roman serif when no fallback list is declared).
  const webFonts = new Set();
  for (const ffM of out.matchAll(/@font-face\s*\{[^}]*font-family\s*:\s*(?:&quot;|["'])?([^"';&}]+)(?:&quot;|["'])?/gi)) {
    const name = ffM[1]?.trim();
    if (name) webFonts.add(name);
  }
  for (const wf of webFonts) {
    const escWf = wf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const fallback = `${wf}, Segoe UI, Microsoft YaHei UI, PingFang SC, Arial, sans-serif`;
    const styleRe = new RegExp(`(font-family\\s*:\\s*)(?:&quot;|["'])?${escWf}(?:&quot;|["'])?(?=\\s*(?:;|$))`, "gi");
    out = out.replace(/(\bstyle\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (full, prefix, dq, sq) => {
      const val = dq ?? sq ?? "";
      const next = val.replace(styleRe, `$1${fallback}`);
      return next === val ? full : dq !== undefined ? `${prefix}"${next}"` : `${prefix}'${next}'`;
    });
    out = out.replace(new RegExp(`(\\bfont-family\\s*=\\s*["'])${escWf}(["'])`, "gi"), `$1${fallback}$2`);
  }

  const openRe = /<svg(?=[\s>])((?:"[^"]*"|'[^']*'|[^'">])*)>/i;
  const m = openRe.exec(out);
  if (!m) return out;

  const fullTag = m[0];
  const attrStr = m[1] || "";
  const attrs = new Map();
  for (const am of attrStr.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attrs.set(am[1].toLowerCase(), (am[2] ?? am[3] ?? "").trim());
  }

  let newOpenTag = fullTag;
  let vb = attrs.get("viewbox") ?? "";
  const numAttr = (key) => {
    const raw = attrs.get(key) ?? "";
    const nm = /^([\d.]+)(?:px)?$/i.exec(raw);
    return nm ? Number(nm[1]) : 0;
  };
  const wNum = numAttr("width");
  const hNum = numAttr("height");

  // 3) Inject viewBox when SVG declares fixed numeric width & height without viewBox (e.g., star-history.com)
  // so resvg scales cleanly to any container width instead of clipping.
  if (!vb && wNum > 0 && hNum > 0) {
    vb = `0 0 ${wNum} ${hNum}`;
    newOpenTag = `${fullTag.slice(0, -1)} viewBox="${vb}">`;
  }

  // 4) Materialize root CSS `background` / `background-color` as an explicit <rect> because resvg ignores CSS background on <svg>.
  let bgRect = "";
  const styleStr = attrs.get("style") ?? "";
  const afterOpen = out.slice(m.index + fullTag.length).trimStart();
  if (styleStr && !/^<rect\b[^>]*data-hp-bg=/i.test(afterOpen)) {
    const bgM = /(?:^|;)\s*background(?:-color)?\s*:\s*([^;!]+)/i.exec(styleStr);
    if (bgM) {
      const rawBg = bgM[1].trim();
      const firstTok = /^(#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)|hsla?\([^)]+\)|[a-zA-Z]{3,24})(?:\s|$)/i.exec(rawBg)?.[1] ?? "";
      if (firstTok && !/^(?:none|transparent|inherit|initial|unset|currentcolor)$/i.test(firstTok)) {
        const vbParts = vb.split(/[\s,]+/).map(Number);
        if (vbParts.length === 4 && vbParts.every(Number.isFinite) && vbParts[2] > 0 && vbParts[3] > 0) {
          bgRect = `<rect data-hp-bg="1" x="${vbParts[0]}" y="${vbParts[1]}" width="${vbParts[2]}" height="${vbParts[3]}" fill="${firstTok}" stroke="none"/>`;
        } else {
          bgRect = `<rect data-hp-bg="1" x="0" y="0" width="100%" height="100%" fill="${firstTok}" stroke="none"/>`;
        }
      }
    }
  }

  if (newOpenTag === fullTag && !bgRect) return out;
  return out.slice(0, m.index) + newOpenTag + bgRect + out.slice(m.index + fullTag.length);
}

function needsTranscode(realExt, byteLength) {
  if (realExt === "svg") return false;
  return !GPUI_DIRECT_EXTS.has(realExt) || byteLength > MAX_ASSET_SAFE_BYTES;
}

function parseTranscodeJson(stdout) {
  const lines = String(stdout || "")
    .trim()
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.startsWith("{")) continue;
    try {
      const obj = JSON.parse(line);
      if (
        obj &&
        (obj.ext === "png" || obj.ext === "jpg") &&
        Number(obj.width) > 0 &&
        Number(obj.height) > 0 &&
        Number(obj.size) > 0
      ) {
        return {
          ext: obj.ext,
          width: Math.round(Number(obj.width)),
          height: Math.round(Number(obj.height)),
          byteLength: Number(obj.size),
        };
      }
    } catch {}
  }
  return null;
}

async function cleanupTranscodeOutputs(dstBasePath) {
  await Promise.all([
    fs.unlink(`${dstBasePath}.png`).catch(() => {}),
    fs.unlink(`${dstBasePath}.jpg`).catch(() => {}),
  ]);
}

async function readOutputHeadAndSize(filePath) {
  const b = await fs.readFile(filePath).catch(() => null);
  if (b && b.length > 0) return { headBytes: b, byteLength: b.length };
  const probe = await probeLocalImageHeader(filePath);
  if (probe && probe.size > 0) return { headBytes: probe.headBytes, byteLength: probe.size };
  return null;
}

const PIL_TRANSCODE_PY = [
  "import base64,json,os,sys",
  "try:",
  " from PIL import Image,ImageOps",
  "except Exception as e:",
  " sys.stderr.write('NO_PIL:'+repr(e));sys.exit(42)",
  "s=base64.b64decode(sys.argv[1]).decode('utf-8')",
  "d=base64.b64decode(sys.argv[2]).decode('utf-8')",
  "M=2560;MP=14680064",
  "with Image.open(s) as im:",
  " try:im=ImageOps.exif_transpose(im)",
  " except Exception:pass",
  " if getattr(im,'is_animated',False):",
  "  try:im.seek(0)",
  "  except Exception:pass",
  " m=im.mode",
  " if m.startswith('I;16'):im=im.point(lambda p:p>>8).convert('L')",
  " elif m in ('I','F'):",
  "  ex=im.getextrema();lo,hi=ex if isinstance(ex,tuple) and len(ex)==2 else (0,255);sp=hi-lo",
  "  im=im.point(lambda p,l=lo,s=sp:int((p-l)*255.0/s)).convert('L') if sp>0 else im.convert('L')",
  " elif m in ('RGBA','LA','PA','RGBa') or (m=='P' and 'transparency' in im.info):im=im.convert('RGBA')",
  " elif m!='RGB':im=im.convert('RGB')",
  " if max(im.size)>M:",
  "  rs=getattr(getattr(Image,'Resampling',Image),'LANCZOS',Image.BICUBIC)",
  "  im.thumbnail((M,M),rs)",
  " p=d+'.png';im.save(p,format='PNG',compress_level=1);ext='png';sz=os.path.getsize(p)",
  " if sz>MP:",
  "  j=d+'.jpg'",
  "  if im.mode=='RGBA':",
  "   bg=Image.new('RGB',im.size,(255,255,255));bg.paste(im,mask=im.split()[3]);rgb=bg",
  "  elif im.mode!='RGB':rgb=im.convert('RGB')",
  "  else:rgb=im",
  "  rgb.save(j,format='JPEG',quality=92);os.remove(p);ext='jpg';sz=os.path.getsize(j)",
  " print(json.dumps({'ext':ext,'width':im.width,'height':im.height,'size':sz},separators=(',',':')))",
].join("\n");

async function transcodeWithPil(srcPath, dstBasePath) {
  if (pilCmdState === "none") return null;
  const winExec = isWindowsExec(null);
  const srcArg = encodeUtf8Base64(winExec ? toNativePath(srcPath) : srcPath);
  const dstArg = encodeUtf8Base64(winExec ? toNativePath(dstBasePath) : dstBasePath);
  const candidates = pilCmdState
    ? [pilCmdState]
    : winExec
      ? ["python", "py"]
      : ["python3", "python"];

  let anyPythonWithoutPil = false;
  for (const cmd of candidates) {
    const args = cmd === "py" ? ["-3", "-c", PIL_TRANSCODE_PY, srcArg, dstArg] : ["-c", PIL_TRANSCODE_PY, srcArg, dstArg];
    const r = await exec(cmd, args, { timeout: 25000 }).catch((e) => ({
      code: -1,
      stdout: "",
      stderr: String(e?.message ?? e),
    }));
    const parsed = r && r.code === 0 ? parseTranscodeJson(r.stdout) : null;
    if (parsed) {
      const outPath = `${dstBasePath}.${parsed.ext}`;
      if (await fs.exists(outPath).catch(() => false)) {
        pilCmdState = cmd;
        return { ...parsed, path: outPath };
      }
    }
    await cleanupTranscodeOutputs(dstBasePath);
    const errText = `${r?.stderr || ""}\n${r?.stdout || ""}`;
    if (
      r?.code === 42 ||
      /NO_PIL:|No module named ['"]?PIL|ModuleNotFoundError/i.test(errText) ||
      r?.code === -1 ||
      /not found|cannot start|enoent|is not recognized/i.test(errText)
    ) {
      anyPythonWithoutPil = true;
      continue;
    }
    // Python + PIL exists, it simply failed to decode this specific image format.
    pilCmdState = cmd;
    return null;
  }
  if (!pilCmdState && anyPythonWithoutPil) pilCmdState = "none";
  return null;
}

async function transcodeWithWic(srcPath, dstBasePath) {
  if (!isWindowsExec(null)) return null;
  const srcB64 = encodeUtf8Base64(toNativePath(srcPath));
  const dstB64 = encodeUtf8Base64(toNativePath(dstBasePath));
  const ps = [
    "$ErrorActionPreference='Stop';",
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);",
    "try{Add-Type -AssemblyName PresentationCore}catch{Write-Error ('NO_WIC:'+$_.Exception.Message);exit 43};",
    `$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${srcB64}'));`,
    `$d=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${dstB64}'));`,
    `$M=${TRANSCODE_MAX_EDGE};$MP=${MAX_TRANSCODED_PNG_BYTES};`,
    "$fs=[IO.File]::OpenRead($s);",
    "try{",
    "$dec=[Windows.Media.Imaging.BitmapDecoder]::Create($fs,[Windows.Media.Imaging.BitmapCreateOptions]::PreservePixelFormat,[Windows.Media.Imaging.BitmapCacheOption]::OnLoad);",
    "$f=$null;$ba=-1;",
    "foreach($fr in $dec.Frames){$a=[int64]$fr.PixelWidth*[int64]$fr.PixelHeight;if($a -gt $ba){$ba=$a;$f=$fr}};",
    "if($null -eq $f){throw 'No image frames'};",
    "try{$md=$f.Metadata -as [Windows.Media.Imaging.BitmapMetadata];if($null -ne $md){$o=$null;foreach($q in @('/app1/ifd/{ushort=274}','/ifd/{ushort=274}')){try{if($md.ContainsQuery($q)){$o=[int]$md.GetQuery($q);break}}catch{}};$ang=0;if($o -eq 3){$ang=180}elseif($o -eq 6){$ang=90}elseif($o -eq 8){$ang=270};if($ang -ne 0){$f=[Windows.Media.Imaging.TransformedBitmap]::new($f,[Windows.Media.RotateTransform]::new($ang))}}}catch{};",
    "if($f.Format.ToString() -match 'Cmyk'){$f=[Windows.Media.Imaging.FormatConvertedBitmap]::new($f,[Windows.Media.PixelFormats]::Bgra32,$null,0)};",
    "$w=[int]$f.PixelWidth;$h=[int]$f.PixelHeight;$mx=[Math]::Max($w,$h);",
    "if($mx -gt $M){$sc=$M/[double]$mx;$f=[Windows.Media.Imaging.TransformedBitmap]::new($f,[Windows.Media.ScaleTransform]::new($sc,$sc))};",
    "$ow=[int]$f.PixelWidth;$oh=[int]$f.PixelHeight;",
    "$p=$d+'.png';$e='png';",
    "$enc=[Windows.Media.Imaging.PngBitmapEncoder]::new();$enc.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($f));",
    "$ofs=[IO.File]::Create($p);try{$enc.Save($ofs)}finally{$ofs.Dispose()};",
    "$len=([IO.FileInfo]::new($p)).Length;",
    "if($len -gt $MP){$j=$d+'.jpg';$je=[Windows.Media.Imaging.JpegBitmapEncoder]::new();$je.QualityLevel=92;$je.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($f));$jfs=[IO.File]::Create($j);try{$je.Save($jfs)}finally{$jfs.Dispose()};$e='jpg';$len=([IO.FileInfo]::new($j)).Length;[IO.File]::Delete($p)};",
    "@{ext=$e;width=$ow;height=$oh;size=$len}|ConvertTo-Json -Compress",
    "}finally{$fs.Dispose()}",
  ].join("");

  let pr = await execPwsh(["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 25000 }).catch(() => null);
  if ((!pr || pr.code === 43 || /NO_WIC:/i.test(pr.stderr || "")) && !pr?.stdout?.trim()) {
    pr = await exec("powershell", ["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 25000 }).catch(() => null);
  }
  const parsed = pr && pr.code === 0 ? parseTranscodeJson(pr.stdout) : null;
  if (parsed) {
    const outPath = `${dstBasePath}.${parsed.ext}`;
    if (await fs.exists(outPath).catch(() => false)) {
      return { ...parsed, path: outPath };
    }
  }
  await cleanupTranscodeOutputs(dstBasePath);
  return null;
}

async function extractArchivePreview(srcPath, dstBasePath) {
  const winExec = isWindowsExec(null);
  const dstPng = `${dstBasePath}.png`;
  let extracted = false;

  if (winExec) {
    const srcB64 = encodeUtf8Base64(toNativePath(srcPath));
    const dstB64 = encodeUtf8Base64(toNativePath(dstPng));
    const ps = [
      "$ErrorActionPreference='Stop';",
      "Add-Type -AssemblyName System.IO.Compression.FileSystem;",
      `$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${srcB64}'));`,
      `$d=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${dstB64}'));`,
      "$z=[IO.Compression.ZipFile]::OpenRead($s);",
      "try{",
      "$en=$z.Entries|Where-Object{$_.FullName -ieq 'mergedimage.png'}|Select-Object -First 1;",
      "if($null -eq $en){$en=$z.Entries|Where-Object{$_.FullName -ieq 'preview.png'}|Select-Object -First 1};",
      "if($null -eq $en){$en=$z.Entries|Where-Object{[IO.Path]::GetFileName($_.FullName) -ieq 'mergedimage.png'}|Select-Object -First 1};",
      "if($null -eq $en){throw 'No preview image in archive'};",
      "$is=$en.Open();try{$os=[IO.File]::Create($d);try{$is.CopyTo($os)}finally{$os.Dispose()}}finally{$is.Dispose()}",
      "}finally{$z.Dispose()}",
    ].join("");
    const pr = await execPwsh(["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 20000 }).catch(() => null);
    if (pr && pr.code === 0) extracted = true;
  } else {
    const pyScript = [
      "import sys,zipfile",
      "with zipfile.ZipFile(sys.argv[1],'r') as z:",
      " names=z.namelist()",
      " pick=None",
      " for cand in ('mergedimage.png','preview.png'):",
      "  for n in names:",
      "   if n.lower()==cand or n.lower().endswith('/'+cand):",
      "    pick=n;break",
      "  if pick:break",
      " if not pick:raise RuntimeError('no preview')",
      " with open(sys.argv[2],'wb') as f:f.write(z.read(pick))",
    ].join("\n");
    for (const pyCmd of ["python3", "python"]) {
      const r = await exec(pyCmd, ["-c", pyScript, srcPath, dstPng], { timeout: 20000 }).catch(() => null);
      if (r && r.code === 0) {
        extracted = true;
        break;
      }
    }
    if (!extracted) {
      const sh = 'unzip -p "$1" mergedimage.png > "$2" 2>/dev/null || unzip -p "$1" preview.png > "$2" 2>/dev/null';
      const r = await exec("sh", ["-c", sh, "_", srcPath, dstPng], { timeout: 20000 }).catch(() => null);
      if (r && r.code === 0) extracted = true;
    }
  }

  if (!extracted) {
    await cleanupTranscodeOutputs(dstBasePath);
    return null;
  }

  const info = await readOutputHeadAndSize(dstPng);
  if (!info || info.byteLength <= 0) {
    await cleanupTranscodeOutputs(dstBasePath);
    return null;
  }

  if (info.byteLength > MAX_TRANSCODED_PNG_BYTES) {
    const origTmp = `${dstPng}.orig`;
    const copied = await copyLocalFileBinary(dstPng, origTmp, { verifyRead: false }).then(() => true, () => false);
    if (copied) {
      await fs.unlink(dstPng).catch(() => {});
      const shrunk =
        (await transcodeWithPil(origTmp, dstBasePath)) ||
        (winExec ? await transcodeWithWic(origTmp, dstBasePath) : null);
      await fs.unlink(origTmp).catch(() => {});
      if (shrunk) return shrunk;
    }
  }

  const dims = parseImageDimensions(info.headBytes, "png");
  return { ext: "png", path: dstPng, width: dims.width, height: dims.height, byteLength: info.byteLength };
}

async function transcodeWithCli(srcPath, dstBasePath, ext) {
  const winExec = isWindowsExec(null);
  const srcArg = winExec ? toNativePath(srcPath) : srcPath;
  const dstPng = `${dstBasePath}.png`;
  const dstArg = winExec ? toNativePath(dstPng) : dstPng;

  const attempts = [];
  if (winExec) {
    // NEVER run bare `convert` on Windows (C:\Windows\system32\convert.exe converts FAT to NTFS).
    attempts.push(
      ["magick", [srcArg, "-auto-orient", "-resize", `${TRANSCODE_MAX_EDGE}x${TRANSCODE_MAX_EDGE}>`, dstArg]],
      ["ffmpeg", ["-y", "-loglevel", "error", "-i", srcArg, "-frames:v", "1", dstArg]],
    );
  } else {
    attempts.push(["sips", ["-s", "format", "png", "-Z", String(TRANSCODE_MAX_EDGE), srcArg, "--out", dstArg]]);
    if (ext === "webp") attempts.push(["dwebp", [srcArg, "-o", dstArg]]);
    if (ext === "avif") attempts.push(["avifdec", [srcArg, dstArg]]);
    if (ext === "heic" || ext === "heif") attempts.push(["heif-convert", [srcArg, dstArg]]);
    if (ext === "jxl") attempts.push(["djxl", [srcArg, dstArg]]);
    attempts.push(
      ["magick", [srcArg, "-auto-orient", "-resize", `${TRANSCODE_MAX_EDGE}x${TRANSCODE_MAX_EDGE}>`, dstArg]],
      ["convert", [srcArg, "-auto-orient", "-resize", `${TRANSCODE_MAX_EDGE}x${TRANSCODE_MAX_EDGE}>`, dstArg]],
      ["ffmpeg", ["-y", "-loglevel", "error", "-i", srcArg, "-frames:v", "1", dstArg]],
    );
  }

  for (const [cmd, args] of attempts) {
    await cleanupTranscodeOutputs(dstBasePath);
    const r = await exec(cmd, args, { timeout: 25000 }).catch(() => null);
    if (!r || r.code !== 0) continue;
    const info = await readOutputHeadAndSize(dstPng);
    if (!info || info.byteLength <= 0 || info.byteLength > MAX_ASSET_SAFE_BYTES) continue;
    const dims = parseImageDimensions(info.headBytes, "png");
    return { ext: "png", path: dstPng, width: dims.width, height: dims.height, byteLength: info.byteLength };
  }
  await cleanupTranscodeOutputs(dstBasePath);
  return null;
}

async function transcodeImageToDisplayFile(srcPath, dstBasePath, ext) {
  let backends;
  if (ext === "kra" || ext === "ora") {
    backends = [extractArchivePreview, transcodeWithPil, transcodeWithCli];
  } else if (isWindowsExec(null)) {
    if (
      ext === "heic" || ext === "heif" || ext === "jxr" || ext === "wdp" ||
      ext === "hdp" || ext === "cur" || ext === "dib" || RAW_EXTS.has(ext)
    ) {
      backends = [transcodeWithWic, transcodeWithPil, transcodeWithCli];
    } else if (
      ext === "dds" || ext === "tga" || ext === "qoi" || ext === "psd" ||
      ext === "pnm" || ext === "ppm" || ext === "pgm" || ext === "pbm" ||
      ext === "pam" || ext === "exr" || ext === "hdr" || ext === "jxl"
    ) {
      backends = [transcodeWithPil, transcodeWithCli, transcodeWithWic];
    } else {
      backends = [transcodeWithPil, transcodeWithWic, transcodeWithCli];
    }
  } else {
    backends = [transcodeWithPil, transcodeWithCli];
  }

  for (const backend of backends) {
    const res = await backend(srcPath, dstBasePath, ext).catch(() => null);
    if (res && res.byteLength > 0) return res;
  }
  await cleanupTranscodeOutputs(dstBasePath);
  return null;
}

async function stageMaterializedFile({
  srcPath,
  cacheDir,
  baseKey,
  realExt,
  origExt,
  headBytes,
  origByteLength,
  source,
  forceRefresh = false,
  verifyCopyRead = true,
}) {
  const metaPath = `${cacheDir}/${baseKey}.meta`;
  if (!forceRefresh) {
    const meta = await readMeta(metaPath);
    if (meta) {
      const cachedName = `${baseKey}.${meta.ext}`;
      const cachedPath = `${cacheDir}/${cachedName}`;
      if (await fs.exists(cachedPath).catch(() => false)) {
        return {
          ext: meta.ext,
          origExt: meta.origExt || origExt || meta.ext,
          relPath: `${REL_MEDIA_DIR}/${cachedName}`,
          absPath: cachedPath,
          width: meta.width || 800,
          height: meta.height || 450,
          byteLength: meta.byteLength,
          origByteLength: meta.origByteLength || origByteLength || meta.byteLength,
          source,
        };
      }
    }
  }

  const writeMeta = (info) =>
    fs
      .writeFile(
        metaPath,
        JSON.stringify({
          ext: info.ext,
          origExt: info.origExt,
          width: info.width,
          height: info.height,
          byteLength: info.byteLength,
          origByteLength: info.origByteLength,
          savedAt: Date.now(),
        }),
      )
      .catch(() => {});

  if (realExt === "svg") {
    const finalName = `${baseKey}.svg`;
    const finalPath = `${cacheDir}/${finalName}`;
    let svgText = null;
    const rawSvg = await fs.readFile(srcPath, "utf8").catch(() => null);
    if (rawSvg !== null) {
      svgText = normalizeSvgForGpui(rawSvg);
      await fs.writeFile(finalPath, svgText);
    } else {
      await copyLocalFileBinary(srcPath, finalPath, { verifyRead: false });
      svgText = await fs.readFile(finalPath, "utf8").catch(() => null);
    }
    const outInfo = await readOutputHeadAndSize(finalPath);
    const outBytesLen = outInfo?.byteLength || origByteLength;
    const dims = parseImageDimensions(outInfo?.headBytes || headBytes, "svg", svgText);
    const res = {
      ext: "svg",
      origExt: origExt || "svg",
      relPath: `${REL_MEDIA_DIR}/${finalName}`,
      absPath: finalPath,
      width: dims.width,
      height: dims.height,
      byteLength: outBytesLen,
      origByteLength: origByteLength || outBytesLen,
      source,
    };
    await writeMeta(res);
    return res;
  }

  if (needsTranscode(realExt, origByteLength)) {
    const dstBasePath = `${cacheDir}/${baseKey}`;
    const trRes = await transcodeImageToDisplayFile(srcPath, dstBasePath, realExt);
    if (trRes) {
      const res = {
        ext: trRes.ext,
        origExt: origExt || realExt,
        relPath: `${REL_MEDIA_DIR}/${baseKey}.${trRes.ext}`,
        absPath: trRes.path,
        width: trRes.width,
        height: trRes.height,
        byteLength: trRes.byteLength,
        origByteLength: origByteLength || trRes.byteLength,
        source,
      };
      await writeMeta(res);
      return res;
    }

    if (GPUI_NATIVE_FALLBACK_EXTS.has(realExt) && origByteLength > 0 && origByteLength <= 15.5 * 1024 * 1024) {
      const finalName = `${baseKey}.${realExt}`;
      const finalPath = `${cacheDir}/${finalName}`;
      await copyLocalFileBinary(srcPath, finalPath, { verifyRead: verifyCopyRead });
      const dims = parseImageDimensions(headBytes, realExt);
      const res = {
        ext: realExt,
        origExt: origExt || realExt,
        relPath: `${REL_MEDIA_DIR}/${finalName}`,
        absPath: finalPath,
        width: dims.width,
        height: dims.height,
        byteLength: origByteLength,
        origByteLength,
        source,
      };
      await writeMeta(res);
      return res;
    }

    throw new Error(
      tr(
        `无法解码 .${realExt} 图片（当前系统缺少该格式解码器）`,
        `Failed to decode .${realExt} image (no compatible decoder available)`,
      ),
    );
  }

  const finalName = `${baseKey}.${realExt}`;
  const finalPath = `${cacheDir}/${finalName}`;
  await copyLocalFileBinary(srcPath, finalPath, { verifyRead: verifyCopyRead });
  const dims = parseImageDimensions(headBytes, realExt);
  const res = {
    ext: realExt,
    origExt: origExt || realExt,
    relPath: `${REL_MEDIA_DIR}/${finalName}`,
    absPath: finalPath,
    width: dims.width,
    height: dims.height,
    byteLength: origByteLength,
    origByteLength,
    source,
  };
  await writeMeta(res);
  return res;
}

async function downloadRemoteUrl(url, cacheDir, hash, guessedExt) {
  // Fast zero-subprocess path for SVG / badge URLs via built-in fetch()
  const likelySvg =
    guessedExt === "svg" ||
    /img\.shields\.io|badgen\.net|badge\.fury\.io|shields\.io\/badge|readme-typing-svg|capsule-render|github-readme-stats|github-readme-streak-stats|streak-stats\.demolab\.com|github-readme-activity-graph|github-profile-trophy|skillicons\.dev|go-skill-icons|contrib\.rocks|star-history\.com|starchart\.cc|repobeats\.axiom\.co|trendshift\.io|ossinsight\.io|codecov\.io|coveralls\.io|komarev\.com|visitor-badge|hits\.seeyoufarm\.com|badge\.svg|raw\.githubusercontent\.com\/[^?#]*\.svg(?:[?#]|$)/i.test(url);
  if (likelySvg && typeof fetch === "function") {
    try {
      const resp = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 HerdrPlus/1.0", Accept: "image/svg+xml,image/*,*/*;q=0.8" },
      });
      if (resp && resp.ok) {
        const txt = await resp.text();
        const trimmed = String(txt || "").replace(/^\uFEFF/, "").trimStart();
        if (/<svg\b/i.test(trimmed) && !/^<(?:!doctype\s+html|html\b)/i.test(trimmed)) {
          const normalizedSvg = normalizeSvgForGpui(txt);
          const finalName = `${CACHE_VER}_url_${hash}.svg`;
          const finalPath = `${cacheDir}/${finalName}`;
          await fs.writeFile(finalPath, normalizedSvg);
          const bytes = await fs.readFile(finalPath);
          if (bytes && bytes.length > 0) {
            const dims = parseImageDimensions(bytes, "svg", normalizedSvg);
            return {
              ext: "svg",
              origExt: "svg",
              relPath: `${REL_MEDIA_DIR}/${finalName}`,
              absPath: finalPath,
              width: dims.width,
              height: dims.height,
              byteLength: bytes.length,
              origByteLength: bytes.length,
            };
          }
        }
      }
    } catch {
      // Fall through to curl
    }
  }

  const baseKey = `${CACHE_VER}_url_${hash}`;
  const tmpPath = `${cacheDir}/${baseKey}.dl.tmp`;
  const windowsExec = isWindowsExec(null);
  const curlCmd = windowsExec ? "curl.exe" : "curl";
  let downloaded = false;
  let lastErr = "";

  try {
    const r = await exec(
      curlCmd,
      [
        "-fsSL",
        "--compressed",
        "--connect-timeout",
        "8",
        "--max-time",
        "25",
        "--retry",
        "1",
        "-H",
        "Accept: image/png,image/jpeg,image/webp,image/avif,image/gif,image/svg+xml,image/*,*/*;q=0.8",
        "-A",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 HerdrPlus/1.0",
        "-o",
        windowsExec ? toNativePath(tmpPath) : tmpPath,
        url,
      ],
      { timeout: 32000 },
    );
    if (r.code === 0) downloaded = true;
    else lastErr = (r.stderr || r.stdout || "").trim();
  } catch (e) {
    lastErr = String(e?.message ?? e);
  }

  if (!downloaded && windowsExec) {
    const dstWin = toNativePath(tmpPath).replace(/'/g, "''");
    const urlEsc = url.replace(/'/g, "''");
    const ps = `$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -UseBasicParsing -TimeoutSec 25 -Uri '${urlEsc}' -OutFile '${dstWin}'`;
    const pr = await execPwsh(["-NoProfile", "-NonInteractive", "-Command", ps], { timeout: 32000 }).catch((e) => ({
      code: 1,
      stderr: String(e?.message ?? e),
    }));
    if (pr.code === 0) downloaded = true;
    else lastErr = (pr.stderr || lastErr || "").trim();
  }

  if (!downloaded) {
    await fs.unlink(tmpPath).catch(() => {});
    throw new Error(lastErr || tr("下载远程图片失败", "Failed to download remote image"));
  }

  try {
    const bytes = await fs.readFile(tmpPath).catch(() => null);
    let headBytes = bytes;
    let byteLength = bytes?.length ?? 0;

    if (!bytes) {
      const probe = await probeLocalImageHeader(tmpPath);
      if (!probe || probe.size <= 0) {
        throw new Error(tr("远程图片响应为空", "Remote image response was empty"));
      }
      headBytes = probe.headBytes;
      byteLength = probe.size;
    } else if (bytes.length === 0) {
      throw new Error(tr("远程图片响应为空", "Remote image response was empty"));
    }

    const realExt = detectImageFormat(headBytes, guessedExt || "png");
    if (realExt === "html") {
      throw new Error(tr("链接返回的是网页而非图片", "URL returned an HTML page instead of an image"));
    }

    return await stageMaterializedFile({
      srcPath: tmpPath,
      cacheDir,
      baseKey,
      realExt,
      origExt: realExt,
      headBytes,
      origByteLength: byteLength,
      source: url,
      forceRefresh: true,
      verifyCopyRead: Boolean(bytes),
    });
  } finally {
    await fs.unlink(tmpPath).catch(() => {});
  }
}

export function clearImageMemCache(srcKey = null) {
  if (!srcKey) {
    MEM_CACHE.clear();
    MERMAID_MEM_CACHE.clear();
  } else {
    MEM_CACHE.delete(srcKey);
    MERMAID_MEM_CACHE.delete(srcKey);
  }
}

export async function stageMermaidSvg(code, themeInfo = {}) {
  const src = String(code ?? "").trim();
  if (!src) return null;
  const dark = Boolean(themeInfo.dark);
  const bg = themeInfo.surface || (dark ? "#161b22" : "#ffffff");
  const accent = themeInfo.accent || (dark ? "#4493f8" : "#0969da");
  const fg = themeInfo.foreground || (dark ? "#e6edf3" : "#1f2328");
  const border = themeInfo.border || (dark ? "#3d444d" : "#d1d9e0");
  const muted = themeInfo.muted || (dark ? "#9198a1" : "#59636e");
  const cacheKey = `${CACHE_VER}:mmd:${dark ? "d" : "l"}:${bg}:${accent}:${fg}:${border}:${src}`;

  if (MERMAID_MEM_CACHE.has(cacheKey)) {
    const cached = MERMAID_MEM_CACHE.get(cacheKey);
    lruSet(MERMAID_MEM_CACHE, cacheKey, cached, 120);
    return cached;
  }
  if (MERMAID_IN_FLIGHT.has(cacheKey)) {
    return MERMAID_IN_FLIGHT.get(cacheKey);
  }

  const rendered = renderMermaidToSvg(src, { dark, surface: bg, accent, foreground: fg, border, muted });
  if (!rendered || !rendered.svg) return null;

  const task = (async () => {
    const cacheDir = `${toSlash(appHome())}/${REL_MEDIA_DIR}`;
    await fs.mkdir(cacheDir, { recursive: true });
    const hash = fnv1aHex(cacheKey);
    const finalName = `${CACHE_VER}_mmd_${hash}.svg`;
    const finalPath = `${cacheDir}/${finalName}`;
    await fs.writeFile(finalPath, rendered.svg);
    const res = {
      relPath: `${REL_MEDIA_DIR}/${finalName}`,
      absPath: finalPath,
      width: rendered.width,
      height: rendered.height,
      kind: rendered.kind,
      title: rendered.title || "",
      byteLength: rendered.svg.length,
    };
    lruSet(MERMAID_MEM_CACHE, cacheKey, res, 120);
    return res;
  })();

  MERMAID_IN_FLIGHT.set(cacheKey, task);
  try {
    return await task;
  } finally {
    MERMAID_IN_FLIGHT.delete(cacheKey);
  }
}

export async function stageImageToAppCache(srcPathOrUrl, baseDir, on = null, { forceRefresh = false } = {}) {
  const rawInput = String(srcPathOrUrl ?? "").trim().replace(/^<(.+)>$/, "$1").trim();
  if (!rawInput) throw new Error(tr("图片路径为空", "Empty image source"));

  const isDataUri = /^data:image\//i.test(rawInput);
  const isRemoteUrl = /^https?:\/\//i.test(rawInput);
  const raw = /^file:\/\//i.test(rawInput) ? fileUriToPath(rawInput) : rawInput;
  const memKey = `${on ?? "local"}::${isRemoteUrl || isDataUri ? raw : joinPath(baseDir || "", raw)}`;

  if (!forceRefresh && MEM_CACHE.has(memKey)) {
    const cached = MEM_CACHE.get(memKey);
    lruSet(MEM_CACHE, memKey, cached, 120);
    return cached;
  }
  if (!forceRefresh && IN_FLIGHT.has(memKey)) {
    return IN_FLIGHT.get(memKey);
  }

  const runInQueue = isRemoteUrl || on ? withRemoteConcurrency : withLocalConcurrency;
  const task = runInQueue(async () => {
    const cacheDir = `${toSlash(appHome())}/${REL_MEDIA_DIR}`;
    await fs.mkdir(cacheDir, { recursive: true });
    if (!cleanedOnce) cleanupZeroByteCache(cacheDir).catch(() => {});

    // 1. Inline Data URI (data:image/svg+xml,... or data:image/<fmt>;base64,...)
    if (isDataUri) {
      const m = /^data:image\/([a-z0-9.+-]+)(;[^,]*)?,([\s\S]*)$/i.exec(raw);
      if (!m) throw new Error(tr("无效的 Data URI 图片", "Invalid data URI image"));
      const mimeSub = m[1].toLowerCase();
      const params = (m[2] || "").toLowerCase();
      const payload = m[3] || "";
      const hash = fnv1aHex(`${CACHE_VER}:data:${raw.length}:${raw.slice(0, 128)}:${raw.slice(-128)}`);

      if (mimeSub.includes("svg")) {
        const finalName = `${CACHE_VER}_data_${hash}.svg`;
        const finalPath = `${cacheDir}/${finalName}`;
        let svgText = "";
        if (params.includes(";base64")) {
          const b = await writeBase64Binary(payload.replace(/[^A-Za-z0-9+/=]/g, ""), `${finalPath}.dec`);
          svgText = await fs.readFile(`${finalPath}.dec`, "utf8");
          await fs.unlink(`${finalPath}.dec`).catch(() => {});
          if (!b.length) throw new Error(tr("SVG 图片内容为空", "Empty SVG data URI"));
        } else {
          try {
            svgText = decodeURIComponent(payload);
          } catch {
            svgText = payload;
          }
        }
        svgText = normalizeSvgForGpui(svgText);
        await fs.writeFile(finalPath, svgText);
        const bytes = await fs.readFile(finalPath);
        const dims = parseImageDimensions(bytes, "svg", svgText);
        const res = {
          ext: "svg",
          origExt: "svg",
          relPath: `${REL_MEDIA_DIR}/${finalName}`,
          absPath: finalPath,
          width: dims.width,
          height: dims.height,
          byteLength: bytes.length,
          origByteLength: bytes.length,
          source: "data:image/svg+xml",
        };
        lruSet(MEM_CACHE, memKey, res, 120);
        return res;
      }

      if (!params.includes(";base64")) {
        throw new Error(tr("暂不支持非 Base64 的二进制 Data URI", "Unsupported non-base64 binary data URI"));
      }
      const baseKey = `${CACHE_VER}_data_${hash}`;
      const metaPath = `${cacheDir}/${baseKey}.meta`;
      if (!forceRefresh) {
        const meta = await readMeta(metaPath);
        if (meta) {
          const finalName = `${baseKey}.${meta.ext}`;
          const finalPath = `${cacheDir}/${finalName}`;
          if (await fs.exists(finalPath).catch(() => false)) {
            const res = {
              ext: meta.ext,
              origExt: meta.origExt || meta.ext,
              relPath: `${REL_MEDIA_DIR}/${finalName}`,
              absPath: finalPath,
              width: meta.width || 800,
              height: meta.height || 450,
              byteLength: meta.byteLength,
              origByteLength: meta.origByteLength || meta.byteLength,
              source: `data:image/${mimeSub}`,
            };
            lruSet(MEM_CACHE, memKey, res, 120);
            return res;
          }
        }
      }

      const fallbackExt = normalizeExt(mimeSub) || "png";
      const tmpPath = `${cacheDir}/${baseKey}.dec.tmp`;
      try {
        const bytes = await writeBase64Binary(payload.replace(/[^A-Za-z0-9+/=]/g, ""), tmpPath);
        const realExt = detectImageFormat(bytes, fallbackExt);
        if (realExt === "html") throw new Error(tr("无效的 Data URI 图片", "Invalid data URI image"));
        const res = await stageMaterializedFile({
          srcPath: tmpPath,
          cacheDir,
          baseKey,
          realExt,
          origExt: resolveOrigExt(mimeSub, realExt),
          headBytes: bytes,
          origByteLength: bytes.length,
          source: `data:image/${mimeSub}`,
          forceRefresh: true,
        });
        lruSet(MEM_CACHE, memKey, res, 120);
        return res;
      } finally {
        await fs.unlink(tmpPath).catch(() => {});
      }
    }

    // 2. Remote HTTP/HTTPS URL
    if (isRemoteUrl) {
      const hash = fnv1aHex(`${CACHE_VER}:url:${raw}`);
      const metaPath = `${cacheDir}/${CACHE_VER}_url_${hash}.meta`;
      if (!forceRefresh) {
        const meta = await readMeta(metaPath);
        if (meta) {
          const finalName = `${CACHE_VER}_url_${hash}.${meta.ext}`;
          const finalPath = `${cacheDir}/${finalName}`;
          const exists = await fs.exists(finalPath).catch(() => false);
          if (exists) {
            const res = {
              ext: meta.ext,
              origExt: meta.origExt || meta.ext,
              relPath: `${REL_MEDIA_DIR}/${finalName}`,
              absPath: finalPath,
              width: meta.width || 800,
              height: meta.height || 450,
              byteLength: meta.byteLength,
              origByteLength: meta.origByteLength || meta.byteLength,
              source: raw,
            };
            lruSet(MEM_CACHE, memKey, res, 120);
            return res;
          }
        }
      }

      const info = await downloadRemoteUrl(raw, cacheDir, hash, guessExt(raw));
      await fs
        .writeFile(
          metaPath,
          JSON.stringify({
            ext: info.ext,
            origExt: info.origExt || info.ext,
            width: info.width,
            height: info.height,
            byteLength: info.byteLength,
            origByteLength: info.origByteLength || info.byteLength,
            savedAt: Date.now(),
          }),
        )
        .catch(() => {});
      const res = {
        ext: info.ext,
        origExt: info.origExt || info.ext,
        relPath: info.relPath,
        absPath: info.absPath,
        width: info.width,
        height: info.height,
        byteLength: info.byteLength,
        origByteLength: info.origByteLength || info.byteLength,
        source: raw,
      };
      lruSet(MEM_CACHE, memKey, res, 120);
      return res;
    }

    // 3. Local or SSH-remote file path
    const decodedRel = safeDecodeLocalPath(raw);
    const resolvedDecoded = joinPath(baseDir || "", decodedRel);
    const resolvedRaw = joinPath(baseDir || "", raw.split("?")[0].split("#")[0]);
    const pathHash = fnv1aHex(`${CACHE_VER}:${on ?? "local"}:${resolvedDecoded}`);
    const rawFileExt = rawExtFromSrc(resolvedDecoded);
    const guessedExt = normalizeExt(rawFileExt) || "png";

    // 3a. Remote SSH machine file
    if (on) {
      const baseKey = `${CACHE_VER}_ssh_${pathHash}`;
      const metaPath = `${cacheDir}/${baseKey}.meta`;
      if (!forceRefresh) {
        const meta = await readMeta(metaPath);
        if (meta) {
          const finalName = `${baseKey}.${meta.ext}`;
          const finalPath = `${cacheDir}/${finalName}`;
          const exists = await fs.exists(finalPath).catch(() => false);
          if (exists) {
            const res = {
              ext: meta.ext,
              origExt: meta.origExt || meta.ext,
              relPath: `${REL_MEDIA_DIR}/${finalName}`,
              absPath: finalPath,
              width: meta.width || 800,
              height: meta.height || 450,
              byteLength: meta.byteLength,
              origByteLength: meta.origByteLength || meta.byteLength,
              source: resolvedDecoded,
            };
            lruSet(MEM_CACHE, memKey, res, 120);
            return res;
          }
        }
      }

      if (guessedExt === "svg") {
        const rawSvg = await readTextFile(resolvedDecoded, { on });
        if (!rawSvg) throw new Error(tr("无法读取远程 SVG 图片", "Failed to read remote SVG image"));
        const svgText = normalizeSvgForGpui(rawSvg);
        const finalName = `${baseKey}.svg`;
        const finalPath = `${cacheDir}/${finalName}`;
        await fs.writeFile(finalPath, svgText);
        const bytes = await fs.readFile(finalPath);
        const dims = parseImageDimensions(bytes, "svg", svgText);
        const res = {
          ext: "svg",
          origExt: "svg",
          relPath: `${REL_MEDIA_DIR}/${finalName}`,
          absPath: finalPath,
          width: dims.width,
          height: dims.height,
          byteLength: bytes.length,
          origByteLength: bytes.length,
          source: resolvedDecoded,
        };
        await fs
          .writeFile(
            metaPath,
            JSON.stringify({
              ext: "svg",
              origExt: "svg",
              width: dims.width,
              height: dims.height,
              byteLength: bytes.length,
              origByteLength: bytes.length,
            }),
          )
          .catch(() => {});
        lruSet(MEM_CACHE, memKey, res, 120);
        return res;
      }

      const r = await exec("base64", [resolvedDecoded], { on, timeout: 30000 });
      if (r.code !== 0) throw new Error(r.stderr || tr("无法读取远程图片", "Failed to read remote image"));
      const cleanB64 = r.stdout.replace(/[^A-Za-z0-9+/=]/g, "");
      const tmpPath = `${cacheDir}/${baseKey}.dec.tmp`;
      try {
        const bytes = await writeBase64Binary(cleanB64, tmpPath);
        const realExt = detectImageFormat(bytes, guessedExt);
        if (realExt === "html") throw new Error(tr("文件不是有效的图片格式", "File is not a valid image"));
        const origExt = resolveOrigExt(rawFileExt, realExt);
        const res = await stageMaterializedFile({
          srcPath: tmpPath,
          cacheDir,
          baseKey,
          realExt,
          origExt,
          headBytes: bytes,
          origByteLength: bytes.length,
          source: resolvedDecoded,
          forceRefresh: true,
        });
        lruSet(MEM_CACHE, memKey, res, 120);
        return res;
      } finally {
        await fs.unlink(tmpPath).catch(() => {});
      }
    }

    // 3b. Local filesystem image
    // Try direct fs.readFile first (fast <2ms, works for all files inside $HOME)
    let resolved = resolvedDecoded;
    let bytes = null;
    try {
      bytes = await fs.readFile(resolvedDecoded);
    } catch {
      if (resolvedRaw !== resolvedDecoded) {
        try {
          bytes = await fs.readFile(resolvedRaw);
          resolved = resolvedRaw;
        } catch {}
      }
    }

    if (bytes && bytes.length > 0) {
      const realExt = detectImageFormat(bytes, guessedExt);
      if (realExt === "html") throw new Error(tr("文件不是有效的图片格式", "File is not a valid image"));
      const fp = bytesFingerprint(bytes);
      const baseKey = `${CACHE_VER}_${pathHash}_${fp}`;
      const origExt = resolveOrigExt(rawFileExt, realExt);
      const res = await stageMaterializedFile({
        srcPath: resolved,
        cacheDir,
        baseKey,
        realExt,
        origExt,
        headBytes: bytes,
        origByteLength: bytes.length,
        source: resolved,
        forceRefresh,
      });
      lruSet(MEM_CACHE, memKey, res, 120);
      return res;
    }

    // Fallback for local files exceeding fs.readFile's byte limit or outside $HOME sandbox:
    let probe = await probeLocalImageHeader(resolvedDecoded);
    if (probe) {
      resolved = resolvedDecoded;
    } else if (resolvedRaw !== resolvedDecoded) {
      probe = await probeLocalImageHeader(resolvedRaw);
      if (probe) resolved = resolvedRaw;
    }

    if (probe && probe.size > 0) {
      const realExt = detectImageFormat(probe.headBytes, guessedExt);
      if (realExt === "html") throw new Error(tr("文件不是有效的图片格式", "File is not a valid image"));
      const fp = fnv1aHex(`${probe.size}:${probe.mtime}:${bytesFingerprint(probe.headBytes)}`);
      const baseKey = `${CACHE_VER}_${pathHash}_${fp}`;
      const origExt = resolveOrigExt(rawFileExt, realExt);
      const res = await stageMaterializedFile({
        srcPath: resolved,
        cacheDir,
        baseKey,
        realExt,
        origExt,
        headBytes: probe.headBytes,
        origByteLength: probe.size,
        source: resolved,
        forceRefresh,
        verifyCopyRead: false,
      });
      lruSet(MEM_CACHE, memKey, res, 120);
      return res;
    }

    // Last-resort copy into appHome() cache when probe failed
    const tmpPath = `${cacheDir}/${CACHE_VER}_ext_${pathHash}.tmp`;
    try {
      let copiedBytes;
      try {
        copiedBytes = await copyLocalFileBinary(resolvedDecoded, tmpPath);
        resolved = resolvedDecoded;
      } catch (e1) {
        if (resolvedRaw !== resolvedDecoded) {
          copiedBytes = await copyLocalFileBinary(resolvedRaw, tmpPath);
          resolved = resolvedRaw;
        } else {
          throw e1;
        }
      }

      const realExt = detectImageFormat(copiedBytes, guessedExt);
      if (realExt === "html") {
        throw new Error(tr("文件不是有效的图片格式", "File is not a valid image"));
      }
      const fp = bytesFingerprint(copiedBytes);
      const baseKey = `${CACHE_VER}_${pathHash}_${fp}`;
      const origExt = resolveOrigExt(rawFileExt, realExt);
      const res = await stageMaterializedFile({
        srcPath: tmpPath,
        cacheDir,
        baseKey,
        realExt,
        origExt,
        headBytes: copiedBytes,
        origByteLength: copiedBytes.length,
        source: resolved,
        forceRefresh,
      });
      lruSet(MEM_CACHE, memKey, res, 120);
      return res;
    } finally {
      await fs.unlink(tmpPath).catch(() => {});
    }
  });

  IN_FLIGHT.set(memKey, task);
  try {
    return await task;
  } finally {
    IN_FLIGHT.delete(memKey);
  }
}

export {
  blockSearchableText,
  classifyDiffLine,
  collectAllImageSources,
  collectAllMermaidBlocks,
  decodeHtmlEntities,
  findMatchRanges,
  formatLatexInline,
  GITHUB_EMOJI,
  githubSlug,
  isDarkColorHex,
  measureDisplayWidth,
  needsRichInlineRenderer,
  parseCssColorChip,
  parseInlineTokens,
  parseLatexDisplay,
  parseMarkdownBlocks,
  parseMermaidDiagram,
  preprocessMarkdownInline,
  renderMermaidToSvg,
  replaceGitHubEmoji,
  resolveReferenceLinks,
  searchMarkdownBlocks,
  splitTableRow,
  stripMarkdownToPlainText,
  tokenizeMarkdownCode,
} from "./md-github.js";

export function resolveRelativeLink(url, currentFileAbsPath) {
  if (!url) return { kind: "empty" };
  const raw = String(url).trim();
  if (/^(?:https?:\/\/|mailto:)/i.test(raw)) return { kind: "web", url: raw };
  if (raw.startsWith("#")) return { kind: "anchor", anchor: decodeURIComponentSafe(raw.slice(1)) };
  const hashIdx = raw.indexOf("#");
  const anchor = hashIdx >= 0 ? decodeURIComponentSafe(raw.slice(hashIdx + 1)) : null;
  const cleanUrl = (hashIdx >= 0 ? raw.slice(0, hashIdx) : raw).split("?")[0];
  if (/^file:\/\//i.test(cleanUrl)) {
    return { kind: "file", path: fileUriToPath(cleanUrl), anchor };
  }
  const decoded = decodeURIComponentSafe(cleanUrl);
  const base = toSlash(currentFileAbsPath || "").replace(/\/[^/]*$/, "");
  const abs = joinPath(base, decoded);
  return { kind: "file", path: abs, anchor };
}

function decodeURIComponentSafe(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
