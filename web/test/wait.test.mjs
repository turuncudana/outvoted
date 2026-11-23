// BN-14 (2) to (4): the wait screen's stages and the polling rhythm (one timer, status every
// 3 s, the full transaction only on a change or every 6 s while COMMITTING).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stageOf, watchTx, STAGES } from "../src/wait.js";
import { AppError } from "../src/errors.js";
import { msg } from "../src/copy.js";

const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.raw.json`, import.meta.url), "utf8")).result;

test("stages follow the status, with the place in line and the validators done", () => {
  assert.deepEqual(stageOf({ status: "PENDING" }).key, "line");
  const line = stageOf({ status: "PENDING", queue: { position: 3, pending: 5 } });
  assert.equal(line.key, "line_n");
  assert.equal(msg(`stage.${line.key}`, line.vars), "#3 in line, about 3 to 9 minutes");
  assert.equal(stageOf({ status: "PROPOSING" }).key, "propose");
  const stuck = load("stuck");
  stuck.consensus_history.current_monitoring["COMMITTING.VALIDATOR_1.RUN_END"] = 1;
  const commit = stageOf({ status: "COMMITTING", tx: stuck });
  assert.equal(commit.index, 2);
  assert.equal(msg(`stage.${commit.key}`, commit.vars), "1 of 5 validators done, votes sealed");
  assert.equal(stageOf({ status: "COMMITTING" }).key, "commit");
  assert.equal(stageOf({ status: "REVEALING" }).key, "reveal");
  assert.equal(stageOf({ status: "ACCEPTED" }).key, "accepted");
  assert.equal(stageOf({ status: "FINALIZED" }).index, STAGES.length - 1);
  assert.equal(stageOf({ status: "PROPOSING", tx: load("settle") }).rotated, true);
  assert.equal(stageOf({ status: "PROPOSING", tx: load("claim2") }).rotated, false);
});

// A fake clock: watchTx's single interval is driven by hand.
function harness(statuses, { notFoundFirst = 0 } = {}) {
  let tickFn = null;
  const calls = [];
  let i = 0;
  let nf = notFoundFirst;
  const rpc = async (url, method) => {
    calls.push(method);
    if (method === "gen_getTransactionStatus") {
      if (nf > 0) {
        nf--;
        throw new AppError("rpc", "Transaction 0xabc not found", { rpcCode: -32001 });
      }
      return statuses[Math.min(i++, statuses.length - 1)];
    }
    return { status: statuses[Math.min(i - 1, statuses.length - 1)], consensus_history: { current_monitoring: {} }, num_of_initial_validators: 5 };
  };
  const timers = { set: (f) => ((tickFn = f), 1), clear: () => (tickFn = null) };
  const flush = () => new Promise((r) => setImmediate(r));
  const tick = async (n = 1) => {
    for (let k = 0; k < n && tickFn; k++) {
      tickFn();
      await flush();
      await flush();
    }
  };
  return { rpc, timers, calls, tick };
}

test("watchTx polls every 3 s, fetches the transaction on changes and every 6 s while COMMITTING, and stops when done", async () => {
  const seq = ["PENDING", "PENDING", "PROPOSING", "COMMITTING", "COMMITTING", "COMMITTING", "COMMITTING", "ACCEPTED"];
  const h = harness(seq);
  const updates = [];
  let done = null;
  let queued = 0;
  let ticks = 0;
  const w = watchTx("0xabc", {
    rpcUrl: "u", rpc: h.rpc, timers: h.timers,
    queue: async () => (++queued, { position: 2, pending: 4 }),
    onTick: () => ticks++,
    onUpdate: (u) => updates.push(u.status),
    onDone: (d) => (done = d),
  });
  await h.tick(60);
  assert.ok(done, "onDone was called");
  assert.equal(done.status, "ACCEPTED");
  assert.deepEqual(updates, seq);
  const statusCalls = h.calls.filter((m) => m === "gen_getTransactionStatus").length;
  const txCalls = h.calls.filter((m) => m === "eth_getTransactionByHash").length;
  assert.equal(statusCalls, seq.length);
  // PENDING (first), PROPOSING, COMMITTING (change), one more during COMMITTING after 6 s, ACCEPTED.
  assert.ok(txCalls >= 4 && txCalls <= 6, `tx fetched ${txCalls} times`);
  assert.ok(queued >= 1, "the place in line was asked for while PENDING");
  assert.equal(ticks, 1 + (seq.length - 1) * 3, "one timer, a poll every third second");
  w.stop();
});

test("a hash Studio does not know yet is reported, not treated as a failure", async () => {
  const h = harness(["PENDING", "ACCEPTED"], { notFoundFirst: 2 });
  const notFound = [];
  let done = null;
  watchTx("0xabc", { rpcUrl: "u", rpc: h.rpc, timers: h.timers, onUpdate: (u) => u.notFound && notFound.push(u.notFound), onDone: (d) => (done = d) });
  await h.tick(30);
  assert.deepEqual(notFound, [1, 2]);
  assert.equal(done.status, "ACCEPTED");
});

test("other polling errors go to onError and polling continues", async () => {
  let fail = 1;
  const h = harness(["FINALIZED"]);
  const rpc = async (...a) => {
    if (fail-- > 0) throw new AppError("network", "", { retryable: true });
    return h.rpc(...a);
  };
  const errors = [];
  let done = null;
  watchTx("0xabc", { rpcUrl: "u", rpc, timers: h.timers, onError: (e) => errors.push(e.code), onDone: (d) => (done = d) });
  await h.tick(10);
  assert.deepEqual(errors, ["network"]);
  assert.equal(done.status, "FINALIZED");
});
