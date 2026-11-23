// BN-15 and BN-05: the UI dictionary, English formatting, and what the site must never say.
// The site is English only and its name is PRODUCT_NAME from web/shared/copy.js: no other
// language, no language choice, and no old product name anywhere a visitor can see it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { join, extname, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  UI, EXAMPLES, LABELS, T, msg, L, fmtDate, fmtNumber, fmtPercent, fmtDuration, countdown, daysLeft, deadlinePassed, PRODUCT_NAME,
} from "../src/copy.js";

const WEB = fileURLToPath(new URL("..", import.meta.url));

test("one English dictionary with the whole interface, and no empty string", () => {
  const keys = Object.keys(UI);
  assert.ok(keys.length > 150, `expected the whole interface, got ${keys.length} keys`);
  assert.ok(!("en" in UI), "one flat set of strings, not one per language");
  for (const k of keys) assert.ok(typeof UI[k] === "string" && UI[k].trim(), `empty string ${k}`);
  // The old language choice: its button, its label and the stats split by language.
  const choice = keys.filter((k) => /^lang\.|^stats\.langs?\b/.test(k));
  assert.deepEqual(choice, [], "keys that belonged to the language choice");
});

// The rule behind the copy: typed claims must be in English (check_claim refuses others with
// not_english), posts work in any language, and promises are asked for in English. The home
// placeholder no longer carries the ask; the hint under the box does.
test("where people type, the hint asks for English; a refused claim is explained plainly", () => {
  assert.equal(msg("home.placeholder"), "Paste an X post link, or type any claim");
  assert.match(msg("home.input_hint"), /or a claim in one English sentence/);
  assert.equal(msg("pf.text_hint"), "Something about yourself that a public page can prove. Please write it in English.");
  assert.equal(msg("err.not_english.title"), "Not in English");
  const body = msg("err.not_english.body");
  assert.match(body, /^Claims are checked in English\b/, "says claims are checked in English");
  assert.match(body, /\bplease type yours in English\b/, "asks for the claim in English");
  assert.match(body, /\bA link to an X post works in any language\.$/, "says a post works in any language");
  assert.equal(msg("panel.note_not_english"), "found the claim was not in English");
  for (const s of [body, msg("err.not_english.title"), msg("panel.note_not_english"), msg("home.placeholder"), msg("pf.text_hint")]) {
    assert.ok(!s.includes("—"), `no em dash: ${s}`);
    assert.ok(s.length <= 120, `short: ${s}`);
  }
  // The box's own hint (its aria-describedby) asks for English too: a placeholder is gone as soon as
  // the box holds text, as it does when "Edit and try again" brings a refused claim back.
  assert.equal(msg("home.input_hint"), "A link like x.com/name/status/123, or a claim in one English sentence. Enter sends it; Shift+Enter starts a new line.");
  // When X cannot show a post, its words are pasted instead and checked as a typed claim, so they
  // must be in English even when the post was not.
  assert.equal(msg("home.paste_hint"), "Paste the words of the post here, in English. The panel will check them as a claim.");
  for (const s of [msg("home.input_hint"), msg("home.paste_hint")]) assert.ok(!s.includes("—"), `no em dash: ${s}`);
});

test("no em dash in any interface string or example", () => {
  for (const s of [...Object.values(UI), ...EXAMPLES]) assert.ok(!s.includes("—"), `em dash in: ${s}`);
});

test("copy decisions: Check a claim, Ask the panel, Not enough evidence, GenLayer validators", () => {
  assert.equal(msg("mode"), "Check a claim");
  assert.equal(msg("cta"), "Ask the panel");
  assert.equal(msg("kicker"), "Second opinion");
  assert.equal(msg("panel.models"), "The validators are set up with different AI models (some may end up using the same one).");
  // The title is "No majority", and inline errors print "<title>. <body>", so the body does not repeat it.
  assert.equal(msg("err.no_majority.body"), "The validators could not agree, so nothing was recorded.");
  assert.equal(msg("wait.lead"), "Usually under 2 minutes, longer if others are in line.");
  assert.equal(msg("stage.commit.sub"), "Other validators re-check the proposal; a majority must agree.");
  assert.ok(msg("how.s4.short").startsWith("Every verdict, and every change to the contract's code, is public on GenLayer's test network."));
});

test("msg fills placeholders and the product name, and falls back to the shared words", () => {
  assert.equal(msg("found.people_n", { n: 14 }), "14 people asked");
  assert.equal(msg("found.people_n"), "{n} people asked", "a missing value keeps its placeholder");
  assert.equal(msg("err.not_ours.title"), `Not a request to ${PRODUCT_NAME}`);
  for (const gone of ["how.s1.b", "how.s2.b", "how.s3.b", "how.s4.b", "how.s5.b"]) assert.equal(msg(gone), gone, `${gone} is no longer a text of the site`);
  assert.equal(msg("disclaimer"), "AI generated assessment, can be wrong", "from web/shared/copy.js");
  assert.equal(L("found.people_1"), "1 person asked");
  assert.equal(L.plural("found.people", 1), "1 person asked");
  assert.equal(L.plural("home.counter", 1234), "1,234 claims checked");
  assert.equal(msg("no.such.key"), "no.such.key");
});

test("dates and numbers are English, whatever the browser's language", () => {
  assert.equal(fmtDate("2026-11-09"), "9 Nov 2026");
  assert.equal(fmtDate("2026-11-09T12:00:00Z"), "9 Nov 2026");
  assert.equal(fmtDate("2026-11-09", "de"), "9 Nov 2026", "a language left over in an old call changes nothing");
  assert.equal(fmtDate(""), "");
  assert.equal(fmtDate("not a date"), "");
  // The UTC day in every time zone, as the Worker's page and the share card print it: the app's page
  // replaces the server's, and must not move a check made near midnight UTC to another day.
  const tz = process.env.TZ;
  try {
    for (const zone of ["America/Los_Angeles", "Asia/Tokyo", "UTC"]) {
      process.env.TZ = zone;
      assert.equal(fmtDate("2026-11-10T03:00:00Z"), "10 Nov 2026", zone);
      assert.equal(fmtDate("2026-11-09T22:30:00+00:00"), "9 Nov 2026", zone);
      assert.equal(fmtDate("2026-12-31"), "31 Dec 2026", zone);
    }
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
  assert.equal(fmtNumber(1234567), "1,234,567");
  assert.equal(fmtNumber(3.44, { maximumFractionDigits: 1 }), "3.4");
  assert.equal(fmtPercent(0.27), "27%");
  assert.equal(fmtDuration(104), "1 min 44 s");
});

test("countdown: due in N days, today, and passed", () => {
  const now = Date.parse("2026-11-09T12:00:00Z");
  assert.equal(daysLeft("2026-12-31", now), 52);
  assert.equal(countdown("2026-12-31", now), "Due in 52 days");
  assert.equal(countdown("2026-11-10", now), "Due in 1 day");
  assert.equal(countdown("2026-11-09", now), "Due today");
  assert.equal(countdown("2026-11-08", now), "The deadline passed 1 day ago");
  assert.equal(countdown("2026-11-01", now), "The deadline passed 8 days ago");
  assert.equal(countdown("", now), "");
  assert.equal(deadlinePassed("2026-11-09", now), false);
  assert.equal(deadlinePassed("2026-11-08", now), true);
});

test("example chips are plain English claims the contract accepts", () => {
  assert.equal(EXAMPLES.length, 3);
  for (const e of EXAMPLES) {
    assert.ok(e.length >= 12, e);
    assert.match(e, /^[\x20-\x7E]+$/, `plain English text: ${e}`);
  }
});

// ---------------------------------------------------------------- what the site must never say

const TEXT = new Set([".js", ".mjs", ".cjs", ".html", ".css", ".txt", ".json", ".md", ".xml", ".svg", ".toml"]);

function* files(dir) {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === "fonts" || name === "node_modules") continue;
      yield* files(p);
    } else if (TEXT.has(extname(name)) && !name.endsWith(".map")) {
      yield p;
    }
  }
}

// BN-05 (7): fail if the site claims more than GenLayer supports.
const BANNED = [/\bindependent AI\b/i, /\bis this true\b/i, /\bdifferent AI model\b/i];

test("banned phrases are absent from web/src, web/public and web/worker", () => {
  const hits = [];
  for (const dir of ["src", "public", "worker"]) {
    for (const f of files(join(WEB, dir))) {
      const text = readFileSync(f, "utf8");
      for (const re of BANNED) {
        const m = text.match(re);
        if (m) hits.push(`${f.slice(WEB.length)}: "${m[0]}"`);
      }
    }
  }
  assert.deepEqual(hits, [], `banned phrases found:\n${hits.join("\n")}`);
});

// What a visitor's pages and cards are made of: the website (web/src), its page shell and styles
// (web/public, without the build output in public/js, which is made from web/src), the Worker
// (pages, cards, API), the shared words, and the fixtures the dev servers serve.
const BUILD = join(WEB, "public", "js") + sep;
function siteFiles() {
  const out = [];
  for (const p of ["src", "public", "worker", "shared", join("scripts", "mock-api.mjs"), join("scripts", "serve.mjs")]) {
    const full = join(WEB, p);
    if (!existsSync(full)) continue;
    if (!statSync(full).isDirectory()) {
      out.push(full);
      continue;
    }
    for (const f of files(full)) {
      if (!f.startsWith(BUILD)) out.push(f);
    }
  }
  return out;
}

// The text without its comments (blanked out, so line numbers stay right): code, strings and
// markup, which is what visitors get. A line comment starts a line or follows a space or
// punctuation, so the "//" of a URL stays.
const blank = (m) => m.replace(/[^\n]/g, " ");
const withoutComments = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/(^|[\s;{}(),])\/\/.*$/gm, "$1");

// Every line of `list` that matches one of `patterns`, as "path:line: match". skip(path, line)
// leaves a line out (path relative to web/, with forward slashes).
function find(patterns, list, { comments = true, skip = () => false } = {}) {
  const found = [];
  for (const f of list) {
    const text = readFileSync(f, "utf8");
    const path = relative(WEB, f).split(sep).join("/");
    (comments ? text : withoutComments(text)).split("\n").forEach((line, i) => {
      if (skip(path, line)) return;
      for (const re of patterns) {
        const m = line.match(re);
        if (m) found.push(`${path}:${i + 1}: ${JSON.stringify(m[0])}`);
      }
    });
  }
  return found;
}

test("the site has one name, PRODUCT_NAME: no hardcoded old product name in web/src, web/public, web/worker or the shared words", () => {
  assert.notEqual(PRODUCT_NAME, "Verdict");
  // The old name as a word (also in capitals), and strings built from it (the old verify-code
  // prefix "verdict-<id>-…", file names like "verdict-v-5.png"). "verdict" as a plain noun and the
  // stored field `verdict` are fine, and so are the internal "verdict.*" storage keys kept for
  // visitors' saved keys (src/store.js).
  const hits = find([/\bVerdict\b/, /\bVERDICT\b/, /["'`]verdict-/], siteFiles());
  assert.deepEqual(hits, [], `say PRODUCT_NAME (web/shared/copy.js) instead:\n${hits.join("\n")}`);
});

// Text in another language almost always carries letters English does not use, so the site's
// words and code hold no letter outside A to Z (punctuation such as … · “ ” → is fine). Words of
// another language spelled with A to Z alone cannot be told from English by a test; the copy is
// reviewed for those. Also caught: a locale other than English, a language value other than "en",
// and the old ?lang= switch.
const OTHER_LETTER = /(?![A-Za-z])\p{L}/u;
const NOT_ENGLISH = [
  OTHER_LETTER,
  /\b(?!en[-_])[a-z]{2}[-_][A-Z]{2}\b/, // a locale: "de-DE", "fr_FR"
  // A language tag other than English given to a lang key or attribute: lang: "es", lang="fr",
  // "lang":"de", LANG = "pt-BR". A value built in code (lang="${LANG}") is not a tag.
  /\blang(?:uage)?["']?\s*[:=]\s*(["'`])(?!en(?:[-_][a-z]{2})?\1)[a-z]{2,3}(?:[-_][a-z]{2,4})?\1/i,
  /[?&]lang=/, // the old ?lang= switch
];
// The card fonts' glyph-width table in web/worker/card.js lists letters as data, one row per width:
// `  13: "£¨µ¶ðøþ…",`.
const glyphRow = (path, line) => path === "worker/card.js" && /^\s*\d+: "/.test(line);

// Comments are left out: an English comment may name a letter the card fonts must draw for a name
// in an English claim (the ł of Łódź), and records an earlier contract stored may still carry
// another language code.
test("the site is English only: no other language's letters, locale or language switch in web/src, web/public, web/worker, the shared words or the dev servers", () => {
  // The detector itself: it catches Spanish, French and German, and passes English.
  for (const s of ["Según el panel", "Vérifié par les validateurs", "Überprüft vom Panel", 'lang: "es"', 'Intl.DateTimeFormat("fr-FR")', '{"lang":"de"}', 'const LANG = "de-AT"', "/?lang=fr"]) {
    assert.ok(NOT_ENGLISH.some((re) => re.test(s)), `the detector misses ${s}`);
  }
  for (const s of ["“Ask the panel” · 3 of 5 GenLayer validators agreed → Not enough evidence…", 'lang: "en"', '<html lang="en">', 'lang="en-GB"',
    'Intl.DateTimeFormat("en-GB")', '<article lang="${LANG}">']) {
    assert.ok(!NOT_ENGLISH.some((re) => re.test(s)), `the detector flags English: ${s}`);
  }
  // Every word the site shows: the interface, the examples, and the words shared with the cards.
  const words = (o) => Object.values(o).flatMap((v) => (typeof v === "string" ? [v] : words(v)));
  for (const s of [...Object.values(UI), ...EXAMPLES, ...words(T), ...words(LABELS)]) assert.ok(!OTHER_LETTER.test(s), `not English: ${s}`);
  const hits = find(NOT_ENGLISH, siteFiles(), { comments: false, skip: glyphRow });
  assert.deepEqual(hits, [], `another language or a language switch found (comments excluded):\n${hits.join("\n")}`);
  // The skipped rows hold only the glyph table, so nothing else in card.js hides behind them.
  const rows = readFileSync(join(WEB, "worker", "card.js"), "utf8").split("\n").filter((l) => glyphRow("worker/card.js", l));
  assert.ok(rows.length > 10 && rows.every((l) => /^\s*\d+: "[^"]*",?$/.test(l)), "glyph rows are number: string pairs");
});

test("the website never picks a language and formats dates and numbers in English only", () => {
  const PICKING = [
    /navigator\.languages?\b/, // the browser's language
    /documentElement\.lang\b/, // switching <html lang>
    /\.get\(\s*["']lang["']\s*\)/, // reading ?lang=
    /lang-toggle/, // the old header button
    /\.toLocale(?:Date|Time)?String\(/, // the browser's own date format
    /Intl\.(?:DateTimeFormat|NumberFormat)\((?!LOCALE\b)/, // every formatter uses copy.js LOCALE
  ];
  const hits = find(PICKING, [...files(join(WEB, "src"))]);
  assert.deepEqual(hits, [], `language choice found in web/src:\n${hits.join("\n")}`);
});

test("no em dash in the website's own files (web/src and web/public, build output excluded)", () => {
  const hits = [];
  for (const dir of ["src", "public"]) {
    for (const f of files(join(WEB, dir))) {
      if (f.startsWith(BUILD)) continue;
      if (readFileSync(f, "utf8").includes("—")) hits.push(f.slice(WEB.length));
    }
  }
  assert.deepEqual(hits, []);
});
