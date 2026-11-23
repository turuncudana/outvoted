// Regressions for the fixes made after the pre-launch review of the live site:
//  1. the server page names a contract link a contract, not a transaction;
//  2. "no such id" inside the slack window is remembered in the edge cache, across isolates;
//  3. the contract's own words ONGOING, ONCE and NOT_YET read as plain words in a promise's text;
//  4. a second opinion replaces the check before it on the public lists (feed, sitemap);
//  5. a validator that timed out is counted and drawn wherever the vote is printed;
//  6. the wait screen promises no number of validators;
//  7. "already checked" lookups answer with the current generation only.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { handle, jurySig, resetState } from "../worker/api.js";
import { readLimiter } from "../worker/chain.js";
import { MISSING_MEMO_MS, upsertItem } from "../worker/mirror.js";
import * as ssr from "../worker/ssr.js";
import { CARD_VERSION, checkCard, promiseCard } from "../worker/card.js";
import { plainKinds, promiseReasoning, unlabel, voteLine, voteShort, votePanel } from "../shared/copy.js";
import { readFileSync } from "node:fs";
import { L } from "../src/copy.js";
import { MAX_TWEET, replyText, shareBody, shareText, tweetLength } from "../src/share.js";
import { renderCheck } from "../src/views/check.js";
import { renderPromise } from "../src/views/promise.js";
import { renderWait } from "../src/views/tx.js";
import { tallyHtml } from "../src/views/common.js";
import { normalizeConfig } from "../src/api.js";
import { CONFIG, OLD, makeCtx, world } from "./worker-shim.test.mjs";

beforeEach(() => {
  resetState();
  readLimiter.reset();
});

async function call(w, path, { headers = {} } = {}) {
  const ctx = makeCtx();
  const req = new Request(`https://worker.test${path}`, { headers: { "user-agent": "Mozilla/5.0 test", "cf-connecting-ip": "198.51.100.7", ...headers } });
  const res = await handle(req, w.env, ctx, w.deps);
  await ctx.flush();
  return res;
}
const getJson = async (w, path) => {
  const res = await call(w, path);
  return { res, body: await res.json() };
};

const sources = (n) => Array.from({ length: n }, (_, i) => ({ id: `N${i + 1}`, title: `Source ${i + 1}`, outlet: "Example", url: `https://example.org/source-${i + 1}` }));
const AT = "2026-11-01T10:00:00.000000+00:00"; // old enough to be final when no transaction is known
const check = (id, o = {}) => ({
  id, post_id: "", claim: `Water boils at 100 degrees Celsius at sea level, sample ${id}.`, verdict: "TRUE", summary: "True: sample.",
  reasoning: "Sample.", sources: sources(3), prev_id: 0, requested_by: "0x6A23bD7691F13D92f1F285DD17F7001A09e434E1", created_at: AT, ...o,
});
const VENUS = "A day on Venus is longer than a year on Venus.";

async function mirrored(checks = []) {
  const w = world();
  assert.equal((await call(w, "/api/config")).status, 200);
  for (const d of checks) await upsertItem(w.db, { gen: "v1", kind: "v", dict: d, provisional: false });
  return w;
}
const feedIds = async (w, query = "") => (await getJson(w, `/api/feed?kind=v${query}`)).body.items.map((i) => i.id);

const seat = (role, vote) => ({ role, vote, disagreed_at: null, note: null, setup: null });
// The live panel of /v/300012: five seats, four agreed, one ran out of time.
const TIMED_OUT = {
  agreed: 4, disagreed: 0, not_needed: 0, timed_out: 1, errors: 0, voted: 4, seats: 5, rounds_count: 1, rotations: 0,
  rounds: [{ result: "accepted", seats: [seat("proposer", "agreed"), seat("validator", "agreed"), seat("validator", "timed_out"), seat("validator", "agreed"), seat("validator", "agreed")] }],
};
const CLEAN = { agreed: 3, disagreed: 1, not_needed: 1, timed_out: 0, errors: 0, voted: 4, seats: 5, rounds_count: 2, rotations: 1, rounds: [] };

// ------------------------------------------------------------------ 1. the explorer link's label

test("1: the server page calls the link a transaction only when it is one", () => {
  const base = { kind: "v", id: 5, claim: "Sample claim.", verdict: "TRUE", summary: "True: sample.", reasoning: "Sample.", sources: [], created_at: AT, jury: null };
  const contract = ssr.article({ ...base, explorer_url: `https://explorer-bradbury.genlayer.com/address/0x${"ab".repeat(20)}` });
  assert.match(contract, /<p class="ssr-explorer"><a href="[^"]+\/address\/0x[^"]+"[^>]*>See the contract on GenLayer&#39;s explorer<\/a><\/p>/);
  assert.ok(!contract.includes("See the transaction"));
  const tx = ssr.article({ ...base, explorer_url: `https://explorer-bradbury.genlayer.com/tx/0x${"cd".repeat(32)}` });
  assert.match(tx, /<p class="ssr-explorer"><a href="[^"]+\/tx\/0x[^"]+"[^>]*>See the transaction on GenLayer&#39;s explorer<\/a><\/p>/);
  assert.equal(ssr.isTxUrl(`https://x.test/tx/0x${"cd".repeat(32)}`), true);
  assert.equal(ssr.isTxUrl(`https://x.test/tx/0x${"cd".repeat(20)}`), false);
});

test("1: a mirrored check without a stored transaction links the contract under the contract's name", async () => {
  const w = await mirrored([check(10)]);
  const html = await (await call(w, "/v/10")).text();
  assert.match(html, /\/address\/0x[0-9a-fA-F]{40}"[^>]*>See the contract on GenLayer&#39;s explorer</);
  assert.ok(!html.includes("See the transaction"));
});

// ------------------------------------------------------------------ 2. "no such id", shared

test("2: an id the contract does not have is read once, then answered from the edge cache by every isolate", async () => {
  const w = await mirrored([check(1), check(2)]);
  await w.db.prepare("UPDATE generations SET stats = ?, stats_at = ?").bind(JSON.stringify({ checks: 2, promises: 0 }), new Date().toISOString()).run();
  const before = w.studio.calls.gen_call;
  assert.equal((await call(w, "/api/v/4")).status, 404);
  assert.equal(w.studio.calls.gen_call, before + 1, "one contract read decides");
  const note = w.cache.keys().filter((k) => k.includes("/__cache/miss/v/4"));
  assert.equal(note.length, 1, "the answer is noted in the edge cache");
  assert.match(note[0], /gen=v1/);
  assert.match(w.cache.map.get(note[0]).headers.find(([k]) => k === "cache-control")[1], new RegExp(`max-age=${MISSING_MEMO_MS / 1000}\\b`));
  // Another isolate: nothing in memory, the same edge cache.
  resetState();
  readLimiter.reset();
  for (const path of ["/api/v/4", "/v/4", "/og/v/4.png"]) {
    const res = await call(w, path);
    assert.equal(res.status, 404, path);
    assert.equal(res.headers.get("cache-control"), "public, max-age=10", path);
  }
  assert.equal(w.studio.calls.gen_call, before + 1, "no further contract read");
  // Promises have their own note, and a mirrored id never meets one.
  assert.equal(w.cache.keys().some((k) => k.includes("/__cache/miss/p/")), false);
  assert.equal((await call(w, "/api/v/2")).status, 200);
});

test("2: the note is tied to the contract's count, so an id created since is read again", async () => {
  const w = await mirrored([check(1), check(2)]);
  const stats = (n) => w.db.prepare("UPDATE generations SET stats = ?, stats_at = ?").bind(JSON.stringify({ checks: n, promises: 0 }), new Date().toISOString()).run();
  await stats(2);
  assert.equal((await call(w, "/api/v/3")).status, 404);
  const calls = w.studio.calls.gen_call;
  resetState();
  readLimiter.reset();
  await stats(3); // the contract now counts three checks
  const res = await call(w, "/api/v/3");
  assert.notEqual(res.status, 404, "never a remembered 404 for an id within the count");
  assert.equal(w.studio.calls.gen_call, calls + 1, "the id is read afresh");
});

test("2: without a cache the answer is the same, only not shared", async () => {
  const w = await mirrored([check(1)]);
  await w.db.prepare("UPDATE generations SET stats = ?, stats_at = ?").bind(JSON.stringify({ checks: 1, promises: 0 }), new Date().toISOString()).run();
  w.deps.cache = () => null;
  assert.equal((await call(w, "/api/v/3")).status, 404);
  assert.equal((await call(w, "/api/v/1")).status, 200);
});

// ------------------------------------------------------------------ 3. internal words in plain words

const ONGOING_TEXT = "The page is online, the ONGOING nature of this promise means it must stay online until the deadline passes.";

test("3: ONGOING, ONCE and NOT_YET read as plain words, with a capital at the start of a sentence", () => {
  assert.equal(plainKinds(ONGOING_TEXT), "The page is online, the ongoing nature of this promise means it must stay online until the deadline passes.");
  assert.equal(plainKinds("ONCE promises are judged one time. NOT_YET applies here. It is NOT_YET due, an ONCE promise."), "Once promises are judged one time. Not yet applies here. It is not yet due, an once promise.");
  assert.equal(plainKinds("ONGOING."), "Ongoing.");
  // Other words in capitals, and longer words that hold one, stay as written.
  assert.equal(plainKinds("NASA and UNESCO said so; ONCEOVER, NOT_YET_DUE and KONCE stay."), "NASA and UNESCO said so; ONCEOVER, NOT_YET_DUE and KONCE stay.");
  assert.equal(plainKinds(""), "");
  assert.equal(plainKinds(null), "");
  assert.equal(promiseReasoning("Kept: the ONGOING promise holds."), "the ongoing promise holds.");
  // unlabel alone is unchanged: a check's summary is not rewritten.
  assert.equal(unlabel("True: ONCE is a word."), "ONCE is a word.");
});

test("3: the promise page, the server page, the description tags and the share text all show the plain words", () => {
  const p = {
    kind: "p", id: 300001, maker: "0xFBFeA7Eeeb4C2c9F63c6bd7A92CEC21d08B83f34", handle: "", handle_verified: false, text: "I will keep the status page online, ONCE and for all",
    proof_url: "https://example.org/status", deadline: "2026-12-31", status: "KEPT", reasoning: ONGOING_TEXT, evidence_urls: [],
    created_at: AT, settled_at: AT, jury: null, provisional: false, explorer_url: "",
  };
  const config = normalizeConfig({ site_origin: "https://outvoted.example", explorer: "https://explorer-bradbury.genlayer.com", contract: `0x${"ab".repeat(20)}`, gen: "b4" }, "https://outvoted.example");
  const page = renderPromise(p, { L, config, now: Date.parse("2026-11-20T12:00:00Z") }, { now: Date.parse("2026-11-20T12:00:00Z") });
  assert.ok(page.includes("the ongoing nature of this promise"), "the app's page");
  assert.ok(!/\bONGOING\b/.test(page));
  const article = ssr.article(p);
  assert.ok(article.includes("the ongoing nature of this promise"), "the server page");
  assert.ok(!/\bONGOING\b/.test(article));
  const meta = ssr.itemMeta(p, { site: "https://outvoted.example" });
  assert.ok(meta.includes("the ongoing nature") && !/\bONGOING\b/.test(meta), "description, og and twitter tags");
  const share = shareBody(p);
  assert.ok(share.includes("the ongoing nature") && !/\bONGOING\b/.test(share), "the share text");
  // The promise's own words are the maker's: never rewritten.
  for (const out of [page, article, share]) assert.ok(out.includes("ONCE and for all"));
  // The share card prints no reasoning at all.
  assert.ok(!promiseCard(p, { domain: "outvoted.example" }).includes("nature of this promise"));
});

// ------------------------------------------------------------------ 4. second opinions on the lists

test("4: the feed and the sitemap show only the newest check of a chain; every page stays", async () => {
  const w = await mirrored([
    check(8), check(9, { claim: VENUS }), check(10), check(11), check(12), check(13, { claim: VENUS, prev_id: 9 }),
  ]);
  assert.deepEqual(await feedIds(w), [13, 12, 11, 10, 8]);
  const xml = await (await call(w, "/sitemap.xml")).text();
  assert.ok(xml.includes("/v/13<"));
  assert.ok(!xml.includes("/v/9<"), "the older check of the chain is not in the sitemap");
  for (const id of [8, 10, 11, 12]) assert.ok(xml.includes(`/v/${id}<`), `sitemap lists ${id}`);
  // Both pages answer, and so does the API.
  assert.equal((await call(w, "/api/v/9")).status, 200);
  const newest = await call(w, "/v/13");
  assert.equal(newest.status, 200);
  assert.equal(newest.headers.get("x-robots-tag"), null);
  const newestHtml = await newest.text();
  assert.doesNotMatch(newestHtml, /name="robots"/);
  assert.ok(!newestHtml.includes("ssr-newer"));
  // The older page is quiet and says where the newer check is, in the server's own HTML.
  const older = await call(w, "/v/9");
  assert.equal(older.status, 200);
  assert.equal(older.headers.get("x-robots-tag"), "noindex");
  const olderHtml = await older.text();
  assert.match(olderHtml, /<meta name="robots" content="noindex">/);
  assert.match(olderHtml, /<p class="ssr-newer"><a href="\/v\/13">Newer check of the same post or claim: #13<\/a><\/p>/);
  assert.match(olderHtml, /<link rel="canonical" href="https:\/\/outvoted\.test\/v\/9">/, "its own address, not another page's");
  assert.equal(L("second.newer", { id: 13 }), "Newer check of the same post or claim: #13", "the same words as the app's link");
});

test("4: paging stays right: full pages, the cursor, and no row twice or missing", async () => {
  // 12 checks, three of them replaced by a second opinion (3 by 7, 7 by 11, 5 by 9).
  const prev = { 7: 3, 11: 7, 9: 5 };
  const w = await mirrored(Array.from({ length: 12 }, (_, i) => check(i + 1, { prev_id: prev[i + 1] || 0 })));
  const want = [12, 11, 10, 9, 8, 6, 4, 2, 1];
  assert.deepEqual(await feedIds(w), want);
  const seen = [];
  let before = "";
  for (let page = 0; page < 10; page++) {
    const { body } = await getJson(w, `/api/feed?kind=v&limit=2${before}`);
    assert.ok(body.items.length <= 2);
    seen.push(...body.items.map((i) => i.id));
    if (!body.next) break;
    assert.equal(body.items.length, 2, "a page that has a next one is full");
    assert.equal(body.next, body.items[1].id);
    before = `&before=${body.next}`;
  }
  assert.deepEqual(seen, want);
  // A cursor on a replaced id works like any other.
  assert.deepEqual(await feedIds(w, "&before=7&limit=3"), [6, 4, 2]);
  assert.deepEqual((await getJson(w, "/api/feed?kind=v&before=2&limit=5")).body, { items: (await getJson(w, "/api/feed?kind=v&before=2&limit=5")).body.items, next: null });
  assert.deepEqual(await feedIds(w, "&before=2&limit=5"), [1]);
});

test("4: only a listed newer check replaces an older one, and promises are never compared with checks", async () => {
  const w = await mirrored([check(20, { claim: VENUS }), check(21, { claim: VENUS, prev_id: 20 })]);
  await upsertItem(w.db, {
    gen: "v1", kind: "p", provisional: false,
    dict: { id: 20, maker: "0xFBFeA7Eeeb4C2c9F63c6bd7A92CEC21d08B83f34", handle: "", text: "I will publish the bridge inspection report", proof_url: "https://example.org/report", deadline: "2026-12-31", status: "OPEN", reasoning: "", evidence_urls: [], created_at: AT },
  });
  await w.db.prepare("UPDATE items SET reviewed = 1 WHERE kind = 'p'").run();
  const bump = () => w.db.prepare("UPDATE settings SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'drev'").run();
  await bump();
  assert.deepEqual(await feedIds(w), [21]);
  assert.deepEqual((await getJson(w, "/api/feed?kind=p")).body.items.map((i) => i.id), [20], "promise 20 shares its number with check 20 and stays");
  assert.ok((await (await call(w, "/sitemap.xml")).text()).includes("/p/20<"));
  // The owner unlists the newer check: the older one is the listed answer again, and indexable.
  await w.db.prepare("UPDATE items SET reviewed = -1 WHERE kind = 'v' AND id = 21").run();
  await bump();
  assert.deepEqual(await feedIds(w), [20]);
  const older = await call(w, "/v/20");
  assert.equal(older.headers.get("x-robots-tag"), null);
  assert.ok(!(await older.text()).includes("ssr-newer"));
  assert.ok((await (await call(w, "/sitemap.xml")).text()).includes("/v/20<"));
  // Hidden: the same.
  await w.db.prepare("UPDATE items SET reviewed = 0, hidden = 1 WHERE kind = 'v' AND id = 21").run();
  await bump();
  assert.deepEqual(await feedIds(w), [20]);
});

test("4: a newer listed check replaces every older one of its chain, also past an unlisted one in the middle", async () => {
  // 1 <- 2 <- 3, and 4, 5 on their own.
  const w = await mirrored([check(1, { claim: VENUS }), check(2, { claim: VENUS, prev_id: 1 }), check(3, { claim: VENUS, prev_id: 2 }), check(4), check(5)]);
  const bump = () => w.db.prepare("UPDATE settings SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'drev'").run();
  assert.deepEqual(await feedIds(w), [5, 4, 3]);
  const quiet = async (id, newer) => {
    const res = await call(w, `/v/${id}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-robots-tag"), newer ? "noindex" : null, `robots of ${id}`);
    const html = await res.text();
    if (newer) assert.ok(html.includes(`<p class="ssr-newer"><a href="/v/${newer}">`), `${id} points to ${newer}`);
    else assert.ok(!html.includes("ssr-newer"), `${id} points nowhere`);
  };
  await quiet(1, 3); // the newest listed one of the chain, not just the next
  await quiet(2, 3);
  await quiet(3, 0);
  // The middle check leaves the lists in each of the ways it can: the chain still shows once.
  const ways = [
    "UPDATE items SET reviewed = -1 WHERE kind = 'v' AND id = 2", // the owner unlists it
    "UPDATE items SET reviewed = 0, listed = 0 WHERE kind = 'v' AND id = 2", // the automatic rule
    "UPDATE items SET listed = 1, hidden = 1 WHERE kind = 'v' AND id = 2", // hidden
  ];
  for (const sql of ways) {
    await w.db.prepare(sql).run();
    await bump();
    assert.deepEqual(await feedIds(w), [5, 4, 3], sql);
    const xml = await (await call(w, "/sitemap.xml")).text();
    assert.ok(xml.includes("/v/3<"), sql);
    assert.ok(!xml.includes("/v/1<") && !xml.includes("/v/2<"), sql);
    await quiet(1, 3);
    await quiet(3, 0);
  }
  // Paging over it: no row twice, none missing.
  assert.deepEqual(await feedIds(w, "&limit=2"), [5, 4]);
  assert.deepEqual(await feedIds(w, "&before=4&limit=2"), [3]);
  // The newest one leaves the lists too: nothing listed is left above 1, so 1 is the answer again.
  await w.db.prepare("UPDATE items SET reviewed = -1 WHERE kind = 'v' AND id = 3").run();
  await bump();
  assert.deepEqual(await feedIds(w), [5, 4, 1]);
  await quiet(1, 0);
  assert.ok((await (await call(w, "/sitemap.xml")).text()).includes("/v/1<"));
});

test("4: a loop in the chain data ends the walk", async () => {
  const w = await mirrored([check(1, { prev_id: 2 }), check(2, { prev_id: 1 }), check(3)]);
  assert.deepEqual(await feedIds(w), [3]);
  assert.equal((await call(w, "/v/1")).status, 200);
  assert.equal((await call(w, "/sitemap.xml")).status, 200);
});

test("4: the list queries take the parameters they are given, no more", async () => {
  const api = readFileSync(new URL("../worker/api.js", import.meta.url), "utf8");
  const chain = /const NEWEST_OF_CHAIN = `([^`]+)`/.exec(api)[1];
  assert.ok(!chain.includes("?"), "no bound parameter in the chain filter");
  assert.equal((api.match(/\$\{FEED_FILTER\} AND \$\{NEWEST_OF_CHAIN\}/g) || []).length, 2, "the feed and the sitemap use the same rule");
});

// ------------------------------------------------------------------ 5. a validator that timed out

test("5: four of five agreed and one timed out reads 4 of 5 everywhere the vote is printed", () => {
  assert.equal(votePanel(TIMED_OUT), 5);
  assert.equal(voteShort(TIMED_OUT), "4 of 5 validators agreed");
  assert.equal(voteLine(TIMED_OUT), "4 of 5 GenLayer validators agreed · 1 timed out");
  // The live panel of /v/300013: four seats, three agreed, one timed out.
  const four = { agreed: 3, disagreed: 0, not_needed: 0, timed_out: 1, errors: 0, voted: 3, seats: 4, rounds_count: 1 };
  assert.equal(voteShort(four), "3 of 4 validators agreed");
  assert.equal(voteLine(four), "3 of 4 GenLayer validators agreed · 1 timed out");
  // A validator whose run failed is counted the same way.
  assert.equal(voteLine({ agreed: 2, disagreed: 2, not_needed: 0, timed_out: 0, errors: 1, voted: 4, seats: 5, rounds_count: 1 }), "2 of 5 GenLayer validators agreed · 2 disagreed · 1 failed");
  // Panels without one read as before: "not needed" seats are named, not counted.
  assert.equal(voteLine(CLEAN), "3 of 4 GenLayer validators agreed · 1 disagreed · 1 not needed · 2 rounds");
  assert.equal(voteShort(CLEAN), "3 of 4 validators agreed");
  assert.equal(voteShort({ agreed: 3, voted: 4 }), "3 of 4 validators agreed", "a jury without the newer fields");
  assert.equal(voteLine(null), "");
  assert.equal(voteShort({}), "");

  const item = {
    kind: "v", id: 300012, post_id: "1234567890", claim: "The Eiffel Tower grows taller in summer.", verdict: "TRUE", summary: "True: the iron expands in the heat.",
    reasoning: "Sample.", sources: [], prev_id: 0, created_at: AT, jury: TIMED_OUT, provisional: false, explorer_url: "", gen: "b4",
  };
  // server page: the panel line and the description, og and twitter tags
  assert.equal(ssr.panelLine(item), "4 of 5 GenLayer validators agreed · 1 timed out");
  assert.ok(ssr.article(item).includes('<p class="ssr-panel">4 of 5 GenLayer validators agreed · 1 timed out</p>'));
  const meta = ssr.itemMeta(item, { site: "https://outvoted.example" });
  for (const tag of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
    const content = new RegExp(`<meta ${tag} content="([^"]*)">`).exec(meta)[1];
    assert.ok(content.includes("4 of 5 GenLayer validators agreed · 1 timed out."), tag);
  }
  assert.ok(!meta.includes("4 of 4"));
  // share text and reply text
  assert.equal(shareBody(item).split("\n")[1], "→ True · 4 of 5 validators agreed on GenLayer");
  assert.equal(replyText(item), "Second opinion on this post: True (4 of 5 validators agreed on GenLayer).");
  // the result page: the band's tally with a pip for every seat, and the panel with its seat row
  const config = normalizeConfig({ site_origin: "https://outvoted.example", explorer: "https://explorer-bradbury.genlayer.com", contract: `0x${"ab".repeat(20)}`, gen: "b4" }, "https://outvoted.example");
  const page = renderCheck(item, { L, config, now: Date.parse("2026-11-20T12:00:00Z") });
  assert.ok(page.includes('<span class="tally-line">4 of 5 validators agreed</span>'));
  assert.ok(page.includes('<p class="vote-line">4 of 5 GenLayer validators agreed · 1 timed out</p>'));
  assert.equal((page.match(/<li class="seat vote-timed_out">/g) || []).length, 1, "the seat that timed out has its row");
  assert.ok(page.includes(`<span class="vote">${L("vote.timed_out")}</span>`));
  assert.ok(!page.includes("4 of 4"));
});

test("5: the tally draws one pip per seat, the timed-out one included, and the stylesheet knows it", async () => {
  assert.equal(
    tallyHtml(TIMED_OUT),
    '<p class="tally"><span class="pips" aria-hidden="true"><i class="pip-yes"></i><i class="pip-yes"></i><i class="pip-yes"></i><i class="pip-yes"></i><i class="pip-out"></i></span><span class="tally-line">4 of 5 validators agreed</span></p>'
  );
  assert.equal((tallyHtml(CLEAN).match(/<i /g) || []).length, 5);
  assert.ok(!tallyHtml(CLEAN).includes("pip-out"));
  assert.match(readFileSync(new URL("../public/styles.css", import.meta.url), "utf8"), /\.pips \.pip-out \{/);
});

test("5: the share text with the longest vote line still fits X's 280 characters", () => {
  const long = "The quick brown fox jumps over the lazy dog near the river bank while the sun sets. ".repeat(6).trim();
  for (const jury of [TIMED_OUT, { ...TIMED_OUT, agreed: 10, voted: 10, timed_out: 10, seats: 20 }]) {
    for (const mention of [false, true]) {
      const item = { kind: "v", id: 300012, post_id: "1234567890", claim: long, verdict: "UNVERIFIABLE", summary: `Not enough evidence: ${long}`, jury };
      const text = shareText(item, { url: "https://outvoted.xyz/v/300012?r=xp", mention });
      assert.ok(tweetLength(text) <= MAX_TWEET, `${tweetLength(text)} characters`);
      assert.ok(text.includes(`${voteShort(jury)} on ${mention ? "@GenLayer" : "GenLayer"}`));
      assert.ok(tweetLength(`${replyText(item, { mention })} https://outvoted.xyz/v/300012?r=xr`) <= MAX_TWEET);
    }
  }
  // The count is as long as it was: "4 of 5" for "4 of 4".
  assert.equal(voteShort(TIMED_OUT).length, "4 of 4 validators agreed".length);
});

test("5: the card draws the timed-out seat, and only cards of such a panel get a new cache key", () => {
  const item = { kind: "v", id: 300012, verdict: "TRUE", claim: "The Eiffel Tower grows taller in summer.", summary: "", created_at: AT };
  const seatsOf = (html) => (html.match(/width:28px;height:28px;/g) || []).length;
  const withOut = checkCard({ ...item, jury: TIMED_OUT }, { domain: "outvoted.example" });
  assert.equal(seatsOf(withOut), 5, "five seats for a panel of five");
  assert.equal((withOut.match(/width:10px;height:10px;border-radius:5px;/g) || []).length, 1, "one small dot for the seat that timed out");
  const without = checkCard({ ...item, jury: { ...TIMED_OUT, timed_out: 0 } }, { domain: "outvoted.example" });
  assert.equal(seatsOf(without), 4);
  assert.ok(!without.includes("width:10px;height:10px;"));
  // A panel with no such seat draws exactly what it drew before.
  assert.equal(seatsOf(checkCard({ ...item, jury: CLEAN }, { domain: "outvoted.example" })), 5);
  // Cache keys: unchanged for every panel without a timed-out or failed seat, new for one with.
  assert.equal(jurySig(CLEAN), "3.1.1.4.2");
  assert.equal(jurySig({ ...TIMED_OUT, timed_out: 0 }), "4.0.0.4.1");
  assert.equal(jurySig(TIMED_OUT), "4.0.0.4.1.t1.e0");
  assert.equal(jurySig({ ...TIMED_OUT, timed_out: 0, errors: 2 }), "4.0.0.4.1.t0.e2");
  assert.equal(jurySig(null), "0");
  assert.equal(CARD_VERSION, "10", "not bumped: a bump would draw every cached card again");
});

// ------------------------------------------------------------------ 6. the wait screen

test("6: the wait screen promises no number of validators", () => {
  const html = renderWait({ hash: `0x${"9e".repeat(32)}`, fn: "check_claim", explorer: "https://explorer-bradbury.genlayer.com", node: true }, { L });
  assert.ok(html.includes("a panel of validators on GenLayer&#39;s test network checks every request."));
  // Nor does any other line of the wait screen (the "wait." and "stage." strings of web/src/copy.js).
  const lines = readFileSync(new URL("../src/copy.js", import.meta.url), "utf8").split("\n").filter((l) => /^\s*"(?:wait|stage)\.[\w.]+":/.test(l));
  assert.ok(lines.length > 10);
  for (const line of lines) assert.doesNotMatch(line, /\b(?:two|three|four|five|six|seven|\d+) validators\b/i, line);
});

// ------------------------------------------------------------------ 7. already checked: current generation only

test("7: find answers with the current generation only; old pages stay reachable by their link", async () => {
  const claim = "Humans only use 10 percent of their brains, sample.";
  const w = await mirrored([check(1, { post_id: "20", claim: "A post's claim." }), check(2, { claim })]);
  assert.equal((await getJson(w, "/api/find?post=20")).body.item.id, 1);
  assert.equal((await getJson(w, `/api/find?claim=${encodeURIComponent(claim)}`)).body.item.id, 2);
  // The contracts are redeployed: a new generation from id 1000.
  w.deps.config = { ...CONFIG, GEN: "v2", CONTRACT: OLD, FIRST_ID: 1000 };
  resetState();
  assert.equal((await call(w, "/api/config")).status, 200);
  assert.notEqual(w.db.all("SELECT last_id FROM generations WHERE gen = 'v1'")[0].last_id, null);
  for (const q of ["post=20", "post=https://x.com/someone/status/20", `claim=${encodeURIComponent(claim)}`]) {
    const { res, body } = await getJson(w, `/api/find?${q}`);
    assert.equal(res.status, 200, q);
    assert.equal(body.item, null, `${q}: nothing of the retired generation`);
  }
  // The old pages and their API answers are still there for whoever holds the link, quiet.
  for (const id of [1, 2]) {
    assert.equal((await call(w, `/api/v/${id}`)).status, 200);
    const page = await call(w, `/v/${id}`);
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("x-robots-tag"), "noindex");
  }
  // A check of the same post and claim on the current contracts is found.
  await upsertItem(w.db, { gen: "v2", kind: "v", dict: check(1000, { post_id: "20", claim: "A post's claim." }), provisional: false });
  await upsertItem(w.db, { gen: "v2", kind: "v", dict: check(1001, { claim }), provisional: false });
  const byPost = (await getJson(w, "/api/find?post=20")).body.item;
  assert.deepEqual([byPost.gen, byPost.id], ["v2", 1000]);
  const byClaim = (await getJson(w, `/api/find?claim=${encodeURIComponent(claim)}`)).body.item;
  assert.deepEqual([byClaim.gen, byClaim.id], ["v2", 1001]);
  // Bad requests are still refused before any query.
  assert.equal((await call(w, "/api/find?post=abc")).status, 400);
  assert.equal((await call(w, "/api/find")).status, 400);
});
