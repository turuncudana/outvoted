// Two contracts, one product (docs/relay-design.md 3.1 and 3.4): the generation with two
// addresses, merged stats, transactions classified against both, and what /api/config,
// /api/health and /api/admin/relay say. Studionet (one contract) stays as it was.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { resetState, scheduled } from "../worker/api.js";
import { classifyTx, fromNodeReceipt, isPair } from "../worker/chain.js";
import { contractOf, liveGeneration, loadContext, mergeStats, toItem } from "../worker/mirror.js";
import { CONFIG, V1, makeCtx, world } from "./worker-shim.test.mjs";
import {
  CHECKS, CLAIM_ARGS, DEPLOYER, FIRST, GEN_PER, PAIR_CONFIG, PROMISES, RELAY_ADDRESS, RELAY_KEY, call, checkDict, claimBody, contractState, hashOf,
  ourReceipt, post, promiseDict, relayWorld, stubRelay,
} from "./fixtures/relay-helpers.mjs";

beforeEach(() => resetState());

const ADMIN = { authorization: "Bearer test-admin-token" };
const getJson = async (w, path, opts) => {
  const res = await call(w, path, opts);
  return { res, body: await res.json() };
};
const cron = (w) => scheduled(w.env, w.deps, makeCtx());
const genRow = (w) => w.db.all("SELECT * FROM generations WHERE gen = 'b1'")[0];
const today = () => new Date().toISOString().slice(0, 10);

// Two checks (one FALSE, one TRUE) on the checks contract and one open promise on the promises contract.
function pairState() {
  return {
    [CHECKS]: contractState({ checks: { [FIRST]: checkDict(FIRST), [FIRST + 1]: checkDict(FIRST + 1, { verdict: "TRUE", claim: "Water boils at 100 degrees Celsius at sea level" }) } }),
    [PROMISES]: contractState({ promises: { [FIRST]: promiseDict(FIRST) } }),
  };
}

// ------------------------------------------------------------------ the generation

test("liveGeneration: a pair has the checks contract as address and the promises contract as address_p", () => {
  assert.deepEqual(liveGeneration(PAIR_CONFIG, {}), { gen: "b1", network: "bradbury", address: CHECKS, address_p: PROMISES, first_id: FIRST });
  // One contract, an empty second address, or the same address twice: no pair.
  for (const p of [undefined, "", "  ", CHECKS, CHECKS.toLowerCase()]) {
    assert.equal(liveGeneration({ ...PAIR_CONFIG, CONTRACT_PROMISES: p }, {}).address_p, "", String(p));
  }
  // The local override has its own second address, and only with the switch.
  const dev = { DEV_GEN: "dev", DEV_CONTRACT: "0xAAA", DEV_CONTRACT_PROMISES: "0xBBB", DEV_NETWORK: "bradbury", DEV_FIRST_ID: "100500" };
  assert.deepEqual(liveGeneration(PAIR_CONFIG, { ...dev, ALLOW_DEV_OVERRIDES: "true" }), { gen: "dev", network: "bradbury", address: "0xAAA", address_p: "0xBBB", first_id: 100500 });
  assert.equal(liveGeneration(PAIR_CONFIG, { ...dev, ALLOW_DEV_OVERRIDES: "true", DEV_CONTRACT_PROMISES: undefined }).address_p, "", "the override alone is one contract");
  assert.equal(liveGeneration(PAIR_CONFIG, dev).address_p, PROMISES, "ignored without the switch");
});

test("contractOf: promises live on the promises contract of a pair, everything else on the generation's address", () => {
  const pair = { gen: "b1", address: CHECKS, address_p: PROMISES };
  assert.equal(contractOf(pair, "v"), CHECKS);
  assert.equal(contractOf(pair, "p"), PROMISES);
  for (const one of [{ address: V1 }, { address: V1, address_p: null }, { address: V1, address_p: "" }]) {
    assert.equal(contractOf(one, "v"), V1);
    assert.equal(contractOf(one, "p"), V1);
  }
  assert.equal(isPair(pair), true);
  assert.equal(isPair({ address: V1, address_p: V1.toLowerCase() }), false);
  assert.equal(isPair({ address: V1, address_p: null }), false);
  // An item without its transaction links the contract it lives on.
  const row = { kind: "p", id: FIRST, gen: "b1", data: JSON.stringify(promiseDict(FIRST)), tx_hash: null, provisional: 0, requests: 1 };
  assert.equal(toItem(row, { gen: pair, explorer: "https://e.test" }).explorer_url, `https://e.test/address/${PROMISES}`);
  assert.equal(toItem({ ...row, kind: "v", data: JSON.stringify(checkDict(FIRST)) }, { gen: pair, explorer: "https://e.test" }).explorer_url, `https://e.test/address/${CHECKS}`);
});

test("classifyTx: a generation matches either address of a pair, and each method only on its own contract", () => {
  const gens = [{ gen: "b1", address: CHECKS, address_p: PROMISES }, { gen: "old", address: V1, address_p: null }];
  const state = (to, method, args, patch) => {
    const c = classifyTx(fromNodeReceipt(ourReceipt(to, method, args, patch)), gens);
    return [c.state, c.reason, c.gen].filter((x) => x !== undefined).join(" ");
  };
  assert.equal(state(CHECKS, "check_claim", CLAIM_ARGS), "unresolved b1");
  assert.equal(state(CHECKS.toLowerCase(), "check_post", ["https://x.com/i/status/20", [], false]), "unresolved b1");
  assert.equal(state(PROMISES, "make_promise", ["", "A promise of twelve characters or more", "https://example.org/p", "2026-12-31", ""]), "unresolved b1");
  assert.equal(state(PROMISES, "settle_promise", [FIRST, [], ""]), "done b1");
  assert.equal(state(PROMISES, "verify_handle", [FIRST, "https://x.com/i/status/20"]), "done b1");
  // The wrong half of the pair.
  assert.equal(state(PROMISES, "check_claim", CLAIM_ARGS), "not_ours method b1");
  assert.equal(state(PROMISES, "check_post", ["https://x.com/i/status/20", [], false]), "not_ours method b1");
  assert.equal(state(CHECKS, "make_promise", ["", "A promise of twelve characters or more", "https://example.org/p", "2026-12-31", ""]), "not_ours method b1");
  assert.equal(state(CHECKS, "settle_promise", [FIRST, [], ""]), "not_ours method b1");
  assert.equal(state(CHECKS, "verify_handle", [FIRST, "https://x.com/i/status/20"]), "not_ours method b1");
  assert.equal(state(CHECKS, "transfer", [1]), "not_ours method b1");
  assert.equal(state("0x" + "77".repeat(20), "check_claim", CLAIM_ARGS), "not_ours contract");
  // One contract takes every method, as before.
  for (const [m, a] of [["check_claim", CLAIM_ARGS], ["settle_promise", [5, []]]]) assert.match(state(V1, m, a), /^(unresolved|done) old$/);
  assert.equal(classifyTx(fromNodeReceipt(ourReceipt(V1, "settle_promise", [5, []])), [{ gen: "old", address: V1 }]).state, "done", "a generation without address_p");
});

// ------------------------------------------------------------------ the cron: one merged stats object

test("the cron reads stats from both contracts and stores one merged object; the mirror fills from each contract", async () => {
  const w = relayWorld({ contracts: pairState() });
  const report = await cron(w);
  assert.deepEqual(report.errors, []);
  const merged = {
    first_id: FIRST,
    checks: 2, latest_check_id: FIRST + 1, verdicts: { TRUE: 1, FALSE: 1, MISLEADING: 0, UNVERIFIABLE: 0 },
    promises: 1, latest_promise_id: FIRST, promise_status: { OPEN: 1, KEPT: 0, BROKEN: 0, UNCLEAR: 0 },
  };
  assert.deepEqual(report.stats, merged);
  const g = genRow(w);
  assert.deepEqual(JSON.parse(g.stats), merged);
  assert.deepEqual([g.address, g.address_p], [CHECKS, PROMISES]);
  assert.ok(Date.now() - Date.parse(g.stats_at) < 60e3);
  // Each read went to the contract that holds it.
  const to = (method) => [...new Set(w.node.reads.filter((r) => r.method === method).map((r) => r.to))];
  assert.deepEqual(to("stats"), [CHECKS, PROMISES]);
  assert.deepEqual(to("get_checks"), [CHECKS]);
  assert.deepEqual(to("get_promises"), [PROMISES]);
  assert.deepEqual(w.db.all("SELECT kind, id FROM items ORDER BY kind DESC, id"), [{ kind: "v", id: FIRST }, { kind: "v", id: FIRST + 1 }, { kind: "p", id: FIRST }]);

  // One product: /api/stats and /api/health read the merged object.
  const stats = (await getJson(w, "/api/stats")).body;
  assert.deepEqual([stats.checks, stats.promises, stats.verdicts], [2, 1, { TRUE: 1, FALSE: 1, MISLEADING: 0, UNVERIFIABLE: 0 }]);
  const health = await getJson(w, "/api/health");
  assert.equal(health.res.status, 200);
  assert.equal(health.body.ok, true);
  assert.deepEqual(health.body.mirror, { checks: 2, promises: 1, missing_checks: 0, missing_promises: 0 });
  assert.deepEqual(health.body.contracts, { checks: CHECKS, promises: PROMISES });
});

test("mergeStats: check keys from the checks contract, promise keys from the promises contract, zeros of the other half ignored", () => {
  const a = { first_id: FIRST, checks: 12, promises: 0, latest_check_id: FIRST + 11, latest_promise_id: 0, verdicts: { TRUE: 5 }, promise_status: { OPEN: 0 } };
  const b = { first_id: FIRST, checks: 0, promises: 3, latest_check_id: 0, latest_promise_id: FIRST + 2, verdicts: { TRUE: 0 }, promise_status: { OPEN: 2 } };
  const both = mergeStats(a, b);
  assert.deepEqual(both, { first_id: FIRST, checks: 12, latest_check_id: FIRST + 11, verdicts: { TRUE: 5 }, promises: 3, latest_promise_id: FIRST + 2, promise_status: { OPEN: 2 } });
  assert.deepEqual(Object.keys(both), ["first_id", "checks", "latest_check_id", "verdicts", "promises", "latest_promise_id", "promise_status"]);
  // A half that was not read keeps what is stored.
  assert.deepEqual(mergeStats({ ...a, checks: 13 }, null, both), { ...both, checks: 13 });
  assert.deepEqual(mergeStats(null, { ...b, promises: 4 }, both), { ...both, promises: 4 });
  // Nothing stored yet: only the half that was read, and the generation's first id.
  assert.deepEqual(mergeStats(null, b, null, FIRST), { first_id: FIRST, promises: 3, latest_promise_id: FIRST + 2, promise_status: { OPEN: 2 } });
});

test("one half of the pair fails: that half stays as stored, the error is reported and stats_at does not move", async () => {
  const contracts = pairState();
  const w = relayWorld({ contracts });
  await cron(w);
  const before = genRow(w);
  await w.db.prepare("UPDATE generations SET stats_at = '2026-11-12T00:00:00.000Z'").run();
  // The promises contract stops answering while a third check arrives.
  contracts[PROMISES].down = true;
  contracts[CHECKS].checks[FIRST + 2] = checkDict(FIRST + 2, { verdict: "MISLEADING", claim: "Lightning never strikes the same place twice" });
  resetState();
  const report = await cron(w);
  assert.ok(report.errors.some((e) => e.startsWith("stats promises:")), report.errors.join(" | "));
  const s = JSON.parse(genRow(w).stats);
  assert.deepEqual([s.checks, s.latest_check_id, s.verdicts.MISLEADING], [3, FIRST + 2, 1], "the checks half is from this run");
  assert.deepEqual([s.promises, s.latest_promise_id, s.promise_status], [1, FIRST, JSON.parse(before.stats).promise_status], "the promises half is the stored one");
  assert.equal(genRow(w).stats_at, "2026-11-12T00:00:00.000Z", "not both halves are fresh");
  assert.equal((await getJson(w, "/api/stats")).body.checks, 3);
  // The other way round.
  contracts[PROMISES].down = false;
  contracts[CHECKS].down = true;
  contracts[PROMISES].promises[FIRST + 1] = promiseDict(FIRST + 1);
  resetState();
  const second = await cron(w);
  assert.ok(second.errors.some((e) => e.startsWith("stats:")));
  const t = JSON.parse(genRow(w).stats);
  assert.deepEqual([t.checks, t.promises, t.latest_promise_id], [3, 2, FIRST + 1]);
  assert.equal(genRow(w).stats_at, "2026-11-12T00:00:00.000Z");
  // Both back: the count's age is fresh again.
  contracts[CHECKS].down = false;
  resetState();
  assert.deepEqual((await cron(w)).errors, []);
  assert.ok(Date.now() - Date.parse(genRow(w).stats_at) < 60e3);
});

test("a pair that never answered for one half is not healthy: stats_at stays empty", async () => {
  const contracts = pairState();
  contracts[PROMISES].down = true;
  const w = relayWorld({ contracts });
  await cron(w);
  assert.equal(genRow(w).stats_at, null);
  assert.equal(JSON.parse(genRow(w).stats).checks, 2);
  const health = await getJson(w, "/api/health");
  assert.equal(health.res.status, 503);
  assert.equal(health.body.ok, false);
});

test("item reads on a pair: a check that is not mirrored is read from the checks contract, a promise from the promises contract", async () => {
  const w = relayWorld({ contracts: pairState() });
  assert.equal((await getJson(w, `/api/v/${FIRST}`)).body.verdict, "FALSE");
  assert.equal((await getJson(w, `/api/p/${FIRST}`)).body.status, "OPEN");
  assert.deepEqual(w.node.reads, [
    { to: CHECKS, method: "get_check", args: [FIRST] },
    { to: PROMISES, method: "get_promise", args: [FIRST] },
  ]);
});

// ------------------------------------------------------------------ the generation moved

test("a changed address of either contract under the same generation name drops the mirrored rows", async () => {
  for (const change of [{ CONTRACT_PROMISES: "0x" + "9a".repeat(20) }, { CONTRACT: "0x" + "9b".repeat(20) }, { CONTRACT_PROMISES: "" }]) {
    resetState();
    const w = relayWorld({ contracts: pairState() });
    await cron(w);
    assert.equal(w.db.all("SELECT COUNT(*) AS n FROM items")[0].n, 3);
    // The same config again: nothing moves.
    await call(w, "/api/config");
    assert.equal(w.db.all("SELECT COUNT(*) AS n FROM items")[0].n, 3);
    assert.ok(!w.logs.some((l) => l.includes("generation_moved")));

    w.deps.config = { ...PAIR_CONFIG, ...change };
    resetState();
    await call(w, "/api/config");
    assert.equal(w.db.all("SELECT COUNT(*) AS n FROM items")[0].n, 0, JSON.stringify(change));
    assert.ok(w.logs.some((l) => l.includes("generation_moved")));
    const g = genRow(w);
    const live = liveGeneration(w.deps.config, {});
    assert.deepEqual([g.address, g.address_p ?? ""], [live.address, live.address_p]);
    assert.equal(g.stats, null, "the old contracts' counts are not the new ones'");
    assert.equal(g.stats_at, null);
    // And the new state is stable: a second request does not move it again.
    const moves = w.logs.filter((l) => l.includes("generation_moved")).length;
    await call(w, "/api/stats");
    assert.equal(w.logs.filter((l) => l.includes("generation_moved")).length, moves);
  }
});

test("a generation mirrored before the pair existed (address_p NULL) is not stale for a config with one contract", async () => {
  const w = world();
  await call(w, "/api/config");
  assert.equal(w.db.all("SELECT address_p FROM generations")[0].address_p, null);
  const ctx = await loadContext(w.db, liveGeneration(CONFIG, {}), null, (l) => w.logs.push(l));
  assert.equal(ctx.live.address, V1);
  assert.ok(!w.logs.some((l) => l.includes("generation_moved")));
});

// ------------------------------------------------------------------ /api/config

test("/api/config on a pair: both contracts, the relay's state and what a maker proof must name", async () => {
  const w = relayWorld({ contracts: pairState() });
  const { body } = await getJson(w, "/api/config");
  assert.equal(body.network, "bradbury");
  assert.equal(body.fees, true);
  assert.equal(body.contract, CHECKS, "contract keeps its meaning: the checks contract");
  assert.deepEqual(body.contracts, { checks: CHECKS, promises: PROMISES });
  assert.deepEqual(body.relay, { enabled: true, open: true, reason: "", daily_cap: 200, per_visitor: 10 });
  assert.deepEqual(body.proof, { chain_id: 4221, contract: PROMISES.toLowerCase() });
  assert.ok(!JSON.stringify(body).includes(RELAY_KEY.slice(2)));
  // The same facts reach the page as boot JSON.
  await cron(w);
  const html = await (await call(w, `/v/${FIRST}`)).text();
  assert.ok(html.includes(`"promises":"${PROMISES}"`), "the boot JSON names the promises contract");
  assert.ok(html.includes('"relay":{"enabled":true,"open":true'));
  // One contract on a fee network: both parts are that contract, and the proof names it.
  resetState();
  const one = relayWorld({ config: { NETWORK: "bradbury", GEN: "b0", CONTRACT: CHECKS, FIRST_ID: FIRST } });
  const single = (await getJson(one, "/api/config")).body;
  assert.deepEqual(single.contracts, { checks: CHECKS, promises: CHECKS });
  assert.deepEqual(single.proof, { chain_id: 4221, contract: CHECKS.toLowerCase() });
  // PROOF_CHAIN_ID reaches the site too, so the browser signs what the Worker checks.
  resetState();
  const other = relayWorld({ env: { PROOF_CHAIN_ID: "61999" } });
  assert.equal((await getJson(other, "/api/config")).body.proof.chain_id, 61999);
});

test("/api/config says why the relay is closed: paused, relay_unconfigured, relay_low_balance, daily_cap, in that order", async () => {
  const reason = async (w) => (await getJson(w, "/api/config")).body.relay;
  const closed = (r) => ({ enabled: true, open: false, reason: r, daily_cap: 200, per_visitor: 10 });
  // Everything wrong at once: paused comes first.
  assert.deepEqual(await reason(relayWorld({ env: { WRITES_PAUSED: "true", RELAY_KEY: "" } })), closed("paused"));
  assert.deepEqual(await reason(relayWorld({ env: { RELAY_KEY: "" } })), closed("relay_unconfigured"));
  assert.deepEqual(await reason(relayWorld({ env: { RELAY_KEY: "0xnot-a-key" } })), closed("relay_unconfigured"));
  const unwired = relayWorld();
  delete unwired.deps.openRelay;
  assert.deepEqual(await reason(unwired), closed("relay_unconfigured"));

  // The relay key is the deployer's: known once the cron has opened it.
  resetState();
  const same = relayWorld({ relay: stubRelay({ address: DEPLOYER }) });
  assert.equal((await post(same, claimBody())).body.error, "relay_unconfigured");
  await cron(same);
  assert.deepEqual(await reason(same), closed("relay_unconfigured"));
  assert.equal(same.relay.balanceReads, 0, "nothing is asked of a relay that will not be used");
  assert.equal(same.relay.sends.length, 0);

  // A low balance: seen by the cron, then told to every visitor before they try.
  resetState();
  const low = relayWorld({ relay: stubRelay({ balance: GEN_PER }) });
  assert.equal((await reason(low)).open, true, "an unknown balance counts as open");
  await cron(low);
  assert.deepEqual(await reason(low), closed("relay_low_balance"));
  low.relay.wei = 10n * GEN_PER;
  resetState();
  await cron(low);
  assert.equal((await reason(low)).open, true, "topped up");

  // The day's cap: known right after the send that used the last slot.
  resetState();
  const capped = relayWorld({ env: { RELAY_DAILY_CAP: "2", RELAY_PER_VISITOR_DAY: "5" } });
  assert.equal((await post(capped, claimBody(1))).status, 200);
  assert.equal((await reason(capped)).open, true);
  assert.equal((await post(capped, claimBody(2))).status, 200);
  assert.deepEqual(await reason(capped), { enabled: true, open: false, reason: "daily_cap", daily_cap: 2, per_visitor: 5 });
  // Yesterday's count does not close today.
  const state = JSON.parse(capped.db.all("SELECT value FROM settings WHERE key = 'relay_state'")[0].value);
  await capped.db.prepare("UPDATE settings SET value = ? WHERE key = 'relay_state'").bind(JSON.stringify({ ...state, day: "2026-01-01" })).run();
  assert.equal((await reason(capped)).open, true);
});

test("relay_state: written by the cron and after each send, with the address, the balance and today's count, never the key", async () => {
  const w = relayWorld({ contracts: pairState() });
  const read = () => JSON.parse(w.db.all("SELECT value FROM settings WHERE key = 'relay_state'")[0]?.value || "null");
  assert.equal(read(), null);
  await cron(w);
  const first = read();
  assert.deepEqual([first.address, first.balance_wei, first.day, first.used], [RELAY_ADDRESS, (49n * GEN_PER).toString(), today(), 0]);
  assert.ok(Date.now() - Date.parse(first.balance_at) < 60e3);
  assert.deepEqual(Object.keys(first).sort(), ["address", "balance_at", "balance_wei", "day", "used"]);
  w.relay.wei = 49n * GEN_PER - GEN_PER / 10n;
  assert.equal((await post(w, claimBody())).status, 200);
  assert.deepEqual([read().balance_wei, read().used], ["48900000000000000000", 1]);
  // A balance that cannot be read keeps the stored one.
  w.relay.wei = null;
  resetState();
  await cron(w);
  assert.equal(read().balance_wei, "48900000000000000000");
  assert.ok(w.logs.some((l) => l.includes("relay_balance_error")));
  // Without a key the cron writes nothing.
  resetState();
  const none = relayWorld({ env: { RELAY_KEY: "" } });
  await cron(none);
  assert.equal(none.db.all("SELECT COUNT(*) AS n FROM settings WHERE key = 'relay_state'")[0].n, 0);
  assert.equal(none.relay.opened.length, 0);
});

// ------------------------------------------------------------------ /api/health and /api/admin/relay

test("/api/health carries the contracts and the relay; what ok means does not change", async () => {
  const w = relayWorld({ contracts: pairState(), env: { RELAY_DAILY_CAP: "50" } });
  await cron(w);
  assert.equal((await post(w, claimBody())).status, 200);
  const { res, body } = await getJson(w, "/api/health");
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.deepEqual(body.contracts, { checks: CHECKS, promises: PROMISES });
  assert.deepEqual(body.relay, {
    enabled: true, open: true, reason: "", address: RELAY_ADDRESS, balance_gen: 49, min_balance_gen: 2, day: today(), used_today: 1, daily_cap: 50,
  });
  // A closed relay does not make the site unhealthy: reads still work.
  w.relay.wei = GEN_PER;
  resetState();
  await cron(w);
  const low = await getJson(w, "/api/health");
  assert.equal(low.res.status, 200);
  assert.deepEqual([low.body.ok, low.body.relay.open, low.body.relay.reason, low.body.relay.balance_gen], [true, false, "relay_low_balance", 1]);
});

test("GET /api/admin/relay: the owner's view of the relay, read only, without any visitor hash", async () => {
  const w = relayWorld({ contracts: pairState(), env: { RELAY_DAILY_CAP: "50" } });
  assert.equal((await call(w, "/api/admin/relay")).status, 401);
  assert.equal((await call(w, "/api/admin/relay", { headers: { authorization: "Bearer wrong" } })).status, 401);
  assert.equal((await call(w, "/api/admin/relay", { method: "POST", headers: ADMIN, body: {} })).status, 405);

  assert.equal((await post(w, claimBody(1))).status, 200);
  assert.equal((await post(w, claimBody(2), { ip: "203.0.113.5" })).status, 200);
  w.relay.onSend = () => {
    throw Object.assign(new Error("execution reverted"), { kind: "rejected" });
  };
  assert.equal((await post(w, claimBody(3))).status, 502);
  // A row from last week and one from long ago.
  const old = (days) => new Date(Date.now() - days * 86400e3).toISOString();
  for (const days of [7, 45]) {
    await w.db
      .prepare("INSERT INTO relay (day, created_at, visitor, address_hash, method, contract, args_hash, state, hash, fee_wei) VALUES (?, ?, 'v', 'a', 'check_post', ?, 'h', 'sent', ?, '200000000000000000')")
      .bind(old(days).slice(0, 10), old(days), CHECKS, hashOf(days))
      .run();
  }
  const { res, body } = await getJson(w, "/api/admin/relay", { headers: ADMIN });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(Object.keys(body), ["address", "balance_wei", "balance_gen", "today", "days", "items"]);
  assert.deepEqual([body.address, body.balance_wei, body.balance_gen], [RELAY_ADDRESS, (49n * GEN_PER).toString(), 49]);
  assert.deepEqual(body.today, { day: today(), sent: 2, failed: 1, unknown: 0, reserved: 0, cap: 50 });
  assert.deepEqual(body.days, [
    { day: today(), sent: 2, failed: 1, unknown: 0, deposit_gen: 0.2 },
    { day: old(7).slice(0, 10), sent: 1, failed: 0, unknown: 0, deposit_gen: 0.2 },
  ], "the last 30 days, newest first");
  assert.deepEqual(body.items.map((i) => [i.id, i.method, i.state, i.hash, i.fee_wei, i.maker]), [
    [3, "check_claim", "failed", null, null, null],
    [2, "check_claim", "sent", hashOf(2), "100000000000000000", null],
    [1, "check_claim", "sent", hashOf(1), "100000000000000000", null],
  ]);
  assert.match(body.items[0].error, /^rejected: /);
  assert.deepEqual(Object.keys(body.items[0]), ["id", "created_at", "method", "state", "hash", "fee_wei", "maker", "error"]);
  const text = JSON.stringify(body);
  for (const row of w.db.all("SELECT visitor, address_hash FROM relay WHERE id <= 3")) {
    assert.ok(!text.includes(row.visitor) && !text.includes(row.address_hash), "no visitor hash leaves the Worker");
  }
  assert.ok(!text.includes(RELAY_KEY.slice(2)));
  // day and limit.
  const week = (await getJson(w, `/api/admin/relay?day=${old(7).slice(0, 10)}`, { headers: ADMIN })).body;
  assert.deepEqual(week.items.map((i) => i.hash), [hashOf(7)]);
  assert.equal((await getJson(w, "/api/admin/relay?limit=1", { headers: ADMIN })).body.items.length, 1);
  assert.equal((await getJson(w, "/api/admin/relay?day=nonsense&limit=-3", { headers: ADMIN })).body.items.length, 3);
  // Reading changes nothing.
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM relay")[0].n, 5);
  assert.equal(w.relay.sends.length, 3);
});

// ------------------------------------------------------------------ studionet stays as it was

test("studionet, one contract: one stats call stored as the contract answered, no relay, no relay state, the key never opened", async () => {
  const relay = stubRelay();
  const w = world({ env: { RELAY_KEY } });
  w.deps.openRelay = relay.open;
  const report = await cron(w);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.stats, { checks: 2, promises: 1 }, "exactly what stats() returned, not a merged shape");
  assert.equal(w.studio.calls.log.filter((m) => m === "gen_call").length, w.studio.calls.gen_call);
  const g = w.db.all("SELECT * FROM generations")[0];
  assert.deepEqual([g.address, g.address_p, g.stats], [V1, null, JSON.stringify({ checks: 2, promises: 1 })]);
  assert.equal(relay.opened.length, 0, "no relay on a network without fees");
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM settings WHERE key IN ('relay_state', 'relay_lock')")[0].n, 0);

  const config = (await getJson(w, "/api/config")).body;
  assert.equal(config.contract, V1);
  assert.deepEqual(config.contracts, { checks: V1, promises: V1 });
  assert.deepEqual(config.relay, { enabled: false, open: false, reason: "", daily_cap: 200, per_visitor: 10 });
  assert.equal(config.proof, null);
  assert.equal(config.fees, false);
  const health = (await getJson(w, "/api/health")).body;
  assert.equal(health.ok, true);
  assert.deepEqual(health.contracts, { checks: V1, promises: V1 });
  assert.deepEqual(health.relay, {
    enabled: false, open: false, reason: "", address: null, balance_gen: null, min_balance_gen: 2, day: null, used_today: 0, daily_cap: 200,
  });
  const relayed = await post(w, claimBody());
  assert.equal(relayed.status, 404);
  assert.equal(relayed.body.error, "relay_off");
  // The admin view exists and is empty.
  const admin = (await getJson(w, "/api/admin/relay", { headers: ADMIN })).body;
  assert.deepEqual([admin.address, admin.today.sent, admin.items], [null, 0, []]);
});
