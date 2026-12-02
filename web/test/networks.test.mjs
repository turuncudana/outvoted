// The network as a setting: web/shared/networks.js, and how the deploy script, the Worker and the
// site read it. Studionet must behave as before; Testnet Bradbury must be read with its own shapes
// and must fail closed where the project cannot serve it yet.
//
// test/fixtures/bradbury-receipt.raw.json is a real, finalized Bradbury transaction of another
// contract (gen_getTransactionReceipt, recorded read-only on 11 November 2026).
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { NETWORKS, TESTNET_MIN_START_ID, networkName, networkOf, networkOrDefault, sendRpc } from "../shared/networks.js";
import {
  CHAIN_IDS, EXPLORER_WEB, STUDIO_RPC, classifyTx, fromNodeReceipt, genCallData, makeChain, networkProfile, nodeVmError, queuePosition, readTx,
} from "../worker/chain.js";
import { handle, pageCsp, resetState } from "../worker/api.js";
import { liveGeneration } from "../worker/mirror.js";
import { classifyProbe, probeNetwork, writeRequest, resetProbe } from "../src/chain.js";
import { normalizeConfig } from "../src/api.js";
import { contractLine } from "../src/views/chrome.js";
import { L } from "../src/copy.js";
import {
  formatGen, formatGenFine, getAddressCall, headerFamily, preflight, receiptOutcome, sdk, sdkChain, sdkPackage, sdkVersion, staticChecks, takeNetwork,
} from "../scripts/net.mjs";
import { fixture, makeCtx, world } from "./worker-shim.test.mjs";

beforeEach(() => resetState());

const OURS = "0x1111111111111111111111111111111111111111";
const BRADBURY_CONFIG = { NETWORK: "bradbury", GEN: "b1", CONTRACT: OURS, FIRST_ID: 100001 };
const receipt = () => structuredClone(fixture("bradbury-receipt"));

// A receipt of our own contract for a method call, built from the recorded one.
function ourReceipt(method, args, patch = {}) {
  const r = receipt();
  r.id = "0x" + "ab".repeat(32);
  r.recipient = OURS;
  r.txCallData = genCallData(method, args, "").slice(2);
  return Object.assign(r, patch);
}

// A node RPC (Bradbury's method names and parameter shapes) serving the given receipts.
function fakeNode(receipts = [], calls = []) {
  const byId = new Map(receipts.map((r) => [r.id.toLowerCase(), r]));
  const answer = (method, params) => {
    const txId = params?.[0]?.txId;
    if (method === "gen_getTransactionStatus") {
      if (typeof params[0] !== "object") return { error: { code: -32602, message: "invalid parameter: expected object" } };
      const r = byId.get(String(txId).toLowerCase());
      return { result: r ? { status: r.statusName, statusCode: r.status } : { status: "Uninitialized", statusCode: 0 } };
    }
    if (method === "gen_getTransactionReceipt") {
      const r = byId.get(String(txId).toLowerCase());
      return { result: r || { ...receipt(), id: "0x" + "00".repeat(32), status: 0, statusName: "Uninitialized", txCallData: "" } };
    }
    if (method === "eth_getTransactionByHash") return { result: null };
    return { error: { code: -32601, message: `method not found: ${method}` } };
  };
  return async (url, init) => {
    if (!init?.body) {
      calls.push(`GET ${url}`);
      return new Response("404 page not found", { status: 404 });
    }
    const body = JSON.parse(init.body);
    calls.push(body.method);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...answer(body.method, body.params) }), { headers: { "content-type": "application/json" } });
  };
}

function bradburyWorld(receipts) {
  const w = world({ env: { RPC_URL: "", ALLOW_DEV_OVERRIDES: "false" } });
  const calls = [];
  w.deps.config = BRADBURY_CONFIG;
  w.deps.fetch = fakeNode(receipts, calls);
  return { ...w, calls };
}

async function call(w, path, { method = "GET", body } = {}) {
  const ctx = makeCtx();
  const req = new Request(`https://worker.test${path}`, {
    method, headers: { "user-agent": "Mozilla/5.0 test", "cf-connecting-ip": "198.51.100.7" }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await handle(req, w.env, ctx, w.deps);
  await ctx.flush();
  return res;
}

// ------------------------------------------------------------------ the table

test("network table: studionet is unchanged, Bradbury is the testnet, names and aliases resolve", () => {
  assert.equal(NETWORKS.studionet.chain_id, 61999);
  assert.equal(NETWORKS.studionet.rpc, "https://studio.genlayer.com/api");
  assert.equal(NETWORKS.studionet.explorer, "https://explorer-studio.genlayer.com");
  assert.equal(NETWORKS.studionet.fees, false);
  assert.equal(NETWORKS.studionet.method_key, "method");
  assert.equal(STUDIO_RPC, NETWORKS.studionet.rpc);
  assert.equal(EXPLORER_WEB, NETWORKS.studionet.explorer);
  assert.equal(CHAIN_IDS.studionet, 61999);

  assert.equal(NETWORKS.bradbury.chain_id, 4221);
  assert.equal(NETWORKS.bradbury.rpc, "https://rpc.bradbury.genlayer.com");
  // Bradbury Phase 3 (2 December 2026): reads on the GenLayer node, sends on the chain RPC; the
  // canonical explorer; GenVM v0.4; the AddressManager that identifies the consensus deployment.
  assert.equal(NETWORKS.bradbury.rpc_send, "https://rpc.testnet-chain.genlayer.com");
  assert.equal(sendRpc(NETWORKS.bradbury), "https://rpc.testnet-chain.genlayer.com");
  assert.equal(sendRpc(NETWORKS.studionet), NETWORKS.studionet.rpc, "one endpoint where the network has one");
  assert.equal(NETWORKS.bradbury.explorer, "https://scan.bradbury.genlayer.com");
  assert.equal(NETWORKS.bradbury.chain_explorer, "https://scan.testnet-chain.genlayer.com");
  assert.equal(NETWORKS.bradbury.genvm, "v0.4");
  assert.equal(NETWORKS.bradbury.address_manager, "0x0192C6C9482251790965B7136352B26234d81d79");
  for (const n of Object.values(NETWORKS)) for (const k of ["rpc", "rpc_send", "explorer", "chain_explorer"]) {
    if (n[k]) assert.ok(!/rpc-bradbury|explorer-bradbury/.test(n[k]), `${n.name}.${k} names a retired Bradbury host`);
  }
  assert.equal(NETWORKS.bradbury.fees, true);
  assert.equal(NETWORKS.bradbury.studio, false);
  assert.equal(NETWORKS.bradbury.method_key, "");
  assert.match(NETWORKS.bradbury.genesis_hash, /^0x[0-9a-f]{64}$/);
  assert.equal(NETWORKS.asimov.available, false);

  assert.equal(networkName("testnetBradbury"), "bradbury");
  assert.equal(networkName("Bradbury"), "");
  assert.equal(networkOf("mars"), null);
  // An unknown name reads like studionet but has no chain id, so nothing is written to it.
  assert.equal(networkOrDefault("mars").chain_id, null);
  assert.equal(networkOrDefault("mars").rpc, NETWORKS.studionet.rpc);
  for (const n of Object.values(NETWORKS)) {
    assert.ok(/^https:\/\//.test(n.rpc) && /^https:\/\//.test(n.explorer) && !n.explorer.endsWith("/"), n.name);
    assert.ok(["v0.2", "v0.3", "v0.4"].includes(n.genvm), n.name);
  }
});

// ------------------------------------------------------------------ the Worker

test("Worker on studionet: /api/config and the page policy name Studio, as before", async () => {
  const w = world();
  const body = await (await call(w, "/api/config")).json();
  assert.equal(body.network, "studionet");
  assert.equal(body.network_label, "studionet");
  assert.equal(body.chain_id, 61999);
  assert.equal(body.rpc, "https://studio.genlayer.com/api");
  assert.equal(body.explorer, "https://explorer-studio.genlayer.com");
  assert.equal(body.fees, false);
  assert.ok(pageCsp().includes("connect-src 'self' https://studio.genlayer.com"));
});

test("Worker on Bradbury: /api/config, the page policy and explorer links follow config.js NETWORK", async () => {
  const w = bradburyWorld([]);
  const body = await (await call(w, "/api/config")).json();
  assert.equal(body.network, "bradbury");
  assert.equal(body.network_label, "Testnet Bradbury");
  assert.equal(body.chain_id, 4221);
  assert.equal(body.rpc, "https://rpc.bradbury.genlayer.com");
  assert.equal(body.explorer, "https://scan.bradbury.genlayer.com");
  assert.equal(body.fees, true);
  assert.equal(body.contract, OURS);
  assert.equal(body.gen, "b1");

  w.env.ASSETS = { fetch: async () => new Response("<!doctype html><html><head></head><body></body></html>", { headers: { "content-type": "text/html; charset=utf-8" } }) };
  const csp = (await call(w, "/")).headers.get("content-security-policy");
  assert.ok(csp.includes("connect-src 'self' https://rpc.bradbury.genlayer.com"), csp);
  assert.ok(!csp.includes("studio.genlayer.com"), csp);

  assert.equal(liveGeneration(BRADBURY_CONFIG, {}).network, "bradbury");
  assert.equal(networkProfile("bradbury").explorer_api, false);
});

test("node receipt: a recorded Bradbury transaction reads as to, from, status, call and timings", () => {
  const tx = fromNodeReceipt(receipt());
  const t = readTx(tx);
  assert.equal(t.hash, "0x6f32120e1b95255f4405b22f0d19a93edd972633b8ca41af205557396d8ba0cb");
  assert.equal(t.to, "0x91693fa2972f5ae52d302ea3e4e0cc8a52434d82");
  assert.equal(t.from, "0xecbcc7592bc8d0bd1fdddd16a13c67879d3960de");
  assert.equal(t.status, "FINALIZED");
  assert.equal(t.result_name, "MAJORITY_AGREE"); // result 1 in the node numbering (web/shared/status.js); this line used to pin "AGREE", the wrong table
  assert.equal(t.method, "update_storage"); // carried under the "" key on GenVM v0.3
  assert.equal(t.args.length, 1);
  assert.equal(t.execution, "SUCCESS");
  assert.equal(t.created_at, "2026-11-11T14:58:54.000Z");
  assert.deepEqual(t.timings, { queue_ms: 4000, exec_ms: 11000, total_ms: 15000, finalized_at: null });
  // Another contract's transaction is never ours.
  assert.equal(classifyTx(tx, [{ gen: "b1", address: OURS }]).state, "not_ours");
  // The node answers an unknown id with a receipt full of zeros.
  assert.equal(fromNodeReceipt({ ...receipt(), id: "0x" + "00".repeat(32), status: 0 }), null);
  assert.equal(fromNodeReceipt(null), null);
});

test("node receipt: our methods classify; a creating method has no id to name (unresolved)", () => {
  const gens = [{ gen: "b1", address: OURS }];
  const claim = classifyTx(fromNodeReceipt(ourReceipt("check_claim", ["The Eiffel Tower is in Berlin", [], false])), gens);
  assert.equal(claim.state, "unresolved");
  assert.equal(claim.method, "check_claim");
  assert.equal(claim.kind, "v");
  assert.equal(claim.final, true);
  assert.deepEqual(claim.tx.args, ["The Eiffel Tower is in Berlin", [], false]);

  const settle = classifyTx(fromNodeReceipt(ourReceipt("settle_promise", [100003, []], { status: 5, statusName: "Accepted" })), gens);
  assert.equal(settle.state, "done");
  assert.equal(settle.id, 100003);
  assert.equal(settle.final, false);

  assert.equal(classifyTx(fromNodeReceipt(ourReceipt("check_post", ["https://x.com/i/status/20", [], false], { status: 3, statusName: "Committing" })), gens).state, "pending");
  const failed = classifyTx(fromNodeReceipt(ourReceipt("check_claim", ["x", [], false], { txExecutionResultName: "FinishedWithError" })), gens);
  assert.equal(failed.state, "failed");
  const undetermined = classifyTx(fromNodeReceipt(ourReceipt("check_claim", ["x", [], false], { status: 6, statusName: "Undetermined" })), gens);
  assert.equal(undetermined.state, "failed");
  assert.equal(undetermined.status, "UNDETERMINED");
  assert.equal(classifyTx(fromNodeReceipt(ourReceipt("transfer", [1])), gens).state, "not_ours");
  // A call encoded the GenVM v0.2 way ("method" key) is still read.
  const old = ourReceipt("verify_handle", [100002, "https://x.com/i/status/20"]);
  old.txCallData = genCallData("verify_handle", [100002, "https://x.com/i/status/20"]).slice(2);
  assert.equal(classifyTx(fromNodeReceipt(old), gens).id, 100002);
});

test("node RPC client: status and receipt use {txId}, unknown ids are null, no explorer is asked", async () => {
  const calls = [];
  const r = receipt();
  const chain = makeChain({ network: "bradbury", fetchFn: fakeNode([r], calls), log: () => {} });
  assert.equal(chain.rpcUrl, "https://rpc.bradbury.genlayer.com");
  assert.equal(chain.studio, false);
  assert.equal(await chain.getTxStatus(r.id), "FINALIZED");
  assert.equal(await chain.getTxStatus("0x" + "11".repeat(32)), null);
  assert.equal((await chain.getTx(r.id)).to_address, r.recipient);
  assert.equal(await chain.getTx("0x" + "11".repeat(32)), null);
  assert.deepEqual(await chain.explorerTransactions({ address: OURS }), { transactions: [], pagination: {} });
  assert.deepEqual(await queuePosition(chain, { address: OURS, status: "PENDING", created_at: "2026-11-11T14:58:54Z" }), { position: 0, pending: 0 });
  assert.deepEqual([...new Set(calls)].sort(), ["gen_getTransactionReceipt", "gen_getTransactionStatus"]);

  // Studionet keeps its own calls and its bare-hash parameter.
  const seen = [];
  const studio = makeChain({
    fetchFn: async (url, init) => {
      const b = JSON.parse(init.body);
      seen.push([url, b.method, b.params]);
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: b.id, result: b.method === "gen_getTransactionStatus" ? "ACCEPTED" : null }));
    },
    log: () => {},
  });
  assert.equal(await studio.getTxStatus("0xabc"), "ACCEPTED");
  assert.equal(await studio.getTx("0xabc"), null);
  assert.deepEqual(seen, [
    ["https://studio.genlayer.com/api", "gen_getTransactionStatus", ["0xabc"]],
    ["https://studio.genlayer.com/api", "eth_getTransactionByHash", ["0xabc"]],
  ]);
});

test("contract reads: the method name travels under \"method\" on studionet and under \"\" on Bradbury", async () => {
  const sent = {};
  const fetchFor = (name) => async (url, init) => {
    const b = JSON.parse(init.body);
    sent[name] = b.params[0].data;
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: b.id, result: { data: "08", status: { code: 0, message: "success" } } }));
  };
  for (const name of ["studionet", "bradbury"]) {
    assert.equal(await makeChain({ network: name, fetchFn: fetchFor(name), log: () => {}, limiter: null }).genCall(OURS, "stats", []), false);
  }
  assert.equal(sent.studionet, genCallData("stats", []));
  assert.equal(sent.bradbury, genCallData("stats", [], ""));
  assert.notEqual(sent.studionet, sent.bradbury);
  // What genlayer-js 2.x sends for poke(): the map {"": "poke"} (seen on chain as 0e0024706f6b65).
  assert.equal(genCallData("poke", [], ""), "0xc9870e0024706f6b6500");
});

test("node RPC errors: a view that did not return becomes a contract error with readable text", async () => {
  const bytes = (s) => Array.from(Buffer.from(s, "utf8"), (c) => "0x" + c.toString(16)).join(", ");
  const user = nodeVmError(`execution failed: &genvm.VMResult{Kind:0x1, ReturnData:[]uint8{${bytes("no_such_check: 7")}}}`);
  assert.deepEqual(user, { result: "rollback", message: "no_such_check: 7" });
  const vm = nodeVmError("execution failed: &genvm.VMResult{Kind:0x2, ReturnData:[]uint8{0x6e, 0x9, 0x62, 0x61, 0x63, 0x6b, 0x74, 0x72, 0x61, 0x63, 0x65, 0x0, 0x4, 0x64, 0x61, 0x74, 0x61, 0x7c, 0x6d, 0x61, 0x6c, 0x66, 0x6f, 0x72, 0x6d, 0x65, 0x64, 0x5f, 0x65, 0x6e, 0x74, 0x72, 0x79}}");
  assert.equal(vm.result, "contract_error");
  assert.match(vm.message, /malformed_entry/);
  assert.equal(nodeVmError("Transaction 0x1 not found"), null);

  const chain = makeChain({
    network: "bradbury", limiter: null, log: () => {},
    fetchFn: async (url, init) => new Response(JSON.stringify({
      jsonrpc: "2.0", id: JSON.parse(init.body).id,
      error: { code: -32000, message: `execution failed: &genvm.VMResult{Kind:0x1, ReturnData:[]uint8{${bytes("no_such_check: 7")}}}` },
    })),
  });
  await assert.rejects(chain.genCall(OURS, "get_check", [7]), (e) => e.kind === "contract" && /no_such_check/.test(e.message));
});

// What ingest does with a creating transaction of our own contract (it looks the new item up) is
// covered by test/relay-ingest.test.mjs (docs/relay-design.md 3.2).
test("ingest on Bradbury: another contract is refused, an unknown id is not found, no explorer is asked", async () => {
  const theirs = receipt();
  const w = bradburyWorld([theirs]);
  const other = await call(w, "/api/ingest", { method: "POST", body: { hash: theirs.id } });
  assert.equal(other.status, 403);
  assert.equal(await w.db.prepare("SELECT COUNT(*) AS n FROM items").first("n"), 0);
  const unknown = await call(w, "/api/ingest", { method: "POST", body: { hash: "0x" + "22".repeat(32) } });
  assert.equal(unknown.status, 404);
  assert.ok(!w.calls.some((c) => c === "eth_getTransactionByHash" || c.startsWith("GET ")), w.calls.join(","));
});

// ------------------------------------------------------------------ the site

test("site config: defaults come from the network's row, never from studionet by habit", () => {
  const s = normalizeConfig({ network: "studionet" });
  assert.equal(s.chain_id, 61999);
  assert.equal(s.rpc, "https://studio.genlayer.com/api");
  assert.equal(s.explorer, "https://explorer-studio.genlayer.com");
  assert.equal(s.fees, false);
  assert.equal(s.network_label, "studionet");

  const b = normalizeConfig({ network: "bradbury" });
  assert.equal(b.chain_id, 4221);
  assert.equal(b.rpc, "https://rpc.bradbury.genlayer.com");
  assert.equal(b.explorer, "https://scan.bradbury.genlayer.com");
  assert.equal(b.fees, true);
  assert.equal(b.studio, false);
  assert.equal(b.network_label, "Testnet Bradbury");

  // What the Worker sends wins over the table.
  const sent = normalizeConfig({ network: "bradbury", chain_id: 4221, rpc: "https://rpc.example", explorer: "https://scan.example/", fees: true, network_label: "Testnet Bradbury" });
  assert.equal(sent.rpc, "https://rpc.example");
  assert.equal(sent.explorer, "https://scan.example");
  // An unknown network has no chain id: nothing can be written to it.
  assert.equal(normalizeConfig({ network: "mars" }).chain_id, 0);
});

test("site footer names the network by its label and links that network's explorer", () => {
  const html = contractLine(normalizeConfig({ network: "bradbury", contract: OURS }), L);
  assert.match(html, /on GenLayer Testnet Bradbury/);
  assert.ok(html.includes(`https://scan.bradbury.genlayer.com/address/${OURS}`), html);
  assert.match(contractLine(normalizeConfig({ network: "studionet", contract: OURS }), L), /on GenLayer studionet/);
});

test("site probe: studionet writes go ahead; Bradbury's chain id is accepted but writes stay blocked for fees", async () => {
  const studio = normalizeConfig({ network: "studionet" });
  const bradbury = normalizeConfig({ network: "bradbury" });
  const notFound = { rpcCode: -32601, detail: "Method not found: sim_getFeeConfig" };
  assert.deepEqual(classifyProbe({ chainId: "0xf22f", feeError: notFound }, studio), { ok: true, stack: "stable", reason: "" });
  assert.deepEqual(classifyProbe({ chainId: "0x107d", feeError: notFound }, studio), { ok: false, stack: "unknown", reason: "chain_mismatch" });
  assert.deepEqual(classifyProbe({ chainId: "0x107d" }, bradbury), { ok: false, stack: "node", reason: "fees_required" });
  assert.deepEqual(classifyProbe({ chainId: "0xf22f" }, bradbury), { ok: false, stack: "unknown", reason: "chain_mismatch" });
  assert.equal(classifyProbe({ chainId: "0xf22f" }, normalizeConfig({ network: "mars" })).reason, "chain_mismatch");

  // On a node RPC the Studio-only sim_getFeeConfig is not asked.
  const calls = [];
  const fetchImpl = async (url, init) => {
    const b = JSON.parse(init.body);
    calls.push(b.method);
    return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: "2.0", id: b.id, result: "0x107d" }) };
  };
  const r = await probeNetwork(bradbury, { fetchImpl, force: true, useCache: false });
  assert.equal(r.reason, "fees_required");
  assert.deepEqual(calls, ["eth_chainId"]);

  // With the Worker's relay the fee is not the visitor's problem: the chain id still has to match.
  const relayed = normalizeConfig({ network: "bradbury", relay: { enabled: true, open: true } });
  assert.deepEqual(classifyProbe({ chainId: "0x107d" }, relayed), { ok: true, stack: "relay", reason: "" });
  assert.deepEqual(classifyProbe({ chainId: "0xf22f" }, relayed), { ok: false, stack: "unknown", reason: "chain_mismatch" });
  // A relay flag on a network without fees changes nothing.
  assert.deepEqual(classifyProbe({ chainId: "0xf22f", feeError: notFound }, { ...studio, relay: { enabled: true } }), { ok: true, stack: "stable", reason: "" });
});

// Changed for the relay (docs/relay-design.md 4.2): the refusal used to be "maintenance" after one
// eth_chainId probe. On a network with fees the browser now never talks to the RPC at all.
test("site write on Bradbury without an open relay is refused before any request, SDK load or signature", async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    throw new Error("the browser must not fetch here");
  };
  try {
    resetProbe();
    // /api/config never answered, or a Worker without a relay: nothing says the relay is open.
    const unknown = normalizeConfig({ network: "bradbury", contract: OURS });
    await assert.rejects(writeRequest("check_claim", ["x", [], false], unknown), (e) => e.code === "relay_unconfigured");
    // The Worker's reason is the error the form shows.
    for (const reason of ["relay_low_balance", "daily_cap", "relay_unconfigured"]) {
      const closed = normalizeConfig({ network: "bradbury", contract: OURS, relay: { enabled: true, open: false, reason } });
      await assert.rejects(writeRequest("check_claim", ["x", [], false], closed), (e) => e.code === reason);
    }
    // The pause switch comes first.
    const paused = normalizeConfig({ network: "bradbury", contract: OURS, writes_paused: true, relay: { enabled: true, open: false, reason: "paused" } });
    await assert.rejects(writeRequest("check_claim", ["x", [], false], paused), (e) => e.code === "paused");
    assert.deepEqual(calls, []);
  } finally {
    globalThis.fetch = realFetch;
    resetProbe();
  }
});

test("scripts pick the SDK by network: 1.1.8 for a Studio, the 2.x alias elsewhere, both installed", async () => {
  assert.equal(sdkPackage(NETWORKS.studionet), "genlayer-js");
  assert.equal(sdkPackage(NETWORKS.bradbury), "genlayer-js-v2");
  assert.equal(sdkPackage(NETWORKS.asimov), "genlayer-js-v2");
  assert.equal(sdkPackage(undefined), "genlayer-js");
  assert.equal(sdkVersion(NETWORKS.studionet), "1.1.8");
  assert.equal(sdkVersion(), "1.1.8");
  assert.equal(sdkVersion(NETWORKS.bradbury), "2.2.0");
  // package.json pins both: the Studio SDK under its own name, the 2.x one as an exact alias.
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(pkg.dependencies["genlayer-js"], /^\^?1\./);
  assert.equal(pkg.dependencies["genlayer-js-v2"], "npm:genlayer-js@2.2.0");
  assert.match(pkg.dependencies.viem, /^\d+\.\d+\.\d+$/, "viem is a direct dependency at an exact version");
  // Each loads with what the scripts use, and each knows its network's chain.
  const one = await sdk(NETWORKS.studionet);
  const two = await sdk(NETWORKS.bradbury);
  for (const s of [one, two]) {
    for (const k of ["createClient", "createAccount", "generatePrivateKey"]) assert.equal(typeof s[k], "function", k);
    assert.equal(typeof s.abi.calldata.decode, "function");
    assert.equal(s.TransactionStatus.ACCEPTED, "ACCEPTED");
  }
  assert.deepEqual([one.version, two.version], ["1.1.8", "2.2.0"]);
  assert.equal((await sdkChain(NETWORKS.studionet)).id, 61999);
  assert.equal((await sdkChain(NETWORKS.bradbury)).id, 4221);
  // The pinned 2.x SDK writes to the consensus contract of Bradbury "Phase 3" (genlayer-js 2.1.0 and
  // later); 2.0.0-rc.3 wrote to Phase 2's 0x2E27...A019, which the network left on 24 November 2026.
  assert.equal((await sdkChain(NETWORKS.bradbury)).consensusMainContract.address, "0x0f4F0e05475723790E4a2ed0598370783C300926");
  // The consensus contract the 2.x SDK writes to on Bradbury is not the one 1.1.8 knows (which has no code).
  assert.notEqual((await sdkChain(NETWORKS.bradbury)).consensusMainContract.address, one.chains.testnetBradbury.consensusMainContract.address);
  // No refusal for the SDK on Bradbury any more: the right one is picked without a package swap.
  assert.deepEqual(staticChecks({ profile: NETWORKS.bradbury, code: V04 }).problems, []);
  // No script names an SDK package itself, apart from the Studio-only benchmark.
  for (const f of ["call.mjs", "deploy.mjs", "tx.mjs", "inspect-tx.mjs", "schema.mjs"]) {
    const text = readFileSync(new URL(`../scripts/${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /from "genlayer-js|import\("genlayer-js/, f);
  }
});

test("site SDK chain: the genlayer-js chain follows the configured network", async () => {
  const { sdkChain } = await import("../src/write.js");
  assert.equal(sdkChain({ network: "studionet" }).id, 61999);
  assert.equal(sdkChain({ network: "bradbury" }).id, 4221);
});

// ------------------------------------------------------------------ the deploy script

const script = fileURLToPath(new URL("../scripts/deploy.mjs", import.meta.url));
const configFile = new URL("../config.js", import.meta.url);
// The script reads the current generation from its config file: give it a temporary studionet one
// (DEPLOY_CONFIG_FILE), so these runs prove the same thing whatever web/config.js holds.
const deployDir = mkdtempSync(join(tmpdir(), "outvoted-networks-"));
after(() => rmSync(deployDir, { recursive: true, force: true }));
const deployConfig = join(deployDir, "config.js");
const DEPLOY_CONFIG_TEXT =
  '// Public settings. Written by scripts/deploy.mjs.\nexport const NETWORK = "studionet";\nexport const GEN = "s3";\n' +
  'export const CONTRACT = "0x1A330297EC96B6C836D3326bB098eFd9A9E6b4d3";\nexport const FIRST_ID = 1;\n';
writeFileSync(deployConfig, DEPLOY_CONFIG_TEXT);
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 30000, env: { ...process.env, DEPLOY_CONFIG_FILE: deployConfig } });
const V04 = '# v0.4.0\n# { "Depends": "py-genlayer:test" }\n';
const V02 = '# v0.2.16\n# { "Depends": "py-genlayer:test" }\n';

test("deploy --dry-run --network: each network prints its own settings and config; nothing is written", () => {
  const before = readFileSync(configFile, "utf8");

  const studio = run("--dry-run", "--network", "studionet", "--gen", "s3", "--start-id", "101");
  assert.equal(studio.status, 0, studio.stderr);
  assert.match(studio.stdout, /^Network: studionet · constructor args: \[101\] · gen: s3$/m);
  assert.match(studio.stdout, /chain id 61999 · RPC https:\/\/studio\.genlayer\.com\/api · no fees/);
  assert.match(studio.stdout, /export const NETWORK = "studionet";/);

  const bradbury = run("--dry-run", "--network=bradbury", "--gen", "b1");
  assert.equal(bradbury.status, 0, bradbury.stderr);
  assert.match(bradbury.stdout, new RegExp(`constructor args: \\[${TESTNET_MIN_START_ID}\\]`));
  assert.match(bradbury.stdout, /chain id 4221 · RPC https:\/\/rpc.bradbury.genlayer\.com · fees: the deployer needs GEN/);
  assert.match(bradbury.stdout, /export const NETWORK = "bradbury";/);
  assert.match(bradbury.stdout, /export const GEN = "b1";/);
  assert.match(bradbury.stdout, new RegExp(`export const FIRST_ID = ${TESTNET_MIN_START_ID};`));
  assert.match(bradbury.stdout, /export const CONTRACT = "0x<address after deploy>";/);

  const asimov = run("--dry-run", "--network", "asimov", "--no-config");
  assert.equal(asimov.status, 0, asimov.stderr);
  assert.match(asimov.stdout, /Testnet Asimov is not usable/);

  // A testnet never starts in the id range earlier deployments used; unknown networks are refused.
  const low = run("--dry-run", "--network", "bradbury", "--gen", "b1", "--start-id", "1");
  assert.equal(low.status, 2);
  assert.match(low.stderr, /must be 100001 or above/);
  assert.equal(run("--dry-run", "--gen", "b1", "--network", "mars").status, 2);
  assert.equal(run("--dry-run", "--gen", "b1", "--contract", "../outside.py").status, 2);
  assert.equal(run("--dry-run", "--preflight=yes").status, 2);

  assert.equal(readFileSync(configFile, "utf8"), before, "web/config.js changed");
  assert.equal(readFileSync(deployConfig, "utf8"), DEPLOY_CONFIG_TEXT, "the temporary config changed");
});

test("deploy checks without the network: the contract's GenVM line and the SDK must fit the network", () => {
  assert.equal(headerFamily(V04), "v0.4");
  assert.equal(headerFamily("print(1)"), "");
  assert.deepEqual(staticChecks({ profile: NETWORKS.studionet, code: V02, sdk: "1.1.8" }), { problems: [], warnings: [] });
  assert.match(staticChecks({ profile: NETWORKS.studionet, code: V04, sdk: "1.1.8" }).problems[0], /asks for GenVM v0\.4 but studionet runs GenVM v0\.2/);
  assert.match(staticChecks({ profile: NETWORKS.bradbury, code: V02, sdk: "2.2.0" }).problems[0], /asks for GenVM v0\.2 but bradbury runs GenVM v0\.4/);
  assert.match(staticChecks({ profile: NETWORKS.bradbury, code: V04, sdk: "1.1.8" }).problems[0], /genlayer-js 1\.1\.8 cannot write to Testnet Bradbury/);
  const ok = staticChecks({ profile: NETWORKS.bradbury, code: V04, sdk: "2.2.0" });
  assert.deepEqual(ok.problems, []);
  assert.match(ok.warnings.join("\n"), /charges fees/);
  assert.match(staticChecks({ profile: NETWORKS.bradbury, code: V04 + "#".repeat(70000), sdk: "2.2.0" }).warnings.join("\n"), /64 KiB/);
  assert.match(staticChecks({ profile: NETWORKS.asimov, code: V04, sdk: "2.2.0" }).problems[0], /not usable/);
});

const DEPLOYER = "0x00000000000000000000000000000000000000d1";
const CONSENSUS = "0x00000000000000000000000000000000000000c1";
const addressWord = (a) => "0x" + "0".repeat(24) + a.slice(2);
function bradburyRpc({
  chainId = "0x107d", genesis = NETWORKS.bradbury.genesis_hash, balance = "0x0", code = "0x6080", named = CONSENSUS, schema = { ctor: {}, methods: { stats: {} } },
} = {}, calls = []) {
  return async (method, params) => {
    calls.push(method);
    if (method === "eth_chainId") return chainId;
    if (method === "eth_getBlockByNumber") return { hash: genesis };
    if (method === "eth_getCode") return code;
    if (method === "eth_call") {
      // The AddressManager of the deployment, asked for "ConsensusMain".
      assert.equal(params[0].to, NETWORKS.bradbury.address_manager);
      assert.equal(params[0].data, getAddressCall("ConsensusMain"));
      return addressWord(named);
    }
    if (method === "gen_getContractSchema") {
      assert.equal(Buffer.from(params[0].code, "base64").toString("utf8").split("\n")[0], "# v0.4.0");
      if (schema instanceof Error) throw schema;
      return typeof schema === "function" ? schema() : schema;
    }
    if (method === "eth_getBalance") {
      assert.equal(params[0], DEPLOYER);
      return balance;
    }
    throw new Error(`method not found: ${method}`);
  };
}

test("deploy preflight on Bradbury: refuses a deployer without balance, names the address and the faucet", async () => {
  const base = { profile: NETWORKS.bradbury, code: V04, sdk: "2.2.0", deployer: DEPLOYER, consensus: CONSENSUS };
  const calls = [];
  const empty = await preflight({ ...base, rpc: bradburyRpc({}, calls) });
  assert.equal(empty.problems.length, 1);
  assert.match(empty.problems[0], new RegExp(`${DEPLOYER} holds no GEN on Testnet Bradbury`));
  assert.match(empty.problems[0], /testnet-faucet\.genlayer\.foundation/);
  // Only reads were made.
  assert.deepEqual(calls, ["eth_chainId", "eth_getBlockByNumber", "eth_getCode", "eth_call", "gen_getContractSchema", "eth_getBalance"]);

  const funded = await preflight({ ...base, rpc: bradburyRpc({ balance: "0x" + (100n * 10n ** 18n).toString(16) }) });
  assert.deepEqual(funded.problems, []);
  assert.ok(funded.notes.includes("deployer balance 100.000 GEN"), funded.notes.join("; "));

  const low = await preflight({ ...base, rpc: bradburyRpc({ balance: "0x" + (2n * 10n ** 18n).toString(16) }) });
  assert.deepEqual(low.problems, []);
  assert.match(low.warnings.join("\n"), /holds 2\.000 GEN/);

  assert.match((await preflight({ ...base, deployer: "", rpc: bradburyRpc() })).problems.join("\n"), /no deployer key yet/);
  assert.equal(formatGen(3000000000000001270n), "3.000 GEN");
});

test("deploy preflight on Bradbury: wrong chain, a reset network and an SDK for an old deployment are refused", async () => {
  const base = { profile: NETWORKS.bradbury, code: V04, sdk: "2.2.0", deployer: DEPLOYER, consensus: CONSENSUS };
  const funded = { balance: "0xde0b6b3a7640000000" };
  assert.match((await preflight({ ...base, rpc: bradburyRpc({ ...funded, chainId: "0xf22f" }) })).problems.join("\n"), /answers chain id 61999, expected 4221/);
  assert.match((await preflight({ ...base, rpc: bradburyRpc({ ...funded, genesis: "0x" + "ab".repeat(32) }) })).problems.join("\n"), /block 0 .* was reset or this is another deployment/);
  assert.match((await preflight({ ...base, rpc: bradburyRpc({ ...funded, code: "0x" }) })).problems.join("\n"), /consensus contract .* has no code on bradbury/);
  const down = await preflight({ ...base, rpc: async () => { throw new Error("fetch failed"); } });
  assert.match(down.problems.join("\n"), /did not answer/);
});

// The outage of 28 November 2026: GenLayer redeployed Bradbury's consensus contracts on the same
// chain ("Phase 3"). Chain id, block 0 and balances stayed, and the old consensus contract kept
// its code, so every check above passed for an SDK that wrote to the retired deployment.
test("deploy preflight on Bradbury: an SDK for another phase of the testnet is refused by the AddressManager's answer", async () => {
  const base = { profile: NETWORKS.bradbury, code: V04, sdk: "2.0.0-rc.3", deployer: DEPLOYER, consensus: CONSENSUS };
  const funded = { balance: "0xde0b6b3a7640000000" };
  const PHASE3 = "0x0f4F0e05475723790E4a2ed0598370783C300926";
  const stale = await preflight({ ...base, rpc: bradburyRpc({ ...funded, named: PHASE3 }) });
  assert.equal(stale.problems.length, 1, stale.problems.join("\n"));
  assert.match(stale.problems[0], /genlayer-js 2\.0\.0-rc\.3 writes to the consensus contract 0x0{38}c1, but Testnet Bradbury now follows 0x0f4f0e05/i);
  assert.match(stale.problems[0], /another phase of the testnet/);
  assert.ok(stale.notes.includes("the SDK's consensus contract exists"), "its code is still there, which is why code alone proves nothing");
  // A deployment whose AddressManager names nothing, or that does not answer, is a refusal too.
  assert.match((await preflight({ ...base, rpc: bradburyRpc({ ...funded, named: "0x" + "00".repeat(20) }) })).problems.join("\n"), /names no consensus contract/);
  const ok = await preflight({ ...base, rpc: bradburyRpc(funded) });
  assert.deepEqual(ok.problems, []);
  assert.ok(ok.notes.includes("the SDK's consensus contract is the one the network's AddressManager names"));
  assert.equal(getAddressCall("ConsensusMain").slice(0, 10), "0xbf40fac1");
});

test("deploy preflight on Bradbury: the network's GenVM is asked whether it loads each source; a refused runner stops the deploy", async () => {
  const base = { profile: NETWORKS.bradbury, code: V04, sdk: "2.2.0", deployer: DEPLOYER, consensus: CONSENSUS, pauseMs: 0 };
  const funded = { balance: "0xde0b6b3a7640000000" };
  const sources = [{ file: "contracts/build/checks.py", code: V04 }, { file: "contracts/build/promises.py", code: V04 }];
  const fine = await preflight({ ...base, sources, rpc: bradburyRpc(funded) });
  assert.deepEqual(fine.problems, []);
  assert.ok(fine.notes.includes("the network's GenVM loads contracts/build/checks.py (1 public methods)"), fine.notes.join("; "));
  assert.ok(fine.notes.includes("the network's GenVM loads contracts/build/promises.py (1 public methods)"));
  // What Bradbury Phase 3 answers for the GenVM v0.3 runner hash (recorded 2 December 2026).
  const refused = await preflight({ ...base, sources, rpc: bradburyRpc({ ...funded, schema: new Error("VMError: invalid_contract runner malformed") }) });
  assert.equal(refused.problems.length, 2);
  assert.match(refused.problems[0], /^bradbury rejects contracts\/build\/checks\.py: VMError: invalid_contract runner malformed\. The runner its second line names/);
  // The node limits this method: one retry, then a warning, never a refusal for a limit.
  let n = 0;
  const once = await preflight({ ...base, rpc: bradburyRpc({ ...funded, schema: () => { if (n++ === 0) throw new Error("rate limit exceeded for method: gen_getContractSchema"); return { methods: {} }; } }) });
  assert.deepEqual([once.problems, once.warnings.filter((w) => /could not check/.test(w))], [[], []]);
  const limited = await preflight({ ...base, rpc: bradburyRpc({ ...funded, schema: new Error("rate limit exceeded for method: gen_getContractSchema") }) });
  assert.deepEqual(limited.problems, []);
  assert.match(limited.warnings.join("\n"), /could not check the contract against the GenVM of bradbury: rate limit/);
});

test("deploy preflight on Bradbury: the deploy is simulated and estimated without sending, and the send RPC must be the same chain", async () => {
  const base = { profile: NETWORKS.bradbury, code: V04, sdk: "2.2.0", deployer: DEPLOYER, consensus: CONSENSUS, pauseMs: 0 };
  const funded = { balance: "0x" + (10n ** 18n).toString(16) };
  const sources = [{ file: "contracts/build/checks.py", code: V04 }];
  const seen = [];
  const fine = await preflight({
    ...base, sources, rpc: bradburyRpc(funded),
    simulate: async (s) => void seen.push(["simulate", s.file]),
    estimate: async (s) => (seen.push(["estimate", s.file]), { gas: 30881291n, gasPrice: 10000000n, feeValue: 4000000000000000n }),
  });
  assert.deepEqual(fine.problems, []);
  assert.deepEqual(seen, [["simulate", "contracts/build/checks.py"], ["estimate", "contracts/build/checks.py"]]);
  assert.ok(fine.notes.includes("simulated deploy of contracts/build/checks.py: the constructor ran in the network's GenVM"));
  assert.ok(fine.notes.includes("contracts/build/checks.py: fee deposit 0.004000 GEN (the unused part is refunded), gas 30881291 units (about 0.000308 GEN)"), fine.notes.join("; "));
  assert.equal(formatGenFine(4000000000000000n), "0.004000 GEN");
  // A constructor that fails, a deploy the consensus contract would revert, a deposit above the balance.
  const boom = await preflight({ ...base, sources, rpc: bradburyRpc(funded), simulate: async () => { throw new Error("the constructor did not finish: bad_start_id"); } });
  assert.match(boom.problems.join("\n"), /the simulated deploy of contracts\/build\/checks\.py failed: the constructor did not finish: bad_start_id/);
  const revert = await preflight({ ...base, sources, rpc: bradburyRpc(funded), estimate: async () => { throw new Error("Transaction would revert: FeeValueMustBeNonZero"); } });
  assert.match(revert.problems.join("\n"), /the network would refuse the deploy of contracts\/build\/checks\.py: Transaction would revert: FeeValueMustBeNonZero/);
  const dear = await preflight({ ...base, sources, rpc: bradburyRpc(funded), estimate: async () => ({ gas: 1n, gasPrice: 1n, feeValue: 2n * 10n ** 18n }) });
  assert.match(dear.problems.join("\n"), /the deploy needs about 2\.000000 GEN and the deployer holds 1\.000 GEN/);
  // Nothing is estimated once something else already stops the deploy.
  let asked = 0;
  await preflight({ ...base, sources, rpc: bradburyRpc({ ...funded, code: "0x" }), simulate: async () => void asked++, estimate: async () => void asked++ });
  assert.equal(asked, 0);

  // Two endpoints: the consensus checks go to the send RPC, the GenVM and balance reads to the node.
  const nodeCalls = [], sendCalls = [];
  const two = await preflight({ ...base, rpc: bradburyRpc(funded, nodeCalls), send: bradburyRpc(funded, sendCalls) });
  assert.deepEqual(two.problems, []);
  assert.ok(two.notes.includes("the send RPC (https://rpc.testnet-chain.genlayer.com) is the same chain"), two.notes.join("; "));
  assert.deepEqual(nodeCalls, ["eth_chainId", "eth_getBlockByNumber", "gen_getContractSchema", "eth_getBalance"]);
  assert.deepEqual(sendCalls, ["eth_chainId", "eth_getBlockByNumber", "eth_getCode", "eth_call"]);
  const other = await preflight({ ...base, rpc: bradburyRpc(funded), send: bradburyRpc({ ...funded, chainId: "0x1" }) });
  assert.match(other.problems.join("\n"), /the send RPC \(https:\/\/rpc\.testnet-chain\.genlayer\.com\) answers chain id 1, expected 4221/);
});

test("deploy preflight on studionet: no balance is needed; Studio itself says whether it accepts the contract", async () => {
  const calls = [];
  const rpc = (accepts) => async (method) => {
    calls.push(method);
    if (method === "eth_chainId") return "0xf22f";
    if (method === "gen_getContractSchemaForCode") {
      if (accepts) return { ctor: {}, methods: {} };
      throw new Error("execution failed: VM_ERROR invalid_contract");
    }
    throw new Error(`unexpected ${method}`);
  };
  const ok = await preflight({ profile: NETWORKS.studionet, code: V02, sdk: "1.1.8", deployer: DEPLOYER, rpc: rpc(true) });
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(calls, ["eth_chainId", "gen_getContractSchemaForCode"]);
  const bad = await preflight({ profile: NETWORKS.studionet, code: V02, sdk: "1.1.8", deployer: DEPLOYER, rpc: rpc(false) });
  assert.match(bad.problems.join("\n"), /studionet rejects the contract/);
});

test("receipts of both shapes say how a deploy ended and where the contract is", () => {
  const studio = receiptOutcome({ consensus_data: { leader_receipt: [{ execution_result: "SUCCESS" }] }, data: { contract_address: OURS } });
  assert.deepEqual([studio.ok, studio.address], [true, OURS]);
  const node = receiptOutcome({ txExecutionResultName: "FinishedWithReturn", recipient: OURS });
  assert.deepEqual([node.ok, node.result, node.address], [true, "FinishedWithReturn", OURS]);
  assert.equal(receiptOutcome({ txExecutionResultName: "FinishedWithError", recipient: OURS }).ok, false);
  assert.equal(receiptOutcome({ txExecutionResultName: "FinishedWithReturn", recipient: "0x" + "0".repeat(40) }).address, "");
  assert.equal(receiptOutcome(receipt()).ok, true);
});

test("scripts read --network, defaulting to the network in web/config.js", () => {
  assert.deepEqual(takeNetwork(["stats", "--network", "bradbury"]).rest, ["stats"]);
  assert.equal(takeNetwork(["--network=bradbury", "stats"]).profile.name, "bradbury");
  assert.equal(takeNetwork(["stats"], "studionet").profile.name, "studionet");
  assert.throws(() => takeNetwork(["--network", "mars"]), /unknown network/);
});
