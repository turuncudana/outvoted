// The automatic listing rule (web/shared/listing.js) and where it applies: /api/feed, the sitemap,
// the noindex ("quiet") flag of item pages, the owner's approve / unlist / hide, the visitors'
// reports, the owner's queue, and the backfill of rows mirrored before migration 0006.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { FEED_DEFAULT, FEED_MAX, handle, resetState, scheduled } from "../worker/api.js";
import { readLimiter } from "../worker/chain.js";
import * as mirror from "../worker/mirror.js";
import { getRow, refreshListing, upsertItem } from "../worker/mirror.js";
const auditListing = (...a) => mirror.auditListing(...a);
import {
  APPROVED, LISTED_VERDICTS, LISTING_RULE, LIST_MIN_SOURCES, LIST_REPORTS_TO_UNLIST, UNLISTED, createMatcher, isBlocked, isReported, listing, publiclyListed, sourceCount,
} from "../shared/listing.js";
import { makeCtx, world } from "./worker-shim.test.mjs";

// The word list is private (web/shared/blocklist.private.js, not in the repository), so no test
// in this file names a real listed word. Two ways round that:
//   - tests of the site as a whole take their words from whichever list this checkout runs with
//     (../shared/blocklist.js, generated: the private list or the example);
//   - tests of the matching logic build a matcher from the example list (made-up words), so they
//     check the same thing on every machine.
// The tests that need the real words are in listing.private.test.mjs, which is git-ignored.
import * as ACTIVE from "../shared/blocklist.js";
import * as EXAMPLE from "../shared/blocklist.example.js";
const BAD = ACTIVE.ANYWHERE[0];   // a strong word: counts anywhere inside a word
const WHOLE = ACTIVE.WORDS[0];    // counts as a whole word
const LEET_BAD = BAD.replace(/[aeio]/g, (c) => ({ a: "4", e: "3", i: "1", o: "0" })[c]);
const MASKED = `${BAD[0]}*${BAD.slice(2)}`;
const SPELLED = [...BAD].join(" ");
const demo = createMatcher(EXAMPLE);
const cp = (...n) => String.fromCodePoint(...n);

beforeEach(() => {
  resetState();
  readLimiter.reset();
});

const ADMIN = { authorization: "Bearer test-admin-token" };

async function call(w, path, { method = "GET", body, headers = {} } = {}) {
  const ctx = makeCtx();
  const req = new Request(`https://worker.test${path}`, {
    method,
    headers: { "user-agent": "Mozilla/5.0 test", "cf-connecting-ip": "198.51.100.7", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await handle(req, w.env, ctx, w.deps);
  await ctx.flush();
  return res;
}
const getJson = async (w, path, opts) => {
  const res = await call(w, path, opts);
  return { res, body: await res.json() };
};

const sources = (n) => Array.from({ length: n }, (_, i) => ({ id: `N${i + 1}`, title: `Source ${i + 1}`, outlet: "Example", url: `https://example.org/source-${i + 1}` }));
const AT = "2026-11-01T10:00:00.000000+00:00"; // old enough to be final when no transaction is known

const check = (id, o = {}) => ({
  id, post_id: "", claim: `Water boils at 100 degrees Celsius at sea level, sample ${id}.`, verdict: "TRUE", summary: "True: sample.",
  reasoning: "Sample.", sources: sources(3), requested_by: "0x6A23bD7691F13D92f1F285DD17F7001A09e434E1", created_at: AT, ...o,
});
const promise = (id, o = {}) => ({
  id, maker: "0xFBFeA7Eeeb4C2c9F63c6bd7A92CEC21d08B83f34", handle: "", text: `I will publish the bridge inspection report, sample ${id}`,
  proof_url: "https://example.org/report", deadline: "2026-12-31", status: "OPEN", reasoning: "", evidence_urls: [], created_at: AT, ...o,
});

// A world with the live generation in place and the given items mirrored as final.
async function mirrored({ checks = [], promises = [] } = {}) {
  const w = world();
  assert.equal((await call(w, "/api/config")).status, 200);
  for (const d of checks) await upsertItem(w.db, { gen: "v1", kind: "v", dict: d, provisional: d.__provisional === true });
  for (const d of promises) await upsertItem(w.db, { gen: "v1", kind: "p", dict: d, provisional: false });
  return w;
}
const feedIds = async (w, kind = "v") => (await getJson(w, `/api/feed?kind=${kind}`)).body.items.map((i) => i.id);
const sitemap = async (w) => (await call(w, "/sitemap.xml")).text();
const robots = async (w, path) => {
  const res = await call(w, path);
  return { status: res.status, header: res.headers.get("x-robots-tag"), meta: /<meta name="robots" content="noindex">/.test(await res.text()) };
};
const review = (w, kind, id, body = {}) => getJson(w, "/api/admin/review", { method: "POST", headers: ADMIN, body: { kind, id, ...body } });
const report = (w, kind, id, ip = "203.0.113.9") =>
  call(w, "/api/report", { method: "POST", headers: { "cf-connecting-ip": ip }, body: { kind, id, category: "other" } });
// Reports from as many different lines as it takes for the item to count as reported.
const OTHER_IP = "203.0.113.10";
async function reportEnough(w, kind, id) {
  assert.equal(LIST_REPORTS_TO_UNLIST, 2);
  assert.equal((await report(w, kind, id)).status, 201);
  assert.equal((await report(w, kind, id, OTHER_IP)).status, 201);
}

// ------------------------------------------------------------------ the rule (pure)

test("listing: a final check with True, False or Misleading and three sources is listed, typed claim or X post alike", () => {
  assert.equal(LIST_MIN_SOURCES, 3);
  assert.deepEqual(LISTED_VERDICTS, ["TRUE", "FALSE", "MISLEADING"]);
  for (const verdict of LISTED_VERDICTS) {
    for (const post_id of ["", "1851234567890123456"]) {
      const row = { kind: "v", status: verdict, provisional: 0, data: JSON.stringify(check(1, { verdict, post_id })) };
      assert.deepEqual(listing(row), { listed: true, reason: "ok" }, `${verdict} ${post_id || "typed"}`);
    }
  }
  // The same answer for an item as the API serves it (no data column, provisional as a boolean).
  assert.deepEqual(listing({ kind: "v", provisional: false, ...check(1) }), { listed: true, reason: "ok" });
});

test("listing: provisional, Not enough evidence, any other outcome, too few sources and abusive text are not listed", () => {
  const row = (o = {}, extra = {}) => ({ kind: "v", status: o.verdict ?? "TRUE", provisional: 0, data: JSON.stringify(check(1, o)), ...extra });
  assert.deepEqual(listing(row({}, { provisional: 1 })), { listed: false, reason: "provisional" });
  assert.deepEqual(listing({ kind: "v", provisional: true, ...check(1) }), { listed: false, reason: "provisional" });
  assert.deepEqual(listing(row({ verdict: "UNVERIFIABLE" })), { listed: false, reason: "verdict" });
  for (const verdict of ["", "PENDING", "ERROR", "true", "OPEN"]) assert.equal(listing(row({ verdict })).reason, "verdict", verdict);
  assert.deepEqual(listing(row({ sources: sources(2) })), { listed: false, reason: "sources" });
  assert.deepEqual(listing(row({ sources: [] })), { listed: false, reason: "sources" });
  assert.equal(listing(row({ sources: undefined })).reason, "sources");
  assert.deepEqual(listing(row({ claim: `The mayor is a ${BAD}ing liar.` })), { listed: false, reason: "language" });
  assert.deepEqual(listing({ kind: "x" }), { listed: false, reason: "kind" });
  assert.deepEqual(listing(null), { listed: false, reason: "kind" });
  assert.equal(listing({ kind: "v", status: "TRUE", provisional: 0, data: "{not json" }).reason, "sources");
});

test("listing: sources count as distinct links", () => {
  assert.equal(sourceCount(sources(4)), 4);
  const same = [{ url: "https://example.org/a" }, { url: "https://example.org/a/" }, { url: "HTTPS://EXAMPLE.ORG/a" }, { url: "https://example.org/b" }];
  assert.equal(sourceCount(same), 2);
  assert.equal(sourceCount([{ url: "" }, { title: "no link" }, null, { url: "javascript:alert(1)" }, { url: "https://example.org/c" }]), 1);
  assert.equal(sourceCount("nothing"), 0);
  assert.equal(listing({ kind: "v", status: "TRUE", provisional: 0, data: JSON.stringify(check(1, { sources: same })) }).reason, "sources");
});

test("listing: a promise is listed unless its text or handle is abusive, final or not", () => {
  const row = (o = {}, extra = {}) => ({ kind: "p", status: "OPEN", provisional: 1, data: JSON.stringify(promise(1, o)), ...extra });
  assert.deepEqual(listing(row()), { listed: true, reason: "ok" });
  assert.deepEqual(listing(row({ status: "BROKEN" }, { provisional: 0 })), { listed: true, reason: "ok" });
  assert.deepEqual(listing(row({ text: `I will stop calling my neighbour a ${WHOLE}` })), { listed: false, reason: "language" });
  assert.deepEqual(listing(row({ handle: BAD })), { listed: false, reason: "language" });
  // A handle is one word, so the strong words count inside it too.
  for (const handle of [`${BAD}42`, `${BAD}face99`, `xX${BAD}Xx`, `the_real_${LEET_BAD}`]) assert.equal(listing(row({ handle })).reason, "language", handle);
  assert.deepEqual(listing(row({ handle: "classic_fan_1899" })), { listed: true, reason: "ok" });
});

test("publiclyListed: hidden beats approve, approve and unlist beat the automatic rule, a report beats only the automatic rule", () => {
  const good = { kind: "v", status: "TRUE", provisional: 0, data: JSON.stringify(check(1)), hidden: 0, reviewed: 0 };
  const weak = { ...good, status: "UNVERIFIABLE" };
  assert.equal(publiclyListed(good), true);
  assert.equal(publiclyListed(weak), false);
  assert.equal(publiclyListed(good, true), false, "reported");
  assert.equal(LIST_REPORTS_TO_UNLIST, 2);
  assert.deepEqual([0, 1, 2, 3, null, undefined].map(isReported), [false, false, true, true, false, false]);
  assert.equal(publiclyListed(good, isReported(1)), true, "one reporter is not enough");
  assert.equal(publiclyListed(good, isReported(2)), false);
  assert.equal(publiclyListed({ ...weak, reviewed: APPROVED }), true);
  assert.equal(publiclyListed({ ...weak, reviewed: APPROVED }, true), true, "the owner's approval outlives a report");
  assert.equal(publiclyListed({ ...good, reviewed: UNLISTED }), false);
  assert.equal(publiclyListed({ ...good, reviewed: APPROVED, hidden: 1 }), false);
});

// ------------------------------------------------------------------ the word list

test("active list: the words the site tests use are blocked, plain, masked, in leetspeak and spelled out", () => {
  for (const t of [BAD, WHOLE, `${BAD}s`, BAD.toUpperCase(), LEET_BAD, MASKED, SPELLED, `you${BAD}`]) assert.equal(isBlocked(t), true);
  assert.equal(isBlocked("Water boils at 100 degrees Celsius at sea level."), false);
});

test("word list: listed words are caught, plain and in common endings", () => {
  for (const t of [
    "You are a blockedword", "what an exampleslur", "those blockedwords", "blockedwording idiots", "motherblockedworder", "a blorp", "the blorps", "blorpz",
    "demobash", "two demobashes", "demonasty", "the demonasties", "demonastys", "Demoinsult.", "shut up, demoinsult", "this is a demo threat",
    "I say this is a demo threat to you", "DEMO INSULT PHRASE", "blokedwurd", "blockedwerd",
  ]) {
    assert.equal(demo(t), true, t);
  }
});

test("word list: evasion by case, accents, repeated letters, leetspeak, masks, separators and look-alike letters", () => {
  for (const t of [
    "BLOCKEDWORD", "BlOcKeDwOrD", `bl${cp(0xf3)}ckedword`, "bloooooockedword", "blockedworddddd", "bloooorp", "bl0ck3dw0rd", "b1orp", "bl0rp", "ex4mpl3slur", "example$lur",
    "ex@mpleslur", "3x4mpl3$lur", "d3m0b4sh", "bl*ckedword", "b**ckedword", "bl*rp", "b*o*p", "exampl*slurs", "Bl*ckedworder", "b.l.o.r.p", "b-l-o-r-p", "b_l_o_r_p",
    "b l o r p", "B L O C K E D W O R D", "e.x.a.m.p.l.e.s.l.u.r", "what a b l o r p", "u r a b l o r p ok", "th1s is a demo threat", "This   Is A Demo   Threat!",
    "this-is-a-demo-threat", "blorp.", "(blorp)", "blockedword!!!", `bl${cp(0x43e)}rp`, `bl${cp(0x200b)}orp`, cp(0xff42, 0xff4c, 0xff4f, 0xff52, 0xff50), "b1ockedword",
  ]) {
    assert.equal(demo(t), true, JSON.stringify(t));
  }
});

test("word list: a strong word glued to anything is caught: compounds, digits, camel case, pieces, other separators", () => {
  for (const t of [
    "youblockedword", "stupidblockedword", "blockedwordface", "exampleslurbag", "YouBlockedword", "xXexampleslurXx", "kblockedword", "blockedword2", "2blockedwords",
    "b.lockedword", "bl.ockedword", "blockedwor.d", "blocked word", "example slur", "ex ample slur", "blo rp", "bl.orp", "de mo in sult", "b l o rp idiot",
    "bl_rp", "bl-rp", "bl.rp", "bl#rp", "bl--p", "bl__p", "b/l/o/r/p", "b,l,o,r,p", "b+l+o+r+p", "b'l'o'r'p", "b*l*o*r*p", "b:l:o:r:p",
    `b${cp(0xb7)}l${cp(0xb7)}o${cp(0xb7)}r${cp(0xb7)}p`, `b${cp(0x2022)}l${cp(0x2022)}o${cp(0x2022)}r${cp(0x2022)}p`, "b  l  o  r  p", "b. l. o. r. p", "b\nl\no\nr\np", "b\tl\to\tr\tp",
    `b${cp(0x1f600)}l${cp(0x1f600)}o${cp(0x1f600)}r${cp(0x1f600)}p`, "@blockedword", "b**********", "e**********", "blockedworddd", "blorppp",
    "Water boils at 100 C at sea level, youblockedword",
  ]) {
    assert.equal(demo(t), true, JSON.stringify(t));
  }
});

test("word list: look-alike letters of other alphabets, odd Latin letters, boxed letters, blank fillers and backwards text", () => {
  const boxed = (word, base) => cp(...[...word].map((c) => base + c.charCodeAt(0) - 97));
  for (const t of [
    `bl${cp(0x3bf)}rp`, `blor${cp(0x3c1)}`, `BLO${cp(0x3a1)}P`, // Greek
    `bl${cp(0x43e)}rp`, `blo${cp(0x440)}p`, `bl${cp(0x43e)}cked${cp(0x51d)}ord`, `exampl${cp(0x435)}slur`, `d${cp(0x435)}mobash`, // Cyrillic
    `b${cp(0x142)}orp`, `bl${cp(0xf8)}rp`, `blocke${cp(0x111)}word`, `${cp(0x299, 0x29f, 0x1d0f, 0x280, 0x1d18)}`, // odd Latin
    `bl${cp(0x585)}rp`, `bl${cp(0x13a4)}rp`, // Armenian, Cherokee
    `bl${cp(0x3164)}orp`, `bl${cp(0x2800)}orp`, `${cp(0x202e)}prolb`, boxed("blorp", 0x1f1e6), boxed("blorp", 0x1f170),
  ]) {
    assert.equal(demo(t), true, [...t].map((c) => c.codePointAt(0).toString(16)).join(" "));
  }
  // Other alphabets on their own, and units written with a Greek letter, are not an evasion.
  for (const t of [
    `${cp(0x41c, 0x43e, 0x441, 0x43a, 0x432, 0x430)} is the capital of Russia`, `A 5 ${cp(0xb5)}m filter and 20 ${cp(0x3bc)}g of iron`, `A 10 k${cp(0x3a9)} resistor`,
    `Stra${cp(0xdf)}e means street in German`, `${cp(0x1f1e9, 0x1f1ea)} Germany has 16 states`,
  ]) {
    assert.equal(demo(t), false, t);
    assert.equal(isBlocked(t), false, t);
  }
});

test("word list: innocent words the list names pass, and the exceptions are exact", () => {
  for (const t of [
    // INNOCENT: a place name and a word that contain a strong word
    "Blockedwordshire is a county", "blockedwordshire_fan_1899", "An exampleslurry pit",
    // INNOCENT_WORDS and INNOCENT_PHRASES
    "Blorpp is a village", "blorpp", "The Blorp Festival opens in May", "Two blorp festivals", "A blorp museum",
    // a whole-word entry is not matched inside a longer word, and takes no ending but a plural
    "blorping", "Blorpington is a town", "demoinsulting", "A demobasher", "blor",
    // NOT_A_SPLIT: ordinary words next to each other; a phrase has to be there whole
    "A demo bash at noon", "demo threat", "this is a demo", "this is a demo threatening",
  ]) {
    assert.equal(demo(t), false, t);
  }
  for (const t of ["blorppp", "blorp fest", "blockedwordshires blockedword", "demobash", "a blorp at the Blorp Festival"]) assert.equal(demo(t), true, t);
});

test("word list: claims about neutral topics pass, numbers and initials too, and samples in Spanish and German", () => {
  for (const t of [
    "The assassin was never found", "A classic car", "Pass the class", "As is", "Count to ten", "Analysis of the analogue signal",
    "The killer whale is a dolphin", "Suicide rates rose in winter", "Smoking kills", "Does bleach kill all germs?",
    "A hotel with 5* reviews costs $100", "2*3 = 6", "1955 and 5417 are numbers", "The U.S.A. has 50 states", "J.R.R. Tolkien wrote The Hobbit",
    "e.g. a b", "Plan A or B", "The letters A B C D E F G", "I. M. Pei was an architect", "p.m. and a.m.", "se7en is a film", "h2o is water", "A 4.5 magnitude earthquake", "@nasa posted a photo",
    "The K-S test compares two distributions", "The well-known e-mail was sent at 5 p.m.", "A t-shirt costs $5", "Covid19 cases rose", "A 5*** rating",
    "example.org is a domain", "M I T is in Cambridge", "S. T. Coleridge wrote Kubla Khan", "U.S. and U.K. trade",
    "El gato negro duerme en la casa", "Der Hund ist alt und schnell", "", null, undefined, 42,
  ]) {
    assert.equal(demo(t), false, String(t));
    assert.equal(isBlocked(t), false, String(t));
  }
});

test("word list: very long input is cut off, so one comparison stays fast", () => {
  for (const s of ["b".repeat(200000), "bl".repeat(100000), `b${"l".repeat(200000)}`, "b l o r ".repeat(50000), "a.".repeat(100000)]) {
    for (const match of [demo, isBlocked]) {
      const t0 = performance.now();
      match(s);
      assert.ok(performance.now() - t0 < 500, `${s.slice(0, 6)} took ${Math.round(performance.now() - t0)} ms`);
    }
  }
  assert.equal(demo(`${"a ".repeat(900)}blorp`), true, "inside the cap it is still read");
  assert.equal(demo(`${"a ".repeat(1000)}blorp`), false, "past the cap it is not");
  assert.equal(isBlocked(`${"a ".repeat(900)}${BAD}`), true);
});

test("word list: a matcher over empty or partial data blocks no ordinary text and still catches the evasions that need no list", () => {
  for (const data of [{}, { WORDS: ["blorp"] }, { ANYWHERE: [], WORDS: [], PHRASES: [], RESPELLINGS: [], MASK_STEMS: [], INNOCENT_WORDS: [] }]) {
    const match = createMatcher(data);
    for (const t of ["", "Water boils at 100 degrees Celsius", "blockedword", "a b c d e", "f*** and b****", "one-two", "w.o.r.d"]) assert.equal(match(t), false, t);
    assert.equal(match(`${cp(0x202e)}abc`), true, "backwards text");
    assert.equal(match(`w${cp(0x43e)}rd`), true, "mixed alphabets");
  }
  assert.equal(createMatcher({ WORDS: ["blorp"] })("a blorp"), true);
  assert.equal(createMatcher({ PHRASES: ["demo insult phrase"] })("Demo insult phrase"), true);
});

// ------------------------------------------------------------------ feed, sitemap, pages

test("feed and sitemap: only checks the rule lists; every check keeps its page, quiet exactly when it is not listed", async () => {
  const w = await mirrored({
    checks: [
      check(10),                                              // typed, listed
      check(11, { post_id: "1851234567890123456" }),          // X post, listed
      check(12, { post_id: "1851234567890123457", sources: sources(2) }), // X post, two sources
      check(13, { verdict: "UNVERIFIABLE" }),
      check(14, { claim: `My neighbour is a ${MASKED} thief, sample.` }),
      check(15, { __provisional: true }),
      check(16, { verdict: "MISLEADING", sources: sources(5) }),
      check(17, { verdict: "FALSE" }),
    ],
  });
  assert.deepEqual(await feedIds(w), [17, 16, 11, 10]);
  const xml = await sitemap(w);
  for (const id of [10, 11, 16, 17]) assert.ok(xml.includes(`/v/${id}<`), `sitemap lists ${id}`);
  for (const id of [12, 13, 14, 15]) assert.ok(!xml.includes(`/v/${id}<`), `sitemap leaves out ${id}`);
  for (const id of [10, 11, 16, 17]) assert.deepEqual(await robots(w, `/v/${id}`), { status: 200, header: null, meta: false }, `page ${id} indexable`);
  for (const id of [12, 13, 14, 15]) assert.deepEqual(await robots(w, `/v/${id}`), { status: 200, header: "noindex", meta: true }, `page ${id} quiet`);
  // The page and the API of an item that is not listed still answer, and say nothing about why.
  const { res, body } = await getJson(w, "/api/v/14");
  assert.equal(res.status, 200);
  assert.equal(body.reviewed, false);
  for (const k of ["listed", "listed_rule", "reason", "hidden"]) assert.ok(!(k in body), `${k} is not served`);
  assert.ok(!JSON.stringify(body).includes("language"));
});

test("a provisional check is listed once it is final", async () => {
  const w = await mirrored({ checks: [check(10, { __provisional: true })] });
  assert.deepEqual(await feedIds(w), []);
  assert.equal((await getRow(w.db, "v1", "v", 10)).listed, 0);
  await upsertItem(w.db, { gen: "v1", kind: "v", dict: check(10), provisional: false });
  assert.equal((await getRow(w.db, "v1", "v", 10)).listed, 1);
  assert.deepEqual(await feedIds(w), [10]);
  // And a verdict that changes before finality takes it off again.
  await upsertItem(w.db, { gen: "v1", kind: "v", dict: check(10, { verdict: "UNVERIFIABLE" }), provisional: false });
  assert.deepEqual(await feedIds(w), []);
});

test("the cron lists a check without a known transaction once it counts as final", async () => {
  const w = await mirrored();
  await upsertItem(w.db, { gen: "v1", kind: "v", dict: check(10), provisional: true });
  assert.deepEqual(await feedIds(w), []);
  await scheduled(w.env, w.deps, makeCtx());
  const row = await getRow(w.db, "v1", "v", 10);
  assert.deepEqual([row.provisional, row.listed, row.listed_rule], [0, 1, LISTING_RULE]);
  assert.deepEqual(await feedIds(w), [10, 1], "and the cron mirrored the chain's own check 1, which has three sources");
});

test("owner: approve lists what the rule would not, unlist takes a listed item off, auto hands it back, hide wins over all", async () => {
  const w = await mirrored({ checks: [check(10), check(11, { verdict: "UNVERIFIABLE" })] });
  assert.deepEqual(await feedIds(w), [10]);

  // approve (the older body without a state still approves)
  let r = await review(w, "v", 11);
  assert.deepEqual([r.res.status, r.body.state, r.body.reviewed], [200, "approve", true]);
  assert.deepEqual(await feedIds(w), [11, 10]);
  assert.ok((await sitemap(w)).includes("/v/11<"));
  assert.equal((await robots(w, "/v/11")).header, null);
  assert.equal((await getJson(w, "/api/v/11")).body.reviewed, true);

  // unlist: off the feed and the sitemap, the page and the API stay, the page is quiet
  r = await review(w, "v", 10, { state: "unlist" });
  assert.deepEqual([r.res.status, r.body.state, r.body.reviewed], [200, "unlist", false]);
  assert.equal(w.db.all("SELECT reviewed FROM items WHERE id = 10")[0].reviewed, UNLISTED);
  assert.deepEqual(await feedIds(w), [11]);
  assert.ok(!(await sitemap(w)).includes("/v/10<"));
  assert.deepEqual(await robots(w, "/v/10"), { status: 200, header: "noindex", meta: true });
  const item = await getJson(w, "/api/v/10");
  assert.equal(item.res.status, 200);
  assert.equal(item.body.reviewed, false, "an unlisted item is not served as approved");
  assert.equal((await getJson(w, "/api/find?claim=" + encodeURIComponent(check(10).claim))).body.item.id, 10, "find still answers");

  // The mirror storing the row again does not touch the owner's decision.
  await upsertItem(w.db, { gen: "v1", kind: "v", dict: check(10, { summary: "True: changed." }), provisional: false });
  assert.deepEqual(await feedIds(w), [11]);

  // auto (and the older {reviewed: false}): the automatic rule decides again
  assert.equal((await review(w, "v", 10, { state: "auto" })).body.state, "auto");
  assert.equal((await review(w, "v", 11, { reviewed: false })).body.state, "auto");
  assert.deepEqual(await feedIds(w), [10]);

  // hide wins over approve
  await review(w, "v", 11, { state: "approve" });
  assert.deepEqual(await feedIds(w), [11, 10]);
  const hid = await getJson(w, "/api/admin/hide", { method: "POST", headers: ADMIN, body: { kind: "v", id: 11, reason: "other" } });
  assert.equal(hid.res.status, 200);
  assert.deepEqual(await feedIds(w), [10]);
  assert.ok(!(await sitemap(w)).includes("/v/11<"));
  assert.equal((await call(w, "/v/11")).status, 410);
  // Unhidden, the approval still stands.
  await getJson(w, "/api/admin/unhide", { method: "POST", headers: ADMIN, body: { kind: "v", id: 11 } });
  assert.deepEqual(await feedIds(w), [11, 10]);

  // Bad requests
  assert.equal((await review(w, "v", 10, { state: "maybe" })).res.status, 400);
  assert.equal((await review(w, "v", 999, { state: "unlist" })).res.status, 404);
  assert.equal((await call(w, "/api/admin/review", { method: "POST", body: { kind: "v", id: 10, state: "unlist" } })).status, 401);
});

test("reports: an item two different visitors reported leaves the feed and the sitemap at once and its page turns quiet; approval brings it back", async () => {
  const w = await mirrored({ checks: [check(10), check(11)], promises: [promise(5), promise(6)] });
  assert.deepEqual(await feedIds(w), [11, 10]); // warms the cache, so the report has to beat it
  assert.ok((await sitemap(w)).includes("/v/10<"));
  // One visitor alone changes nothing public, however often they report.
  assert.equal((await report(w, "v", 10)).status, 201);
  assert.equal((await report(w, "v", 10)).status, 201);
  assert.deepEqual(await feedIds(w), [11, 10]);
  assert.ok((await sitemap(w)).includes("/v/10<"));
  assert.equal((await robots(w, "/v/10")).header, null);
  assert.deepEqual((await getJson(w, "/api/admin/queue", { headers: ADMIN })).body.items, []);
  // The second visitor.
  assert.equal((await report(w, "v", 10, OTHER_IP)).status, 201);
  assert.deepEqual(await feedIds(w), [11]);
  assert.ok(!(await sitemap(w)).includes("/v/10<"));
  assert.deepEqual(await robots(w, "/v/10"), { status: 200, header: "noindex", meta: true });
  assert.equal((await robots(w, "/v/11")).header, null);
  // A report on promise 10 would not touch check 10 and the other way round: kind and id both count.
  assert.deepEqual(await feedIds(w, "p"), [6, 5]);
  assert.equal((await report(w, "p", 5)).status, 201);
  assert.deepEqual(await feedIds(w, "p"), [6, 5]);
  assert.equal((await report(w, "p", 5, OTHER_IP)).status, 201);
  assert.deepEqual(await feedIds(w, "p"), [6]);
  assert.ok(!(await sitemap(w)).includes("/p/5<"));
  assert.equal((await robots(w, "/p/5")).header, "noindex");
  // The owner looked and approves: listed again although the report is still there.
  await review(w, "v", 10, { state: "approve" });
  assert.deepEqual(await feedIds(w), [11, 10]);
  assert.equal((await robots(w, "/v/10")).header, null);
  // Once the report is gone (retention), the automatic rule lists the promise again.
  w.db.db.exec("DELETE FROM reports");
  await upsertItem(w.db, { gen: "v1", kind: "p", dict: promise(7), provisional: false }); // any change refreshes the cached lists
  assert.deepEqual(await feedIds(w, "p"), [7, 6, 5]);
});

test("promises: listed as before, final or not, except abusive text; the owner can unlist and approve them too", async () => {
  const w = await mirrored({
    promises: [promise(5), promise(6, { status: "KEPT", settled_at: AT }), promise(7, { text: `I will call my boss a ${SPELLED} on Friday` })],
  });
  assert.deepEqual(await feedIds(w, "p"), [6, 5]);
  assert.ok(!(await sitemap(w)).includes("/p/7<"));
  assert.equal((await call(w, "/p/7")).status, 200);
  await review(w, "p", 7, { state: "approve" });
  await review(w, "p", 5, { state: "unlist" });
  assert.deepEqual(await feedIds(w, "p"), [7, 6]);
  assert.equal((await call(w, "/p/5")).status, 200);
});

test("the queue shows final checks and promises the rule does not list and the owner has not decided, with the reason", async () => {
  const w = await mirrored({
    checks: [
      check(10),
      check(11, { verdict: "UNVERIFIABLE" }),
      check(12, { sources: sources(1) }),
      check(13, { claim: `The referee is a ${BAD}, sample.` }),
      check(14, { __provisional: true }),
      check(15),
      check(16, { verdict: "UNVERIFIABLE" }),
      check(17, { verdict: "UNVERIFIABLE" }),
      check(18, { verdict: "UNVERIFIABLE" }),
    ],
    promises: [promise(5, { text: `I will stop being a ${WHOLE}` })],
  });
  await reportEnough(w, "v", 15);
  await report(w, "v", 10); // one reporter: still listed, so not in the queue
  await review(w, "v", 16, { state: "approve" });
  await review(w, "v", 17, { state: "unlist" });
  await getJson(w, "/api/admin/hide", { method: "POST", headers: ADMIN, body: { kind: "v", id: 18, reason: "other" } });
  const q = await getJson(w, "/api/admin/queue", { headers: ADMIN });
  assert.equal(q.res.status, 200);
  assert.deepEqual(
    q.body.items.map((i) => [i.kind, i.id, i.reason, i.sources, i.reported]),
    [["v", 15, "reported", 3, true], ["v", 13, "language", 3, false], ["v", 12, "sources", 1, false], ["v", 11, "verdict", 3, false], ["p", 5, "language", 0, false]]
  );
  assert.deepEqual(Object.keys(q.body.items[0]).sort(), ["claim", "created_at", "gen", "id", "kind", "path", "reason", "reported", "sources", "verdict"]);
  // Approving one takes it out of the queue and into the feed.
  await review(w, "v", 12, { state: "approve" });
  assert.deepEqual((await getJson(w, "/api/admin/queue", { headers: ADMIN })).body.items.map((i) => i.id), [15, 13, 11, 5]);
  assert.deepEqual(await feedIds(w), [16, 12, 10]);
  assert.equal((await call(w, "/api/admin/queue")).status, 401);
});

// ------------------------------------------------------------------ rows mirrored before the migration

test("backfill: rows from before migration 0006 are computed by the cron, and by the next store of the row", async () => {
  const w = await mirrored({
    checks: [check(10), check(11, { post_id: "1851234567890123456" }), check(12, { verdict: "UNVERIFIABLE" }), check(13)],
    promises: [promise(5)],
  });
  // As the migration leaves existing rows: both new columns at their default.
  w.db.db.exec("UPDATE items SET listed = 0, listed_rule = 0");
  await review(w, "v", 12, { state: "approve" }); // also moves the cache keys on
  assert.deepEqual(await feedIds(w), [12], "only the owner's approval lists a row that was never computed");
  assert.deepEqual(await feedIds(w, "p"), []);

  // The next store of a row brings it up to date, even when nothing else changed.
  const again = await upsertItem(w.db, { gen: "v1", kind: "v", dict: check(13), provisional: false });
  assert.equal(again.changed, true);
  assert.deepEqual([again.row.listed, again.row.listed_rule], [1, LISTING_RULE]);
  assert.deepEqual(await feedIds(w), [13, 12]);

  // The cron does the rest, without needing the chain.
  w.studio.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  w.deps.fetch = w.studio.fetch;
  const run = await scheduled(w.env, w.deps, makeCtx());
  assert.equal(run.relisted, 4, "every row that was still at rule 0");
  assert.deepEqual(w.db.all("SELECT kind, id, listed, listed_rule FROM items ORDER BY kind, id"), [
    { kind: "p", id: 5, listed: 1, listed_rule: LISTING_RULE },
    { kind: "v", id: 10, listed: 1, listed_rule: LISTING_RULE },
    { kind: "v", id: 11, listed: 1, listed_rule: LISTING_RULE },
    { kind: "v", id: 12, listed: 0, listed_rule: LISTING_RULE },
    { kind: "v", id: 13, listed: 1, listed_rule: LISTING_RULE },
  ]);
  assert.deepEqual(await feedIds(w), [13, 12, 11, 10]);
  assert.deepEqual(await feedIds(w, "p"), [5]);
  const xml = await sitemap(w);
  for (const p of ["/v/10<", "/v/11<", "/v/12<", "/v/13<", "/p/5<"]) assert.ok(xml.includes(p), p);
  // Nothing left to do: the next run touches no row.
  assert.equal((await scheduled(w.env, w.deps, makeCtx())).relisted, 0);
  assert.equal(await refreshListing(w.db), 0);
});

test("backfill: works through a large backlog in steps, newest first, and leaves the owner's columns alone", async () => {
  const w = await mirrored({ checks: Array.from({ length: 12 }, (_, i) => check(10 + i)) });
  w.db.db.exec("UPDATE items SET listed = 0, listed_rule = 0; UPDATE items SET reviewed = -1 WHERE id = 21; UPDATE items SET hidden = 1 WHERE id = 20");
  assert.equal(await refreshListing(w.db, 5), 5);
  assert.deepEqual(w.db.all("SELECT id FROM items WHERE listed_rule = ? ORDER BY id", LISTING_RULE).map((r) => r.id), [17, 18, 19, 20, 21]);
  assert.equal(await refreshListing(w.db, 5), 5);
  assert.equal(await refreshListing(w.db, 5), 2);
  assert.equal(await refreshListing(w.db, 5), 0);
  assert.deepEqual(w.db.all("SELECT id, reviewed, hidden, listed FROM items WHERE id IN (20, 21) ORDER BY id"), [
    { id: 20, reviewed: 0, hidden: 1, listed: 1 },
    { id: 21, reviewed: -1, hidden: 0, listed: 1 },
  ]);
});

// ------------------------------------------------------------------ page sizes

test("the home page asks for 20 rows and load more pages on; /api/feed defaults to 20 and stops at 50", async () => {
  const { FEED_PAGE } = await import("../src/views/home.js");
  assert.equal(FEED_PAGE, 20);
  assert.deepEqual([FEED_DEFAULT, FEED_MAX], [20, 50]);
  const w = await mirrored({ checks: Array.from({ length: 55 }, (_, i) => check(100 + i)) });
  const first = (await getJson(w, `/api/feed?kind=v&limit=${FEED_PAGE}`)).body;
  assert.equal(first.items.length, 20);
  assert.deepEqual([first.items[0].id, first.next], [154, 135]);
  const second = (await getJson(w, `/api/feed?kind=v&limit=${FEED_PAGE}&before=${first.next}`)).body;
  assert.deepEqual([second.items.length, second.items[0].id, second.next], [20, 134, 115]);
  const third = (await getJson(w, `/api/feed?kind=v&limit=${FEED_PAGE}&before=${second.next}`)).body;
  assert.deepEqual([third.items.length, third.next], [15, null]);
  assert.equal((await getJson(w, "/api/feed")).body.items.length, 20, "the default");
  assert.equal((await getJson(w, "/api/feed?limit=500")).body.items.length, 50, "the ceiling");
});

test("admin script: approve, unlist and auto all go to the review route with a state", async () => {
  const { plan } = await import("../scripts/admin.mjs");
  for (const state of ["approve", "unlist", "auto"]) {
    assert.deepEqual(plan(["https://outvoted.example", state, "v", "12"]), {
      url: "https://outvoted.example/api/admin/review", method: "POST", auth: true, body: { kind: "v", id: 12, state },
    });
    assert.ok(plan(["https://outvoted.example", state, "v"]).error, `${state} needs an id`);
  }
  assert.deepEqual(plan(["https://outvoted.example", "review", "p", "3"]).body, { kind: "p", id: 3 }, "review still approves");
});

// ------------------------------------------------------------------ review findings (regressions)

test("sources: one page counts once however its link is written, and only one requester link counts", () => {
  const u = (id, url) => ({ id, url });
  assert.equal(sourceCount([u("N1", "https://example.org/a#1"), u("N2", "https://example.org/a#2"), u("N3", "https://example.org/a#3")]), 1);
  assert.equal(sourceCount([u("N1", "https://example.org/a"), u("N2", "http://example.org/a"), u("W1", "https://www.example.org/a/")]), 1);
  assert.equal(sourceCount([u("N1", "https://example.org/a?utm_source=x"), u("N2", "https://example.org/a?fbclid=1"), u("N3", "https://example.org/a")]), 1);
  assert.equal(sourceCount([u("N1", "https://example.org/watch?v=1"), u("N2", "https://example.org/watch?v=2")]), 2, "a query that names the page still counts");
  // The requester's own links (U1 to U3): three variants of one page, or three pages, count once.
  const own = [u("U1", "https://example.org/a?x=1"), u("U2", "https://example.org/a?x=2"), u("U3", "https://example.org/a?x=3")];
  assert.equal(sourceCount(own), 1);
  assert.equal(sourceCount([u("N1", "https://example.com/found"), ...own]), 2);
  assert.equal(sourceCount([u("N1", "https://example.com/found"), u("N2", "https://example.net/found"), ...own]), 3);
  assert.equal(sourceCount([u("N1", "https://example.org/a?x=1"), u("N2", "https://example.net/b"), u("U1", "https://example.org/a?x=1")]), 2, "a link both found and supplied is one page");
  const row = (list) => ({ kind: "v", status: "TRUE", provisional: 0, data: JSON.stringify(check(1, { sources: list })) });
  assert.equal(listing(row([u("N1", "https://example.com/found"), ...own])).reason, "sources");
  assert.equal(listing(row([u("N1", "https://example.com/found"), u("N2", "https://example.net/found"), ...own])).listed, true);
});

test("reports: who counts as a different reporter", async () => {
  const w = await mirrored({ checks: [check(10), check(11), check(12), check(13)] });
  const send = (id, ip, ua = "Mozilla/5.0 test") =>
    call(w, "/api/report", { method: "POST", headers: { "cf-connecting-ip": ip, "user-agent": ua }, body: { kind: "v", id, category: "other" } });
  // The same address with another browser, and another address inside the same IPv6 /64: one reporter.
  await send(10, "203.0.113.1", "agent a");
  await send(10, "203.0.113.1", "agent b");
  await send(11, "2001:db8:1:2::1", "agent a");
  await send(11, "2001:db8:1:2::2", "agent b");
  assert.deepEqual(await feedIds(w), [13, 12, 11, 10]);
  // Two lines: two reporters.
  await send(11, "2001:db8:1:3::1");
  assert.deepEqual(await feedIds(w), [13, 12, 10]);
  assert.equal((await robots(w, "/v/11")).header, "noindex");
  assert.equal((await robots(w, "/v/10")).header, null);
  // Rows without a line hash (stored before migration 0004) count by their visitor hash.
  const old = w.db.db.prepare("INSERT INTO reports (gen, kind, item_id, category, note, created_at, reporter_day_hash, address_day_hash) VALUES ('v1', 'v', ?, 'other', '', ?, ?, ?)");
  const at = new Date().toISOString();
  old.run(12, at, "visitor-a", null);
  old.run(12, at, "visitor-a", "");
  old.run(13, at, "visitor-a", null);
  old.run(13, at, "visitor-b", "");
  await upsertItem(w.db, { gen: "v1", kind: "v", dict: check(14), provisional: false }); // any change refreshes the cached lists
  assert.deepEqual(await feedIds(w), [14, 12, 10]);
  const r = (await getJson(w, "/api/admin/reports", { headers: ADMIN })).body.items;
  const counts = (id) => { const x = r.find((i) => i.id === id); return [x.reports_for_item, x.reporters_for_item]; };
  assert.deepEqual([10, 11, 12, 13].map(counts), [[2, 1], [3, 2], [2, 1], [2, 2]]);
  assert.deepEqual((await getJson(w, "/api/admin/queue", { headers: ADMIN })).body.items.map((i) => [i.id, i.reason, i.reported]), [[13, "reported", true], [11, "reported", true]]);
});

test("reports: one IPv6 line cannot report its way through the feed by changing its address for every request", async () => {
  const { REPORTS_PER_ADDRESS_PER_DAY } = await import("../worker/moderation.js");
  const w = await mirrored({ checks: Array.from({ length: 15 }, (_, i) => check(100 + i)) });
  assert.equal((await feedIds(w)).length, 15);
  const got = [];
  for (let i = 0; i < 15; i++) {
    const res = await call(w, "/api/report", {
      method: "POST",
      headers: { "cf-connecting-ip": `2001:db8:1:2::${(i + 1).toString(16)}`, "user-agent": `Mozilla/5.0 agent ${i}` },
      body: { kind: "v", id: 100 + i, category: "other" },
    });
    got.push(res.status);
  }
  assert.equal(got.filter((s) => s === 201).length, REPORTS_PER_ADDRESS_PER_DAY);
  assert.deepEqual(got.slice(REPORTS_PER_ADDRESS_PER_DAY), Array(15 - REPORTS_PER_ADDRESS_PER_DAY).fill(429));
  assert.equal((await feedIds(w)).length, 15, "one line is one reporter: nothing left the feed");
  // With a second line reporting everything it may, at most that many items leave in a day.
  for (let i = 0; i < 15; i++) {
    await call(w, "/api/report", { method: "POST", headers: { "cf-connecting-ip": "198.51.100.200", "user-agent": `Mozilla/5.0 other ${i}` }, body: { kind: "v", id: 100 + i, category: "other" } });
  }
  assert.equal((await feedIds(w)).length, 15 - REPORTS_PER_ADDRESS_PER_DAY);
  // Another line is not affected.
  assert.equal((await report(w, "v", 114, "2001:db8:1:3::1")).status, 201);
});

test("reports: only the report that makes an item count as reported moves the cache keys on", async () => {
  const w = await mirrored({ checks: [check(10), check(11)] });
  const drev = () => Number(w.db.all("SELECT value FROM settings WHERE key = 'drev'")[0].value);
  const before = drev();
  assert.equal((await report(w, "v", 10, "203.0.113.1")).status, 201);
  assert.equal((await report(w, "v", 10, "203.0.113.1")).status, 201);
  assert.equal(drev(), before, "one reporter: the lists did not change");
  assert.equal((await report(w, "v", 10, "203.0.113.2")).status, 201);
  assert.equal(drev(), before + 1, "the second reporter takes the item off the lists");
  assert.equal((await report(w, "v", 10, "203.0.113.3")).status, 201);
  assert.equal((await report(w, "v", 10, "203.0.113.2")).status, 201);
  assert.equal(drev(), before + 1, "the lists did not change again");
  assert.equal((await report(w, "v", 11, "203.0.113.2")).status, 201);
  assert.equal(drev(), before + 1);
  assert.equal((await report(w, "v", 11, "203.0.113.3")).status, 201);
  assert.equal(drev(), before + 2);
});

test("the queue leaves out rows the current rule has not computed yet, and never calls an unreported row reported", async () => {
  const w = await mirrored({ checks: [check(10), check(11, { verdict: "UNVERIFIABLE" }), check(12)] });
  w.db.db.exec("UPDATE items SET listed = 0, listed_rule = 0"); // as right after the migration, or after LISTING_RULE was raised
  await reportEnough(w, "v", 12);
  await report(w, "v", 10); // one reporter does not put a row in the queue
  const queue = async () => (await getJson(w, "/api/admin/queue", { headers: ADMIN })).body.items.map((i) => [i.id, i.reason, i.reported]);
  assert.deepEqual(await queue(), [[12, "reported", true]]);
  assert.equal(await refreshListing(w.db), 3);
  assert.deepEqual(await queue(), [[12, "reported", true], [11, "verdict", false]]);
});

// ------------------------------------------------------------------ review findings on the listing filter

const HASH = (n) => `0x${n.toString(16).padStart(2, "0").repeat(32)}`;
const flags = async (w, kind, id, gen = "v1") => {
  const r = await getRow(w.db, gen, kind, id);
  return [r.provisional, r.listed, r.listed_rule];
};
const queueRows = async (w) => (await getJson(w, "/api/admin/queue", { headers: ADMIN })).body.items;

test("cron: a provisional check whose transaction the chain does not know counts as final once it is old, and is listed", async () => {
  const w = await mirrored();
  // 0xab... is a hash the fake Studio has never seen (a reset network, or another network's row).
  await upsertItem(w.db, { gen: "v1", kind: "v", dict: check(10), provisional: true, tx_hash: HASH(0xab) });
  const fresh = new Date().toISOString();
  await upsertItem(w.db, { gen: "v1", kind: "v", dict: check(11, { created_at: fresh }), provisional: true, tx_hash: HASH(0xac) });
  assert.deepEqual(await flags(w, "v", 10), [1, 0, LISTING_RULE]);
  const run = await scheduled(w.env, w.deps, makeCtx());
  assert.deepEqual(run.errors, []);
  assert.deepEqual(await flags(w, "v", 10), [0, 1, LISTING_RULE], "old and unknown to the chain: final, so the rule lists it");
  assert.deepEqual(await flags(w, "v", 11), [1, 0, LISTING_RULE], "a recent one keeps waiting");
  assert.ok((await feedIds(w)).includes(10));
  assert.ok(!(await feedIds(w)).includes(11));
  assert.deepEqual(await robots(w, "/v/10"), { status: 200, header: null, meta: false });
});

test("cron: a transaction the chain knows and has not finalized is not guessed final, however old the row", async () => {
  const w = await mirrored();
  const accepted = [...w.studio.byHash.values()].find((t) => t.status === "ACCEPTED");
  await upsertItem(w.db, { gen: "v1", kind: "v", dict: check(10), provisional: true, tx_hash: accepted.hash });
  await scheduled(w.env, w.deps, makeCtx());
  await scheduled(w.env, w.deps, makeCtx());
  assert.deepEqual(await flags(w, "v", 10), [1, 0, LISTING_RULE]);
});

test("cron: provisional rows whose status read fails go to the back of the line and do not block the others", async () => {
  const w = await mirrored();
  await scheduled(w.env, w.deps, makeCtx()); // mirrors the chain's check 1 with its transaction (FINALIZED in the fixtures)
  const one = await getRow(w.db, "v1", "v", 1);
  assert.ok(one.tx_hash);
  assert.equal(one.listed, 1);
  const failing = new Set();
  for (let i = 0; i < 8; i++) {
    failing.add(HASH(0xb0 + i));
    await upsertItem(w.db, { gen: "v1", kind: "v", dict: check(10 + i), provisional: true, tx_hash: HASH(0xb0 + i) });
  }
  // The eight are first in line; check 1 waits behind them, as when its visitor closed the tab.
  w.db.db.exec("UPDATE items SET checked_at = '2026-11-01T00:00:00.000Z' WHERE id >= 10");
  w.db.db.exec("UPDATE items SET provisional = 1, listed = 0, checked_at = '2026-11-02T00:00:00.000Z' WHERE kind = 'v' AND id = 1");
  const real = w.deps.fetch;
  w.deps.fetch = async (input, init = {}) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    if (body?.method === "gen_getTransactionStatus" && failing.has(String(body.params[0]).toLowerCase())) {
      return Response.json({ jsonrpc: "2.0", id: body.id, error: { code: -32603, message: "Internal error" } });
    }
    return real(input, init);
  };
  const first = await scheduled(w.env, w.deps, makeCtx());
  assert.equal(first.errors.filter((e) => e.startsWith("status")).length, 8);
  const second = await scheduled(w.env, w.deps, makeCtx());
  assert.equal(second.finalized, 1, "check 1 got its turn on the second run");
  assert.deepEqual(await flags(w, "v", 1), [0, 1, LISTING_RULE]);
  assert.ok((await feedIds(w)).includes(1));
});

test("a stored listed flag that went stale (a row an older Worker changed during a rollback) is corrected by the cron, both ways", async () => {
  const w = await mirrored({ checks: [check(10, { __provisional: true }), check(11), check(12), check(13, { verdict: "UNVERIFIABLE" })] });
  assert.deepEqual(await feedIds(w), [12, 11]);
  // What an older Worker writes when it finalizes check 10 and stores a new verdict for check 11:
  // data, status and provisional, never listed or listed_rule.
  const at = new Date().toISOString();
  w.db.db.prepare("UPDATE items SET provisional = 0, updated_at = ?, checked_at = ? WHERE kind = 'v' AND id = 10").run(at, at);
  w.db.db
    .prepare("UPDATE items SET status = 'UNVERIFIABLE', data = ?, updated_at = ?, checked_at = ? WHERE kind = 'v' AND id = 11")
    .run(JSON.stringify(check(11, { verdict: "UNVERIFIABLE", lang: "en" })), at, at);
  assert.deepEqual(await flags(w, "v", 10), [0, 0, LISTING_RULE]);
  assert.deepEqual(await flags(w, "v", 11), [0, 1, LISTING_RULE]);
  // Until the cron has been round, the queue does not show the listable row with a made-up reason.
  assert.deepEqual((await queueRows(w)).map((i) => [i.id, i.reason, i.reported]), [[13, "verdict", false]]);

  assert.equal(await refreshListing(w.db), 0, "the rule number is current, so the first pass finds nothing");
  const run = await scheduled(w.env, w.deps, makeCtx());
  assert.equal(run.relist_fixed, 2);
  assert.deepEqual(run.errors, []);
  assert.deepEqual(await flags(w, "v", 10), [0, 1, LISTING_RULE]);
  assert.deepEqual(await flags(w, "v", 11), [0, 0, LISTING_RULE]);
  const ids = await feedIds(w);
  assert.ok(ids.includes(10) && ids.includes(12) && !ids.includes(11), `feed ${ids}`);
  // The page flag and the lists agree again.
  const xml = await sitemap(w);
  assert.ok(xml.includes("/v/10<") && !xml.includes("/v/11<"));
  assert.deepEqual(await robots(w, "/v/10"), { status: 200, header: null, meta: false });
  assert.deepEqual(await robots(w, "/v/11"), { status: 200, header: "noindex", meta: true });
  // (check 2 is the chain's own second check, which the cron mirrored: it has too few sources)
  assert.deepEqual((await queueRows(w)).map((i) => [i.id, i.reason]), [[13, "verdict"], [11, "verdict"], [2, "sources"]]);
  assert.equal((await scheduled(w.env, w.deps, makeCtx())).relist_fixed, 0);
});

test("the listing audit goes round the table in slices, changes only wrong flags and leaves the owner's columns alone", async () => {
  const w = await mirrored({ checks: Array.from({ length: 7 }, (_, i) => check(10 + i)) });
  w.db.db.exec("UPDATE items SET listed = 0 WHERE id IN (10, 13, 16); UPDATE items SET reviewed = -1 WHERE id = 13; UPDATE items SET hidden = 1 WHERE id = 16");
  const drev = () => Number(w.db.all("SELECT value FROM settings WHERE key = 'drev'")[0]?.value || 1);
  const cursor = () => Number(w.db.all("SELECT value FROM settings WHERE key = 'listing_cursor'")[0]?.value || 0);
  const before = drev();
  assert.equal(await auditListing(w.db, 3), 1); // 10, 11, 12
  assert.ok(cursor() > 0);
  assert.equal(drev(), before + 1, "a corrected flag moves the cache keys on");
  assert.equal(await auditListing(w.db, 3), 1); // 13, 14, 15
  assert.equal(await auditListing(w.db, 3), 1); // 16, and the end: start again
  assert.equal(cursor(), 0);
  const settled = drev();
  assert.equal(await auditListing(w.db, 3), 0);
  assert.equal(await auditListing(w.db, 100), 0);
  assert.equal(drev(), settled, "nothing wrong: nothing written but the place");
  assert.deepEqual(w.db.all("SELECT id, listed, reviewed, hidden FROM items WHERE id IN (10, 13, 16) ORDER BY id"), [
    { id: 10, listed: 1, reviewed: 0, hidden: 0 },
    { id: 13, listed: 1, reviewed: -1, hidden: 0 },
    { id: 16, listed: 1, reviewed: 0, hidden: 1 },
  ]);
  // Rows an older rule computed are the first pass's work, not the audit's.
  w.db.db.exec("UPDATE items SET listed = 0, listed_rule = 0 WHERE id = 12");
  assert.equal(await auditListing(w.db, 100), 0);
  assert.equal(await refreshListing(w.db), 1);
});

test("the cron's listing queries use the index: an idle run does not scan the items table", async () => {
  const w = await mirrored({ checks: [check(10), check(11)] });
  const seen = [];
  const prepare = w.db.prepare.bind(w.db);
  w.db.prepare = (sql) => {
    seen.push(sql);
    return prepare(sql);
  };
  await refreshListing(w.db);
  await auditListing(w.db);
  w.db.prepare = prepare;
  const selects = seen.filter((s) => /^\s*SELECT\b[\s\S]*\bFROM items\b/.test(s));
  assert.equal(selects.length, 2);
  for (const sql of selects) {
    const plan = w.db.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array(sql.includes("?2") ? 2 : 3).fill(1)).map((r) => r.detail);
    assert.ok(plan.length > 0);
    assert.ok(plan.every((d) => !/^SCAN items\b(?!.*USING)/.test(d)), `no full scan: ${plan.join(" | ")}`);
    assert.ok(plan.some((d) => d.includes("items_listed_rule")), `uses the index: ${plan.join(" | ")}`);
  }
});

test("the queue shows promises too: one that two visitors reported, and one the word list keeps off the lists", async () => {
  const w = await mirrored({
    checks: [check(10)],
    promises: [promise(10), promise(11), promise(12, { text: `I will stop being a ${WHOLE}` }), promise(13, { status: "KEPT", settled_at: AT })],
  });
  assert.deepEqual((await queueRows(w)).map((i) => [i.kind, i.id, i.reason]), [["p", 12, "language"]]);
  await reportEnough(w, "p", 10);
  await report(w, "p", 11); // one reporter changes nothing
  assert.deepEqual(await feedIds(w, "p"), [13, 11]);
  assert.deepEqual((await robots(w, "/p/10")).header, "noindex");
  const q = await queueRows(w);
  assert.deepEqual(
    q.map((i) => [i.kind, i.id, i.path, i.reason, i.reported, i.verdict]),
    [["p", 12, "/p/12", "language", false, "OPEN"], ["p", 10, "/p/10", "reported", true, "OPEN"]]
  );
  assert.equal(q[1].claim, promise(10).text);
  assert.deepEqual(await feedIds(w), [10], "the check with the same id is untouched");
  // The owner's decision takes each out of the queue.
  await review(w, "p", 10, { state: "approve" });
  await review(w, "p", 12, { state: "unlist" });
  assert.deepEqual(await queueRows(w), []);
  assert.deepEqual(await feedIds(w, "p"), [13, 11, 10]);
});

test("review: an empty, null or mistyped state or reviewed value is refused and never overwrites an unlist", async () => {
  const w = await mirrored({ checks: [check(10)] });
  const reviewed = async () => (await getRow(w.db, "v1", "v", 10)).reviewed;
  await review(w, "v", 10, { state: "unlist" });
  assert.equal(await reviewed(), UNLISTED);
  for (const body of [
    { state: "" }, { state: null }, { state: "Unlist" }, { state: "hide" }, { state: -1 }, { state: ["approve"] }, { state: "", reviewed: true },
    { reviewed: 0 }, { reviewed: 1 }, { reviewed: "no" }, { reviewed: null }, { reviewed: "" },
  ]) {
    const { res, body: answer } = await review(w, "v", 10, body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(answer.error, "bad_request");
    assert.equal(await reviewed(), UNLISTED, JSON.stringify(body));
  }
  assert.deepEqual(await feedIds(w), []);
  // What stays: the documented forms, and the older command that sends only kind and id.
  assert.equal((await review(w, "v", 10, { reviewed: false })).body.state, "auto");
  assert.equal((await review(w, "v", 10, { reviewed: "true" })).body.state, "approve");
  assert.equal((await review(w, "v", 10, { state: "unlist" })).body.state, "unlist");
  assert.equal((await review(w, "v", 10)).body.state, "approve");
  assert.equal(await reviewed(), APPROVED);
});

test("the queue lists only rows the site serves: a stale generation's row with the same id stays out", async () => {
  const w = await mirrored({ checks: [check(10, { verdict: "UNVERIFIABLE" })] });
  // A closed generation none of whose ids is served (the live one starts at 1), holding its own check 10.
  w.db.db
    .prepare("INSERT INTO generations (gen, network, address, first_id, last_id, created_at) VALUES ('test0', 'studionet', ?, 1, 500, ?)")
    .run("0x00000000000000000000000000000000000000Aa", AT);
  await upsertItem(w.db, { gen: "test0", kind: "v", dict: check(10, { verdict: "UNVERIFIABLE", claim: "A claim of the stale generation, sample." }), provisional: false });
  await upsertItem(w.db, { gen: "test0", kind: "p", dict: promise(7, { text: `I will stop being a ${WHOLE}` }), provisional: false });
  assert.deepEqual((await queueRows(w)).map((i) => [i.gen, i.kind, i.id, i.reason]), [["v1", "v", 10, "verdict"]]);
  // approve acts on the row the queue showed
  assert.equal((await review(w, "v", 10, { state: "approve" })).body.gen, "v1");
  assert.deepEqual(await queueRows(w), []);
});
