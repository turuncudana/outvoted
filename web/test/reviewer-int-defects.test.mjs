// REVIEWER (integration lens). Not product code. Each test states the behaviour the design asks
// for; a failing test here is a defect proof. Nothing talks to a network.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { resetState, scheduled } from "../worker/api.js";
import { makeCtx } from "./worker-shim.test.mjs";
import { CHECKS, CLAIM_ARGS, FIRST, call, checkDict, claimBody, ourReceipt, post, relayWorld } from "./fixtures/relay-helpers.mjs";

beforeEach(() => resetState());

// Five relayed checks. The node lists all five. first three: `patch` decides what is wrong with them.
async function five(patchFirstThree, { findable = [3, 4] } = {}) {
  const w = relayWorld();
  const checks = w.node.contracts[CHECKS];
  const sent = [];
  for (let i = 0; i < 5; i++) sent.push((await post(w, claimBody(i), { ip: `203.0.113.${i + 1}` })).body.hash);
  for (let i = 0; i < 5; i++) {
    const text = `${CLAIM_ARGS[0]} ${i}`;
    if (findable.includes(i)) {
      checks.checks[FIRST + i] = checkDict(FIRST + i, { claim: text });
      checks.claims[text] = FIRST + i;
    }
    w.node.byId.set(sent[i], ourReceipt(CHECKS, "check_claim", [text, [], false], { id: sent[i], ...(i < 3 ? patchFirstThree : {}) }));
  }
  // The first three were sent an hour ago.
  await w.db.prepare("UPDATE relay SET created_at = ? WHERE id <= 3").bind(new Date(Date.now() - 60 * 60e3).toISOString()).run();
  return { w, sent };
}
async function runs(w, n) {
  let relayed = 0;
  for (let i = 0; i < n; i++) {
    resetState();
    relayed += (await scheduled(w.env, w.deps, makeCtx())).relayed;
  }
  return relayed;
}

test("REVIEW-INT cron backfill: three transactions that never get accepted must not hold up the accepted ones behind them", async () => {
  const { w, sent } = await five({ status: 2, statusName: "Proposing" });
  const relayed = await runs(w, 6);
  const known = w.db.all("SELECT hash FROM txs").map((r) => r.hash);
  assert.equal(relayed, 2, `after six cron runs the two accepted transactions are mirrored (got ${relayed})`);
  assert.ok(known.includes(sent[3]) && known.includes(sent[4]));
});

test("REVIEW-INT cron backfill: three accepted transactions whose item the lookup cannot find must not hold up the others", async () => {
  const { w, sent } = await five({});
  const relayed = await runs(w, 6);
  const known = w.db.all("SELECT hash FROM txs").map((r) => r.hash);
  assert.equal(relayed, 2, `after six cron runs the two findable transactions are mirrored (got ${relayed})`);
  assert.ok(known.includes(sent[3]) && known.includes(sent[4]));
});

// ---------------------------------------------------------------- the site's automatic retry

const mem = new Map();
Object.defineProperty(globalThis, "localStorage", {
  value: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) },
  configurable: true, writable: true,
});
localStorage.setItem("verdict.key", "0x" + "11".repeat(32));
const { writeRequest } = await import("../src/chain.js");
const { relayWrite } = await import("../src/relay.js");
const { normalizeConfig } = await import("../src/api.js");
const asApi = async (res) => {
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { ok: res.ok, status: res.status, data, retryAfter: Number(res.headers.get("retry-after")) || 0 };
};

test("REVIEW-INT one click is one transaction: the site must not send again by itself after a send that reached the network but timed out in the Worker", async () => {
  // The Worker gives a send up after sendMs (50 s live, 30 ms here); the transaction itself went out.
  const w = relayWorld({ timing: { pollMs: 2, sendMs: 30 } });
  let broadcast = 0;
  w.relay.onSend = async () => {
    broadcast++;
    await new Promise((r) => setTimeout(r, 80)); // the node is slow to list it
    return { hash: "0x" + String(broadcast).padStart(64, "0"), fee_wei: "100000000000000000" };
  };
  const config = normalizeConfig(await (await call(w, "/api/config")).json(), "https://worker.test");
  const relay = (fn, args, cfg, opts) =>
    relayWrite(fn, args, cfg, { ...opts, post: async (body) => asApi(await call(w, "/api/relay", { method: "POST", body })), sleep: async () => {} });
  let error = null;
  try {
    await writeRequest("check_claim", CLAIM_ARGS, config, { relay });
  } catch (e) {
    error = e;
  }
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(error, "the visitor is told it did not work");
  const rows = w.db.all("SELECT state FROM relay").map((r) => r.state);
  assert.equal(broadcast, 1, `one click sent ${broadcast} transactions (relay rows: ${rows.join(", ")})`);
});
