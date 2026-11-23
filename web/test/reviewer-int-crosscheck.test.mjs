// REVIEWER (integration lens). Not product code.
// The three parts joined with their real code: the site's own modules (src/api.js normalizeConfig,
// src/chain.js writeRequest, src/relay.js, src/write.js with genlayer-js 1.1.8 signing) talk to the
// real Worker routes (handle), with only the network replaced (a fake node and a relay double).
// What the Worker would send to the contract is written to test/.out/reviewer-int-crosscheck.json
// (git-ignored: it carries the current time and fresh signatures, so it differs on every run), and
// tests/direct/test_reviewer_int_crosscheck.py runs exactly those arguments through the contract.
// Without that file the contract test uses the committed copy of one run,
// test/fixtures/reviewer-int-crosscheck.json. To refresh the committed copy, run this test and
// copy the file over it. Nothing here talks to a network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const KEY = "0x" + "11".repeat(32);
const m = new Map();
Object.defineProperty(globalThis, "localStorage", {
  value: { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) },
  configurable: true, writable: true,
});
localStorage.setItem("verdict.key", KEY);

const { writeRequest } = await import("../src/chain.js");
const { normalizeConfig } = await import("../src/api.js");
const { apiRpc, ingestOutcome } = await import("../src/views/tx.js");
const { watchTx } = await import("../src/wait.js");
const H = await import("./fixtures/relay-helpers.mjs");
const { FIXTURES } = await import("./worker-shim.test.mjs");

const asApi = async (res) => {
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { ok: res.ok, status: res.status, data, retryAfter: Number(res.headers.get("retry-after")) || 0 };
};
const siteConfig = async (w) => normalizeConfig(await (await H.call(w, "/api/config")).json(), "https://worker.test");
// src/relay.js with its POST going to the Worker under test.
const relayVia = (w) => async (fn, args, config, opts) => {
  const { relayWrite } = await import("../src/relay.js");
  return relayWrite(fn, args, config, { ...opts, post: async (body) => asApi(await H.call(w, "/api/relay", { method: "POST", body })), sleep: async () => {} });
};

test("REVIEW-INT site signs, Worker verifies and forwards: the contract arguments are saved for the contract test", async () => {
  const w = H.relayWorld();
  const config = await siteConfig(w);
  assert.equal(config.fees, true);
  assert.equal(config.relay.open, true, JSON.stringify(config.relay));
  assert.deepEqual(config.proof, { chain_id: 4221, contract: H.PROMISES.toLowerCase() });
  assert.deepEqual(config.contracts, { checks: H.CHECKS, promises: H.PROMISES });

  const make = ["jack", "I will publish the source code under an open licence éà 🚀", "https://example.org/proof", H.DEADLINE];
  const h1 = await writeRequest("make_promise", make, config, { sign: true, relay: relayVia(w) });
  assert.match(h1, /^0x[0-9a-f]{64}$/);
  const settle = [100001, ["https://example.org/more"]];
  const h2 = await writeRequest("settle_promise", settle, config, { sign: true, relay: relayVia(w) });
  const settleBare = [100001, []];
  const h3 = await writeRequest("settle_promise", settleBare, config, { sign: true, relay: relayVia(w) });
  const claim = ["The Great Wall of China is visible from the Moon with the naked eye", [], false];
  const h4 = await writeRequest("check_claim", claim, config, { relay: relayVia(w) });
  assert.equal(new Set([h1, h2, h3, h4]).size, 4);

  const sends = w.relay.sends;
  assert.equal(sends.length, 4);
  assert.equal(sends[0].contract, H.PROMISES);
  assert.equal(sends[0].method, "make_promise");
  assert.equal(sends[0].args.length, 5);
  assert.deepEqual(sends[0].args.slice(0, 4), make);
  assert.equal(sends[1].contract, H.PROMISES);
  assert.equal(sends[1].args.length, 3);
  assert.equal(sends[3].contract, H.CHECKS);
  assert.deepEqual(sends[3].args, claim);

  const out = join(FIXTURES, "..", ".out");
  mkdirSync(out, { recursive: true });
  writeFileSync(
    join(out, "reviewer-int-crosscheck.json"),
    JSON.stringify({ made_at_ms: Date.now(), chain_id: config.proof.chain_id, contract: H.PROMISES, maker: "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A", sends: sends.slice(0, 3) }, null, 1),
  );
});

test("REVIEW-INT a promise made on the site is found again: relay, /api/tx, /api/ingest with the site's own wait code", async () => {
  const w = H.relayWorld();
  const config = await siteConfig(w);
  const args = ["jack", "I will publish the source code under an open licence", "https://example.org/proof", H.DEADLINE];
  // When the relay sends, the fake node gets the receipt and the promises contract the new promise.
  w.relay.onSend = (call) => {
    const hash = H.hashOf(0xab);
    w.node.byId.set(hash, H.ourReceipt(call.contract, call.method, call.args));
    w.node.contracts[H.PROMISES].promises[100001] = H.promiseDict(100001);
    return { hash, fee_wei: "100000000000000000" };
  };
  const hash = await writeRequest("make_promise", args, config, { sign: true, relay: relayVia(w) });

  // The wait screen's status source on a node network.
  const rpc = apiRpc(async (h) => asApi(await H.call(w, `/api/tx?hash=${h}`)));
  const done = await new Promise((resolve, reject) => {
    const watch = watchTx(hash, { rpc, onDone: resolve, onError: reject, timers: { set: () => 0, clear: () => {} } });
    watch.poll();
  });
  assert.equal(done.tx, null);
  assert.ok(["ACCEPTED", "FINALIZED"].includes(done.status), done.status);
  const out = await ingestOutcome(hash, () => true, {
    ingest: async (h) => asApi(await H.call(w, "/api/ingest", { method: "POST", body: { hash: h } })), wait: async () => {}, tries: 3,
  });
  assert.deepEqual(out, { ref: { kind: "p", id: 100001 } });
  const item = await (await H.call(w, "/api/p/100001")).json();
  assert.equal(item.id ?? item.item?.id, 100001);
});
