import * as fs from "fs/promises";
import { exec, home, readTextFile } from "herdr";
import { execPwsh, isWindowsExec, isWslMode, toNativePath } from "./utils.js";
import { tr } from "./i18n.js";

const DEFAULT_MAX_BYTES = 512 * 1024; // 512 KiB preview cap for huge files
const DEFAULT_MAX_CHARS = 500000;

export function formatByteSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function utf8BytesOf(str) {
  const s = String(str ?? "");
  const out = [];
  for (let i = 0; i < s.length; i++) {
    const cp = s.codePointAt(i);
    if (cp > 0xffff) i++;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return new Uint8Array(out);
}

function encodeBase64Bytes(bytes) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += chars[b0 >> 2];
    out += chars[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? chars[((b1 & 15) << 2) | (b2 >> 6)] : "=";
    out += i + 2 < bytes.length ? chars[b2 & 63] : "=";
  }
  return out;
}

function encodeUtf8Base64(str) {
  return encodeBase64Bytes(utf8BytesOf(str));
}

const B64_LUT = (() => {
  const lut = new Int16Array(128).fill(-1);
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < chars.length; i++) lut[chars.charCodeAt(i)] = i;
  return lut;
})();

function decodeBase64ToBytes(b64) {
  const s = String(b64 ?? "").replace(/[^A-Za-z0-9+/=]/g, "");
  if (!s.length) return new Uint8Array(0);
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  const out = new Uint8Array(Math.max(0, (s.length >> 2) * 3 - pad));
  let j = 0;
  for (let i = 0; i + 3 < s.length; i += 4) {
    const c0 = B64_LUT[s.charCodeAt(i) & 127];
    const c1 = B64_LUT[s.charCodeAt(i + 1) & 127];
    const c2 = s.charCodeAt(i + 2) === 61 ? 0 : B64_LUT[s.charCodeAt(i + 2) & 127];
    const c3 = s.charCodeAt(i + 3) === 61 ? 0 : B64_LUT[s.charCodeAt(i + 3) & 127];
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) break;
    const n = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (j < out.length) out[j++] = (n >> 16) & 0xff;
    if (j < out.length) out[j++] = (n >> 8) & 0xff;
    if (j < out.length) out[j++] = n & 0xff;
  }
  return j === out.length ? out : out.subarray(0, j);
}

function codesToString(codes) {
  let out = "";
  const CHUNK = 8192;
  for (let i = 0; i < codes.length; i += CHUNK) {
    out += String.fromCharCode(...codes.slice(i, i + CHUNK));
  }
  return out;
}

function pushCodePoint(codes, cp) {
  if (cp <= 0xffff) {
    codes.push(cp);
  } else {
    const adj = cp - 0x10000;
    codes.push(0xd800 + (adj >> 10), 0xdc00 + (adj & 0x3ff));
  }
}

export function decodeUtf8Strict(bytes, { allowTruncatedTail = false, startOffset = 0 } = {}) {
  const codes = [];
  let i = startOffset;
  const len = bytes.length;
  while (i < len) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      codes.push(b0);
      i++;
      continue;
    }
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      if (i + 1 >= len) {
        if (allowTruncatedTail) break;
        return { ok: false };
      }
      const b1 = bytes[i + 1];
      if ((b1 & 0xc0) !== 0x80) return { ok: false };
      codes.push(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      i += 2;
      continue;
    }
    if (b0 >= 0xe0 && b0 <= 0xef) {
      if (i + 2 >= len) {
        if (allowTruncatedTail && (i + 1 >= len || (bytes[i + 1] & 0xc0) === 0x80)) break;
        return { ok: false };
      }
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return { ok: false };
      if (b0 === 0xe0 && b1 < 0xa0) return { ok: false };
      if (b0 === 0xed && b1 >= 0xa0) return { ok: false };
      codes.push(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
      i += 3;
      continue;
    }
    if (b0 >= 0xf0 && b0 <= 0xf4) {
      if (i + 3 >= len) {
        if (allowTruncatedTail) {
          let validPrefix = true;
          for (let k = i + 1; k < len; k++) {
            if ((bytes[k] & 0xc0) !== 0x80) {
              validPrefix = false;
              break;
            }
          }
          if (validPrefix) break;
        }
        return { ok: false };
      }
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return { ok: false };
      if (b0 === 0xf0 && b1 < 0x90) return { ok: false };
      if (b0 === 0xf4 && b1 > 0x8f) return { ok: false };
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      pushCodePoint(codes, cp);
      i += 4;
      continue;
    }
    return { ok: false };
  }
  return { ok: true, text: codesToString(codes) };
}

function looksLikeMostlyUtf8(bytes, startOffset = 0) {
  let validMulti = 0;
  let invalid = 0;
  let i = startOffset;
  const len = Math.min(bytes.length, startOffset + 65536);
  while (i < len) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      i++;
      continue;
    }
    if (b0 >= 0xc2 && b0 <= 0xdf && i + 1 < len && (bytes[i + 1] & 0xc0) === 0x80) {
      validMulti++;
      i += 2;
    } else if (
      b0 >= 0xe0 &&
      b0 <= 0xef &&
      i + 2 < len &&
      (bytes[i + 1] & 0xc0) === 0x80 &&
      (bytes[i + 2] & 0xc0) === 0x80 &&
      !(b0 === 0xe0 && bytes[i + 1] < 0xa0) &&
      !(b0 === 0xed && bytes[i + 1] >= 0xa0)
    ) {
      validMulti++;
      i += 3;
    } else if (
      b0 >= 0xf0 &&
      b0 <= 0xf4 &&
      i + 3 < len &&
      (bytes[i + 1] & 0xc0) === 0x80 &&
      (bytes[i + 2] & 0xc0) === 0x80 &&
      (bytes[i + 3] & 0xc0) === 0x80
    ) {
      validMulti++;
      i += 4;
    } else {
      invalid++;
      i++;
    }
  }
  return validMulti >= 4 && validMulti / (validMulti + invalid) >= 0.85;
}

function decodeUtf8Lossy(bytes, startOffset = 0) {
  const codes = [];
  let i = startOffset;
  const len = bytes.length;
  while (i < len) {
    const b0 = bytes[i];
    if (b0 < 0x80) {
      codes.push(b0);
      i++;
    } else if (b0 >= 0xc2 && b0 <= 0xdf && i + 1 < len && (bytes[i + 1] & 0xc0) === 0x80) {
      codes.push(((b0 & 0x1f) << 6) | (bytes[i + 1] & 0x3f));
      i += 2;
    } else if (
      b0 >= 0xe0 &&
      b0 <= 0xef &&
      i + 2 < len &&
      (bytes[i + 1] & 0xc0) === 0x80 &&
      (bytes[i + 2] & 0xc0) === 0x80 &&
      !(b0 === 0xe0 && bytes[i + 1] < 0xa0) &&
      !(b0 === 0xed && bytes[i + 1] >= 0xa0)
    ) {
      codes.push(((b0 & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f));
      i += 3;
    } else if (
      b0 >= 0xf0 &&
      b0 <= 0xf4 &&
      i + 3 < len &&
      (bytes[i + 1] & 0xc0) === 0x80 &&
      (bytes[i + 2] & 0xc0) === 0x80 &&
      (bytes[i + 3] & 0xc0) === 0x80
    ) {
      const cp = ((b0 & 0x07) << 18) | ((bytes[i + 1] & 0x3f) << 12) | ((bytes[i + 2] & 0x3f) << 6) | (bytes[i + 3] & 0x3f);
      if (cp <= 0x10ffff) pushCodePoint(codes, cp);
      else codes.push(0xfffd);
      i += 4;
    } else {
      codes.push(0xfffd);
      i++;
    }
  }
  return codesToString(codes);
}

function decodeUtf16(bytes, littleEndian, startOffset = 0) {
  const usable = (bytes.length - startOffset) & ~1;
  const end = startOffset + usable;
  const codes = [];
  for (let i = startOffset; i < end; i += 2) {
    const cu = littleEndian ? (bytes[i] | (bytes[i + 1] << 8)) : ((bytes[i] << 8) | bytes[i + 1]);
    codes.push(cu);
  }
  return codesToString(codes);
}

function decodeUtf32(bytes, littleEndian, startOffset = 0) {
  const usable = (bytes.length - startOffset) & ~3;
  const end = startOffset + usable;
  const codes = [];
  for (let i = startOffset; i < end; i += 4) {
    const cp = littleEndian
      ? (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) >>> 0
      : (((bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3]) >>> 0);
    pushCodePoint(codes, cp <= 0x10ffff ? cp : 0xfffd);
  }
  return codesToString(codes);
}

function decodeLatin1(bytes, startOffset = 0) {
  const codes = new Array(bytes.length - startOffset);
  for (let i = startOffset, j = 0; i < bytes.length; i++, j++) codes[j] = bytes[i];
  return codesToString(codes);
}

function detectBom(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { encoding: "utf-8-bom", offset: 3 };
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xfe && bytes[2] === 0x00 && bytes[3] === 0x00) {
    return { encoding: "utf-32le", offset: 4 };
  }
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0xfe && bytes[3] === 0xff) {
    return { encoding: "utf-32be", offset: 4 };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { encoding: "utf-16le", offset: 2 };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { encoding: "utf-16be", offset: 2 };
  }
  return null;
}

function detectHeuristicUtf16Bytes(bytes) {
  if (bytes.length < 4) return null;
  const sample = Math.min(bytes.length, 1024);
  const pairs = Math.floor(sample / 2);
  let evenZero = 0;
  let oddZero = 0;
  let evenAscii = 0;
  let oddAscii = 0;
  for (let i = 0; i < pairs; i++) {
    const a = bytes[2 * i];
    const b = bytes[2 * i + 1];
    if (a === 0) evenZero++;
    else if (a === 9 || a === 10 || a === 13 || (a >= 32 && a <= 126)) evenAscii++;
    if (b === 0) oddZero++;
    else if (b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126)) oddAscii++;
  }
  const thresh = Math.ceil(pairs * 0.65);
  if (pairs >= 2 && oddZero >= thresh && evenAscii >= thresh) return "utf-16le";
  if (pairs >= 2 && evenZero >= thresh && oddAscii >= thresh) return "utf-16be";
  return null;
}

function looksLikeUtf16AsciiString(str) {
  if (!str || str.length < 4) return null;
  const sample = Math.min(str.length, 1024);
  const pairs = Math.floor(sample / 2);
  let evenZero = 0;
  let oddZero = 0;
  let evenAscii = 0;
  let oddAscii = 0;
  for (let i = 0; i < pairs; i++) {
    const a = str.charCodeAt(2 * i);
    const b = str.charCodeAt(2 * i + 1);
    if (a === 0) evenZero++;
    else if (a === 9 || a === 10 || a === 13 || (a >= 32 && a <= 126)) evenAscii++;
    if (b === 0) oddZero++;
    else if (b === 9 || b === 10 || b === 13 || (b >= 32 && b <= 126)) oddAscii++;
  }
  const thresh = Math.ceil(pairs * 0.65);
  if (pairs >= 2 && oddZero >= thresh && evenAscii >= thresh) return "utf-16le";
  if (pairs >= 2 && evenZero >= thresh && oddAscii >= thresh) return "utf-16be";
  return null;
}

function decodeUtf16AsciiString(str, littleEndian) {
  const usable = str.length & ~1;
  const codes = [];
  for (let i = 0; i < usable; i += 2) {
    const a = str.charCodeAt(i);
    const b = str.charCodeAt(i + 1);
    codes.push(littleEndian ? (a | (b << 8)) : ((a << 8) | b));
  }
  return codesToString(codes);
}

function looksLikeBinaryBytes(bytes, startOffset = 0) {
  const end = Math.min(bytes.length, startOffset + 8192);
  const checked = end - startOffset;
  if (checked <= 0) return false;
  let ctrl = 0;
  for (let i = startOffset; i < end; i++) {
    const b = bytes[i];
    if (b === 0) return true;
    if ((b < 32 && b !== 9 && b !== 10 && b !== 13 && b !== 12 && b !== 8 && b !== 27) || b === 127) {
      ctrl++;
    }
  }
  return checked > 16 && ctrl / checked > 0.08;
}

function capTextChars(text, maxChars) {
  if (!maxChars || text.length <= maxChars) return { text, truncated: false };
  let cut = maxChars;
  // Avoid cutting in the middle of a surrogate pair
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut--;
  return { text: text.slice(0, cut), truncated: true };
}

function buildPwshReadScript(filePath, maxBytes) {
  const b64 = encodeUtf8Base64(toNativePath(filePath));
  return [
    "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);",
    `$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}'));`,
    `$limit=${Math.max(1024, Math.floor(maxBytes))};`,
    "if($p -match '^[A-Za-z]:[\\\\/]'){try{$full=[IO.Path]::GetFullPath($p);if($full.Length -ge 240 -and -not $full.StartsWith('\\\\?\\')){$p='\\\\?\\'+$full}}catch{}};",
    "if(-not(Test-Path -LiteralPath $p)){'{\"ok\":false,\"status\":\"missing\"}';exit 0};",
    "$item=Get-Item -LiteralPath $p -Force -ErrorAction Stop;",
    "if($item -isnot [IO.FileInfo]){'{\"ok\":false,\"status\":\"not_file\"}';exit 0};",
    "$total=[int64]$item.Length;",
    "if($total -eq 0){'{\"ok\":true,\"status\":\"ok\",\"size\":0,\"truncated\":false,\"encoding\":\"utf-8\",\"bom\":false}';'';exit 0};",
    "$readLen=[int][Math]::Min($total,[int64]$limit);",
    "$buf=New-Object byte[] $readLen;",
    "$fs=[IO.File]::Open($p,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete));",
    "try{$off=0;while($off -lt $readLen){$r=$fs.Read($buf,$off,$readLen-$off);if($r -le 0){break};$off+=$r}}finally{$fs.Dispose()};",
    "if($off -lt $readLen){$tmp=New-Object byte[] $off;[Array]::Copy($buf,0,$tmp,0,$off);$buf=$tmp};",
    "$trunc=($total -gt $off);",
    "function Out-TextResult([string]$text,[string]$enc,[bool]$hasBom){$meta=(@{ok=$true;status='ok';size=$total;truncated=$trunc;encoding=$enc;bom=$hasBom}|ConvertTo-Json -Compress);[Console]::WriteLine($meta);[Console]::WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($text)))};",
    "if($buf.Length -ge 3 -and $buf[0] -eq 0xEF -and $buf[1] -eq 0xBB -and $buf[2] -eq 0xBF){$end=$buf.Length;if($trunc){$k=$end-1;$s=0;while($k -ge 3 -and $s -lt 3 -and ($buf[$k] -band 0xC0) -eq 0x80){$k--;$s++};if($k -ge 3 -and ($buf[$k] -band 0x80) -ne 0){$ld=$buf[$k];$nd=if(($ld -band 0xE0) -eq 0xC0){2}elseif(($ld -band 0xF0) -eq 0xE0){3}elseif(($ld -band 0xF8) -eq 0xF0){4}else{1};if($end-$k -lt $nd){$end=$k}}};try{$txt=([Text.UTF8Encoding]::new($false,$true)).GetString($buf,3,$end-3);Out-TextResult $txt 'utf-8-bom' $true;exit 0}catch{}};",
    "if($buf.Length -ge 4 -and $buf[0] -eq 0xFF -and $buf[1] -eq 0xFE -and $buf[2] -eq 0x00 -and $buf[3] -eq 0x00){$u=(($buf.Length-4) -band (-bnot 3));Out-TextResult ([Text.Encoding]::UTF32.GetString($buf,4,$u)) 'utf-32le' $true;exit 0};",
    "if($buf.Length -ge 4 -and $buf[0] -eq 0x00 -and $buf[1] -eq 0x00 -and $buf[2] -eq 0xFE -and $buf[3] -eq 0xFF){$u=(($buf.Length-4) -band (-bnot 3));Out-TextResult ([Text.Encoding]::GetEncoding(12001).GetString($buf,4,$u)) 'utf-32be' $true;exit 0};",
    "if($buf.Length -ge 2 -and $buf[0] -eq 0xFF -and $buf[1] -eq 0xFE){$u=(($buf.Length-2) -band (-bnot 1));Out-TextResult ([Text.Encoding]::Unicode.GetString($buf,2,$u)) 'utf-16le' $true;exit 0};",
    "if($buf.Length -ge 2 -and $buf[0] -eq 0xFE -and $buf[1] -eq 0xFF){$u=(($buf.Length-2) -band (-bnot 1));Out-TextResult ([Text.Encoding]::BigEndianUnicode.GetString($buf,2,$u)) 'utf-16be' $true;exit 0};",
    "if($buf.Length -ge 4){$sm=[Math]::Min($buf.Length,1024);$pr=[Math]::Floor($sm/2);$ez=0;$oz=0;$ea=0;$oa=0;for($i=0;$i -lt $pr;$i++){$a=$buf[2*$i];$b=$buf[2*$i+1];if($a -eq 0){$ez++}elseif($a -eq 9 -or $a -eq 10 -or $a -eq 13 -or ($a -ge 32 -and $a -le 126)){$ea++};if($b -eq 0){$oz++}elseif($b -eq 9 -or $b -eq 10 -or $b -eq 13 -or ($b -ge 32 -and $b -le 126)){$oa++}};if($pr -ge 2 -and $oz -ge [Math]::Ceiling($pr*0.65) -and $ea -ge [Math]::Ceiling($pr*0.65)){Out-TextResult ([Text.Encoding]::Unicode.GetString($buf,0,($buf.Length -band (-bnot 1)))) 'utf-16le' $false;exit 0};if($pr -ge 2 -and $ez -ge [Math]::Ceiling($pr*0.65) -and $oa -ge [Math]::Ceiling($pr*0.65)){Out-TextResult ([Text.Encoding]::BigEndianUnicode.GetString($buf,0,($buf.Length -band (-bnot 1)))) 'utf-16be' $false;exit 0}};",
    "$cl=[Math]::Min($buf.Length,8192);$ct=0;for($i=0;$i -lt $cl;$i++){$b=$buf[$i];if($b -eq 0){(@{ok=$false;status='binary';size=$total}|ConvertTo-Json -Compress);exit 0};if(($b -lt 32 -and $b -ne 9 -and $b -ne 10 -and $b -ne 13 -and $b -ne 12 -and $b -ne 8 -and $b -ne 27) -or $b -eq 127){$ct++}};if($cl -gt 16 -and ($ct/$cl) -gt 0.08){(@{ok=$false;status='binary';size=$total}|ConvertTo-Json -Compress);exit 0};",
    "$u8e=$buf.Length;if($trunc){$k=$u8e-1;$s=0;while($k -ge 0 -and $s -lt 3 -and ($buf[$k] -band 0xC0) -eq 0x80){$k--;$s++};if($k -ge 0 -and ($buf[$k] -band 0x80) -ne 0){$ld=$buf[$k];$nd=if(($ld -band 0xE0) -eq 0xC0){2}elseif(($ld -band 0xF0) -eq 0xE0){3}elseif(($ld -band 0xF8) -eq 0xF0){4}else{1};if($u8e-$k -lt $nd){$u8e=$k}}};",
    "try{$txt=([Text.UTF8Encoding]::new($false,$true)).GetString($buf,0,$u8e);Out-TextResult $txt 'utf-8' $false;exit 0}catch{};",
    "$vm=0;$iv=0;$ii=0;$sl=[Math]::Min($buf.Length,65536);while($ii -lt $sl){$b0=$buf[$ii];if($b0 -lt 0x80){$ii++}elseif($b0 -ge 0xC2 -and $b0 -le 0xDF -and $ii+1 -lt $sl -and ($buf[$ii+1] -band 0xC0) -eq 0x80){$vm++;$ii+=2}elseif($b0 -ge 0xE0 -and $b0 -le 0xEF -and $ii+2 -lt $sl -and ($buf[$ii+1] -band 0xC0) -eq 0x80 -and ($buf[$ii+2] -band 0xC0) -eq 0x80){$vm++;$ii+=3}elseif($b0 -ge 0xF0 -and $b0 -le 0xF4 -and $ii+3 -lt $sl -and ($buf[$ii+1] -band 0xC0) -eq 0x80 -and ($buf[$ii+2] -band 0xC0) -eq 0x80 -and ($buf[$ii+3] -band 0xC0) -eq 0x80){$vm++;$ii+=4}else{$iv++;$ii++}};if($vm -ge 4 -and ($vm/($vm+$iv)) -ge 0.85){Out-TextResult ([Text.Encoding]::UTF8.GetString($buf,0,$u8e)) 'utf-8-lossy' $false;exit 0};",
    "$cps=@(@(54936,'gb18030'),@(936,'gbk'));$ansi=[Globalization.CultureInfo]::CurrentCulture.TextInfo.ANSICodePage;if($ansi -and $ansi -ne 65001 -and $ansi -ne 54936 -and $ansi -ne 936){$cps+=,@($ansi,('cp'+$ansi))};",
    "foreach($pr in $cps){try{$enc=[Text.Encoding]::GetEncoding([int]$pr[0],[Text.EncoderFallback]::ExceptionFallback,[Text.DecoderFallback]::ExceptionFallback);$ends=if($trunc){@($buf.Length,[Math]::Max(0,$buf.Length-1),[Math]::Max(0,$buf.Length-2),[Math]::Max(0,$buf.Length-3))}else{@($buf.Length)};foreach($ln in $ends){try{$txt=$enc.GetString($buf,0,$ln);Out-TextResult $txt ([string]$pr[1]) $false;exit 0}catch{}}}catch{}};",
    "Out-TextResult ([Text.Encoding]::GetEncoding(28591).GetString($buf,0,$buf.Length)) 'latin1' $false",
  ].join("");
}

async function readWindowsPwshTextFile(fullPath, { on = null, maxBytes = DEFAULT_MAX_BYTES, maxChars = DEFAULT_MAX_CHARS } = {}) {
  const ps = buildPwshReadScript(fullPath, maxBytes);
  const r = await execPwsh(["-NoProfile", "-NonInteractive", "-Command", ps], { on, timeout: 15000 });
  if (r.code !== 0) {
    throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim());
  }
  const lines = String(r.stdout ?? "").trim().split(/\r?\n/);
  if (!lines.length || !lines[0]) throw new Error(tr("无法读取文件输出", "Empty output while reading file"));
  const meta = JSON.parse(lines[0]);
  if (!meta?.ok) {
    return {
      ok: false,
      status: meta?.status || "error",
      text: "",
      rawSnapshot: null,
      hasBom: false,
      encoding: null,
      truncated: false,
      totalBytes: meta?.size ?? null,
      readOnly: true,
      error: null,
    };
  }
  const utf8Bytes = lines[1] ? decodeBase64ToBytes(lines[1]) : new Uint8Array(0);
  const dec = decodeUtf8Strict(utf8Bytes);
  const rawText = dec.ok ? dec.text : decodeUtf8Lossy(utf8Bytes);
  const capped = capTextChars(rawText, maxChars);
  const truncated = Boolean(meta.truncated || capped.truncated);
  return {
    ok: true,
    status: "ok",
    text: capped.text,
    rawSnapshot: null,
    hasBom: Boolean(meta.bom),
    encoding: meta.encoding || "utf-8",
    truncated,
    totalBytes: typeof meta.size === "number" ? meta.size : null,
    readOnly: true,
    error: null,
  };
}

async function decodeNonUtf8OnUnix(filePath, { on = null, maxBytes = DEFAULT_MAX_BYTES, bytes = null } = {}) {
  const script =
    'p="$1"; n="$2"; for enc in gb18030 gbk gb2312 big5 shift_jis cp1252; do out=$(head -c "$n" "$p" 2>/dev/null | iconv -f "$enc" -t utf-8 2>/dev/null) && { printf "%s\\n" "$enc"; printf "%s" "$out" | base64 | tr -d "\\n\\r"; exit 0; }; done; if command -v python3 >/dev/null 2>&1; then python3 -c "import sys,base64; d=open(sys.argv[1],\'rb\').read(int(sys.argv[2]));\nfor e in (\'gb18030\',\'gbk\',\'big5\',\'cp932\',\'cp1252\',\'latin1\'):\n try: t=d.decode(e); print(e); print(base64.b64encode(t.encode(\'utf-8\')).decode()); sys.exit(0)\n except Exception: pass" "$p" "$n" && exit 0; fi; exit 1';
  try {
    const r = await exec("sh", ["-c", script, "read_enc", filePath, String(maxBytes)], { on, timeout: 15000 });
    if (r.code === 0 && r.stdout) {
      const nl = r.stdout.indexOf("\n");
      if (nl > 0) {
        const encoding = r.stdout.slice(0, nl).trim();
        const decodedBytes = decodeBase64ToBytes(r.stdout.slice(nl + 1));
        const res = decodeUtf8Strict(decodedBytes);
        if (res.ok) return { encoding, text: res.text };
      }
    }
  } catch {}
  if (bytes) {
    return { encoding: "latin1", text: decodeLatin1(bytes) };
  }
  return null;
}

async function decodeBytesLocallyOrUnix(bytes, filePath, { on = null, totalBytes = null, truncated = false, maxBytes = DEFAULT_MAX_BYTES, maxChars = DEFAULT_MAX_CHARS } = {}) {
  if (!bytes || bytes.length === 0) {
    return {
      ok: true,
      status: "ok",
      text: "",
      rawSnapshot: null,
      hasBom: false,
      encoding: "utf-8",
      truncated: false,
      totalBytes: totalBytes ?? 0,
      readOnly: true,
      error: null,
    };
  }

  const bom = detectBom(bytes);
  if (bom) {
    let text = "";
    if (bom.encoding === "utf-8-bom") {
      const dec = decodeUtf8Strict(bytes, { allowTruncatedTail: truncated, startOffset: bom.offset });
      if (dec.ok) text = dec.text;
      else text = decodeUtf8Lossy(bytes, bom.offset);
    } else if (bom.encoding === "utf-16le") {
      text = decodeUtf16(bytes, true, bom.offset);
    } else if (bom.encoding === "utf-16be") {
      text = decodeUtf16(bytes, false, bom.offset);
    } else if (bom.encoding === "utf-32le") {
      text = decodeUtf32(bytes, true, bom.offset);
    } else if (bom.encoding === "utf-32be") {
      text = decodeUtf32(bytes, false, bom.offset);
    }
    const capped = capTextChars(text, maxChars);
    return {
      ok: true,
      status: "ok",
      text: capped.text,
      rawSnapshot: null,
      hasBom: true,
      encoding: bom.encoding,
      truncated: Boolean(truncated || capped.truncated),
      totalBytes: totalBytes ?? bytes.length,
      readOnly: true,
      error: null,
    };
  }

  const u16 = detectHeuristicUtf16Bytes(bytes);
  if (u16) {
    const raw = decodeUtf16(bytes, u16 === "utf-16le", 0);
    const capped = capTextChars(raw, maxChars);
    return {
      ok: true,
      status: "ok",
      text: capped.text,
      rawSnapshot: null,
      hasBom: false,
      encoding: u16,
      truncated: Boolean(truncated || capped.truncated),
      totalBytes: totalBytes ?? bytes.length,
      readOnly: true,
      error: null,
    };
  }

  if (looksLikeBinaryBytes(bytes, 0)) {
    return {
      ok: false,
      status: "binary",
      text: "",
      rawSnapshot: null,
      hasBom: false,
      encoding: null,
      truncated: false,
      totalBytes: totalBytes ?? bytes.length,
      readOnly: true,
      error: null,
    };
  }

  const u8 = decodeUtf8Strict(bytes, { allowTruncatedTail: truncated, startOffset: 0 });
  if (u8.ok) {
    const capped = capTextChars(u8.text, maxChars);
    return {
      ok: true,
      status: "ok",
      text: capped.text,
      rawSnapshot: null,
      hasBom: false,
      encoding: "utf-8",
      truncated: Boolean(truncated || capped.truncated),
      totalBytes: totalBytes ?? bytes.length,
      readOnly: true,
      error: null,
    };
  }

  if (looksLikeMostlyUtf8(bytes, 0)) {
    const capped = capTextChars(decodeUtf8Lossy(bytes, 0), maxChars);
    return {
      ok: true,
      status: "ok",
      text: capped.text,
      rawSnapshot: null,
      hasBom: false,
      encoding: "utf-8-lossy",
      truncated: Boolean(truncated || capped.truncated),
      totalBytes: totalBytes ?? bytes.length,
      readOnly: true,
      error: null,
    };
  }

  if (isWindowsExec(on)) {
    return readWindowsPwshTextFile(filePath, { on, maxBytes, maxChars });
  }

  const converted = await decodeNonUtf8OnUnix(filePath, { on, maxBytes, bytes });
  const capped = capTextChars(converted?.text ?? decodeLatin1(bytes), maxChars);
  return {
    ok: true,
    status: "ok",
    text: capped.text,
    rawSnapshot: null,
    hasBom: false,
    encoding: converted?.encoding || "latin1",
    truncated: Boolean(truncated || capped.truncated),
    totalBytes: totalBytes ?? bytes.length,
    readOnly: true,
    error: null,
  };
}

async function readUnixOrRemoteTextFile(fullPath, { on = null, maxBytes = DEFAULT_MAX_BYTES, maxChars = DEFAULT_MAX_CHARS } = {}) {
  const script =
    'p="$1"; n="$2"; [ -e "$p" ] || { printf "STATUS:missing:0\\n"; exit 0; }; [ -f "$p" ] || { printf "STATUS:not_file:0\\n"; exit 0; }; sz=$(wc -c < "$p" 2>/dev/null | tr -d " "); printf "STATUS:ok:%s\\n" "${sz:-0}"; head -c "$n" "$p" | base64';
  let r;
  try {
    r = await exec("sh", ["-c", script, "read_file", fullPath, String(maxBytes)], { on, timeout: 15000 });
  } catch (e) {
    if (on && String(e?.message ?? e).includes("cannot start sh: program not found")) {
      return readWindowsPwshTextFile(fullPath, { on, maxBytes, maxChars });
    }
    throw e;
  }
  if (r.code !== 0) {
    throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim());
  }
  const out = String(r.stdout ?? "");
  const nl = out.indexOf("\n");
  const header = (nl >= 0 ? out.slice(0, nl) : out).trim();
  const body = nl >= 0 ? out.slice(nl + 1) : "";
  const parts = header.split(":");
  const status = parts[1] || "error";
  const totalSize = Number(parts[2]);
  const totalBytes = Number.isFinite(totalSize) ? totalSize : null;
  if (status === "missing" || status === "not_file") {
    return {
      ok: false,
      status,
      text: "",
      rawSnapshot: null,
      hasBom: false,
      encoding: null,
      truncated: false,
      totalBytes,
      readOnly: true,
      error: null,
    };
  }
  if (status !== "ok") {
    throw new Error(tr("读取文件失败", "Failed to read file"));
  }
  const bytes = decodeBase64ToBytes(body);
  const truncated = totalBytes !== null ? totalBytes > bytes.length : bytes.length >= maxBytes;
  return decodeBytesLocallyOrUnix(bytes, fullPath, {
    on,
    totalBytes: totalBytes ?? bytes.length,
    truncated,
    maxBytes,
    maxChars,
  });
}

function normalizePathInput(fullPath, on) {
  let target = String(fullPath ?? "").trim();
  if (!on && !isWslMode() && (target === "~" || target.startsWith("~/") || target.startsWith("~\\"))) {
    const h = home();
    if (h) target = target.length === 1 ? h : `${h.replace(/[\\/]+$/, "")}/${target.slice(2)}`;
  }
  return target;
}

export async function readTextFileSmart(
  fullPath,
  { on = null, maxBytes = DEFAULT_MAX_BYTES, maxChars = DEFAULT_MAX_CHARS } = {},
) {
  const target = normalizePathInput(fullPath, on);
  if (!target) {
    return {
      ok: false,
      status: "missing",
      text: "",
      rawSnapshot: null,
      hasBom: false,
      encoding: null,
      truncated: false,
      totalBytes: null,
      readOnly: true,
      error: null,
    };
  }

  let primaryError = null;
  try {
    const raw = await readTextFile(target, { on });
    if (raw !== null) {
      if (raw.includes("\0")) {
        const u16 = looksLikeUtf16AsciiString(raw);
        if (u16) {
          const decoded = decodeUtf16AsciiString(raw, u16 === "utf-16le");
          const capped = capTextChars(decoded, maxChars);
          return {
            ok: true,
            status: "ok",
            text: capped.text,
            rawSnapshot: null,
            hasBom: false,
            encoding: u16,
            truncated: capped.truncated,
            totalBytes: raw.length,
            readOnly: true,
            error: null,
          };
        }
        return {
          ok: false,
          status: "binary",
          text: "",
          rawSnapshot: null,
          hasBom: false,
          encoding: null,
          truncated: false,
          totalBytes: null,
          readOnly: true,
          error: null,
        };
      }
      const hasBom = raw.length > 0 && raw.charCodeAt(0) === 0xfeff;
      const clean = hasBom ? raw.slice(1) : raw;
      const capped = capTextChars(clean, maxChars);
      return {
        ok: true,
        status: "ok",
        text: capped.text,
        rawSnapshot: capped.truncated ? null : raw,
        hasBom,
        encoding: hasBom ? "utf-8-bom" : "utf-8",
        truncated: capped.truncated,
        totalBytes: null,
        readOnly: capped.truncated,
        error: null,
      };
    }

    // `readTextFile` returned null: confirm locally only if needed (e.g. symlink/path edge cases)
    if (on || isWslMode()) {
      return {
        ok: false,
        status: "missing",
        text: "",
        rawSnapshot: null,
        hasBom: false,
        encoding: null,
        truncated: false,
        totalBytes: null,
        readOnly: true,
        error: null,
      };
    }
    const localCheck = isWindowsExec(on) ? toNativePath(target) : target;
    const existsInHome = await fs.exists(localCheck).catch(() => false);
    if (!existsInHome) {
      if (isWindowsExec(on) && target.length >= 240) {
        try {
          return await readWindowsPwshTextFile(target, { on, maxBytes, maxChars });
        } catch {}
      }
      return {
        ok: false,
        status: "missing",
        text: "",
        rawSnapshot: null,
        hasBom: false,
        encoding: null,
        truncated: false,
        totalBytes: null,
        readOnly: true,
        error: null,
      };
    }
  } catch (e) {
    primaryError = e;
  }

  const errMsg = String(primaryError?.message ?? primaryError ?? "");
  const isSizeLimit = /exceeds\s+1\s*mib/i.test(errMsg);
  const isNotRegular = /not a regular file/i.test(errMsg);
  if (isNotRegular && !isWindowsExec(on)) {
    return {
      ok: false,
      status: "not_file",
      text: "",
      rawSnapshot: null,
      hasBom: false,
      encoding: null,
      truncated: false,
      totalBytes: null,
      readOnly: true,
      error: null,
    };
  }

  // Fast local byte read via fs.readFile when inside $HOME and <= 1 MiB (handles GBK/UTF-16/Latin1 quickly)
  if (!on && !isWslMode() && !isSizeLimit) {
    const localPath = isWindowsExec(on) ? toNativePath(target) : target;
    try {
      const bytes = await fs.readFile(localPath);
      return await decodeBytesLocallyOrUnix(bytes, target, {
        on,
        totalBytes: bytes.length,
        truncated: false,
        maxBytes,
        maxChars,
      });
    } catch {}
  }

  // Fallback via shell / PowerShell (handles >1 MiB, outside $HOME, WSL, SSH remote, non-UTF8)
  try {
    if (isWindowsExec(on)) {
      return await readWindowsPwshTextFile(target, { on, maxBytes, maxChars });
    }
    return await readUnixOrRemoteTextFile(target, { on, maxBytes, maxChars });
  } catch (fallbackErr) {
    return {
      ok: false,
      status: "error",
      text: "",
      rawSnapshot: null,
      hasBom: false,
      encoding: null,
      truncated: false,
      totalBytes: null,
      readOnly: true,
      error: String(fallbackErr?.message ?? fallbackErr ?? errMsg),
    };
  }
}
