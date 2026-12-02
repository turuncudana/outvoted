// Track B1: the Worker's routes through handle() (web/worker/api.js), with D1 on node:sqlite, an
// in-memory cache, stub cards and a fake Studio backed by test/fixtures.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { handle, resetState } from "../worker/api.js";
import { readLimiter } from "../worker/chain.js";
import { HASH, PNG, fixture, makeCtx, variants, world } from "./worker-shim.test.mjs";
import { CODE_PREFIX, PRODUCT_NAME } from "../shared/copy.js";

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
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const res = await handle(req, w.env, ctx, w.deps);
  await ctx.flush();
  return res;
}
const getJson = async (w, path, opts) => {
  const res = await call(w, path, opts);
  return { res, body: res.status === 204 ? null : await res.json() };
};

async function seeded(opts) {
  const w = world(opts);
  for (const h of [HASH.post1, HASH.claim2, HASH.make, HASH.settle]) {
    const { res } = await getJson(w, "/api/ingest", { method: "POST", body: { hash: h } });
    assert.equal(res.status, 200, `ingest ${h}`);
  }
  // stats() as the cron would cache it
  await w.db.prepare("UPDATE generations SET stats = ?, stats_at = ?").bind(JSON.stringify({ checks: 2, promises: 1 }), new Date().toISOString()).run();
  return w;
}

test("GET /api/config carries the spec fields", async () => {
  const w = world();
  const { res, body } = await getJson(w, "/api/config");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/json");
  assert.deepEqual(Object.keys(body).sort(), [
    "chain_id", "contract", "contract_missing", "contracts", "explorer", "fees", "gen", "mention_genlayer", "network", "network_label", "product", "proof", "relay",
    "rpc", "show_model_setup", "site_origin", "writes_paused",
  ]);
  assert.equal(body.contract_missing, false);
  // Studionet has one contract and no relay (docs/relay-design.md 3.4): additions only.
  assert.deepEqual(body.contracts, { checks: body.contract, promises: body.contract });
  assert.deepEqual(body.relay, { enabled: false, open: false, reason: "", daily_cap: 200, per_visitor: 10 });
  assert.equal(body.proof, null);
  assert.equal(body.site_origin, "https://outvoted.test");
  assert.equal(body.chain_id, 61999);
  assert.equal(body.gen, "v1");
  assert.equal(body.writes_paused, false);
});

test("item API: Item shape, no post text, 404 above the count, setup stripped", async () => {
  const w = await seeded();
  const { res, body } = await getJson(w, "/api/v/1");
  assert.equal(res.status, 200);
  for (const k of ["kind", "gen", "tx_hash", "settle_tx_hash", "jury", "provisional", "requests", "reviewed", "explorer_url", "post_id", "lang"]) assert.ok(k in body, k);
  assert.equal(body.kind, "v");
  assert.equal(body.tx_hash, HASH.post1);
  assert.equal(body.explorer_url, `https://explorer-studio.genlayer.com/tx/${HASH.post1}`);
  assert.equal("post_text" in body, false);
  assert.ok(body.jury.rounds.every((r) => r.seats.every((s) => !("setup" in s))), "setup removed by default");
  const p = (await getJson(w, "/api/p/1")).body;
  assert.equal(p.verify_code, `${CODE_PREFIX}-1-fbfea7`);
  assert.equal(p.settle_tx_hash, HASH.settle);
  assert.equal(p.jury.rounds_count, 2);
  const calls = w.studio.calls.gen_call;
  const missing = await getJson(w, "/api/v/99");
  assert.equal(missing.res.status, 404);
  assert.equal(missing.body.error, "not_found");
  assert.equal(w.studio.calls.gen_call, calls, "an id far above the count costs no contract read");
  // just above the count: one read, and the contract says it does not exist
  assert.equal((await getJson(w, "/api/v/4")).res.status, 404);
  assert.equal(w.studio.calls.gen_call, calls + 1);
  assert.equal((await getJson(w, "/api/v/abc")).res.status, 404);
  w.env.SHOW_MODEL_SETUP = "true";
  const shown = (await getJson(w, "/api/v/1")).body;
  assert.equal(shown.jury.rounds[0].seats[0].setup, "policy:prd-test");
});

test("checks mirrored before the product was English only are served in English", async () => {
  const w = await seeded();
  w.db.db.exec("UPDATE items SET lang = 'fr', data = json_set(data, '$.lang', 'fr') WHERE kind = 'v' AND id = 1");
  w.db.db.exec("UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'drev'");
  assert.equal((await getJson(w, "/api/v/1")).body.lang, "en");
  assert.equal((await getJson(w, "/api/feed?kind=v")).body.items[0].lang, "en");
  const html = await (await call(w, "/v/1")).text();
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<article class="ssr" lang="en">/);
  assert.ok(!html.includes('"lang":"fr"'), "not in the boot JSON either");
  // Read again from a contract that still says "fr": the mirror stores it as English.
  Object.values(w.studio.contracts)[0].checks[1].lang = "fr";
  w.db.db.exec("DELETE FROM items WHERE kind = 'v' AND id = 1");
  w.db.db.exec("UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'drev'");
  assert.equal((await getJson(w, "/api/v/1")).body.lang, "en");
  assert.deepEqual(w.db.all("SELECT lang, json_extract(data, '$.lang') AS dl FROM items WHERE kind = 'v' AND id = 1"), [{ lang: "en", dl: "en" }]);
});

test("RPC down: mirrored pages still render, unknown ids within the count answer 503, never 404", async () => {
  const w = await seeded();
  w.db.db.exec("DELETE FROM items WHERE kind = 'v' AND id = 2");
  const down = async () => {
    throw new TypeError("fetch failed");
  };
  w.deps.fetch = down;
  const page = await call(w, "/v/1");
  assert.equal(page.status, 200);
  const gone = await call(w, "/v/2");
  assert.equal(gone.status, 503);
  assert.equal(gone.headers.get("retry-after"), "30");
  assert.equal(gone.headers.get("cache-control"), "no-store");
  const api = await getJson(w, "/api/v/2");
  assert.equal(api.res.status, 503);
  assert.equal(api.body.error, "unavailable");
  assert.equal((await call(w, "/v/99")).status, 404, "far above a count confirmed minutes ago is a real 404");
  // A count nobody could confirm for a while (the cron cannot reach Studio either) is no proof.
  w.db.db.exec(`UPDATE generations SET stats_at = '${new Date(Date.now() - 3600e3).toISOString()}'`);
  const stale = await call(w, "/v/99");
  assert.equal(stale.status, 503);
  assert.equal(stale.headers.get("retry-after"), "30");
  assert.equal((await getJson(w, "/api/p/7")).res.status, 503);
  // Nothing cached about the counts (fresh deploy): unknown ids are 503, not 404.
  w.db.db.exec("UPDATE generations SET stats = NULL; DELETE FROM items;");
  assert.equal((await call(w, "/v/99")).status, 503);
  assert.equal((await call(w, "/og/v/99.png")).status, 503);
});

test("page /v/:id: meta tags, canonical, SSR article, boot JSON, lang", async () => {
  const w = await seeded();
  const res = await call(w, "/v/1");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<link rel="canonical" href="https:\/\/outvoted\.test\/v\/1">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/outvoted\.test\/og\/v\/1\.png\?s=TRUE">/);
  assert.match(html, /<meta property="og:image:alt" content="True: Jack Dorsey posted the first tweet\.">/);
  assert.match(html, /<meta name="twitter:image:alt" content="True: /);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image">/);
  assert.match(html, /<article class="ssr" lang="en">/);
  assert.match(html, /AI generated assessment, can be wrong · as of 9 Nov 2026 · independent app built on GenLayer/);
  assert.match(html, /3 of 4 GenLayer validators agreed/);
  assert.ok(!html.includes(`<title>${PRODUCT_NAME}</title>`), "default head replaced");
  assert.match(html, new RegExp(`<title>True: Jack Dorsey posted the first tweet\\. · ${PRODUCT_NAME}</title>`));
  assert.match(html, new RegExp(`<meta property="og:site_name" content="${PRODUCT_NAME}">`));
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<meta property="og:locale" content="en_US">/);
  assert.doesNotMatch(html, /Verdict/, "no page names the old product");
  const boot = JSON.parse(html.match(/<script id="boot" type="application\/json">([\s\S]*?)<\/script>/)[1]);
  assert.equal(boot.kind, "v");
  assert.equal(boot.item.id, 1);
  assert.equal(boot.config.site_origin, "https://outvoted.test");
  assert.ok(!html.includes(String.fromCharCode(0x2014)), "no em dashes");
  // A check the listing rule leaves out (one source) is not indexed.
  const typed = await call(w, "/v/2");
  assert.equal(typed.headers.get("x-robots-tag"), "noindex");
  assert.match(await typed.text(), /<meta name="robots" content="noindex">/);
});

test("hiding an item: 410 page, neutral image, gone from the feed, the API, find and the sitemap", async () => {
  const w = await seeded();
  // warm the caches first, so the hide has to beat them
  assert.equal((await call(w, "/api/v/1")).status, 200);
  assert.equal((await call(w, "/og/v/1.png?s=TRUE")).status, 200);
  assert.equal((await getJson(w, "/api/feed?kind=v")).body.items.length, 1);
  const hid = await getJson(w, "/api/admin/hide", { method: "POST", headers: ADMIN, body: { kind: "v", id: 1, reason: "wrong_author" } });
  assert.equal(hid.res.status, 200);
  const page = await call(w, "/v/1");
  assert.equal(page.status, 410);
  assert.equal(page.headers.get("x-robots-tag"), "noindex");
  const text = await page.text();
  assert.match(text, /Removed from this site: wrong author, \d{1,2} \w{3} \d{4}\. The record on GenLayer&#39;s network is not controlled by this site\./);
  assert.ok(!text.includes("Jack Dorsey"), "nothing of the item remains on the page");
  const api = await getJson(w, "/api/v/1");
  assert.equal(api.res.status, 410);
  assert.equal(api.body.error, "removed");
  assert.equal(api.body.reason, "wrong_author");
  assert.match(api.body.date, /^\d{4}-\d{2}-\d{2}$/);
  const img = await call(w, "/og/v/1.png?s=TRUE");
  assert.equal(img.status, 410);
  assert.equal(img.headers.get("content-type"), "image/png");
  assert.equal(w.cards.last, "<div>removed</div>");
  assert.equal((await getJson(w, "/api/feed?kind=v")).body.items.length, 0);
  assert.equal((await getJson(w, "/api/find?post=20")).body.item, null);
  assert.ok(!(await (await call(w, "/sitemap.xml")).text()).includes("/v/1<"));
  assert.deepEqual((await getJson(w, "/api/removed")).body.items.map((i) => [i.kind, i.id, i.reason]), [["v", 1, "wrong_author"]]);
  // unhide brings it back
  assert.equal((await getJson(w, "/api/admin/unhide", { method: "POST", headers: ADMIN, body: { kind: "v", id: 1 } })).res.status, 200);
  assert.equal((await call(w, "/v/1")).status, 200);
});

test("grey PNG fallback when no card renderer is wired", async () => {
  const w = await seeded();
  await getJson(w, "/api/admin/hide", { method: "POST", headers: ADMIN, body: { kind: "p", id: 1, reason: "legal" } });
  w.deps.cards = null;
  const img = await call(w, "/og/p/1.png");
  assert.equal(img.status, 410);
  const bytes = new Uint8Array(await img.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(bytes.length > 100 && bytes.length < 50000);
});

test("admin endpoints need the bearer token", async () => {
  const w = await seeded();
  assert.equal((await call(w, "/api/admin/hide", { method: "POST", body: { kind: "v", id: 1, reason: "other" } })).status, 401);
  assert.equal((await call(w, "/api/admin/hide", { method: "POST", headers: { authorization: "Bearer nope" }, body: { kind: "v", id: 1, reason: "other" } })).status, 401);
  assert.equal((await call(w, "/api/admin/hide", { method: "POST", headers: ADMIN, body: { kind: "v", id: 1, reason: "because" } })).status, 400);
  assert.equal((await call(w, "/api/admin/hide", { method: "GET", headers: ADMIN })).status, 405);
  delete w.env.ADMIN_TOKEN;
  const off = await getJson(w, "/api/admin/pause", { method: "POST", headers: ADMIN, body: { paused: true } });
  assert.equal(off.res.status, 503);
  assert.equal(off.body.error, "admin_disabled");
});

test("feed: a check with too few sources only after the owner approves it, hidden excluded, paging with next", async () => {
  const w = await seeded();
  let feed = (await getJson(w, "/api/feed?kind=v&limit=1")).body;
  assert.deepEqual(feed.items.map((i) => i.id), [1]);
  assert.equal(feed.next, null);
  assert.equal((await getJson(w, "/api/admin/review", { method: "POST", headers: ADMIN, body: { kind: "v", id: 2 } })).res.status, 200);
  feed = (await getJson(w, "/api/feed?kind=v&limit=1")).body;
  assert.deepEqual(feed.items.map((i) => i.id), [2]);
  assert.equal(feed.next, 2);
  feed = (await getJson(w, `/api/feed?kind=v&limit=1&before=${feed.next}`)).body;
  assert.deepEqual(feed.items.map((i) => i.id), [1]);
  assert.equal((await getJson(w, "/api/feed?kind=p")).body.items[0].verify_code, `${CODE_PREFIX}-1-fbfea7`);
  assert.equal((await call(w, "/api/feed?kind=x")).status, 400);
});

test("find by post id and by typed claim text", async () => {
  const w = await seeded();
  assert.equal((await getJson(w, "/api/find?post=20")).body.item.id, 1);
  assert.equal((await getJson(w, "/api/find?post=https://x.com/someone/status/20")).body.item.id, 1);
  // the typed text as submitted in the transaction, any spacing or case
  assert.equal((await getJson(w, `/api/find?claim=${encodeURIComponent("  humans ONLY use 10%   of their brains ")}`)).body.item.id, 2);
  assert.equal((await getJson(w, "/api/find?post=12345")).body.item, null);
  assert.equal((await call(w, "/api/find")).status, 400);
});

test("cache rules: images cached only when ?s is the real status; the key carries gen, status and rev", async () => {
  const w = await seeded();
  const a = await call(w, "/og/v/1.png?s=TRUE");
  assert.equal(a.status, 200);
  assert.equal(a.headers.get("content-type"), "image/png");
  // Browsers keep a final card a day (a takedown reaches them); the Worker keeps its copy a year.
  assert.equal(a.headers.get("cache-control"), "public, max-age=86400");
  assert.deepEqual(new Uint8Array(await a.arrayBuffer()), PNG);
  const keys = w.cache.keys().filter((k) => k.includes("/__cache/og/v/1.png"));
  assert.equal(keys.length, 1);
  // generation, status, final, verified handle, the panel (3 agreed, 1 disagreed, 1 not needed,
  // 4 voted, 2 rounds in the stub jury), the site's host, the moderation rev and the card design
  assert.match(keys[0], /gen=v1&s=TRUE&f=1&hv=0&j=3\.1\.1\.4\.\d&d=outvoted\.test&rev=\d+&v=[0-9a-z]+$/);
  const renders = w.cards.renders;
  const b = await call(w, "/og/v/1.png?s=TRUE");
  assert.equal(b.headers.get("x-cache"), "hit");
  assert.equal(w.cards.renders, renders, "served from the cache");
  // A wrong ?s never poisons the cache and is not cached long by anyone.
  const poison = await call(w, "/og/v/1.png?s=FALSE");
  assert.equal(poison.headers.get("cache-control"), "public, max-age=60");
  assert.equal(w.cache.keys().filter((k) => k.includes("s=FALSE")).length, 0);
  // Any hide bumps rev, so every data centre misses the old key.
  const rev = Number(keys[0].match(/rev=(\d+)/)[1]);
  await getJson(w, "/api/admin/hide", { method: "POST", headers: ADMIN, body: { kind: "p", id: 1, reason: "other" } });
  await call(w, "/og/v/1.png?s=TRUE");
  assert.ok(w.cache.keys().some((k) => k.includes(`rev=${rev + 1}`)));
  assert.equal(w.cards.renders, renders + 1);
});

test("20 quick requests for a card that is not mirrored yet cost at most one gen_call", async () => {
  const w = await seeded();
  w.db.db.exec("DELETE FROM items WHERE kind = 'v' AND id = 2");
  const before = w.studio.calls.gen_call;
  const res = await Promise.all(Array.from({ length: 20 }, () => call(w, "/og/v/2.png?s=FALSE")));
  assert.ok(res.every((r) => r.status === 200));
  assert.ok(w.studio.calls.gen_call - before <= 1, `gen_calls: ${w.studio.calls.gen_call - before}`);
  assert.ok(w.cards.renders <= 2, `renders: ${w.cards.renders}`);
  // and the live read was written back to the mirror
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM items WHERE kind = 'v' AND id = 2")[0].n, 1);
  const more = await Promise.all(Array.from({ length: 20 }, () => call(w, "/v/2")));
  assert.ok(more.every((r) => r.status === 200));
  assert.ok(w.studio.calls.gen_call - before <= 1);
});

test("stats, pause switch and config agree", async () => {
  const w = await seeded();
  let s = (await getJson(w, "/api/stats")).body;
  assert.deepEqual(Object.keys(s).sort(), ["checks", "promises", "updated_at", "verdicts", "writes_paused"]);
  assert.deepEqual([s.checks, s.promises, s.writes_paused], [2, 1, false]);
  assert.deepEqual(s.verdicts, { TRUE: 1, FALSE: 1, MISLEADING: 0, UNVERIFIABLE: 0 });
  assert.ok(s.updated_at);
  const p = await getJson(w, "/api/admin/pause", { method: "POST", headers: ADMIN, body: { paused: true } });
  assert.equal(p.body.writes_paused, true);
  s = (await getJson(w, "/api/stats")).body;
  assert.equal(s.writes_paused, true);
  assert.equal((await getJson(w, "/api/config")).body.writes_paused, true);
  await getJson(w, "/api/admin/pause", { method: "POST", headers: ADMIN, body: { paused: false } });
  assert.equal((await getJson(w, "/api/stats")).body.writes_paused, false);
  w.env.WRITES_PAUSED = "true"; // the Worker var wins
  assert.equal((await getJson(w, "/api/config")).body.writes_paused, true);
});

test("report: stored with a daily visitor hash, limited per reporter per day", async () => {
  const w = await seeded();
  const r = await getJson(w, "/api/report", { method: "POST", body: { kind: "v", id: 1, category: "private_person", note: "This is about me." } });
  assert.equal(r.res.status, 201);
  assert.deepEqual(r.body, { ok: true });
  const row = w.db.all("SELECT * FROM reports")[0];
  assert.equal(row.category, "private_person");
  assert.equal(row.item_id, 1);
  assert.match(row.reporter_day_hash, /^[0-9a-f]{32}$/);
  assert.ok(!JSON.stringify(row).includes("198.51.100.7"), "never the IP");
  for (let i = 0; i < 4; i++) assert.equal((await call(w, "/api/report", { method: "POST", body: { kind: "v", id: 1, category: "other" } })).status, 201);
  assert.equal((await call(w, "/api/report", { method: "POST", body: { kind: "v", id: 1, category: "other" } })).status, 429);
  assert.equal((await call(w, "/api/report", { method: "POST", headers: { "cf-connecting-ip": "203.0.113.5" }, body: { kind: "v", id: 1, category: "copyright" } })).status, 201);
  assert.equal((await call(w, "/api/report", { method: "POST", body: { kind: "v", id: 1, category: "bad" } })).status, 400);
});

test("report: one address cannot take over the daily report budget by changing its user agent", async () => {
  const w = await seeded();
  const send = (ua, ip = "203.0.113.77") =>
    call(w, "/api/report", { method: "POST", headers: { "user-agent": ua, "cf-connecting-ip": ip }, body: { kind: "v", id: 1, category: "other" } });
  let ok = 0;
  for (let i = 0; i < 40; i++) if ((await send(`agent ${i}`)).status === 201) ok++;
  assert.ok(ok <= 20, `${ok} reports from one address in a day`);
  assert.ok(ok >= 5, "people behind one shared address can still report");
  assert.equal((await send("Mozilla/5.0 test", "198.51.100.20")).status, 201, "someone else still can");
  assert.ok(!JSON.stringify(w.db.all("SELECT * FROM reports")).includes("203.0.113.77"), "never the IP");
});

test("beacon and metrics: events stored without IPs, card fetches tagged by crawler", async () => {
  const w = await seeded();
  // The fixtures are from 9 November 2026: move them into the metrics window.
  const now = new Date().toISOString();
  w.db.db.prepare("UPDATE txs SET created_at = ?").run(now);
  w.db.db.prepare("UPDATE items SET created_at = ?").run(now);
  assert.equal((await call(w, "/api/e", { method: "POST", body: { type: "share_click", kind: "v", id: 1, channel: "wa", lang: "en" } })).status, 204);
  assert.equal((await call(w, "/api/e", { method: "POST", body: { type: "check_submitted", kind: "v", lang: "de" } })).status, 204);
  assert.equal((await call(w, "/api/e", { method: "POST", body: { type: "check_error", kind: "v", lang: "en" } })).status, 204);
  // How a transaction ended is recorded by /api/ingest, from the chain, never from browsers.
  assert.equal((await call(w, "/api/e", { method: "POST", body: { type: "check_accepted" } })).status, 400, "server-side types are not accepted from browsers");
  assert.equal((await call(w, "/api/e", { method: "POST", body: { type: "check_no_majority", kind: "v" } })).status, 400);
  // The app's page_view for an item page: the Worker counts that page itself when it serves it.
  assert.equal((await call(w, "/api/e", { method: "POST", body: { type: "page_view", kind: "v", id: 1 } })).status, 204);
  // A visit that arrives from a WhatsApp share, one from a search engine, and a crawler (not a visit).
  assert.equal((await call(w, "/v/1?r=wa")).status, 200);
  assert.equal((await call(w, "/v/1", { headers: { referer: "https://www.google.com/" } })).status, 200);
  // A Facebook share: the click is counted under "fb", and so is the visit its link brings.
  assert.equal((await call(w, "/api/e", { method: "POST", body: { type: "share_click", kind: "v", id: 1, channel: "fb" } })).status, 204);
  assert.equal((await call(w, "/v/1?r=fb")).status, 200);
  // A Threads share, the same way under "th".
  assert.equal((await call(w, "/api/e", { method: "POST", body: { type: "share_click", kind: "v", id: 1, channel: "th" } })).status, 204);
  assert.equal((await call(w, "/v/1?r=th")).status, 200);
  assert.equal((await call(w, "/v/1?r=wa", { headers: { "user-agent": "WhatsApp/2.23" } })).status, 200);
  await call(w, "/og/v/1.png?s=TRUE", { headers: { "user-agent": "Twitterbot/1.0" } });
  const ev = w.db.all("SELECT type, channel, kind, item_id, visitor_day_hash FROM events ORDER BY rowid");
  assert.ok(ev.some((e) => e.type === "card_fetch" && e.channel === "x"));
  assert.ok(ev.some((e) => e.type === "check_accepted"), "ingest records accepted checks");
  assert.deepEqual(ev.filter((e) => e.type === "page_view").map((e) => [e.channel, e.kind, e.item_id]), [["wa", "v", 1], ["search", "v", 1], ["fb", "v", 1], ["th", "v", 1]]);
  assert.ok(ev.some((e) => e.type === "share_click" && e.channel === "fb"));
  assert.ok(ev.some((e) => e.type === "share_click" && e.channel === "th"));
  assert.ok(ev.every((e) => !e.visitor_day_hash || /^[0-9a-f]{32}$/.test(e.visitor_day_hash)));
  assert.deepEqual(w.db.all("SELECT COUNT(*) AS n FROM events WHERE lang IS NOT NULL"), [{ n: 0 }], "a beacon's lang is ignored");
  const m = (await getJson(w, "/api/metrics")).body;
  // The fields web/src/views/stats.js reads.
  assert.deepEqual([m.checks, m.promises], [2, 1]);
  assert.deepEqual(m.verdicts, { TRUE: 1, FALSE: 1, MISLEADING: 0, UNVERIFIABLE: 0 });
  assert.equal(m.unique_requesters, 2); // the checks fake requester and the post1 sender
  assert.deepEqual(m.checks_per_day, [{ day: now.slice(0, 10), checks: 2 }]);
  assert.equal(m.time_to_verdict.samples, 2);
  assert.ok(m.time_to_verdict.median_s > 100 && m.time_to_verdict.p90_s >= m.time_to_verdict.median_s, JSON.stringify(m.time_to_verdict));
  assert.ok(m.time_to_verdict.queue_median_s >= 0 && m.time_to_verdict.exec_median_s > 0);
  assert.equal(m.visits_per_share.wa, 1);
  assert.equal(m.shares_by_channel.fb, 1);
  assert.equal(m.visits_per_share.fb, 1);
  assert.equal(m.shares_by_channel.th, 1);
  assert.equal(m.visits_per_share.th, 1);
  assert.equal(m.share_rate, 1); // the one visitor who asked the panel also shared
  assert.equal(m.conversion, 1);
  // English only: no language split (the events table keeps its lang column for older rows).
  assert.ok(!("langs" in m) && !("not_enough_evidence_by_lang" in m), Object.keys(m).join(", "));
  assert.doesNotMatch(JSON.stringify(m), /"de"/);
  assert.equal(m.dissent_rate, 1);
  assert.equal(m.not_enough_evidence_rate, 0);
  assert.equal(m.removals, 0);
  assert.ok(m.updated_at && m.window_days === 30);
});

test("page views: only real visits to /v/<id> and /p/<id> count on the Worker's side", async () => {
  const w = await seeded();
  await call(w, "/p/1?r=tg");
  await call(w, "/v/1", { headers: { referer: "https://outvoted.test/promises" } }); // from our own site
  await call(w, "/v/1", { headers: { "sec-purpose": "prefetch" } });
  await call(w, "/v/1", { headers: { "user-agent": "Mozilla/5.0 (compatible; Discordbot/2.0)" } });
  await call(w, "/v/1", { method: "HEAD" });
  await call(w, "/v/99"); // not found: no visit
  await call(w, "/"); // counted by the app's beacon instead
  // No language is recorded any more: the product is English only.
  const pv = w.db.all("SELECT channel, kind, item_id, lang FROM events WHERE type = 'page_view' ORDER BY rowid");
  assert.deepEqual(pv, [
    { channel: "tg", kind: "p", item_id: 1, lang: null },
    { channel: "direct", kind: "v", item_id: 1, lang: null },
  ]);
});

test("the app's page_view beacon (web/src/app.js, sent on every arrival) counts pages the Worker does not render, once", async () => {
  const w = await seeded();
  // /promises, /how, /stats, /t/<hash> and / are served without the Worker rendering an item:
  // the beacon is their only count (204, as the spec says for every beacon).
  const home = await call(w, "/api/e", { method: "POST", body: { type: "page_view", channel: "www.google.com", lang: "en" } });
  assert.equal(home.status, 204);
  assert.equal((await call(w, "/api/e", { method: "POST", body: { type: "page_view", channel: "wa" } })).status, 204);
  assert.equal((await call(w, "/api/e", { method: "POST", body: { type: "page_view" } })).status, 204);
  // An item page: the Worker already counted it when it served /v/<id>, so the beacon is dropped.
  assert.equal((await call(w, "/v/1?r=xr")).status, 200);
  assert.equal((await call(w, "/api/e", { method: "POST", body: { type: "page_view", channel: "xr", kind: "v", id: 1 } })).status, 204);
  // A crawler that runs scripts is not a visit.
  assert.equal((await call(w, "/api/e", { method: "POST", headers: { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1)" }, body: { type: "page_view" } })).status, 204);
  // The home page itself is no longer counted by the Worker (the beacon counts it).
  assert.equal((await call(w, "/")).status, 200);
  const pv = w.db.all("SELECT channel, kind, item_id FROM events WHERE type = 'page_view' ORDER BY rowid");
  assert.deepEqual(pv, [
    { channel: "search", kind: null, item_id: null },
    { channel: "wa", kind: null, item_id: null },
    { channel: "direct", kind: null, item_id: null },
    { channel: "xr", kind: "v", item_id: 1 },
  ]);
  // One channel name for visits without one, whoever recorded them.
  assert.deepEqual((await getJson(w, "/api/metrics")).body.visits_by_channel, { search: 1, wa: 1, direct: 1, xr: 1 });
});

test("POST bodies are read only up to their small limit (a huge body cannot fill the isolate's memory)", async () => {
  const w = await seeded();
  for (const path of ["/api/e", "/api/ingest", "/api/report"]) {
    let pulled = 0;
    const chunk = new Uint8Array(64 * 1024).fill(32);
    const body = new ReadableStream({
      pull(c) {
        if (pulled >= 8 * 1024 * 1024) return c.close();
        pulled += chunk.length;
        c.enqueue(chunk);
      },
    });
    const req = new Request(`https://worker.test${path}`, { method: "POST", body, duplex: "half", headers: { "user-agent": "t", "cf-connecting-ip": "198.51.100.9" } });
    const ctx = makeCtx();
    const res = await handle(req, w.env, ctx, w.deps);
    await ctx.flush();
    assert.equal(res.status, 400, path);
    assert.ok(pulled <= 256 * 1024, `${path} read ${pulled} bytes`);
  }
});

test("home page and app paths: absolute og links from SITE_ORIGIN, canonical on /, the file otherwise untouched", async () => {
  const shell = `<!doctype html>
<html lang="en">
<head>
  <!--meta-->
  <title>Check a claim · ${PRODUCT_NAME}</title>
  <meta property="og:url" content="/">
  <meta property="og:image" content="/og-home.png">
  <meta content="/og-home.png" name="twitter:image">
  <meta property="og:image:alt" content="/not a link">
  <meta property="og:image:secure_url" content="//cdn.example/x.png">
  <!--/meta-->
</head>
<body><main id="app"><!--ssr--></main><!--boot--><script type="module" src="/js/app.js"></script></body>
</html>`;
  const w = world();
  w.env.ASSETS = {
    async fetch(req) {
      const u = new URL(typeof req === "string" ? req : req.url);
      if (u.pathname === "/styles.css") return new Response("body{}", { headers: { "content-type": "text/css", etag: '"1"' } });
      return new Response(req.method === "HEAD" ? null : shell, { headers: { "content-type": "text/html; charset=utf-8", etag: '"1"' } });
    },
  };
  const home = await call(w, "/");
  assert.equal(home.status, 200);
  assert.equal(home.headers.get("etag"), null, "the rewritten page is not the file the etag names");
  const html = await home.text();
  assert.match(html, /<meta property="og:url" content="https:\/\/outvoted\.test\/">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/outvoted\.test\/og-home\.png">/);
  assert.match(html, /<meta content="https:\/\/outvoted\.test\/og-home\.png" name="twitter:image">/);
  assert.match(html, /<meta property="og:image:alt" content="\/not a link">/, "only URL tags change");
  assert.match(html, /content="\/\/cdn\.example\/x\.png"/);
  assert.equal((html.match(/<link rel="canonical" href="https:\/\/outvoted\.test\/">/g) || []).length, 1);
  assert.match(html, /<main id="app"><!--ssr--><\/main><!--boot-->/, "markers stay for the app");
  // An app path a crawler fetches: absolute links, and since the launch audit (L-08) the page's
  // own address in og:url and the canonical link, not the home page's.
  const promises = await call(w, "/promises");
  assert.equal(promises.status, 200);
  const p = await promises.text();
  assert.match(p, /og:image" content="https:\/\/outvoted\.test\/og-home\.png"/);
  assert.match(p, /<meta property="og:url" content="https:\/\/outvoted\.test\/promises">/);
  assert.equal((p.match(/<link rel="canonical" href="https:\/\/outvoted\.test\/promises">/g) || []).length, 1);
  assert.ok(!p.includes('href="https://outvoted.test/"'), "never the home page's canonical");
  // Other files and other methods pass through as they are.
  const css = await call(w, "/styles.css");
  assert.equal(await css.text(), "body{}");
  assert.equal(css.headers.get("etag"), '"1"');
  assert.equal((await call(w, "/", { method: "HEAD" })).headers.get("etag"), '"1"');
  // Without a site origin and without a database, the home page is still served.
  const bare = world({ env: { SITE_ORIGIN: "", DB: undefined } });
  bare.env.ASSETS = w.env.ASSETS;
  const r = await call(bare, "/");
  assert.equal(r.status, 200);
  assert.match(await r.text(), /og:image" content="https:\/\/worker\.test\/og-home\.png"/);
});

test("robots.txt gains an absolute Sitemap line; wrangler.toml sends the shared app pages through the Worker", async () => {
  const robots = "User-agent: *\nDisallow: /api/\nAllow: /\n";
  const w = world();
  w.env.ASSETS = {
    async fetch() {
      return new Response(robots, { headers: { "content-type": "text/plain; charset=utf-8", etag: '"r"' } });
    },
  };
  const res = await call(w, "/robots.txt");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("etag"), null);
  assert.equal(await res.text(), `${robots}\nSitemap: https://outvoted.test/sitemap.xml\n`);
  // Without a usable origin, or when the file already names a sitemap, it is served as it is.
  w.env.ASSETS = { fetch: async () => new Response("Sitemap: https://elsewhere.test/s.xml\n", { headers: { "content-type": "text/plain" } }) };
  assert.equal(await (await call(w, "/robots.txt")).text(), "Sitemap: https://elsewhere.test/s.xml\n");

  // The app pages people share must reach the Worker, or their previews keep relative og links.
  const { readFileSync } = await import("node:fs");
  const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  // Since the launch audit the list is "/*" minus the built files, so the check follows wrangler's
  // rule: a path reaches the Worker when a pattern matches it and no "!" pattern does.
  const first = toml.match(/run_worker_first\s*=\s*\[([\s\S]*?)\]/)?.[1] || "";
  const patterns = [...first.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const glob = (pat) => new RegExp(`^${pat.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
  const reaches = (path) =>
    patterns.some((p) => !p.startsWith("!") && glob(p).test(path)) && !patterns.some((p) => p.startsWith("!") && glob(p.slice(1)).test(path));
  for (const p of ["/", "/promises", "/how", "/stats", "/removed", "/privacy", "/terms", "/robots.txt", "/api/feed", "/v/1", "/p/1", `/t/${HASH.post1}`, "/og/v/1.png", "/sitemap.xml", "/nope"]) {
    assert.ok(reaches(p), `run_worker_first does not send ${p} to the Worker`);
  }
  for (const p of ["/js/app.js", "/js/chunks/write-ABC.js", "/fonts/inter-400.woff", "/styles.css", "/og-home.png"]) {
    assert.ok(!reaches(p), `${p} should be served without the Worker`);
  }
});

test("the card cache key follows the panel: a jury found later gets a new card", async () => {
  const w = await seeded();
  w.db.db.exec("UPDATE items SET jury = NULL WHERE kind = 'v' AND id = 1");
  w.db.db.exec("UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'drev'");
  assert.equal((await call(w, "/og/v/1.png?s=TRUE")).status, 200);
  const renders = w.cards.renders;
  assert.ok(w.cache.keys().some((k) => k.includes("/og/v/1.png") && k.includes("&j=0&")));
  // The backfill (or a refresh at FINALIZED) stores the jury: the old card is not served.
  w.db.db.prepare("UPDATE items SET jury = ? WHERE kind = 'v' AND id = 1").run(JSON.stringify({ agreed: 4, disagreed: 0, not_needed: 1, voted: 4, rounds_count: 1, rounds: [] }));
  await call(w, "/og/v/1.png?s=TRUE");
  assert.equal(w.cards.renders, renders + 1);
  assert.ok(w.cache.keys().some((k) => k.includes("&j=4.0.1.4.1&")));
});

test("a new card design changes the card version", async () => {
  const w = await seeded();
  await call(w, "/og/v/1.png?s=TRUE");
  const v1 = w.cache.keys().find((k) => k.includes("/og/v/1.png")).match(/&v=([0-9a-z]+)$/)[1];
  resetState();
  const before = w.cards.checkCard;
  w.cards.checkCard = (item, o) => `<div class="new">${before(item, o)}</div>`;
  await call(w, "/og/v/1.png?s=TRUE");
  const versions = new Set(w.cache.keys().filter((k) => k.includes("/og/v/1.png")).map((k) => k.match(/&v=([0-9a-z]+)$/)[1]));
  assert.equal(versions.size, 2);
  assert.ok(versions.has(v1));
  w.cards.CARD_VERSION = "manual-7";
  await call(w, "/og/v/1.png?s=TRUE");
  assert.ok(w.cache.keys().some((k) => k.endsWith("&v=manual-7")));
});

test("404 margin grows with the age of the cached count", async () => {
  const w = await seeded();
  const ageMin = (m) => w.db.db.prepare("UPDATE generations SET stats_at = ?").run(new Date(Date.now() - m * 60e3).toISOString());
  ageMin(0);
  let calls = w.studio.calls.gen_call;
  assert.equal((await call(w, "/v/9")).status, 404); // 9 > 2 + 5 (+ up to 2 for the seconds since)
  assert.ok(w.studio.calls.gen_call - calls <= 1);
  calls = w.studio.calls.gen_call;
  assert.equal((await call(w, "/v/20")).status, 404);
  assert.equal(w.studio.calls.gen_call, calls, "far above a fresh count: no contract read");
  ageMin(6); // six minutes old: ids up to about 2 + 5 + 2 per minute might exist, so 15 is read first
  calls = w.studio.calls.gen_call;
  assert.equal((await call(w, "/v/15")).status, 404);
  assert.equal(w.studio.calls.gen_call, calls + 1, "near a six-minute-old count: one read decides");
  calls = w.studio.calls.gen_call;
  assert.equal((await call(w, "/v/40")).status, 404);
  assert.equal(w.studio.calls.gen_call, calls);
});

test("/t/<hash>: 302 to the item once mirrored, else the shell (noindex)", async () => {
  const w = await seeded();
  const r = await call(w, `/t/${HASH.settle}`);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), "/p/1");
  const pending = await call(w, `/t/0x${"cd".repeat(32)}`);
  assert.equal(pending.status, 200);
  const html = await pending.text();
  assert.match(html, /<main id="app">/);
  assert.match(html, /noindex/);
  assert.equal((await call(w, "/t/nope")).status, 404);
});

test("queue position from the explorer, cached 5 s", async () => {
  const pend = variants().pending;
  const mine = structuredClone(pend);
  mine.hash = "0x" + "a1".repeat(32);
  mine.status = "PENDING";
  mine.created_at = "2026-11-09T15:00:00.000000+00:00";
  const earlier = structuredClone(mine);
  earlier.hash = "0x" + "a2".repeat(32);
  earlier.created_at = "2026-11-09T14:59:00.000000+00:00";
  const later = structuredClone(mine);
  later.hash = "0x" + "a3".repeat(32);
  later.created_at = "2026-11-09T15:01:00.000000+00:00";
  const w = world({ txs: [fixture("settle"), mine, earlier, later] });
  const q = await getJson(w, `/api/queue?hash=${mine.hash}`);
  assert.equal(q.res.status, 200);
  assert.deepEqual([q.body.position, q.body.pending], [2, 3]);
  const n = w.studio.calls.explorer;
  await call(w, `/api/queue?hash=${mine.hash}`);
  assert.equal(w.studio.calls.explorer, n, "cached");
  assert.equal((await call(w, "/api/queue?hash=0x12")).status, 400);
  const other = await call(w, `/api/queue?hash=${HASH.oldclaim}`);
  assert.equal(other.status, 404); // not in this fake chain
});

test("sitemap lists visible items only; unknown API paths 404; wrong methods 405; static paths go to assets", async () => {
  const w = await seeded();
  const xml = await (await call(w, "/sitemap.xml")).text();
  assert.match(xml, /<loc>https:\/\/outvoted\.test\/v\/1<\/loc>/);
  assert.match(xml, /<loc>https:\/\/outvoted\.test\/p\/1<\/loc>/);
  assert.ok(!xml.includes("/v/2<"), "the check with one source stays out");
  assert.equal((await call(w, "/api/nothing")).status, 404);
  assert.equal((await call(w, "/api/ingest")).status, 405);
  assert.equal((await call(w, "/api/ingest", { method: "POST", body: { hash: "0x12" } })).status, 400);
  const asset = await call(w, "/styles.css");
  assert.equal(await asset.text(), "asset /styles.css");
});

test("DEV_SAMPLES no longer opens a card route in the Worker, on any host (previews live in worker/dev-cards.js)", async () => {
  const w = await seeded();
  w.env.DEV_SAMPLES = "1";
  const renders = w.cards.renders;
  for (const host of ["https://outvoted.test", "http://localhost:8792"]) {
    const res = await handle(new Request(`${host}/og/sample/FALSE.png?text=anything`), w.env, makeCtx(), w.deps);
    assert.equal(res.status, 404, host);
  }
  assert.equal(w.cards.renders, renders, "nothing rendered");
});
