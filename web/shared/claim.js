// A typed claim the way the contract reads it (contracts/outvoted.py: _visible, _no_links, _typed,
// _norm_claim, _claim_key), so the Worker finds a claim that was already checked and the benchmark
// sees which rows would share one check. No imports, so every runtime can load it.
//
// web/test/fixtures/claim-keys.json pins this file to the contract from both sides: the node tests
// (test/worker-mirror.test.mjs) and the contract tests (tests/direct/test_audit.py) read the same table.
// Special characters are built from code points, so this file holds none of them.

const cp = (n) => String.fromCodePoint(n);
const range = (a, b) => (a === b ? cp(a) : `${cp(a)}-${cp(b)}`);

// Python's str.split() whitespace, which is also what \s and \S mean in the contract's patterns.
const PY_SPACE_CLASS =
  [9, 10, 11, 12, 13, 28, 29, 30, 31, 32, 0x85, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000].map(cp).join("") + range(0x2000, 0x200a);
const PY_SPACE = new RegExp(`[${PY_SPACE_CLASS}]+`, "u");
const LINK = new RegExp(`(?:https?://|www\\.)[^${PY_SPACE_CLASS}]+`, "giu");

// IGNORABLE in the contract: default-ignorable code points that are not format characters.
const IGNORABLE = [
  [0xad, 0xad], [0x34f, 0x34f], [0x61c, 0x61c], [0x115f, 0x1160], [0x17b4, 0x17b5], [0x180b, 0x180f], [0x200b, 0x200f],
  [0x202a, 0x202e], [0x2060, 0x206f], [0x3164, 0x3164], [0xfe00, 0xfe0f], [0xfeff, 0xfeff], [0xffa0, 0xffa0], [0xfff0, 0xfff8],
  [0x1bca0, 0x1bca3], [0x1d173, 0x1d17a], [0xe0000, 0xe0fff],
];
const INVISIBLE = new RegExp(`[${IGNORABLE.map(([a, b]) => range(a, b)).join("")}]|\\p{Cf}`, "gu");

export const pyWords = (s) => String(s ?? "").split(PY_SPACE).filter(Boolean);
const collapse = (s) => pyWords(s).join(" ");

// _visible: invisible characters dropped and compatibility forms folded (NFKC), until stable.
export function visible(s) {
  let text = String(s ?? "");
  for (let i = 0; i < 4; i++) {
    const next = text.replace(INVISIBLE, "").normalize("NFKC");
    if (next === text) break;
    text = next;
  }
  return text;
}

// _typed: the claim as it is checked and stored: as a reader sees it, without links, whitespace
// collapsed, at most 400 characters (code points).
export function typedClaim(s) {
  return Array.from(collapse(visible(s).replace(LINK, " "))).slice(0, 400).join("");
}

// Python's str.casefold(), one code point at a time (so a final sigma is not treated specially).
// toLowerCase() is the same for all but these: letters whose folding is their uppercase's lowercase
// (sharp s becomes "ss", final sigma becomes sigma, Greek letters with iota subscript), capital sharp
// s, and Cherokee, which folds to its capitals.
const VIA_UPPER = new RegExp(
  "[" +
    [
      [0xdf, 0xdf], [0x1f0, 0x1f0], [0x345, 0x345], [0x390, 0x390], [0x3b0, 0x3b0], [0x3c2, 0x3c2], [0x1c80, 0x1c88], [0x1e96, 0x1e99],
      [0x1f50, 0x1f50], [0x1f52, 0x1f52], [0x1f54, 0x1f54], [0x1f56, 0x1f56], [0x1f80, 0x1faf], [0x1fb2, 0x1fb4], [0x1fb6, 0x1fb7],
      [0x1fbc, 0x1fbc], [0x1fc2, 0x1fc4], [0x1fc6, 0x1fc7], [0x1fcc, 0x1fcc], [0x1fd2, 0x1fd2], [0x1fd6, 0x1fd7], [0x1fe2, 0x1fe2],
      [0x1fe4, 0x1fe4], [0x1fe6, 0x1fe7], [0x1ff2, 0x1ff4], [0x1ff6, 0x1ff7], [0x1ffc, 0x1ffc],
    ].map(([a, b]) => range(a, b)).join("") +
    "]",
  "u"
);
const CHEROKEE = new RegExp(`[${range(0x13a0, 0x13fd)}${range(0xab70, 0xabbf)}]`, "u");
const CAPITAL_SHARP_S = cp(0x1e9e);
function foldChar(ch) {
  if (ch === CAPITAL_SHARP_S) return "ss";
  if (CHEROKEE.test(ch)) return ch.toUpperCase();
  if (VIA_UPPER.test(ch)) return ch.toUpperCase().toLowerCase();
  return ch.toLowerCase();
}
export const casefold = (s) => Array.from(String(s ?? ""), foldChar).join("");

const TRAILING = new RegExp(`[ .!?;:,${cp(0x2026)}]+$`, "u");

// _norm_claim(_typed(s)): what two typed claims must share to be the same claim. Case, spacing,
// links, invisible characters and the punctuation at the end do not count; everything else does.
export function normClaim(s) {
  return casefold(collapse(visible(typedClaim(s)))).replace(TRAILING, "");
}
