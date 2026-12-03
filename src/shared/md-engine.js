import * as fs from "fs/promises";
import { appHome, exec, readTextFile } from "herdr";
import { execPwsh, isWindowsExec, joinPath, toNativePath, toSlash } from "./utils.js";
import { tr } from "./i18n.js";
import { lruSet } from "./perf-guard.js";

const CACHE_VER = "v3";
const REL_MEDIA_DIR = "data/plus-viewer/media";
const MAX_CONCURRENT = 3;
const KNOWN_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico"]);

const MEM_CACHE = new Map();
const IN_FLIGHT = new Map();
let activeJobs = 0;
const waitQueue = [];
let cleanedOnce = false;

function withConcurrency(fn) {
  return new Promise((resolve, reject) => {
    const run = async () => {
      activeJobs++;
      try {
        resolve(await fn());
      } catch (e) {
        reject(e);
      } finally {
        activeJobs--;
        const next = waitQueue.shift();
        if (next) next();
      }
    };
    if (activeJobs < MAX_CONCURRENT) run();
    else waitQueue.push(run);
  });
}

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

export function detectImageFormat(u8, fallbackExt = "png") {
  const normFallback = fallbackExt === "jpeg" ? "jpg" : KNOWN_EXTS.has(fallbackExt) ? fallbackExt : "png";
  if (!u8 || u8.length < 4) return normFallback;

  // PNG
  if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) return "png";
  // JPEG
  if (u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return "jpg";
  // GIF
  if (u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x38) return "gif";
  // WEBP (RIFF....WEBP)
  if (
    u8.length >= 12 &&
    u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[3] === 0x46 &&
    u8[8] === 0x57 && u8[9] === 0x45 && u8[10] === 0x42 && u8[11] === 0x50
  ) {
    return "webp";
  }
  // BMP
  if (u8[0] === 0x42 && u8[1] === 0x4d) return "bmp";
  // ICO / CUR
  if (u8[0] === 0x00 && u8[1] === 0x00 && (u8[2] === 0x01 || u8[2] === 0x02) && u8[3] === 0x00) return "ico";

  // Text-based formats: SVG vs HTML error pages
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
    // ICO
    if (u8[0] === 0x00 && u8[1] === 0x00 && u8[2] === 0x01 && u8[3] === 0x00 && u8.length >= 8) {
      const width = u8[6] || 256;
      const height = u8[7] || 256;
      return { width, height };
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
  } catch {}
  return { width: 800, height: 450 };
}

function guessExt(src) {
  const clean = String(src || "").split("?")[0].split("#")[0];
  const m = /\.([A-Za-z0-9]{2,5})$/.exec(clean);
  if (!m) return "";
  const ext = m[1].toLowerCase();
  return ext === "jpeg" ? "jpg" : ext;
}

function safeDecodeLocalPath(raw) {
  const clean = String(raw || "").split("?")[0].split("#")[0];
  try {
    return decodeURIComponent(clean);
  } catch {
    return clean;
  }
}

async function copyLocalFileBinary(srcPath, dstPath) {
  if (isWindowsExec(null)) {
    const srcWin = toNativePath(srcPath);
    const dstWin = toNativePath(dstPath);
    const hasCmdMeta = /[&^%!<>|]/.test(srcWin) || /[&^%!<>|]/.test(dstWin);
    if (!hasCmdMeta) {
      const r = await exec("cmd", ["/d", "/c", "copy", "/y", "/b", srcWin, dstWin], { timeout: 15000 }).catch(() => null);
      if (r && r.code === 0) {
        const chk = await fs.readFile(dstPath).catch(() => null);
        if (chk && chk.length > 0) return chk;
      }
    }
    const sEsc = srcWin.replace(/'/g, "''");
    const dEsc = dstWin.replace(/'/g, "''");
    const pr = await execPwsh(
      ["-NoProfile", "-NonInteractive", "-Command", `[IO.File]::Copy('${sEsc}', '${dEsc}', $true)`],
      { timeout: 20000 },
    );
    if (pr.code !== 0) throw new Error(pr.stderr || pr.stdout || tr("复制本地图片失败", "Failed to copy local image"));
    const chk = await fs.readFile(dstPath);
    if (!chk || chk.length === 0) throw new Error(tr("图片内容为空", "Image file is empty"));
    return chk;
  }
  const r = await exec("cp", ["-f", srcPath, dstPath], { timeout: 15000 });
  if (r.code !== 0) throw new Error(r.stderr || r.stdout || tr("复制本地图片失败", "Failed to copy local image"));
  const chk = await fs.readFile(dstPath);
  if (!chk || chk.length === 0) throw new Error(tr("图片内容为空", "Image file is empty"));
  return chk;
}

async function writeBase64Binary(cleanB64, dstPath) {
  const b64Path = `${dstPath}.b64`;
  await fs.writeFile(b64Path, cleanB64);
  try {
    if (isWindowsExec(null)) {
      const b64Win = toNativePath(b64Path);
      const dstWin = toNativePath(dstPath);
      const cr = await exec("certutil", ["-f", "-decode", b64Win, dstWin], { timeout: 20000 }).catch(() => null);
      let ok = false;
      if (cr && cr.code === 0) {
        const chk = await fs.readFile(dstPath).catch(() => null);
        if (chk && chk.length > 0) ok = true;
      }
      if (!ok) {
        const bEsc = b64Win.replace(/'/g, "''");
        const dEsc = dstWin.replace(/'/g, "''");
        const ps = `[IO.File]::WriteAllBytes('${dEsc}', [Convert]::FromBase64String([IO.File]::ReadAllText('${bEsc}')))`;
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

async function downloadRemoteUrl(url, cacheDir, hash, guessedExt) {
  // Fast zero-subprocess path for SVG / badge URLs via built-in fetch()
  const likelySvg =
    guessedExt === "svg" ||
    /img\.shields\.io|badgen\.net|badge\.fury\.io|shields\.io\/badge|readme-typing-svg|capsule-render|github-readme-stats|github-readme-streak-stats|streak-stats\.demolab\.com|github-profile-trophy|skillicons\.dev|go-skill-icons|contrib\.rocks|star-history\.com|komarev\.com|visitor-badge|hits\.seeyoufarm\.com|raw\.githubusercontent\.com\/[^?#]*\.svg(?:[?#]|$)/i.test(url);
  if (likelySvg && typeof fetch === "function") {
    try {
      const resp = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 HerdrPlus/1.0", Accept: "image/svg+xml,image/*,*/*;q=0.8" },
      });
      if (resp && resp.ok) {
        const txt = await resp.text();
        const trimmed = String(txt || "").replace(/^\uFEFF/, "").trimStart();
        if (/<svg\b/i.test(trimmed) && !/^<(?:!doctype\s+html|html\b)/i.test(trimmed)) {
          const finalName = `${CACHE_VER}_url_${hash}.svg`;
          const finalPath = `${cacheDir}/${finalName}`;
          await fs.writeFile(finalPath, txt);
          const bytes = await fs.readFile(finalPath);
          if (bytes && bytes.length > 0) {
            const dims = parseImageDimensions(bytes, "svg", txt);
            return {
              ext: "svg",
              relPath: `${REL_MEDIA_DIR}/${finalName}`,
              absPath: finalPath,
              width: dims.width,
              height: dims.height,
              byteLength: bytes.length,
            };
          }
        }
      }
    } catch {
      // Fall through to curl
    }
  }

  const tmpPath = `${cacheDir}/${CACHE_VER}_url_${hash}.dl.tmp`;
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

  const bytes = await fs.readFile(tmpPath).catch(() => null);
  if (!bytes || bytes.length === 0) {
    await fs.unlink(tmpPath).catch(() => {});
    throw new Error(tr("远程图片响应为空", "Remote image response was empty"));
  }

  const realExt = detectImageFormat(bytes, guessedExt || "png");
  if (realExt === "html") {
    await fs.unlink(tmpPath).catch(() => {});
    throw new Error(tr("链接返回的是网页而非图片", "URL returned an HTML page instead of an image"));
  }

  const finalName = `${CACHE_VER}_url_${hash}.${realExt}`;
  const finalPath = `${cacheDir}/${finalName}`;
  let utf8 = null;

  if (realExt === "svg") {
    utf8 = await fs.readFile(tmpPath, "utf8");
    await fs.writeFile(finalPath, utf8);
    await fs.unlink(tmpPath).catch(() => {});
  } else {
    await copyLocalFileBinary(tmpPath, finalPath);
    await fs.unlink(tmpPath).catch(() => {});
  }

  const dims = parseImageDimensions(bytes, realExt, utf8);
  return {
    ext: realExt,
    relPath: `${REL_MEDIA_DIR}/${finalName}`,
    absPath: finalPath,
    width: dims.width,
    height: dims.height,
    byteLength: bytes.length,
  };
}

export function clearImageMemCache(srcKey = null) {
  if (!srcKey) MEM_CACHE.clear();
  else MEM_CACHE.delete(srcKey);
}

export async function stageImageToAppCache(srcPathOrUrl, baseDir, on = null, { forceRefresh = false } = {}) {
  const raw = String(srcPathOrUrl ?? "").trim().replace(/^<(.+)>$/, "$1").trim();
  if (!raw) throw new Error(tr("图片路径为空", "Empty image source"));

  const isDataUri = /^data:image\//i.test(raw);
  const isRemoteUrl = /^https?:\/\//i.test(raw);
  const memKey = `${on ?? "local"}::${isRemoteUrl || isDataUri ? raw : joinPath(baseDir || "", raw)}`;

  if (!forceRefresh && MEM_CACHE.has(memKey)) {
    const cached = MEM_CACHE.get(memKey);
    lruSet(MEM_CACHE, memKey, cached, 120);
    return cached;
  }
  if (!forceRefresh && IN_FLIGHT.has(memKey)) {
    return IN_FLIGHT.get(memKey);
  }

  const task = withConcurrency(async () => {
    const cacheDir = `${toSlash(appHome())}/${REL_MEDIA_DIR}`;
    await fs.mkdir(cacheDir, { recursive: true });
    if (!cleanedOnce) cleanupZeroByteCache(cacheDir).catch(() => {});

    // 1. Inline Data URI (data:image/svg+xml,... or data:image/png;base64,...)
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
        await fs.writeFile(finalPath, svgText);
        const bytes = await fs.readFile(finalPath);
        const dims = parseImageDimensions(bytes, "svg", svgText);
        const res = {
          relPath: `${REL_MEDIA_DIR}/${finalName}`,
          absPath: finalPath,
          width: dims.width,
          height: dims.height,
          byteLength: bytes.length,
          source: "data:image/svg+xml",
        };
        lruSet(MEM_CACHE, memKey, res, 120);
        return res;
      }

      if (!params.includes(";base64")) {
        throw new Error(tr("暂不支持非 Base64 的二进制 Data URI", "Unsupported non-base64 binary data URI"));
      }
      const ext = mimeSub === "jpeg" ? "jpg" : KNOWN_EXTS.has(mimeSub) ? mimeSub : "png";
      const finalName = `${CACHE_VER}_data_${hash}.${ext}`;
      const finalPath = `${cacheDir}/${finalName}`;
      let bytes = !forceRefresh ? await fs.readFile(finalPath).catch(() => null) : null;
      if (!bytes || bytes.length === 0) {
        bytes = await writeBase64Binary(payload.replace(/[^A-Za-z0-9+/=]/g, ""), finalPath);
      }
      const dims = parseImageDimensions(bytes, ext);
      const res = {
        relPath: `${REL_MEDIA_DIR}/${finalName}`,
        absPath: finalPath,
        width: dims.width,
        height: dims.height,
        byteLength: bytes.length,
        source: `data:image/${mimeSub}`,
      };
      lruSet(MEM_CACHE, memKey, res, 120);
      return res;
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
          const cached = await fs.readFile(finalPath).catch(() => null);
          if (cached && cached.length > 0) {
            const res = {
              relPath: `${REL_MEDIA_DIR}/${finalName}`,
              absPath: finalPath,
              width: meta.width || 800,
              height: meta.height || 450,
              byteLength: cached.length,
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
            width: info.width,
            height: info.height,
            byteLength: info.byteLength,
            savedAt: Date.now(),
          }),
        )
        .catch(() => {});
      const res = {
        relPath: info.relPath,
        absPath: info.absPath,
        width: info.width,
        height: info.height,
        byteLength: info.byteLength,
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
    const guessedExt = guessExt(resolvedDecoded) || "png";

    // 3a. Remote SSH machine file
    if (on) {
      const metaPath = `${cacheDir}/${CACHE_VER}_ssh_${pathHash}.meta`;
      if (!forceRefresh) {
        const meta = await readMeta(metaPath);
        if (meta) {
          const finalName = `${CACHE_VER}_ssh_${pathHash}.${meta.ext}`;
          const finalPath = `${cacheDir}/${finalName}`;
          const cached = await fs.readFile(finalPath).catch(() => null);
          if (cached && cached.length > 0) {
            const res = {
              relPath: `${REL_MEDIA_DIR}/${finalName}`,
              absPath: finalPath,
              width: meta.width || 800,
              height: meta.height || 450,
              byteLength: cached.length,
              source: resolvedDecoded,
            };
            lruSet(MEM_CACHE, memKey, res, 120);
            return res;
          }
        }
      }

      if (guessedExt === "svg") {
        const svgText = await readTextFile(resolvedDecoded, { on });
        if (!svgText) throw new Error(tr("无法读取远程 SVG 图片", "Failed to read remote SVG image"));
        const finalName = `${CACHE_VER}_ssh_${pathHash}.svg`;
        const finalPath = `${cacheDir}/${finalName}`;
        await fs.writeFile(finalPath, svgText);
        const bytes = await fs.readFile(finalPath);
        const dims = parseImageDimensions(bytes, "svg", svgText);
        await fs
          .writeFile(metaPath, JSON.stringify({ ext: "svg", width: dims.width, height: dims.height, byteLength: bytes.length }))
          .catch(() => {});
        const res = {
          relPath: `${REL_MEDIA_DIR}/${finalName}`,
          absPath: finalPath,
          width: dims.width,
          height: dims.height,
          byteLength: bytes.length,
          source: resolvedDecoded,
        };
        lruSet(MEM_CACHE, memKey, res, 120);
        return res;
      }

      const r = await exec("base64", [resolvedDecoded], { on, timeout: 30000 });
      if (r.code !== 0) throw new Error(r.stderr || tr("无法读取远程图片", "Failed to read remote image"));
      const cleanB64 = r.stdout.replace(/[^A-Za-z0-9+/=]/g, "");
      const tmpPath = `${cacheDir}/${CACHE_VER}_ssh_${pathHash}.dec.tmp`;
      const bytes = await writeBase64Binary(cleanB64, tmpPath);
      const realExt = detectImageFormat(bytes, guessedExt);
      const finalName = `${CACHE_VER}_ssh_${pathHash}.${realExt}`;
      const finalPath = `${cacheDir}/${finalName}`;
      let utf8 = null;
      if (realExt === "svg") {
        utf8 = await fs.readFile(tmpPath, "utf8");
        await fs.writeFile(finalPath, utf8);
      } else {
        await copyLocalFileBinary(tmpPath, finalPath);
      }
      await fs.unlink(tmpPath).catch(() => {});
      const dims = parseImageDimensions(bytes, realExt, utf8);
      await fs
        .writeFile(metaPath, JSON.stringify({ ext: realExt, width: dims.width, height: dims.height, byteLength: bytes.length }))
        .catch(() => {});
      const res = {
        relPath: `${REL_MEDIA_DIR}/${finalName}`,
        absPath: finalPath,
        width: dims.width,
        height: dims.height,
        byteLength: bytes.length,
        source: resolvedDecoded,
      };
      lruSet(MEM_CACHE, memKey, res, 120);
      return res;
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
      const finalName = `${CACHE_VER}_${pathHash}_${fp}.${realExt}`;
      const finalPath = `${cacheDir}/${finalName}`;
      let utf8 = null;

      // Disk cache hit check (avoids spawning any copy process when already staged!)
      let cachedOk = false;
      if (!forceRefresh) {
        const existing = await fs.readFile(finalPath).catch(() => null);
        if (existing && existing.length === bytes.length) cachedOk = true;
      }

      if (!cachedOk) {
        if (realExt === "svg") {
          // NOTE: Herdr's fs.writeFile only writes non-zero bytes for UTF-8 strings (Uint8Array writes 0 bytes)
          utf8 = await fs.readFile(resolved, "utf8");
          await fs.writeFile(finalPath, utf8);
        } else {
          await copyLocalFileBinary(resolved, finalPath);
        }
      } else if (realExt === "svg") {
        utf8 = await fs.readFile(finalPath, "utf8").catch(() => null);
      }

      const dims = parseImageDimensions(bytes, realExt, utf8);
      const res = {
        relPath: `${REL_MEDIA_DIR}/${finalName}`,
        absPath: finalPath,
        width: dims.width,
        height: dims.height,
        byteLength: bytes.length,
        source: resolved,
      };
      lruSet(MEM_CACHE, memKey, res, 120);
      return res;
    }

    // Fallback for local files outside $HOME (where fs.readFile is sandboxed to $HOME):
    // copy into appHome() cache first, then read/inspect from inside appHome()
    const tmpPath = `${cacheDir}/${CACHE_VER}_ext_${pathHash}.tmp`;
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
      await fs.unlink(tmpPath).catch(() => {});
      throw new Error(tr("文件不是有效的图片格式", "File is not a valid image"));
    }
    const fp = bytesFingerprint(copiedBytes);
    const finalName = `${CACHE_VER}_${pathHash}_${fp}.${realExt}`;
    const finalPath = `${cacheDir}/${finalName}`;
    let utf8 = null;

    if (realExt === "svg") {
      utf8 = await fs.readFile(tmpPath, "utf8");
      await fs.writeFile(finalPath, utf8);
    } else {
      const existing = !forceRefresh ? await fs.readFile(finalPath).catch(() => null) : null;
      if (!existing || existing.length !== copiedBytes.length) {
        await copyLocalFileBinary(tmpPath, finalPath);
      }
    }
    await fs.unlink(tmpPath).catch(() => {});

    const dims = parseImageDimensions(copiedBytes, realExt, utf8);
    const res = {
      relPath: `${REL_MEDIA_DIR}/${finalName}`,
      absPath: finalPath,
      width: dims.width,
      height: dims.height,
      byteLength: copiedBytes.length,
      source: resolved,
    };
    lruSet(MEM_CACHE, memKey, res, 120);
    return res;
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
