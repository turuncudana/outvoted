// Track B1: web/worker/chain.js (calldata codec, transaction reading, RPC errors, queue helper).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyTx, decodeCalldata, decodeResult, encodeCalldata, genCallData, isMissing, makeChain, makeLimiter, queuePosition,
  readTx, statusName, txTimings,
} from "../worker/chain.js";
import { HASH, OLD, V1, fakeStudio, fixture, variants } from "./worker-shim.test.mjs";

const GENS = [{ gen: "v1", address: V1.toLowerCase() }];

test("gen_call data matches genlayer-js byte for byte", async () => {
  const gl = await import("genlayer-js");
  const { sdkVersion } = await import("../scripts/net.mjs");
  const sdkMajor = Number(sdkVersion().split(".")[0]) || 1;
  const cases = [
    ["stats", []], ["get_check", [1]], ["get_checks", [0, 20]], ["get_promise", [987654321]],
    ["find_claim", ["Did Müller meet Dvořák in Łódź? ünïcode ✓"]], ["x", [-5, true, false, null, [1, [2, "a"]], { b: 1, a: "z", é: 2 }]],
    ["long", ["a".repeat(300)]],
  ];
  for (const [m, args] of cases) {
    const theirs = gl.abi.transactions.serialize([gl.abi.calldata.encode(gl.abi.calldata.makeCalldataObject(m, args, undefined)), false]);
    // genlayer-js 2.x (GenVM v0.3) sends the method name under the empty key; 1.x sends it under "method".
    assert.equal(genCallData(m, args, sdkMajor >= 2 ? "" : "method"), theirs.toLowerCase(), m);
    assert.deepEqual(decodeCalldata(encodeCalldata({ method: m, args })), { method: m, args });
  }
});

test("decodes the fixtures' calls and results", () => {
  const settle = readTx(fixture("settle"));
  assert.equal(settle.method, "settle_promise");
  assert.deepEqual(settle.args, [1, []]);
  assert.equal(settle.status, "FINALIZED");
  assert.deepEqual(settle.result, { code: "return", value: "KEPT" });
  const claim = readTx(fixture("claim2"));
  assert.equal(claim.method, "check_claim");
  assert.equal(claim.result.value, 2);
  const make = readTx(fixture("make"));
  assert.equal(make.method, "make_promise");
  assert.equal(make.result.value, 1);
  assert.equal(readTx(fixture("post1")).args[0], "https://x.com/jack/status/20");
});

test("decoder refuses truncated input and keeps __proto__ a plain key", () => {
  assert.throws(() => decodeCalldata(Uint8Array.of(0x24, 0x41)));
  const v = decodeCalldata(encodeCalldata({ ["__proto__"]: 1 }));
  assert.equal(Object.getPrototypeOf(v), Object.prototype);
  assert.equal(Object.keys(v).length <= 1, true);
  assert.deepEqual(decodeResult(Buffer.from(Uint8Array.from([1, ...new TextEncoder().encode("no such check")])).toString("base64")), {
    code: "rollback", message: "no such check",
  });
});

test("time to verdict splits queue and execution", () => {
  const make = txTimings(fixture("make"));
  assert.ok(make.queue_ms > 200000 && make.queue_ms < 210000, `queue ${make.queue_ms}`); // waited 203 s in line
  assert.ok(make.exec_ms > 2000 && make.exec_ms < 4000, `exec ${make.exec_ms}`); // ran in about 3 s
  const settle = txTimings(fixture("settle"));
  assert.equal(settle.total_ms, settle.queue_ms + settle.exec_ms);
  assert.equal(txTimings(fixture("stuck")).exec_ms, null);
});

test("classifyTx: ours, another contract, another method, failures, pending", () => {
  const v = variants();
  const settle = classifyTx(fixture("settle"), GENS);
  assert.equal(settle.state, "done");
  assert.equal(settle.kind, "p");
  assert.equal(settle.id, 1); // promise id from the calldata
  assert.equal(settle.final, true);
  const claim = classifyTx(fixture("claim2"), GENS);
  assert.deepEqual([claim.state, claim.kind, claim.id], ["done", "v", 2]); // id from the return value
  assert.equal(classifyTx(fixture("oldclaim"), GENS).state, "not_ours");
  assert.equal(classifyTx(fixture("fb"), GENS).reason, "contract");
  assert.deepEqual([classifyTx(v.otherMethod, GENS).state, classifyTx(v.otherMethod, GENS).reason], ["not_ours", "method"]);
  const und = classifyTx(v.undetermined, GENS);
  assert.deepEqual([und.state, und.status], ["failed", "UNDETERMINED"]);
  const ce = classifyTx(v.contractError, GENS);
  assert.deepEqual([ce.state, ce.message], ["failed", "deadline is in the past"]);
  assert.equal(classifyTx(v.pending, GENS).state, "pending");
  const acc = classifyTx(v.accepted, GENS);
  assert.deepEqual([acc.state, acc.final], ["done", false]);
  assert.equal(classifyTx(null, GENS).state, "not_found");
  assert.equal(statusName("7"), "FINALIZED");
  assert.equal(OLD.length, 42);
});

// Live on 10 November 2026, x.com/jack/status/20 ended UNDETERMINED after four rounds, then read
// FINALIZED with result MAJORITY_DISAGREE (7) while its last leader's receipt still said SUCCESS
// and returned 1: the id of an unrelated check. Nothing was stored.
test("classifyTx: a transaction no majority accepted failed, even once it reads FINALIZED", () => {
  const lost = (patch) => Object.assign(structuredClone(fixture("post1")), patch);
  for (const [what, tx] of [
    ["result_name", lost({ result_name: "MAJORITY_DISAGREE", result: 7 })],
    ["the number alone", lost({ result_name: undefined, result: 7 })],
    ["genlayer-js's decoded shape", lost({ result_name: undefined, resultName: "MAJORITY_DISAGREE", result: undefined })],
    ["no majority at all", lost({ result_name: "NO_MAJORITY", result: 5 })],
    ["still provisional", lost({ status: "ACCEPTED", result_name: "MAJORITY_DISAGREE" })],
  ]) {
    const c = classifyTx(tx, GENS);
    assert.deepEqual([c.state, c.status, c.id], ["failed", "UNDETERMINED", undefined], what);
    assert.equal(c.message, "The validators did not reach a majority.", what);
  }
  // A majority that agreed is still done, and a round in progress is still pending.
  assert.deepEqual([classifyTx(lost({ result_name: "MAJORITY_AGREE" }), GENS).state, classifyTx(lost({ result_name: "MAJORITY_AGREE" }), GENS).id], ["done", 1]);
  assert.equal(classifyTx(lost({ status: "COMMITTING", result_name: "NO_MAJORITY" }), GENS).state, "pending");
  assert.equal(readTx(lost({ result_name: undefined, result: "7" })).result_name, "MAJORITY_DISAGREE");
});

test("RPC client: decodes a view's UserError, maps unknown hashes to null, never echoes contract state", async () => {
  const studio = fakeStudio({ txs: [fixture("settle")] });
  const logs = [];
  const chain = makeChain({ rpcUrl: studio.rpcUrl, fetchFn: studio.fetch, log: (l) => logs.push(l), limiter: null });
  assert.deepEqual(await chain.genCall(V1, "stats"), { checks: 2, promises: 1 });
  const p = await chain.genCall(V1, "get_promise", [1]);
  assert.equal(p.status, "KEPT");
  await assert.rejects(chain.genCall(V1, "get_check", [99]), (e) => {
    assert.equal(e.kind, "contract");
    assert.equal(e.message, "no such check");
    assert.ok(isMissing(e));
    assert.ok(!/never echo/.test(JSON.stringify(e) + e.message));
    return true;
  });
  assert.equal(await chain.getTx("0x" + "ab".repeat(32)), null);
  assert.equal(await chain.getTxStatus("0x" + "ab".repeat(32)), null);
  assert.equal(await chain.getTxStatus(HASH.settle), "FINALIZED");
  assert.equal(logs.filter((l) => l.includes('"gen_call"')).length, 3);
  const dead = makeChain({ rpcUrl: studio.rpcUrl, fetchFn: async () => { throw new TypeError("fetch failed"); }, limiter: null, log: () => {} });
  await assert.rejects(dead.genCall(V1, "stats"), (e) => e.kind === "network" && !isMissing(e));
});

test("read limiter refuses reads past the per-minute budget", async () => {
  const studio = fakeStudio();
  const chain = makeChain({ rpcUrl: studio.rpcUrl, fetchFn: studio.fetch, limiter: makeLimiter(2), log: () => {} });
  await chain.genCall(V1, "stats");
  await chain.genCall(V1, "stats");
  await assert.rejects(chain.genCall(V1, "stats"), (e) => e.kind === "budget");
  assert.equal(studio.calls.gen_call, 2);
});

test("queue helper: place in line from two explorer totals, '+' in dates encoded", async () => {
  const seen = [];
  const pendingTimes = ["2026-11-09T10:00:00+00:00", "2026-11-09T10:01:00+00:00", "2026-11-09T10:02:00+00:00", "2026-11-09T10:03:00+00:00"];
  const fetchFn = async (url) => {
    seen.push(url);
    const q = new URL(url).searchParams;
    if (q.get("status") !== "PENDING") return Response.json({ transactions: [], pagination: { total: 0 } }); // invalid status: empty
    const from = q.get("from_date");
    const total = from ? pendingTimes.filter((t) => Date.parse(t) >= Date.parse(from)).length : pendingTimes.length;
    return Response.json({ transactions: [], pagination: { page: 1, limit: 1, total } });
  };
  const chain = makeChain({ rpcUrl: "https://studio.test/api", fetchFn, limiter: null, log: () => {} });
  const mine = await queuePosition(chain, { address: V1, created_at: pendingTimes[2], status: "PENDING" });
  assert.deepEqual(mine, { position: 3, pending: 4 });
  assert.ok(seen.some((u) => u.includes("from_date=2026-11-09T10%3A02%3A00%2B00%3A00")), "the + must be sent as %2B");
  assert.ok(seen.every((u) => u.includes("status=PENDING") && u.includes("limit=1")));
  assert.deepEqual(await queuePosition(chain, { address: V1, created_at: pendingTimes[0], status: "PROPOSING" }), { position: 0, pending: 4 });
});

test("explorer retries on 503 Explorer busy", async () => {
  let n = 0;
  const fetchFn = async () => (++n < 2 ? new Response("Explorer busy", { status: 503 }) : Response.json({ transactions: [{ hash: "0x1" }], pagination: { total: 1 } }));
  const chain = makeChain({ rpcUrl: "https://studio.test/api", fetchFn, limiter: null, log: () => {} });
  const r = await chain.explorerTransactions({ address: V1, limit: 1 });
  assert.equal(r.pagination.total, 1);
  assert.equal(n, 2);
});

// R-01: GenVM v0.3 can hand a refusal on as UserError('<code>: <sentence>').
test("a refusal wrapped as UserError('...') reaches the site as <code>: <sentence>", () => {
  const b64 = (kind, text) => Buffer.from(Uint8Array.from([kind, ...new TextEncoder().encode(text)])).toString("base64");
  const plain = "promise_limit: You have 5 open promises: settle one before making another.";
  assert.deepEqual(decodeResult(b64(1, `UserError('${plain}')`)), { code: "rollback", message: plain });
  assert.deepEqual(decodeResult(b64(1, `UserError(message="${plain}")`)), { code: "rollback", message: plain });
  assert.deepEqual(decodeResult(b64(1, plain)), { code: "rollback", message: plain });
  assert.deepEqual(decodeResult(b64(2, "UserError('x')")), { code: "contract_error", message: "x" });
});
