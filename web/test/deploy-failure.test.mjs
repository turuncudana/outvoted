// web/scripts/deploy.mjs when a deploy does not succeed. A deploy can stop in more ways than "the
// transaction was decided without success": the SDK refuses before sending ("would revert"), an RPC
// call fails, the EVM transaction reverts, the receipt carries no NewTransaction event, or the wait
// for a decision times out. Before 2 December 2026 only the first way printed how to finish the
// pair; every other one ended in a stack trace, with no word on whether anything was sent, and a
// blind second run could deploy a second checks contract. Nothing here talks to a network: the
// deploy itself is a function the test supplies.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { deployParts, finishCommand, makeRecord, recordVerdict, watchBroadcast } from "../scripts/deploy.mjs";
import { evmOutcome } from "../scripts/net.mjs";
import { networkOf } from "../shared/networks.js";

const dir = mkdtempSync(join(tmpdir(), "outvoted-deploy-failure-"));
after(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const A_CHECKS = "0x51F09F54aCc40Be4776Eeb2c93b5001757459ad2";
const A_PROMISES = "0x8DA927F27DB06371C078b4ABa32DCB33cA3e437a";
const TX = "0x" + "7a".repeat(32);
const EVM = "0x" + "e1".repeat(32);
const profile = networkOf("bradbury");
const OPTS = { network: "bradbury", gen: "b5", startId: 400001, writeConfig: true, profile };
const FINISH = "node scripts/deploy.mjs --network bradbury --gen b5 --start-id 400001";

// One run of deployParts over a pair. `how` maps a part to what its deploy does.
async function runPair(how, { nonces = [26, 27, 27, 27], look, given = {} } = {}) {
  const record = makeRecord(join(dir, `record-${++n}.jsonl`));
  const parts = [
    { part: "checks", file: "contracts/build/checks.py", code: "x", bytes: 37404, address: given.checks || "" },
    { part: "promises", file: "contracts/build/promises.py", code: "y", bytes: 23403, address: given.promises || "" },
  ];
  const out = [], err = [];
  const queue = [...nonces];
  const result = await deployParts({
    parts, toDeploy: parts.filter((p) => !p.address), pair: true, opts: OPTS, record,
    nonce: async () => (queue.length > 1 ? queue.shift() : queue[0]),
    look: look || (async () => ({ state: "pending" })),
    deploy: (p, sent, hooks) => how[p.part](sent, hooks),
    out: (...a) => out.push(a.join(" ")), err: (...a) => err.push(a.join(" ")),
  });
  return { result, parts, out: out.join("\n"), err: err.join("\n"), events: record.read(), record };
}
const ok = (address) => async (sent, hooks) => {
  sent.attempted = true;
  sent.evm = EVM;
  hooks.onBroadcast(EVM);
  hooks.onTx(TX);
  return address;
};

test("both halves deploy: addresses in place, every step in the record", async () => {
  const r = await runPair({ checks: ok(A_CHECKS), promises: ok(A_PROMISES) });
  assert.deepEqual(r.result, { ok: true });
  assert.deepEqual(r.parts.map((p) => p.address), [A_CHECKS, A_PROMISES]);
  assert.equal(r.err, "");
  assert.match(r.out, /^Deployer nonce: 26$/m);
  assert.ok(r.out.includes(`Broadcast: EVM transaction ${EVM}`));
  assert.ok(r.out.includes(`Contract (checks): ${A_CHECKS}`) && r.out.includes(`Contract (promises): ${A_PROMISES}`));
  assert.deepEqual(r.events.map((e) => `${e.part}:${e.event}`), [
    "checks:start", "checks:broadcast", "checks:tx", "checks:deployed", "promises:start", "promises:broadcast", "promises:tx", "promises:deployed",
  ]);
  assert.deepEqual([r.events[0].nonce, r.events[0].start_id, r.events[0].bytes, r.events[3].address], [26, 400001, 37404, A_CHECKS]);
  assert.ok(r.events.every((e) => !Number.isNaN(Date.parse(e.at))));
});

test("the promises half THROWS before anything is sent (the SDK's 'would revert'): the finish command is printed, with the checks address", async () => {
  const r = await runPair({
    checks: ok(A_CHECKS),
    promises: async () => { throw new Error("Transaction would revert: TooFewValidatorsForAdmission (execution reverted)"); },
  });
  assert.deepEqual(r.result, { ok: false, state: "no" });
  assert.match(r.err, /^Deploy of the promises contract stopped: Transaction would revert: TooFewValidatorsForAdmission/m);
  assert.match(r.err, /^Nothing was sent: the deployer's nonce is still 27\.$/m);
  assert.match(r.err, /^web\/config\.js was not written\.$/m);
  assert.ok(r.err.includes(`It is safe to run again. To finish this pair without deploying the first half again: ${FINISH} --checks ${A_CHECKS}`), r.err);
  assert.ok(r.err.includes(`Record of this run: ${r.record.file}`));
  // The record holds the first half's address and how the second ended.
  assert.equal(r.events.find((e) => e.event === "deployed").address, A_CHECKS);
  const failed = r.events.at(-1);
  assert.deepEqual([failed.event, failed.part, failed.sent], ["failed", "promises", "no"]);
  // A second run may deploy promises again, and may not deploy checks again.
  assert.equal(recordVerdict(r.events, "promises", { startId: 400001, nonce: 27 }), "");
  assert.match(recordVerdict(r.events, "checks", { startId: 400001, nonce: 27, finish: (k) => finishCommand(OPTS, k) }), new RegExp(`already deployed at ${A_CHECKS}.*${FINISH} --checks ${A_CHECKS}`));
});

test("decided without success (the one case that was handled before): still the finish command, and safe to run again", async () => {
  const r = await runPair({
    checks: ok(A_CHECKS),
    promises: async (sent, hooks) => { hooks.onTx(TX); return ""; },
  });
  assert.deepEqual(r.result, { ok: false, state: "decided" });
  assert.ok(r.err.includes(`Its transaction ${TX} is decided and made no contract.`));
  assert.ok(r.err.includes(`To finish this pair without deploying the first half again: ${FINISH} --checks ${A_CHECKS}`));
  assert.equal(recordVerdict(r.events, "promises", { startId: 400001, nonce: 28 }), "");
});

test("the wait for a decision times out after 'Tx:' was printed: the transaction is named and a second deploy is held back", async () => {
  const r = await runPair({
    checks: ok(A_CHECKS),
    promises: async (sent, hooks) => {
      sent.attempted = true;
      sent.evm = EVM;
      hooks.onBroadcast(EVM);
      hooks.onTx(TX);
      throw new Error("Timed out waiting for transaction");
    },
  });
  assert.deepEqual(r.result, { ok: false, state: "open" });
  assert.ok(r.err.includes(`Its transaction WAS sent: ${TX}. This run does not know how it ended.`), r.err);
  assert.ok(r.err.includes(`Do NOT run the deploy again yet: a second run could deploy the promises contract twice. First look: node scripts/tx.mjs ${TX} --network bradbury`));
  assert.ok(r.err.includes(`Finish with: ${FINISH} --checks ${A_CHECKS} --promises <that address>`));
  assert.ok(r.err.includes(`it is safe to run: ${FINISH} --checks ${A_CHECKS} --ignore-record`));
  const why = recordVerdict(r.events, "promises", { startId: 400001, nonce: 28 });
  assert.match(why, new RegExp(`sent transaction ${TX}, and its outcome was not known`));
  assert.match(why, /pass its address with --promises/);
});

test("the FIRST half throws after the broadcast and before the SDK returns an id: the EVM hash is printed, looked up, and a blind rerun is refused", async () => {
  // genlayer-js sends the raw transaction, then waits for its receipt and reads the id from it.
  // An error in between used to leave nothing on the console: not even "Tx:".
  const broadcastThenThrow = (message) => async (sent, hooks) => {
    sent.attempted = true;
    sent.evm = EVM;
    hooks.onBroadcast(EVM);
    throw new Error(message);
  };
  const never = async () => { throw new Error("promises must not be tried"); };

  // The chain shows it was mined and names the GenLayer transaction.
  const mined = await runPair({ checks: broadcastThenThrow("HTTP request failed. fetch failed"), promises: never }, { look: async (h) => (assert.equal(h, EVM), { state: "mined", txId: TX }) });
  assert.deepEqual(mined.result, { ok: false, state: "open" });
  assert.ok(mined.out.includes(`Broadcast: EVM transaction ${EVM}`));
  assert.ok(mined.err.includes(`A transaction WAS sent (EVM ${EVM}); its GenLayer transaction is ${TX}.`), mined.err);
  assert.ok(mined.err.includes(`First look: node scripts/tx.mjs ${TX} --network bradbury`));
  assert.ok(mined.err.includes(`Finish with: ${FINISH} --checks <that address>`));
  assert.match(recordVerdict(mined.events, "checks", { startId: 400001, nonce: 27 }), new RegExp(`sent transaction ${TX}`));
  assert.equal(mined.events.filter((e) => e.part === "promises").length, 0, "the second half is not started");

  // The chain has no receipt yet: the EVM hash is what to follow.
  const pending = await runPair({ checks: broadcastThenThrow("Timed out while waiting for transaction receipt"), promises: never });
  assert.equal(pending.result.state, "open");
  assert.ok(pending.err.includes(`A transaction WAS broadcast (EVM ${EVM}) and the chain has not shown its receipt yet.`));
  assert.ok(pending.err.includes(`First look: node scripts/tx.mjs --evm ${EVM} --network bradbury`));
  assert.match(recordVerdict(pending.events, "checks", { startId: 400001, nonce: 27 }), new RegExp(`sent EVM transaction ${EVM}.*node scripts/tx\\.mjs --evm ${EVM}`));

  // It reverted on the chain, or the consensus contract took no transaction: nothing exists, run again.
  for (const [seen, said] of [[{ state: "reverted" }, /was mined and reverted: nothing was deployed/], [{ state: "mined", txId: "" }, /started no GenLayer transaction for it: nothing was deployed/]]) {
    const r = await runPair({ checks: broadcastThenThrow("Transaction reverted: EVM tx"), promises: never }, { look: async () => seen });
    assert.deepEqual(r.result, { ok: false, state: "no" });
    assert.match(r.err, said);
    assert.ok(r.err.includes(`It is safe to run again: ${FINISH}`), r.err);
    assert.equal(recordVerdict(r.events, "checks", { startId: 400001, nonce: 27 }), "");
  }

  // The request left and no answer came back, or only the nonce shows that something was sent.
  const lost = await runPair({ checks: async (sent) => { sent.attempted = true; throw new Error("fetch failed"); }, promises: never }, { nonces: [26, 26] });
  assert.equal(lost.result.state, "open");
  assert.match(lost.err, /A transaction MAY have been broadcast: it was handed to the RPC and no hash came back \(nonce before 26, now 26\)/);
  assert.ok(lost.err.includes("https://scan.testnet-chain.genlayer.com"), "where to find the deployer's latest transaction");
  const moved = await runPair({ checks: async () => { throw new Error("socket hang up"); }, promises: never }, { nonces: [26, 27] });
  assert.equal(moved.result.state, "open");
  assert.match(moved.err, /A transaction MAY have been broadcast: the deployer's nonce moved \(nonce before 26, now 27\)/);
  assert.match(recordVerdict(moved.events, "checks", { startId: 400001, nonce: 27 }), /a transaction whose hash was not recorded/);
});

test("recordVerdict: what a later run may deploy again", () => {
  const at = "2026-12-02T14:00:00.000Z";
  const start = { at, event: "start", part: "checks", start_id: 400001, nonce: 26 };
  assert.equal(recordVerdict([], "checks", { startId: 400001 }), "", "no record");
  // The process was killed after the broadcast: no closing line, and still refused.
  assert.match(recordVerdict([start, { at, event: "broadcast", part: "checks", evm: EVM }], "checks", { startId: 400001, nonce: 27 }), /EVM transaction/);
  // Killed before anything left: the nonce did not move.
  assert.equal(recordVerdict([start], "checks", { startId: 400001, nonce: 26 }), "");
  assert.match(recordVerdict([start], "checks", { startId: 400001, nonce: 27 }), /hash was not recorded/);
  // Only the last attempt counts, and only for the same first id.
  const again = [start, { at, event: "broadcast", part: "checks", evm: EVM }, { ...start, nonce: 27 }, { at, event: "failed", part: "checks", sent: "no" }];
  assert.equal(recordVerdict(again, "checks", { startId: 400001, nonce: 27 }), "");
  assert.equal(recordVerdict([start, { at, event: "deployed", part: "checks", address: A_CHECKS }], "checks", { startId: 500001 }), "", "another first id is another deployment");
  assert.equal(recordVerdict([start, { at, event: "deployed", part: "checks", address: A_CHECKS }], "promises", { startId: 400001 }), "");
  // --no-config (a benchmark contract) repeats without a generation name.
  assert.equal(finishCommand({ network: "bradbury", gen: "b4", startId: 900001, writeConfig: false }), "node scripts/deploy.mjs --network bradbury --no-config --start-id 900001");
  assert.equal(finishCommand(OPTS, { promises: A_PROMISES, checks: A_CHECKS }), `${FINISH} --checks ${A_CHECKS} --promises ${A_PROMISES}`);
});

test("makeRecord: appends JSON lines, reads past a damaged line, and a record that cannot be written does not stop the deploy", () => {
  const file = join(dir, "deep", "er", "record.jsonl");
  const record = makeRecord(file);
  assert.deepEqual(record.read(), []);
  record.add({ event: "start", part: "checks", nonce: 26 });
  writeFileSync(file, readFileSync(file, "utf8") + "not json\n");
  record.add({ event: "deployed", part: "checks", address: A_CHECKS });
  assert.deepEqual(record.read().map((e) => e.event), ["start", "deployed"]);
  assert.doesNotMatch(readFileSync(file, "utf8"), /key/i, "the record names no key");
  const warned = [];
  const blocked = makeRecord(join(file, "under-a-file.jsonl"), { warn: (m) => warned.push(m) });
  blocked.add({ event: "start" });
  blocked.add({ event: "deployed" });
  assert.equal(warned.length, 1);
  assert.match(warned[0], /could not write the record .* keep this console output/);
});

test("watchBroadcast: sees the raw transaction leave and the hash come back, passes everything else through, and removes itself", async () => {
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push(body.method);
    if (body.method === "eth_sendRawTransaction") return Response.json(body.params[0] === "0xbad" ? { jsonrpc: "2.0", id: 1, error: { code: -32000, message: "nonce too low" } } : { jsonrpc: "2.0", id: 1, result: EVM });
    return Response.json({ jsonrpc: "2.0", id: 1, result: "0x1a" });
  };
  try {
    const sent = { attempted: false, evm: "", tx: "" };
    const hashes = [];
    const unwatch = watchBroadcast(sent, (h) => hashes.push(h));
    const post = (method, params = []) => globalThis.fetch("https://rpc.example", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }).then((r) => r.json());
    assert.equal((await post("eth_getTransactionCount")).result, "0x1a");
    assert.deepEqual(sent, { attempted: false, evm: "", tx: "" });
    // Refused by the RPC: it was handed over, and no hash exists.
    assert.equal((await post("eth_sendRawTransaction", ["0xbad"])).error.message, "nonce too low");
    assert.deepEqual([sent.attempted, sent.evm, hashes.length], [true, "", 0]);
    // Accepted: the caller still reads the same answer.
    assert.equal((await post("eth_sendRawTransaction", ["0x02"])).result, EVM);
    assert.deepEqual([sent.evm, hashes], [EVM, [EVM]]);
    unwatch();
    const later = { attempted: false, evm: "", tx: "" };
    await post("eth_sendRawTransaction", ["0x03"]);
    assert.equal(later.attempted, false);
    assert.deepEqual(seen, ["eth_getTransactionCount", "eth_sendRawTransaction", "eth_sendRawTransaction", "eth_sendRawTransaction"]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("evmOutcome: pending, reverted, mined with the GenLayer id, mined without one (recorded Phase 3 receipt shape)", async () => {
  const rpcOf = (receipt) => async (method, params) => {
    assert.equal(method, "eth_getTransactionReceipt");
    assert.deepEqual(params, [EVM]);
    return receipt;
  };
  assert.deepEqual(await evmOutcome(profile, EVM, { rpc: rpcOf(null) }), { state: "pending" });
  assert.deepEqual(await evmOutcome(profile, EVM, { rpc: rpcOf({ status: "0x0", logs: [] }) }), { state: "reverted" });
  // The NewTransaction log of a Phase 3 transaction (topics read from the chain RPC on 2 December
  // 2026): txId, recipient and activator are indexed.
  const { keccak256, toHex } = await import("viem");
  const consensus = "0x0f4f0e05475723790e4a2ed0598370783c300926";
  const log = (topics) => ({ address: consensus, topics, data: "0x", blockNumber: "0x1", transactionHash: EVM, transactionIndex: "0x0", blockHash: EVM, logIndex: "0x0", removed: false });
  const pad = (a) => "0x" + a.slice(2).toLowerCase().padStart(64, "0");
  const newTx = log([keccak256(toHex("NewTransaction(bytes32,address,address)")), TX, pad(A_CHECKS), pad("0x515608817A50071AddB1B5C6Cc9f1e12028F6FFC")]);
  const other = log(["0x392b13f021cc536b61a138f48b126b4cde62c7dfbf30f4afc6472315d9861ce2", "0x" + "44".repeat(32)]);
  assert.deepEqual(await evmOutcome(profile, EVM, { rpc: rpcOf({ status: "0x1", logs: [other, newTx] }) }), { state: "mined", txId: TX });
  assert.deepEqual(await evmOutcome(profile, EVM, { rpc: rpcOf({ status: "0x1", logs: [other] }) }), { state: "mined", txId: "" });
});

test("the script itself: --ignore-record is a flag without a value, and a dry run writes no record", () => {
  const script = fileURLToPath(new URL("../scripts/deploy.mjs", import.meta.url));
  const config = join(dir, "config.js");
  writeFileSync(config, '// Public settings. Written by scripts/deploy.mjs.\nexport const NETWORK = "bradbury";\nexport const GEN = "b4";\nexport const CONTRACT = "' + A_CHECKS + '";\nexport const CONTRACT_PROMISES = "' + A_PROMISES + '";\nexport const FIRST_ID = 300001;\n');
  const recordFile = join(dir, "script-record.jsonl");
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 30000, env: { ...process.env, DEPLOY_CONFIG_FILE: config, DEPLOY_RECORD_FILE: recordFile } });
  const dry = run("--dry-run", "--network", "bradbury", "--gen", "b5", "--start-id", "400001", "--ignore-record");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Dry run: nothing sent\./);
  assert.equal(existsSync(recordFile), false);
  assert.equal(run("--dry-run", "--network", "bradbury", "--gen", "b5", "--ignore-record=yes").status, 2);
  const source = readFileSync(script, "utf8");
  assert.match(source, /research", "deploys"/, "the record lives under research/, which .gitignore keeps out of the repository");
  assert.match(readFileSync(new URL("../../.gitignore", import.meta.url), "utf8"), /^research\/$/m);
});
