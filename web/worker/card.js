// Share cards, 1200x630. checkCard(item, {domain}), promiseCard(item, {domain}), homeCard() and
// removedCard() return HTML strings; renderPng(html, env, origin) in fonts.js draws them with
// satori (through workers-og). Words, and the brand in the header, come from web/shared/copy.js.
// Cards are English whatever the item says its language is: the product is English only.
//
// Satori rules learned the hard way:
//  - every element with more than one child needs display:flex; whitespace between tags is removed
//    (see html()) so it can never become a stray child;
//  - workers-og hands every element its children as an array, which satori rejects on a <div>
//    that is not display:flex, so text that needs display:block (for line-clamp) is a <p>;
//  - HTML entities are not decoded, so text escapes only <, with a look-alike character (a > in
//    text is read as text, so "->" and ">=" stay as typed);
//  - justify-content:space-between behaves like space-around: use flex-grow spacers;
//  - the extended-Latin font is registered under its own family name, InterExt (fonts.js): English
//    claims still name people and places such as Müller, Dvořák or Łódź;
//  - only inline styles work.
//
// Also learned on the "Front page" redesign (version 8):
//  - only weights 400, 600 and 800 are loaded (fonts.js), so every font-weight is one of those:
//    a 500 or 700 would be drawn with whichever neighbour the renderer picks, and measured wrongly;
//  - boxes are sized border-box; box-sizing:border-box is written anyway so a browser shows the
//    same card when the HTML is pasted into a page;
//  - a ring is a bordered box with no background: it draws as in a browser.
//
// Layout (docs/design-refresh.md, section 9): warm paper on top with the brand, the address and
// the claim, and a band of solid status colour below that holds the verdict word, the vote drawn
// as seats, and the credit. Five pieces of text at most (six on a promise card: one short byline).
//
// Text is fitted with the fonts' real advance widths (tables below), so it never overflows;
// line-clamp and overflow:hidden are only a safety net. Text in a script the fonts do not cover
// (CJK, Arabic, Cyrillic, Greek and others), or with a math or currency sign they lack, gets a
// "read it at" line instead of empty boxes or a misquote.
// Emoji are drawn from twemoji images. Cards never show model names, check cards never show the
// post's author, and promise cards show a handle only once it is verified (BN-17): an unverified
// promise says "Promise", with no handle and no maker address.

import { PRODUCT_NAME, LABELS, SEATS_MAX, label, t, unlabel, votesLost } from "../shared/copy.js";

export { renderPng } from "./fonts.js";
// Kept for code written against the v1 card module.
export { unlabel };
export const LABEL = LABELS.en;

export const CLAIM_MAX = 110; // characters of a claim shown on a check card (BN-07)
export const PROMISE_MAX = 140;
// Part of the image cache key (worker/api.js): bump it whenever a card's look or words change.
// 5: renamed to Outvoted, English only. 6: dates as the pages print them ("9 Nov 2026").
// 7: no note under the claim when the summary only restates it.
// 8: the "Front page" redesign: paper card, a band of status colour, seats for the vote, and far
// less text (no date, vote sentence, summary note, reasoning note or unverified address).
// 9: a quote never ends on a lone word, and the long verdict word's seats sit beside the credit.
// 10: the brand is the stamp wordmark, and the home card says "Check a claim".
// Not bumped for the seats of validators that timed out or failed (a small faint dot each): only
// cards of a panel with such a seat changed, and those get a new cache key on their own (jurySig in
// worker/api.js), so every other cached card stays as it is.
// (The ?v= number on /og-home.png in public/index.html is a separate counter.)
export const CARD_VERSION = "10";

const PAPER = "#f5f2ea";
const INK = "#16140f";
const INK2 = "#47433a";
const MUTED = "#696459";
// The band: its colour, the text on it, the credit on it, and the ring of a "not needed" seat.
const THEME = {
  TRUE: { bg: "#0a6b3c", ink: "#ffffff", soft: "rgba(255,255,255,0.86)", faint: "rgba(255,255,255,0.45)" },
  FALSE: { bg: "#b3261e", ink: "#ffffff", soft: "rgba(255,255,255,0.86)", faint: "rgba(255,255,255,0.45)" },
  MISLEADING: { bg: "#e9a11f", ink: INK, soft: "rgba(22,20,15,0.82)", faint: "rgba(22,20,15,0.42)" },
  UNVERIFIABLE: { bg: "#454c59", ink: "#ffffff", soft: "rgba(255,255,255,0.86)", faint: "rgba(255,255,255,0.45)" },
  OPEN: { bg: INK, ink: PAPER, soft: "rgba(245,242,234,0.82)", faint: "rgba(245,242,234,0.42)" },
};
THEME.KEPT = THEME.TRUE;
THEME.BROKEN = THEME.FALSE;
THEME.UNCLEAR = THEME.UNVERIFIABLE;
const VERDICTS = ["TRUE", "FALSE", "MISLEADING", "UNVERIFIABLE"];
const PROMISE_STATES = ["OPEN", "KEPT", "BROKEN", "UNCLEAR"];
const REMOVED_GREY = "#9ca3af";

// Card-only lines live in T in web/shared/copy.js with the other shared words; {url}, {who} and
// {date} are filled in here.
const ct = (key, vars = {}) => t(key).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");

// ---------------------------------------------------------------- layout constants (px)

const CANVAS_W = 1200;
const CANVAS_H = 630;
const PAD_X = 72;
const W = CANVAS_W - 2 * PAD_X; // content width, 1056
const BAND_H = 224; // the status band; the paper area above it is 406 high
const HOME_BAND_H = 150;
const ADDRESS_MAX = 520; // the address's share of the header row
const CLAIM_SPACING = -0.031; // letter-spacing of the claim, in em
const LABEL_SPACING = -0.035; // and of the verdict word
const LABEL_MAX = 172;
const LABEL_ROOM = 760; // width for the word beside the seats and the credit
const LABEL_MIN_BESIDE = 132; // a word that would be smaller than this there gets the wide layout
const LABEL_WIDE_MAX = 120;
const LABEL_WIDE_ROOM = 1054;
const LABEL_FLOOR = 56; // an unknown status word too long for the band is cut at this size
// Claim sizes and their line heights; the "read it at" line uses 1.2 times its size.
const CLAIM_SIZES = [58, 52, 46, 42];
const CLAIM_LH = { 58: 68, 52: 61, 46: 54, 42: 50 };
const claimLh = (size) => CLAIM_LH[size] ?? Math.ceil(size * 1.2);
const CLAIM_ROOM = 221; // height for the claim on a check card
const PROMISE_ROOM = 185; // and under the byline of a promise card

// ---------------------------------------------------------------- text

// Advance widths in 1/1000 em of ASCII 32-126, read from public/fonts (Inter 400, 600 and 800).
const W400 = [281,288,466,633,642,982,644,300,365,365,501,662,288,460,288,360,631,407,610,618,646,593,620,566,619,620,288,302,662,662,662,511,966,690,654,730,722,601,590,746,743,269,571,672,565,903,753,765,639,765,644,642,646,744,690,985,682,679,629,365,360,365,471,456,323,562,612,571,612,583,370,613,591,242,242,549,242,876,591,600,612,612,376,528,327,591,562,818,546,562,552,426,333,426,662];
const W600 = [252,321,523,644,650,1004,663,326,373,373,540,673,319,465,319,379,660,423,623,636,666,612,640,576,640,640,319,329,673,673,673,543,999,728,659,737,722,605,588,749,746,277,580,703,565,922,759,769,645,773,652,650,660,736,728,1020,720,713,652,373,379,373,481,469,351,574,624,583,624,591,389,625,612,262,262,569,262,900,612,609,624,624,397,549,353,612,587,839,569,588,566,455,359,455,673];
const W800 = [219,358,586,655,660,1029,683,354,382,382,583,686,353,471,353,400,692,441,638,657,688,634,662,588,664,662,353,360,686,686,686,579,1036,770,665,744,723,610,585,752,749,286,590,738,565,943,766,773,652,782,662,660,677,727,770,1059,761,752,679,382,400,382,493,484,382,588,638,595,638,601,410,639,635,283,283,593,283,927,635,619,638,638,420,573,382,635,615,863,594,618,581,486,388,486,686];
// Every other glyph of the fonts, grouped by width in 1/20 em: the widest of the three weights,
// rounded up, so an estimate is never short. Not listed: letters as wide as their ASCII base letter
// (é, ñ, ö, ř, ü: see charEm) and the dotless i (U+0131), as wide as i. test/card.test.mjs checks
// this against the fonts.
const WIDE = {
  0: "\u0300\u0301\u0303\u0304\u0308\u0309\u200B\uFEFF",
  4: "ʾʿ˒˓\u2009",
  5: "ʲˈˌˡᵢ⁄ⱼ",
  6: "łƚǂȷɉɟɨɫɭʴʹ˞ᵗ′",
  7: "¹Ɩǀɩʳʻʼʽːˑ\u0323ᵣᶠ‘’‚",
  8: "¡¦´·ŧſƗƫƭǃɪɺɾɿʇʈʵˊˋˎˏ˚˟˥˦˧˨˩˯˰˱˲˳˴˸ẛẝ",
  9: "¸ľǁȴɍɹɻʃʄ˔˕˖˗ˢ˹˺˻˼ᵃᵉᵏᶜᶻ",
  10: "ª¯°²³ºŀťƒȶʟʰʱʶʸˀˁ˄˅ˆˇˉˠˣˤ˪˫˭˷˽˾ᵇᵈᵍᵒᵖᵘᵛᵤᵥᶿ\u2002–‹›",
  11: "ɬʝʭʺ˜ᴛ„ℓ",
  12: "¢¥§¿ĳĿƑƙƨƶƺƾǉȝȥȼȿɀɁɂɐɔɘɛɜɞɢʀʁʂʆʋʏʐʔʕʖʗʙʚʞʡʢʬ˂˃˝ˬˮ˿ẚ“”•″₹",
  13: "£¨µ¶ðøþđħĸŁŋƀƃƈƌƎƞƥƻƼǝǿȽɆɇɈɋɏɑɒɓɖɗəɠɡɥɦɧɲɳɴɵʌʎʛʜʠʷ˵˶ᴀ†₣₤₫",
  14: "«¬®±»×Þß÷ŦƂƋƍƐƛƧƩƪƮưƲƵƷƸƹƽƿǥǮǯȜȠȢȣȤȾɃɌɣʊʒʓᵐẟỼỽỿ€₮₸₺₿™−Ɀ",
  15: "ƆƇƘƴȻɎɤɮʉʮʯẞ₡₢₱₵",
  16: "¤ÐØďĐŊƅƉƏƓƔƝƟƠƣƦƬƱǤǷǾȡȵȺɄɅɊɝɸʘʧỻỾ₠₦₲₳₴₼₽₾",
  17: "ĦƳǈɚɶʪʫᴍ₭",
  18: "¼½ĲƁƄƤʍʦʨ₥",
  19: "©¾æƊǌǣǽɯɰɱ↑↓",
  20: "œƕƜƢȸȹɷʩỺ\u2014₪",
  21: "ÆŒǋǢǼʤ₧",
  22: "…₩",
  23: "Ƕ",
  24: "Ǉʣ₨",
  25: "ǆǳꟿ",
  27: "ǅǲ",
  28: "Ǌ",
  29: "Ǳ",
  30: "₯",
};
const WIDE_EM = new Map(Object.entries(WIDE).flatMap(([k, s]) => [...s].map((ch) => [ch, Number(k) / 20])));

// Every code point the card fonts (Inter latin + latin-ext, all three weights) have a glyph for,
// read from the fonts' cmap tables.
const RANGES =
  "\\u0020-\\u007E\\u00A0-\\u00AC\\u00AE-\\u0148\\u014A-\\u01C3\\u01C5-\\u0254\\u0256-\\u027B\\u027E-\\u0284" +
  "\\u0286-\\u0290\\u0292-\\u02A4\\u02A6-\\u02CC\\u02CE-\\u02D7\\u02DA\\u02DC-\\u0301\\u0303\\u0304\\u0308\\u0309" +
  "\\u0323\\u1D00\\u1D0D\\u1D1B\\u1D43\\u1D47-\\u1D49\\u1D4D\\u1D4F\\u1D50\\u1D52\\u1D56-\\u1D58\\u1D5B" +
  "\\u1D62-\\u1D65\\u1D9C\\u1DA0\\u1DBB\\u1DBF\\u1E00-\\u1E9B\\u1E9D-\\u1E9F\\u1EF2-\\u1EFF\\u2002\\u2009\\u200B" +
  "\\u2013\\u2014\\u2018-\\u201A\\u201C-\\u201E\\u2020\\u2022\\u2026\\u2032\\u2033\\u2039\\u203A\\u2044" +
  "\\u20A0-\\u20AF\\u20B1-\\u20B5\\u20B8-\\u20BA\\u20BC-\\u20BF\\u2113\\u2122\\u2191\\u2193\\u2212\\u2C7C\\u2C7F" +
  "\\uA7FF\\uFEFF";
const COVERED = new RegExp(`^[${RANGES}]+$`, "u");
// Satori's own emoji test: a grapheme it sends to the emoji image loader.
const EMOJI_ATOM = String.raw`\p{Emoji}(?:\p{EMod}|[\u{E0020}-\u{E007E}]+\u{E007F}|\uFE0F?\u20E3?)`;
const EMOJI = new RegExp(String.raw`^(?:\p{RI}{2}|(?![#*\d](?!\uFE0F?\u20E3))${EMOJI_ATOM}(?:\u200D${EMOJI_ATOM})*)$`, "u");
const SCRIPT = /[\p{L}\p{N}\p{M}]/u;
// Common symbols the fonts lack, swapped for ones they have. Other missing symbols are dropped,
// except those that change what a text says when left out (MEANS).
const SYMBOLS = {
  "→": "->", "⟶": "->", "⇒": "=>", "←": "<-", "⟵": "<-", "⇐": "<=", "≥": ">=", "≤": "<=", "≠": "!=",
  "≈": "~", "∼": "~", "‐": "-", "‑": "-", "‒": "-", "―": "-", "★": "*", "☆": "*", "✓": "✔", "✗": "×",
  "✘": "×", "◦": "·", "∙": "·", "‧": "·", "№": "No.",
  "⋅": "·", "∗": "*", "∕": "/", "∶": ":", "⇔": "<=>", "℃": "°C", "℉": "°F", "‽": "?!",
};
// Missing symbols that carry meaning (math, currency, per mille): a text holding one gets the
// label-only layout, because leaving the symbol out would misquote it ("√2" is not "2").
const MEANS = /[\p{Sm}\p{Sc}\u2030\u2031]/u;
// Invisible selectors of text or emoji style: dropped wherever no emoji keeps them.
const SELECTOR = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u;

const segmenter = typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
const graphemes = (s) => (segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : Array.from(s));

// The image library reads text nodes without decoding HTML entities, so the one character that
// could open a tag is swapped for a look-alike.
const esc = (s) => String(s ?? "").replace(/</g, "‹");

// Text ready for a card: normalized, with emoji kept (drawn as images) and symbols the fonts lack
// swapped or dropped. covered is false when it holds letters or digits of a script the fonts lack,
// or a meaningful symbol they lack (MEANS).
export function prepare(raw) {
  // A text-style selector would hide an emoji from the renderer, and the combining dot above
  // (U+0307) that lowercasing a dotted capital I (U+0130) leaves on an i is already part of the
  // letter.
  const s = String(raw ?? "").normalize("NFC").replace(/\uFE0E/g, "").replace(/([ij])\u0307/g, "$1").replace(/\s+/gu, " ").trim();
  const out = [];
  let covered = true;
  for (const g of graphemes(s)) {
    if (COVERED.test(g) || EMOJI.test(g)) {
      out.push(g);
      continue;
    }
    for (const ch of g) {
      if (COVERED.test(ch)) out.push(ch);
      else if (SYMBOLS[ch]) out.push(SYMBOLS[ch]);
      else if (SELECTOR.test(ch)) continue;
      else if (SCRIPT.test(ch) || MEANS.test(ch)) covered = false;
    }
  }
  return { text: out.join("").replace(/ {2,}/g, " ").trim(), covered };
}

// At most n UTF-16 units including the ellipsis, never splitting a character or an emoji, and
// ending at a word boundary when one is near.
export function clip(s, n) {
  s = String(s ?? "");
  if (s.length <= n) return s;
  let out = "";
  for (const g of graphemes(s)) {
    if (out.length + g.length > n - 1) break;
    out += g;
  }
  const space = out.lastIndexOf(" ");
  if (space >= n - 20) out = out.slice(0, space);
  return out.replace(/[\s,;:.\-–]+$/u, "") + "…";
}

// Width of one character in em at the weight of a table (W400, W600 or W800).
export function charEm(ch, table = W600) {
  const c = ch.codePointAt(0);
  if (c >= 32 && c <= 126) return table[c - 32] / 1000;
  if (ch === "\u00A0") return table[0] / 1000;
  if (c === 0x131) return table[105 - 32] / 1000; // the dotless i (U+0131) is as wide as i
  const wide = WIDE_EM.get(ch);
  if (wide !== undefined) return wide;
  const base = ch.normalize("NFD").codePointAt(0);
  if (base >= 32 && base <= 126) return table[base - 32] / 1000;
  return 1; // not in the fonts: prepare() drops such characters, and emoji are measured in em()
}
export const WIDTHS = { 400: W400, 600: W600, 800: W800 };

// Width of a string in em.
function em(s, table = W600) {
  let w = 0;
  for (const g of graphemes(s)) w += EMOJI.test(g) && !COVERED.test(g) ? 1.2 : [...g].reduce((a, ch) => a + charEm(ch, table), 0);
  return w;
}

// Lines a text takes at a font size in a box width, breaking at spaces (and inside a word that is
// wider than the box, as word-break:break-word does). spacing is the letter-spacing in em (zero or
// negative): it is counted for letters only, so an emoji image is never assumed narrower.
function lines(text, size, width, table = W600, spacing = 0) {
  const box = width * 0.98;
  const space = (charEm(" ", table) + spacing) * size;
  const wordPx = (word) => (em(word, table) + (spacing ? spacing * graphemes(word).filter((g) => COVERED.test(g)).length : 0)) * size;
  let n = 1;
  let x = 0;
  for (const word of String(text).split(" ")) {
    if (!word) continue;
    const w = wordPx(word);
    if (x > 0 && x + space + w <= box) {
      x += space + w;
      continue;
    }
    if (x > 0) n++;
    n += Math.max(0, Math.ceil(w / box) - 1);
    x = w > box ? w % box : w;
  }
  return n;
}

// Words on the last line of a text laid out as lines() does (0 for a word broken across lines).
function lastLineWords(text, size, width, table = W600, spacing = 0) {
  const box = width * 0.98;
  const space = (charEm(" ", table) + spacing) * size;
  let x = 0;
  let words = 0;
  for (const word of String(text).split(" ")) {
    if (!word) continue;
    const w = (em(word, table) + (spacing ? spacing * graphemes(word).filter((g) => COVERED.test(g)).length : 0)) * size;
    if (w > box) return 0;
    if (x > 0 && x + space + w <= box) {
      x += space + w;
      words++;
    } else {
      x = w;
      words = 1;
    }
  }
  return words;
}

// The width to set a quote in so its last line is not one lone word: the widest box, a little
// narrower than the card's, that keeps the number of lines and ends with two words or more. The
// full width when there is no such box, or nothing to mend.
function mendWidow(text, size, n, spacing) {
  // The renderer breaks lines with the exact box, the estimate with 98% of it: a narrower box is
  // used only when both agree on the number of lines and on a last line of two words or more.
  const both = (w, ok) => ok(w) && ok(w / 0.98);
  const orphan = (w) => lastLineWords(text, size, w, W600, spacing) === 1;
  if (n < 2 || !(orphan(W) || orphan(W / 0.98))) return W;
  for (let w = W - 16; w >= W * 0.6; w -= 16) {
    if (!both(w, (x) => lines(text, size, x, W600, spacing) === n)) break;
    if (both(w, (x) => lastLineWords(text, size, x, W600, spacing) > 1)) return w;
  }
  return W;
}

// The largest k in 1..n for which ok(k) holds (1 when none does). ok must be monotonic, as "this
// many words fit" is: bisection keeps a very long text cheap to fit.
function largest(n, ok) {
  let lo = 1;
  let hi = n;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ok(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// Cut a text (shown as before + text + after) until it fits in maxLines, ending with an ellipsis:
// whole words first, then characters when even the first word is too long.
function cut(text, size, width, maxLines, { before = "", after = "", table = W600, spacing = 0 } = {}) {
  const fits = (s) => lines(before + s + after, size, width, table, spacing) <= maxLines;
  if (fits(text)) return text;
  const words = text.split(" ");
  const k = largest(words.length, (n) => fits(words.slice(0, n).join(" ") + "…"));
  const gs = graphemes(words.slice(0, k).join(" "));
  const g = largest(gs.length, (n) => fits(gs.slice(0, n).join("") + "…"));
  return gs.slice(0, g).join("").replace(/[\s,;:.\-–]+$/u, "") + "…";
}

// The largest size at which a text fits maxLines and the height; else the smallest size, cut.
// lh(size) is the line height in whole pixels: the renderer rounds line boxes to whole pixels, so
// every text block sets its line-height in px and the layout adds up exactly.
function fit(text, sizes, { width = W, maxLines = 3, height = Infinity, lh = claimLh, before = "", after = "", table = W600, spacing = 0 } = {}) {
  for (const size of sizes) {
    const n = lines(before + text + after, size, width, table, spacing);
    if (n <= maxLines && n * lh(size) <= height) return { size, lines: n, text };
  }
  const size = sizes[sizes.length - 1];
  const n = Math.max(1, Math.min(maxLines, Math.floor(height / lh(size))));
  const short = cut(text, size, width, n, { before, after, table, spacing });
  return { size, lines: Math.min(n, lines(before + short + after, size, width, table, spacing)), text: short };
}

// Width of a verdict word in em at weight 800, with its letter-spacing.
const labelEm = (text) => Math.max(em(text, W800) + LABEL_SPACING * graphemes(text).length, 0.1);

// The verdict word: as large as fits beside the seats and the credit. A word that would be small
// there (Not enough evidence) runs across the whole band instead, on one line.
function labelFit(text) {
  const beside = Math.min(LABEL_MAX, Math.floor(LABEL_ROOM / labelEm(text)));
  if (beside >= LABEL_MIN_BESIDE) return { wide: false, size: beside, text };
  let size = Math.min(LABEL_WIDE_MAX, Math.floor(LABEL_WIDE_ROOM / labelEm(text)));
  if (size >= LABEL_FLOOR) return { wide: true, size, text };
  // An unknown status word too long for the band even at the smallest size: cut it.
  size = LABEL_FLOOR;
  const gs = graphemes(text);
  const k = largest(gs.length, (n) => labelEm(gs.slice(0, n).join("") + "…") * size <= LABEL_WIDE_ROOM);
  return { wide: true, size, text: gs.slice(0, k).join("").trimEnd() + "…" };
}

// ---------------------------------------------------------------- small helpers

const host = (domain) => String(domain ?? "").trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/\/+$/, "");

// "9 Nov 2026": day, month, year, as the pages print dates (web/src/copy.js fmtDate and
// web/worker/ssr.js fmtDate), in UTC.
function day(value) {
  if (!value) return "";
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

const html = (s) => s.replace(/>\s+</g, "><").trim();

// A whole count from a jury field: 0 for anything that is not a positive number.
const count = (n) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);

// ---------------------------------------------------------------- parts

// The brand: the site's wordmark, a boxed and slightly tilted stamp (docs/design-refresh.md,
// "Stamp"): the name in spaced capitals inside an ink border. The capitals are made by
// text-transform, so the card's text still holds PRODUCT_NAME as written.
const BRAND_SIZE = 26;
const BRAND_SPACING = 2.6; // px between letters
const BRAND_NAME = PRODUCT_NAME.toUpperCase();
const BRAND_W = Math.ceil(em(BRAND_NAME, W800) * BRAND_SIZE + BRAND_SPACING * graphemes(BRAND_NAME).length) + 2 * 3 + 14 + 11; // letters, border, padding
const BRAND =
  `<div style="display:flex;box-sizing:border-box;flex-shrink:0;align-items:center;height:46px;padding:0 11px 0 14px;border:3px solid ${INK};border-radius:6px;font-size:${BRAND_SIZE}px;font-weight:800;line-height:${BRAND_SIZE}px;letter-spacing:${BRAND_SPACING}px;text-transform:uppercase;transform:rotate(-2deg);">${esc(PRODUCT_NAME)}</div>`;

// The header row and the rule under it: the brand, then one short muted text at the right (the
// item's address, or the credit on the home card). The right text steps down in size when long,
// and is left out when it cannot fit on its line.
function header(right) {
  const room = Math.min(ADDRESS_MAX, W - BRAND_W - 40);
  const size = right ? [24, 22, 20].find((s) => em(right) * s <= room) : 0;
  return `
    <div style="display:flex;align-items:center;flex-shrink:0;height:40px;">
      ${BRAND}
      <div style="display:flex;flex-grow:1;"></div>
      ${size ? `<div style="display:flex;flex-shrink:0;font-size:${size}px;font-weight:400;line-height:${Math.ceil(size * 1.25)}px;color:${MUTED};">${esc(right)}</div>` : ""}
    </div>
    <div style="display:flex;flex-shrink:0;height:3px;margin-top:26px;background:${INK};"></div>`;
}

// The one short line above a promise ("@handle promised · due 9 Dec 2026").
const bylineBlock = (text) =>
  `<div style="display:flex;flex-shrink:0;margin-top:32px;font-size:26px;font-weight:600;line-height:32px;color:${MUTED};">${esc(text)}</div>`;

// The quoted claim or promise; or, when the fonts cannot draw it, the "read it at" line.
function claimBlock({ quote, fallback, room, top }) {
  const f = quote
    ? fit(quote, CLAIM_SIZES, { maxLines: 3, height: room, before: "“", after: "”", spacing: CLAIM_SPACING })
    : fit(fallback, [44, 40, 36], { maxLines: 2, height: room, spacing: CLAIM_SPACING });
  const shown = quote ? `“${f.text}”` : f.text;
  const width = quote ? mendWidow(shown, f.size, f.lines, CLAIM_SPACING) : W;
  return `<p style="display:block;flex-shrink:0;${width < W ? `width:${width}px;` : ""}margin:${top}px 0 0 0;font-size:${f.size}px;font-weight:600;line-height:${claimLh(f.size)}px;letter-spacing:${(CLAIM_SPACING * f.size).toFixed(1)}px;${quote ? "" : `color:${INK2};`}word-break:break-word;line-clamp:${f.lines} '…';">${esc(shown)}</p>`;
}

// The vote, drawn: one circle per validator. Filled for agreed, a ring for disagreed, a small
// faint dot for one that timed out or failed (asked, but gave no vote), a faint ring for not
// needed. Every seat of the panel is there, so a validator that timed out is never left out.
// Nothing without a jury, or for a panel too large to draw.
function seats(th, jury) {
  if (!jury || !Number.isFinite(jury.agreed)) return "";
  const lost = votesLost(jury);
  const [yes, no, out, idle] = [count(jury.agreed), count(jury.disagreed), lost.timed_out + lost.failed, count(jury.not_needed)];
  const total = yes + no + out + idle;
  if (!total || total > SEATS_MAX) return "";
  const kinds = [...Array(yes).fill("yes"), ...Array(no).fill("no"), ...Array(out).fill("out"), ...Array(idle).fill("idle")];
  const seat = (kind) =>
    kind === "out"
      ? `<div style="display:flex;box-sizing:border-box;flex-shrink:0;align-items:center;justify-content:center;width:28px;height:28px;margin-left:10px;"><div style="display:flex;flex-shrink:0;width:10px;height:10px;border-radius:5px;background:${th.faint};"></div></div>`
      : `<div style="display:flex;box-sizing:border-box;flex-shrink:0;width:28px;height:28px;border-radius:14px;margin-left:10px;${
      kind === "yes" ? `background:${th.ink};` : `border:4px solid ${kind === "no" ? th.ink : th.faint};`
    }"></div>`;
  return `<div style="display:flex;flex-shrink:0;margin-left:-10px;">${kinds.map(seat).join("")}</div>`;
}

// The band of status colour: the verdict word, the seats and the credit.
function band(th, word, jury) {
  const l = labelFit(word);
  const dots = seats(th, jury);
  const credit = `<div style="display:flex;flex-shrink:0;font-size:24px;font-weight:600;line-height:30px;color:${th.soft};">${esc(t("powered_by"))}</div>`;
  const spacing = (LABEL_SPACING * l.size).toFixed(1);
  if (!l.wide) {
    return `
  <div style="display:flex;box-sizing:border-box;align-items:flex-end;flex-shrink:0;width:${CANVAS_W}px;height:${BAND_H}px;padding:0 ${PAD_X}px 44px 66px;background:${th.bg};color:${th.ink};">
    <div style="display:flex;flex-shrink:0;font-size:${l.size}px;font-weight:800;line-height:${Math.round(l.size * 0.93)}px;letter-spacing:${spacing}px;">${esc(l.text)}</div>
    <div style="display:flex;flex-grow:1;"></div>
    <div style="display:flex;flex-direction:column;align-items:flex-end;flex-shrink:0;">
      ${dots ? `${dots}<div style="display:flex;flex-shrink:0;height:18px;"></div>` : ""}
      ${credit}
    </div>
  </div>`;
  }
  return `
  <div style="display:flex;box-sizing:border-box;flex-direction:column;justify-content:flex-end;flex-shrink:0;width:${CANVAS_W}px;height:${BAND_H}px;padding:0 ${PAD_X}px 34px 68px;background:${th.bg};color:${th.ink};">
    <div style="display:flex;align-items:center;flex-shrink:0;height:30px;padding-left:4px;">
      <div style="display:flex;flex-grow:1;"></div>
      ${dots ? `${dots}<div style="display:flex;flex-shrink:0;width:24px;"></div>` : ""}
      ${credit}
    </div>
    <div style="display:flex;flex-shrink:0;margin-top:20px;font-size:${l.size}px;font-weight:800;line-height:${l.size}px;letter-spacing:${spacing}px;">${esc(l.text)}</div>
  </div>`;
}

// Paper on top (clipped at the band, as a safety net), the band below.
const card = (top, bottom) => html(`
<div style="display:flex;flex-direction:column;width:${CANVAS_W}px;height:${CANVAS_H}px;background:${PAPER};color:${INK};font-family:Inter, InterExt;">
  <div style="display:flex;box-sizing:border-box;flex-direction:column;flex-grow:1;flex-shrink:1;min-height:0;width:${CANVAS_W}px;padding:52px ${PAD_X}px 0 ${PAD_X}px;overflow:hidden;">
    ${top}
  </div>
  ${bottom}
</div>`);

// ---------------------------------------------------------------- cards

export function checkCard(item, { domain } = {}) {
  const c = item || {};
  const status = VERDICTS.includes(c.verdict) ? c.verdict : "UNVERIFIABLE";
  const url = `${host(domain)}/v/${c.id ?? ""}`;
  const claim = prepare(c.claim);
  const ok = claim.covered && claim.text;
  return card(
    header(url) + claimBlock({ quote: ok ? clip(claim.text, CLAIM_MAX) : "", fallback: ct("read_claim", { url }), room: CLAIM_ROOM, top: 40 }),
    band(THEME[status], label(c.verdict || status), c.jury), // an unknown verdict keeps its own word on a grey band
  );
}

export function promiseCard(item, { domain } = {}) {
  const p = item || {};
  const status = PROMISE_STATES.includes(p.status) ? p.status : "OPEN";
  const open = status === "OPEN";
  const url = `${host(domain)}/p/${p.id ?? ""}`;
  const text = prepare(p.text);
  const ok = text.covered && text.text;
  // Never an unverified handle (BN-17), and no maker address: the plain word "Promise" instead.
  const handle = String(p.handle ?? "").replace(/^@/, "");
  const who = handle && p.handle_verified === true && /^\w{1,15}$/.test(handle) ? ct("card_promised", { who: `@${handle}` }) : t("card_promise");
  const date = open ? day(p.deadline) : "";
  return card(
    header(url) +
      bylineBlock(date ? `${who} · ${ct("card_due", { date })}` : who) +
      claimBlock({ quote: ok ? clip(text.text, PROMISE_MAX) : "", fallback: ct("read_promise", { url }), room: PROMISE_ROOM, top: 12 }),
    band(THEME[status], label(status), open ? null : p.jury),
  );
}

// The homepage's link preview (rendered once into public/og-home.png): the brand, the credit, what
// the site does, and the four answers as blocks of their colours.
export function homeCard() {
  const title = t("mode");
  const size = Math.min(136, Math.floor(W / labelEm(title)));
  const sub = fit(t("home_sub"), [34, 32, 30], { maxLines: 2, table: W400, lh: (s) => s + 10 });
  const block = (status, i) => {
    const th = THEME[status];
    return `<div style="display:flex;box-sizing:border-box;align-items:flex-end;flex-shrink:0;width:${i ? 288 : 336}px;height:${HOME_BAND_H}px;padding:0 16px 26px ${i ? 28 : PAD_X}px;background:${th.bg};color:${th.ink};font-size:34px;font-weight:800;line-height:36px;letter-spacing:-1px;">${esc(label(status))}</div>`;
  };
  return card(
    header(t("powered_by")) + `
    <div style="display:flex;flex-shrink:0;margin-top:34px;margin-left:-6px;font-size:${size}px;font-weight:800;line-height:${Math.round(size * 0.956)}px;letter-spacing:${(-0.04 * size).toFixed(1)}px;">${esc(title)}</div>
    <p style="display:block;flex-shrink:0;margin:24px 0 0 0;font-size:${sub.size}px;font-weight:400;line-height:${sub.size + 10}px;color:${INK2};line-clamp:${sub.lines} '…';">${esc(sub.text)}</p>`,
    `<div style="display:flex;flex-shrink:0;width:${CANVAS_W}px;height:${HOME_BAND_H}px;">${VERDICTS.map(block).join("")}</div>`,
  );
}

// A hidden item's image: plain neutral grey, no brand and no text (BN-10).
export function removedCard() {
  return `<div style="display:flex;width:${CANVAS_W}px;height:${CANVAS_H}px;background:${REMOVED_GREY};"></div>`;
}
