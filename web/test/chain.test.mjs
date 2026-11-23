// BN-13 (2), (3), (6): detect which Studio is running before the first write, with mocked
// answers for today's studionet and for the next Studio line (fee accounting on).
import { test } from "node:test";
import assert from "node:assert/strict";
import { rpc, probeNetwork, classifyProbe, parseChainId, writeRequest, resetProbe, STUDIONET_CHAIN_ID } from "../src/chain.js";
import { NETWORKS } from "../shared/networks.js";

// The network these probes expect is studionet, named here: not whichever one web/config.js holds.
const STUDIO = { ...NETWORKS.studionet, rpc: "https://rpc.test" };

// A fetch that answers JSON-RPC by method name. A function answer may throw (network failure).
function fakeFetch(answers, calls = []) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.method);
    const a = answers[body.method];
    const r = typeof a === "function" ? a() : a;
    if (r && r.html) return { ok: false, status: 502, text: async () => "<!DOCTYPE html><html><body>Bad gateway</body></html>" };
    const payload = r && "error" in r ? { jsonrpc: "2.0", id: body.id, error: r.error } : { jsonrpc: "2.0", id: body.id, result: r?.result };
    return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
  };
}

const STABLE = {
  eth_chainId: { result: "0xf22f" },
  sim_getFeeConfig: { error: { code: -32601, message: "Method not found: sim_getFeeConfig" } },
};

test("today's studionet: chain 61999 and no sim_getFeeConfig, so writes go ahead with genlayer-js 1.1.8", async () => {
  const calls = [];
  const r = await probeNetwork(STUDIO, { fetchImpl: fakeFetch(STABLE, calls), force: true, useCache: false });
  assert.deepEqual(r, { ok: true, stack: "stable", reason: "" });
  assert.deepEqual(calls.sort(), ["eth_chainId", "sim_getFeeConfig"]);
  assert.equal(parseChainId("0xf22f"), STUDIONET_CHAIN_ID);
});

test("the next Studio line with fees on pauses writes behind the maintenance banner", async () => {
  const answers = { eth_chainId: { result: "0xf22f" }, sim_getFeeConfig: { result: { enabled: true, base_fee: "1000" } } };
  const r = await probeNetwork(STUDIO, { fetchImpl: fakeFetch(answers), force: true, useCache: false });
  assert.deepEqual(r, { ok: false, stack: "next", reason: "fees_enabled" });
  const off = await probeNetwork(STUDIO, {
    fetchImpl: fakeFetch({ ...answers, sim_getFeeConfig: { result: { enabled: false } } }), force: true, useCache: false,
  });
  assert.deepEqual(off, { ok: true, stack: "next", reason: "" });
});

test("a different chain id disables submitting", async () => {
  const r = await probeNetwork(STUDIO, { fetchImpl: fakeFetch({ ...STABLE, eth_chainId: { result: "0x1" } }), force: true, useCache: false });
  assert.deepEqual(r, { ok: false, stack: "unknown", reason: "chain_mismatch" });
});

test("a probe that cannot reach the network does not block writes", async () => {
  const down = { eth_chainId: () => { throw new TypeError("Failed to fetch"); }, sim_getFeeConfig: () => { throw new TypeError("Failed to fetch"); } };
  const r = await probeNetwork(STUDIO, { fetchImpl: fakeFetch(down), force: true, useCache: false });
  assert.equal(r.ok, true);
  assert.equal(r.reason, "probe_failed");
  assert.deepEqual(classifyProbe({ chainId: "0xf22f", feeError: { rpcCode: -32000, detail: "boom" } }, STUDIO).reason, "probe_failed");
});

test("rpc() turns Studio's answers into AppErrors", async () => {
  await assert.rejects(rpc("u", "gen_getTransactionStatus", ["0x1"], { fetchImpl: fakeFetch({ gen_getTransactionStatus: { html: true } }) }), (e) => e.code === "network" && e.retryable);
  await assert.rejects(
    rpc("u", "gen_getTransactionStatus", ["0x1"], { fetchImpl: fakeFetch({ gen_getTransactionStatus: { error: { code: -32029, message: "Too many" } } }) }),
    (e) => e.code === "busy"
  );
  await assert.rejects(
    rpc("u", "gen_getTransactionStatus", ["0x1"], { fetchImpl: fakeFetch({ gen_getTransactionStatus: { error: { code: -32001, message: "Transaction 0x1 not found" } } }) }),
    (e) => e.code === "rpc" && e.rpcCode === -32001
  );
  assert.equal(await rpc("u", "gen_getTransactionStatus", ["0x1"], { fetchImpl: fakeFetch({ gen_getTransactionStatus: { result: "PENDING" } }) }), "PENDING");
});

test("writeRequest refuses while writes are paused, and on a network mismatch, before loading the SDK", async () => {
  await assert.rejects(writeRequest("check_claim", ["x", [], false], { writes_paused: true, rpc: "https://rpc.test" }), (e) => e.code === "paused");
  const realFetch = globalThis.fetch;
  globalThis.fetch = fakeFetch({ ...STABLE, eth_chainId: { result: "0x1" } });
  try {
    resetProbe();
    await assert.rejects(writeRequest("check_claim", ["x", [], false], { rpc: "https://rpc.mismatch.test" }), (e) => e.code === "maintenance");
  } finally {
    globalThis.fetch = realFetch;
    resetProbe();
  }
});
