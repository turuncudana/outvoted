// Share-card HTML (web/worker/card.js): words (English only, brand from copy.js), clipping, privacy
// rules and the markup rules satori needs; the width tables against the real fonts; and the layout
// itself, drawn by satori in Node (the engine workers-og bundles). The PNGs are also checked by eye
// with worker/dev-cards.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import {
  checkCard, promiseCard, homeCard, removedCard, renderPng, clip, prepare, charEm, WIDTHS, CLAIM_MAX, CARD_VERSION,
} from "../worker/card.js";
import * as fonts from "../worker/fonts.js";
import { PRODUCT_NAME, label, t, voteLine, voteShort, LABELS } from "../shared/copy.js";

const NBSP = String.fromCharCode(0xa0);
const MAKER = "0x1A2b3C4d5E6f7A8b9C0d1E2f3A4b5C6d7E8f9a0B";
const JURY = {
  agreed: 3, disagreed: 1, not_needed: 1, timed_out: 0, errors: 0, voted: 4, seats: 5, rounds_count: 2, rotations: 1,
  rounds: [{ result: "accepted", seats: [{ role: "proposer", vote: "agreed", disagreed_at: null, note: null, setup: "policy:prd-gpt-5-4" }] }],
};
const CHECK = {
  id: 12, verdict: "FALSE", lang: "en", claim: "The SEC approved a spot Solana ETF on 3 November 2026",
  summary: "False: The SEC delayed its decision.", author: "elonmusk", post_url: "https://x.com/i/status/20",
  created_at: "2026-11-09T10:00:00+00:00", jury: JURY,
};
const PROMISE = {
  id: 3, status: "OPEN", lang: "en", text: "I will ship the mobile app to the App Store", handle: "famous",
  handle_verified: false, maker: MAKER, deadline: "2026-12-31", reasoning: "", jury: null,
};

// The text nodes of a card, with no-break spaces read as spaces.
const texts = (html) => [...html.matchAll(/>([^<]+)</g)].map((m) => m[1].split(NBSP).join(" "));
const has = (html, s) => texts(html).some((x) => x.includes(s));
const quoted = (html) => texts(html).find((x) => x.startsWith("“"));

// The seats drawn in the band: one 28px circle per validator. Filled is "agreed"; a ring in the
// band's text colour is "disagreed"; a ring in the faint colour is "not needed".
function seatsOf(html) {
  const all = [...html.matchAll(/width:28px;height:28px;border-radius:14px;margin-left:10px;([^"]*)"/g)].map((m) => m[1]);
  const rings = all.filter((x) => x.startsWith("border:4px solid "));
  return { total: all.length, filled: all.filter((x) => x.startsWith("background:")).length, faint: rings.filter((x) => x.includes("rgba(")).length, rings: rings.length };
}
// Everything a card may say: nothing else is printed (far less text is the point of the redesign).
const CREDIT = "Powered by GenLayer";
const OLD_WORDS = [/Second opinion/, /Public promise/, /Checked by/i, /Will be checked/i, /validators agreed/, /test network/i, /unverified/i, /\d round/, /Ask the panel/, /built on/i];

// Satori via workers-og: a <div> with any child must be display:flex (or none), and the <p> text
// blocks hold text only. Whitespace between tags must not become stray text children.
function assertSatoriSafe(html) {
  assert.doesNotMatch(html, />\s+</, "whitespace between tags");
  const stack = [];
  for (const m of html.matchAll(/<(\/?)([a-z]+)([^>]*?)(\/?)>|([^<]+)/g)) {
    const [, close, tag, attrs, self, text] = m;
    if (text !== undefined) {
      assert.ok(stack.length, "text outside the root");
      stack[stack.length - 1].children++;
      continue;
    }
    if (close) {
      const el = stack.pop();
      assert.equal(el.tag, tag, "tags nest properly");
      if (el.tag === "div" && el.children > 0) assert.match(el.attrs, /display:(flex|none)/, `div with children: ${el.attrs}`);
      if (el.tag === "p") assert.equal(el.elements, 0, "a <p> holds text only");
      continue;
    }
    if (stack.length) {
      stack[stack.length - 1].children++;
      stack[stack.length - 1].elements++;
    }
    if (!self && tag !== "img") stack.push({ tag, attrs, children: 0, elements: 0 });
  }
  assert.equal(stack.length, 0, "every tag closed");
}

test("check card: five pieces of text (brand, address, quoted claim, label, credit) and the vote as seats", () => {
  const html = checkCard(CHECK, { domain: "https://outvoted.example/" });
  assertSatoriSafe(html);
  assert.deepEqual(texts(html), [
    PRODUCT_NAME, "outvoted.example/v/12", "“The SEC approved a spot Solana ETF on 3 November 2026”", "False", CREDIT,
  ]);
  assert.equal(t("powered_by"), CREDIT);
  // 3 agreed, 1 disagreed, 1 not needed: drawn, not written
  assert.deepEqual(seatsOf(html), { total: 5, filled: 3, faint: 1, rings: 2 });
  assert.ok(!has(html, voteLine(JURY)) && !has(html, voteShort(JURY)), "the vote sentence is gone");
  assert.ok(!html.includes("#12"));
  assert.ok(!html.includes("elonmusk"), "check cards never show the author");
  assert.ok(!/post by/i.test(html));
  assert.ok(!has(html, "The SEC delayed its decision."), "no summary note");
  assert.ok(!has(html, "9 Nov 2026"), "no date");
  for (const old of OLD_WORDS) assert.doesNotMatch(texts(html).join(" | "), old);
  // paper on top, the verdict's colour in the band, and no image (the old check-mark data URL)
  assert.match(html, /background:#f5f2ea/);
  assert.match(html, /height:224px;[^"]*background:#b3261e;color:#ffffff/);
  assert.ok(!html.includes("<img") && !html.includes("data:"), "no image on the card");
});

test("the seats follow the jury: none without one, none for a panel too large to draw", () => {
  const jury = (a, d, n) => ({ ...JURY, agreed: a, disagreed: d, not_needed: n, voted: a + d, seats: a + d + n });
  const of = (j) => seatsOf(checkCard({ ...CHECK, jury: j }, { domain: "v.example" }));
  assert.deepEqual(of(jury(5, 0, 0)), { total: 5, filled: 5, faint: 0, rings: 0 });
  assert.deepEqual(of(jury(4, 1, 0)), { total: 5, filled: 4, faint: 0, rings: 1 });
  assert.deepEqual(of(jury(3, 2, 2)), { total: 7, filled: 3, faint: 2, rings: 4 });
  for (const j of [null, undefined, {}, jury(0, 0, 0), jury(6, 1, 1), jury(100, 99, 99), jury(1e9, 0, 0), { agreed: "3" }]) {
    assert.equal(of(j).total, 0, JSON.stringify(j));
  }
  // agreed seats come first, then disagreed, then not needed
  const html = checkCard({ ...CHECK, jury: jury(2, 1, 1) }, { domain: "v.example" });
  const order = [...html.matchAll(/width:28px;height:28px;border-radius:14px;margin-left:10px;(background|border:4px solid (?:#|rgba))/g)].map((m) => m[1]);
  assert.deepEqual(order, ["background", "background", "border:4px solid #", "border:4px solid rgba"]);
  // an open promise has no vote yet, whatever the item carries
  assert.equal(seatsOf(promiseCard({ ...PROMISE, jury: JURY }, { domain: "v.example" })).total, 0);
  assert.equal(seatsOf(promiseCard({ ...PROMISE, status: "KEPT", jury: JURY }, { domain: "v.example" })).total, 5);
  // on the amber band the seats are ink, so they never depend on white on amber
  const amber = checkCard({ ...CHECK, verdict: "MISLEADING", jury: jury(4, 1, 0) }, { domain: "v.example" });
  assert.match(amber, /margin-left:10px;background:#16140f;/);
  assert.match(amber, /background:#e9a11f;color:#16140f/);
});

// Pages print "9 Nov 2026" (web/src/copy.js and web/worker/ssr.js fmtDate): cards print dates the
// same way, day first, in UTC. Only an open promise carries a date now: its deadline.
test("cards print dates as the pages do: day, short month, year", async () => {
  const { fmtDate: pageDate } = await import("../worker/ssr.js");
  const { fmtDate: siteDate } = await import("../src/copy.js");
  const cases = [
    ["2026-11-09T10:00:00+00:00", "9 Nov 2026"],
    ["2026-12-31T23:30:00-02:00", "1 Jan 2027"], // already 1 January in UTC
    ["2027-01-01T00:30:00+01:00", "31 Dec 2026"], // still 31 December in UTC
    ["2026-05-03T12:00:00Z", "3 May 2026"],
  ];
  for (const [at, want] of cases) {
    assert.ok(texts(promiseCard({ ...PROMISE, deadline: at }, { domain: "v.example" })).includes(`Promise · due ${want}`), `${at} -> ${want}`);
    assert.equal(pageDate(at), want, `the page says ${want} too`);
    assert.equal(siteDate(at), want, `and so does the app's page, in the UTC day`);
    // a check card carries no date at all
    assert.ok(!has(checkCard({ ...CHECK, created_at: at }, { domain: "v.example" }), want.slice(-8)), "no date on a check card");
  }
  for (const [deadline, want] of [["2026-12-31", "31 Dec 2026"], ["2027-02-01", "1 Feb 2027"]]) {
    assert.ok(has(promiseCard({ ...PROMISE, deadline }, { domain: "v.example" }), `due ${want}`), deadline);
    assert.equal(siteDate(deadline), want);
  }
  // No US-style date on any card.
  const cards = [checkCard(CHECK, { domain: "v.example" }), promiseCard(PROMISE, { domain: "v.example" })];
  for (const html of cards) assert.doesNotMatch(texts(html).join(" | "), /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{1,2}, \d{4}\b/);
  // A deadline that cannot be read leaves the plain byline, and a settled promise has no due date.
  assert.ok(texts(promiseCard({ ...PROMISE, deadline: "not a date" }, { domain: "v.example" })).includes("Promise"));
  assert.ok(texts(promiseCard({ ...PROMISE, status: "BROKEN" }, { domain: "v.example" })).includes("Promise"));
  assert.ok(!has(promiseCard({ ...PROMISE, status: "BROKEN" }, { domain: "v.example" }), "31 Dec 2026"));
});

test("the brand on every card is PRODUCT_NAME, and no card names the old product", () => {
  // Not pinned to today's name: a rename stays a one-line change in web/shared/copy.js.
  assert.notEqual(PRODUCT_NAME, "Verdict");
  const cards = [
    homeCard(), checkCard(CHECK, { domain: "v.example" }), checkCard({ ...CHECK, claim: "日本" }, { domain: "v.example" }),
    promiseCard(PROMISE, { domain: "v.example" }), promiseCard({ ...PROMISE, status: "KEPT", jury: JURY }, { domain: "v.example" }),
  ];
  for (const html of cards) {
    assert.equal(texts(html)[0], PRODUCT_NAME, "the header's first text is the brand");
    assert.doesNotMatch(html, /verdict/i);
  }
});

test("check card without a jury: no seats and no sentence in their place, and never the old wording", () => {
  const html = checkCard({ ...CHECK, jury: null }, { domain: "outvoted.example" });
  assertSatoriSafe(html);
  assert.equal(seatsOf(html).total, 0);
  assert.equal(texts(html).length, 5, "brand, address, claim, label, credit");
  assert.equal(texts(html).at(-1), CREDIT);
  assert.ok(!has(html, t("checked_by")));
  for (const bad of [/is this true/i, /independent AI/i, /different AI model/i, /GPT|Gemini|Claude|Grok|policy:|prd-/]) assert.doesNotMatch(html, bad);
});

test("no model names on cards, even when the jury carries setups", () => {
  for (const html of [checkCard(CHECK, { domain: "v.example" }), promiseCard({ ...PROMISE, status: "KEPT", jury: JURY }, { domain: "v.example" })]) {
    assert.doesNotMatch(html, /gpt|policy:|prd-/i);
  }
});

test("UNVERIFIABLE shows as Not enough evidence; labels come from copy.js", () => {
  assert.ok(has(checkCard({ ...CHECK, verdict: "UNVERIFIABLE" }, { domain: "v.example" }), "Not enough evidence"));
  for (const status of ["TRUE", "FALSE", "MISLEADING", "UNVERIFIABLE"]) {
    const html = checkCard({ ...CHECK, verdict: status }, { domain: "v.example" });
    assertSatoriSafe(html);
    assert.ok(texts(html).includes(label(status)), `${status} -> ${label(status)}`);
  }
});

// The product is English only. Checks mirrored from an earlier contract may still carry another
// language code, and older callers may still pass a lang option: neither changes a word on the card.
test("cards are English whatever language the item or the caller names", () => {
  const claim = "García Márquez and Müller met in Łódź to sign the Øresund deal";
  const base = checkCard({ ...CHECK, claim }, { domain: "v.example" });
  for (const variant of [{ lang: "es" }, { lang: "de" }, { lang: undefined }, {}]) {
    assert.equal(checkCard({ ...CHECK, ...variant, claim }, { domain: "v.example", lang: "fr" }), base, JSON.stringify(variant));
  }
  assert.ok(has(base, CREDIT));
  assert.equal(seatsOf(base).total, 5);
  assert.equal(quoted(base), `“${claim}”`, "extended-Latin letters in names are kept");
  const noJury = checkCard({ ...CHECK, lang: "fr", jury: null }, { domain: "v.example" });
  assert.equal(noJury, checkCard({ ...CHECK, jury: null }, { domain: "v.example" }));
  const open = promiseCard({ ...PROMISE, lang: "de" }, { domain: "v.example", lang: "es" });
  assert.equal(open, promiseCard(PROMISE, { domain: "v.example" }));
  assert.equal(homeCard({ lang: "fr" }), homeCard());
});

test("check-card claims are clipped at 110 characters", () => {
  const long = "Binance halted all withdrawals for 48 hours after a hack drained 7,000 BTC from its hot wallet, " +
    "according to a leaked internal memo shared on Telegram by several large accounts that also claim it will never reopen";
  const q = quoted(checkCard({ ...CHECK, claim: long }, { domain: "v.example" }));
  const inner = q.slice(1, -1);
  assert.ok(inner.length <= CLAIM_MAX, `${inner.length} characters`);
  assert.ok(inner.endsWith("…"));
  assert.ok(long.startsWith(inner.slice(0, -1).trimEnd()));
  // exactly 110 characters stay whole
  const exact = "alpha beta gamma delta ".repeat(6).slice(0, 110);
  assert.equal(exact.length, 110);
  assert.equal(quoted(checkCard({ ...CHECK, claim: exact }, { domain: "v.example" })), `“${exact}”`);
});

test("clip never splits an emoji and stays within the limit", () => {
  const s = "Moon 🚀🚀🚀 " + "👨‍👩‍👧".repeat(30);
  for (const n of [10, 11, 12, 13, 40, 110]) {
    const c = clip(s, n);
    assert.ok(c.length <= n, `${n}: ${c.length}`);
    assert.ok(c.isWellFormed(), "no lone surrogate");
    assert.ok(c.endsWith("…"));
  }
  assert.equal(clip("short", 110), "short");
});

test("emoji are kept for the image renderer; symbols the fonts lack are swapped", () => {
  const html = checkCard({ ...CHECK, claim: "Bitcoin 🚀 hit $100k 🇯🇵 👨‍👩‍👧" }, { domain: "v.example" });
  assert.equal(quoted(html), "“Bitcoin 🚀 hit $100k 🇯🇵 👨‍👩‍👧”");
  assert.deepEqual(prepare("BTC → $100k ≥ 5"), { text: "BTC -> $100k >= 5", covered: true });
  // names English claims mention, and currency signs the fonts have
  assert.deepEqual(prepare("García Márquez, Müller, Łódź, Dvořák, Ørsted € £ ¥ ₹"), { text: "García Márquez, Müller, Łódź, Dvořák, Ørsted € £ ¥ ₹", covered: true });
});

test("text in a script the fonts lack gets the label-only layout", () => {
  for (const claim of ["日本銀行が金利を引き上げた", "Биткоин запрещён в России", "البنك المركزي رفع أسعار الفائدة", "Ο Δίας είναι πλανήτης"]) {
    const html = checkCard({ ...CHECK, claim }, { domain: "outvoted.example" });
    assertSatoriSafe(html);
    assert.ok(has(html, "Read the claim at outvoted.example/v/12"), claim);
    assert.ok(!html.includes(claim.slice(0, 4)), "the uncovered text is not drawn");
    assert.equal(quoted(html), undefined);
    assert.ok(has(html, "False"));
  }
  const p = promiseCard({ ...PROMISE, text: "年末までにアプリを公開します" }, { domain: "outvoted.example" });
  assert.ok(has(p, "Read the promise at outvoted.example/p/3"));
});

// A card quotes the claim, so a symbol the fonts lack must never just vanish from it when that
// changes what the claim says ("√2 is rational" is not "2 is rational"): such text gets the
// label-only layout, and a few symbols are swapped for ones that say the same.
test("a symbol the fonts cannot draw never silently changes the quoted claim", () => {
  for (const claim of ["√2 is a rational number", "Inflation hit 5‰ in October", "Bitcoin's supply is ∞", "A kilo of rice costs ฿100", "x ≡ y mod 3"]) {
    const html = checkCard({ ...CHECK, claim }, { domain: "outvoted.example" });
    assert.equal(quoted(html), undefined, claim);
    assert.ok(has(html, "Read the claim at outvoted.example/v/12"), claim);
    assert.equal(prepare(claim).covered, false, claim);
  }
  assert.deepEqual(prepare("It hit 41℃ today"), { text: "It hit 41°C today", covered: true });
  assert.deepEqual(prepare("5 ⋅ 3 ∗ 2 ⇔ 30"), { text: "5 · 3 * 2 <=> 30", covered: true });
  // the summary follows the same rule: dropped rather than misquoted
  assert.ok(!has(checkCard({ ...CHECK, summary: "False: √2 is irrational." }, { domain: "v.example" }), "2 is irrational"));
  // decorative symbols may still go
  assert.deepEqual(prepare("✦ Breaking ✦ news"), { text: "Breaking news", covered: true });
});

test("invisible variation selectors and the dot that lowercasing a dotted capital I leaves cost nothing", () => {
  assert.deepEqual(prepare("I ❤\uFE0E NY"), { text: "I ❤ NY", covered: true });
  assert.deepEqual(prepare("5\uFE0F stars"), { text: "5 stars", covered: true });
  // A combining dot above (U+0307) on an i or a j, as a dotted capital I (U+0130) leaves when it is
  // lowercased: the dot is already the letter's own.
  assert.deepEqual(prepare("i\u0307 j\u0307"), { text: "i j", covered: true });
  assert.equal(quoted(checkCard({ ...CHECK, claim: "I ❤\uFE0E NY" }, { domain: "v.example" })), "“I ❤ NY”");
});

test("the summary and the reasoning are never printed: the label appears once and the claim once", () => {
  for (const summary of ["False", "False:", "false.", "FALSE", "False: The SEC delayed it.", "Unverifiable"]) {
    const html = checkCard({ ...CHECK, summary }, { domain: "v.example" });
    const word = label("FALSE");
    assert.equal(texts(html).filter((x) => x.trim().replace(/:$/, "") === word).length, 1, `${summary}: the label alone`);
    assert.ok(!has(html, "delayed") && !has(html, "Unverifiable"), summary);
    assert.equal(texts(html).length, 5, summary);
  }
  const claim = "Gabriel García Márquez won the Nobel Prize in Literature in 1982";
  for (const summary of [`True: ${claim}`, `True: ${claim}, for his novels and short stories.`, claim.toUpperCase()]) {
    const html = checkCard({ ...CHECK, verdict: "TRUE", claim, summary }, { domain: "v.example" });
    assert.equal(texts(html).filter((x) => x.toLowerCase().includes("nobel prize")).length, 1, `${summary}: the quote alone`);
  }
  const kept = promiseCard({ ...PROMISE, status: "KEPT", text: "Ship it", jury: JURY, reasoning: "The listing is live." }, { domain: "v.example" });
  assert.ok(!has(kept, "The listing is live."), "no reasoning note under a promise");
});

test("fitting a very long note stays fast", () => {
  const long = Array.from({ length: 3000 }, (_, i) => ["evidence", "shows", "the", "release", "went", "live"][i % 6]).join(" ");
  const t = performance.now();
  promiseCard({ ...PROMISE, status: "KEPT", text: "Ship it", reasoning: long }, { domain: "v.example" });
  checkCard({ ...CHECK, claim: "Short claim", summary: `False: ${long}` }, { domain: "v.example" });
  const ms = performance.now() - t;
  assert.ok(ms < 500, `${Math.round(ms)} ms`);
});

// renderPng's emoji path, with a stand-in for workers-og's ImageResponse (draw(html, emoji)).
test("a slow or failing emoji fetch costs the emoji, never the card", { timeout: 10000 }, async () => {
  assert.equal(typeof fonts.drawCard, "function", "fonts.js exports drawCard(html, draw, wait)");
  const calls = [];
  const png = (tag) => new TextEncoder().encode(tag).buffer;
  const hang = (html, emoji) => (calls.push(emoji), emoji ? new Promise(() => {}) : Promise.resolve(png("plain")));
  const html = checkCard({ ...CHECK, claim: "Bitcoin 🚀 hit $100k" }, { domain: "v.example" });
  const t = performance.now();
  const out = await fonts.drawCard(html, hang, 50);
  assert.ok(performance.now() - t < 2000, "gave up on the emoji in time");
  assert.equal(new TextDecoder().decode(out), "plain");
  assert.deepEqual(calls, [true, false]);

  const failing = (html, emoji) => (emoji ? Promise.reject(new Error("twemoji 503")) : Promise.resolve(png(html.includes("🚀") ? "kept" : "gone")));
  assert.equal(new TextDecoder().decode(await fonts.drawCard(html, failing, 50)), "gone");
  const throwing = (html, emoji) => {
    if (emoji) throw new Error("sync");
    return Promise.resolve(png("plain"));
  };
  assert.equal(new TextDecoder().decode(await fonts.drawCard(html, throwing, 50)), "plain");

  const ok = (html, emoji) => Promise.resolve(png(emoji ? "emoji" : "plain"));
  assert.equal(new TextDecoder().decode(await fonts.drawCard(html, ok, 50)), "emoji");
  const plain = checkCard(CHECK, { domain: "v.example" });
  assert.equal(new TextDecoder().decode(await fonts.drawCard(plain, ok, 50)), "plain", "no emoji: no twemoji");
});

test("markup characters in user text cannot break the card", () => {
  const html = checkCard({ ...CHECK, claim: 'It said <script>alert(1)</script> & "quotes" \\ ok', summary: "False: <b>x</b>" }, { domain: "v.example" });
  assertSatoriSafe(html);
  assert.ok(!html.includes("<script>") && !html.includes("<b>"));
  assert.equal(quoted(html), '“It said ‹script>alert(1)‹/script> & "quotes" \\ ok”');
  assert.ok(!has(html, "‹b>x‹/b>"), "the summary is not printed at all");
  // a > is plain text to the parser, so arrows and comparisons stay as typed
  assert.equal(quoted(checkCard({ ...CHECK, claim: "BTC → $100k, ≥ 5 times, > 50% -> up" }, { domain: "v.example" })), "“BTC -> $100k, >= 5 times, > 50% -> up”");
});

test("promise card never shows an unverified handle, nor the maker's address", () => {
  const html = promiseCard(PROMISE, { domain: "outvoted.example" });
  assertSatoriSafe(html);
  assert.ok(!html.includes("famous"));
  assert.ok(!html.includes("0x1A2b") && !html.includes("9a0B"), "no maker address");
  assert.deepEqual(texts(html), [
    PRODUCT_NAME, "outvoted.example/p/3", "Promise · due 31 Dec 2026", "“I will ship the mobile app to the App Store”", "Promised", CREDIT,
  ]);
  for (const old of OLD_WORDS) assert.doesNotMatch(texts(html).join(" | "), old);
  assert.match(html, /height:224px;[^"]*background:#16140f;color:#f5f2ea/, "an open promise sits on plain ink");

  const verified = promiseCard({ ...PROMISE, handle_verified: true }, { domain: "outvoted.example" });
  assert.ok(texts(verified).includes("@famous promised · due 31 Dec 2026"));
  assert.ok(!has(verified, "unverified"));
  // "verified" must be exactly true, and the handle must look like one
  for (const v of [1, "true", "1", null, undefined]) {
    assert.ok(!promiseCard({ ...PROMISE, handle_verified: v }, { domain: "v.example" }).includes("famous"), String(v));
  }
  const odd = promiseCard({ ...PROMISE, handle: "not a handle!", handle_verified: true }, { domain: "v.example" });
  assert.ok(!odd.includes("not a handle"));
  assert.ok(texts(odd).includes("Promise · due 31 Dec 2026"));
  // the label-only layout keeps the same rule
  const cjk = promiseCard({ ...PROMISE, text: "年末までにアプリを公開します" }, { domain: "v.example" });
  assert.ok(!cjk.includes("famous") && texts(cjk).includes("Promise · due 31 Dec 2026"));
});

test("settled promise cards: the outcome word, the settling vote as seats, a short byline", () => {
  const kept = promiseCard({ ...PROMISE, status: "KEPT", handle_verified: true, jury: JURY, reasoning: "The listing is live." }, { domain: "v.example" });
  assertSatoriSafe(kept);
  assert.deepEqual(texts(kept), [PRODUCT_NAME, "v.example/p/3", "@famous promised", "“I will ship the mobile app to the App Store”", "Kept", CREDIT]);
  assert.deepEqual(seatsOf(kept), { total: 5, filled: 3, faint: 1, rings: 2 });
  assert.match(kept, /height:224px;[^"]*background:#0a6b3c;color:#ffffff/);
  const broken = promiseCard({ ...PROMISE, status: "BROKEN", jury: null }, { domain: "v.example" });
  assert.deepEqual(texts(broken).slice(2), ["Promise", "“I will ship the mobile app to the App Store”", "Broken", CREDIT]);
  assert.equal(seatsOf(broken).total, 0);
  assert.match(broken, /height:224px;[^"]*background:#b3261e/);
  const unclear = promiseCard({ ...PROMISE, status: "UNCLEAR", jury: JURY }, { domain: "v.example" });
  assert.ok(texts(unclear).includes("Unclear") && seatsOf(unclear).total === 5);
  assert.match(unclear, /height:224px;[^"]*background:#454c59/);
  for (const html of [kept, broken, unclear]) for (const old of OLD_WORDS) assert.doesNotMatch(texts(html).join(" | "), old);
});

test("an unknown status keeps its own word on a grey band, cut when it cannot fit", () => {
  const odd = checkCard({ ...CHECK, verdict: "DISPUTED" }, { domain: "v.example" });
  assertSatoriSafe(odd);
  assert.ok(texts(odd).includes("DISPUTED"));
  assert.match(odd, /height:224px;[^"]*background:#454c59/);
  const long = checkCard({ ...CHECK, verdict: "W".repeat(300) }, { domain: "v.example" });
  const l = labelOf(long);
  assert.ok(l.text.endsWith("…") && l.size >= 56, `${l.text.length} characters at ${l.size}px`);
  const width = [...l.text].reduce((a, ch) => a + charEm(ch, WIDTHS[800]) * l.size + l.spacing, 0);
  assert.ok(width <= 1200 - 2 * 72, `${Math.round(width)}px wide`);
});

test("an address too long for the header is left out, never wrapped or shrunk to nothing", () => {
  const short = checkCard(CHECK, { domain: "outvoted.example" });
  assert.match(short, /font-size:24px;font-weight:400;[^"]*">outvoted\.example\/v\/12</);
  const longer = checkCard({ ...CHECK, id: 1234567 }, { domain: "outvoted-preview.someone.workers.dev" });
  const m = longer.match(/font-size:(\d+)px;font-weight:400;[^"]*">outvoted-preview\.someone\.workers\.dev\/v\/1234567</);
  assert.ok(m && Number(m[1]) >= 20 && Number(m[1]) < 24, "a long address steps down in size");
  const huge = checkCard(CHECK, { domain: `${"very-long-subdomain.".repeat(6)}example.com` });
  assert.ok(!texts(huge).some((x) => x.includes("very-long-subdomain") && !x.startsWith("Read")), "left out of the header");
  assert.equal(texts(huge).length, 4, "brand, claim, label, credit");
});

test("home card and removed card", () => {
  const home = homeCard();
  assertSatoriSafe(home);
  for (const s of [PRODUCT_NAME, "Check a claim", CREDIT, "True", "False", "Misleading", "Not enough evidence"]) {
    assert.ok(has(home, s), s);
  }
  for (const gone of ["Second opinion", "Ask the panel", "built on GenLayer"]) assert.ok(!has(home, gone), gone);
  assert.equal(texts(home).length, 8, "brand, credit, title, one sentence, four answers");
  assert.ok(Number(CARD_VERSION) >= 10, "the brand and the home card's title changed, so the cache key did");
  assert.match(home, /text-transform:uppercase;transform:rotate\(-2deg\);">Outvoted</, "the brand is the stamp wordmark");
  for (const colour of ["#0a6b3c", "#b3261e", "#e9a11f", "#454c59"]) assert.ok(home.includes(`background:${colour}`), colour);
  assert.ok(!home.includes("<img") && !home.includes("data:"));
  assert.ok(has(home, t("home_sub")));

  const removed = removedCard();
  assertSatoriSafe(removed);
  assert.deepEqual(texts(removed), [], "no text, no brand");
  assert.match(removed, /background:#9ca3af/);
  assert.match(removed, /width:1200px;height:630px/);
});

test("our own card words use no em dash", () => {
  const cards = [homeCard(), checkCard(CHECK, { domain: "v.example" }), checkCard({ ...CHECK, claim: "日本" }, { domain: "v.example" }),
    promiseCard(PROMISE, { domain: "v.example" }), promiseCard({ ...PROMISE, status: "UNCLEAR", jury: JURY }, { domain: "v.example" })];
  for (const html of cards) assert.ok(!html.includes("\u2014"));
});

test("renderPng is exported without loading the renderer in Node", () => {
  assert.equal(typeof renderPng, "function");
  assert.match(CARD_VERSION, /^\w+$/, "part of the image cache key");
  // Cards drawn before the rename to Outvoted and English only were cached under version 4, and
  // cards with US-style dates ("Nov 9, 2026") under version 5, and cards that repeated the claim
  // under it under version 6, and the dark cards with a vote sentence and a footer under version 7.
  assert.ok(Number(CARD_VERSION) >= 8, `CARD_VERSION ${CARD_VERSION} must change after a card's words change`);
});

// ---------------------------------------------------------------- the fonts themselves

const FONT_DIR = new URL("../public/fonts/", import.meta.url);

// Glyph advances of a WOFF file: Map(code point -> em), read from its cmap (format 4) and hmtx.
function advances(file) {
  const buf = fs.readFileSync(new URL(file, FONT_DIR));
  const tables = {};
  for (let i = 0; i < buf.readUInt16BE(12); i++) {
    const o = 44 + i * 20;
    const [off, comp, orig] = [buf.readUInt32BE(o + 4), buf.readUInt32BE(o + 8), buf.readUInt32BE(o + 12)];
    const raw = buf.subarray(off, off + comp);
    tables[buf.toString("latin1", o, o + 4)] = comp < orig ? zlib.inflateSync(raw) : raw;
  }
  const { cmap, hmtx, head, hhea } = tables;
  const upm = head.readUInt16BE(18);
  const metrics = hhea.readUInt16BE(34);
  const out = new Map();
  for (let i = 0; i < cmap.readUInt16BE(2); i++) {
    const off = cmap.readUInt32BE(8 + i * 8);
    if (cmap.readUInt16BE(4 + i * 8) !== 3 || cmap.readUInt16BE(6 + i * 8) !== 1 || cmap.readUInt16BE(off) !== 4) continue;
    const segs = cmap.readUInt16BE(off + 6) / 2;
    const ends = off + 14, starts = ends + 2 * segs + 2, deltas = starts + 2 * segs, offsets = deltas + 2 * segs;
    for (let s = 0; s < segs; s++) {
      const start = cmap.readUInt16BE(starts + 2 * s), end = cmap.readUInt16BE(ends + 2 * s);
      const delta = cmap.readInt16BE(deltas + 2 * s), ro = cmap.readUInt16BE(offsets + 2 * s);
      for (let c = start; c <= end && c !== 0xffff; c++) {
        let g = ro ? cmap.readUInt16BE(offsets + 2 * s + ro + 2 * (c - start)) : c;
        if (ro && !g) continue;
        g = (g + delta) & 0xffff;
        if (g) out.set(c, hmtx.readUInt16BE(4 * Math.min(g, metrics - 1)) / upm);
      }
    }
  }
  return out;
}

// Inter first, then InterExt: the order of font-family on the cards.
const FONTS = Object.fromEntries([400, 600, 800].map((w) => {
  const map = advances(`inter-${w}.woff`);
  for (const [c, a] of advances(`inter-ext-${w}.woff`)) if (!map.has(c)) map.set(c, a);
  return [w, map];
}));

test("width tables: exact for ASCII and never short for any other glyph the fonts have", () => {
  let checked = 0;
  for (const w of [400, 600, 800]) {
    for (const [c, real] of FONTS[w]) {
      if (c < 32) continue;
      const est = charEm(String.fromCodePoint(c), WIDTHS[w]);
      if (c <= 126 || c === 0x131) assert.ok(Math.abs(est - real) < 0.0006, `U+${c.toString(16)} at ${w}: ${est} vs ${real}`);
      else {
        assert.ok(est >= real - 0.0006, `U+${c.toString(16)} at ${w} is wider than its estimate: ${real} > ${est}`);
        assert.ok(est <= real + 0.3, `U+${c.toString(16)} at ${w}: estimate ${est} far above ${real}`);
      }
      checked++;
    }
  }
  assert.ok(checked > 2500, `${checked} glyphs checked`);
});

test("prepare() keeps exactly what the fonts can draw and flags letters they cannot", () => {
  const all = new Set([400, 600, 800].flatMap((w) => [...FONTS[w].keys()]));
  for (const c of all) {
    const ch = String.fromCodePoint(c);
    if (c < 0x21 || /[\s\p{M}\p{Cc}\p{Cf}]/u.test(ch) || ch.normalize("NFC") !== ch) continue;
    assert.ok([400, 600, 800].every((w) => FONTS[w].has(c)), `U+${c.toString(16)} is in every weight`);
    assert.deepEqual(prepare(`x${ch}x`), { text: `x${ch}x`, covered: true }, `U+${c.toString(16)} ${ch}`);
  }
  for (const s of ["Привет", "Γειά", "日本", "한국", "مرحبا", "שלום", "नमस्ते", "สวัสดี", "ᎣᏏᏲ"]) {
    assert.equal(prepare(`Hello ${s}`).covered, false, s);
  }
});

// The label element and its size, read back from a card's HTML.
function labelOf(html) {
  const m = html.match(/font-size:(\d+)px;font-weight:800;line-height:\d+px;letter-spacing:(-?[\d.]+)px;">([^<]+)</);
  return m && { size: Number(m[1]), spacing: Number(m[2]), text: m[3] };
}

test("every label fits on one line, Not enough evidence at a large size", () => {
  const sizes = {};
  for (const status of Object.keys(LABELS.en)) {
    const html = ["TRUE", "FALSE", "MISLEADING", "UNVERIFIABLE"].includes(status)
      ? checkCard({ ...CHECK, verdict: status }, { domain: "v.example" })
      : promiseCard({ ...PROMISE, status }, { domain: "v.example" });
    const l = labelOf(html);
    assert.ok(l, `${status} has a label`);
    const width = [...l.text].reduce((a, ch) => a + charEm(ch, WIDTHS[800]) * l.size + l.spacing, 0);
    assert.ok(width <= 1200 - 2 * 64, `${l.text} at ${l.size}px is ${Math.round(width)}px wide`);
    sizes[l.text] = l.size;
  }
  assert.ok(sizes["Not enough evidence"] >= 90, `Not enough evidence at ${sizes["Not enough evidence"]}px`);
  assert.ok(sizes.True >= 140 && sizes.Misleading >= 140, JSON.stringify(sizes));
});

// ---------------------------------------------------------------- layout, drawn by satori

let satori = null;
try {
  satori = (await import("satori")).default; // installed with workers-og
} catch {
  satori = null;
}

const SATORI_FONTS = [400, 600, 800].flatMap((weight) => [
  { name: "Inter", weight, style: "normal", data: fs.readFileSync(new URL(`inter-${weight}.woff`, FONT_DIR)) },
  { name: "InterExt", weight, style: "normal", data: fs.readFileSync(new URL(`inter-ext-${weight}.woff`, FONT_DIR)) },
]);

// The element tree workers-og builds from the HTML: a flex column wrapper, children always arrays,
// style properties camel-cased, entities left as they are.
function tree(html) {
  const style = (s) => Object.fromEntries(s.split(/;(?![^(]*\))/).map((p) => p.split(/:(.+)/))
    .filter(([k, v]) => k && v).map(([k, v]) => [k.trim().replace(/-([a-z])/g, (_, c) => c.toUpperCase()), v.trim()]));
  const root = { type: "div", props: { style: { display: "flex", flexDirection: "column" }, children: [] } };
  const stack = [root];
  for (const [, close, tag, attrs, self, text] of html.matchAll(/<(\/?)([a-z]+)((?:\s+[a-z-]+="[^"]*")*)\s*(\/?)>|([^<]+)/g)) {
    const top = stack[stack.length - 1];
    if (text !== undefined) top.props.children.push(text);
    else if (close) stack.pop();
    else {
      const props = { children: [] };
      for (const [, k, v] of attrs.matchAll(/([a-z-]+)="([^"]*)"/g)) props[k] = k === "style" ? style(v) : v;
      const el = { type: tag, props };
      top.props.children.push(el);
      if (!self && tag !== "img") stack.push(el);
    }
  }
  return root;
}

// Lays a card out without its line-clamp safety net, so a line count the card underestimated shows
// up as overflow, and returns what is wrong: anything outside the canvas, content of the paper
// area below it (the band starts there, and the area clips), a label on two lines or under the
// seats or the credit, a claim over three lines, a byline or an address that wraps, an address
// that runs into the brand.
async function layoutProblems(html) {
  const nodes = [];
  await satori(tree(html.replace(/line-clamp:[^;"]*;?/g, "")), {
    width: 1200, height: 630, fonts: SATORI_FONTS, onNodeDetected: (n) => nodes.push(n),
  });
  const E = 0.75;
  const st = (n) => n.props?.style || {};
  const px = (n, key) => Number(String(st(n)[key] || "0").replace("px", ""));
  const size = (n) => px(n, "fontSize");
  const out = [];
  for (const n of nodes.slice(1)) {
    if (n.left < -E || n.top < -E || n.left + n.width > 1200 + E || n.top + n.height > 630 + E) out.push(`${n.type} outside the canvas`);
  }
  const main = nodes.find((n) => st(n).overflow === "hidden");
  const bottom = main.top + main.height;
  // (the card itself and its wrapper enclose the paper area: they are not its content)
  const encloses = (n) => n.top <= main.top + E && n.height > main.height + E;
  for (const n of nodes) if (n !== main && !encloses(n) && n.top >= main.top - E && n.top < bottom && n.top + n.height > bottom + E) out.push(`${n.type} below the main area`);
  const lbl = nodes.find((n) => st(n).fontWeight === "800" && size(n) >= 56);
  if (lbl && lbl.height > px(lbl, "lineHeight") * 1.5) out.push("label on two lines");
  const overlaps = (a, b) => a.left < b.left + b.width - E && b.left < a.left + a.width - E && a.top < b.top + b.height - E && b.top < a.top + a.height - E;
  const seats = nodes.filter((n) => st(n).width === "28px" && st(n).height === "28px");
  const credit = nodes.find((n) => st(n).lineHeight === "30px" && st(n).fontWeight === "600" && size(n) === 24);
  for (const n of [...seats, credit]) if (lbl && n && overlaps(lbl, n)) out.push("label under the seats or the credit");
  for (const n of seats) if (Math.abs(n.width - 28) > E || Math.abs(n.height - 28) > E) out.push("a seat is not 28px round");
  const claim = nodes.find((n) => n.type === "p");
  if (claim && claim.height > 3 * px(claim, "lineHeight") + E) out.push("claim over three lines");
  const byline = nodes.find((n) => size(n) === 26 && st(n).fontWeight === "600");
  if (byline && byline.height > px(byline, "lineHeight") + E) out.push("byline wraps");
  const brand = nodes.find((n) => size(n) === 32 && st(n).fontWeight === "800");
  const address = nodes.find((n) => st(n).fontWeight === "400" && st(n).color === "#696459");
  if (address && address.height > px(address, "lineHeight") + E) out.push("address wraps");
  if (address && brand && address.left < brand.left + brand.width + 24) out.push("address runs into the brand");
  return out;
}

test("cards lay out without overflow (satori)", { skip: !satori && "satori is not installed" }, async () => {
  const jury = (a, d, n, r) => ({ ...JURY, agreed: a, disagreed: d, not_needed: n, voted: a + d, seats: a + d + n, rounds_count: r });
  const juries = [null, jury(3, 0, 2, 1), jury(11, 2, 0, 3), jury(100, 99, 99, 10)];
  const texts = [
    "x",
    "The SEC approved a spot Solana ETF on 3 November 2026",
    "Binance halted all withdrawals for 48 hours after a hack drained 7,000 BTC from its hot wallet, according to a leaked internal memo",
    "WWW MMM WWW MMM WWW MMM WWW MMM WWW MMM WWW MMM WWW MMM WWW MMM WWW MMM WWW MMM WWW MMM WWW MMM WWW MMM WWW MMM",
    "https://example.com/a/very/long/path/without/any/spaces/so/it/has/to/break/inside/the/word/somewhere/ok",
    "Bitcoin 🚀 hit $100k 💰 on the first day of 2025 🎉🇺🇸 👨‍👩‍👧 🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥🔥",
    "ŒŒŒŒŒ ÆÆÆÆÆ ŒŒŒŒŒ ÆÆÆÆÆ ŒŒŒŒŒ ÆÆÆÆÆ ŒŒŒŒŒ ÆÆÆÆÆ ŒŒŒŒŒ ÆÆÆÆÆ ŒŒŒŒŒ ÆÆÆÆÆ ŒŒŒŒŒ ÆÆÆÆÆ ŒŒŒŒŒ ÆÆÆÆÆ",
    // English claims that name people and places in extended Latin (the InterExt font)
    "García Márquez, Gauß and Müller met Dvořák, Erdős and Łukasz Żółć in Kraków to sign the Øresund deal, a leaked memo says",
    "ĜĜĜĜĜĜ ŁŁŁŁŁŁ ÏÏÏÏÏÏ ŘŘŘŘŘŘ ŐŐŐŐŐŐ ŽŽŽŽŽŽ ĜĜĜĜĜĜ ŁŁŁŁŁŁ ÏÏÏÏÏÏ ŘŘŘŘŘŘ ŐŐŐŐŐŐ ŽŽŽŽŽŽ ĜĜĜĜĜĜ ŁŁŁŁŁŁ ÏÏÏÏÏÏ",
    "日本銀行が金利を引き上げた",
  ];
  const notes = ["", "False: Brain scans show that almost every region of the brain is active over a day, and this is a long explanation."];
  const cards = [homeCard()];
  let i = 0;
  // Twice through the texts, so every text meets two statuses, juries, notes and handles.
  for (const round of [0, 1]) {
    for (const text of texts) {
      const j = juries[(i + round) % juries.length];
      const k = (i + round) % 2;
      const domain = i % 3 ? "outvoted.example" : "outvoted-preview.someone.workers.dev";
      const status = ["TRUE", "FALSE", "MISLEADING", "UNVERIFIABLE"][i % 4];
      cards.push(checkCard({ ...CHECK, id: 1234567, verdict: status, claim: text, summary: notes[k], jury: j }, { domain }));
      cards.push(promiseCard({
        ...PROMISE, id: 98765, text, status: ["OPEN", "KEPT", "BROKEN", "UNCLEAR"][i % 4], handle: "abcdefghijklmno",
        handle_verified: k === 0, reasoning: notes[1 - k], jury: j,
      }, { domain }));
      i++;
    }
  }
  for (const html of cards) {
    const problems = await layoutProblems(html);
    assert.deepEqual(problems, [], `${labelOf(html)?.text}: ${problems.join(", ")}`);
  }
});

test("the layout check catches a card that overflows", { skip: !satori && "satori is not installed" }, async () => {
  const good = checkCard(CHECK, { domain: "outvoted.example" });
  assert.deepEqual(await layoutProblems(good), []);
  const tooBig = good.replace(/(margin:40px 0 0 0;font-size:)\d+px/, "$1120px");
  assert.notEqual(tooBig, good);
  assert.ok((await layoutProblems(tooBig)).length > 0, "an oversized claim is caught");
  const longLabel = good.replace(">False<", ">False False False False<");
  assert.ok((await layoutProblems(longLabel)).includes("label on two lines"));
  const wideLabel = good.replace(">False<", ">FalseFalseFal<");
  assert.ok((await layoutProblems(wideLabel)).length > 0, "a label too wide for the room beside the seats is caught");
  const longAddress = good.replace(">outvoted.example/v/12<", ">" + "outvoted.example/".repeat(5) + "v/12<");
  assert.ok((await layoutProblems(longAddress)).length > 0, "an address that does not fit is caught");
});

test("a quote never ends on a lone word, and the long word keeps seats and credit together", () => {
  const boxOf = (html) => Number((html.match(/<p style="display:block;flex-shrink:0;width:(\d+)px;/) || [])[1] || 0);
  // Three lines at full width with one word on the last: set in a narrower box, same size and lines.
  const wall = checkCard({ ...CHECK, verdict: "TRUE", claim: "The Great Wall of China cannot be seen from the Moon with the naked eye" }, { domain: "outvoted.example" });
  assert.ok(boxOf(wall) >= 634 && boxOf(wall) < 1056, `a narrower box, got ${boxOf(wall)}`);
  assert.match(wall, /font-size:58px;font-weight:600;line-height:68px;[^"]*line-clamp:3 /);
  // Nothing to mend: no width is set (one line, or a last line of several words).
  assert.equal(boxOf(checkCard(CHECK, { domain: "outvoted.example" })), 0);
  assert.equal(boxOf(checkCard({ ...CHECK, claim: "Coffee dehydrates you" }, { domain: "outvoted.example" })), 0);
  // "Not enough evidence" runs across the band; its seats sit right before the credit, after the spacer.
  const nee = checkCard({ ...CHECK, verdict: "UNVERIFIABLE" }, { domain: "outvoted.example" });
  const spacer = nee.lastIndexOf('<div style="display:flex;flex-grow:1;"></div>');
  const seat = nee.indexOf("width:28px;height:28px");
  assert.ok(spacer > 0 && spacer < seat && seat < nee.indexOf(`>${CREDIT}<`), "spacer, seats, credit");
  assert.ok(Number(CARD_VERSION) >= 9, "the card changed, so its cache key did");
});
