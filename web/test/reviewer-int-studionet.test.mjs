// REVIEWER (integration lens). Not product code.
// Studionet stays as it was: the site signs in the browser with genlayer-js 1.1.8 and posts the
// raw transaction to the Studio RPC itself; /api/relay is never asked. The network is a fake
// fetch that records every call. Nothing talks to a network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseTransaction, recoverTransactionAddress } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const KEY = "0x" + "11".repeat(32);
const mem = new Map();
Object.defineProperty(globalThis, "localStorage", {
  value: { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) },
  configurable: true, writable: true,
});
Object.defineProperty(globalThis, "sessionStorage", { value: globalThis.localStorage, configurable: true, writable: true });
localStorage.setItem("verdict.key", KEY);

test("REVIEW-INT studionet: config.js is the one-contract shape, and a write is signed in the browser with genlayer-js 1.1.8", async () => {
  // The studionet config is named here, written as the deploy writes it and loaded as a module:
  // the test proves studionet whatever network web/config.js holds today.
  const { configText } = await import("../scripts/net.mjs");
  const dir = mkdtempSync(join(tmpdir(), "outvoted-studionet-"));
  let cfg;
  try {
    writeFileSync(join(dir, "config.mjs"), configText({ network: "studionet", gen: "s3", contract: "0x1A330297EC96B6C836D3326bB098eFd9A9E6b4d3", startId: 1 }));
    cfg = await import(pathToFileURL(join(dir, "config.mjs")).href);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(Object.keys(cfg).sort(), ["CONTRACT", "FIRST_ID", "GEN", "NETWORK"]);
  assert.equal(cfg.NETWORK, "studionet");
  assert.equal(JSON.parse(readFileSync(new URL("../node_modules/genlayer-js/package.json", import.meta.url), "utf8")).version, "1.1.8");

  const calls = [];
  let raw = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init?.body || "{}");
    calls.push({ url: String(url), method: body.method });
    const reply = (result, error) => new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...(error ? { error } : { result }) }), { headers: { "content-type": "application/json" } });
    if (/\/api\/relay/.test(String(url))) throw new Error("the relay was asked on studionet");
    switch (body.method) {
      case "eth_chainId": return reply("0xf22f");
      case "sim_getFeeConfig": return reply(undefined, { code: -32601, message: "Method not found" });
      case "eth_getTransactionCount": return reply("0x0");
      case "eth_estimateGas": return reply("0x5208");
      case "eth_gasPrice": return reply("0x0");
      case "eth_sendRawTransaction": raw = body.params[0]; return reply(undefined, { code: -32000, message: "stop here: reviewer test" });
      default: return reply(undefined, { code: -32601, message: `Method not found: ${body.method}` });
    }
  };
  try {
    const { writeRequest, resetProbe } = await import("../src/chain.js");
    const { normalizeConfig } = await import("../src/api.js");
    resetProbe();
    const config = normalizeConfig({ network: "studionet", contract: cfg.CONTRACT, gen: cfg.GEN, contracts: { checks: cfg.CONTRACT, promises: cfg.CONTRACT }, relay: { enabled: false, open: false, reason: "" }, proof: null });
    assert.equal(config.fees, false);
    await assert.rejects(writeRequest("make_promise", ["", "I will publish the source code under an open licence", "https://example.org/proof", "2027-01-31"], config, { sign: true }));
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.ok(raw, `a raw transaction was posted (calls: ${calls.map((c) => c.method).join(", ")})`);
  assert.ok(calls.every((c) => c.url.startsWith("https://studio.genlayer.com/api")), "only the Studio RPC was called");
  const tx = parseTransaction(raw);
  assert.equal(tx.chainId, 61999);
  assert.equal((await recoverTransactionAddress({ serializedTransaction: raw })).toLowerCase(), privateKeyToAccount(KEY).address.toLowerCase());
  // The contract address is inside the consensus call's data, and no maker proof is.
  assert.ok(tx.data.toLowerCase().includes(cfg.CONTRACT.slice(2).toLowerCase()), "the transaction names the configured contract");
  assert.ok(!Buffer.from(tx.data.slice(2), "hex").toString("latin1").includes("0x19e7e376"), "no maker proof on studionet");
  console.log("studionet calls:", calls.map((c) => c.method).join(", "), "| to", tx.to);
});
