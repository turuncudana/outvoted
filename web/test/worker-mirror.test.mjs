// Track B1: web/worker/mirror.js (ingest verifier, upserts, generations, cron sync) on node:sqlite.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { handle, makeApp, resetState } from "../worker/api.js";
import {
  claimKey, genForId, guessProvisional, ingest, latestIds, liveGeneration, loadContext, normalizeDict, runCron, upsertItem,
} from "../worker/mirror.js";
import { makeChain } from "../worker/chain.js";
import { readFileSync } from "node:fs";
import { normClaim, typedClaim } from "../shared/claim.js";
import { CONFIG, HASH, V1, fixture, makeCtx, variants, world } from "./worker-shim.test.mjs";

beforeEach(() => resetState());

function appFor(w, ctx = makeCtx()) {
  const chain = makeChain({ rpcUrl: w.studio.rpcUrl, fetchFn: w.studio.fetch, limiter: null, log: (l) => w.logs.push(l) });
  const request = new Request("https://worker.test/api/ingest", { method: "POST", headers: { "user-agent": "test", "cf-connecting-ip": "203.0.113.9" } });
  return { app: makeApp(w.env, { ...w.deps, chain }, { request, ctx }), ctx };
}

test("ingest: accepts our settle_promise, mirrors the promise with one gen_call, stores jury and timings", async () => {
  const w = world();
  const { app, ctx } = appFor(w);
  const r = await ingest(app, HASH.settle);
  await ctx.flush();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { kind: "p", id: 1, status: "FINALIZED", provisional: false });
  assert.equal(w.studio.calls.gen_call, 1);
  const row = w.db.all("SELECT * FROM items WHERE kind = 'p' AND id = 1")[0];
  assert.equal(row.status, "KEPT");
  assert.equal(row.settle_tx_hash, HASH.settle);
  assert.equal(row.tx_hash, null); // the settle transaction did not create the promise
  assert.equal(JSON.parse(row.jury).rounds_count, 2);
  const tx = w.db.all("SELECT * FROM txs WHERE hash = ?", HASH.settle)[0];
  assert.equal(tx.method, "settle_promise");
  assert.ok(tx.queue_ms > 0 && tx.exec_ms > 0);
});

test("ingest is idempotent: a second call answers from D1 without any RPC", async () => {
  const w = world();
  const { app } = appFor(w);
  const first = await ingest(app, HASH.claim2);
  const before = { ...w.studio.calls, log: undefined };
  const second = await ingest(app, HASH.claim2);
  assert.deepEqual(second, first);
  assert.equal(w.studio.calls.gen_call, before.gen_call);
  assert.equal(w.studio.calls.status, before.status);
  assert.equal(w.studio.calls.tx, before.tx);
  const row = w.db.all("SELECT * FROM items WHERE kind = 'v' AND id = 2")[0];
  assert.equal(row.requests, 1);
  assert.equal(row.tx_hash, HASH.claim2);
  assert.equal(row.post_id, "");
  assert.ok(row.claim_key, "typed claims get a find key");
  assert.ok(!row.data.includes("post_text"), "X post text never enters the mirror");
  assert.ok(!row.data.includes("only use 10%"), "the typed text is kept only as a hash");
});

test("ingest rejects another contract, another method and UNDETERMINED", async () => {
  const w = world();
  const { app } = appFor(w);
  const v = variants();
  const other = await ingest(app, HASH.oldclaim);
  assert.equal(other.status, 403);
  assert.equal(other.body.error, "not_ours");
  const method = await ingest(app, v.otherMethod.hash);
  assert.equal(method.status, 403);
  assert.equal(method.body.error, "not_ours");
  const und = await ingest(app, v.undetermined.hash);
  assert.equal(und.status, 422);
  assert.deepEqual([und.body.error, und.body.status], ["failed", "UNDETERMINED"]);
  const ce = await ingest(app, v.contractError.hash);
  assert.equal(ce.status, 422);
  assert.equal(ce.body.message, "deadline is in the past");
  assert.equal(w.studio.calls.gen_call, 0, "rejected transactions never cost a contract read");
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM items")[0].n, 0);
  // A failure is remembered: asking again costs nothing.
  const calls = w.studio.calls.status;
  assert.equal((await ingest(app, v.undetermined.hash)).status, 422);
  assert.equal(w.studio.calls.status, calls);
});

test("ingest records how a failed check ended, once per transaction (the website sends no beacon for it)", async () => {
  const w = world();
  const { app, ctx } = appFor(w);
  const v = variants();
  // A check whose contract raised after consensus (BN-09: post gone), built from post1.
  const gone = structuredClone(fixture("post1"));
  gone.hash = "0x" + "5e".repeat(32);
  const lr = gone.consensus_data.leader_receipt.find((r) => r.mode === "leader");
  lr.execution_result = "ERROR";
  lr.result = Buffer.from(Uint8Array.from([1, ...new TextEncoder().encode("post_unavailable: The post is not available.")])).toString("base64");
  w.studio.byHash.set(gone.hash, gone);
  assert.equal((await ingest(app, v.undetermined.hash)).status, 422);
  assert.equal((await ingest(app, gone.hash)).status, 422);
  assert.equal((await ingest(app, v.contractError.hash)).status, 422); // a promise: not a check event
  // Asked again (the browser retries): nothing is counted twice.
  assert.equal((await ingest(app, v.undetermined.hash)).status, 422);
  assert.equal((await ingest(app, gone.hash)).status, 422);
  await ctx.flush();
  const ev = w.db.all("SELECT type, kind, gen FROM events ORDER BY rowid");
  assert.deepEqual(ev, [
    { type: "check_no_majority", kind: "v", gen: "v1" },
    { type: "check_error", kind: "v", gen: "v1" },
  ]);
});

// Live on 10 November 2026: x.com/jack/status/20 ended UNDETERMINED, then read FINALIZED with result
// MAJORITY_DISAGREE while its last leader's receipt still returned 1, the id of an unrelated check.
test("ingest: a transaction no majority accepted is a no-majority failure, never a request for the id it returned", async () => {
  const w = world();
  const { app, ctx } = appFor(w);
  assert.equal((await ingest(app, HASH.post1)).status, 200); // check 1
  const lost = structuredClone(fixture("post1"));
  lost.hash = "0x" + "4d".repeat(32);
  Object.assign(lost, { status: "FINALIZED", result_name: "MAJORITY_DISAGREE", result: 7 });
  w.studio.byHash.set(lost.hash, lost);
  const reads = w.studio.calls.gen_call;
  const r = await ingest(app, lost.hash);
  assert.equal(r.status, 422);
  assert.deepEqual(r.body, { error: "failed", status: "UNDETERMINED", message: "The validators did not reach a majority." });
  assert.equal(w.studio.calls.gen_call, reads, "nothing was stored, so nothing is read");
  assert.equal(w.db.all("SELECT requests FROM items WHERE kind = 'v' AND id = 1")[0].requests, 1, "check 1 gained no request");
  assert.deepEqual(w.db.all("SELECT id, status, error FROM txs WHERE hash = ?", lost.hash), [{ id: null, status: "UNDETERMINED", error: "The validators did not reach a majority." }]);
  // Asked again: answered from D1, still a failure; /t/<hash> keeps the wait page (no redirect).
  const status = w.studio.calls.status;
  assert.deepEqual((await ingest(app, lost.hash)).body.status, "UNDETERMINED");
  assert.equal(w.studio.calls.status, status);
  const page = await handle(new Request(`https://worker.test/t/${lost.hash}`), w.env, makeCtx(), w.deps);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("location"), null);
  await ctx.flush();
  assert.deepEqual(w.db.all("SELECT type, item_id FROM events WHERE type IN ('check_accepted', 'check_no_majority', 'check_error') ORDER BY rowid"), [
    { type: "check_accepted", item_id: 1 }, { type: "check_no_majority", item_id: null },
  ]);
});

test("ingest: pending answers 202, unknown hashes 404, ACCEPTED is provisional", async () => {
  const w = world();
  const { app } = appFor(w);
  const v = variants();
  assert.deepEqual(await ingest(app, v.pending.hash), { status: 202, body: { status: "COMMITTING" } });
  assert.equal((await ingest(app, "0x" + "ab".repeat(32))).status, 404);
  const acc = await ingest(app, v.accepted.hash);
  assert.equal(acc.status, 200);
  assert.equal(acc.body.provisional, true);
  const row = w.db.all("SELECT * FROM items WHERE kind = 'v' AND id = 1")[0];
  assert.equal(row.provisional, 1);
  assert.equal(row.post_id, "20");
  assert.equal(JSON.parse(row.data).lang, "en");
});

test("ingest with the RPC down answers 503 and stores nothing", async () => {
  const w = world({ studio: { down: true } });
  const { app } = appFor(w);
  const r = await ingest(app, HASH.claim2);
  assert.equal(r.status, 503);
  assert.equal(r.headers["retry-after"], "30");
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM txs")[0].n, 0);
});

test("a repeated request for the same item raises requests, not the creating hash", async () => {
  const w = world();
  const dup = structuredClone(fixture("post1"));
  dup.hash = "0x" + "77".repeat(32);
  dup.created_at = "2026-11-09T14:00:00.000000+00:00"; // a v2 dedup answer: same id, later tx
  w.studio.byHash.set(dup.hash, dup);
  const { app } = appFor(w);
  assert.equal((await ingest(app, HASH.post1)).status, 200);
  assert.equal((await ingest(app, dup.hash)).status, 200);
  const row = w.db.all("SELECT * FROM items WHERE kind = 'v' AND id = 1")[0];
  assert.equal(row.tx_hash, HASH.post1);
  assert.equal(row.requests, 2);
});

test("generations: the live one comes from config or the local override; ids find their generation", async () => {
  // The checksummed case is kept: Studio's gen_call does not find a lowercase address.
  // address_p is the promises contract of a pair (docs/relay-design.md); "" with one contract.
  assert.deepEqual(liveGeneration(CONFIG, {}), { gen: "v1", network: "studionet", address: V1, address_p: "", first_id: 1 });
  // A config.js that still holds only CONTRACT (before the deploy rewrites it): studionet, s1, 1.
  assert.deepEqual(liveGeneration({ CONTRACT: ` ${V1} ` }, {}), { gen: "s1", network: "studionet", address: V1, address_p: "", first_id: 1 });
  assert.deepEqual(liveGeneration({ NETWORK: "studionet", GEN: "s2", CONTRACT: V1, FIRST_ID: 1001 }, {}).first_id, 1001);
  const o = liveGeneration(CONFIG, { ALLOW_DEV_OVERRIDES: "true", DEV_GEN: "dev", DEV_CONTRACT: "0xABC", DEV_FIRST_ID: "100" });
  assert.deepEqual(o, { gen: "dev", network: "studionet", address: "0xABC", address_p: "", first_id: 100 });
  const w = world();
  // v1 holds ids 1..2, then a new contract starts at 101: v1 is closed at its highest id.
  await w.db.prepare("INSERT INTO generations (gen, network, address, first_id, last_id, stats, created_at) VALUES ('v1', 'studionet', ?, 1, NULL, ?, 'x')")
    .bind(V1.toLowerCase(), JSON.stringify({ checks: 2, promises: 1 })).run();
  const ctx = await loadContext(w.db, { gen: "s1", network: "studionet", address: "0x" + "12".repeat(20), first_id: 101 });
  assert.equal(ctx.gens.find((g) => g.gen === "v1").last_id, 2);
  assert.equal(genForId(ctx, 2).gen, "v1");
  assert.equal(genForId(ctx, 50), null);
  assert.equal(genForId(ctx, 101).gen, "s1");
  assert.deepEqual(latestIds({ first_id: 101, stats: JSON.stringify({ first_id: 101, checks: 3, latest_check_id: 103, latest_promise_id: 0, promises: 0 }) }), { v: 103, p: 100 });
});

test("normalizeDict: v1 shapes gain post_id and lang, lose post_text; v2 shapes pass through; checks are English", () => {
  const v1 = normalizeDict("v", { id: 1, post_url: "https://x.com/a/status/123?s=20", post_text: "secret", claim: "García Márquez met Müller" });
  assert.equal(v1.post_id, "123");
  assert.equal(v1.lang, "en");
  assert.equal("post_text" in v1, false);
  const v2 = normalizeDict("v", { id: 2, post_id: "", lang: "en", claim: "x", sources: [] });
  assert.equal(v2.post_id, "");
  // a check stored by an earlier contract with another language code is served as English
  assert.equal(normalizeDict("v", { id: 3, post_id: "", lang: "de", claim: "x", sources: [] }).lang, "en");
  const p = normalizeDict("p", { id: 1, text: "I will", evidence_urls: [] });
  assert.equal(p.handle_verified, false);
});

test("cron: one stats() call, pages missing ids 20 at a time, backfills transactions from the explorer", async () => {
  const w = world();
  const { app, ctx } = appFor(w);
  const report = await runCron(app);
  await ctx.flush();
  assert.deepEqual(report.errors, []);
  assert.equal(report.stats.checks, 2);
  // stats + get_checks + get_promises
  assert.equal(w.studio.calls.gen_call, 3);
  const items = w.db.all("SELECT kind, id, tx_hash, settle_tx_hash, jury, provisional FROM items ORDER BY kind, id");
  assert.deepEqual(items.map((r) => `${r.kind}${r.id}`), ["p1", "v1", "v2"]);
  // Exact-time explorer search found every creating transaction, and the promise's settle tx.
  const byKey = Object.fromEntries(items.map((r) => [`${r.kind}${r.id}`, r]));
  assert.equal(byKey.v1.tx_hash, HASH.post1);
  assert.equal(byKey.v2.tx_hash, HASH.claim2);
  assert.equal(byKey.p1.tx_hash, HASH.make);
  assert.equal(byKey.p1.settle_tx_hash, HASH.settle);
  assert.ok(byKey.v1.jury && byKey.p1.jury);
  assert.equal(byKey.v1.provisional, 0); // the fixtures are FINALIZED
  assert.ok(w.studio.calls.explorer >= 3);
  // A second run finds nothing missing: only the stats() read.
  const calls = w.studio.calls.gen_call;
  const again = await runCron(app);
  assert.equal(again.upserted, 0);
  assert.equal(w.studio.calls.gen_call, calls + 1);
});

test("upsertItem leaves moderation columns alone and reports real changes only", async () => {
  const w = world();
  const dict = { id: 9, post_id: "5", lang: "en", claim: "c", verdict: "TRUE", summary: "True: s", sources: [], created_at: new Date().toISOString() };
  assert.equal((await upsertItem(w.db, { gen: "v1", kind: "v", dict })).changed, true);
  w.db.db.exec("UPDATE items SET reviewed = 1, hidden = 1 WHERE id = 9");
  assert.equal((await upsertItem(w.db, { gen: "v1", kind: "v", dict })).changed, false);
  await upsertItem(w.db, { gen: "v1", kind: "v", dict: { ...dict, summary: "True: changed" } });
  const row = w.db.all("SELECT reviewed, hidden, provisional FROM items WHERE id = 9")[0];
  assert.deepEqual(row, { reviewed: 1, hidden: 1, provisional: 1 });
});

test("claim keys match the contract's _claim_key(_typed(claim)) byte for byte (R-04)", async () => {
  // test/fixtures/claim-keys.json is written by the contract's own helpers and checked against them in
  // tests/direct/test_audit.py, so this table cannot drift from contracts/outvoted.py.
  const rows = JSON.parse(readFileSync(new URL("./fixtures/claim-keys.json", import.meta.url), "utf8"));
  assert.ok(rows.length >= 30);
  for (const r of rows) {
    const at = JSON.stringify(r.text).slice(0, 60);
    assert.equal(typedClaim(r.text), r.typed, at);
    assert.equal(normClaim(r.text), r.norm, at);
    assert.equal(await claimKey(r.text), r.norm ? r.key : null, at);
    assert.equal(await claimKey(r.typed), r.norm ? r.key : null, `stored form of ${at}`);
  }
  assert.equal(await claimKey("The Earth is flat;"), await claimKey("The Earth is flat"));
  assert.equal(await claimKey("The Earth https://a.example/x is flat"), await claimKey("The Earth is flat"));
  assert.notEqual(await claimKey("The Earth is not flat"), await claimKey("The Earth is flat"));
  assert.equal(await claimKey(" .?! "), null);
});

test("ingest at FINALIZED refreshes the jury and clears provisional with one contract read", async () => {
  const w = world();
  const acc = variants().accepted; // post1, still ACCEPTED
  w.studio.byHash.set(acc.hash, acc);
  const { app } = appFor(w);
  const first = await ingest(app, acc.hash);
  assert.deepEqual(first.body, { kind: "v", id: 1, status: "ACCEPTED", provisional: true });
  assert.equal(JSON.parse(w.db.all("SELECT jury FROM items WHERE id = 1")[0].jury).rotations, 2);
  // Asked again within 15 s: answered from D1, no RPC at all.
  const before = { ...w.studio.calls };
  assert.equal((await ingest(app, acc.hash)).body.provisional, true);
  assert.deepEqual([w.studio.calls.status, w.studio.calls.tx, w.studio.calls.gen_call], [before.status, before.tx, before.gen_call]);
  // The transaction is final now, and its consensus record changed in the meantime.
  acc.status = "FINALIZED";
  acc.rotation_count = 5;
  w.db.db.prepare("UPDATE txs SET checked_at = ?").run(new Date(Date.now() - 60e3).toISOString());
  const again = await ingest(app, acc.hash);
  assert.deepEqual(again.body, { kind: "v", id: 1, status: "FINALIZED", provisional: false });
  assert.equal(w.studio.calls.gen_call, before.gen_call + 1, "exactly one contract read");
  const row = w.db.all("SELECT provisional, jury FROM items WHERE id = 1")[0];
  assert.equal(row.provisional, 0);
  assert.equal(JSON.parse(row.jury).rotations, 5, "the jury is read again at FINALIZED");
  assert.equal(w.db.all("SELECT status FROM txs WHERE hash = ?", acc.hash)[0].status, "FINALIZED");
});

test("cron: provisional rows are finalized with a fresh jury once their transaction is FINALIZED", async () => {
  const w = world();
  const acc = variants().accepted;
  w.studio.byHash.set(acc.hash, acc);
  const { app } = appFor(w);
  await ingest(app, acc.hash);
  let report = await runCron(app);
  assert.equal(report.finalized, 0);
  assert.equal(w.db.all("SELECT provisional FROM items WHERE kind = 'v' AND id = 1")[0].provisional, 1);
  acc.status = "FINALIZED";
  acc.rotation_count = 4;
  report = await runCron(app);
  assert.equal(report.finalized, 1, JSON.stringify(report.errors));
  const row = w.db.all("SELECT provisional, jury, tx_hash FROM items WHERE kind = 'v' AND id = 1")[0];
  assert.deepEqual([row.provisional, JSON.parse(row.jury).rotations, row.tx_hash], [0, 4, acc.hash]);
});

test("cron: rows whose finalization keeps failing do not starve the others", async () => {
  const w = world();
  const { app } = appFor(w);
  await app.context(); // the v1 generation row
  const ago = (m) => new Date(Date.now() - m * 60e3).toISOString();
  // Three provisional checks whose FINALIZED transaction names an id the contract cannot return,
  // and one that can be finalized, last in line.
  const insert = (id, hash, checked) =>
    w.db.db
      .prepare(
        "INSERT INTO items (gen, kind, id, data, status, lang, tx_hash, provisional, post_id, created_at, updated_at, checked_at) VALUES ('v1', 'v', ?, ?, 'TRUE', 'en', ?, 1, '', ?, ?, ?)"
      )
      .run(id, JSON.stringify({ id, claim: "c", verdict: "TRUE" }), hash, ago(5), ago(5), checked);
  for (const id of [5, 6, 7]) {
    const t = structuredClone(fixture("post1"));
    t.hash = "0x" + String(id).repeat(64);
    w.studio.byHash.set(t.hash, t);
    insert(id, t.hash, ago(10));
  }
  insert(1, HASH.post1, ago(5));
  const limits = { pages: 0, lookups: 0 };
  await runCron(app, limits);
  await runCron(app, limits);
  assert.equal(w.db.all("SELECT provisional FROM items WHERE kind = 'v' AND id = 1")[0].provisional, 0, "finalized by the second run at the latest");
});

test("a generation that now names another contract drops the old contract's rows, keeps takedowns", async () => {
  const w = world();
  const { app } = appFor(w);
  await ingest(app, HASH.claim2);
  await w.db.prepare("INSERT INTO hidden (gen, kind, id, reason_code, created_at) VALUES ('v1', 'v', 2, 'legal', 'x')").run();
  await w.db.prepare("UPDATE generations SET stats = ?, stats_at = ?").bind(JSON.stringify({ checks: 2 }), new Date().toISOString()).run();
  const logs = [];
  const moved = "0x" + "12".repeat(20);
  const ctx = await loadContext(w.db, { gen: "v1", network: "studionet", address: moved, first_id: 1 }, null, (l) => logs.push(l));
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM items")[0].n, 0);
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM txs")[0].n, 0);
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM hidden")[0].n, 1);
  const g = ctx.gens.find((x) => x.gen === "v1");
  assert.deepEqual([g.address, g.stats, g.stats_at, g.last_id], [moved, null, null, null]);
  assert.match(logs.join("\n"), /generation_moved/);
  // Only the case changed: same contract, nothing dropped.
  await ingest(appFor(w).app, HASH.claim2);
  await loadContext(w.db, { gen: "v1", network: "studionet", address: V1.toLowerCase(), first_id: 1 });
  const n = w.db.all("SELECT COUNT(*) AS n FROM items")[0].n;
  await loadContext(w.db, { gen: "v1", network: "studionet", address: V1, first_id: 1 });
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM items")[0].n, n);
});

test("feed, find, sitemap and counts leave out a stale generation whose ids overlap the live one", async () => {
  const w = world();
  const ctx = makeCtx();
  const req = (path) => handle(new Request(`https://worker.test${path}`), w.env, ctx, w.deps);
  assert.equal((await req("/api/config")).status, 200); // makes v1 (config) the live generation
  // Rows left by a local test against another contract, under another generation name.
  await w.db.prepare("INSERT INTO generations (gen, network, address, first_id, last_id, created_at) VALUES ('dev', 'studionet', ?, 1, 5, 'x')").bind("0x" + "34".repeat(20)).run();
  await upsertItem(w.db, { gen: "dev", kind: "v", dict: { id: 3, post_id: "777", lang: "en", claim: "Old test claim", verdict: "TRUE", summary: "True: x", sources: [], created_at: "2026-11-01T00:00:00+00:00" } });
  await ingest(appFor(w).app, HASH.post1);
  const feed = await (await req("/api/feed?kind=v")).json();
  assert.deepEqual(feed.items.map((i) => [i.gen, i.id]), [["v1", 1]]);
  assert.equal((await (await req("/api/find?post=777")).json()).item, null);
  assert.ok(!(await (await req("/sitemap.xml")).text()).includes("/v/3<"));
  assert.equal((await (await req("/api/stats")).json()).checks, 1);
  // /v/3 belongs to the live generation, which has no check 3: the stale row is never served.
  assert.equal((await req("/api/v/3")).status, 404);
  await ctx.flush();
});

test("guessProvisional: a recent change is provisional, an old or unknown one is final", () => {
  assert.equal(guessProvisional(new Date(Date.now() - 60e3).toISOString()), 1);
  assert.equal(guessProvisional(new Date(Date.now() - 2 * 3600e3).toISOString()), 0);
  assert.equal(guessProvisional(""), 0);
});
