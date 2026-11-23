// Launch audit, Worker side: one test per confirmed finding (W-01 to W-13, S-03, S-04, L-03,
// L-05, L-08, L-11, L-12, L-15). Same harness as worker-routes.test.mjs.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { handle, resetState, scheduled } from "../worker/api.js";
import { liveGeneration, toItem } from "../worker/mirror.js";
import { channelOf } from "../worker/metrics.js";
import { HASH, fixture, makeCtx, world, V1 } from "./worker-shim.test.mjs";
import { encodeCalldata } from "../worker/chain.js";
import { PAGE_META, PRODUCT_NAME } from "../shared/copy.js";

beforeEach(() => resetState());

const ADMIN = { authorization: "Bearer test-admin-token" };
const WEB = new URL("..", import.meta.url);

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
const ingest = (w, hash, opts = {}) => getJson(w, "/api/ingest", { method: "POST", body: { hash }, ...opts });

async function seeded(opts) {
  const w = world(opts);
  for (const h of [HASH.post1, HASH.claim2, HASH.make, HASH.settle]) assert.equal((await ingest(w, h)).res.status, 200, `ingest ${h}`);
  await w.db.prepare("UPDATE generations SET stats = ?, stats_at = ?").bind(JSON.stringify({ checks: 2, promises: 1 }), new Date().toISOString()).run();
  return w;
}
const randomHash = (i) => "0x" + i.toString(16).padStart(4, "0").repeat(16);

// ------------------------------------------------------------------ W-01

test("W-01: misses someone provokes cannot spend the contract reads an ingest needs", async () => {
  const w = world();
  for (const h of [HASH.post1, HASH.claim2, HASH.make]) assert.equal((await ingest(w, h)).res.status, 200);
  // No cached count: every unmirrored id costs one contract read until the miss budget is gone.
  let refused = 0;
  for (let id = 3; id < 40; id++) if ((await call(w, `/api/v/${id}`)).status === 503) refused++;
  assert.ok(refused > 0, "the miss budget ran out");
  assert.ok(w.logs.some((l) => l.includes("gen_call_refused")));
  const r = await ingest(w, HASH.settle);
  assert.equal(r.res.status, 200, "a real ingest still gets its contract read");
  assert.equal(r.body.kind, "p");
});

test("W-01: 'no such id' is remembered for a minute, so repeating the request costs no second read", async () => {
  const w = await seeded();
  const calls = w.studio.calls.gen_call;
  assert.equal((await call(w, "/api/v/4")).status, 404);
  assert.equal(w.studio.calls.gen_call, calls + 1);
  const real = Date.now;
  try {
    Date.now = () => real() + 40e3;
    assert.equal((await call(w, "/v/4")).status, 404);
    assert.equal((await call(w, "/og/v/4.png")).status, 404);
  } finally {
    Date.now = real;
  }
  assert.equal(w.studio.calls.gen_call, calls + 1, "still one read 40 s later");
});

// ------------------------------------------------------------------ W-02

test("W-02: unknown hashes are remembered briefly and transaction reads have a budget", async () => {
  const w = await seeded();
  const before = { status: w.studio.calls.status, tx: w.studio.calls.tx };
  for (let i = 0; i < 5; i++) assert.equal((await ingest(w, randomHash(7))).res.status, 404);
  assert.equal(w.studio.calls.status - before.status, 1, "one upstream call for five requests with the same unknown hash");
  for (let i = 0; i < 5; i++) assert.equal((await call(w, `/api/queue?hash=${randomHash(8)}`)).status, 404);
  assert.equal(w.studio.calls.tx - before.tx, 1);
  // Distinct random hashes: the per-isolate budget stops forwarding them.
  let upstream = 0, refused = 0;
  for (let i = 100; i < 400; i++) {
    const n = w.studio.calls.status;
    const s = (await ingest(w, randomHash(i))).res.status;
    if (w.studio.calls.status > n) upstream++;
    if (s === 503) refused++;
  }
  assert.ok(upstream <= 120, `${upstream} upstream calls for 300 random hashes`);
  assert.ok(refused >= 150, `${refused} refused`);
});

test("W-02: POSTs from another site's pages are refused; the site's own origin and scripts are not", async () => {
  const w = await seeded();
  const evil = await ingest(w, HASH.post1, { headers: { origin: "https://evil.example" } });
  assert.equal(evil.res.status, 403);
  assert.equal(evil.body.error, "cross_origin");
  assert.equal((await call(w, "/api/report", { method: "POST", headers: { origin: "https://evil.example" }, body: { kind: "v", id: 1, category: "other" } })).status, 403);
  assert.equal((await ingest(w, HASH.post1, { headers: { origin: "https://outvoted.test" } })).res.status, 200);
  assert.equal((await ingest(w, HASH.post1, { headers: { origin: "https://worker.test" } })).res.status, 200);
  assert.equal((await ingest(w, HASH.post1)).res.status, 200, "no Origin header (curl, the admin script)");
});

// ------------------------------------------------------------------ W-03, L-15

test("W-03: a card fetch is recorded only for a card that exists, and browser cache hits are not", async () => {
  const w = await seeded();
  const n = () => w.db.all("SELECT COUNT(*) AS n FROM events WHERE type = 'card_fetch'")[0].n;
  for (let i = 0; i < 10; i++) assert.equal((await call(w, `/og/v/99${i}.png`)).status, 404);
  assert.equal(n(), 0, "nothing recorded for cards that do not exist");
  await call(w, "/og/v/1.png?s=TRUE");
  assert.equal(n(), 1, "the first render");
  for (let i = 0; i < 5; i++) await call(w, "/og/v/1.png?s=TRUE");
  assert.equal(n(), 1, "cache hits from a browser add nothing");
  await call(w, "/og/v/1.png?s=TRUE", { headers: { "user-agent": "Twitterbot/1.0" } });
  assert.equal(n(), 2, "a crawler's fetch is what the stats count");
});

test("W-03: events are capped per visitor, per address and per day", async () => {
  const { EVENTS_PER_VISITOR_DAY, EVENTS_PER_ADDRESS_DAY, EVENTS_GLOBAL_PER_DAY } = await import("../worker/metrics.js");
  assert.ok(EVENTS_PER_ADDRESS_DAY >= EVENTS_PER_VISITOR_DAY && EVENTS_GLOBAL_PER_DAY > EVENTS_PER_ADDRESS_DAY);
  const w = await seeded();
  const day = new Date().toISOString();
  const count = () => w.db.all("SELECT COUNT(*) AS n FROM events WHERE type = 'page_view'")[0].n;
  // One visitor already at the cap: page views served by the Worker stop adding rows.
  await call(w, "/v/1");
  const mine = w.db.all("SELECT visitor_day_hash AS v FROM events WHERE type = 'page_view'")[0].v;
  const ins = w.db.db.prepare("INSERT INTO events (ts, type, channel, visitor_day_hash) VALUES (?, 'page_view', 'direct', ?)");
  for (let i = 0; i < EVENTS_PER_VISITOR_DAY; i++) ins.run(day, mine);
  let n = count();
  await call(w, "/v/1");
  assert.equal(count(), n, "the per-visitor cap also covers server-recorded events");
  // The same address with a new user agent every time is one address.
  let stored = 0;
  for (let i = 0; i < EVENTS_PER_ADDRESS_DAY + 40; i++) {
    n = count();
    await call(w, "/api/e", { method: "POST", headers: { "user-agent": `agent ${i}`, "cf-connecting-ip": "203.0.113.9" }, body: { type: "page_view" } });
    if (count() > n) stored++;
  }
  assert.ok(stored <= EVENTS_PER_ADDRESS_DAY, `${stored} events from one address`);
  assert.ok(stored >= 100, "an ordinary address is not blocked early");
});

test("L-15: the cron deletes events older than 90 days and reports older than a year", async () => {
  const w = await seeded();
  const old = new Date(Date.now() - 100 * 86400e3).toISOString();
  const recent = new Date(Date.now() - 10 * 86400e3).toISOString();
  w.db.db.prepare("INSERT INTO events (ts, type) VALUES (?, 'page_view'), (?, 'page_view')").run(old, recent);
  const veryOld = new Date(Date.now() - 400 * 86400e3).toISOString();
  w.db.db.prepare("INSERT INTO reports (gen, kind, item_id, category, note, created_at, reporter_day_hash) VALUES ('v1','v',1,'other','', ?, 'x'), ('v1','v',1,'other','', ?, 'y')").run(veryOld, recent);
  await scheduled(w.env, w.deps, makeCtx());
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM events WHERE ts = ?", old)[0].n, 0);
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM events WHERE ts = ?", recent)[0].n, 1);
  assert.deepEqual(w.db.all("SELECT reporter_day_hash AS r FROM reports"), [{ r: "y" }]);
});

// ------------------------------------------------------------------ W-04

test("W-04: a card asked for with a wrong or missing ?s is rendered once, then served from the cache", async () => {
  const w = await seeded();
  const renders = w.cards.renders;
  const a = await call(w, "/og/v/1.png?s=x1");
  assert.equal(a.status, 200);
  assert.equal(a.headers.get("cache-control"), "public, max-age=60", "a mismatched link is not kept long by browsers");
  for (const s of ["x2", "x3", "FALSE", ""]) {
    const r = await call(w, `/og/v/1.png${s ? `?s=${s}` : ""}`);
    assert.equal(r.headers.get("x-cache"), "hit", s);
    assert.equal(r.headers.get("cache-control"), "public, max-age=60");
  }
  assert.equal(w.cards.renders, renders + 1);
  const keys = w.cache.keys().filter((k) => k.includes("/__cache/og/v/1.png"));
  assert.equal(keys.length, 1);
  assert.match(keys[0], /[?&]s=TRUE&/, "stored under the item's real status, never under ?s");
  const right = await call(w, "/og/v/1.png?s=TRUE");
  assert.equal(right.headers.get("cache-control"), "public, max-age=86400");
});

// ------------------------------------------------------------------ W-05

test("W-05: unknown referrer hosts are grouped as 'other' and a share beacon only takes share codes", async () => {
  assert.equal(channelOf("https://buy-cheap-pills-1.example/x"), "other");
  assert.equal(channelOf("https://www.google.com/"), "search");
  assert.equal(channelOf("wa"), "wa");
  const w = await seeded();
  for (let i = 0; i < 5; i++) await call(w, "/v/1", { headers: { referer: `https://buy-cheap-pills-${i}.example/x` } });
  for (let i = 0; i < 5; i++) await call(w, "/api/e", { method: "POST", body: { type: "share_click", kind: "v", id: 1, channel: `spam-${i}.example` } });
  await call(w, "/api/e", { method: "POST", body: { type: "share_click", kind: "v", id: 1, channel: "tg" } });
  const m = (await getJson(w, "/api/metrics")).body;
  assert.deepEqual(Object.keys(m.visits_by_channel), ["other"]);
  assert.ok(!JSON.stringify(m).includes(".example"), "no hostname of anyone's choosing on the public stats");
  assert.equal(m.shares_by_channel.tg, 1);
});

// ------------------------------------------------------------------ W-06, S-03, S-04 (headers)

const CSP_PARTS = [
  "default-src 'self'", "script-src 'self' https://platform.twitter.com", "object-src 'none'", "base-uri 'none'",
  "form-action 'self'", "frame-ancestors 'none'", "font-src 'self'",
];

test("S-03: every HTML response carries a Content-Security-Policy and refuses framing", async () => {
  const w = await seeded();
  const shell = readFileSync(new URL("public/index.html", WEB), "utf8");
  w.env.ASSETS = { fetch: async () => new Response(shell, { headers: { "content-type": "text/html; charset=utf-8" } }) };
  for (const path of ["/", "/promises", "/nope/xyz", "/v/1", "/p/1", `/t/${HASH.post1.replace(/.$/, "0")}`, "/v/999999"]) {
    const res = await call(w, path);
    const csp = res.headers.get("content-security-policy") || "";
    for (const part of CSP_PARTS) assert.ok(csp.includes(part), `${path}: CSP lacks ${part} (${csp})`);
    assert.match(csp, /connect-src 'self' https:\/\/[a-z0-9.-]+/, "the GenLayer RPC origin is allowed");
    assert.ok(!/script-src[^;]*'unsafe-inline'/.test(csp), "no inline scripts");
    assert.equal(res.headers.get("x-frame-options"), "DENY", path);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", path);
    assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin", path);
    assert.match(res.headers.get("strict-transport-security") || "", /max-age=\d{7,}/, path);
    assert.match(res.headers.get("permissions-policy") || "", /camera=\(\)/, path);
  }
  w.env.ASSETS = { fetch: async () => new Response("User-agent: *\n", { headers: { "content-type": "text/plain" } }) };
  for (const path of ["/api/v/1", "/api/config", "/og/v/1.png?s=TRUE", "/sitemap.xml", "/robots.txt", "/api/nothing"]) {
    const res = await call(w, path);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", path);
    assert.equal(res.headers.get("x-frame-options"), "DENY", path);
    assert.match(res.headers.get("content-security-policy") || "", /frame-ancestors 'none'/, path);
  }
  // http (local wrangler): no HSTS, so localhost is never pinned to https.
  const local = await call(w, "/v/1", { origin: "http://localhost:8793" });
  assert.equal(local.headers.get("strict-transport-security"), null);
});

test("S-03: static files get their headers from public/_headers, with long caching for hashed chunks", () => {
  const file = new URL("public/_headers", WEB);
  assert.ok(existsSync(file), "web/public/_headers exists");
  const text = readFileSync(file, "utf8");
  assert.match(text, /^\/\*\n(?:  .+\n)*  X-Content-Type-Options: nosniff/m);
  assert.match(text, /X-Frame-Options: DENY/);
  assert.match(text, /^\/js\/chunks\/\*\n  Cache-Control: public, max-age=31536000, immutable/m);
  assert.match(text, /^\/fonts\/\*\n(?:  .+\n)*?  Cache-Control: public, max-age=\d+/m);
  // A missing file under /js/ or /fonts/ is answered with the page shell without the Worker:
  // the policy there lets that answer load and run nothing.
  for (const dir of ["js", "fonts"]) assert.match(text, new RegExp(`^/${dir}/\\*\\n  Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, "m"));
});

// ------------------------------------------------------------------ S-04 (author, query)

test("S-04: the post author's handle and the search query never leave the Worker", async () => {
  const item = toItem(
    { kind: "v", gen: "v1", id: 1, data: JSON.stringify({ id: 1, author: "somehandle", query: "Some Person 2006", text_hash: "abc", post_text: "words", claim: "A claim.", verdict: "TRUE" }) },
    { gen: { address: V1 }, explorer: "https://explorer.test" }
  );
  for (const k of ["author", "query", "text_hash", "post_text"]) assert.equal(k in item, false, k);
  assert.equal(item.claim, "A claim.");
  const w = await seeded();
  w.db.db.exec("UPDATE items SET data = json_set(data, '$.query', 'Jack Dorsey first tweet'), reviewed = 1");
  w.db.db.exec("UPDATE settings SET value = CAST(value AS INTEGER) + 1 WHERE key = 'drev'");
  const bodies = [
    await (await call(w, "/api/v/1")).text(),
    await (await call(w, "/api/feed?kind=v")).text(),
    await (await call(w, "/api/find?post=20")).text(),
    await (await call(w, "/v/1")).text(),
  ];
  for (const b of bodies) {
    assert.ok(b.includes("Jack Dorsey posted the first tweet"), "the item is there");
    assert.ok(!/"author"\s*:/.test(b), "no author key");
    assert.ok(!/"query"\s*:/.test(b), "no query key");
    assert.ok(!b.includes('"jack"'), "no handle");
    assert.ok(!b.includes("post_text"));
  }
});

// ------------------------------------------------------------------ W-07, S-05, L-03

test("L-03: with SITE_ORIGIN set, no link follows the request's Host; other hosts redirect when enforced", async () => {
  const w = await seeded();
  const texts = [];
  for (const path of ["/v/1", "/", "/promises", "/sitemap.xml", "/robots.txt", "/api/config"]) {
    texts.push(await (await call(w, path, { origin: "https://evil.example" })).text());
  }
  assert.ok(texts.every((t) => !t.includes("evil.example")), "evil.example appears nowhere");
  assert.match(texts[0], /<link rel="canonical" href="https:\/\/outvoted\.test\/v\/1">/);
  w.env.ENFORCE_SITE_ORIGIN = "true";
  const moved = await call(w, "/v/1?s=TRUE", { origin: "https://outvoted.someone.workers.dev" });
  assert.equal(moved.status, 301);
  assert.equal(moved.headers.get("location"), "https://outvoted.test/v/1?s=TRUE");
  assert.equal((await call(w, "/og/v/1.png", { origin: "https://outvoted.someone.workers.dev" })).status, 301);
  assert.equal((await call(w, "/v/1", { origin: "https://outvoted.test" })).status, 200);
  assert.equal((await call(w, "/v/1", { origin: "http://localhost:8793" })).status, 200, "local development is never redirected");
});

test("W-07: an empty SITE_ORIGIN on a public host is logged once as a warning", async () => {
  const w = await seeded({ env: { SITE_ORIGIN: "" } });
  await call(w, "/v/1", { origin: "https://outvoted.someone.workers.dev" });
  await call(w, "/v/1", { origin: "https://outvoted.someone.workers.dev" });
  assert.equal(w.logs.filter((l) => l.includes("site_origin_empty")).length, 1);
  const local = await seeded({ env: { SITE_ORIGIN: "" } });
  resetState();
  local.logs.length = 0;
  await call(local, "/v/1", { origin: "http://127.0.0.1:8793" });
  assert.equal(local.logs.filter((l) => l.includes("site_origin_empty")).length, 0);
});

// ------------------------------------------------------------------ W-08

test("W-08: a report needs an item that exists; a full day still takes the first report on an item", async () => {
  const w = await seeded();
  const send = (id, ip, kind = "v") =>
    call(w, "/api/report", { method: "POST", headers: { "cf-connecting-ip": ip }, body: { kind, id, category: "other" } });
  assert.equal((await send(987654321, "198.51.100.1")).status, 404);
  assert.equal((await send(3, "198.51.100.1")).status, 404, "just above the count");
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM reports")[0].n, 0);
  assert.equal((await send(2, "198.51.100.1")).status, 201);
  // The global ceiling is reached (rows written directly): a new report on an item that already
  // has one today is refused, the first one on another item still gets through.
  const { REPORTS_GLOBAL_PER_DAY } = await import("../worker/moderation.js");
  const now = new Date().toISOString();
  const ins = w.db.db.prepare("INSERT INTO reports (gen, kind, item_id, category, note, created_at, reporter_day_hash, address_day_hash) VALUES ('v1', 'v', 2, 'other', '', ?, ?, ?)");
  w.db.db.exec("BEGIN");
  for (let i = 0; i < REPORTS_GLOBAL_PER_DAY; i++) ins.run(now, `r${i}`, `a${i}`);
  w.db.db.exec("COMMIT");
  assert.equal((await send(2, "198.51.100.2")).status, 429);
  assert.equal((await send(1, "198.51.100.3")).status, 201, "the takedown channel stays open for an item nobody reported yet");
  assert.equal((await send(1, "198.51.100.4")).status, 429);
  assert.equal((await send(1, "198.51.100.5", "p")).status, 201);
});

// ------------------------------------------------------------------ W-09

test("W-09: a transaction's claim text only becomes the item's key when it is the item's claim", async () => {
  const forged = structuredClone(fixture("claim2"));
  forged.hash = "0x" + "9c".repeat(32);
  forged.data.calldata = Buffer.from(encodeCalldata({ method: "check_claim", args: ["a totally different claim text"] })).toString("base64");
  const w = world({ txs: [fixture("post1"), fixture("claim2"), forged] });
  assert.equal((await ingest(w, HASH.claim2)).res.status, 200);
  const key = w.db.all("SELECT claim_key AS k FROM items WHERE kind = 'v' AND id = 2")[0].k;
  assert.equal((await ingest(w, forged.hash)).res.status, 200);
  assert.equal(w.db.all("SELECT claim_key AS k FROM items WHERE kind = 'v' AND id = 2")[0].k, key, "the key did not move");
  assert.equal((await getJson(w, `/api/find?claim=${encodeURIComponent("a totally different claim text")}`)).body.item, null);
  assert.equal((await getJson(w, `/api/find?claim=${encodeURIComponent("Humans only use 10% of their brains")}`)).body.item.id, 2);
  assert.ok(w.logs.some((l) => l.includes("claim_key_mismatch")));
});

// ------------------------------------------------------------------ W-11, S-09

test("W-11: DEV_* and RPC_URL overrides apply only with ALLOW_DEV_OVERRIDES", async () => {
  const config = { NETWORK: "studionet", GEN: "s2", CONTRACT: "0xAAA", FIRST_ID: 1 };
  const dev = { DEV_GEN: "dev", DEV_CONTRACT: "0xBBB" };
  assert.equal(liveGeneration(config, dev).address, "0xAAA", "ignored without the switch");
  assert.equal(liveGeneration(config, { ...dev, ALLOW_DEV_OVERRIDES: "true" }).address, "0xBBB");
  // RPC_URL: without the switch the Worker talks to the configured network, not the override.
  const w = world({ env: { ALLOW_DEV_OVERRIDES: "false", RPC_URL: "https://attacker.example/api" } });
  const seen = [];
  w.deps.fetch = async (url) => {
    seen.push(String(typeof url === "string" ? url : url.url));
    return Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32001, message: "Transaction not found" } });
  };
  await ingest(w, randomHash(5));
  assert.ok(seen.length > 0 && seen.every((u) => !u.includes("attacker.example")), seen.join(", "));
  const toml = readFileSync(new URL("wrangler.toml", WEB), "utf8");
  assert.match(toml, /^\[observability\]\s*\nenabled = true/m);
  assert.match(toml, /^\[env\.production\]/m);
  assert.match(toml, /^workers_dev = false/m);
  assert.match(toml, /^preview_urls = false/m);
  assert.ok(!/^ALLOW_DEV_OVERRIDES\s*=\s*"true"/m.test(toml), "never switched on in the committed config");
});

// ------------------------------------------------------------------ W-12, L-05

test("W-12: pause needs an explicit boolean", async () => {
  const w = await seeded();
  const empty = await getJson(w, "/api/admin/pause", { method: "POST", headers: ADMIN });
  assert.equal(empty.res.status, 400);
  assert.equal((await getJson(w, "/api/admin/pause", { method: "POST", headers: ADMIN, body: { paused: "yes" } })).res.status, 400);
  assert.equal((await getJson(w, "/api/stats")).body.writes_paused, false, "an empty POST pauses nothing");
  assert.equal((await getJson(w, "/api/admin/pause", { method: "POST", headers: ADMIN, body: { paused: true } })).body.writes_paused, true);
  assert.equal((await getJson(w, "/api/admin/pause", { method: "POST", headers: ADMIN, body: { paused: "false" } })).body.writes_paused, false);
});

test("L-05: the owner can read reports and the review queue", async () => {
  const w = await seeded();
  await call(w, "/api/report", { method: "POST", body: { kind: "v", id: 1, category: "private_person", note: "This is about me." } });
  await call(w, "/api/report", { method: "POST", headers: { "cf-connecting-ip": "203.0.113.5" }, body: { kind: "v", id: 1, category: "other" } });
  assert.equal((await call(w, "/api/admin/reports")).status, 401);
  assert.equal((await call(w, "/api/admin/queue")).status, 401);
  const r = await getJson(w, "/api/admin/reports", { headers: ADMIN });
  assert.equal(r.res.status, 200);
  assert.equal(r.res.headers.get("cache-control"), "no-store");
  assert.equal(r.body.items.length, 2);
  assert.deepEqual(
    [r.body.items[1].kind, r.body.items[1].id, r.body.items[1].category, r.body.items[1].note, r.body.items[1].path, r.body.items[1].reports_for_item, r.body.items[1].hidden],
    ["v", 1, "private_person", "This is about me.", "/v/1", 2, false]
  );
  assert.ok(!JSON.stringify(r.body).includes("day_hash"), "no visitor hashes");
  const q = await getJson(w, "/api/admin/queue", { headers: ADMIN });
  assert.deepEqual(
    q.body.items.map((i) => [i.kind, i.id, i.path, i.reason]),
    [["v", 2, "/v/2", "sources"], ["v", 1, "/v/1", "reported"]],
    "the check with one source and the reported check wait for the owner"
  );
  assert.equal(q.body.items[0].claim, "Humans use only 10% of their brains.");
  await call(w, "/api/admin/review", { method: "POST", headers: ADMIN, body: { kind: "v", id: 2 } });
  await call(w, "/api/admin/review", { method: "POST", headers: ADMIN, body: { kind: "v", id: 1, state: "unlist" } });
  assert.deepEqual((await getJson(w, "/api/admin/queue", { headers: ADMIN })).body.items, [], "decided items leave the queue");
  assert.equal((await call(w, "/api/admin/reports", { method: "POST", headers: ADMIN })).status, 405);
});

// ------------------------------------------------------------------ W-13

test("W-13: X-Forwarded-For is never taken for the visitor's address", async () => {
  const w = await seeded();
  const send = (i) =>
    call(w, "/api/report", { method: "POST", headers: { "cf-connecting-ip": "", "x-forwarded-for": `203.0.113.${i}`, "user-agent": "same agent" }, body: { kind: "v", id: 1, category: "other" } });
  let ok = 0;
  for (let i = 0; i < 12; i++) if ((await send(i)).status === 201) ok++;
  assert.ok(ok <= 5, `${ok} reports got through by changing X-Forwarded-For`);
});

// ------------------------------------------------------------------ L-08

test("L-08: app pages have their own title, description, og:url and canonical; unknown paths are 404", async () => {
  const shell = readFileSync(new URL("public/index.html", WEB), "utf8");
  const w = await seeded();
  w.env.ASSETS = {
    async fetch(req) {
      const p = new URL(typeof req === "string" ? req : req.url).pathname;
      if (p === "/styles.css") return new Response("body{}", { headers: { "content-type": "text/css" } });
      return new Response(shell, { headers: { "content-type": "text/html; charset=utf-8" } }); // single-page fallback
    },
  };
  for (const [path, meta] of Object.entries(PAGE_META)) {
    const res = await call(w, path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.ok(html.includes(`<title>${meta.title} · ${PRODUCT_NAME}</title>`), `${path} title`);
    assert.ok(html.includes(`<meta property="og:title" content="${meta.title} · ${PRODUCT_NAME}">`), `${path} og:title`);
    assert.ok(html.includes(`<meta property="og:url" content="https://outvoted.test${path}">`), `${path} og:url`);
    assert.equal((html.match(new RegExp(`<link rel="canonical" href="https://outvoted\\.test${path}">`, "g")) || []).length, 1, `${path} canonical`);
    assert.ok(!html.includes('content="A free second opinion on claims you saw anywhere'), `${path} has its own description`);
    assert.ok(!html.includes("—"), "no em dash");
  }
  for (const p of ["/promises", "/how", "/stats", "/removed", "/privacy", "/terms"]) assert.ok(p in PAGE_META, p);
  const home = await (await call(w, "/")).text();
  assert.ok(home.includes(`<title>Check a claim · ${PRODUCT_NAME}</title>`));
  for (const path of ["/nope", "/favicon.txt", "/promises/extra", "/manifest.json"]) {
    const res = await call(w, path);
    assert.equal(res.status, 404, path);
    assert.match(res.headers.get("x-robots-tag") || "", /noindex/, path);
    const html = await res.text();
    assert.match(html, /<meta name="robots" content="noindex">/);
    assert.match(html, /<main id="app">/, "the app still starts and shows its own 404 view");
    assert.ok(!html.includes('rel="canonical"'));
    assert.match(res.headers.get("content-security-policy") || "", /default-src 'self'/, path);
  }
  assert.equal(await (await call(w, "/styles.css")).text(), "body{}");
});

// ------------------------------------------------------------------ L-11, L-12

test("L-11: /api/health reports the cron, the count's age and the mirror's lag", async () => {
  const w = await seeded();
  await scheduled(w.env, w.deps, makeCtx());
  const { res, body } = await getJson(w, "/api/health");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(body.ok, true);
  assert.equal(body.writes_paused, false);
  assert.ok(Date.now() - Date.parse(body.cron_at) < 60e3, "the cron just ran");
  assert.ok(body.stats_age_s < 60);
  assert.deepEqual(body.mirror, { checks: 2, promises: 1, missing_checks: 0, missing_promises: 0 });
  // A cron that has not run for half an hour is not healthy.
  w.db.db.prepare("UPDATE settings SET value = ? WHERE key = 'cron_at'").run(new Date(Date.now() - 1800e3).toISOString());
  const stale = await getJson(w, "/api/health");
  assert.equal(stale.res.status, 503);
  assert.equal(stale.body.ok, false);
});

test("L-12: the sitemap follows new items and lists the pages people can land on", async () => {
  const w = world();
  assert.equal((await ingest(w, HASH.post1)).res.status, 200);
  let xml = await (await call(w, "/sitemap.xml")).text();
  assert.match(xml, /\/v\/1</);
  assert.ok(!xml.includes("/p/1<"));
  for (const h of [HASH.make, HASH.settle]) await ingest(w, h);
  xml = await (await call(w, "/sitemap.xml")).text();
  assert.match(xml, /\/p\/1</, "a new item is listed at once, not an hour later");
  for (const p of ["/promises", "/how", "/stats", "/privacy", "/terms"]) assert.ok(xml.includes(`<loc>https://outvoted.test${p}</loc>`), p);
  assert.match((await call(w, "/sitemap.xml")).headers.get("cache-control"), /max-age=300\b/);
});
