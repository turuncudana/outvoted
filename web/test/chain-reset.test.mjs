// A testnet that redeploys its GenLayer contracts on the same chain (Testnet Bradbury, 24 November
// 2026, docs/testnet.md "Bradbury Phase 3"): the node then answers "contract not found" for every
// contract of the deployment before. What the Worker and the site do about it:
//   - the CURRENT generation's contract is gone: /api/config and /api/health say contract_missing,
//     the relay takes no requests, the site shows the "being upgraded" banner and sends nothing,
//     and the cron asks the chain once a run instead of failing five reads and logging errors;
//   - a RETIRED generation (after web/config.js names a new one): its items keep rendering from
//     the mirror with their pages and vote tallies, nothing asks the chain about them again, and
//     their explorer link is the one that still works.
// Nothing here talks to a network.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { resetState, scheduled } from "../worker/api.js";
import { ChainError, isContractGone, isMissing, makeChain } from "../worker/chain.js";
import { GONE_KEY, PROBE_EVERY_MS, PROBE_KEY, PROBE_RETRY_MS, goneOf, isGone, toItem } from "../worker/mirror.js";
import { normalizeConfig } from "../src/api.js";
import { blockedByConfig, bannerKey, blockFor } from "../src/relay.js";
import { writeRequest } from "../src/chain.js";
import { contractLine } from "../src/views/chrome.js";
import { renderPanel } from "../src/views/panel.js";
import * as ssr from "../worker/ssr.js";
import { jury as realJury } from "../worker/jury.js";
import { L } from "../src/copy.js";
import { makeCtx } from "./worker-shim.test.mjs";
import {
  CHECKS, CLAIM_ARGS, FIRST, PAIR_CONFIG, PROMISES, call, checkDict, claimBody, contractState, hashOf, ourReceipt, post, promiseDict, relayWorld,
} from "./fixtures/relay-helpers.mjs";

beforeEach(() => resetState());

const cron = (w) => scheduled(w.env, w.deps, makeCtx());
const getJson = async (w, path, opts) => {
  const res = await call(w, path, opts);
  return { res, body: await res.json() };
};
const sql = (w, text, ...params) => w.db.db.prepare(text).run(...params);
const goneRow = (w) => JSON.parse(w.db.all(`SELECT value FROM settings WHERE key = '${GONE_KEY}'`)[0]?.value || "{}");
const pairState = () => ({
  [CHECKS]: contractState({ checks: { [FIRST]: checkDict(FIRST), [FIRST + 1]: checkDict(FIRST + 1, { verdict: "TRUE", claim: "Water boils at 100 degrees Celsius at sea level" }) } }),
  [PROMISES]: contractState({ promises: { [FIRST]: promiseDict(FIRST) } }),
});
// The network after the redeploy: the node knows neither contract (their entries are removed).
const vanish = (w) => {
  delete w.node.contracts[CHECKS];
  delete w.node.contracts[PROMISES];
  w.node.reads.length = 0;
  w.node.calls.length = 0;
};
// The next generation, as scripts/deploy.mjs writes it: a new name, new addresses, a higher first id.
const CHECKS2 = "0x" + "c2".repeat(20);
const PROMISES2 = "0x" + "d2".repeat(20);
const FIRST2 = 400001;
const NEXT_CONFIG = { ...PAIR_CONFIG, GEN: "b2", CONTRACT: CHECKS2, CONTRACT_PROMISES: PROMISES2, FIRST_ID: FIRST2 };

test("isContractGone: the node's own words for a contract it does not know, and nothing else", async () => {
  // Recorded on https://rpc.bradbury.genlayer.com on 2 December 2026 (gen_call, gen_getContractCode, gen_getContractState).
  for (const message of [
    "contract not found at address 0xbA911A9dd1A9da120Dcc3e2D4308DE636d08b8a0",
    "contract code not found at address 0xbA911A9dd1A9da120Dcc3e2D4308DE636d08b8a0",
    "contract state not found",
  ]) assert.equal(isContractGone(new ChainError("not_found", message, { code: -32001 })), true, message);
  assert.equal(isContractGone(new ChainError("rpc", "contract not found at address 0x1", { code: -32000 })), false, "only the not-found answer");
  assert.equal(isContractGone(new ChainError("not_found", "Transaction 0x1 not found", { code: -32001 })), false);
  assert.equal(isContractGone(new ChainError("contract", "no_such_check: There is no check with that id.")), false);
  assert.equal(isContractGone(new ChainError("rpc", "rate limit exceeded for method: gen_call", { code: -32005 })), false);
  assert.equal(isContractGone(new Error("contract not found at address 0x1")), false);
  // Through the client: the JSON-RPC answer becomes that error, and it is not "no such item".
  const chain = makeChain({
    network: "bradbury", log: () => {}, limiter: null,
    fetchFn: async (url, init) => Response.json({ jsonrpc: "2.0", id: JSON.parse(init.body).id, error: { code: -32001, message: `contract not found at address ${CHECKS}`, data: "" } }),
  });
  const e = await chain.genCall(CHECKS, "stats", []).catch((x) => x);
  assert.equal(isContractGone(e), true);
  assert.equal(isMissing(e), false);
});

test("the current generation's contract is gone: the cron notices once, stops asking for more, and logs no errors", async () => {
  const w = relayWorld({ contracts: pairState() });
  assert.deepEqual((await cron(w)).errors, []);
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM items")[0].n, 3);
  assert.deepEqual(goneRow(w), {});
  assert.equal((await getJson(w, "/api/config")).body.contract_missing, false);

  vanish(w);
  resetState();
  const first = await cron(w);
  assert.equal(first.contract_missing, true);
  assert.deepEqual(first.errors, [], "contract_missing is a state, not an error line on every run");
  assert.equal(first.stats, null);
  assert.deepEqual(Object.keys(goneRow(w)), ["b1"]);
  // One read found it out: the promises half is not asked once the checks contract is not there.
  assert.deepEqual(w.node.reads, [{ to: CHECKS, method: "stats", args: [] }]);
  assert.equal(w.logs.filter((l) => l.includes('"contract_missing":["b1"]')).length, 1);

  // Every later run: one probe (which is also how a contract that answers again is noticed) and
  // nothing else on the chain, however many rows would otherwise be paged, finalized or tallied.
  sql(w, "UPDATE items SET provisional = 1, tx_hash = ?, jury = NULL, checked_at = NULL WHERE kind = 'v'", hashOf(0xa1));
  for (let i = 0; i < 3; i++) {
    w.node.reads.length = 0;
    w.node.calls.length = 0;
    resetState();
    const again = await cron(w);
    assert.equal(again.contract_missing, true);
    assert.deepEqual(again.errors, []);
    assert.deepEqual(w.node.reads, [{ to: CHECKS, method: "stats", args: [] }]);
    assert.deepEqual(w.node.calls.filter((m) => m.startsWith("gen_")), ["gen_call"], "no status, receipt or page read");
  }
  assert.equal(w.logs.filter((l) => l.includes('"contract_missing":[')).length, 1, "said once, not on every run");
  // The mirror is untouched.
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM items")[0].n, 3);
});

test("contract_missing on the site's API: /api/config, /api/health and the relay say so, each distinctly", async () => {
  const w = relayWorld({ contracts: pairState() });
  await cron(w);
  assert.equal((await post(w, claimBody(1))).status, 200);
  vanish(w);
  resetState();
  await cron(w);

  const config = (await getJson(w, "/api/config")).body;
  assert.equal(config.contract_missing, true);
  assert.deepEqual([config.relay.enabled, config.relay.open, config.relay.reason], [true, false, "contract_missing"]);
  assert.equal(config.gen, "b1");

  const health = await getJson(w, "/api/health");
  assert.equal(health.res.status, 503);
  assert.deepEqual([health.body.ok, health.body.reason, health.body.contract_missing], [false, "contract_missing", true]);
  assert.ok(Date.now() - Date.parse(health.body.contract_missing_since) < 60e3);
  assert.equal(health.body.relay.reason, "contract_missing");
  // Not to be confused with a network that only fails to answer: that is stats_stale.
  const busy = relayWorld({ contracts: pairState() });
  await cron(busy);
  busy.node.contracts[CHECKS].down = true;
  busy.node.contracts[PROMISES].down = true;
  sql(busy, "UPDATE generations SET stats_at = ?", new Date(Date.now() - 3600e3).toISOString());
  resetState();
  const busyRun = await cron(busy);
  assert.equal(busyRun.contract_missing, undefined);
  assert.equal(busyRun.errors.filter((x) => x.startsWith("stats")).length, 2);
  const stale = await getJson(busy, "/api/health");
  assert.deepEqual([stale.res.status, stale.body.reason, stale.body.contract_missing], [503, "stats_stale", false]);

  // A request is refused up front: nothing is validated against the chain, nothing is sent or paid.
  const sends = w.relay.sends.length;
  const refused = await post(w, claimBody(2));
  assert.equal(refused.status, 503);
  assert.equal(refused.body.error, "maintenance");
  assert.match(refused.body.message, /being upgraded/);
  assert.equal(w.relay.sends.length, sends);
  // Pages still render from the mirror.
  const item = await getJson(w, `/api/v/${FIRST}`);
  assert.equal(item.res.status, 200);
  assert.equal(item.body.verdict, "FALSE");
  assert.equal((await call(w, `/v/${FIRST}`)).status, 200);
  // And the lists still show them (approved by the owner here, so the listing rule is not what is tested).
  sql(w, "UPDATE items SET reviewed = 1");
  resetState();
  const listed = (await getJson(w, "/api/feed")).body.items;
  assert.equal(listed.filter((i) => i.kind === "v").length, 2);
  assert.ok(listed.every((i) => i.archived === true && !i.explorer_url.includes("/tx/")), "no link to a transaction the explorer no longer knows");
});

test("the site with contract_missing: the 'being upgraded' banner, no request leaves the page, no dead contract link", async () => {
  const base = { network: "bradbury", fees: true, contract: CHECKS, gen: "b1", relay: { enabled: true, open: false, reason: "contract_missing" }, proof: { chain_id: 4221, contract: PROMISES } };
  const config = normalizeConfig({ ...base, contract_missing: true });
  assert.equal(config.contract_missing, true);
  assert.equal(blockedByConfig(config), "maintenance");
  assert.equal(L(bannerKey(blockedByConfig(config))), "GenLayer's test network is being upgraded, so new requests are paused. Results you already have still work.");
  // It wins over the pause switch and holds on studionet too (where there is no relay).
  assert.equal(blockedByConfig(normalizeConfig({ ...base, contract_missing: true, writes_paused: true })), "maintenance");
  assert.equal(blockedByConfig(normalizeConfig({ network: "studionet", contract_missing: true })), "maintenance");
  assert.equal(normalizeConfig({ network: "bradbury" }).contract_missing, false);
  // The Worker's refusal of a request that slipped through maps to the same banner.
  assert.equal(blockFor("maintenance"), "maintenance");

  let relayed = 0, loaded = 0;
  for (const c of [config, normalizeConfig({ network: "studionet", contract_missing: true })]) {
    await assert.rejects(
      writeRequest("check_claim", CLAIM_ARGS, c, { relay: async () => void relayed++, loader: async () => void loaded++ }),
      (e) => e.code === "maintenance",
    );
  }
  assert.deepEqual([relayed, loaded], [0, 0]);
  // The footer does not name, or link, a contract that is not there.
  assert.equal(contractLine(config, L), "");
  assert.ok(contractLine(normalizeConfig(base), L).includes(CHECKS));
});

test("the contract answers again (a false alarm, or the same generation redeployed in place): the flag clears by itself", async () => {
  const w = relayWorld({ contracts: pairState() });
  await cron(w);
  const kept = structuredClone(w.node.contracts);
  vanish(w);
  resetState();
  await cron(w);
  assert.equal((await getJson(w, "/api/config")).body.contract_missing, true);
  Object.assign(w.node.contracts, kept);
  resetState();
  const back = await cron(w);
  assert.equal(back.contract_missing, undefined);
  assert.deepEqual(goneRow(w), {});
  resetState();
  const config = (await getJson(w, "/api/config")).body;
  assert.deepEqual([config.contract_missing, config.relay.open], [false, true]);
  assert.equal((await getJson(w, "/api/health")).body.ok, true);
  assert.ok(w.logs.some((l) => l.includes('"contract_back":["b1"]')));
});

test("a retired generation whose contracts left the chain: its items render from the mirror and the chain is never asked about them", async () => {
  // b1 lives: two checks and a promise are mirrored, one check with its transaction and a tally.
  const tx = ourReceipt(CHECKS, "check_claim", CLAIM_ARGS, { id: hashOf(0xb1) });
  const state = pairState();
  state[CHECKS].claims[CLAIM_ARGS[0]] = FIRST;
  const w = relayWorld({ contracts: state, receipts: [tx] });
  w.deps.jury = realJury; // the tally of a node receipt (the shim's stub reads Studio transactions)
  await cron(w);
  assert.equal((await getJson(w, "/api/ingest", { method: "POST", body: { hash: tx.id } })).res.status, 200);
  const before = (await getJson(w, `/api/v/${FIRST}`)).body;
  assert.equal(before.tx_hash, tx.id);
  assert.ok(before.jury && before.jury.seats > 0, "the vote tally is mirrored");
  assert.equal(before.explorer_url, `https://scan.bradbury.genlayer.com/tx/${tx.id}`);
  // One row is still provisional and one open promise is waiting, as on the day of a reset.
  sql(w, "UPDATE items SET provisional = 1, checked_at = NULL WHERE kind = 'v' AND id = ?", FIRST + 1);

  // The network is redeployed while b1 is live: the cron marks it.
  vanish(w);
  w.node.byId.clear();
  resetState();
  await cron(w);
  assert.deepEqual(Object.keys(goneRow(w)), ["b1"]);

  // The owner deploys b2 and the site: a pure config change (web/config.js as deploy.mjs writes it).
  w.deps.config = NEXT_CONFIG;
  w.node.contracts[CHECKS2] = contractState({ checks: { [FIRST2]: checkDict(FIRST2, { claim: "The Moon is larger than the Earth" }) } });
  w.node.contracts[PROMISES2] = contractState();
  w.node.reads.length = 0;
  w.node.calls.length = 0;
  resetState();
  const run = await cron(w);
  assert.deepEqual(run.errors, []);
  assert.equal(run.gen, "b2");
  assert.equal(run.contract_missing, undefined);
  assert.ok(w.node.reads.every((r) => r.to === CHECKS2 || r.to === PROMISES2), JSON.stringify(w.node.reads));
  assert.deepEqual(w.node.calls.filter((m) => m !== "gen_call"), [], "no status or receipt read for a b1 row, provisional or not");
  // b1 is closed at its last id and stays marked; b2 is the open one and is not.
  const gens = Object.fromEntries(w.db.all("SELECT gen, first_id, last_id FROM generations").map((g) => [g.gen, g]));
  assert.deepEqual([gens.b1.last_id, gens.b2.last_id, gens.b2.first_id], [FIRST + 1, null, FIRST2]);
  assert.deepEqual(Object.keys(goneRow(w)), ["b1"]);

  // Config and health are about the new generation, and healthy.
  resetState();
  const config = (await getJson(w, "/api/config")).body;
  assert.deepEqual([config.gen, config.contract_missing, config.relay.open, config.contract], ["b2", false, true, CHECKS2]);
  const health = await getJson(w, "/api/health");
  assert.deepEqual([health.res.status, health.body.ok, health.body.reason, health.body.gen], [200, true, "", "b2"]);

  // Old items: the same page, verdict and tally, now marked archived, and linking the one page
  // that still shows their contract (the chain explorer), never the GenLayer explorer's
  // transaction page, which no longer knows the transaction.
  w.node.reads.length = 0;
  w.node.calls.length = 0;
  const old = await getJson(w, `/api/v/${FIRST}`);
  assert.equal(old.res.status, 200);
  assert.deepEqual([old.body.verdict, old.body.gen, old.body.tx_hash, old.body.archived], ["FALSE", "b1", tx.id, true]);
  assert.deepEqual(old.body.jury, before.jury);
  assert.equal(old.body.explorer_url, `https://scan.testnet-chain.genlayer.com/address/${CHECKS}`);
  const promise = (await getJson(w, `/api/p/${FIRST}`)).body;
  assert.deepEqual([promise.status, promise.archived, promise.explorer_url], ["OPEN", true, `https://scan.testnet-chain.genlayer.com/address/${PROMISES}`]);
  const page = await call(w, `/v/${FIRST}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes(`https://scan.testnet-chain.genlayer.com/address/${CHECKS}`), "the server-rendered article links the archive");
  assert.ok(!html.includes(`scan.bradbury.genlayer.com/tx/${tx.id}`));
  assert.equal((await call(w, `/og/v/${FIRST}.png`)).status, 200, "the share card still renders");
  // A share link that says a promise was settled does not ask the chain for a retired generation.
  assert.equal((await getJson(w, `/api/p/${FIRST}?s=KEPT`)).res.status, 200);
  // An id of the retired generation that was never mirrored: not found, not "the network is busy".
  sql(w, "DELETE FROM items WHERE gen = 'b1' AND kind = 'v' AND id = ?", FIRST + 1);
  resetState();
  assert.equal((await getJson(w, `/api/v/${FIRST + 1}`)).res.status, 404);
  // The old transaction is answered from the mirror.
  const known = await getJson(w, "/api/ingest", { method: "POST", body: { hash: tx.id } });
  assert.deepEqual([known.res.status, known.body.id], [200, FIRST]);
  assert.deepEqual(w.node.reads, [], "none of that asked the chain");
  assert.deepEqual(w.node.calls, []);

  // The new generation's item is live: listed, linked to the GenLayer explorer, not archived.
  resetState();
  const fresh = (await getJson(w, `/api/v/${FIRST2}`)).body;
  assert.deepEqual([fresh.gen, fresh.archived, fresh.explorer_url], ["b2", undefined, `https://scan.bradbury.genlayer.com/address/${CHECKS2}`]);
  sql(w, "UPDATE items SET reviewed = 1"); // approved, so the listing rule is not what is tested
  resetState();
  const feed = (await getJson(w, "/api/feed")).body.items;
  assert.deepEqual(feed.map((i) => [i.gen, i.archived === true]), [["b2", false], ["b1", true]], "the current generation first, the one before it after it and marked as archive");
  // New writes go to the new contracts only.
  const sent = await post(w, claimBody(7));
  assert.equal(sent.status, 200);
  assert.equal(sent.body.contract, CHECKS2);
});

const probeRow = (w) => JSON.parse(w.db.all(`SELECT value FROM settings WHERE key = '${PROBE_KEY}'`)[0]?.value || "{}");
const setProbeRow = (w, value) =>
  sql(w, "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT (key) DO UPDATE SET value = ?2", PROBE_KEY, JSON.stringify(value), new Date().toISOString());

test("contracts first, site second: the new Worker never saw the old generation missing, and its cron still marks it", async () => {
  // The order web/DEPLOY.md gave on 2 December 2026: the network drops the contracts, the owner
  // deploys the next pair and only then the site. The Worker that knows "contract not found" first
  // runs with the new config, so its cron never asks the old current generation, and every old id
  // is mirrored, so no visitor read reaches the chain either. Without step 1b of the cron the old
  // items kept an explorer link to a transaction the explorer no longer knows.
  const tx = ourReceipt(CHECKS, "check_claim", CLAIM_ARGS, { id: hashOf(0xb1) });
  const state = pairState();
  state[CHECKS].claims[CLAIM_ARGS[0]] = FIRST;
  const w = relayWorld({ contracts: state, receipts: [tx] });
  await cron(w);
  assert.equal((await getJson(w, "/api/ingest", { method: "POST", body: { hash: tx.id } })).res.status, 200);
  assert.equal((await getJson(w, `/api/v/${FIRST}`)).body.explorer_url, `https://scan.bradbury.genlayer.com/tx/${tx.id}`);

  vanish(w);
  w.node.byId.clear();
  w.deps.config = NEXT_CONFIG;
  w.node.contracts[CHECKS2] = contractState();
  w.node.contracts[PROMISES2] = contractState();
  resetState();
  const run = await cron(w);
  assert.deepEqual(run.errors, []);
  assert.equal(run.gen, "b2");
  assert.equal(run.contract_missing, undefined, "the current generation is fine");
  assert.deepEqual(Object.keys(goneRow(w)), ["b1"], "one cron run of the new Worker marks the old generation");
  assert.deepEqual(w.node.reads.filter((r) => r.to === CHECKS), [{ to: CHECKS, method: "stats", args: [] }], "one read asked");
  assert.equal(w.logs.filter((l) => l.includes('"contract_missing":["b1"]')).length, 1);

  // Old items now carry the one link that works, on the API and on the server-rendered page.
  resetState();
  const old = (await getJson(w, `/api/v/${FIRST}`)).body;
  assert.deepEqual([old.archived, old.explorer_url], [true, `https://scan.testnet-chain.genlayer.com/address/${CHECKS}`]);
  const promise = (await getJson(w, `/api/p/${FIRST}?s=KEPT`)).body;
  assert.deepEqual([promise.archived, promise.explorer_url], [true, `https://scan.testnet-chain.genlayer.com/address/${PROMISES}`]);
  const html = await (await call(w, `/v/${FIRST}`)).text();
  assert.ok(html.includes(`https://scan.testnet-chain.genlayer.com/address/${CHECKS}`));
  assert.ok(!html.includes(`scan.bradbury.genlayer.com/tx/${tx.id}`), "no link to a transaction the explorer no longer knows");
  // The new generation is healthy and open.
  const config = (await getJson(w, "/api/config")).body;
  assert.deepEqual([config.gen, config.contract_missing, config.relay.open], ["b2", false, true]);

  // Later runs do not ask the old contract again.
  for (let i = 0; i < 3; i++) {
    w.node.reads.length = 0;
    resetState();
    assert.deepEqual((await cron(w)).errors, []);
    assert.ok(w.node.reads.every((r) => r.to === CHECKS2 || r.to === PROMISES2), JSON.stringify(w.node.reads));
  }
  assert.deepEqual(probeRow(w), {}, "nothing is left to ask");
});

test("the cron's look at closed generations: newest first, a few a run, each once a day, never across networks", async () => {
  const w = relayWorld({ contracts: pairState() });
  await cron(w);
  // Closed generations before the current one (b1 joins them when the config moves): one whose
  // contract still answers, two whose contract left the chain, and one of another network.
  const addr = (n) => "0x" + n.toString(16).padStart(2, "0").repeat(20);
  const gens = [["a1", "bradbury", addr(0xa1), 1001, 1005], ["a2", "bradbury", addr(0xa2), 2001, 2005], ["a3", "bradbury", addr(0xa3), 3001, 3005], ["s1", "studionet", addr(0x51), 1, 9]];
  for (const [gen, network, address, first, last] of gens) {
    sql(w, "INSERT INTO generations (gen, network, address, first_id, last_id, created_at) VALUES (?, ?, ?, ?, ?, ?)", gen, network, address, first, last, new Date().toISOString());
  }
  w.node.contracts[addr(0xa2)] = contractState();
  w.deps.config = NEXT_CONFIG;
  w.node.contracts[CHECKS2] = contractState();
  w.node.contracts[PROMISES2] = contractState();
  const old = (r) => r.to !== CHECKS2 && r.to !== PROMISES2;
  const run = async () => {
    w.node.reads.length = 0;
    resetState();
    const report = await cron(w);
    assert.deepEqual(report.errors, []);
    return w.node.reads.filter(old).map((r) => `${r.to}:${r.method}`);
  };
  // Run 1: the two newest closed generations (b1 and a3). b1's contract answers here.
  assert.deepEqual(await run(), [`${CHECKS}:stats`, `${addr(0xa3)}:stats`]);
  assert.deepEqual(Object.keys(goneRow(w)), ["a3"]);
  // Run 2: the next two. Run 3: nothing is due.
  assert.deepEqual(await run(), [`${addr(0xa2)}:stats`, `${addr(0xa1)}:stats`]);
  assert.deepEqual(Object.keys(goneRow(w)).sort(), ["a1", "a3"]);
  assert.deepEqual(await run(), []);
  // The ones that answered are due again in a day; the studionet generation is never asked.
  const due = probeRow(w);
  assert.deepEqual(Object.keys(due).sort(), ["a2", "b1"]);
  for (const when of Object.values(due)) assert.ok(Math.abs(Date.parse(when) - Date.now() - PROBE_EVERY_MS) < 60e3);
  // A day later b1's contract has left the chain too: asked again, marked.
  setProbeRow(w, { ...due, b1: new Date(Date.now() - 1000).toISOString() });
  delete w.node.contracts[CHECKS];
  assert.deepEqual(await run(), [`${CHECKS}:stats`]);
  assert.deepEqual(Object.keys(goneRow(w)).sort(), ["a1", "a3", "b1"]);
  // A read that fails for another reason is asked again in an hour, not on every run, and marks nothing.
  setProbeRow(w, {});
  w.node.contracts[addr(0xa2)].down = true;
  assert.deepEqual(await run(), [`${addr(0xa2)}:stats`]);
  assert.deepEqual(await run(), []);
  assert.ok(Math.abs(Date.parse(probeRow(w).a2) - Date.now() - PROBE_RETRY_MS) < 60e3);
  assert.deepEqual(Object.keys(goneRow(w)).sort(), ["a1", "a3", "b1"]);
});

test("a retired generation nobody had marked is marked by the first read that finds its contract gone, and not asked again", async () => {
  // The cron has not looked at the old generation yet (here: its look is not due), and a visitor
  // asks for an id of it that was never mirrored.
  const w = relayWorld({ contracts: pairState() });
  await cron(w);
  sql(w, "DELETE FROM items WHERE gen = 'b1' AND kind = 'v' AND id = ?", FIRST + 1);
  vanish(w);
  w.deps.config = NEXT_CONFIG;
  w.node.contracts[CHECKS2] = contractState();
  w.node.contracts[PROMISES2] = contractState();
  setProbeRow(w, { b1: new Date(Date.now() + 3600e3).toISOString() });
  resetState();
  assert.deepEqual((await cron(w)).errors, []);
  assert.deepEqual(goneRow(w), {});

  w.node.reads.length = 0;
  resetState();
  assert.equal((await getJson(w, `/api/v/${FIRST + 1}`)).res.status, 404);
  assert.deepEqual(w.node.reads, [{ to: CHECKS, method: "get_check", args: [FIRST + 1] }]);
  assert.deepEqual(Object.keys(goneRow(w)), ["b1"]);
  resetState();
  assert.equal((await getJson(w, `/api/v/${FIRST + 1}`)).res.status, 404);
  assert.equal(w.node.reads.length, 1, "asked once, ever");
  resetState();
  assert.equal((await getJson(w, `/api/v/${FIRST}`)).body.archived, true);
});

test("toItem, the panel and the article for an archived item: one working link, no transaction link", () => {
  const row = { gen: "b4", kind: "v", id: 300007, data: JSON.stringify(checkDict(300007)), tx_hash: hashOf(0xee), jury: null, provisional: 0, requests: 1, reviewed: 0 };
  const gen = { gen: "b4", address: CHECKS, address_p: PROMISES };
  const live = toItem(row, { gen, explorer: "https://scan.bradbury.genlayer.com" });
  assert.equal(live.explorer_url, `https://scan.bradbury.genlayer.com/tx/${hashOf(0xee)}`);
  assert.equal("archived" in live, false);
  const item = toItem(row, { gen, explorer: "https://scan.bradbury.genlayer.com", archived: true, archive: "https://scan.testnet-chain.genlayer.com" });
  assert.equal(item.archived, true);
  assert.equal(item.explorer_url, `https://scan.testnet-chain.genlayer.com/address/${CHECKS}`);
  assert.equal(item.tx_hash, hashOf(0xee), "the hash stays in the data");
  // A network without a chain explorer: no link at all rather than a dead one.
  assert.equal(toItem(row, { gen, explorer: "https://explorer-studio.genlayer.com", archived: true }).explorer_url, "");

  const config = normalizeConfig({ network: "bradbury", contract: "0x" + "c2".repeat(20), gen: "b5" });
  const panel = renderPanel(item, { L, config });
  assert.ok(panel.includes(`href="https://scan.testnet-chain.genlayer.com/address/${CHECKS}"`), panel);
  assert.ok(!panel.includes("/tx/"), "no transaction link for an archived item");
  // Also while its generation is still the configured one (the days between the reset and the redeploy).
  const same = renderPanel(item, { L, config: normalizeConfig({ network: "bradbury", contract: CHECKS, gen: "b4", contract_missing: true }) });
  assert.ok(!same.includes("scan.bradbury.genlayer.com"), same);
  assert.ok(renderPanel(live, { L, config: normalizeConfig({ network: "bradbury", contract: CHECKS, gen: "b4" }) }).includes(`/tx/${hashOf(0xee)}`));
  const article = ssr.article({ ...item, verdict: "FALSE", claim: "x", summary: "y" });
  assert.ok(article.includes(`https://scan.testnet-chain.genlayer.com/address/${CHECKS}`));
  // The settings row reads safely whatever it holds.
  assert.deepEqual(goneOf({ [GONE_KEY]: "not json" }), {});
  assert.deepEqual(goneOf({ [GONE_KEY]: "[1]" }), {});
  assert.equal(isGone({ gone: { b4: "2026-12-02T00:00:00.000Z" } }, { gen: "b4" }), true);
  assert.equal(isGone({ gone: {} }, "b4"), false);
  assert.equal(isGone(null, "b4"), false);
  assert.equal(isGone({ gone: { b4: "x" } }, "constructor"), false);
});
