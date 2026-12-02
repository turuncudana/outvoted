// Regression tests for the pre-launch bug hunt, server side (web/worker/api.js, moderation.js,
// mirror.js, ssr.js and web/public/_headers): https only, current generation on the public lists,
// reporters counted per day, the small header and meta fixes, and the card render ration.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CARD_RENDERS_PER_MINUTE, crawlerRenderShare, handle, resetState } from "../worker/api.js";
import { readLimiter } from "../worker/chain.js";
import { LIVE_GEN } from "../worker/mirror.js";
import { REPORTED_SQL, REPORTERS_SQL, listQueue } from "../worker/moderation.js";
import * as ssr from "../worker/ssr.js";
import { CUT_MIN, markCut } from "../src/html.js";
import { CONFIG, HASH, OLD, PNG, makeCtx, world } from "./worker-shim.test.mjs";

beforeEach(() => {
  resetState();
  readLimiter.reset();
});

const ADMIN = { authorization: "Bearer test-admin-token" };

async function call(w, path, { method = "GET", body, headers = {}, origin = "https://worker.test" } = {}) {
  const ctx = makeCtx();
  const req = new Request(`${origin}${path}`, {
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
  await w.db.prepare("UPDATE generations SET stats = ?, stats_at = ?").bind(JSON.stringify({ checks: 2, promises: 1 }), new Date().toISOString()).run();
  // Listed whatever the automatic rule says about the fixtures: these tests are about the other conditions.
  for (const [kind, id] of [["v", 1], ["v", 2], ["p", 1]]) {
    const { res } = await getJson(w, "/api/admin/review", { method: "POST", headers: ADMIN, body: { kind, id, state: "approve" } });
    assert.equal(res.status, 200);
  }
  return w;
}

const feedIds = async (w, kind) => (await getJson(w, `/api/feed?kind=${kind}`)).body.items.map((i) => i.id);

// ------------------------------------------------------------------ 1. https only

test("plain http: GET and HEAD are redirected to https with 301, the path and the query kept", async () => {
  const w = world();
  for (const method of ["GET", "HEAD"]) {
    for (const path of ["/", "/how", "/v/1?r=xr", "/api/config", "/og/v/1.png?s=TRUE", "/sitemap.xml"]) {
      const res = await call(w, path, { method, origin: "http://outvoted.example" });
      assert.equal(res.status, 301, `${method} ${path}`);
      assert.equal(res.headers.get("location"), `https://outvoted.example${path}`);
      assert.equal(res.headers.get("strict-transport-security"), null, "no HSTS over http");
    }
  }
  assert.equal(w.env.ASSETS.fetches, 0, "nothing was served");
});

test("plain http: a POST is refused and never reaches its route", async () => {
  const w = await seeded();
  const before = w.db.all("SELECT COUNT(*) AS n FROM reports")[0].n;
  for (const path of ["/api/report", "/api/relay", "/api/ingest", "/api/e"]) {
    const { res, body } = await getJson(w, path, { method: "POST", origin: "http://outvoted.example", body: { kind: "v", id: 1, category: "other", hash: HASH.post1 } });
    assert.equal(res.status, 403, path);
    assert.equal(body.error, "https_required");
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM reports")[0].n, before);
});

test("plain http stays as it is on a local host, without an https SITE_ORIGIN, and https is never redirected", async () => {
  const w = world();
  for (const origin of ["http://localhost:8791", "http://127.0.0.1:8791", "http://outvoted.localhost:8791", "http://outvoted.test"]) {
    assert.equal((await call(w, "/api/config", { origin })).status, 200, origin);
    assert.equal((await call(w, "/api/e", { method: "POST", origin, body: {} })).status, 400, `${origin}: the route answered`);
  }
  assert.equal((await call(w, "/api/config", { origin: "https://outvoted.example" })).status, 200);
  for (const SITE_ORIGIN of ["", "http://plain.example"]) {
    const plain = world({ env: { SITE_ORIGIN } });
    assert.equal((await call(plain, "/api/config", { origin: "http://plain.example" })).status, 200, `SITE_ORIGIN "${SITE_ORIGIN}"`);
  }
});

test("plain http on another host with ENFORCE_SITE_ORIGIN goes straight to the site's https address", async () => {
  const w = world({ env: { ENFORCE_SITE_ORIGIN: "true" } });
  const res = await call(w, "/how?x=1", { origin: "http://www.outvoted.example" });
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), "https://outvoted.test/how?x=1");
});

// ------------------------------------------------------------------ 2. current generation only

// The contract was redeployed: a new generation "v2" from id 1000, with one check and one promise.
async function redeployed() {
  const w = await seeded();
  w.deps.config = { ...CONFIG, GEN: "v2", CONTRACT: OLD, FIRST_ID: 1000 };
  resetState();
  assert.equal((await call(w, "/api/config")).status, 200); // closes v1, opens v2
  const gens = Object.fromEntries(w.db.all("SELECT gen, last_id FROM generations").map((g) => [g.gen, g.last_id]));
  assert.equal(gens.v2, null);
  assert.notEqual(gens.v1, null);
  for (const kind of ["v", "p"]) {
    const row = w.db.all("SELECT * FROM items WHERE gen = 'v1' AND kind = ? AND id = 1", kind)[0];
    const next = { ...row, gen: "v2", id: 1000, data: JSON.stringify({ ...JSON.parse(row.data), id: 1000 }), tx_hash: null, settle_tx_hash: null };
    const cols = Object.keys(next);
    w.db.db.prepare(`INSERT INTO items (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...cols.map((c) => next[c]));
  }
  await w.db.prepare("UPDATE settings SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'drev'").run();
  return w;
}

test("the sitemap lists only the current generation; the feed adds the one before it as archive, without repeats", async () => {
  const w = await seeded();
  assert.deepEqual(await feedIds(w, "v"), [2, 1]);
  assert.deepEqual(await feedIds(w, "p"), [1]);
  const r = await redeployed();
  assert.deepEqual(await feedIds(r, "v"), [1000, 2], "the old check of the same claim steps aside, the other old one follows the new");
  assert.deepEqual(await feedIds(r, "p"), [1000], "the old promise is not listed next to its new copy");
  const xml = await (await call(r, "/sitemap.xml")).text();
  assert.match(xml, /\/v\/1000</);
  assert.match(xml, /\/p\/1000</);
  assert.doesNotMatch(xml, /\/(v|p)\/[12]</);
  // paging still binds its parameters in order
  const page = (await getJson(r, "/api/feed?kind=v&before=1000&limit=5")).body;
  assert.deepEqual(page.items.map((i) => i.id), [2]);
  assert.equal(page.next, null);
});

test("a page of an older generation stays reachable by its link and is served noindex; a current one is indexable", async () => {
  const w = await redeployed();
  for (const path of ["/v/1", "/v/2", "/p/1"]) {
    const res = await call(w, path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("x-robots-tag"), "noindex", path);
    assert.match(await res.text(), /<meta name="robots" content="noindex">/);
  }
  assert.equal((await call(w, "/api/v/1")).status, 200, "the API still answers for the old item");
  const cur = await call(w, "/v/1000");
  assert.equal(cur.status, 200);
  assert.equal(cur.headers.get("x-robots-tag"), null);
  assert.doesNotMatch(await cur.text(), /name="robots"/);
});

test("the owner's queue follows the same rule: nothing of an older generation", async () => {
  const w = await redeployed();
  await w.db.prepare("UPDATE items SET reviewed = 0, listed = 1").run();
  // two visitors report one check of each generation
  for (const id of [1, 1000]) {
    for (const ip of ["203.0.113.60", "203.0.113.61"]) {
      const res = await call(w, "/api/report", { method: "POST", headers: { "cf-connecting-ip": ip }, body: { kind: "v", id, category: "other" } });
      assert.equal(res.status, 201);
    }
  }
  const { body } = await getJson(w, "/api/admin/queue", { headers: ADMIN });
  assert.deepEqual(body.items.map((i) => [i.gen, i.kind, i.id, i.reason]), [["v2", "v", 1000, "reported"]]);
  assert.deepEqual((await listQueue(w.db, 1)).length, 1, "the limit is the last bound parameter");
});

test("LIVE_GEN takes no bound parameter, and the report expressions use each of theirs once", () => {
  assert.equal((LIVE_GEN.match(/\?/g) || []).length, 0);
  assert.equal((REPORTERS_SQL("?", "?").match(/\?/g) || []).length, 2);
  assert.equal((REPORTED_SQL("?", "?").match(/\?/g) || []).length, 2);
  const api = readFileSync(new URL("../worker/api.js", import.meta.url), "utf8");
  assert.equal((api.match(/^const FEED_FILTER = /gm) || []).length, 1, "one shared fragment");
  assert.equal((api.match(/\$\{FEED_FILTER\}/g) || []).length, 2, "used by the feed and the sitemap");
});

// ------------------------------------------------------------------ 3. reporters per day

const report = (w, id, ip, ua = "Mozilla/5.0 test") =>
  call(w, "/api/report", { method: "POST", headers: { "cf-connecting-ip": ip, "user-agent": ua }, body: { kind: "v", id, category: "other" } });
// Yesterday's rows as they really look a day later: an older date, and hashes made with a salt
// that no longer exists (the same line gets other hashes today).
const ageReports = (w, days = 1) => {
  const when = new Date(Date.now() - days * 86400e3).toISOString();
  w.db.db
    .prepare("UPDATE reports SET created_at = ?, reporter_day_hash = ? || reporter_day_hash, address_day_hash = ? || address_day_hash WHERE created_at >= ?")
    .run(when, `d${days}-`, `d${days}-`, new Date().toISOString().slice(0, 10));
};

test("reports: the same line reporting the same item on two days is one reporter, and the item stays listed", async () => {
  const w = await seeded();
  await w.db.prepare("UPDATE items SET reviewed = 0, listed = 1").run();
  await w.db.prepare("UPDATE settings SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'rev'").run();
  assert.deepEqual(await feedIds(w, "v"), [2, 1]);
  for (let day = 0; day < 3; day++) {
    assert.equal((await report(w, 1, "203.0.113.50")).status, 201);
    ageReports(w, 3 - day);
  }
  assert.equal((await report(w, 1, "203.0.113.50")).status, 201);
  assert.equal(w.db.all("SELECT COUNT(DISTINCT address_day_hash) AS n FROM reports WHERE item_id = 1")[0].n, 4, "four different daily hashes");
  assert.equal(w.db.all(`SELECT ${REPORTERS_SQL("'v'", "1")} AS n`)[0].n, 1);
  assert.deepEqual(await feedIds(w, "v"), [2, 1]);
  assert.equal((await call(w, "/v/1")).headers.get("x-robots-tag"), null);
  assert.match(await (await call(w, "/sitemap.xml")).text(), /\/v\/1</);
  const listed = (await getJson(w, "/api/admin/reports", { headers: ADMIN })).body.items.find((r) => r.id === 1);
  assert.equal(listed.reports_for_item, 4);
  assert.equal(listed.reporters_for_item, 1);
  assert.equal((await getJson(w, "/api/admin/queue", { headers: ADMIN })).body.items.some((i) => i.id === 1), false);

  // a second line on the same day is a second reporter: off the lists, quiet page, in the queue
  assert.equal((await report(w, 1, "203.0.113.51")).status, 201);
  assert.equal(w.db.all(`SELECT ${REPORTERS_SQL("'v'", "1")} AS n`)[0].n, 2);
  assert.deepEqual(await feedIds(w, "v"), [2]);
  assert.equal((await call(w, "/v/1")).headers.get("x-robots-tag"), "noindex");
  assert.doesNotMatch(await (await call(w, "/sitemap.xml")).text(), /\/v\/1</);
  assert.equal((await getJson(w, "/api/admin/queue", { headers: ADMIN })).body.items.find((i) => i.id === 1)?.reason, "reported");
  // and it stays reported on later days (the highest single day counts)
  ageReports(w, 5);
  assert.equal(w.db.all(`SELECT ${REPORTED_SQL("'v'", "1")} AS n`)[0].n, 1);
});

test("reports: an item nobody reported counts zero reporters, never NULL", async () => {
  const w = await seeded();
  assert.equal(w.db.all(`SELECT ${REPORTERS_SQL("'v'", "2")} AS n`)[0].n, 0);
  assert.equal(w.db.all(`SELECT ${REPORTED_SQL("'v'", "2")} AS n`)[0].n, 0);
  assert.equal(w.db.all(`SELECT NOT ${REPORTED_SQL("'v'", "2")} AS n`)[0].n, 1);
});

// ------------------------------------------------------------------ 4. small ones

test("_headers: unknown paths under /js/ and /fonts/ (answered with the page shell) are noindex", () => {
  const text = readFileSync(new URL("../public/_headers", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  for (const dir of ["js", "fonts"]) assert.match(text, new RegExp(`^/${dir}/\\*\\n(?:  .+\\n)*?  X-Robots-Tag: noindex`, "m"));
});

const RELATIVE_SHELL = `<!doctype html>
<html lang="en">
<head>
  <!--meta--><title>Outvoted</title>
  <meta property="og:url" content="/">
  <meta property="og:image" content="/og-home.png?v=9">
  <meta name="twitter:image" content="/og-home.png?v=9"><!--/meta-->
</head>
<body><main id="app"><!--ssr--></main><!--boot--></body>
</html>`;
const relativeWorld = () => {
  const w = world();
  w.env.ASSETS = { fetch: async () => new Response(RELATIVE_SHELL, { headers: { "content-type": "text/html" } }) };
  return w;
};

test("the wait page and the 404 shell carry absolute og:url and og:image, stay noindex and get no canonical link", async () => {
  const w = relativeWorld();
  for (const [path, status] of [[`/t/0x${"a".repeat(64)}`, 200], ["/t/nonsense", 404], ["/nope", 404]]) {
    const res = await call(w, path);
    assert.equal(res.status, status, path);
    const html = await res.text();
    assert.match(html, /<meta property="og:url" content="https:\/\/outvoted\.test\/">/, path);
    assert.match(html, /<meta property="og:image" content="https:\/\/outvoted\.test\/og-home\.png\?v=9">/, path);
    assert.match(html, /<meta name="twitter:image" content="https:\/\/outvoted\.test\/og-home\.png\?v=9">/, path);
    assert.match(html, /<meta name="robots" content="noindex">/, path);
    assert.doesNotMatch(html, /rel="canonical"/, path);
    assert.equal(res.headers.get("x-robots-tag"), "noindex", path);
  }
});

test("a response served from the Worker's cache carries no Age or CF-Cache-Status header", async () => {
  const w = await seeded();
  const match = w.cache.match.bind(w.cache);
  w.cache.match = async (req) => {
    const hit = await match(req);
    if (hit) {
      hit.headers.set("age", "59865");
      hit.headers.set("cf-cache-status", "HIT");
    }
    return hit;
  };
  for (const path of ["/api/v/1", "/og/v/1.png?s=TRUE", "/api/feed", "/sitemap.xml"]) {
    await call(w, path);
    const res = await call(w, path);
    assert.equal(res.headers.get("x-cache"), "hit", path);
    assert.equal(res.headers.get("age"), null, path);
    assert.equal(res.headers.get("cf-cache-status"), null, path);
    assert.match(res.headers.get("cache-control"), /max-age=\d+/, path);
  }
});

const CUT = "The Great Wall is not visible from the Moon with the naked eye; it is barely visible from low Earth orbit under ideal";
const check = (summary) => ({
  kind: "v", id: 7, verdict: "FALSE", claim: "The Great Wall of China is visible from the Moon.", summary, reasoning: "", sources: [], created_at: "2026-11-18T10:00:00Z", jury: null,
});

test("a summary the contract cut mid-sentence ends with an ellipsis on the page and in the description tags", () => {
  assert.equal(ssr.cutMark(CUT), `${CUT}…`);
  const item = check(`False: ${CUT}`);
  assert.equal(ssr.summaryText(item), `${CUT}…`);
  const description = ssr.itemDescription(item);
  assert.ok(description.startsWith(`${CUT}… `), description);
  assert.ok(!description.includes("ideal."), "never a full stop after the cut");
  const meta = ssr.itemMeta(item, { site: "https://outvoted.test" });
  for (const tag of ['name="description"', 'property="og:description"', 'name="twitter:description"']) {
    assert.ok(meta.includes(`<meta ${tag} content="${CUT}… `), tag);
  }
  assert.ok(ssr.article(item).includes(`<p class="ssr-summary">${CUT}…</p>`));
});

test("complete summaries are left alone: a short one without a full stop, and a long one that ends its sentence", () => {
  const short = "Gabriel García Márquez won the Nobel Prize in Literature in 1982";
  assert.equal(ssr.cutMark(short), short);
  assert.ok(ssr.itemDescription(check(`True: ${short}`)).startsWith(`${short}. `));
  assert.ok(ssr.article(check(`True: ${short}`)).includes(`<p class="ssr-summary">${short}</p>`));
  for (const end of [".", "!", "?", '."', ".)", "…"]) {
    const long = `${"word ".repeat(22).trim()}${end}`;
    assert.equal(ssr.cutMark(long), long, end);
  }
  // the server page and the app (web/src/html.js markCut) mark the same texts
  assert.equal(ssr.CUT_FROM, CUT_MIN);
  for (const s of [CUT, short, `${CUT},`, "x".repeat(100), "x".repeat(101), `${"word ".repeat(22).trim()}.`]) assert.equal(ssr.cutMark(s), markCut(s), s);
  assert.equal(ssr.cutMark(""), "");
  assert.equal(ssr.cutMark(null), "");
  assert.equal(ssr.cutMark("x".repeat(ssr.CUT_FROM)), "x".repeat(ssr.CUT_FROM));
  assert.equal(ssr.cutMark("x".repeat(ssr.CUT_FROM + 1)), `${"x".repeat(ssr.CUT_FROM + 1)}…`);
});

// ------------------------------------------------------------------ 6. card renders

const isPng = async (res) => {
  const bytes = new Uint8Array(await res.arrayBuffer());
  return bytes.length > 8 && [137, 80, 78, 71].every((b, i) => bytes[i] === b);
};
const isFallback = (res) => /^fallback/.test(res.headers.get("x-card") || "");

test("cards: past the isolate's render ration a card is answered with a stand-in image, never an error, and nothing is cached", async () => {
  const w = await seeded({ env: { CARD_RENDERS_PER_MINUTE: "2" } });
  const a = await call(w, "/og/v/1.png?s=TRUE");
  const b = await call(w, "/og/v/2.png");
  assert.equal(isFallback(a) || isFallback(b), false);
  assert.equal(w.cards.renders, 2);
  const puts = w.cache.puts;
  const c = await call(w, "/og/p/1.png");
  assert.equal(c.status, 200);
  assert.equal(c.headers.get("content-type"), "image/png");
  assert.equal(c.headers.get("cache-control"), "no-store");
  assert.equal(c.headers.get("x-card"), "fallback; busy");
  assert.ok(await isPng(c));
  assert.equal(w.cards.renders, 2, "no third render");
  assert.equal(w.cache.puts, puts, "the stand-in is not stored as the card");
  assert.ok(w.logs.some((l) => l.includes("card_deferred")));
  // cards already rendered are still served from the cache
  const again = await call(w, "/og/v/1.png?s=TRUE");
  assert.equal(again.headers.get("x-cache"), "hit");
  assert.deepEqual(new Uint8Array(await again.arrayBuffer()), PNG);
  // the API is not affected
  assert.equal((await call(w, "/api/p/1")).status, 200);
});

test("cards: browsers cannot use up the whole ration: a share is kept for link-preview crawlers, which still get the real card", async () => {
  assert.equal(crawlerRenderShare(CARD_RENDERS_PER_MINUTE), 4);
  assert.deepEqual([0, 1, 2, 3, 30].map(crawlerRenderShare), [0, 0, 0, 1, 12]);
  const w = await seeded({ env: { CARD_RENDERS_PER_MINUTE: "3" } });
  // Two visitors' pages fetch their cards (copy, save or share): the browsers' part is spent.
  for (const path of ["/og/v/1.png?s=TRUE", "/og/v/2.png"]) assert.equal(isFallback(await call(w, path)), false);
  assert.equal(w.cards.renders, 2);
  const visitor = await call(w, "/og/p/1.png");
  assert.equal(visitor.headers.get("x-card"), "fallback; busy");
  assert.equal(w.cards.renders, 2);
  // X's crawler asks for the same card in the same minute: it gets the card, stored for everyone.
  const bot = await call(w, "/og/p/1.png", { headers: { "user-agent": "Twitterbot/1.0" } });
  assert.equal(bot.status, 200);
  assert.equal(bot.headers.get("x-card"), null);
  assert.notEqual(bot.headers.get("cache-control"), "no-store");
  assert.deepEqual(new Uint8Array(await bot.arrayBuffer()), PNG);
  assert.equal(w.cards.renders, 3);
  assert.equal((await call(w, "/og/p/1.png")).headers.get("x-cache"), "hit");
  // The whole ration still bounds crawlers too.
  resetState();
  const full = await seeded({ env: { CARD_RENDERS_PER_MINUTE: "1" } });
  const fb = { headers: { "user-agent": "facebookexternalhit/1.1" } };
  assert.equal(isFallback(await call(full, "/og/v/1.png", fb)), false);
  assert.ok(isFallback(await call(full, "/og/v/2.png", fb)));
});

test("cards: the ration has a default, CARD_RENDERS_PER_MINUTE = 0 switches rendering off, and a bad value falls back to the default", async () => {
  assert.ok(CARD_RENDERS_PER_MINUTE >= 1 && CARD_RENDERS_PER_MINUTE <= 60);
  const off = await seeded({ env: { CARD_RENDERS_PER_MINUTE: "0" } });
  assert.ok(isFallback(await call(off, "/og/v/1.png?s=TRUE")));
  assert.equal(off.cards.renders, 0);
  resetState();
  const bad = await seeded({ env: { CARD_RENDERS_PER_MINUTE: "lots" } });
  assert.equal(isFallback(await call(bad, "/og/v/1.png?s=TRUE")), false);
  assert.equal(bad.cards.renders, 1);
});

test("cards: a render that fails is answered with the stand-in image (200, not stored), and the next request renders", async () => {
  const w = await seeded();
  const render = w.cards.renderPng;
  w.cards.renderPng = async () => {
    throw new Error("boom");
  };
  const res = await call(w, "/og/v/1.png?s=TRUE");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-card"), "fallback; error");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.ok(await isPng(res));
  assert.ok(w.logs.some((l) => l.includes("card_error")));
  assert.equal(w.cache.keys().some((k) => k.includes("/__cache/og/v/1.png")), false);
  w.cards.renderPng = render;
  const ok = await call(w, "/og/v/1.png?s=TRUE");
  assert.equal(isFallback(ok), false);
  assert.deepEqual(new Uint8Array(await ok.arrayBuffer()), PNG);
});

test("cards: the stand-in is the site's static home card when the asset layer has it", async () => {
  const w = await seeded({ env: { CARD_RENDERS_PER_MINUTE: "0" } });
  const home = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 9, 9, 9, 9]);
  const assets = w.env.ASSETS;
  w.env.ASSETS = {
    fetch: async (req) =>
      new URL(req.url).pathname === "/og-home.png" ? new Response(home.slice(), { headers: { "content-type": "image/png" } }) : assets.fetch(req),
  };
  const res = await call(w, "/og/v/1.png?s=TRUE");
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), home);
});

test("cards: HEAD never renders, and a missing or removed item is still 404 or 410", async () => {
  const w = await seeded();
  const head = await call(w, "/og/v/1.png?s=TRUE", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-type"), "image/png");
  assert.equal(w.cards.renders, 0);
  assert.equal(w.cache.keys().some((k) => k.includes("/__cache/og/v/1.png")), false);
  await call(w, "/og/v/1.png?s=TRUE");
  assert.equal(w.cards.renders, 1);
  assert.equal((await call(w, "/og/v/1.png?s=TRUE", { method: "HEAD" })).headers.get("x-cache"), "hit");
  assert.equal((await call(w, "/og/v/999999.png")).status, 404);
  await call(w, "/api/admin/hide", { method: "POST", headers: ADMIN, body: { kind: "v", id: 2, reason: "other" } });
  assert.equal((await call(w, "/og/v/2.png")).status, 410);
});
