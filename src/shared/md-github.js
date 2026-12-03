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
// Mermaid Diagram Parser (flowchart / sequence / state / pie / class / er)
// =========================================================================

function parseMermaidNodeExpr(rawToken) {
  const tok = String(rawToken ?? "").trim();
  if (!tok) return null;
  // Match id + shape bracket: A[Label], A(Label), A([Label]), A{Label}, A[(Label)], A((Label)), A>Label]
  const patterns = [
    [/^([A-Za-z0-9_.-]+)\s*\(\[([\s\S]+?)\]\)$/, "stadium"],
    [/^([A-Za-z0-9_.-]+)\s*\[\(([\s\S]+?)\)\]$/, "cylinder"],
    [/^([A-Za-z0-9_.-]+)\s*\(\(([\s\S]+?)\)\)$/, "circle"],
    [/^([A-Za-z0-9_.-]+)\s*\[\[([\s\S]+?)\]\]$/, "subroutine"],
    [/^([A-Za-z0-9_.-]+)\s*\{\{([\s\S]+?)\}\}$/, "hexagon"],
    [/^([A-Za-z0-9_.-]+)\s*\[([\s\S]+?)\]$/, "rect"],
    [/^([A-Za-z0-9_.-]+)\s*\(([\s\S]+?)\)$/, "round"],
    [/^([A-Za-z0-9_.-]+)\s*\{([\s\S]+?)\}$/, "diamond"],
    [/^([A-Za-z0-9_.-]+)\s*>([\s\S]+?)\]$/, "flag"],
  ];
  for (const [re, shape] of patterns) {
    const m = re.exec(tok);
    if (m) {
      const label = m[2].trim().replace(/^"(.*)"$/, "$1").replace(/<br\s*\/?>/gi, " / ");
      return { id: m[1], label: decodeHtmlEntities(label), shape };
    }
  }
  if (/^[A-Za-z0-9_.-]+$/.test(tok)) {
    return { id: tok, label: tok, shape: "rect" };
  }
  return null;
}

export function parseMermaidDiagram(code) {
  const lines = String(code ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("%%"));
  if (!lines.length) return null;

  const first = lines[0];

  // 1. Pie chart
  if (/^pie\b/i.test(first)) {
    let title = first.replace(/^pie\s*(?:showData\s*)?(?:title\s*)?/i, "").trim();
    const items = [];
    for (let i = 1; i < lines.length; i++) {
      const tm = /^title\s+(.+)$/i.exec(lines[i]);
      if (tm) { title = tm[1].trim(); continue; }
      const sm = /^"([^"]+)"\s*:\s*([\d.]+)$/.exec(lines[i]);
      if (sm) items.push({ label: sm[1], value: parseFloat(sm[2]) });
    }
    if (!items.length) return null;
    const total = items.reduce((acc, it) => acc + it.value, 0) || 1;
    return {
      kind: "pie",
      title,
      total,
      items: items.map((it) => ({ ...it, pct: (it.value / total) * 100 })),
    };
  }

  // 2. Sequence Diagram
  if (/^sequenceDiagram\b/i.test(first)) {
    const participants = [];
    const seen = new Set();
    const ensurePart = (id, label = null) => {
      const cleanId = id.trim();
      if (!cleanId) return;
      if (!seen.has(cleanId)) {
        seen.add(cleanId);
        participants.push({ id: cleanId, label: label ? label.trim() : cleanId });
      } else if (label) {
        const found = participants.find((p) => p.id === cleanId);
        if (found) found.label = label.trim();
      }
    };
    const steps = [];
    for (let i = 1; i < lines.length; i++) {
      const ln = lines[i];
      const pm = /^(?:participant|actor)\s+([^\s]+)(?:\s+as\s+(.+))?$/i.exec(ln);
      if (pm) { ensurePart(pm[1], pm[2] || pm[1]); continue; }
      const nm = /^Note\s+(?:over|left of|right of)\s+([^:]+):\s*(.+)$/i.exec(ln);
      if (nm) { steps.push({ type: "note", target: nm[1].trim(), text: nm[2].trim() }); continue; }
      const gm = /^(?:alt|else|opt|loop|par|and|critical|rect)\b(.*)$/i.exec(ln);
      if (gm) { steps.push({ type: "group", label: ln }); continue; }
      if (/^end$/i.test(ln)) continue;
      const mm = /^([^\s:-]+)\s*(-->>|->>|-->|->|--x|-x|--\)|-\))\s*[+-]?([^\s:]+)\s*:\s*(.*)$/.exec(ln);
      if (mm) {
        ensurePart(mm[1]);
        ensurePart(mm[3]);
        steps.push({
          type: "msg",
          from: mm[1].trim(),
          to: mm[3].trim(),
          dashed: mm[2].startsWith("--"),
          label: mm[4].trim(),
        });
      }
    }
    if (!participants.length && !steps.length) return null;
    return { kind: "sequence", participants, steps };
  }

  // 3. State Diagram
  if (/^stateDiagram(?:-v2)?\b/i.test(first)) {
    const states = new Map();
    const edges = [];
    const ensureState = (id, label = null) => {
      const key = id === "[*]" ? "[*]" : id.trim();
      if (!states.has(key)) states.set(key, { id: key, label: label || (key === "[*]" ? "●" : key), shape: key === "[*]" ? "circle" : "round" });
      else if (label) states.get(key).label = label;
    };
    for (let i = 1; i < lines.length; i++) {
      const ln = lines[i];
      if (/^(?:direction|note|state\s+\S+\s*\{|\})/i.test(ln)) continue;
      const sm = /^state\s+"([^"]+)"\s+as\s+(\S+)$/i.exec(ln);
      if (sm) { ensureState(sm[2], sm[1]); continue; }
      const em = /^(\[\*\]|[A-Za-z0-9_.-]+)\s*-->\s*(\[\*\]|[A-Za-z0-9_.-]+)(?:\s*:\s*(.+))?$/.exec(ln);
      if (em) {
        ensureState(em[1]);
        ensureState(em[2]);
        edges.push({ from: em[1], to: em[2], label: (em[3] || "").trim(), style: "solid" });
        continue;
      }
      const dm = /^([A-Za-z0-9_.-]+)\s*:\s*(.+)$/.exec(ln);
      if (dm) ensureState(dm[1], `${dm[1]}: ${dm[2].trim()}`);
    }
    if (!edges.length && !states.size) return null;
    return { kind: "flowchart", direction: "TD", nodes: [...states.values()], edges, subgraphs: [], isState: true };
  }

  // 4. Flowchart / Graph
  const fm = /^(?:flowchart|graph)\s+(TD|TB|BT|LR|RL)\b/i.exec(first);
  if (fm) {
    const direction = fm[1].toUpperCase();
    const nodes = new Map();
    const edges = [];
    const subgraphs = [];
    let currentSubgraph = null;

    const registerNode = (parsed) => {
      if (!parsed) return null;
      const existing = nodes.get(parsed.id);
      if (!existing) {
        nodes.set(parsed.id, { ...parsed, subgraph: currentSubgraph });
      } else {
        if (parsed.label !== parsed.id) existing.label = parsed.label;
        if (parsed.shape !== "rect") existing.shape = parsed.shape;
        if (currentSubgraph && !existing.subgraph) existing.subgraph = currentSubgraph;
      }
      return parsed.id;
    };

    for (let i = 1; i < lines.length; i++) {
      const rawLine = lines[i].replace(/;$/, "").trim();
      if (!rawLine) continue;
      if (/^(?:classDef|class|style|linkStyle|click|direction)\b/i.test(rawLine)) continue;
      const sgm = /^subgraph\s+(?:([A-Za-z0-9_.-]+)\s*)?(?:\[([^\]]+)\]|"([^"]+)"|(.+))?$/i.exec(rawLine);
      if (sgm) {
        const title = (sgm[2] || sgm[3] || sgm[4] || sgm[1] || "Group").trim();
        currentSubgraph = title;
        if (!subgraphs.includes(title)) subgraphs.push(title);
        continue;
      }
      if (/^end$/i.test(rawLine)) { currentSubgraph = null; continue; }

      // Parse chained arrows on a single line: A[Start] --> B{Check} -->|Yes| C[Done]
      const arrowRe = /\s*(--+>|-\.+->|==+>|---+|\.-+\.|===+|--\s+([^->|]+?)\s+-->|-\.\s+([^->|]+?)\s+\.->)\s*(?:\|([^|]*)\|)?\s*/g;
      const parts = [];
      const conns = [];
      let lastIdx = 0;
      let am;
      while ((am = arrowRe.exec(rawLine)) !== null) {
        parts.push(rawLine.slice(lastIdx, am.index).trim());
        const rawArrow = am[1];
        const label = (am[4] ?? am[2] ?? am[3] ?? "").trim();
        const style = rawArrow.includes(".") ? "dashed" : rawArrow.includes("=") ? "thick" : "solid";
        conns.push({ label, style });
        lastIdx = am.index + am[0].length;
      }
      if (conns.length > 0) {
        parts.push(rawLine.slice(lastIdx).trim());
        for (let pi = 0; pi < conns.length; pi++) {
          const leftGroup = parts[pi].split("&").map((s) => s.trim()).filter(Boolean);
          const rightGroup = parts[pi + 1].split("&").map((s) => s.trim()).filter(Boolean);
          const leftIds = leftGroup.map((t) => registerNode(parseMermaidNodeExpr(t))).filter(Boolean);
          const rightIds = rightGroup.map((t) => registerNode(parseMermaidNodeExpr(t))).filter(Boolean);
          for (const lid of leftIds) {
            for (const rid of rightIds) {
              edges.push({ from: lid, to: rid, label: conns[pi].label, style: conns[pi].style });
            }
          }
        }
      } else {
        const solo = parseMermaidNodeExpr(rawLine);
        if (solo) registerNode(solo);
      }
    }
    if (!nodes.size) return null;
    return { kind: "flowchart", direction, nodes: [...nodes.values()], edges, subgraphs };
  }

  // 5. Class Diagram
  if (/^classDiagram\b/i.test(first)) {
    const classes = new Map();
    const relations = [];
    let activeClass = null;
    const ensureClass = (name) => {
      if (!classes.has(name)) classes.set(name, { name, members: [] });
      return classes.get(name);
    };
    for (let i = 1; i < lines.length; i++) {
      const ln = lines[i];
      if (activeClass) {
        if (ln === "}") { activeClass = null; continue; }
        activeClass.members.push(ln);
        continue;
      }
      const cm = /^class\s+([A-Za-z0-9_]+)\s*\{?$/.exec(ln);
      if (cm) {
        const c = ensureClass(cm[1]);
        if (ln.endsWith("{")) activeClass = c;
        continue;
      }
      const rm = /^([A-Za-z0-9_]+)\s*(<\|--|--\|>|\*--|--\*|o--|--o|<--|-->|\.\.\|>|<\|\.\.|\.\.>|<\.\.|--|\.\.)\s*([A-Za-z0-9_]+)(?:\s*:\s*(.+))?$/.exec(ln);
      if (rm) {
        ensureClass(rm[1]);
        ensureClass(rm[3]);
        relations.push({ from: rm[1], arrow: rm[2], to: rm[3], label: (rm[4] || "").trim() });
        continue;
      }
      const memM = /^([A-Za-z0-9_]+)\s*:\s*(.+)$/.exec(ln);
      if (memM) ensureClass(memM[1]).members.push(memM[2].trim());
    }
    if (!classes.size) return null;
    return { kind: "class", classes: [...classes.values()], relations };
  }

  return null;
}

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
    tokens = tokenizeShellCode(s);
    pushCache(CODE_HIGHLIGHT_CACHE, cacheKey, tokens);
    return tokens;
  }

  // HTML / XML / SVG
  if (/^(?:html|xml|svg|vue|svelte|jsx|tsx)$/.test(normLang) && s.includes("<")) {
    tokens = tokenizeHtmlCode(s);
    pushCache(CODE_HIGHLIGHT_CACHE, cacheKey, tokens);
    return tokens;
  }

  tokens = tokenizeGeneralCode(s, /^(?:py|python|rb|ruby|r|dockerfile|makefile|yaml|yml|toml)$/i.test(normLang));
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

function parseImgTagAttrs(tag) {
  const srcM = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(tag);
  const rawSrc = srcM?.[1] ?? srcM?.[2] ?? srcM?.[3] ?? "";
  if (!rawSrc) return null;
  const altM = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
  const titleM = /\btitle\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
  const wM = /\bwidth\s*=\s*(?:"(\d+)(?:px|%)?"|'(\d+)(?:px|%)?'|(\d+))/i.exec(tag);
  const hM = /\bheight\s*=\s*(?:"(\d+)(?:px|%)?"|'(\d+)(?:px|%)?'|(\d+))/i.exec(tag);
  const alignM = /\balign\s*=\s*(?:"(left|center|right)"|'(left|center|right)'|(left|center|right))/i.exec(tag);
  const widthHint = Number(wM?.[1] ?? wM?.[2] ?? wM?.[3] ?? 0) || null;
  const heightHint = Number(hM?.[1] ?? hM?.[2] ?? hM?.[3] ?? 0) || null;
  const { src, themeMode } = extractThemeModeFromUrl(decodeHtmlEntities(rawSrc.trim()));
  return {
    type: "image",
    alt: decodeHtmlEntities(altM?.[1] ?? altM?.[2] ?? ""),
    src,
    themeMode,
    title: decodeHtmlEntities(titleM?.[1] ?? titleM?.[2] ?? ""),
    href: null,
    widthHint,
    heightHint,
    align: (alignM?.[1] ?? alignM?.[2] ?? alignM?.[3] ?? "").toLowerCase() || null,
  };
}

function parsePictureTag(html) {
  const imgM = /<img\b[^>]*>/i.exec(html);
  if (!imgM) return null;
  const img = parseImgTagAttrs(imgM[0]);
  if (!img) return null;
  const srcRe = /<source\b[^>]*>/gi;
  let sm;
  while ((sm = srcRe.exec(html)) !== null) {
    const tag = sm[0];
    const mediaM = /\bmedia\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(tag);
    const srcsetM = /\bsrcset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(tag);
    const media = (mediaM?.[1] ?? mediaM?.[2] ?? "").toLowerCase();
    const srcsetRaw = (srcsetM?.[1] ?? srcsetM?.[2] ?? srcsetM?.[3] ?? "").trim();
    const firstUrl = srcsetRaw.split(",")[0].trim().split(/\s+/)[0];
    if (!firstUrl) continue;
    if (media.includes("prefers-color-scheme: dark") || media.includes("prefers-color-scheme:dark")) {
      img.darkSrc = decodeHtmlEntities(firstUrl);
    } else if (media.includes("prefers-color-scheme: light") || media.includes("prefers-color-scheme:light")) {
      img.lightSrc = decodeHtmlEntities(firstUrl);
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

function parseHtmlTable(html) {
  const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  const cellRe = /<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let headers = [];
  let aligns = [];
  const rows = [];
  let trM;
  while ((trM = trRe.exec(html)) !== null) {
    const rowHtml = trM[1];
    const rowCells = [];
    const rowAligns = [];
    let isHeaderRow = false;
    let thCount = 0;
    let totalCells = 0;
    cellRe.lastIndex = 0;
    let cm;
    while ((cm = cellRe.exec(rowHtml)) !== null) {
      totalCells++;
      if (cm[1].toLowerCase() === "th") thCount++;
      const attrs = cm[2] || "";
      const alignM = /\balign\s*=\s*(?:"(left|center|right)"|'(left|center|right)'|(left|center|right))/i.exec(attrs);
      const cellAlign = (alignM?.[1] ?? alignM?.[2] ?? alignM?.[3] ?? "left").toLowerCase();
      const inner = cm[3].replace(/\r?\n\s*/g, " ").trim();
      rowCells.push(inner);
      rowAligns.push(cellAlign);
    }
    if (!totalCells) continue;
    isHeaderRow = thCount > 0 && thCount === totalCells && headers.length === 0 && rows.length === 0;
    if (isHeaderRow) {
      headers = rowCells;
      aligns = rowAligns;
    } else {
      if (!aligns.length) aligns = rowAligns;
      rows.push(rowCells);
    }
  }
  if (!headers.length && !rows.length) return null;
  const colCount = Math.max(headers.length, ...rows.map((r) => r.length));
  while (aligns.length < colCount) aligns.push("left");
  return { type: "table", headers, aligns, rows, fromHtml: true };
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
  // 6) HTML <picture>...</picture> (optionally inside <a>)
  // 7) HTML <a href="..."><img ...></a>
  // 8) HTML <img ...>
  const re =
    /\[!\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))(?:\s+"([^"]*)")?\)\]\((?:<([^>]+)>|([^)\s]+))\)|\[!\[([^\]]*)\]\[([^\]]*)\]\]\[([^\]]*)\]|\[!\[([^\]]*)\]\[([^\]]*)\]\]\((?:<([^>]+)>|([^)\s]+))\)|!\[([^\]]*)\]\((?:<([^>]+)>|([^)\s]+))(?:\s+"([^"]*)")?\)|!\[([^\]]*)\]\[([^\]]*)\]|<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>\s*(<picture\b[\s\S]*?<\/picture>)\s*<\/a>|<picture\b[\s\S]*?<\/picture>|<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>\s*(<img\b[^>]*>)\s*<\/a>|<img\b[^>]*>/gi;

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

    let img = null;
    if (m[2] !== undefined || m[3] !== undefined) {
      const { src, themeMode } = extractThemeModeFromUrl((m[2] || m[3]).trim());
      img = { type: "image", alt: m[1] || "", src, themeMode, title: m[4] || "", href: (m[5] || m[6] || "").trim() };
    } else if (m[7] !== undefined) {
      const imgDef = refMap.get((m[8] || m[7]).trim().toLowerCase());
      const linkDef = refMap.get((m[9] || m[7]).trim().toLowerCase());
      if (imgDef) {
        const { src, themeMode } = extractThemeModeFromUrl(imgDef.url);
        img = { type: "image", alt: m[7] || "", src, themeMode, title: imgDef.title || "", href: linkDef?.url || null };
      }
    } else if (m[10] !== undefined) {
      const imgDef = refMap.get((m[11] || m[10]).trim().toLowerCase());
      if (imgDef) {
        const { src, themeMode } = extractThemeModeFromUrl(imgDef.url);
        img = { type: "image", alt: m[10] || "", src, themeMode, title: imgDef.title || "", href: (m[12] || m[13] || "").trim() };
      }
    } else if (m[15] !== undefined || m[16] !== undefined) {
      const { src, themeMode } = extractThemeModeFromUrl((m[15] || m[16]).trim());
      img = { type: "image", alt: m[14] || "", src, themeMode, title: m[17] || "", href: null };
    } else if (m[18] !== undefined) {
      const imgDef = refMap.get((m[19] || m[18]).trim().toLowerCase());
      if (imgDef) {
        const { src, themeMode } = extractThemeModeFromUrl(imgDef.url);
        img = { type: "image", alt: m[18] || "", src, themeMode, title: imgDef.title || "", href: null };
      }
    } else if (m[22] !== undefined) {
      img = parsePictureTag(m[22]);
      if (img) img.href = (m[20] || m[21] || "").trim();
    } else if (/^<picture\b/i.test(m[0])) {
      img = parsePictureTag(m[0]);
    } else if (m[25] !== undefined) {
      img = parseImgTagAttrs(m[25]);
      if (img) img.href = (m[23] || m[24] || "").trim();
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

export function resolveReferenceLinks(text, refMap) {
  if (!text || !text.includes("[")) return String(text ?? "");
  const hasRefs = refMap instanceof Map ? refMap.size > 0 : refMap && Object.keys(refMap).length > 0;
  if (!hasRefs) return String(text);

  return transformOutsideCodeSpans(String(text), (seg) => {
    // Full reference link [label][ref] and collapsed [label][]
    let out = seg.replace(/(?<!!)\[([^\]]+)\]\[([^\]]*)\]/g, (m, label, refId) => {
      const def = lookupRef(refMap, refId || label);
      if (!def) return m;
      return `[${label}](${def.url})`;
    });
    // Shortcut reference link [label] not followed by (, [, or :
    out = out.replace(/(?<!!)\[([^\[\]\n^][^\[\]\n]*)\](?!\s*[\(\[:])/g, (m, label) => {
      const def = lookupRef(refMap, label);
      if (!def) return m;
      return `[${label}](${def.url})`;
    });
    return out;
  });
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
export function parseInlineTokens(text, refMap = null, footnoteOrder = null) {
  const raw = resolveReferenceLinks(String(text ?? ""), refMap);
  const tokens = [];
  const pushText = (txt) => {
    if (!txt) return;
    const clean = replaceGitHubEmoji(decodeHtmlEntities(txt));
    if (!clean) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.type === "text") prev.text += clean;
    else tokens.push({ type: "text", text: clean });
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

    // Hard newline / line break
    if (ch === "\n") {
      tokens.push({ type: "br" });
      i++;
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
      // <br> / <br/>
      const brM = /^<br\s*\/?>/i.exec(rest);
      if (brM) { tokens.push({ type: "br" }); i += brM[0].length; continue; }

      // <kbd>...</kbd>
      const kbdM = /^<kbd\b[^>]*>([\s\S]*?)<\/kbd>/i.exec(rest);
      if (kbdM) {
        tokens.push({ type: "kbd", text: decodeHtmlEntities(kbdM[1].replace(/<[^>]+>/g, "").trim()) });
        i += kbdM[0].length;
        continue;
      }

      // <sup>...</sup> and <sub>...</sub>
      const supM = /^<(sup|sub)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(rest);
      if (supM) {
        const kind = supM[1].toLowerCase();
        const inner = supM[2];
        // Check if inner contains a link <a href="..."> or [text](url)
        const aInM = /^<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>$/i.exec(inner.trim());
        const mdLinkM = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(inner.trim());
        if (aInM) {
          tokens.push({ type: kind, text: decodeHtmlEntities(aInM[3].replace(/<[^>]+>/g, "")), href: aInM[1] || aInM[2] });
        } else if (mdLinkM) {
          tokens.push({ type: kind, text: decodeHtmlEntities(mdLinkM[1]), href: mdLinkM[2] });
        } else {
          tokens.push({ type: kind, text: replaceGitHubEmoji(decodeHtmlEntities(inner.replace(/<[^>]+>/g, ""))) });
        }
        i += supM[0].length;
        continue;
      }

      // <mark>...</mark>
      const markM = /^<mark\b[^>]*>([\s\S]*?)<\/mark>/i.exec(rest);
      if (markM) {
        tokens.push({ type: "mark", text: replaceGitHubEmoji(decodeHtmlEntities(markM[1].replace(/<[^>]+>/g, ""))) });
        i += markM[0].length;
        continue;
      }

      // <ins> / <u>
      const insM = /^<(?:ins|u)\b[^>]*>([\s\S]*?)<\/(?:ins|u)>/i.exec(rest);
      if (insM) {
        tokens.push({ type: "underline", text: replaceGitHubEmoji(decodeHtmlEntities(insM[1].replace(/<[^>]+>/g, ""))) });
        i += insM[0].length;
        continue;
      }

      // <del> / <s> / <strike>
      const delM = /^<(?:del|s|strike)\b[^>]*>([\s\S]*?)<\/(?:del|s|strike)>/i.exec(rest);
      if (delM) {
        tokens.push({ type: "strike", text: replaceGitHubEmoji(decodeHtmlEntities(delM[1].replace(/<[^>]+>/g, ""))) });
        i += delM[0].length;
        continue;
      }

      // <strong> / <b>
      const bM = /^<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/i.exec(rest);
      if (bM) {
        tokens.push({ type: "bold", text: replaceGitHubEmoji(decodeHtmlEntities(bM[1].replace(/<[^>]+>/g, ""))) });
        i += bM[0].length;
        continue;
      }

      // <em> / <i>
      const emM = /^<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/i.exec(rest);
      if (emM) {
        tokens.push({ type: "italic", text: replaceGitHubEmoji(decodeHtmlEntities(emM[1].replace(/<[^>]+>/g, ""))) });
        i += emM[0].length;
        continue;
      }

      // <code>...</code>
      const codeM = /^<code\b[^>]*>([\s\S]*?)<\/code>/i.exec(rest);
      if (codeM) {
        const txt = decodeHtmlEntities(codeM[1]);
        const chipHex = parseCssColorChip(txt);
        if (chipHex) tokens.push({ type: "color_code", text: txt, color: chipHex });
        else tokens.push({ type: "code", text: txt });
        i += codeM[0].length;
        continue;
      }

      // <picture>...</picture>
      const picM = /^<picture\b[\s\S]*?<\/picture>/i.exec(rest);
      if (picM) {
        const img = parsePictureTag(picM[0]);
        if (img) { tokens.push(img); i += picM[0].length; continue; }
      }

      // <a href="..."><img ...></a> or <a href="...">text</a>
      const aM = /^<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/i.exec(rest);
      if (aM) {
        const href = decodeHtmlEntities((aM[1] || aM[2] || "").trim());
        const inner = aM[3].trim();
        const innerImg = /^<img\b[^>]*>$/i.exec(inner);
        const innerPic = /^<picture\b[\s\S]*?<\/picture>$/i.exec(inner);
        if (innerPic) {
          const img = parsePictureTag(innerPic[0]);
          if (img) { img.href = href; tokens.push(img); i += aM[0].length; continue; }
        }
        if (innerImg) {
          const img = parseImgTagAttrs(innerImg[0]);
          if (img) { img.href = href; tokens.push(img); i += aM[0].length; continue; }
        }
        const label = replaceGitHubEmoji(decodeHtmlEntities(inner.replace(/<[^>]+>/g, "").trim())) || href;
        tokens.push({ type: "link", text: label, href });
        i += aM[0].length;
        continue;
      }

      // <img ...>
      const imgM = /^<img\b[^>]*>/i.exec(rest);
      if (imgM) {
        const img = parseImgTagAttrs(imgM[0]);
        if (img) { tokens.push(img); i += imgM[0].length; continue; }
      }

      // Autolink <https://...> or <user@host>
      const autoM = /^<((?:https?:\/\/|mailto:)[^>]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})>/.exec(rest);
      if (autoM) {
        const target = autoM[1];
        const href = target.includes("@") && !target.startsWith("mailto:") ? `mailto:${target}` : target;
        tokens.push({ type: "link", text: target, href });
        i += autoM[0].length;
        continue;
      }

      // Strip other benign inline wrapper open/close tags (span, font, small, abbr, p, div, center)
      const wrapM = /^<\/?(?:span|font|small|big|abbr|p|div|center)\b[^>]*>/i.exec(rest);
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

    // Markdown link: [label](url "title")
    if (ch === "[") {
      const lkM = /^\[([^\]]+)\]\((?:<([^>]+)>|([^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'))?\)/.exec(raw.slice(i));
      if (lkM) {
        const label = replaceGitHubEmoji(decodeHtmlEntities(lkM[1].replace(/(\*\*|__|~~|\*|_)/g, "")));
        const href = (lkM[2] || lkM[3] || "").trim();
        tokens.push({ type: "link", text: label, href });
        i += lkM[0].length;
        continue;
      }
    }

    // Bold+Italic ***...*** or ___...___
    if ((raw.startsWith("***", i) || raw.startsWith("___", i)) && raw[i + 3] && !/\s/.test(raw[i + 3])) {
      const mark = raw.slice(i, i + 3);
      const end = raw.indexOf(mark, i + 3);
      if (end !== -1) {
        tokens.push({ type: "bold_italic", text: replaceGitHubEmoji(decodeHtmlEntities(raw.slice(i + 3, end))) });
        i = end + 3;
        continue;
      }
    }

    // Bold **...** or __...__
    if ((raw.startsWith("**", i) || raw.startsWith("__", i)) && raw[i + 2] && !/\s/.test(raw[i + 2])) {
      const mark = raw.slice(i, i + 2);
      const end = raw.indexOf(mark, i + 2);
      if (end !== -1) {
        const inner = raw.slice(i + 2, end);
        // Check if bold wraps a link
        const innerLink = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(inner.trim());
        if (innerLink) {
          tokens.push({ type: "link", text: replaceGitHubEmoji(decodeHtmlEntities(innerLink[1])), href: innerLink[2], bold: true });
        } else {
          tokens.push({ type: "bold", text: replaceGitHubEmoji(decodeHtmlEntities(inner)) });
        }
        i = end + 2;
        continue;
      }
    }

    // Strikethrough ~~...~~
    if (raw.startsWith("~~", i) && raw[i + 2] && !/\s/.test(raw[i + 2])) {
      const end = raw.indexOf("~~", i + 2);
      if (end !== -1) {
        tokens.push({ type: "strike", text: replaceGitHubEmoji(decodeHtmlEntities(raw.slice(i + 2, end))) });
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
        tokens.push({ type: "italic", text: replaceGitHubEmoji(decodeHtmlEntities(raw.slice(i + 1, end))) });
        i = end + 1;
        continue;
      }
    }

    // Bare GFM autolink https://... or http://...
    if ((raw.startsWith("https://", i) || raw.startsWith("http://", i)) && (i === 0 || /[\s(\[]/.test(raw[i - 1]))) {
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

function isTaskListLine(line) {
  return /^(\s*)(?:[-*+]|\d+\.)\s+\[([ xX])\]\s+(.*)$/.exec(line);
}

function isIndentedCodeCandidate(line, proseBuf) {
  // CommonMark: indented code block (4+ spaces or tab) cannot interrupt a paragraph
  if (proseBuf.length > 0 && proseBuf.some((l) => l.trim() !== "")) return false;
  return /^(?: {4}|\t)\S/.test(line);
}

function parseBlocksCore(lines, state, depth = 0) {
  const blocks = [];
  let proseBuf = [];
  const alignStack = [];
  const currentAlign = () => (alignStack.length ? alignStack[alignStack.length - 1] : null);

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
    const text = proseBuf.join("\n").replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, "");
    if (text) {
      const idx = blocks.length;
      registerFootnotesInText(text, idx);
      blocks.push({ type: "prose", text, align: currentAlign() });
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

    // 1. Fenced code block (``` or ~~~), including ```math / ```latex / ```tex / ```mermaid / ```diff
    const fenceM = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceM) {
      flushProse();
      const fenceChar = fenceM[1][0];
      const fenceLen = fenceM[1].length;
      const info = fenceM[2].trim();
      const lang = info.split(/\s+/)[0] || "";
      const codeLines = [];
      i++;
      const endRe = new RegExp(`^ {0,3}${fenceChar}{${fenceLen},}\\s*$`);
      while (i < lines.length) {
        if (endRe.test(lines[i])) { i++; break; }
        codeLines.push(lines[i]);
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

    // 5. Collapsible <details> ... </details>
    if (depth < 4 && /^<details\b[^>]*>/i.test(cleanTrim)) {
      flushProse();
      const openAttr = /\bopen\b/i.test(cleanTrim);
      const innerLines = [];
      let detDepth = 1;
      const afterOpen = cleanTrim.replace(/^<details\b[^>]*>/i, "");
      if (afterOpen) {
        const closeInline = /<\/details>/i.exec(afterOpen);
        if (closeInline) {
          innerLines.push(afterOpen.slice(0, closeInline.index));
          detDepth = 0;
        } else {
          innerLines.push(afterOpen);
        }
      }
      i++;
      let guard = 0;
      while (i < lines.length && detDepth > 0 && guard < 400) {
        guard++;
        const cur = lines[i];
        const opens = (cur.match(/<details\b[^>]*>/gi) || []).length;
        const closes = (cur.match(/<\/details>/gi) || []).length;
        detDepth += opens - closes;
        if (detDepth <= 0) {
          const beforeClose = cur.replace(/<\/details>[\s\S]*$/i, "");
          if (beforeClose.trim()) innerLines.push(beforeClose);
          i++;
          break;
        }
        innerLines.push(cur);
        i++;
      }
      let joined = innerLines.join("\n");
      let summary = "";
      const sumM = /<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(joined);
      if (sumM) {
        summary = sumM[1].replace(/\r?\n/g, " ").trim();
        joined = (joined.slice(0, sumM.index) + "\n" + joined.slice(sumM.index + sumM[0].length)).trim();
      }
      const children = joined ? parseBlocksCore(joined.split("\n"), state, depth + 1) : [];
      const detailId = `det-${state.detailCounter++}`;
      blocks.push({ type: "details", open: openAttr, summary, children, detailId, rawText: `${summary}\n${joined}` });
      continue;
    }

    // 6. HTML <table> ... </table>
    if (/^<table\b/i.test(cleanTrim)) {
      flushProse();
      const tblLines = [cleanLine];
      let tblDepth = (cleanLine.match(/<table\b/gi) || []).length - (cleanLine.match(/<\/table>/gi) || []).length;
      i++;
      let guard = 0;
      while (i < lines.length && tblDepth > 0 && guard < 400) {
        guard++;
        const cur = lines[i];
        tblLines.push(cur);
        tblDepth += (cur.match(/<table\b/gi) || []).length - (cur.match(/<\/table>/gi) || []).length;
        i++;
      }
      const parsedTbl = parseHtmlTable(tblLines.join("\n"));
      if (parsedTbl) {
        const idx = blocks.length;
        for (const h of parsedTbl.headers) registerFootnotesInText(h, idx);
        for (const r of parsedTbl.rows) for (const c of r) registerFootnotesInText(c, idx);
        blocks.push(parsedTbl);
        continue;
      }
    }

    // 7. HTML <dl> ... </dl> definition list
    if (/^<dl\b/i.test(cleanTrim)) {
      flushProse();
      const dlLines = [cleanLine];
      let dlDepth = (cleanLine.match(/<dl\b/gi) || []).length - (cleanLine.match(/<\/dl>/gi) || []).length;
      i++;
      let guard = 0;
      while (i < lines.length && dlDepth > 0 && guard < 200) {
        guard++;
        const cur = lines[i];
        dlLines.push(cur);
        dlDepth += (cur.match(/<dl\b/gi) || []).length - (cur.match(/<\/dl>/gi) || []).length;
        i++;
      }
      const dlHtml = dlLines.join("\n");
      const items = [];
      const tokRe = /<(dt|dd)\b[^>]*>([\s\S]*?)<\/\1>/gi;
      let tm;
      while ((tm = tokRe.exec(dlHtml)) !== null) {
        const tag = tm[1].toLowerCase();
        const txt = tm[2].replace(/\r?\n\s*/g, " ").trim();
        if (tag === "dt") items.push({ term: txt, defs: [] });
        else if (items.length > 0) items[items.length - 1].defs.push(txt);
      }
      if (items.length) {
        blocks.push({ type: "def_list", items });
        continue;
      }
    }

    // 8. Multi-line HTML <picture> ... </picture>
    if (/<picture\b/i.test(cleanLine) && !/<\/picture>/i.test(cleanLine)) {
      let merged = cleanLine;
      let j = i + 1;
      while (j < lines.length && j < i + 16 && !/<\/picture>/i.test(merged)) {
        merged += " " + lines[j].trim();
        j++;
      }
      if (/<\/picture>/i.test(merged)) {
        cleanLine = merged;
        cleanTrim = cleanLine.trim();
        i = j - 1;
      }
    }

    // 9. Multi-line HTML <img ...> tag
    if (/<img\b(?![^>]*>)/i.test(cleanLine)) {
      let merged = cleanLine;
      let j = i + 1;
      while (j < lines.length && j < i + 12 && !merged.includes(">")) {
        merged += " " + lines[j].trim();
        j++;
      }
      if (merged.includes(">")) {
        cleanLine = merged;
        cleanTrim = cleanLine.trim();
        i = j - 1;
      }
    }

    // 10. HTML alignment wrapper open/close lines (<div align="center">, <p align="center">, <center>, </div>, </p>, </center>)
    const openAlignM = /^<(div|p|center)\b([^>]*)>$/i.exec(cleanTrim);
    if (openAlignM) {
      flushProse();
      const tag = openAlignM[1].toLowerCase();
      const attrs = openAlignM[2] || "";
      const am = /\balign\s*=\s*(?:"(left|center|right)"|'(left|center|right)'|(left|center|right))/i.exec(attrs);
      const nextAlign = tag === "center" ? "center" : (am?.[1] ?? am?.[2] ?? am?.[3] ?? "").toLowerCase() || currentAlign();
      alignStack.push(nextAlign);
      i++;
      continue;
    }
    if (/^<\/(?:div|p|center)>$/i.test(cleanTrim)) {
      flushProse();
      if (alignStack.length > 0) alignStack.pop();
      i++;
      continue;
    }

    // Single-line aligned paragraph/div: <p align="center">content</p> or <div align="center">content</div>
    const inlineAlignM = /^<(div|p|center)\b([^>]*)>([\s\S]+?)<\/\1>$/i.exec(cleanTrim);
    if (inlineAlignM) {
      const tag = inlineAlignM[1].toLowerCase();
      const attrs = inlineAlignM[2] || "";
      const am = /\balign\s*=\s*(?:"(left|center|right)"|'(left|center|right)'|(left|center|right))/i.exec(attrs);
      const boxAlign = tag === "center" ? "center" : (am?.[1] ?? am?.[2] ?? am?.[3] ?? "").toLowerCase() || currentAlign();
      const inner = inlineAlignM[3].trim();
      flushProse();
      if (inner.includes("![") || /<(?:img|picture)\b/i.test(inner)) {
        const segs = splitInlineImagesFromLine(inner, state.refMap, boxAlign);
        if (segs) {
          for (const s of segs) {
            if (s.type === "prose_line") {
              const idx = blocks.length;
              registerFootnotesInText(s.text, idx);
              blocks.push({ type: "prose", text: s.text, align: boxAlign });
            } else {
              blocks.push(s);
            }
          }
          i++;
          continue;
        }
      }
      const idx = blocks.length;
      registerFootnotesInText(inner, idx);
      blocks.push({ type: "prose", text: inner, align: boxAlign });
      i++;
      continue;
    }

    // 11. HTML Heading <h1..h6>...</h1..h6>
    const htmlHeadM = /^<h([1-6])\b([^>]*)>([\s\S]*?)<\/h\1>$/i.exec(cleanTrim);
    if (htmlHeadM) {
      flushProse();
      const level = Number(htmlHeadM[1]);
      const attrs = htmlHeadM[2] || "";
      const am = /\balign\s*=\s*(?:"(left|center|right)"|'(left|center|right)'|(left|center|right))/i.exec(attrs);
      const hAlign = (am?.[1] ?? am?.[2] ?? am?.[3] ?? "").toLowerCase() || currentAlign();
      const text = htmlHeadM[3].trim();
      const plainText = stripMarkdownToPlainText(text);
      const slug = githubSlug(plainText, state.slugSeen);
      const idx = blocks.length;
      blocks.push({ type: "heading", level, text, plainText, slug, line: i + 1, align: hAlign });
      if (depth === 0) {
        state.headings.push({ level, text, plainText, slug, blockIndex: idx, line: i + 1 });
        state.anchorToBlock[slug] = idx;
      }
      i++;
      continue;
    }

    // 12. HTML <hr> / <hr/>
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
        blocks.push({ type: "heading", level, text, plainText, slug, line: i, align: currentAlign() });
        if (depth === 0) {
          state.headings.push({ level, text, plainText, slug, blockIndex: idx, line: i });
          state.anchorToBlock[slug] = idx;
        }
        i++;
        continue;
      }
    }

    // 14. Horizontal rule (---, ***, ___, or spaced - - -)
    if (/^ {0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(cleanLine)) {
      flushProse();
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // 15. ATX Heading (# .. ######)
    const headM = /^ {0,3}(#{1,6})(?:\s+(.*?))?\s*#*$/.exec(cleanLine);
    if (headM && headM[2] && headM[2].trim()) {
      flushProse();
      const level = headM[1].length;
      const text = headM[2].trim();
      const plainText = stripMarkdownToPlainText(text);
      const slug = githubSlug(plainText, state.slugSeen);
      const idx = blocks.length;
      blocks.push({ type: "heading", level, text, plainText, slug, line: i + 1, align: currentAlign() });
      if (depth === 0) {
        state.headings.push({ level, text, plainText, slug, blockIndex: idx, line: i + 1 });
        state.anchorToBlock[slug] = idx;
      }
      i++;
      continue;
    }

    // 16. GitHub Alert Blockquote (> [!NOTE|TIP|IMPORTANT|WARNING|CAUTION])
    const alertM = /^ {0,3}>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(cleanLine);
    if (alertM) {
      flushProse();
      const alertType = alertM[1].toUpperCase();
      const bodyLines = [];
      if (alertM[2].trim()) bodyLines.push(alertM[2].trim());
      i++;
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
        bodyLines.push(lines[i].replace(/^ {0,3}>\s?/, "").replace(/<!--.*?-->/g, ""));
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
    if (/^ {0,3}>/.test(cleanLine)) {
      flushProse();
      const qLines = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
        qLines.push(lines[i].replace(/^ {0,3}>\s?/, "").replace(/<!--.*?-->/g, ""));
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

    // 19. GFM Task List (- [ ] / - [x] with nesting)
    if (isTaskListLine(cleanLine)) {
      flushProse();
      const items = [];
      while (i < lines.length) {
        const tm = isTaskListLine(lines[i].replace(/<!--.*?-->/g, ""));
        if (!tm) break;
        const indent = Math.floor(tm[1].replace(/\t/g, "  ").length / 2);
        const checked = tm[2].toLowerCase() === "x";
        const itemText = tm[3].trim();
        const idx = blocks.length;
        registerFootnotesInText(itemText, idx);
        items.push({ checked, indent, text: itemText, line: i + 1 });
        i++;
      }
      blocks.push({ type: "task_list", items });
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

    // 21. Indented Code Block (4 spaces or tab, not interrupting paragraph)
    if (isIndentedCodeCandidate(line, proseBuf)) {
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
          for (const s of segs) blocks.push(s);
          i++;
          continue;
        }
        // Mixed prose + images on one line: keep together as a rich prose line when it looks like inline badges/icons,
        // otherwise split out large standalone images cleanly.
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
      } else if (b.type === "table") {
        for (const h of b.headers ?? []) scanInlineText(h);
        for (const r of b.rows ?? []) for (const c of r ?? []) scanInlineText(c);
      } else if (b.type === "prose") {
        scanInlineText(b.text);
      } else if (b.type === "heading") {
        scanInlineText(b.text);
      } else if (b.type === "task_list") {
        for (const it of b.items ?? []) scanInlineText(it.text);
      } else if (b.type === "alert" || b.type === "blockquote" || b.type === "details") {
        walk(b.children);
      } else if (b.type === "footnotes") {
        for (const fn of b.items ?? []) walk(fn.children);
      }
    }
  };
  walk(blocks);
  return sources;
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
    case "table": return [...(block.headers ?? []), ...(block.rows ?? []).flat()].join(" ");
    case "task_list": return (block.items ?? []).map((it) => it.text).join("\n");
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
