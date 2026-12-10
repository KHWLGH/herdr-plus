// Pure-JS GitHub Flavored Markdown (GFM) + GitHub Extensions engine.
// Zero host/herdr imports so it runs identically in Herdr QuickJS and Node.js tests.

export const GITHUB_EMOJI = {
  // Status & actions
  white_check_mark: "✅",
  heavy_check_mark: "✔️",
  ballot_box_with_check: "☑️",
  x: "❌",
  negative_squared_cross_mark: "❎",
  warning: "⚠️",
  no_entry: "⛔",
  no_entry_sign: "🚫",
  prohibited: "🚫",
  bangbang: "‼️",
  interrobang: "⁉️",
  question: "❓",
  grey_question: "❔",
  exclamation: "❗",
  information_source: "ℹ️",
  sos: "🆘",
  ok: "🆗",
  new: "🆕",
  free: "🆓",
  up: "🆙",
  cool: "🆒",
  soon: "🔜",
  top: "🔝",
  // Dev & GitHub favorites
  rocket: "🚀",
  tada: "🎉",
  sparkles: "✨",
  fire: "🔥",
  zap: "⚡",
  bulb: "💡",
  bug: "🐛",
  ambulance: "🚑",
  wrench: "🔧",
  hammer: "🔨",
  hammer_and_wrench: "🛠️",
  gear: "⚙️",
  nut_and_bolt: "🔩",
  package: "📦",
  gift: "🎁",
  memo: "📝",
  pencil: "📝",
  pencil2: "✏️",
  book: "📖",
  books: "📚",
  bookmark: "🔖",
  pushpin: "📌",
  round_pushpin: "📍",
  paperclip: "📎",
  link: "🔗",
  lock: "🔒",
  unlock: "🔓",
  key: "🔑",
  shield: "🛡️",
  mag: "🔍",
  mag_right: "🔎",
  bell: "🔔",
  no_bell: "🔕",
  megaphone: "📣",
  loudspeaker: "📢",
  speech_balloon: "💬",
  thought_balloon: "💭",
  eyes: "👀",
  eye: "👁️",
  construction: "🚧",
  rotating_light: "🚨",
  traffic_light: "🚥",
  checkered_flag: "🏁",
  triangular_flag_on_post: "🚩",
  recycle: "♻️",
  wastebasket: "🗑️",
  broom: "🧹",
  label: "🏷️",
  bookmark_tabs: "📑",
  clipboard: "📋",
  file_folder: "📁",
  open_file_folder: "📂",
  page_facing_up: "📄",
  page_with_curl: "📃",
  scroll: "📜",
  newspaper: "📰",
  inbox_tray: "📥",
  outbox_tray: "📤",
  email: "📧",
  envelope: "✉️",
  computer: "💻",
  desktop_computer: "🖥️",
  keyboard: "⌨️",
  globe_with_meridians: "🌐",
  satellite: "📡",
  electric_plug: "🔌",
  battery: "🔋",
  floppy_disk: "💾",
  cd: "💿",
  bar_chart: "📊",
  chart_with_upwards_trend: "📈",
  chart_with_downwards_trend: "📉",
  calendar: "📆",
  date: "📅",
  clock1: "🕐",
  clock3: "🕒",
  stopwatch: "⏱️",
  timer_clock: "⏲️",
  hourglass: "⌛",
  hourglass_flowing_sand: "⏳",
  alarm_clock: "⏰",
  art: "🎨",
  framed_picture: "🖼️",
  camera: "📷",
  video_camera: "📹",
  film_strip: "🎞️",
  movie_camera: "🎥",
  tv: "📺",
  headphones: "🎧",
  musical_note: "🎵",
  notes: "🎶",
  speaker: "🔈",
  sound: "🔉",
  loud_sound: "🔊",
  mute: "🔇",
  robot: "🤖",
  brain: "🧠",
  dna: "🧬",
  microscope: "🔬",
  telescope: "🔭",
  test_tube: "🧪",
  alembic: "⚗️",
  atom_symbol: "⚛️",
  compass: "🧭",
  map: "🗺️",
  // Stars, hearts, awards, shapes
  star: "⭐",
  star2: "🌟",
  dizzy: "💫",
  boom: "💥",
  collision: "💥",
  heart: "❤️",
  orange_heart: "🧡",
  yellow_heart: "💛",
  green_heart: "💚",
  blue_heart: "💙",
  purple_heart: "💜",
  black_heart: "🖤",
  white_heart: "🤍",
  sparkling_heart: "💖",
  broken_heart: "💔",
  100: "💯",
  trophy: "🏆",
  medal_sports: "🏅",
  first_place_medal: "🥇",
  second_place_medal: "🥈",
  third_place_medal: "🥉",
  crown: "👑",
  gem: "💎",
  moneybag: "💰",
  dollar: "💵",
  credit_card: "💳",
  red_circle: "🔴",
  orange_circle: "🟠",
  yellow_circle: "🟡",
  green_circle: "🟢",
  blue_circle: "🔵",
  purple_circle: "🟣",
  brown_circle: "🟤",
  black_circle: "⚫",
  white_circle: "⚪",
  large_blue_diamond: "🔷",
  large_orange_diamond: "🔶",
  small_blue_diamond: "🔹",
  small_orange_diamond: "🔸",
  // Arrows
  arrow_right: "➡️",
  arrow_left: "⬅️",
  arrow_up: "⬆️",
  arrow_down: "⬇️",
  arrow_upper_right: "↗️",
  arrow_lower_right: "↘️",
  arrow_upper_left: "↖️",
  arrow_lower_left: "↙️",
  left_right_arrow: "↔️",
  arrow_up_down: "↕️",
  arrows_counterclockwise: "🔄",
  repeat: "🔁",
  rewind: "⏪",
  fast_forward: "⏩",
  arrow_forward: "▶️",
  // Hands & faces
  "+1": "👍",
  thumbsup: "👍",
  "-1": "👎",
  thumbsdown: "👎",
  ok_hand: "👌",
  clap: "👏",
  raised_hands: "🙌",
  pray: "🙏",
  handshake: "🤝",
  wave: "👋",
  point_right: "👉",
  point_left: "👈",
  point_up: "☝️",
  point_down: "👇",
  muscle: "💪",
  v: "✌️",
  crossed_fingers: "🤞",
  metal: "🤘",
  smile: "😄",
  grinning: "😀",
  smiley: "😃",
  grin: "😁",
  joy: "😂",
  rofl: "🤣",
  blush: "😊",
  innocent: "😇",
  wink: "😉",
  heart_eyes: "😍",
  thinking: "🤔",
  sunglasses: "😎",
  nerd_face: "🤓",
  partying_face: "🥳",
  exploding_head: "🤯",
  sweat_smile: "😅",
  sob: "😭",
  cry: "😢",
  scream: "😱",
  angry: "😠",
  rage: "😡",
  skull: "💀",
  ghost: "👻",
  alien: "👽",
  poop: "💩",
  // Food, nature, animals
  coffee: "☕",
  tea: "🍵",
  beer: "🍺",
  beers: "🍻",
  pizza: "🍕",
  hamburger: "🍔",
  cake: "🍰",
  earth_americas: "🌎",
  earth_asia: "🌏",
  earth_africa: "🌍",
  sunny: "☀️",
  sun_with_face: "🌞",
  crescent_moon: "🌙",
  cloud: "☁️",
  umbrella: "☔",
  snowflake: "❄️",
  rainbow: "🌈",
  ocean: "🌊",
  seedling: "🌱",
  evergreen_tree: "🌲",
  deciduous_tree: "🌳",
  herb: "🌿",
  four_leaf_clover: "🍀",
  cherry_blossom: "🌸",
  rose: "🌹",
  hibiscus: "🌺",
  sunflower: "🌻",
  cactus: "🌵",
  dog: "🐶",
  cat: "🐱",
  fox_face: "🦊",
  bear: "🐻",
  panda_face: "🐼",
  unicorn: "🦄",
  bee: "🐝",
  butterfly: "🦋",
  crab: "🦀",
  whale: "🐳",
  octopus: "🐙",
  owl: "🦉",
  eagle: "🦅",
  penguin: "🐧",
  snake: "🐍",
  dragon: "🐉",
  turtle: "🐢",
  // Misc
  house: "🏠",
  office: "🏢",
  factory: "🏭",
  airplane: "✈️",
  ship: "🚢",
  car: "🚗",
  bike: "🚲",
  hourglass_not_done: "⏳",
  scissors: "✂️",
  mag_glass: "🔍",
  sparkles_alt: "✨",
  copyright: "©️",
  registered: "®️",
  tm: "™️",
};

const NAMED_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00A0",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  copy: "©",
  reg: "®",
  trade: "™",
  times: "×",
  divide: "÷",
  plusmn: "±",
  minus: "−",
  middot: "·",
  bull: "•",
  rarr: "→",
  larr: "←",
  uarr: "↑",
  darr: "↓",
  harr: "↔",
  rArr: "⇒",
  lArr: "⇐",
  hArr: "⇔",
  laquo: "«",
  raquo: "»",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  deg: "°",
  sect: "§",
  para: "¶",
  check: "✓",
  cross: "✗",
  infin: "∞",
  ne: "≠",
  le: "≤",
  ge: "≥",
  approx: "≈",
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  pi: "π",
  sigma: "σ",
  omega: "ω",
  Delta: "Δ",
  Sigma: "Σ",
  Omega: "Ω",
};

export function decodeHtmlEntities(str) {
  if (!str || !str.includes("&")) return String(str ?? "");
  return String(str).replace(/&(?:#x([0-9a-fA-F]{1,6})|#(\d{1,7})|([A-Za-z][A-Za-z0-9]{1,12}));/g, (m, hex, dec, name) => {
    if (hex) {
      const cp = parseInt(hex, 16);
      if (cp > 0 && cp <= 0x10ffff) {
        try { return String.fromCodePoint(cp); } catch { return m; }
      }
      return m;
    }
    if (dec) {
      const cp = parseInt(dec, 10);
      if (cp > 0 && cp <= 0x10ffff) {
        try { return String.fromCodePoint(cp); } catch { return m; }
      }
      return m;
    }
    return NAMED_ENTITIES[name] ?? m;
  });
}

// Execute a string transform only on segments outside backtick code spans
function transformOutsideCodeSpans(text, fn) {
  if (!text) return "";
  let out = "";
  let i = 0;
  let plainStart = 0;
  const n = text.length;
  while (i < n) {
    if (text[i] === "\\") {
      i += 2;
      continue;
    }
    if (text[i] === "`") {
      let tickEnd = i;
      while (tickEnd < n && text[tickEnd] === "`") tickEnd++;
      const tickCount = tickEnd - i;
      const needle = "`".repeat(tickCount);
      let closeIdx = text.indexOf(needle, tickEnd);
      // Ensure exact tick run length
      while (closeIdx !== -1) {
        const beforeOk = closeIdx === tickEnd || text[closeIdx - 1] !== "`";
        const afterOk = closeIdx + tickCount >= n || text[closeIdx + tickCount] !== "`";
        if (beforeOk && afterOk) break;
        closeIdx = text.indexOf(needle, closeIdx + 1);
      }
      if (closeIdx !== -1) {
        if (i > plainStart) out += fn(text.slice(plainStart, i));
        out += text.slice(i, closeIdx + tickCount);
        i = closeIdx + tickCount;
        plainStart = i;
        continue;
      }
      i = tickEnd;
      continue;
    }
    i++;
  }
  if (plainStart < n) out += fn(text.slice(plainStart));
  return out;
}

export function replaceGitHubEmoji(str) {
  if (!str || !str.includes(":")) return String(str ?? "");
  return transformOutsideCodeSpans(String(str), (seg) =>
    seg.replace(/:([a-z0-9_+-]{1,32}):/gi, (m, code) => {
      const hit = GITHUB_EMOJI[code.toLowerCase()];
      return hit ?? m;
    }),
  );
}

export function isDarkColorHex(hex) {
  const s = String(hex ?? "").trim().replace(/^#/, "");
  if (s.length !== 6 && s.length !== 8 && s.length !== 3) return true;
  let r, g, b;
  if (s.length === 3) {
    r = parseInt(s[0] + s[0], 16);
    g = parseInt(s[1] + s[1], 16);
    b = parseInt(s[2] + s[2], 16);
  } else {
    r = parseInt(s.slice(0, 2), 16);
    g = parseInt(s.slice(2, 4), 16);
    b = parseInt(s.slice(4, 6), 16);
  }
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return true;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum < 0.52;
}

function clampByte(n) {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function toHex2(n) {
  return clampByte(n).toString(16).padStart(2, "0");
}

function hslToRgb(h, s, l) {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(1, s / 100));
  const ln = Math.max(0, Math.min(1, l / 100));
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = ln - c / 2;
  let r1 = 0, g1 = 0, b1 = 0;
  if (hn < 60) { r1 = c; g1 = x; }
  else if (hn < 120) { r1 = x; g1 = c; }
  else if (hn < 180) { g1 = c; b1 = x; }
  else if (hn < 240) { g1 = x; b1 = c; }
  else if (hn < 300) { r1 = x; b1 = c; }
  else { r1 = c; b1 = x; }
  return [clampByte((r1 + m) * 255), clampByte((g1 + m) * 255), clampByte((b1 + m) * 255)];
}

/**
 * Detects GitHub inline color chips (`#0969DA`, `rgb(9, 105, 218)`, `hsl(212, 92%, 45%)`)
 * and returns a normalized #RRGGBB (or #RRGGBBAA) hex color, or null if not a color chip.
 */
export function parseCssColorChip(codeText) {
  const s = String(codeText ?? "").trim();
  if (!s || s.length > 48) return null;

  // #RGB, #RGBA, #RRGGBB, #RRGGBBAA
  const hm = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.exec(s);
  if (hm) {
    const raw = hm[1];
    if (raw.length === 3) return `#${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`;
    if (raw.length === 4) return `#${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`;
    return `#${raw}`;
  }

  // rgb(r, g, b) / rgba(r, g, b, a)
  const rm = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([01]?(?:\.\d+)?|\d{1,3}%))?\s*\)$/i.exec(s);
  if (rm) {
    const r = Number(rm[1]);
    const g = Number(rm[2]);
    const b = Number(rm[3]);
    if (r > 255 || g > 255 || b > 255) return null;
    if (rm[4] !== undefined) {
      const a = rm[4].endsWith("%") ? parseFloat(rm[4]) / 100 : parseFloat(rm[4]);
      if (Number.isNaN(a) || a < 0 || a > 1) return null;
      return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}${toHex2(a * 255)}`;
    }
    return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
  }

  // hsl(h, s%, l%) / hsla(h, s%, l%, a)
  const lm = /^hsla?\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(\d{1,3}(?:\.\d+)?)%\s*,\s*(\d{1,3}(?:\.\d+)?)%(?:\s*,\s*([01]?(?:\.\d+)?|\d{1,3}%))?\s*\)$/i.exec(s);
  if (lm) {
    const h = parseFloat(lm[1]);
    const sat = parseFloat(lm[2]);
    const lit = parseFloat(lm[3]);
    if (sat > 100 || lit > 100) return null;
    const [r, g, b] = hslToRgb(h, sat, lit);
    if (lm[4] !== undefined) {
      const a = lm[4].endsWith("%") ? parseFloat(lm[4]) / 100 : parseFloat(lm[4]);
      if (Number.isNaN(a) || a < 0 || a > 1) return null;
      return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}${toHex2(a * 255)}`;
    }
    return `#${toHex2(r)}${toHex2(g)}${toHex2(b)}`;
  }

  return null;
}

export function stripMarkdownToPlainText(text) {
  let s = String(text ?? "");
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  s = s.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1");
  s = s.replace(/<[^>]+>/g, "");
  s = s.replace(/`([^`]+)`/g, "$1");
  s = s.replace(/(\*\*|__|~~|\*|_)/g, "");
  s = replaceGitHubEmoji(decodeHtmlEntities(s));
  return s.replace(/\s+/g, " ").trim();
}

export function githubSlug(text, seen = null) {
  const plain = stripMarkdownToPlainText(text).toLowerCase();
  // Keep Unicode letters/numbers (including CJK), spaces, hyphens, underscores
  let slug = plain
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
  if (!slug) slug = "section";
  if (!seen) return slug;
  const count = seen.get(slug) ?? 0;
  seen.set(slug, count + 1);
  return count === 0 ? slug : `${slug}-${count}`;
}

// =========================================================================
// LaTeX Math Formatter (Inline Unicode + Structural Display Math)
// =========================================================================

const LATEX_SYMBOLS = {
  // Greek lowercase
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε",
  zeta: "ζ", eta: "η", theta: "θ", vartheta: "ϑ", iota: "ι", kappa: "κ",
  lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", pi: "π", varpi: "ϖ",
  rho: "ρ", varrho: "ϱ", sigma: "σ", varsigma: "ς", tau: "τ", upsilon: "υ",
  phi: "φ", varphi: "ϕ", chi: "χ", psi: "ψ", omega: "ω",
  // Greek uppercase
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π",
  Sigma: "Σ", Upsilon: "Υ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
  // Operators & relations
  times: "×", div: "÷", pm: "±", mp: "∓", cdot: "·", ast: "∗", star: "⋆",
  circ: "∘", bullet: "•", oplus: "⊕", otimes: "⊗", odot: "⊙",
  le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠",
  approx: "≈", equiv: "≡", cong: "≅", sim: "∼", simeq: "≃", propto: "∝",
  ll: "≪", gg: "≫", prec: "≺", succ: "≻",
  in: "∈", notin: "∉", ni: "∋", subset: "⊂", supset: "⊃",
  subseteq: "⊆", supseteq: "⊇", cup: "∪", cap: "∩", setminus: "∖",
  emptyset: "∅", varnothing: "∅",
  forall: "∀", exists: "∃", nexists: "∄", neg: "¬", lnot: "¬",
  land: "∧", wedge: "∧", lor: "∨", vee: "∨",
  implies: "⇒", iff: "⇔", to: "→", rightarrow: "→", leftarrow: "←",
  leftrightarrow: "↔", Rightarrow: "⇒", Leftarrow: "⇐", Leftrightarrow: "⇔",
  longrightarrow: "⟶", longleftarrow: "⟵", mapsto: "↦", uparrow: "↑", downarrow: "↓",
  // Calculus & big operators
  sum: "∑", prod: "∏", coprod: "∐", int: "∫", iint: "∬", iiint: "∭", oint: "∮",
  nabla: "∇", partial: "∂", infty: "∞", aleph: "ℵ", hbar: "ℏ", ell: "ℓ",
  Re: "ℜ", Im: "ℑ", wp: "℘",
  // Dots & punctuation
  ldots: "…", dots: "…", cdots: "⋯", vdots: "⋮", ddots: "⋱",
  therefore: "∴", because: "∵", angle: "∠", perp: "⊥", parallel: "∥",
  triangle: "△", square: "□", diamond: "◇", deg: "°", prime: "′",
  // Brackets & spaces
  langle: "⟨", rangle: "⟩", lceil: "⌈", rceil: "⌉", lfloor: "⌊", rfloor: "⌋",
  quad: "  ", qquad: "    ", ",": " ", ";": " ", ":": " ", "!": "", " ": " ",
  "{": "{", "}": "}", "%": "%", "&": "&", "#": "#", "_": "_", "$": "$",
};

const SUP_MAP = {
  "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
  "+": "⁺", "-": "⁻", "=": "⁼", "(": "⁽", ")": "⁾",
  a: "ᵃ", b: "ᵇ", c: "ᶜ", d: "ᵈ", e: "ᵉ", f: "ᶠ", g: "ᵍ", h: "ʰ", i: "ⁱ", j: "ʲ", k: "ᵏ",
  l: "ˡ", m: "ᵐ", n: "ⁿ", o: "ᵒ", p: "ᵖ", r: "ʳ", s: "ˢ", t: "ᵗ", u: "ᵘ", v: "ᵛ", w: "ʷ",
  x: "ˣ", y: "ʸ", z: "ᶻ",
  A: "ᴬ", B: "ᴮ", D: "ᴰ", E: "ᴱ", G: "ᴳ", H: "ᴴ", I: "ᴵ", J: "ᴶ", K: "ᴷ", L: "ᴸ",
  M: "ᴹ", N: "ᴺ", O: "ᴼ", P: "ᴾ", R: "ᴿ", T: "ᵀ", U: "ᵁ", V: "ⱽ", W: "ᵂ",
};

const SUB_MAP = {
  "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉",
  "+": "₊", "-": "₋", "=": "₌", "(": "₍", ")": "₎",
  a: "ₐ", e: "ₑ", h: "ₕ", i: "ᵢ", j: "ⱼ", k: "ₖ", l: "ₗ", m: "ₘ", n: "ₙ", o: "ₒ",
  p: "ₚ", r: "ᵣ", s: "ₛ", t: "ₜ", u: "ᵤ", v: "ᵥ", x: "ₓ",
};

const BLACKBOARD_MAP = {
  C: "ℂ", E: "𝔼", H: "ℍ", N: "ℕ", P: "ℙ", Q: "ℚ", R: "ℝ", Z: "ℤ",
};

function readBraceGroup(s, idx) {
  while (idx < s.length && /\s/.test(s[idx])) idx++;
  if (idx >= s.length) return { text: "", end: idx };
  if (s[idx] !== "{") {
    if (s[idx] === "\\") {
      const m = /^\\[A-Za-z]+|^\\./.exec(s.slice(idx));
      if (m) return { text: m[0], end: idx + m[0].length };
    }
    return { text: s[idx], end: idx + 1 };
  }
  let depth = 0;
  let i = idx;
  for (; i < s.length; i++) {
    if (s[i] === "\\" && i + 1 < s.length) { i++; continue; }
    if (s[i] === "{") depth++;
    else if (s[i] === "}") {
      depth--;
      if (depth === 0) return { text: s.slice(idx + 1, i), end: i + 1 };
    }
  }
  return { text: s.slice(idx + 1), end: s.length };
}

function mapScript(str, table, fallbackPrefix) {
  const clean = str.trim();
  if (!clean) return "";
  let out = "";
  for (const ch of clean) {
    if (table[ch]) out += table[ch];
    else return `${fallbackPrefix}(${clean})`;
  }
  return out;
}

export function formatLatexInline(tex) {
  let s = String(tex ?? "").trim();
  if (!s) return "";
  // Strip sizing modifiers
  s = s.replace(/\\(?:left|right|big|Big|bigg|Bigg|displaystyle|textstyle)\b/g, "");
  let out = "";
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === "\\") {
      const cmdM = /^\\([A-Za-z]+|[^A-Za-z\s])/.exec(s.slice(i));
      if (!cmdM) { out += "\\"; i++; continue; }
      const cmd = cmdM[1];
      i += cmdM[0].length;
      if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac") {
        const num = readBraceGroup(s, i);
        const den = readBraceGroup(s, num.end);
        i = den.end;
        const nStr = formatLatexInline(num.text);
        const dStr = formatLatexInline(den.text);
        const needN = /[+\- ]/.test(nStr) && !(nStr.startsWith("(") && nStr.endsWith(")"));
        const needD = /[+\- ]/.test(dStr) && !(dStr.startsWith("(") && dStr.endsWith(")"));
        out += `${needN ? `(${nStr})` : nStr}/${needD ? `(${dStr})` : dStr}`;
      } else if (cmd === "sqrt") {
        let rootIdx = "";
        if (s[i] === "[") {
          const closeB = s.indexOf("]", i);
          if (closeB !== -1) {
            rootIdx = mapScript(formatLatexInline(s.slice(i + 1, closeB)), SUP_MAP, "");
            i = closeB + 1;
          }
        }
        const arg = readBraceGroup(s, i);
        i = arg.end;
        const inner = formatLatexInline(arg.text);
        out += `${rootIdx}√(${inner})`;
      } else if (cmd === "mathbb") {
        const arg = readBraceGroup(s, i);
        i = arg.end;
        out += [...arg.text.trim()].map((c) => BLACKBOARD_MAP[c] ?? c).join("");
      } else if (cmd === "text" || cmd === "mathrm" || cmd === "mathbf" || cmd === "textbf" || cmd === "textit" || cmd === "mathcal" || cmd === "operatorname" || cmd === "boldsymbol") {
        const arg = readBraceGroup(s, i);
        i = arg.end;
        out += cmd === "text" || cmd === "textbf" || cmd === "textit" ? arg.text : formatLatexInline(arg.text);
      } else if (cmd === "hat" || cmd === "bar" || cmd === "overline" || cmd === "vec" || cmd === "tilde" || cmd === "dot") {
        const arg = readBraceGroup(s, i);
        i = arg.end;
        const comb = { hat: "\u0302", bar: "\u0304", overline: "\u0304", vec: "\u20D7", tilde: "\u0303", dot: "\u0307" }[cmd];
        const inner = formatLatexInline(arg.text);
        out += inner.length === 1 ? inner + comb : `${inner}${comb}`;
      } else if (cmd === "binom") {
        const a = readBraceGroup(s, i);
        const b = readBraceGroup(s, a.end);
        i = b.end;
        out += `C(${formatLatexInline(a.text)}, ${formatLatexInline(b.text)})`;
      } else if (cmd === "\\") {
        out += "\n";
      } else if (LATEX_SYMBOLS[cmd] !== undefined) {
        out += LATEX_SYMBOLS[cmd];
      } else if (/^(?:sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|log|ln|lg|exp|lim|max|min|sup|inf|arg|det|dim|gcd|hom|ker|deg|Pr|mod|pmod)$/.test(cmd)) {
        out += cmd;
      } else {
        out += cmd;
      }
      continue;
    }
    if (ch === "^" || ch === "_") {
      const grp = readBraceGroup(s, i + 1);
      i = grp.end;
      const inner = formatLatexInline(grp.text);
      out += mapScript(inner, ch === "^" ? SUP_MAP : SUB_MAP, ch);
      continue;
    }
    if (ch === "{" || ch === "}") {
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out.replace(/[ \t]{2,}/g, " ").trim();
}

/**
 * Parses a display math block into structured visual parts:
 * - lines of parts: text / frac(num, den) / matrix(delimL, delimR, rows)
 */
export function parseLatexDisplay(tex) {
  const raw = String(tex ?? "").trim();
  if (!raw) return { raw, rows: [] };

  // Handle \begin{env}...\end{env} blocks (pmatrix, bmatrix, vmatrix, matrix, cases, aligned, align, gather)
  const envM = /^\\begin\{(pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|matrix|cases|aligned|align\*?|gather\*?|equation\*?)\}([\s\S]*?)\\end\{\1\}$/.exec(raw);
  if (envM) {
    const env = envM[1];
    const body = envM[2].trim();
    const rawRows = body.split(/\\\\(?:\s*\[[^\]]*\])?/).map((r) => r.trim()).filter(Boolean);
    if (env.startsWith("align") || env.startsWith("gather") || env.startsWith("equation")) {
      return {
        raw,
        kind: "lines",
        lines: rawRows.map((ln) => parseDisplayMathLine(ln.replace(/&/g, " "))),
      };
    }
    const delims = {
      pmatrix: ["(", ")"],
      bmatrix: ["[", "]"],
      Bmatrix: ["{", "}"],
      vmatrix: ["|", "|"],
      Vmatrix: ["‖", "‖"],
      cases: ["{", ""],
      matrix: ["", ""],
    }[env] ?? ["", ""];
    const matrixRows = rawRows.map((r) =>
      r.split("&").map((cell) => formatLatexInline(cell.trim())),
    );
    return { raw, kind: "matrix", delimL: delims[0], delimR: delims[1], rows: matrixRows };
  }

  const lines = raw.split(/\\\\|\n/).map((l) => l.trim()).filter(Boolean);
  return {
    raw,
    kind: "lines",
    lines: lines.map(parseDisplayMathLine),
  };
}

function parseDisplayMathLine(line) {
  const s = line.replace(/\\(?:left|right|displaystyle|textstyle)\b/g, "").trim();
  // Detect top-level \frac{num}{den} segments for stacked visual rendering
  const parts = [];
  let i = 0;
  let buf = "";
  const flush = () => {
    if (buf.trim()) parts.push({ type: "text", text: formatLatexInline(buf) });
    buf = "";
  };
  while (i < s.length) {
    if (s.startsWith("\\frac", i) || s.startsWith("\\dfrac", i)) {
      const cmdLen = s.startsWith("\\dfrac", i) ? 6 : 5;
      const nextCh = s[i + cmdLen];
      if (!nextCh || !/[A-Za-z]/.test(nextCh)) {
        flush();
        const num = readBraceGroup(s, i + cmdLen);
        const den = readBraceGroup(s, num.end);
        i = den.end;
        parts.push({
          type: "frac",
          num: formatLatexInline(num.text),
          den: formatLatexInline(den.text),
        });
        continue;
      }
    }
    buf += s[i];
    i++;
  }
  flush();
  return parts.length ? parts : [{ type: "text", text: formatLatexInline(s) }];
}

// =========================================================================
// Mermaid Diagram Parser & Vector SVG Renderer (re-exported from mermaid-svg.js)
// =========================================================================

export { parseMermaidDiagram, renderMermaidToSvg } from "./mermaid-svg.js";

// =========================================================================
// Enhanced Language-Aware Code Highlighter (with GitHub Diff Support)
// =========================================================================

const CODE_HIGHLIGHT_CACHE = new Map();
const MAX_HIGHLIGHT_CACHE = 1000;

const GENERAL_KEYWORDS = new Set([
  "function", "const", "let", "var", "return", "if", "else", "for", "while", "do", "switch", "case", "break", "continue",
  "class", "extends", "import", "export", "from", "default", "new", "async", "await", "try", "catch", "finally", "throw",
  "true", "false", "null", "undefined", "this", "super", "typeof", "instanceof", "in", "of", "void",
  "def", "lambda", "with", "as", "pass", "yield", "None", "True", "False", "elif", "raise", "and", "or", "not", "is",
  "fn", "pub", "struct", "enum", "impl", "trait", "match", "use", "mod", "mut", "ref", "where", "crate", "self", "Self",
  "func", "package", "type", "interface", "go", "defer", "chan", "select", "range", "map", "nil", "make", "append",
  "public", "private", "protected", "static", "final", "abstract", "override", "virtual", "namespace", "using",
  "int", "float", "double", "bool", "boolean", "char", "string", "byte", "long", "short", "auto", "const_cast",
  "SELECT", "FROM", "WHERE", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "ON", "GROUP", "BY", "ORDER", "LIMIT",
  "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "TABLE", "INDEX", "DROP", "ALTER", "AND", "OR", "NOT", "AS", "DISTINCT",
]);

function pushCache(map, key, val) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  if (map.size > MAX_HIGHLIGHT_CACHE) {
    const first = map.keys().next().value;
    if (first !== undefined) map.delete(first);
  }
}

function mergeAdjacentCodeTokens(tokens) {
  if (!tokens || tokens.length <= 1) return tokens ?? [];
  const merged = [];
  for (const tok of tokens) {
    if (!tok?.text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.role === tok.role) {
      prev.text += tok.text;
    } else {
      merged.push({ text: tok.text, role: tok.role });
    }
  }
  return merged;
}

export function classifyDiffLine(line) {
  if (/^(?:diff --git|index [0-9a-f]+|--- |\+\+\+ |new file mode|deleted file mode|rename )/.test(line)) return "meta";
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "ctx";
}

export function tokenizeMarkdownCode(line, lang = "") {
  const s = String(line ?? "");
  if (!s) return [];
  const normLang = String(lang || "").toLowerCase().split(/\s+/)[0];
  if (s.length > 600) return [{ text: s, role: "plain" }];

  const cacheKey = `${normLang}::${s}`;
  if (CODE_HIGHLIGHT_CACHE.has(cacheKey)) {
    const hit = CODE_HIGHLIGHT_CACHE.get(cacheKey);
    pushCache(CODE_HIGHLIGHT_CACHE, cacheKey, hit);
    return hit;
  }

  let tokens = [];

  // JSON / YAML / TOML key-value highlighting
  if (/^(?:json|jsonc|yaml|yml|toml|ini)$/.test(normLang)) {
    const trimmed = s.trimStart();
    if (trimmed.startsWith("#") || trimmed.startsWith("//")) {
      tokens = [{ text: s, role: "comment" }];
      pushCache(CODE_HIGHLIGHT_CACHE, cacheKey, tokens);
      return tokens;
    }
    const kvM = /^(\s*(?:-\s+)?)("[^"]+"|[A-Za-z0-9_.-]+)(\s*[:=]\s*)(.*)$/.exec(s);
    if (kvM) {
      if (kvM[1]) tokens.push({ text: kvM[1], role: "plain" });
      tokens.push({ text: kvM[2], role: "key" });
      tokens.push({ text: kvM[3], role: "plain" });
      if (kvM[4]) tokens.push(...tokenizeGeneralCode(kvM[4], true));
      tokens = mergeAdjacentCodeTokens(tokens);
      pushCache(CODE_HIGHLIGHT_CACHE, cacheKey, tokens);
      return tokens;
    }
  }

  // Shell / Bash / PowerShell
  if (/^(?:sh|bash|zsh|shell|console|powershell|pwsh|ps1|cmd|bat)$/.test(normLang)) {
    const trimmed = s.trimStart();
    if (trimmed.startsWith("#")) {
      tokens = [{ text: s, role: "comment" }];
      pushCache(CODE_HIGHLIGHT_CACHE, cacheKey, tokens);
      return tokens;
    }
    tokens = mergeAdjacentCodeTokens(tokenizeShellCode(s));
    pushCache(CODE_HIGHLIGHT_CACHE, cacheKey, tokens);
    return tokens;
  }

  // HTML / XML / SVG
  if (/^(?:html|xml|svg|vue|svelte|jsx|tsx)$/.test(normLang) && s.includes("<")) {
    tokens = mergeAdjacentCodeTokens(tokenizeHtmlCode(s));
    pushCache(CODE_HIGHLIGHT_CACHE, cacheKey, tokens);
    return tokens;
  }

  tokens = mergeAdjacentCodeTokens(
    tokenizeGeneralCode(s, /^(?:py|python|rb|ruby|r|dockerfile|makefile|yaml|yml|toml)$/i.test(normLang)),
  );
  pushCache(CODE_HIGHLIGHT_CACHE, cacheKey, tokens);
  return tokens;
}

function tokenizeShellCode(s) {
  const re = /(#.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\$[A-Za-z0-9_{}:-]+)|(\s--?[A-Za-z0-9_-]+)|(\b\d+(?:\.\d+)?\b)/g;
  const out = [];
  let last = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (m.index > last) out.push({ text: s.slice(last, m.index), role: "plain" });
    if (m[1]) out.push({ text: m[1], role: "comment" });
    else if (m[2]) out.push({ text: m[2], role: "string" });
    else if (m[3]) out.push({ text: m[3], role: "key" });
    else if (m[4]) out.push({ text: m[4], role: "keyword" });
    else if (m[5]) out.push({ text: m[5], role: "number" });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last), role: "plain" });
  return out;
}

function tokenizeHtmlCode(s) {
  const re = /(<!--[\s\S]*?-->)|(<\/?[A-Za-z][A-Za-z0-9:-]*)|(\/?>)|(\b[A-Za-z_:][A-Za-z0-9_.:-]*)(?=\s*=)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g;
  const out = [];
  let last = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (m.index > last) out.push({ text: s.slice(last, m.index), role: "plain" });
    if (m[1]) out.push({ text: m[1], role: "comment" });
    else if (m[2] || m[3]) out.push({ text: m[0], role: "keyword" });
    else if (m[4]) out.push({ text: m[4], role: "key" });
    else if (m[5]) out.push({ text: m[5], role: "string" });
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last), role: "plain" });
  return out;
}

function tokenizeGeneralCode(s, hashComments) {
  const re = hashComments
    ? /(\/\/.*$|#.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/g
    : /(\/\/.*$|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b(?:0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  const out = [];
  let last = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (m.index > last) out.push({ text: s.slice(last, m.index), role: "plain" });
    if (m[1]) out.push({ text: m[1], role: "comment" });
    else if (m[2]) out.push({ text: m[2], role: "string" });
    else if (m[3]) out.push({ text: m[3], role: "number" });
    else if (m[4]) {
      out.push({ text: m[4], role: GENERAL_KEYWORDS.has(m[4]) ? "keyword" : "plain" });
    }
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push({ text: s.slice(last), role: "plain" });
  return out;
}

// =========================================================================
// Reference Definitions, Footnotes, and Image Attribute Parsing
// =========================================================================

function extractThemeModeFromUrl(src) {
  const s = String(src ?? "").trim();
  if (/#gh-dark-mode-only$/i.test(s)) return { src: s.replace(/#gh-dark-mode-only$/i, ""), themeMode: "dark" };
  if (/#gh-light-mode-only$/i.test(s)) return { src: s.replace(/#gh-light-mode-only$/i, ""), themeMode: "light" };
  return { src: s, themeMode: null };
}

function htmlAttributes(source) {
  const attrs = Object.create(null);
  for (const m of source.matchAll(/\s+([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const key = m[1].toLowerCase();
    attrs[key] ??= decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? "");
  }
  return attrs;
}

const HTML_TAG = /<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)(?=[\s/>])((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;

function readHtmlElement(source, opening) {
  const tags = new RegExp(HTML_TAG.source, "gi");
  const start = opening ?? tags.exec(source);
  if (!start?.[2] || start[1] || (!opening && start.index !== 0) || /\/$/.test(start[3])) return null;
  const tag = start[2].toLowerCase();
  tags.lastIndex = start.index + start[0].length;
  const contentStart = tags.lastIndex;
  let level = 1;
  let end;
  while ((end = tags.exec(source))) {
    if (end[2]?.toLowerCase() !== tag) continue;
    if (!end[1] && !/\/$/.test(end[3])) level++;
    if (end[1] && --level === 0) {
      return { tag, attrs: htmlAttributes(start[3]), inner: source.slice(contentStart, end.index), end: tags.lastIndex };
    }
  }
  return null;
}

function* htmlElements(source, names) {
  const tags = new RegExp(HTML_TAG.source, "gi");
  let match;
  while ((match = tags.exec(source))) {
    if (match[1] || !names.has(match[2]?.toLowerCase())) continue;
    const element = readHtmlElement(source, match);
    if (!element) continue;
    tags.lastIndex = element.end;
    yield { ...element, start: match.index };
  }
}

const HTML_COLORS = {
  black: "000000", white: "ffffff", red: "ff0000", blue: "0000ff", green: "008000", orange: "ffa500",
  purple: "800080", gray: "808080", grey: "808080", teal: "008080", cyan: "00ffff", aqua: "00ffff",
  gold: "ffd700", crimson: "dc143c", navy: "000080", tomato: "ff6347", royalblue: "4169e1",
  forestgreen: "228b22", dodgerblue: "1e90ff", mediumvioletred: "c71585", dimgray: "696969",
  dimgrey: "696969", slategray: "708090", slategrey: "708090", rebeccapurple: "663399", lime: "00ff00",
  yellow: "ffff00", silver: "c0c0c0", fuchsia: "ff00ff", magenta: "ff00ff", maroon: "800000",
  olive: "808000", pink: "ffc0cb", coral: "ff7f50", brown: "a52a2a", indigo: "4b0082",
  lightgray: "d3d3d3", lightgrey: "d3d3d3", darkgray: "a9a9a9", darkgrey: "a9a9a9", darkgreen: "006400",
  darkred: "8b0000", darkorange: "ff8c00", darkblue: "00008b", skyblue: "87ceeb", violet: "ee82ee",
  steelblue: "4682b4", aliceblue: "f0f8ff", whitesmoke: "f5f5f5", transparent: "00000000",
};

function htmlColor(value) {
  if (Object.hasOwn(HTML_COLORS, value)) return `#${HTML_COLORS[value]}`;
  const legacy = parseCssColorChip(value);
  if (legacy) return legacy;
  const modern = /^(rgb|hsl)a?\(\s*([^,()]+)\s*\)$/i.exec(value);
  if (!modern) return null;
  const [channels, opacity, extra] = modern[2].trim().split(/\s*\/\s*/);
  const parts = channels.split(/\s+/);
  if (extra !== undefined || parts.length !== 3) return null;
  if (modern[1] === "rgb") {
    if (!parts.every((part) => /^\d+(?:\.\d+)?%?$/.test(part))) return null;
    const pixels = parts.map((part) => Math.round(parseFloat(part) * (part.endsWith("%") ? 255 / 100 : 1)));
    return parseCssColorChip(`rgb(${[...pixels, ...(opacity === undefined ? [] : [opacity])].join(",")})`);
  }
  parts[0] = parts[0].replace(/deg$/, "");
  return parseCssColorChip(`hsl(${[...parts, ...(opacity === undefined ? [] : [opacity])].join(",")})`);
}

function htmlTextStyle(attrs) {
  const style = {};
  if (/^(left|center|right)$/i.test(attrs.align ?? "")) style.align = attrs.align.toLowerCase();
  for (const declaration of (attrs.style ?? "").split(";")) {
    const colon = declaration.indexOf(":");
    if (colon < 0) continue;
    const key = declaration.slice(0, colon).trim().toLowerCase();
    const value = declaration.slice(colon + 1).trim().toLowerCase();
    if (key === "color" || key === "background-color" || key === "background") {
      const color = htmlColor(value);
      if (color) style[key === "color" ? "color" : "background"] = color;
    } else if (key === "font-weight" && /^(bold|normal|[1-9]00)$/.test(value)) {
      style.bold = value === "bold" || Number(value) >= 600;
    } else if (key === "font-style" && /^(italic|normal)$/.test(value)) {
      style.italic = value === "italic";
    } else if (key === "text-decoration" && /^(?:(?:underline|line-through)(?:\s+|$))+|^none$/.test(value)) {
      style.underline = value.includes("underline");
      style.strike = value.includes("line-through");
    } else if (key === "text-align" && /^(left|center|right)$/.test(value)) {
      style.align = value;
    } else if (key === "font-size") {
      const size = /^(\d{1,5}(?:\.\d+)?|\.\d+)(px|%|em)$/.exec(value);
      if (size) style.size = { value: Number(size[1]), unit: size[2] };
      else if (value === "small") style.size = { value: -2, unit: "offset" };
      else if (value === "large" || value === "x-large") style.size = { value: value === "large" ? 3 : 6, unit: "offset" };
    }
  }
  return Object.keys(style).length ? style : null;
}

function parseDimensionAttr(attrs, attr) {
  const value = (attrs[attr] ?? "").trim();
  const dimension = /^(\d+(?:\.\d+)?)(px|%)?$/i.exec(value);
  if (!dimension) return null;
  const number = Number(dimension[1]);
  if (!Number.isFinite(number)) return null;
  return dimension[2] === "%" ? { pct: Math.min(100, Math.max(1, number)) } : number > 0 ? { px: number } : null;
}

function parseImgTagAttrs(tag) {
  const attrs = htmlAttributes(tag.replace(/\/\s*>$/, ">"));
  if (!attrs.src?.trim()) return null;
  const width = parseDimensionAttr(attrs, "width");
  const height = parseDimensionAttr(attrs, "height");
  const align = htmlTextStyle(attrs)?.align ?? null;
  const { src, themeMode } = extractThemeModeFromUrl(attrs.src);
  return {
    type: "image",
    alt: attrs.alt ?? "",
    src,
    themeMode,
    title: attrs.title ?? "",
    href: null,
    widthHint: width?.px ?? null,
    widthPct: width?.pct ?? null,
    heightHint: height?.px ?? null,
    heightPct: height?.pct ?? null,
    align,
    floatAlign: /^(left|right)$/i.test(attrs.align ?? "") ? attrs.align.toLowerCase() : null,
  };
}

function parsePictureTag(html) {
  const imgM = /<img\b(?:"[^"]*"|'[^']*'|[^'">])*>/i.exec(html);
  if (!imgM) return null;
  const img = parseImgTagAttrs(imgM[0]);
  if (!img) return null;
  const srcRe = /<source\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;
  let sm;
  while ((sm = srcRe.exec(html)) !== null) {
    const attrs = htmlAttributes(sm[0].replace(/\/\s*>$/, ">"));
    const media = String(attrs.media ?? "").toLowerCase();
    const srcsetRaw = String(attrs.srcset ?? "").trim();
    const firstUrl = srcsetRaw.split(",")[0].trim().split(/\s+/)[0];
    if (!firstUrl) continue;
    if (/prefers-color-scheme\s*:\s*dark/i.test(media)) {
      img.darkSrc = firstUrl;
    } else if (/prefers-color-scheme\s*:\s*light/i.test(media)) {
      img.lightSrc = firstUrl;
    }
  }
  return img;
}

function collectRefDefinitions(lines) {
  const refs = new Map();
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (const line of lines) {
    const fm = /^\s*(```+|~~~+)/.exec(line);
    if (fm) {
      if (!inFence) {
        inFence = true;
        fenceChar = fm[1][0];
        fenceLen = fm[1].length;
      } else if (fm[1][0] === fenceChar && fm[1].length >= fenceLen && /^\s*(?:```+|~~~+)\s*$/.test(line)) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;
    // Skip footnote defs [^id]:
    if (/^\s*\[\^[^\]]+\]:/.test(line)) continue;
    const defM = /^\s*\[([^\]]+)\]:\s*(?:<([^>]+)>|(\S+))(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?\s*$/.exec(line);
    if (defM) {
      const key = defM[1].trim().toLowerCase();
      const url = (defM[2] || defM[3] || "").trim();
      const title = defM[4] ?? defM[5] ?? defM[6] ?? "";
      if (key && url) refs.set(key, { url, title });
    }
  }
  return refs;
}

function collectFootnoteDefinitions(lines) {
  const defs = new Map();
  const defLineIndices = new Set();
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fm = /^\s*(```+|~~~+)/.exec(line);
    if (fm) {
      if (!inFence) {
        inFence = true;
        fenceChar = fm[1][0];
        fenceLen = fm[1].length;
      } else if (fm[1][0] === fenceChar && fm[1].length >= fenceLen && /^\s*(?:```+|~~~+)\s*$/.test(line)) {
        inFence = false;
      }
      i++;
      continue;
    }
    if (inFence) { i++; continue; }

    const fnM = /^\s*\[\^([^\]]+)\]:\s*(.*)$/.exec(line);
    if (fnM) {
      const id = fnM[1].trim();
      const bodyLines = [];
      if (fnM[2].trim()) bodyLines.push(fnM[2]);
      defLineIndices.add(i);
      i++;
      while (i < lines.length) {
        const next = lines[i];
        if (next.trim() === "") {
          // Check if followed by an indented continuation line
          if (i + 1 < lines.length && /^(?: {2,}|\t)\S/.test(lines[i + 1]) && !/^\s*\[\^[^\]]+\]:/.test(lines[i + 1])) {
            bodyLines.push("");
            defLineIndices.add(i);
            i++;
            continue;
          }
          break;
        }
        if (/^(?: {2,}|\t)/.test(next) && !/^\s*\[\^[^\]]+\]:/.test(next)) {
          bodyLines.push(next.replace(/^(?: {1,4}|\t)/, ""));
          defLineIndices.add(i);
          i++;
          continue;
        }
        break;
      }
      if (id) defs.set(id, bodyLines.join("\n").trim());
      continue;
    }
    i++;
  }
  return { defs, defLineIndices };
}

function isRefDefinitionLine(line) {
  if (/^\s*\[\^[^\]]+\]:/.test(line)) return false;
  return /^\s*\[[^\]]+\]:\s*(?:<[^>]+>|\S+)(?:\s+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*$/.test(line);
}

// =========================================================================
// GFM Table Parsing & HTML <table> Parsing
// =========================================================================

function isTableSeparator(line) {
  const s = line.trim();
  if (!s || !s.includes("-")) return false;
  if (!s.includes("|")) {
    // Allow single-column separator only with outer pipes? GitHub requires at least one pipe.
    return false;
  }
  const cells = splitTableRow(s);
  if (!cells.length) return false;
  return cells.every((c) => /^:?-+:?$/.test(c.trim()));
}

export function splitTableRow(line) {
  let s = String(line ?? "").trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells = [];
  let cur = "";
  let inCode = false;
  let codeTicks = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && i + 1 < s.length && s[i + 1] === "|") {
      cur += "|";
      i++;
      continue;
    }
    if (ch === "`") {
      let j = i;
      while (j < s.length && s[j] === "`") j++;
      const run = j - i;
      if (!inCode) {
        inCode = true;
        codeTicks = run;
      } else if (run === codeTicks) {
        inCode = false;
        codeTicks = 0;
      }
      cur += s.slice(i, j);
      i = j - 1;
      continue;
    }
    if (ch === "|" && !inCode) {
      cells.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

export function measureDisplayWidth(markdown, refMap = null) {
  let maxWidth = 0;
  let lineWidth = 0;
  for (const token of parseInlineTokens(markdown, refMap)) {
    if (token.type === "br") {
      maxWidth = Math.max(maxWidth, lineWidth);
      lineWidth = 0;
    } else if (token.type === "image") {
      lineWidth += 24;
    } else {
      const text = token.text ?? token.formatted ?? "";
      const visible = token.type === "text" ? text.replace(/<\/?[a-z][^>]*>/gi, "") : text;
      for (const char of visible) {
        if (/[\p{M}\u200d]/u.test(char)) continue;
        lineWidth += /[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u.test(char) ? 2 : 1;
      }
    }
  }
  return Math.max(maxWidth, lineWidth);
}

const HTML_BLOCK_NAMES = new Set([
  "div", "p", "center", "section", "header", "footer", "main", "article", "nav",
  "ul", "ol", "blockquote", "pre", "figure", "table", "details", "dl", "h1", "h2", "h3", "h4", "h5", "h6",
]);
const HTML_ROW_NAMES = new Set(["tr"]);
const HTML_CELL_NAMES = new Set(["td", "th"]);
const HTML_ITEM_NAMES = new Set(["li"]);
const HTML_CAPTION_NAMES = new Set(["figcaption"]);
const HTML_CHILD_CODE = new Set(["code"]);
const HTML_SUMMARY_NAMES = new Set(["summary"]);
const FLOAT_TEXT_BLOCKS = new Set(["heading", "prose", "list", "task_list"]);

function leadingColumns(line) {
  let cols = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === " ") cols += 1;
    else if (line[i] === "\t") cols += 4;
    else break;
  }
  return cols;
}

function stripLeadingColumns(line, maxCols) {
  if (maxCols <= 0) return line;
  let cols = 0;
  let i = 0;
  while (i < line.length && cols < maxCols) {
    if (line[i] === " ") cols += 1;
    else if (line[i] === "\t") cols += 4;
    else break;
    i++;
  }
  return line.slice(i);
}

function dedentHtmlBlock(source) {
  const lines = String(source ?? "").split("\n");
  let minIndent = Infinity;
  for (const line of lines) {
    if (!line.trim()) continue;
    minIndent = Math.min(minIndent, leadingColumns(line));
  }
  if (!Number.isFinite(minIndent) || minIndent <= 0) {
    return lines.map((l) => (l.trim() ? l : "")).join("\n");
  }
  return lines.map((l) => (l.trim() ? stripLeadingColumns(l, minIndent) : "")).join("\n");
}

// Split peer HTML blocks on the same line without rewriting their inline or preformatted contents.
function htmlBlockLines(source) {
  const pieces = [];
  let pos = 0;
  for (const element of htmlElements(source, HTML_BLOCK_NAMES)) {
    pieces.push(source.slice(pos, element.start).trim(), source.slice(element.start, element.end));
    pos = element.end;
  }
  pieces.push(source.slice(pos).trim());
  return pieces.filter(Boolean).join("\n").split("\n");
}

function hasHtmlBlocks(source) {
  return /<(?:div|p|center|section|header|footer|main|article|nav|ul|ol|blockquote|pre|figure|table|details|dl|h[1-6])(?=[\s>])/i.test(source);
}

function parseHtmlTable(element, parseChildren) {
  const headers = [];
  const aligns = [];
  const colWidths = [];
  const rows = [];
  let headerCells = [];
  const rowCells = [];
  let colCount = 0;
  const valign = (value) => /^(top|middle|bottom)$/i.test(value ?? "") ? value.toLowerCase() : null;
  for (const row of htmlElements(element.inner, HTML_ROW_NAMES)) {
    const cells = [];
    let col = 0;
    for (const cell of htmlElements(row.inner, HTML_CELL_NAMES)) {
      const colspan = /^\d{1,3}$/.test(cell.attrs.colspan ?? "") ? Math.max(1, Math.min(100, Number(cell.attrs.colspan))) : 1;
      const style = htmlTextStyle(cell.attrs);
      const width = parseDimensionAttr(cell.attrs, "width");
      const align = style?.align ?? "left";
      if (width && colspan === 1) colWidths[col] ??= width;
      for (let k = 0; k < colspan; k++) aligns[col + k] ??= align;
      const text = cell.inner.trim();
      cells.push({
        text,
        col,
        colspan,
        align,
        valign: valign(cell.attrs.valign) ?? valign(row.attrs.valign),
        style,
        header: cell.tag === "th",
        children: hasHtmlBlocks(text) ? parseChildren(text) : null,
      });
      col += colspan;
    }
    if (!cells.length) continue;
    colCount = Math.max(colCount, col);
    if (!headers.length && !rows.length && cells.every((cell) => cell.header)) {
      headerCells = cells;
      headers.push(...cells.map((cell) => cell.text));
    } else {
      rowCells.push(cells);
      rows.push(cells.map((cell) => cell.text));
    }
  }
  if (!colCount) return null;
  const borderless = element.attrs.border?.trim() === "0" || element.attrs.frame?.toLowerCase() === "void";
  return { type: "table", headers, aligns, rows, colWidths, colCount, headerCells, rowCells, borderless, fromHtml: true };
}

function parseHtmlList(element, parseChildren) {
  const ordered = element.tag === "ol";
  let number = /^-?\d{1,9}$/.test(element.attrs.start ?? "") ? Number(element.attrs.start) : 1;
  const items = [];
  for (const li of htmlElements(element.inner, HTML_ITEM_NAMES)) {
    if (ordered && /^-?\d{1,9}$/.test(li.attrs.value ?? "")) number = Number(li.attrs.value);
    const text = li.inner.trim();
    items.push({
      text,
      indent: 0,
      checked: null,
      number: ordered ? number++ : null,
      style: htmlTextStyle(li.attrs),
      children: hasHtmlBlocks(text) ? parseChildren(text) : null,
    });
  }
  return items;
}

// =========================================================================
// Inline Image Splitting & Inline Tokenization
// =========================================================================

function splitInlineImagesFromLine(line, refMap, currentAlign = null) {
  const segments = [];
  // Matches:
  // 1) Linked image: [![alt](src)](href)
  // 2) Linked ref image: [![alt][imgRef]][linkRef]
  // 3) Linked ref image w/ inline href: [![alt][imgRef]](href)
  // 4) Inline image: ![alt](src "title")
  // 5) Ref image: ![alt][ref]
  // 6) HTML <a ...> ... </a> wrapping <picture>, <img>, or Markdown image(s)
  // 7) HTML <picture>...</picture>
  // 8) HTML <img ...>
  const re =
    /\[!\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))(?:\s+"([^"]*)")?\)\]\((?:<([^>]+)>|([^)\s]+))\)|\[!\[([^\]]*)\]\[([^\]]*)\]\]\[([^\]]*)\]|\[!\[([^\]]*)\]\[([^\]]*)\]\]\((?:<([^>]+)>|([^)\s]+))\)|!\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))(?:\s+"([^"]*)")?\)|!\[([^\]]*)\]\[([^\]]*)\]|<a\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/a>|<picture\b(?:"[^"]*"|'[^']*'|[^'">])*>[\s\S]*?<\/picture>|<img\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;

  let last = 0;
  let m;
  let imgCount = 0;
  let hasProse = false;

  const stripEmptyWrappers = (s) =>
    s.replace(/<\/?(?:p|div|center|picture|source|br|span)\b[^>]*>/gi, "").replace(/&nbsp;/gi, " ").trim();

  while ((m = re.exec(line)) !== null) {
    const before = stripEmptyWrappers(line.slice(last, m.index));
    if (before) {
      segments.push({ type: "prose_line", text: before });
      hasProse = true;
    }

    if (/^<a\b/i.test(m[0])) {
      const anchorEl = readHtmlElement(m[0]);
      const href = anchorEl?.attrs?.href?.trim() || null;
      const title = anchorEl?.attrs?.title || "";
      const inner = anchorEl?.inner ?? "";
      const innerSegs = inner && (inner.includes("![") || /<(?:img|picture)\b/i.test(inner))
        ? splitInlineImagesFromLine(inner, refMap, currentAlign)
        : null;
      if (innerSegs && innerSegs.every((s) => s.type === "image" || s.type === "image_row")) {
        const unpacked = innerSegs.flatMap((s) => (s.type === "image_row" ? s.items : [s]));
        for (const item of unpacked) {
          if (href && !item.href) item.href = href;
          if (title && !item.title) item.title = title;
          if (!item.align && currentAlign) item.align = currentAlign;
          segments.push(item);
          imgCount++;
        }
      } else {
        segments.push({ type: "prose_line", text: m[0] });
        hasProse = true;
      }
      last = m.index + m[0].length;
      continue;
    }

    let img = null;
    if (m[2] !== undefined || m[3] !== undefined) {
      const { src, themeMode } = extractThemeModeFromUrl((m[2] || m[3]).trim());
      img = { type: "image", alt: m[1] || "", src, themeMode, title: m[4] || "", href: decodeHtmlEntities((m[5] || m[6] || "").trim()) };
    } else if (m[7] !== undefined) {
      const imgDef = lookupRef(refMap, m[8] || m[7]);
      const linkDef = lookupRef(refMap, m[9] || m[7]);
      if (imgDef) {
        const { src, themeMode } = extractThemeModeFromUrl(imgDef.url);
        img = { type: "image", alt: m[7] || "", src, themeMode, title: imgDef.title || "", href: linkDef?.url || null };
      }
    } else if (m[10] !== undefined) {
      const imgDef = lookupRef(refMap, m[11] || m[10]);
      if (imgDef) {
        const { src, themeMode } = extractThemeModeFromUrl(imgDef.url);
        img = { type: "image", alt: m[10] || "", src, themeMode, title: imgDef.title || "", href: decodeHtmlEntities((m[12] || m[13] || "").trim()) };
      }
    } else if (m[15] !== undefined || m[16] !== undefined) {
      const { src, themeMode } = extractThemeModeFromUrl((m[15] || m[16]).trim());
      img = { type: "image", alt: m[14] || "", src, themeMode, title: m[17] || "", href: null };
    } else if (m[18] !== undefined) {
      const imgDef = lookupRef(refMap, m[19] || m[18]);
      if (imgDef) {
        const { src, themeMode } = extractThemeModeFromUrl(imgDef.url);
        img = { type: "image", alt: m[18] || "", src, themeMode, title: imgDef.title || "", href: null };
      }
    } else if (/^<picture\b/i.test(m[0])) {
      img = parsePictureTag(m[0]);
    } else {
      img = parseImgTagAttrs(m[0]);
    }

    if (img && img.src) {
      if (!img.align && currentAlign) img.align = currentAlign;
      segments.push(img);
      imgCount++;
    } else {
      segments.push({ type: "prose_line", text: m[0] });
      hasProse = true;
    }

    last = m.index + m[0].length;
  }

  if (imgCount === 0) return null;

  const tail = stripEmptyWrappers(line.slice(last));
  if (tail) {
    segments.push({ type: "prose_line", text: tail });
    hasProse = true;
  }

  if (!hasProse && imgCount >= 2) {
    return [{ type: "image_row", items: segments.filter((s) => s.type === "image"), align: currentAlign }];
  }

  // If mixed prose + image on the SAME line, keep as inline prose if it's a single tiny badge or let caller handle!
  return segments;
}

function lookupRef(refMap, key) {
  if (!refMap || !key) return null;
  const k = String(key).trim().toLowerCase();
  if (refMap instanceof Map) return refMap.get(k) ?? null;
  return refMap[k] ?? null;
}

function readBracketSpan(str, openIdx) {
  let depth = 0;
  let i = openIdx;
  const n = str.length;
  while (i < n) {
    const ch = str[i];
    if (ch === "\\" && i + 1 < n) {
      i += 2;
      continue;
    }
    if (ch === "`") {
      let tickEnd = i;
      while (tickEnd < n && str[tickEnd] === "`") tickEnd++;
      const tickCount = tickEnd - i;
      const needle = "`".repeat(tickCount);
      let closeIdx = str.indexOf(needle, tickEnd);
      while (closeIdx !== -1) {
        const beforeOk = closeIdx === tickEnd || str[closeIdx - 1] !== "`";
        const afterOk = closeIdx + tickCount >= n || str[closeIdx + tickCount] !== "`";
        if (beforeOk && afterOk) break;
        closeIdx = str.indexOf(needle, closeIdx + 1);
      }
      if (closeIdx !== -1) {
        i = closeIdx + tickCount;
        continue;
      }
      i = tickEnd;
      continue;
    }
    if (ch === "\n" && str[i + 1] === "\n") return -1;
    if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

export function resolveReferenceLinks(text, refMap) {
  if (!text || !text.includes("[")) return String(text ?? "");
  const hasRefs = refMap instanceof Map ? refMap.size > 0 : refMap && Object.keys(refMap).length > 0;
  if (!hasRefs) return String(text);

  const s = String(text);
  let out = "";
  let i = 0;
  const n = s.length;
  while (i < n) {
    const ch = s[i];
    if (ch === "\\" && i + 1 < n) {
      out += s.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === "`") {
      let tickEnd = i;
      while (tickEnd < n && s[tickEnd] === "`") tickEnd++;
      const tickCount = tickEnd - i;
      const needle = "`".repeat(tickCount);
      let closeIdx = s.indexOf(needle, tickEnd);
      while (closeIdx !== -1) {
        const beforeOk = closeIdx === tickEnd || strAtBacktickOk(s, closeIdx, tickEnd, tickCount);
        if (beforeOk) break;
        closeIdx = s.indexOf(needle, closeIdx + 1);
      }
      if (closeIdx !== -1) {
        out += s.slice(i, closeIdx + tickCount);
        i = closeIdx + tickCount;
        continue;
      }
      out += s.slice(i, tickEnd);
      i = tickEnd;
      continue;
    }
    const isImage = ch === "!" && s[i + 1] === "[";
    if (isImage || (ch === "[" && s[i + 1] !== "^")) {
      const openIdx = isImage ? i + 1 : i;
      const closeIdx = readBracketSpan(s, openIdx);
      if (closeIdx > openIdx) {
        const inner = s.slice(openIdx + 1, closeIdx);
        const nextIdx = closeIdx + 1;
        const nextCh = s[nextIdx];
        if (nextCh === "(") {
          const resolvedInner = inner.includes("[") ? resolveReferenceLinks(inner, refMap) : inner;
          out += `${isImage ? "!" : ""}[${resolvedInner}]`;
          i = nextIdx;
          continue;
        }
        if (nextCh === "[") {
          const refClose = readBracketSpan(s, nextIdx);
          if (refClose > nextIdx) {
            const refId = s.slice(nextIdx + 1, refClose);
            const def = lookupRef(refMap, refId || inner);
            if (def) {
              const resolvedInner = isImage ? inner : (inner.includes("[") ? resolveReferenceLinks(inner, refMap) : inner);
              const titlePart = !isImage && !resolvedInner.includes("![") && def.title
                ? ` "${def.title.replace(/"/g, '\\"')}"`
                : "";
              out += `${isImage ? "!" : ""}[${resolvedInner}](<${def.url}>${titlePart})`;
              i = refClose + 1;
              continue;
            }
          }
          const resolvedInner = inner.includes("[") ? resolveReferenceLinks(inner, refMap) : inner;
          out += `${isImage ? "!" : ""}[${resolvedInner}]`;
          i = nextIdx;
          continue;
        }
        const def = lookupRef(refMap, inner);
        if (def) {
          const resolvedInner = isImage ? inner : (inner.includes("[") ? resolveReferenceLinks(inner, refMap) : inner);
          const titlePart = !isImage && !resolvedInner.includes("![") && def.title
            ? ` "${def.title.replace(/"/g, '\\"')}"`
            : "";
          out += `${isImage ? "!" : ""}[${resolvedInner}](<${def.url}>${titlePart})`;
          i = nextIdx;
          continue;
        }
      }
    }
    out += ch;
    i++;
  }
  return out;
}

function strAtBacktickOk(s, closeIdx, tickEnd, tickCount) {
  const beforeOk = closeIdx === tickEnd || s[closeIdx - 1] !== "`";
  const afterOk = closeIdx + tickCount >= s.length || s[closeIdx + tickCount] !== "`";
  return beforeOk && afterOk;
}

function convertSimpleHtmlToMarkdown(text) {
  return transformOutsideCodeSpans(String(text), (seg) => {
    let s = seg;
    s = s.replace(/<br\s*\/?>/gi, "  \n");
    s = s.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, "**$1**");
    s = s.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, "*$1*");
    s = s.replace(/<(?:del|s|strike)\b[^>]*>([\s\S]*?)<\/(?:del|s|strike)>/gi, "~~$1~~");
    s = s.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => `\`${decodeHtmlEntities(inner)}\``);
    s = s.replace(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/gi, (_, u1, u2, label) => {
      const url = (u1 || u2 || "").trim();
      const txt = label.replace(/<[^>]+>/g, "").trim() || url;
      return `[${txt}](${url})`;
    });
    // Strip harmless inline wrapper tags like <span> / <font>
    s = s.replace(/<\/?(?:span|font|small|big|abbr)\b[^>]*>/gi, "");
    return decodeHtmlEntities(s);
  });
}

/**
 * Preprocesses normal Markdown prose for GPUI's native `TextView.markdown`:
 * resolves reference links, converts GitHub emoji shortcodes, decodes entities,
 * and converts safe HTML inline tags while preserving code spans intact.
 */
export function preprocessMarkdownInline(text, refMap = null) {
  let s = String(text ?? "");
  s = resolveReferenceLinks(s, refMap);
  s = convertSimpleHtmlToMarkdown(s);
  s = replaceGitHubEmoji(s);
  return s;
}

/**
 * Detects whether a prose/heading/cell string needs our rich GPUI inline token renderer
 * (instead of plain `TextView.markdown`), e.g. <kbd>, <sup>, <sub>, <mark>, <ins>, <u>,
 * GitHub color chips, inline math ($...$ / $`...`$ ), footnote refs [^1], inline images,
 * or non-left alignment.
 */
export function needsRichInlineRenderer(text, align = null, footnoteOrder = null) {
  if (align === "center" || align === "right") return true;
  const s = String(text ?? "");
  if (!s) return false;
  if (/<(?:kbd|sup|sub|mark|ins|u|img|picture)\b/i.test(s)) return true;
  if (/!\[[^\]]*\]\([^)]+\)/.test(s)) return true;
  if (/\$\`[^`\n]+\`\$/.test(s)) return true;
  // Inline math $...$ (non-currency heuristic)
  if (/(?:^|[^\\$])\$(?!\s)[^$\n]+?(?<!\s)\$(?!\d)/.test(s)) return true;
  // Footnote ref [^id]
  if (footnoteOrder && /\[\^([^\]]+)\]/.test(s)) {
    const m = /\[\^([^\]]+)\]/.exec(s);
    if (m && footnoteOrder[m[1].trim()]) return true;
  }
  // GitHub inline color chip (`#0969da`, `rgb(...)`, `hsl(...)`)
  if (/`(?:#[0-9a-fA-F]{3,8}|rgba?\([^)]+\)|hsla?\([^)]+\))`/i.test(s)) return true;
  return false;
}

/**
 * Full GitHub inline tokenizer for rich rendering in GPUI (kbd, sup, sub, mark,
 * underline, strikethrough, bold, italic, color chips, inline math, footnote refs,
 * links, autolinks, inline images/badges, line breaks).
 */
const HTML_INLINE_FORMATS = {
  span: ["text", {}], p: ["text", {}], div: ["text", {}],
  b: ["bold", { bold: true }], strong: ["bold", { bold: true }],
  i: ["italic", { italic: true }], em: ["italic", { italic: true }],
  u: ["underline", { underline: true }], ins: ["underline", { underline: true }],
  del: ["strike", { strike: true }], s: ["strike", { strike: true }], strike: ["strike", { strike: true }],
  mark: ["mark", { mark: true }], small: ["text", { size: { value: -2, unit: "offset" } }],
  big: ["text", { size: { value: 2, unit: "offset" } }],
  abbr: ["text", { abbreviation: true }], var: ["text", { italic: true, mono: true }],
  font: ["text", {}], q: ["text", {}], a: ["link", {}],
  sup: ["text", { script: "sup" }], sub: ["text", { script: "sub" }],
};

function readMarkdownLink(raw, start) {
  if (raw[start] !== "[") return null;
  const closeIdx = readBracketSpan(raw, start);
  if (closeIdx <= start + 1 || raw[closeIdx + 1] !== "(") return null;
  const inner = raw.slice(start + 1, closeIdx);
  if (!inner) return null;
  const destM = /^\(\s*(?:<([^>\n]+)>|((?:[^()\s]|\([^()\s]*\))+))(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?\s*\)/.exec(
    raw.slice(closeIdx + 1),
  );
  if (!destM) return null;
  const href = decodeHtmlEntities((destM[1] || destM[2] || "").trim());
  if (!href) return null;
  const rawTitle = destM[3] ?? destM[4] ?? destM[5] ?? "";
  return {
    inner,
    href,
    title: rawTitle ? decodeHtmlEntities(rawTitle) : "",
    end: closeIdx + 1 + destM[0].length,
  };
}

export function parseInlineTokens(text, refMap = null, footnoteOrder = null, { softBreaks = false, nesting = 0, inLink = false } = {}) {
  const raw = resolveReferenceLinks(String(text ?? ""), refMap);
  const tokens = [];
  const pushText = (txt) => {
    if (!txt) return;
    const prev = tokens[tokens.length - 1];
    if (prev?.type === "raw_text") prev.text += txt;
    else tokens.push({ type: "raw_text", text: txt });
  };
  const pushStyled = (inner, type, properties, style = null) => {
    const children = nesting < 32
      ? parseInlineTokens(inner, null, footnoteOrder, { softBreaks, nesting: nesting + 1, inLink: inLink || type === "link" })
      : [{ type: "text", text: stripMarkdownToPlainText(inner) }];
    const hasMedia = children.some((c) => c.type === "image");
    for (const child of children) {
      if (type === "link" && hasMedia && child.type === "text" && !child.text.trim()) continue;
      const token = { ...properties, ...child, type: child.type === "text" ? type : child.type };
      if (properties.href && !child.href) token.href = properties.href;
      if (properties.title && !child.title) token.title = properties.title;
      if (style) token.styles = [style, ...(child.styles ?? [])];
      tokens.push(token);
    }
  };

  let i = 0;
  const n = raw.length;
  while (i < n) {
    const ch = raw[i];

    // Escaped character
    if (ch === "\\" && i + 1 < n && /[\\`*_{}\[\]()#+\-.!~|<>:$]/.test(raw[i + 1])) {
      pushText(raw[i + 1]);
      i += 2;
      continue;
    }

    // Soft breaks wrap as spaces in prose. Backslashes and two trailing spaces force a break.
    if (ch === "\\" && raw[i + 1] === "\n") {
      tokens.push({ type: "br" });
      i += 2;
      continue;
    }
    if (ch === "\n") {
      const isSoft = softBreaks && raw.slice(i - 2, i) !== "  " && raw[i - 1] !== "\n" && raw[i + 1] !== "\n";
      if (isSoft) pushText(" ");
      else tokens.push({ type: "br" });
      i++;
      while (i < n && (raw[i] === " " || raw[i] === "\t")) i++;
      continue;
    }

    // Inline math: $`...`$
    if (ch === "$" && raw[i + 1] === "`") {
      const endIdx = raw.indexOf("`$", i + 2);
      if (endIdx !== -1 && !raw.slice(i + 2, endIdx).includes("\n")) {
        const tex = raw.slice(i + 2, endIdx).trim();
        tokens.push({ type: "math_inline", tex, formatted: formatLatexInline(tex) });
        i = endIdx + 2;
        continue;
      }
    }

    // Inline math: $...$
    if (ch === "$" && raw[i + 1] !== "$" && raw[i + 1] !== " " && raw[i + 1] !== "\t" && i + 2 < n) {
      let endIdx = i + 1;
      while (endIdx < n) {
        if (raw[endIdx] === "\\" && endIdx + 1 < n) { endIdx += 2; continue; }
        if (raw[endIdx] === "\n") { endIdx = -1; break; }
        if (raw[endIdx] === "$") break;
        endIdx++;
      }
      if (
        endIdx > i + 1 &&
        endIdx < n &&
        raw[endIdx] === "$" &&
        raw[endIdx - 1] !== " " &&
        raw[endIdx - 1] !== "\t" &&
        !/\d/.test(raw[endIdx + 1] ?? "")
      ) {
        const tex = raw.slice(i + 1, endIdx).trim();
        if (tex) {
          tokens.push({ type: "math_inline", tex, formatted: formatLatexInline(tex) });
          i = endIdx + 1;
          continue;
        }
      }
    }

    // Inline code span `...` (including GitHub Color Chips!)
    if (ch === "`") {
      let tickEnd = i;
      while (tickEnd < n && raw[tickEnd] === "`") tickEnd++;
      const tickCount = tickEnd - i;
      const needle = "`".repeat(tickCount);
      let closeIdx = raw.indexOf(needle, tickEnd);
      while (closeIdx !== -1) {
        const beforeOk = closeIdx === tickEnd || raw[closeIdx - 1] !== "`";
        const afterOk = closeIdx + tickCount >= n || raw[closeIdx + tickCount] !== "`";
        if (beforeOk && afterOk) break;
        closeIdx = raw.indexOf(needle, closeIdx + 1);
      }
      if (closeIdx !== -1) {
        let code = raw.slice(tickEnd, closeIdx);
        if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim().length > 0) {
          code = code.slice(1, -1);
        }
        const chipHex = parseCssColorChip(code);
        if (chipHex) tokens.push({ type: "color_code", text: code, color: chipHex });
        else tokens.push({ type: "code", text: code });
        i = closeIdx + tickCount;
        continue;
      }
    }

    // HTML inline tags
    if (ch === "<") {
      const rest = raw.slice(i);
      // <br> / <br/> (swallow optional trailing newline and leading indent so wrapped HTML lines align cleanly)
      const brM = /^<br\s*\/?>(?:[ \t]*\n[ \t]*)?/i.exec(rest);
      if (brM) { tokens.push({ type: "br" }); i += brM[0].length; continue; }

      // <kbd>...</kbd>
      const kbdM = /^<kbd\b[^>]*>([\s\S]*?)<\/kbd>/i.exec(rest);
      if (kbdM) {
        tokens.push({ type: "kbd", text: decodeHtmlEntities(kbdM[1].replace(/<[^>]+>/g, "").trim()) });
        i += kbdM[0].length;
        continue;
      }

      const name = /^<([a-z][\w:-]*)(?=[\s>])/i.exec(rest)?.[1].toLowerCase();
      if (name && Object.hasOwn(HTML_INLINE_FORMATS, name)) {
        const html = readHtmlElement(rest);
        if (html) {
          const { attrs, inner } = html;
          const [type, defaults] = HTML_INLINE_FORMATS[name];
          const css = htmlTextStyle(attrs);
          const style = { ...defaults, ...css };
          if (name === "font") {
            const color = htmlColor((attrs.color ?? "").trim().toLowerCase());
            if (color && !css?.color) style.color = color;
            if (/^[+-]?[1-7]$/.test(attrs.size ?? "") && !css?.size) {
              const size = Number(attrs.size);
              const index = /^[+-]/.test(attrs.size) ? Math.min(7, Math.max(1, 3 + size)) : size;
              style.size = { value: [10, 12, 14, 16, 18, 24, 32][index - 1], unit: "px" };
            }
          }
          const href = name === "a" ? attrs.href?.trim() : null;
          const properties = { ...(href ? { href } : {}), ...(attrs.title ? { title: attrs.title } : {}) };
          const content = name === "q" ? `“${inner}”` : inner;
          pushStyled(content, name === "a" && !href ? "text" : type, properties, style);
          i += html.end;
          continue;
        }
      }

      // HTML code, tt, and sample output preserve literal text and share the code pill.
      if (name === "code" || name === "samp" || name === "tt") {
        const html = readHtmlElement(rest);
        if (html) {
          const txt = decodeHtmlEntities(html.inner);
          const chip = name === "code" ? parseCssColorChip(txt) : null;
          tokens.push(chip ? { type: "color_code", text: txt, color: chip } : { type: "code", text: txt });
          i += html.end;
          continue;
        }
      }

      // <picture>...</picture>
      const picM = /^<picture\b[\s\S]*?<\/picture>/i.exec(rest);
      if (picM) {
        const img = parsePictureTag(picM[0]);
        if (img) { tokens.push(img); i += picM[0].length; continue; }
      }

      // <img ...>
      const imgM = /^<img\b[^>]*>/i.exec(rest);
      if (imgM) {
        const img = parseImgTagAttrs(imgM[0]);
        if (img) { tokens.push(img); i += imgM[0].length; continue; }
      }

      // Autolink <https://...> or <user@host>
      const autoM = !inLink ? /^<((?:https?:\/\/|mailto:)[^>]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>/.exec(rest) : null;
      if (autoM) {
        const target = autoM[1];
        const href = target.includes("@") && !target.startsWith("mailto:") ? `mailto:${target}` : target;
        tokens.push({ type: "link", text: target, href });
        i += autoM[0].length;
        continue;
      }

      // Strip other benign inline wrapper open/close tags & stray unmatched media/anchor closers
      const wrapM = /^<\/?(?:span|font|small|big|abbr|p|div|center|source)\b[^>]*>|^<\/(?:a|picture|img)\s*>/i.exec(rest);
      if (wrapM) {
        i += wrapM[0].length;
        continue;
      }
    }

    // Linked image: [![alt](src)](href)
    if (ch === "[" && raw[i + 1] === "!") {
      const liM = /^\[!\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))(?:\s+"([^"]*)")?\)\]\((?:<([^>]+)>|([^)\s]+))\)/.exec(raw.slice(i));
      if (liM) {
        const { src, themeMode } = extractThemeModeFromUrl((liM[2] || liM[3]).trim());
        tokens.push({
          type: "image",
          alt: liM[1] || "",
          src,
          themeMode,
          title: liM[4] || "",
          href: (liM[5] || liM[6] || "").trim(),
        });
        i += liM[0].length;
        continue;
      }
    }

    // Inline image: ![alt](src)
    if (ch === "!" && raw[i + 1] === "[") {
      const imM = /^!\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))(?:\s+"([^"]*)")?\)/.exec(raw.slice(i));
      if (imM) {
        const { src, themeMode } = extractThemeModeFromUrl((imM[2] || imM[3]).trim());
        tokens.push({ type: "image", alt: imM[1] || "", src, themeMode, title: imM[4] || "", href: null });
        i += imM[0].length;
        continue;
      }
    }

    // Footnote reference: [^id]
    if (ch === "[" && raw[i + 1] === "^") {
      const fnM = /^\[\^([^\]]+)\]/.exec(raw.slice(i));
      if (fnM) {
        const id = fnM[1].trim();
        const num = footnoteOrder?.[id];
        if (num) {
          tokens.push({ type: "footnote_ref", id, num });
          i += fnM[0].length;
          continue;
        }
      }
    }

    // Markdown link: [label](url "title") with full inline formatting inside label
    if (!inLink && ch === "[") {
      const link = readMarkdownLink(raw, i);
      if (link) {
        pushStyled(link.inner, "link", { href: link.href, ...(link.title ? { title: link.title } : {}) });
        i = link.end;
        continue;
      }
    }

    // Bold+Italic ***...*** or ___...___
    if ((raw.startsWith("***", i) || raw.startsWith("___", i)) && raw[i + 3] && !/\s/.test(raw[i + 3])) {
      const mark = raw.slice(i, i + 3);
      const end = raw.indexOf(mark, i + 3);
      if (end !== -1) {
        pushStyled(raw.slice(i + 3, end), "bold_italic", { bold: true, italic: true });
        i = end + 3;
        continue;
      }
    }

    // Bold **...** or __...__
    if ((raw.startsWith("**", i) || raw.startsWith("__", i)) && raw[i + 2] && !/\s/.test(raw[i + 2])) {
      const mark = raw.slice(i, i + 2);
      const end = raw.indexOf(mark, i + 2);
      if (end !== -1) {
        pushStyled(raw.slice(i + 2, end), "bold", { bold: true });
        i = end + 2;
        continue;
      }
    }

    // Strikethrough ~~...~~
    if (raw.startsWith("~~", i) && raw[i + 2] && !/\s/.test(raw[i + 2])) {
      const end = raw.indexOf("~~", i + 2);
      if (end !== -1) {
        pushStyled(raw.slice(i + 2, end), "strike", { strike: true });
        i = end + 2;
        continue;
      }
    }

    // Italic *...* or _..._ (avoid snake_case inside words)
    if (
      (ch === "*" || (ch === "_" && (i === 0 || !/[A-Za-z0-9]/.test(raw[i - 1])))) &&
      raw[i + 1] &&
      !/\s/.test(raw[i + 1]) &&
      raw[i + 1] !== ch
    ) {
      let end = i + 1;
      while (end < n) {
        if (raw[end] === ch && !/\s/.test(raw[end - 1]) && (ch !== "_" || end + 1 >= n || !/[A-Za-z0-9]/.test(raw[end + 1]))) {
          break;
        }
        if (raw[end] === "\n") { end = -1; break; }
        end++;
      }
      if (end > i + 1 && end < n) {
        pushStyled(raw.slice(i + 1, end), "italic", { italic: true });
        i = end + 1;
        continue;
      }
    }

    // Bare GFM autolink https://... or http://...
    if (!inLink && (raw.startsWith("https://", i) || raw.startsWith("http://", i)) && (i === 0 || /[\s(\[]/.test(raw[i - 1]))) {
      const urlM = /^https?:\/\/[^\s<>)\]]+/.exec(raw.slice(i));
      if (urlM) {
        let u = urlM[0].replace(/[.,;:!?]+$/, "");
        tokens.push({ type: "link", text: u, href: u });
        i += u.length;
        continue;
      }
    }

    pushText(ch);
    i++;
  }

  for (const token of tokens) {
    if (token.type === "raw_text") {
      token.type = "text";
      token.text = replaceGitHubEmoji(decodeHtmlEntities(token.text));
    }
  }
  return tokens;
}

// =========================================================================
// Main Recursive GitHub Markdown Block Parser
// =========================================================================

function parseFrontmatterBlock(lines) {
  if (lines.length < 3) return null;
  const first = lines[0].trim();
  const isYaml = first === "---";
  const isToml = first === "+++";
  if (!isYaml && !isToml) return null;

  const delim = isYaml ? "---" : "+++";
  const limit = Math.min(lines.length - 1, 60);
  let end = -1;
  for (let j = 1; j <= limit; j++) {
    if (lines[j].trim() === delim) { end = j; break; }
  }
  if (end <= 0) return null;

  const entries = [];
  for (let j = 1; j < end; j++) {
    const raw = lines[j];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (isYaml && /^\s*-\s+/.test(raw) && entries.length > 0) {
      const item = trimmed.replace(/^-\s+/, "").replace(/^["']|["']$/g, "");
      const prev = entries[entries.length - 1];
      prev[1] = prev[1] ? `${prev[1]}, ${item}` : item;
      continue;
    }
    const sepIdx = isYaml ? trimmed.indexOf(":") : trimmed.indexOf("=");
    if (sepIdx > 0) {
      const key = trimmed.slice(0, sepIdx).trim();
      const val = trimmed.slice(sepIdx + 1).trim().replace(/^["']|["']$/g, "");
      entries.push([key, val]);
    }
  }
  if (!entries.length) return null;
  return {
    block: { type: "frontmatter", format: isYaml ? "yaml" : "toml", entries },
    nextIndex: end + 1,
  };
}

function parseListMarker(line) {
  return /^([ \t]*)([-*+]|\d{1,9}[.)])(?:([ \t]+)(.*)|$)/.exec(line);
}

function parseListItems(lines, start, skipLines) {
  const items = [];
  const levels = [];
  const clean = (line) => line.replace(/<!--.*?-->/g, "");
  const columns = (space) => space.replace(/\t/g, "    ").length;
  let i = start;
  while (i < lines.length && !skipLines?.has(i)) {
    const line = clean(lines[i]);
    if (/^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line)) break;
    const marker = parseListMarker(line);
    if (!marker) {
      const item = items[items.length - 1];
      const level = levels[levels.length - 1];
      if (line.trim() && /^\s/.test(line) && columns(/^\s*/.exec(line)[0]) >= level.contentIndent) {
        item.text += `${item.text.endsWith("  ") || item.text.endsWith("\\") ? "\n" : " "}${line.trimStart()}`;
      } else if (!line.trim()) {
        let next = i + 1;
        while (next < lines.length && !clean(lines[next]).trim()) next++;
        if (next >= lines.length || skipLines?.has(next)) break;
        const nextLine = clean(lines[next]);
        if (parseListMarker(nextLine)) {
          i = next;
          continue;
        }
        if (columns(/^[ \t]*/.exec(nextLine)[0]) < level.contentIndent) break;
        item.text += `\n\n${nextLine.trimStart()}`;
        i = next;
      } else {
        break;
      }
      i++;
      continue;
    }

    const margin = columns(marker[1]);
    if (levels.length && margin < levels[0].margin) break;
    while (levels.length && margin < levels[levels.length - 1].margin) levels.pop();
    const ordered = /^\d/.test(marker[2]);
    const startNumber = ordered ? Number.parseInt(marker[2], 10) : null;
    const contentIndent = margin + marker[2].length + (columns(marker[3] ?? " ") || 1);
    const previous = levels[levels.length - 1];
    if (!previous || margin >= previous.contentIndent) {
      levels.push({ margin, contentIndent, ordered, next: startNumber });
    } else if (previous.ordered !== ordered) {
      if (levels.length === 1) break;
      Object.assign(previous, { margin, contentIndent, ordered, next: startNumber });
    } else {
      previous.contentIndent = contentIndent;
    }
    const level = levels[levels.length - 1];
    const raw = marker[4] ?? "";
    const task = /^\[([ xX])\](?:[ \t]+|$)(.*)$/.exec(raw);
    items.push({
      text: task?.[2] ?? raw,
      checked: task ? task[1].toLowerCase() === "x" : null,
      number: ordered ? level.next++ : null,
      indent: levels.length - 1,
      line: i + 1,
    });
    i++;
  }
  return { items, nextIndex: i };
}

function isIndentedCodeCandidate(line, proseBuf) {
  // CommonMark: indented code block (4+ spaces or tab) cannot interrupt an active paragraph line
  if (proseBuf.length > 0 && proseBuf[proseBuf.length - 1].trim() !== "") return false;
  return /^(?: {4}|\t)\S/.test(line);
}

function pairFloatedImages(blocks, state, topLevel) {
  const canPair = (block, next) => block.type === "image" && block.floatAlign
    && (block.widthHint || block.widthPct > 0 && block.widthPct < 100) && FLOAT_TEXT_BLOCKS.has(next?.type);
  if (!blocks.some((block, i) => canPair(block, blocks[i + 1]))) return;
  const paired = [];
  const indices = [];
  for (let i = 0; i < blocks.length; i++) {
    const image = blocks[i];
    const next = blocks[i + 1];
    indices[i] = paired.length;
    if (canPair(image, next)) {
      indices[++i] = paired.length;
      paired.push({ type: "float_media", align: image.floatAlign, image, children: [next] });
    } else {
      paired.push(image);
    }
  }
  if (!topLevel) return paired;
  for (const heading of state.headings) heading.blockIndex = indices[heading.blockIndex];
  for (const slug of Object.keys(state.anchorToBlock)) state.anchorToBlock[slug] = indices[state.anchorToBlock[slug]];
  for (const id of Object.keys(state.fnBackRefs)) state.fnBackRefs[id] = [...new Set(state.fnBackRefs[id].map((idx) => indices[idx]))];
  return paired;
}

function outsideCodeSpansOnly(str) {
  let out = "";
  transformOutsideCodeSpans(String(str ?? ""), (seg) => { out += seg; return seg; });
  return out;
}

function hasUnclosedHtmlTag(str, tagName) {
  const plain = outsideCodeSpansOnly(str);
  const re = new RegExp(`<(\\/?)(${tagName})(?=[\\s/>])((?:"[^"]*"|'[^']*'|[^'">])*)>`, "gi");
  let depth = 0;
  let m;
  while ((m = re.exec(plain)) !== null) {
    if (m[1]) depth = Math.max(0, depth - 1);
    else if (!/\/\s*$/.test(m[3])) depth++;
  }
  return depth > 0;
}

function hasIncompleteOpeningTag(str, tagName) {
  const plain = outsideCodeSpansOnly(str);
  return new RegExp(`<${tagName}\\b(?:"[^"]*"|'[^']*'|[^'">])*$`, "i").test(plain);
}

function mergeMultilineHtmlMedia(lines, startIdx) {
  let cleanLine = lines[startIdx].replace(/<!--[\s\S]*?-->/g, "");
  let endIdx = startIdx;

  const mergeTag = (tagName, maxLookahead, needsCloseTag) => {
    const stillOpen = (s) => (needsCloseTag ? hasUnclosedHtmlTag(s, tagName) : false) || hasIncompleteOpeningTag(s, tagName);
    if (!stillOpen(cleanLine)) return;
    let merged = cleanLine;
    let j = endIdx + 1;
    const limit = Math.min(lines.length, endIdx + maxLookahead);
    while (j < limit && stillOpen(merged)) {
      if (/^ {0,3}(?:`{3,}|~{3,})/.test(lines[j])) break;
      const part = lines[j].replace(/<!--[\s\S]*?-->/g, "").trim();
      if (part) merged += " " + part;
      j++;
    }
    const stripped = merged.replace(/<!--[\s\S]*?-->/g, "");
    if (!stillOpen(stripped)) {
      cleanLine = stripped;
      endIdx = j - 1;
    }
  };

  // Order matters: <a> may wrap <picture> or <img>, and <picture> wraps <img>
  mergeTag("a", 64, true);
  mergeTag("picture", 32, true);
  mergeTag("img", 16, false);

  return { line: cleanLine, endIdx };
}

function parseBlocksCore(lines, state, depth = 0, { inHtml = false } = {}) {
  let blocks = [];
  let proseBuf = [];
  const alignStack = [];
  const currentStyles = () => alignStack.map((entry) => entry.style).filter(Boolean);
  const currentAlign = () => currentStyles().filter((style) => style.align).at(-1)?.align ?? null;
  const parseChildren = (html) => depth < 12
    ? parseBlocksCore(htmlBlockLines(dedentHtmlBlock(html)), state, depth + 1, { inHtml: true })
    : [{ type: "prose", text: stripMarkdownToPlainText(html) }];

  const registerFootnotesInText = (txt, blockIdx) => {
    if (!state.fnDefs || state.fnDefs.size === 0 || !txt || !txt.includes("[^")) return;
    transformOutsideCodeSpans(txt, (seg) => {
      const re = /\[\^([^\]]+)\]/g;
      let m;
      while ((m = re.exec(seg)) !== null) {
        const id = m[1].trim();
        if (!state.fnDefs.has(id)) continue;
        if (!state.fnOrder[id]) {
          state.fnCounter += 1;
          state.fnOrder[id] = state.fnCounter;
          state.fnAppearance.push(id);
        }
        if (depth === 0 && blockIdx >= 0) {
          if (!state.fnBackRefs[id]) state.fnBackRefs[id] = [];
          if (!state.fnBackRefs[id].includes(blockIdx)) state.fnBackRefs[id].push(blockIdx);
        }
      }
      return seg;
    });
  };

  const flushProse = () => {
    const text = proseBuf
      .map((l) => l.replace(/^[ \t]+/, ""))
      .join("\n")
      .replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, "");
    if (text) {
      const idx = blocks.length;
      registerFootnotesInText(text, idx);
      blocks.push({ type: "prose", text, align: currentAlign(), styles: currentStyles() });
    }
    proseBuf = [];
  };

  let i = 0;

  if (depth === 0) {
    const fm = parseFrontmatterBlock(lines);
    if (fm) {
      blocks.push(fm.block);
      i = fm.nextIndex;
    }
  }

  while (i < lines.length) {
    if (depth === 0 && state.fnDefLines?.has(i)) {
      i++;
      continue;
    }

    const line = lines[i];
    const trimmed = line.trim();
    const insideHtml = inHtml || alignStack.length > 0;

    // 1. Fenced code block (``` or ~~~), including ```math / ```latex / ```tex / ```mermaid / ```diff
    const fenceM = (insideHtml ? /^([ \t]*)(`{3,}|~{3,})(.*)$/ : /^( {0,3})(`{3,}|~{3,})(.*)$/).exec(line);
    if (fenceM) {
      flushProse();
      const indentCols = insideHtml ? leadingColumns(fenceM[1]) : 0;
      const fenceChar = fenceM[2][0];
      const fenceLen = fenceM[2].length;
      const info = fenceM[3].trim();
      const lang = info.split(/\s+/)[0] || "";
      const codeLines = [];
      i++;
      const endRe = insideHtml
        ? new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`)
        : new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`);
      while (i < lines.length) {
        if (endRe.test(lines[i])) { i++; break; }
        codeLines.push(indentCols > 0 ? stripLeadingColumns(lines[i], indentCols) : lines[i]);
        i++;
      }
      const code = codeLines.join("\n");
      if (/^(?:math|latex|tex)$/i.test(lang)) {
        blocks.push({ type: "math", tex: code });
      } else {
        blocks.push({ type: "code", lang, meta: info, code });
      }
      continue;
    }

    // 2. Display Math block: $$ ... $$ (single-line or multi-line)
    const singleMathM = /^\s*\$\$(.+?)\$\$\s*$/.exec(line);
    if (singleMathM) {
      flushProse();
      blocks.push({ type: "math", tex: singleMathM[1].trim() });
      i++;
      continue;
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      flushProse();
      const mathLines = [];
      i++;
      while (i < lines.length && !/^\s*\$\$\s*$/.test(lines[i])) {
        mathLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: "math", tex: mathLines.join("\n").trim() });
      continue;
    }

    // 3. HTML comment block <!-- ... -->
    if (trimmed.startsWith("<!--")) {
      flushProse();
      if (line.includes("-->")) { i++; continue; }
      i++;
      while (i < lines.length && !lines[i].includes("-->")) i++;
      i++;
      continue;
    }

    // 4. Reference link definition line
    if (isRefDefinitionLine(line)) {
      i++;
      continue;
    }

    let cleanLine = line.replace(/<!--.*?-->/g, "");
    let cleanTrim = cleanLine.trim();

    // Keep standalone wrapper tags in the current Markdown stream so headings and badge rows retain their positions.
    const wrapper = /^<(div|p|center|section|header|footer|main|article|nav)\b((?:"[^"]*"|'[^']*'|[^'">])*)>$/i.exec(cleanTrim);
    if (wrapper && !/\/\s*$/.test(wrapper[2])) {
      flushProse();
      const tag = wrapper[1].toLowerCase();
      const attrs = htmlAttributes(wrapper[2]);
      if (depth === 0 && attrs.id) state.anchorToBlock[attrs.id.trim().toLowerCase()] = blocks.length;
      const style = htmlTextStyle(attrs);
      alignStack.push({ tag, style: tag === "center" ? { align: "center", ...style } : style });
      i++;
      continue;
    }
    const closeWrapper = /^<\/(div|p|center|section|header|footer|main|article|nav)\s*>$/i.exec(cleanTrim);
    if (closeWrapper) {
      flushProse();
      const tag = closeWrapper[1].toLowerCase();
      const matching = alignStack.map((entry) => entry.tag).lastIndexOf(tag);
      if (matching >= 0) alignStack.length = matching;
      i++;
      continue;
    }

    const blockTag = /^<([a-z][\w:-]*)(?=[\s>])/i.exec(cleanTrim)?.[1].toLowerCase();
    if (blockTag && HTML_BLOCK_NAMES.has(blockTag)) {
      const source = cleanLine.trimStart();
      let htmlSource = source;
      let html = readHtmlElement(htmlSource);
      if (!html) {
        htmlSource = lines.slice(i, i + 401).join("\n").trimStart();
        html = readHtmlElement(htmlSource);
      }
      if (html) {
        flushProse();
        const firstLine = i + 1;
        const attrsStyle = htmlTextStyle(html.attrs);
        const styles = [...currentStyles(), ...(attrsStyle ? [attrsStyle] : [])];
        const align = attrsStyle?.align ?? (html.tag === "center" ? "center" : currentAlign());
        const text = html.inner.trim();
        let block;
        if (/^h[1-6]$/.test(html.tag)) {
          const level = Number(html.tag[1]);
          const plainText = stripMarkdownToPlainText(text);
          const slug = githubSlug(plainText, state.slugSeen);
          block = { type: "heading", level, text, plainText, slug, line: firstLine, align, styles, softBreaks: true };
          if (depth === 0) {
            const blockIndex = blocks.length;
            state.headings.push({ level, text, plainText, slug, blockIndex, line: firstLine });
            state.anchorToBlock[slug] = blockIndex;
          }
        } else if (html.tag === "table") {
          block = parseHtmlTable(html, parseChildren);
          if (block) block.styles = styles;
        } else if (html.tag === "ul" || html.tag === "ol") {
          block = { type: "list", items: parseHtmlList(html, parseChildren), align, styles };
        } else if (html.tag === "blockquote") {
          block = { type: "blockquote", rawText: text, children: parseChildren(text), styles };
        } else if (html.tag === "pre") {
          const code = htmlElements(text, HTML_CHILD_CODE).next().value;
          const language = code?.attrs.class?.match(/(?:^|\s)language-([\w+-]+)/i)?.[1];
          block = { type: "code", lang: html.attrs.lang ?? code?.attrs.lang ?? language ?? "", meta: "", code: decodeHtmlEntities(code?.inner ?? html.inner).replace(/^\n|\n$/g, "") };
        } else if (html.tag === "figure") {
          const caption = htmlElements(html.inner, HTML_CAPTION_NAMES).next().value;
          const content = caption ? html.inner.slice(0, caption.start) + html.inner.slice(caption.end) : html.inner;
          const media = parseInlineTokens(content, state.refMap).filter((token) => token.type === "image");
          const figureMedia = media.length === 1 ? { ...media[0], align: align ?? media[0].align ?? "center" }
            : { type: "image_row", items: media, align: align ?? "center" };
          block = { type: "figure", media: figureMedia, caption: caption?.inner.trim() ?? "", styles };
        } else if (html.tag === "details") {
          const sum = htmlElements(html.inner, HTML_SUMMARY_NAMES).next().value;
          const heading = sum ? readHtmlElement(sum.inner.trim()) : null;
          const summaryLevel = heading && /^h[1-6]$/.test(heading.tag) ? Number(heading.tag[1]) : null;
          const summary = (summaryLevel ? heading.inner : sum?.inner ?? "").trim();
          const summaryStyles = [sum && htmlTextStyle(sum.attrs), summaryLevel && htmlTextStyle(heading.attrs)].filter(Boolean);
          const body = sum ? html.inner.slice(0, sum.start) + html.inner.slice(sum.end) : html.inner;
          block = {
            type: "details", open: Object.hasOwn(html.attrs, "open"), summary, summaryLevel, summaryStyles,
            children: parseChildren(body), detailId: `det-${state.detailCounter++}`, rawText: body.trim(), styles,
          };
        } else if (html.tag === "dl") {
          const items = [];
          for (const item of htmlElements(html.inner, new Set(["dt", "dd"]))) {
            if (item.tag === "dt") items.push({ term: item.inner.trim(), defs: [] });
            else items.at(-1)?.defs.push(item.inner.trim());
          }
          block = { type: "def_list", items };
        } else if (html.tag !== "p" && hasHtmlBlocks(text)) {
          block = { type: "group", children: parseChildren(text), align, styles };
        } else {
          const proseText = text.split("\n").map((l) => l.replace(/^[ \t]+/, "")).join("\n");
          const segments = splitInlineImagesFromLine(proseText, state.refMap, align);
          block = segments?.length === 1 && ["image", "image_row"].includes(segments[0].type) ? segments[0]
            : { type: "prose", text: proseText, align, styles, softBreaks: true };
        }
        if (block && block.type !== "code") registerFootnotesInText(text, blocks.length);
        if (depth === 0 && html.attrs.id) state.anchorToBlock[html.attrs.id.trim().toLowerCase()] = blocks.length;
        if (block) blocks.push(block);
        const end = htmlSource.slice(0, html.end).split("\n").length - 1;
        const trailing = htmlSource.slice(html.end).split("\n", 1)[0].trim();
        i += end + 1;
        if (trailing) blocks.push(...parseChildren(trailing));
        continue;
      }
    }

    // 8. Multi-line HTML <a>...</a>, <picture>...</picture>, and <img ...> tags
    if ((insideHtml || !isIndentedCodeCandidate(line, proseBuf)) && /<(?:a|picture|img)\b/i.test(cleanLine)) {
      const merged = mergeMultilineHtmlMedia(lines, i);
      if (merged.endIdx > i) {
        cleanLine = merged.line;
        cleanTrim = cleanLine.trim();
        i = merged.endIdx;
      }
    }

    // 9. Standalone empty HTML anchor target (<a id="top"></a> or <a name="section"></a>)
    const emptyAnchorM = /^<a\b((?:"[^"]*"|'[^']*'|[^'">])*)>\s*<\/a>$/i.exec(cleanTrim);
    if (emptyAnchorM) {
      const attrs = htmlAttributes(emptyAnchorM[1]);
      if (depth === 0) {
        if (attrs.id) state.anchorToBlock[attrs.id.trim().toLowerCase()] = blocks.length;
        if (attrs.name) state.anchorToBlock[attrs.name.trim().toLowerCase()] = blocks.length;
      }
      i++;
      continue;
    }

    // HTML <hr> / <hr/>
    if (/^<hr\s*\/?>$/i.test(cleanTrim)) {
      flushProse();
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // 13. Setext Heading (Title\n=== or Subtitle\n---) — check BEFORE horizontal rule!
    const setextM = /^ {0,3}(=+|-+)\s*$/.exec(cleanLine);
    if (setextM && proseBuf.length > 0) {
      const lastProse = proseBuf[proseBuf.length - 1];
      const canBeSetext =
        lastProse &&
        lastProse.trim() !== "" &&
        !/^\s*(?:[-*+]|\d+\.)\s+/.test(lastProse) &&
        !/^\s*>/.test(lastProse) &&
        !/^\s*</.test(lastProse);
      if (canBeSetext) {
        // Pull the contiguous non-empty trailing paragraph lines out of proseBuf
        const headingLines = [];
        while (proseBuf.length > 0 && proseBuf[proseBuf.length - 1].trim() !== "") {
          headingLines.unshift(proseBuf.pop().trim());
        }
        flushProse();
        const level = setextM[1][0] === "=" ? 1 : 2;
        const text = headingLines.join(" ").trim();
        const plainText = stripMarkdownToPlainText(text);
        const slug = githubSlug(plainText, state.slugSeen);
        const idx = blocks.length;
        blocks.push({ type: "heading", level, text, plainText, slug, line: i, align: currentAlign(), styles: currentStyles() });
        if (depth === 0) {
          state.headings.push({ level, text, plainText, slug, blockIndex: idx, line: i });
          state.anchorToBlock[slug] = idx;
        }
        i++;
        continue;
      }
    }

    // 14. Horizontal rule (---, ***, ___, or spaced - - -)
    if ((insideHtml ? /^\s*/ : /^ {0,3}/).test(cleanLine) && /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(cleanLine)) {
      flushProse();
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // 15. ATX Heading (# .. ######)
    const headM = (insideHtml ? /^\s*(#{1,6})(?:\s+(.*?))?\s*#*$/ : /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*$/).exec(cleanLine);
    if (headM && headM[2] && headM[2].trim()) {
      flushProse();
      const level = headM[1].length;
      const text = headM[2].trim();
      const plainText = stripMarkdownToPlainText(text);
      const slug = githubSlug(plainText, state.slugSeen);
      const idx = blocks.length;
      blocks.push({ type: "heading", level, text, plainText, slug, line: i + 1, align: currentAlign(), styles: currentStyles() });
      if (depth === 0) {
        state.headings.push({ level, text, plainText, slug, blockIndex: idx, line: i + 1 });
        state.anchorToBlock[slug] = idx;
      }
      i++;
      continue;
    }

    // 16. GitHub Alert Blockquote (> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION])
    const alertM = (insideHtml ? /^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i : /^ {0,3}>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i).exec(cleanLine);
    if (alertM) {
      flushProse();
      const alertType = alertM[1].toUpperCase();
      const bodyLines = [];
      if (alertM[2].trim()) bodyLines.push(alertM[2].trim());
      i++;
      const quoteContRe = insideHtml ? /^\s*>/ : /^ {0,3}>/;
      const quoteStripRe = insideHtml ? /^\s*>\s?/ : /^ {0,3}>\s?/;
      while (i < lines.length && quoteContRe.test(lines[i])) {
        bodyLines.push(lines[i].replace(quoteStripRe, "").replace(/<!--.*?-->/g, ""));
        i++;
      }
      const rawText = bodyLines.join("\n").trim();
      const children = depth < 4 && rawText ? parseBlocksCore(bodyLines, state, depth + 1) : [];
      const idx = blocks.length;
      registerFootnotesInText(rawText, idx);
      blocks.push({ type: "alert", alertType, children, rawText });
      continue;
    }

    // 17. Standard & Nested Blockquote (> ...)
    if ((insideHtml ? /^\s*>/ : /^ {0,3}>/).test(cleanLine)) {
      flushProse();
      const qLines = [];
      const quoteContRe = insideHtml ? /^\s*>/ : /^ {0,3}>/;
      const quoteStripRe = insideHtml ? /^\s*>\s?/ : /^ {0,3}>\s?/;
      while (i < lines.length && quoteContRe.test(lines[i])) {
        qLines.push(lines[i].replace(quoteStripRe, "").replace(/<!--.*?-->/g, ""));
        i++;
      }
      const rawText = qLines.join("\n").trim();
      const children = depth < 5 && rawText ? parseBlocksCore(qLines, state, depth + 1) : [{ type: "prose", text: rawText, align: null }];
      const idx = blocks.length;
      registerFootnotesInText(rawText, idx);
      blocks.push({ type: "blockquote", depth: depth + 1, children, rawText });
      continue;
    }

    // 18. GFM Pipe Table
    if (i + 1 < lines.length && cleanLine.includes("|") && isTableSeparator(lines[i + 1])) {
      flushProse();
      const headers = splitTableRow(cleanLine);
      const sepCells = splitTableRow(lines[i + 1]);
      const aligns = sepCells.map((c) => {
        const tc = c.trim();
        if (tc.startsWith(":") && tc.endsWith(":")) return "center";
        if (tc.endsWith(":")) return "right";
        return "left";
      });
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        rows.push(splitTableRow(lines[i].replace(/<!--.*?-->/g, "")));
        i++;
      }
      const idx = blocks.length;
      for (const h of headers) registerFootnotesInText(h, idx);
      for (const r of rows) for (const c of r) registerFootnotesInText(c, idx);
      blocks.push({ type: "table", headers, aligns, rows });
      continue;
    }

    // 19. Ordered, unordered and task lists
    if ((insideHtml ? /^\s*\S/ : /^ {0,3}\S/).test(cleanLine) && parseListMarker(cleanLine)) {
      flushProse();
      const { items, nextIndex } = parseListItems(lines, i, depth === 0 ? state.fnDefLines : null);
      for (const item of items) registerFootnotesInText(item.text, blocks.length);
      blocks.push({ type: items.every((item) => item.checked !== null) ? "task_list" : "list", items, align: currentAlign(), styles: currentStyles() });
      i = nextIndex;
      continue;
    }

    // 20. Markdown Definition List (Term \n : Definition)
    if (
      cleanTrim &&
      i + 1 < lines.length &&
      /^ {0,3}:\s+\S/.test(lines[i + 1]) &&
      !/^\s*(?:[-*+]|\d+\.|>)/.test(cleanLine)
    ) {
      flushProse();
      const items = [];
      while (i + 1 < lines.length && lines[i].trim() && /^ {0,3}:\s+\S/.test(lines[i + 1])) {
        const term = lines[i].trim();
        i++;
        const defs = [];
        while (i < lines.length && /^ {0,3}:\s+/.test(lines[i])) {
          defs.push(lines[i].replace(/^ {0,3}:\s+/, "").trim());
          i++;
        }
        items.push({ term, defs });
        while (i < lines.length && lines[i].trim() === "" && i + 2 < lines.length && /^ {0,3}:\s+\S/.test(lines[i + 2])) {
          i++;
        }
      }
      if (items.length) {
        blocks.push({ type: "def_list", items });
        continue;
      }
    }

    // 21. Indented Code Block (4 spaces or tab, not interrupting paragraph or inside HTML containers)
    if (!insideHtml && isIndentedCodeCandidate(line, proseBuf)) {
      flushProse();
      const codeLines = [];
      while (i < lines.length) {
        if (/^(?: {4}|\t)/.test(lines[i])) {
          codeLines.push(lines[i].replace(/^(?: {4}|\t)/, ""));
          i++;
        } else if (lines[i].trim() === "" && i + 1 < lines.length && /^(?: {4}|\t)\S/.test(lines[i + 1])) {
          codeLines.push("");
          i++;
        } else {
          break;
        }
      }
      blocks.push({ type: "code", lang: "", meta: "", code: codeLines.join("\n") });
      continue;
    }

    // 22. Images (standalone, linked, reference-style, <picture>, HTML <img>, or badge rows)
    if (cleanLine.includes("![") || /<(?:img|picture)\b/i.test(cleanLine)) {
      const segs = splitInlineImagesFromLine(cleanLine, state.refMap, currentAlign());
      if (segs) {
        const onlyImages = segs.every((s) => s.type === "image" || s.type === "image_row");
        if (onlyImages) {
          flushProse();
          const unpack = (segments) => segments.flatMap((s) => s.type === "image_row" ? s.items : [s]);
          const items = unpack(segs);
          const boundary = /<\/?(?:div|p|center|section|header|footer|main|article|nav|h[1-6]|table|details|blockquote|br|hr)\b/i;
          const hasWideBlockImage = () => items.some((it) => it.widthPct >= 60);
          while (!boundary.test(cleanLine) && !hasWideBlockImage() && i + 1 < lines.length) {
            const nextRaw = lines[i + 1];
            if (!nextRaw.trim() || (!insideHtml && /^(?: {4}|\t)/.test(nextRaw) && !/^\s*<(?:img|picture|a)\b/i.test(nextRaw))) break;
            if (boundary.test(nextRaw) || (depth === 0 && state.fnDefLines?.has(i + 1))) break;
            const nextMerged = /<(?:a|picture|img)\b/i.test(nextRaw)
              ? mergeMultilineHtmlMedia(lines, i + 1)
              : { line: nextRaw.replace(/<!--.*?-->/g, ""), endIdx: i + 1 };
            if (boundary.test(nextMerged.line)) break;
            const nextSegments = splitInlineImagesFromLine(nextMerged.line, state.refMap, currentAlign());
            if (!nextSegments?.every((s) => s.type === "image" || s.type === "image_row")) break;
            const nextItems = unpack(nextSegments);
            if (nextItems.some((it) => it.widthPct >= 60)) break;
            for (const item of nextItems) items.push(item);
            i = nextMerged.endIdx;
          }
          blocks.push(items.length === 1 ? items[0] : { type: "image_row", items, align: currentAlign(), styles: currentStyles() });
          i++;
          continue;
        }
        // Mixed text and images keep their original inline order and spacing.
      }
    }

    proseBuf.push(cleanLine);
    i++;
  }
  flushProse();

  blocks = pairFloatedImages(blocks, state, depth === 0) ?? blocks;

  // At top level, append GitHub Footnotes section if any referenced footnotes exist
  if (depth === 0 && state.fnAppearance.length > 0) {
    const fnBlockIdx = blocks.length;
    const fnItems = state.fnAppearance.map((id) => {
      const num = state.fnOrder[id];
      const rawText = state.fnDefs.get(id) ?? "";
      const children = rawText ? parseBlocksCore(rawText.split("\n"), state, 1) : [];
      state.anchorToBlock[`fn-${id.toLowerCase()}`] = fnBlockIdx;
      state.anchorToBlock[`user-content-fn-${id.toLowerCase()}`] = fnBlockIdx;
      return {
        id,
        num,
        rawText,
        children,
        backBlockIndices: state.fnBackRefs[id] ?? [],
      };
    });
    blocks.push({ type: "footnotes", items: fnItems });
  }

  return blocks;
}

export function parseMarkdownBlocks(mdText) {
  const lines = String(mdText ?? "").replace(/\r\n/g, "\n").split("\n");
  const refMap = collectRefDefinitions(lines);
  const { defs: fnDefs, defLineIndices: fnDefLines } = collectFootnoteDefinitions(lines);

  const state = {
    refMap,
    fnDefs,
    fnDefLines,
    fnOrder: {},
    fnCounter: 0,
    fnAppearance: [],
    fnBackRefs: {},
    headings: [],
    slugSeen: new Map(),
    anchorToBlock: {},
    detailCounter: 0,
  };

  const blocks = parseBlocksCore(lines, state, 0);
  const refObj = {};
  for (const [k, v] of refMap.entries()) refObj[k] = v;

  return {
    blocks,
    headings: state.headings,
    refMap: refObj,
    footnoteOrder: state.fnOrder,
    anchorToBlock: state.anchorToBlock,
  };
}

// =========================================================================
// Recursive Image Source Discovery & Preview Search Helpers
// =========================================================================

export function collectAllImageSources(blocks, refMap = null) {
  const sources = [];
  const seen = new Set();
  const add = (src) => {
    if (src && !seen.has(src)) {
      seen.add(src);
      sources.push(src);
    }
  };
  const scanImgObj = (img) => {
    if (!img) return;
    add(img.src);
    add(img.darkSrc);
    add(img.lightSrc);
  };
  const scanInlineText = (txt) => {
    if (!txt || (!txt.includes("![") && !/<(?:img|picture)\b/i.test(txt))) return;
    for (const tok of parseInlineTokens(txt, refMap, null)) {
      if (tok.type === "image") scanImgObj(tok);
    }
  };
  const walk = (list) => {
    for (const b of list ?? []) {
      if (b.type === "image") scanImgObj(b);
      else if (b.type === "image_row") {
        for (const it of b.items ?? []) scanImgObj(it);
      } else if (b.type === "figure") {
        walk([b.media]);
        scanInlineText(b.caption);
      } else if (b.type === "float_media") {
        scanImgObj(b.image);
        walk(b.children);
      } else if (b.type === "table" && b.fromHtml) {
        for (const cell of [...b.headerCells, ...b.rowCells.flat()]) {
          if (cell.children) walk(cell.children);
          else scanInlineText(cell.text);
        }
      } else if (b.type === "table") {
        for (const h of b.headers ?? []) scanInlineText(h);
        for (const r of b.rows ?? []) for (const c of r ?? []) scanInlineText(c);
      } else if (b.type === "prose") {
        scanInlineText(b.text);
      } else if (b.type === "heading") {
        scanInlineText(b.text);
      } else if (b.type === "list" || b.type === "task_list") {
        for (const it of b.items ?? []) {
          if (it.children) walk(it.children);
          else scanInlineText(it.text);
        }
      } else if (b.children) {
        if (b.type === "details") scanInlineText(b.summary);
        walk(b.children);
      } else if (b.type === "footnotes") {
        for (const fn of b.items ?? []) walk(fn.children);
      }
    }
  };
  walk(blocks);
  return sources;
}

export function collectAllMermaidBlocks(blocks) {
  const codes = [];
  const seen = new Set();
  const walk = (list) => {
    for (const b of list ?? []) {
      if (b.type === "code" && /^mermaid$/i.test(String(b.lang || "").trim())) {
        const code = String(b.code ?? "");
        if (code.trim() && !seen.has(code)) {
          seen.add(code);
          codes.push(code);
        }
      } else if (b.type === "float_media") {
        walk(b.children);
      } else if (b.type === "table" && b.fromHtml) {
        for (const cell of [...(b.headerCells ?? []), ...(b.rowCells ?? []).flat()]) {
          if (cell.children) walk(cell.children);
        }
      } else if (b.type === "list" || b.type === "task_list") {
        for (const it of b.items ?? []) {
          if (it.children) walk(it.children);
        }
      } else if (b.children) {
        walk(b.children);
      } else if (b.type === "footnotes") {
        for (const fn of b.items ?? []) walk(fn.children);
      }
    }
  };
  walk(blocks);
  return codes;
}

export function blockSearchableText(block) {
  if (!block) return "";
  switch (block.type) {
    case "heading": return block.plainText || block.text || "";
    case "prose": return block.text || "";
    case "code": return `${block.lang || ""}\n${block.code || ""}`;
    case "math": return block.tex || "";
    case "frontmatter": return (block.entries ?? []).map(([k, v]) => `${k}: ${v}`).join("\n");
    case "alert": return `${block.alertType}\n${block.rawText || ""}`;
    case "blockquote": return block.rawText || "";
    case "details": return `${block.summary || ""}\n${block.rawText || ""}`;
    case "figure": return `${blockSearchableText(block.media)} ${block.caption}`;
    case "float_media": return [blockSearchableText(block.image), ...block.children.map(blockSearchableText)].join("\n");
    case "group": return block.children.map(blockSearchableText).join("\n");
    case "table": return [...(block.headers ?? []), ...(block.rows ?? []).flat()].join(" ");
    case "list":
    case "task_list": return (block.items ?? []).map((it) => it.children ? it.children.map(blockSearchableText).join("\n") : it.text).join("\n");
    case "def_list": return (block.items ?? []).map((it) => `${it.term} ${(it.defs ?? []).join(" ")}`).join("\n");
    case "footnotes": return (block.items ?? []).map((it) => it.rawText || "").join("\n");
    case "image": return block.alt || block.title || "";
    case "image_row": return (block.items ?? []).map((it) => it.alt || "").join(" ");
    default: return "";
  }
}

export function findMatchRanges(text, query) {
  const hay = String(text ?? "").toLowerCase();
  const needle = String(query ?? "").trim().toLowerCase();
  if (!needle || !hay) return [];
  const ranges = [];
  let pos = 0;
  while (pos <= hay.length - needle.length && ranges.length < 100) {
    const hit = hay.indexOf(needle, pos);
    if (hit === -1) break;
    ranges.push([hit, hit + needle.length]);
    pos = hit + needle.length;
  }
  return ranges;
}

export function searchMarkdownBlocks(blocks, query) {
  const needle = String(query ?? "").trim().toLowerCase();
  if (!needle) return [];
  const hits = [];
  for (let idx = 0; idx < (blocks?.length ?? 0); idx++) {
    const txt = blockSearchableText(blocks[idx]);
    const ranges = findMatchRanges(txt, needle);
    if (ranges.length > 0) {
      hits.push({ blockIndex: idx, count: ranges.length });
    }
  }
  return hits;
}
