// A timeout status is not the end on a node network (web/shared/status.js).
//
// Live on 18 November 2026 (Testnet Bradbury, transaction 0x3717e68d...a44a1e): about 50 seconds
// in, the wait page said "Timed out", yet the transaction was accepted and its check exists. Two
// things were wrong, and both are pinned here:
//   1. Bradbury numbers its statuses differently from a Studio: 13 is LEADER_REVEALING there, a
//      step every good transaction passes, and the Worker read it as LEADER_TIMEOUT.
//   2. A real LEADER_TIMEOUT (12 on Bradbury) is a passing state too: the network picks a new
//      proposer and the status is PROPOSING again.
// The client wait logic, GET /api/tx, POST /api/ingest, the relay row and the cron all follow one
// rule; a timeout that never recovers ends as a failure after the backstop; a Studio is unchanged.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

const m = new Map();
Object.defineProperty(globalThis, "localStorage", {
  value: { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) },
  configurable: true, writable: true,
});

const S = await import("../shared/status.js");
const { watchTx, stageOf } = await import("../src/wait.js");
const { isDone, DONE_STATUSES } = await import("../src/tx.js");
const { apiRpc, ingestOutcome, outcomeOf, finishKey, retryingKey } = await import("../src/views/tx.js");
const { jury } = await import("../worker/jury.js");
const { refreshPending, renderMine } = await import("../src/views/home.js");
const { listPending } = await import("../src/store.js");
const { errorFromIngest, describe } = await import("../src/errors.js");
const { L, UI } = await import("../src/copy.js");
const { classifyTx, fromNodeReceipt, readTx, statusName, makeChain } = await import("../worker/chain.js");
const { resetState, scheduled } = await import("../worker/api.js");
const { ingest: ingestDirect } = await import("../worker/mirror.js");
const { fixture, world, makeCtx, CONFIG, V1 } = await import("./worker-shim.test.mjs");
const H = await import("./fixtures/relay-helpers.mjs");

beforeEach(() => resetState());

const MIN = 60 * 1000;
const asApi = async (res) => {
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  return { ok: res.ok, status: res.status, data, retryAfter: Number(res.headers.get("retry-after")) || 0 };
};
// One request to the Worker with nothing answered from the edge cache or a per-isolate memo.
const fresh = async (w, path, opts) => {
  w.cache.map.clear();
  resetState();
  return H.call(w, path, opts);
};
const apiTx = async (w, hash) => (await fresh(w, `/api/tx?hash=${hash}`)).json();
const ingest = async (w, hash) => {
  const res = await fresh(w, "/api/ingest", { method: "POST", body: { hash } });
  return { status: res.status, body: await res.json() };
};
const txRow = (w, hash) => w.db.all("SELECT id, status, error FROM txs WHERE hash = ?", hash)[0];
const relayRow = (w, hash) => w.db.all("SELECT state, error FROM relay WHERE hash = ?", hash)[0];

// The statuses a Bradbury node reports, as it reports them: a word and a number.
const NODE = {
  PENDING: [1, "Pending"], PROPOSING: [2, "Proposing"], COMMITTING: [3, "Committing"], REVEALING: [4, "Revealing"],
  ACCEPTED: [5, "Accepted"], UNDETERMINED: [6, "Undetermined"], FINALIZED: [7, "Finalized"], CANCELED: [8, "Canceled"],
  VALIDATORS_TIMEOUT: [11, "ValidatorsTimeout"], LEADER_TIMEOUT: [12, "LeaderTimeout"], LEADER_REVEALING: [13, "LeaderRevealing"],
};
// Puts a receipt into `name`, with the network's last activity `agoMs` ago.
function setStatus(r, name, { agoMs = 5000, patch = {} } = {}) {
  const [status, statusName] = NODE[name];
  const at = Math.floor((Date.now() - agoMs) / 1000);
  const created = Math.floor(Date.parse(r.createdIso) / 1000);
  const done = status === 5 || status === 7;
  Object.assign(r, {
    status, statusName,
    txExecutionResultName: done ? "FinishedWithReturn" : "Absent",
    result: done ? 1 : 0,
    timestamps: { Created: created, Pending: created, Activated: created + 3, Proposed: 0, Committed: 0, LastVote: at, AppealSubmitted: 0, LeaderRevealed: 0 },
  }, patch);
  return r;
}

// A claim sent through the relay, its receipt on the fake node and its check in the contract (the
// contract holds the check from the start: only an accepted transaction may lead to it).
async function relayedClaim(w, n = 0, { createdAgoMs = 30000 } = {}) {
  const text = `${H.CLAIM_ARGS[0]} ${n}`;
  const sent = await H.post(w, H.claimBody(n), { ip: `203.0.113.${n + 1}` });
  assert.equal(sent.status, 200);
  const hash = sent.body.hash;
  const createdIso = new Date(Math.floor((Date.now() - createdAgoMs) / 1000) * 1000).toISOString();
  const r = H.ourReceipt(H.CHECKS, "check_claim", [text, [], false], { id: hash });
  r.createdIso = createdIso;
  const checks = w.node.contracts[H.CHECKS];
  checks.checks[H.FIRST + n] = H.checkDict(H.FIRST + n, { claim: text, created_at: createdIso });
  checks.claims[text] = H.FIRST + n;
  w.node.byId.set(hash, r);
  return { hash, r, id: H.FIRST + n };
}

// watchTx's single interval, driven by hand.
function clockwork() {
  let tickFn = null;
  const timers = { set: (f) => ((tickFn = f), 1), clear: () => (tickFn = null) };
  const flush = () => new Promise((r) => setImmediate(r));
  const tick = async (n = 1) => {
    for (let k = 0; k < n && tickFn; k++) {
      tickFn();
      await flush();
      await flush();
    }
  };
  return { timers, tick, running: () => !!tickFn };
}

// ------------------------------------------------------------------ the shared rule

test("status numbers: 13 is LEADER_TIMEOUT on a Studio and LEADER_REVEALING on a node; a node's own word wins", () => {
  assert.equal(S.statusName(13), "LEADER_TIMEOUT");
  assert.equal(S.statusName(12), "VALIDATORS_TIMEOUT");
  assert.equal(S.statusName(11), "READY_TO_FINALIZE");
  assert.equal(S.statusName(13, { node: true }), "LEADER_REVEALING");
  assert.equal(S.statusName(12, { node: true }), "LEADER_TIMEOUT");
  assert.equal(S.statusName(11, { node: true }), "VALIDATORS_TIMEOUT");
  for (const n of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) assert.equal(S.statusName(n, { node: true }), S.statusName(n), `status ${n} is the same on both`);
  assert.equal(S.nodeStatusName("LeaderRevealing", 13), "LEADER_REVEALING");
  assert.equal(S.nodeStatusName("LeaderTimeout", 12), "LEADER_TIMEOUT");
  assert.equal(S.nodeStatusName("AppealCommitting", 10), "APPEAL_COMMITTING");
  assert.equal(S.nodeStatusName("Finalized", 7), "FINALIZED");
  assert.equal(S.nodeStatusName(undefined, 13), "LEADER_REVEALING", "without a word, the node numbering");
  assert.equal(S.nodeStatusName("SomethingNew", 14), "SOMETHING_NEW", "a status added later keeps its own name and is not final");
  assert.equal(S.isDoneStatus("SOMETHING_NEW", { node: true }), false);
  // The Worker's statusName(value, node) is the same table.
  assert.equal(statusName(13), "LEADER_TIMEOUT");
  assert.equal(statusName(13, true), "LEADER_REVEALING");
  // A node's result numbers (seen live: 1 accepted, 2 and 5 undetermined, 0 no proposer delivered).
  assert.deepEqual(S.NODE_RESULT_NAMES.slice(0, 3), ["IDLE", "MAJORITY_AGREE", "MAJORITY_DISAGREE"]);
  assert.equal(S.NODE_RESULT_NAMES[5], "NO_MAJORITY");
});

test("the rule: a timeout ends a Studio transaction at once and a node transaction only after the backstop", () => {
  assert.equal(S.TIMEOUT_BACKSTOP_MS, 6 * MIN);
  for (const s of ["LEADER_TIMEOUT", "VALIDATORS_TIMEOUT"]) {
    assert.equal(S.isDoneStatus(s), true, `${s} on a Studio`);
    assert.equal(S.isFailedStatus(s, { node: false, stalledMs: 0 }), true);
    assert.equal(S.isDoneStatus(s, { node: true }), false, `${s} on a node, nothing known about its age`);
    assert.equal(S.isDoneStatus(s, { node: true, stalledMs: 6 * MIN - 1 }), false);
    assert.equal(S.isRetrying(s, { node: true, stalledMs: 6 * MIN - 1 }), true);
    assert.equal(S.isDoneStatus(s, { node: true, stalledMs: 6 * MIN }), true);
    assert.equal(S.isFailedStatus(s, { node: true, stalledMs: 6 * MIN }), true);
    assert.equal(S.isRetrying(s, { node: true, stalledMs: 6 * MIN }), false);
    assert.equal(S.isRetrying(s), false, "never on a Studio");
  }
  for (const node of [false, true]) {
    for (const s of ["ACCEPTED", "FINALIZED", "UNDETERMINED", "CANCELED"]) assert.equal(S.isDoneStatus(s, { node }), true, s);
    for (const s of ["PENDING", "PROPOSING", "COMMITTING", "LEADER_REVEALING", "REVEALING", ""]) assert.equal(S.isDoneStatus(s, { node }), false, s);
    for (const s of ["UNDETERMINED", "CANCELED"]) assert.equal(S.isFailedStatus(s, { node }), true, s);
    for (const s of ["ACCEPTED", "FINALIZED", "PROPOSING", "LEADER_REVEALING"]) assert.equal(S.isFailedStatus(s, { node }), false, s);
  }
  // The site's isDone is this rule; without options it is the Studio's, as before.
  for (const s of DONE_STATUSES) assert.equal(isDone(s), true, s);
  assert.equal(isDone("LEADER_TIMEOUT", { node: true }), false);
  assert.equal(isDone("LEADER_TIMEOUT", { node: true, stalledMs: 7 * MIN }), true);
  // How long the network has left a transaction untouched: now minus its newest timestamp.
  const now = 1795008000000;
  assert.equal(S.nodeStalledMs({ timestamps: { Created: 1795007000, Activated: 1795007900, LastVote: 1795007940, Proposed: 0 } }, now), 60000);
  assert.equal(S.nodeStalledMs({ timestamps: {} }, now), null);
  assert.equal(S.nodeStalledMs(null, now), null);
  assert.deepEqual(S.statusAnswer("Proposing"), { status: "PROPOSING", stalledMs: null });
  assert.deepEqual(S.statusAnswer({ status: "LEADER_TIMEOUT", stalled_ms: 4000 }), { status: "LEADER_TIMEOUT", stalledMs: 4000 });
});

// ------------------------------------------------------------------ the client wait logic

test("wait logic on a node network: PROPOSING, LEADER_TIMEOUT, PROPOSING, COMMITTING, ACCEPTED ends once, on ACCEPTED", async () => {
  const seq = [
    { status: "PROPOSING" }, { status: "LEADER_TIMEOUT", stalled_ms: 4000 }, { status: "PROPOSING" }, { status: "COMMITTING" },
    { status: "LEADER_REVEALING" }, { status: "ACCEPTED" },
  ];
  let i = 0;
  const fetchTx = async (hash) => ({ ok: true, status: 200, data: { hash, ...seq[Math.min(i++, seq.length - 1)] } });
  const c = clockwork();
  const updates = [];
  const dones = [];
  watchTx("0xabc", {
    rpcUrl: "u", rpc: apiRpc(fetchTx), node: true, timers: c.timers,
    onUpdate: (u) => updates.push(`${u.status}${u.retrying ? " (retrying)" : ""}`),
    onDone: (d) => dones.push(d),
  });
  await c.tick(40);
  assert.deepEqual(updates, ["PROPOSING", "LEADER_TIMEOUT (retrying)", "PROPOSING", "COMMITTING", "LEADER_REVEALING", "ACCEPTED"]);
  assert.deepEqual(dones, [{ status: "ACCEPTED", tx: null }], "the timeout did not end the wait");
  assert.equal(c.running(), false, "polling stopped on ACCEPTED");

  // What the page shows meanwhile: the proposing stage and a plain sentence, never a failure.
  const retry = stageOf({ status: "LEADER_TIMEOUT", retrying: true });
  assert.deepEqual([retry.key, retry.retrying], ["propose", true]);
  assert.equal(stageOf({ status: "VALIDATORS_TIMEOUT", retrying: true }).retrying, true);
  assert.equal(stageOf({ status: "PROPOSING", retrying: true }).retrying, false, "only a timeout status is a retry");
  assert.equal(stageOf({ status: "LEADER_REVEALING" }).key, "commit", "Bradbury's step between sealed votes and their opening");
  // The sentence promises no new proposer: the last timeout looks like a passing one.
  assert.equal(L("wait.retrying"), "The proposer ran out of time. The network may pick a new one.");
  assert.equal(retryingKey("LEADER_TIMEOUT"), "wait.retrying");
  assert.equal(retryingKey("VALIDATORS_TIMEOUT"), "wait.retrying_validators", "it was not the proposer there");
  assert.equal(L("wait.retrying_validators"), "The validators ran out of time. The network may try again.");
  assert.equal(L("wait.retrying").includes("—"), false);
  assert.ok(Object.hasOwn(UI, "wait.retrying"));
});

test("wait logic on a node network: a timeout that never recovers ends as a failure after the backstop, not before", async () => {
  // By this watcher's own count: the Worker gives no stalled_ms.
  let clock = 1_000_000;
  const c = clockwork();
  const updates = [];
  let done = null;
  watchTx("0xabc", {
    rpcUrl: "u", rpc: async (u, method) => (method === "gen_getTransactionStatus" ? "LEADER_TIMEOUT" : null), node: true, timers: c.timers,
    now: () => clock,
    onUpdate: (u) => updates.push(u.retrying),
    onDone: (d) => (done = d),
  });
  await c.tick(1);
  assert.equal(done, null);
  clock += 6 * MIN - 1000;
  await c.tick(3);
  assert.equal(done, null, "still waiting just under six minutes");
  assert.ok(updates.every((r) => r === true));
  clock += 2000;
  await c.tick(3);
  assert.deepEqual(done, { status: "LEADER_TIMEOUT", tx: null });
  assert.equal(updates.at(-1), false, "no longer a retry");
  assert.equal(c.running(), false);

  // A recovery in between starts the count again.
  clock = 5_000_000;
  const seq = ["LEADER_TIMEOUT", "PROPOSING", "LEADER_TIMEOUT"];
  let i = 0;
  const c2 = clockwork();
  let done2 = null;
  watchTx("0xabc", {
    rpcUrl: "u", rpc: async (u, method) => (method === "gen_getTransactionStatus" ? seq[Math.min(i++, seq.length - 1)] : null), node: true,
    timers: c2.timers, now: () => clock, onDone: (d) => (done2 = d),
  });
  await c2.tick(1);
  clock += 4 * MIN;
  await c2.tick(3); // PROPOSING
  clock += 4 * MIN;
  await c2.tick(3); // LEADER_TIMEOUT again: eight minutes in, but only just a timeout again
  assert.equal(done2, null);
  clock += 6 * MIN;
  await c2.tick(3);
  assert.equal(done2?.status, "LEADER_TIMEOUT");

  // By the Worker's count: a page opened on a transaction the network gave up on long ago.
  const c3 = clockwork();
  let done3 = null;
  const stale = apiRpc(async (hash) => ({ ok: true, status: 200, data: { hash, status: "LEADER_TIMEOUT", stalled_ms: 7 * MIN } }));
  watchTx("0xabc", { rpcUrl: "u", rpc: stale, node: true, timers: c3.timers, onDone: (d) => (done3 = d) });
  await c3.tick(1);
  assert.deepEqual(done3, { status: "LEADER_TIMEOUT", tx: null });
  // The failure screen it leads to.
  const d = describe(errorFromIngest({ error: "failed", status: "LEADER_TIMEOUT", message: S.TIMEOUT_MESSAGE }));
  assert.equal(d.code, "timeout");
  assert.equal(d.title, "Timed out");
});

test("wait logic on a Studio is unchanged: LEADER_TIMEOUT and VALIDATORS_TIMEOUT end the wait at once", async () => {
  for (const end of ["LEADER_TIMEOUT", "VALIDATORS_TIMEOUT"]) {
    const seq = ["PROPOSING", end, "PROPOSING", "ACCEPTED"];
    let i = 0;
    const c = clockwork();
    const updates = [];
    const dones = [];
    const rpc = async (u, method) => (method === "gen_getTransactionStatus" ? seq[Math.min(i++, seq.length - 1)] : { status: end });
    watchTx("0xabc", { rpcUrl: "u", rpc, timers: c.timers, onUpdate: (u) => updates.push([u.status, u.retrying]), onDone: (d) => dones.push(d.status) });
    await c.tick(30);
    assert.deepEqual(updates, [["PROPOSING", false], [end, false]]);
    assert.deepEqual(dones, [end]);
    assert.equal(c.running(), false);
  }
});

test("Your checks on a node network: a timeout reads as running, and a request once marked timed out is opened when it was accepted", async () => {
  const hash = "0x" + "c3".repeat(32);
  localStorage.setItem("verdict.pending", JSON.stringify([{ hash, fn: "check_claim", kind: "v", created: Date.now(), preview: "The Great Wall" }]));
  const none = async () => assert.fail("a passing timeout is not ingested");
  const rpcOf = (answer) => async (u, method) => (method === "gen_getTransactionStatus" ? answer : null);
  // A passing timeout: nothing is marked, the row says it is still being worked on.
  assert.equal(await refreshPending(listPending()[0], { rpc: rpcOf({ status: "LEADER_TIMEOUT", stalled_ms: 3000 }), rpcUrl: "u", ingest: none, node: true }), "LEADER_TIMEOUT");
  assert.equal(listPending()[0].failed, undefined);
  assert.ok(renderMine(listPending(), { [hash]: "LEADER_TIMEOUT" }, L, { node: true }).includes(L("mine.running")));
  assert.ok(renderMine(listPending(), { [hash]: "LEADER_TIMEOUT" }, L).includes(L("mine.failed")), "on a Studio it is over");
  // Given up by the network: the Worker says so, and the row is not recorded.
  const gaveUp = async () => ({ ok: false, status: 422, data: { error: "failed", status: "LEADER_TIMEOUT", message: S.TIMEOUT_MESSAGE } });
  await refreshPending(listPending()[0], { rpc: rpcOf({ status: "LEADER_TIMEOUT", stalled_ms: 7 * MIN }), rpcUrl: "u", ingest: gaveUp, node: true });
  assert.deepEqual([listPending()[0].failed, listPending()[0].code], [true, "timeout"]);
  // Accepted after all (what the old site got wrong): the next look opens the item.
  const found = async () => ({ ok: true, status: 200, data: { kind: "v", id: 200001, status: "FINALIZED", provisional: false } });
  await refreshPending(listPending()[0], { rpc: rpcOf("FINALIZED"), rpcUrl: "u", ingest: found, node: true });
  const e = listPending()[0];
  assert.deepEqual([e.done, e.failed, e.id], [true, false, 200001]);
  assert.ok(renderMine(listPending(), {}, L, { node: true }).includes('href="/v/200001"'));
  localStorage.removeItem("verdict.pending");
});

// ------------------------------------------------------------------ the Worker: /api/tx, classifyTx, ingest, the relay row

test("classifyTx on a node receipt: LEADER_REVEALING and a fresh timeout are pending, a stale timeout failed; results use the node numbering", () => {
  const gens = [{ gen: "b1", address: H.CHECKS, address_p: H.PROMISES, first_id: H.FIRST }];
  const now = Date.now();
  const make = (name, opts) => {
    const r = H.ourReceipt(H.CHECKS, "check_claim", H.CLAIM_ARGS);
    r.createdIso = new Date(now - 30 * MIN).toISOString();
    return fromNodeReceipt(setStatus(r, name, opts));
  };
  // The live bug: code 13 is a normal step, not a timeout.
  assert.equal(readTx(make("LEADER_REVEALING")).status, "LEADER_REVEALING");
  assert.deepEqual([classifyTx(make("LEADER_REVEALING"), gens, { now }).state, classifyTx(make("LEADER_REVEALING"), gens, { now }).retrying], ["pending", undefined]);
  // Even if a node sent only the number.
  assert.equal(readTx(make("LEADER_REVEALING", { patch: { statusName: undefined } })).status, "LEADER_REVEALING");
  assert.equal(readTx(make("LEADER_TIMEOUT", { patch: { statusName: undefined } })).status, "LEADER_TIMEOUT");
  for (const s of ["LEADER_TIMEOUT", "VALIDATORS_TIMEOUT"]) {
    const young = classifyTx(make(s, { agoMs: 20000 }), gens, { now });
    assert.deepEqual([young.state, young.retrying, young.status], ["pending", true, s]);
    assert.equal(classifyTx(make(s, { agoMs: 6 * MIN - 5000 }), gens, { now }).state, "pending");
    const old = classifyTx(make(s, { agoMs: 6 * MIN + 5000 }), gens, { now });
    assert.deepEqual([old.state, old.status, old.message], ["failed", s, S.TIMEOUT_MESSAGE]);
  }
  // No proposer delivered: the network closes it as FINALIZED, result IDLE, no execution (live).
  const closed = classifyTx(make("FINALIZED", { patch: { result: 0, txExecutionResultName: "Absent" } }), gens, { now });
  assert.deepEqual([closed.state, closed.status, closed.message], ["failed", "FINALIZED", S.TIMEOUT_MESSAGE]);
  // Undetermined transactions read FINALIZED with result 2 or 5 and a leader that returned (live).
  for (const result of [2, 5]) {
    const lost = classifyTx(make("FINALIZED", { patch: { result } }), gens, { now });
    assert.deepEqual([lost.state, lost.status], ["failed", "UNDETERMINED"], `result ${result}`);
  }
  assert.equal(classifyTx(make("FINALIZED", { patch: { result: 3 } }), gens, { now }).message, S.TIMEOUT_MESSAGE);
  // Accepted, result 1: found by ingest as before.
  assert.equal(readTx(make("ACCEPTED")).result_name, "MAJORITY_AGREE");
  assert.equal(classifyTx(make("ACCEPTED"), gens, { now }).state, "unresolved");
  assert.equal(classifyTx(make("UNDETERMINED"), gens, { now }).state, "failed");
  assert.equal(classifyTx(make("CANCELED"), gens, { now }).state, "failed");
});

test("the live sequence through the Worker: /api/tx, /api/ingest and the relay row never call a passing status a failure", async () => {
  const w = H.relayWorld();
  const { hash, r, id } = await relayedClaim(w);
  const steps = ["PROPOSING", "LEADER_TIMEOUT", "PROPOSING", "COMMITTING", "LEADER_REVEALING", "REVEALING"];
  for (const name of steps) {
    setStatus(r, name);
    const t = await apiTx(w, hash);
    assert.equal(t.status, name, `/api/tx says ${name}`);
    if (name === "LEADER_TIMEOUT") assert.ok(t.stalled_ms >= 4000 && t.stalled_ms < MIN, `stalled_ms ${t.stalled_ms}`);
    else assert.equal(t.stalled_ms, undefined, name);
    const out = await ingest(w, hash);
    assert.equal(out.status, 202, `/api/ingest waits at ${name}`);
    assert.deepEqual(out.body, name === "LEADER_TIMEOUT" ? { status: name, retrying: true } : { status: name });
    assert.equal(txRow(w, hash), undefined, `nothing recorded at ${name}`);
    assert.deepEqual(relayRow(w, hash), { state: "sent", error: null }, `the relay row at ${name}`);
  }
  assert.equal(w.node.reads.length, 0, "no contract read before acceptance");
  assert.deepEqual(w.db.all("SELECT type FROM events WHERE type IN ('check_error', 'check_no_majority', 'check_accepted')"), []);

  setStatus(r, "ACCEPTED");
  assert.equal((await apiTx(w, hash)).status, "ACCEPTED");
  const out = await ingest(w, hash);
  assert.deepEqual([out.status, out.body.kind, out.body.id, out.body.status], [200, "v", id, "ACCEPTED"]);
  assert.deepEqual(txRow(w, hash), { id, status: "ACCEPTED", error: null });
  assert.equal(w.db.all("SELECT tx_hash FROM items WHERE kind = 'v' AND id = ?", id)[0].tx_hash, hash);
  assert.equal((await H.call(w, `/t/${hash}`)).headers.get("location"), `/v/${id}`);
  // The relayed row stayed sent throughout: it still counts against the caps, and the same request
  // is not sent a second time.
  assert.deepEqual(relayRow(w, hash), { state: "sent", error: null });
  assert.equal((await (await fresh(w, "/api/config")).json()).relay.open, true);
  const again = await H.post(w, H.claimBody(0), { ip: "203.0.113.1" });
  assert.equal(w.relay.sends.length, 1, "no second send for the same request");
  assert.notEqual(again.body.duplicate, false);
  assert.deepEqual(w.db.all("SELECT type FROM events WHERE type IN ('check_error', 'check_no_majority', 'check_accepted')"), [{ type: "check_accepted" }]);
});

test("the wait page's own code against the Worker: the live sequence ends on the item", async () => {
  const w = H.relayWorld();
  const { hash, r, id } = await relayedClaim(w);
  const seq = ["PROPOSING", "LEADER_TIMEOUT", "PROPOSING", "COMMITTING", "LEADER_REVEALING", "ACCEPTED"];
  let i = 0;
  const fetchTx = async (h) => {
    setStatus(r, seq[Math.min(i++, seq.length - 1)]);
    return asApi(await fresh(w, `/api/tx?hash=${h}`));
  };
  const c = clockwork();
  const seen = [];
  let done = null;
  watchTx(hash, { rpcUrl: "u", rpc: apiRpc(fetchTx), node: true, timers: c.timers, onUpdate: (u) => seen.push(u.status), onDone: (d) => (done = d) });
  await c.tick(40);
  assert.deepEqual(seen, seq);
  assert.deepEqual(done, { status: "ACCEPTED", tx: null });
  const out = await ingestOutcome(hash, () => true, {
    ingest: async (h) => asApi(await fresh(w, "/api/ingest", { method: "POST", body: { hash: h } })), wait: async () => {}, tries: 3,
  });
  assert.deepEqual(out, { ref: { kind: "v", id } });
});

test("a timeout that never recovers: a failure after the backstop, on every path; and still mirrored if the network accepts it after all", async () => {
  const w = H.relayWorld();
  const { hash, r, id } = await relayedClaim(w, 0, { createdAgoMs: 20 * MIN });
  // Under the backstop: still waiting.
  await w.db.prepare("UPDATE relay SET created_at = ? WHERE hash = ?").bind(new Date(Date.now() - 20 * MIN).toISOString(), hash).run();
  setStatus(r, "LEADER_TIMEOUT", { agoMs: 5 * MIN });
  assert.equal((await ingest(w, hash)).status, 202);
  // Over it: the Worker calls it, the site would too (stalled_ms), and the failure is recorded.
  setStatus(r, "LEADER_TIMEOUT", { agoMs: 7 * MIN });
  const t = await apiTx(w, hash);
  assert.equal(t.status, "LEADER_TIMEOUT");
  assert.ok(t.stalled_ms >= 7 * MIN);
  assert.equal(S.isDoneStatus(t.status, { node: true, stalledMs: t.stalled_ms }), true);
  const out = await ingest(w, hash);
  assert.deepEqual(out, { status: 422, body: { error: "failed", status: "LEADER_TIMEOUT", message: S.TIMEOUT_MESSAGE, open: true } });
  // The network has not closed it, so the screen does not say that nothing was recorded.
  assert.equal(errorFromIngest(out.body).code, "stalled");
  const shown = describe(errorFromIngest(out.body));
  assert.deepEqual([shown.title, shown.body], ["Not finished", "The network has not finished this request. If it does, this link will open the result."]);
  assert.deepEqual(shown.actions, ["home"]);
  assert.deepEqual(txRow(w, hash), { id: null, status: "LEADER_TIMEOUT", error: S.TIMEOUT_MESSAGE });
  assert.deepEqual(relayRow(w, hash).state, "sent", "the fee was paid: the row keeps its slot");
  assert.equal(w.node.reads.length, 0);
  assert.equal((await H.call(w, `/t/${hash}`)).headers.get("location"), null);

  // The cron keeps such a row in line (at the back): nothing to mirror yet.
  resetState();
  assert.equal((await scheduled(w.env, w.deps, makeCtx())).relayed, 0);
  assert.match(relayRow(w, hash).error, /^backfill: \S+ failed$/);
  assert.equal(relayRow(w, hash).state, "sent");

  // The network accepts it after all: the stored failure is looked at again and the item mirrored.
  setStatus(r, "FINALIZED");
  resetState();
  const report = await scheduled(w.env, w.deps, makeCtx());
  assert.equal(report.relayed, 1, "the cron finds it without a visitor");
  assert.deepEqual(txRow(w, hash), { id, status: "FINALIZED", error: null });
  assert.equal((await H.call(w, `/t/${hash}`)).headers.get("location"), `/v/${id}`);
  resetState();
  assert.equal((await scheduled(w.env, w.deps, makeCtx())).relayed, 0, "done: the row left the line");
});

test("the visitor who saw the failure screen: opening /t/<hash> again after acceptance shows the result", async () => {
  const w = H.relayWorld();
  const { hash, r, id } = await relayedClaim(w);
  // What the old Worker stored on 18 November 2026 when it took status 13 for a timeout.
  await w.db.prepare("INSERT INTO txs (hash, gen, kind, method, status, error, created_at, checked_at) VALUES (?, 'b1', 'v', 'check_claim', 'LEADER_TIMEOUT', ?, ?, ?)")
    .bind(hash, S.TIMEOUT_MESSAGE, r.createdIso, new Date().toISOString()).run();
  setStatus(r, "FINALIZED");
  // The link is not a redirect yet, so the page loads and runs the wait code again.
  const page = await H.call(w, `/t/${hash}`);
  assert.deepEqual([page.status, page.headers.get("location")], [200, null]);
  const c = clockwork();
  let done = null;
  watchTx(hash, { rpcUrl: "u", rpc: apiRpc(async (h) => asApi(await fresh(w, `/api/tx?hash=${h}`))), node: true, timers: c.timers, onDone: (d) => (done = d) });
  await c.tick(1);
  assert.deepEqual(done, { status: "FINALIZED", tx: null });
  const out = await ingestOutcome(hash, () => true, {
    ingest: async (h) => asApi(await fresh(w, "/api/ingest", { method: "POST", body: { hash: h } })), wait: async () => {}, tries: 2,
  });
  assert.deepEqual(out, { ref: { kind: "v", id } }, "the result, not the stored failure");
  assert.deepEqual(txRow(w, hash), { id, status: "FINALIZED", error: null });
  // From now on the link itself leads to the item, and a repeat is answered from D1.
  assert.equal((await H.call(w, `/t/${hash}`)).headers.get("location"), `/v/${id}`);
  const reads = w.node.reads.length;
  assert.equal((await ingest(w, hash)).status, 200);
  assert.equal(w.node.reads.length, reads);
});

test("a node transaction the network closed without a proposer is a final timeout failure, stored once", async () => {
  const w = H.relayWorld();
  const { hash, r } = await relayedClaim(w);
  setStatus(r, "FINALIZED", { patch: { result: 0, txExecutionResultName: "Absent" } });
  const out = await ingest(w, hash);
  assert.deepEqual(out, { status: 422, body: { error: "failed", status: "FINALIZED", message: S.TIMEOUT_MESSAGE } });
  assert.equal(errorFromIngest(out.body).code, "timeout", "the site shows the timed out screen");
  assert.deepEqual(txRow(w, hash), { id: null, status: "FINALIZED", error: S.TIMEOUT_MESSAGE });
  assert.equal(w.node.reads.length, 0, "the contract is not asked for an item: an older check of the same claim must not be taken");
  // Final: answered from D1 from now on, and the cron leaves it alone.
  const calls = w.node.calls.length;
  assert.equal((await H.call(w, "/api/ingest", { method: "POST", body: { hash } })).status, 422);
  assert.equal(w.node.calls.length, calls);
  resetState();
  assert.equal((await scheduled(w.env, w.deps, makeCtx())).relayed, 0);
  assert.equal(relayRow(w, hash).error, null);
});

// ------------------------------------------------------------------ studionet stays as it was

test("studionet is unchanged: a timeout status is a stored failure at once, by number or by name", async () => {
  for (const [status, name] of [[13, "LEADER_TIMEOUT"], ["LEADER_TIMEOUT", "LEADER_TIMEOUT"], [12, "VALIDATORS_TIMEOUT"], ["VALIDATORS_TIMEOUT", "VALIDATORS_TIMEOUT"]]) {
    const t = structuredClone(fixture("post1"));
    t.hash = "0x" + "7e".repeat(32);
    Object.assign(t, { status, status_name: undefined, statusName: undefined });
    const c = classifyTx(t, [{ gen: "v1", address: V1 }], { now: Date.now() });
    assert.deepEqual([c.state, c.status, c.retrying], ["failed", name, undefined], String(status));
  }
  const w = world();
  const timedOut = structuredClone(fixture("post1"));
  timedOut.hash = "0x" + "7e".repeat(32);
  Object.assign(timedOut, { status: "LEADER_TIMEOUT", created_at: new Date().toISOString() });
  w.studio.byHash.set(timedOut.hash, timedOut);
  const out = await ingest(w, timedOut.hash);
  assert.equal(out.status, 422);
  assert.equal(out.body.status, "LEADER_TIMEOUT");
  assert.deepEqual(txRow(w, timedOut.hash), { id: null, status: "LEADER_TIMEOUT", error: out.body.message });
  // Asked again: answered from D1, the chain is not read (on a node network it would be).
  const before = { ...w.studio.calls };
  const again = await H.call(w, "/api/ingest", { method: "POST", body: { hash: timedOut.hash } });
  assert.equal(again.status, 422);
  assert.deepEqual(w.studio.calls, before);
  // /api/tx on a Studio carries the status only.
  assert.deepEqual(await apiTx(w, timedOut.hash), { hash: timedOut.hash, status: "LEADER_TIMEOUT" });
  // A Studio chain client still reads 13 as LEADER_TIMEOUT.
  const chain = makeChain({ network: "studionet", fetchFn: async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 13 })), log: () => {} });
  assert.equal(await chain.getTxStatus(timedOut.hash), "LEADER_TIMEOUT");
  assert.equal(CONFIG.NETWORK, "studionet");
  void ingestDirect;
});

test("a Bradbury chain client names the statuses as the node does: 13 LeaderRevealing, 12 LeaderTimeout", async () => {
  const answer = (result) => async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }));
  const node = (result) => makeChain({ network: "bradbury", fetchFn: answer(result), log: () => {} });
  const hash = "0x" + "ab".repeat(32);
  assert.equal(await node({ status: "LeaderRevealing", statusCode: 13 }).getTxStatus(hash), "LEADER_REVEALING");
  assert.equal(await node({ status: "LeaderTimeout", statusCode: 12 }).getTxStatus(hash), "LEADER_TIMEOUT");
  assert.equal(await node({ statusCode: 13 }).getTxStatus(hash), "LEADER_REVEALING");
  assert.equal(await node({ statusCode: 11 }).getTxStatus(hash), "VALIDATORS_TIMEOUT");
  assert.equal(await node({ status: "Finalized", statusCode: 7 }).getTxStatus(hash), "FINALIZED");
  assert.equal(await node({ status: "Uninitialized", statusCode: 0 }).getTxStatus(hash), null);
});

// ------------------------------------------------------------------ what the reviewers found

test("the page's own clock never overrides the Worker's: stalled_ms a few seconds old keeps the wait going past six minutes", async () => {
  let clock = 1_000_000;
  const c = clockwork();
  let done = null;
  const updates = [];
  const moving = apiRpc(async (hash) => ({ ok: true, status: 200, data: { hash, status: "LEADER_TIMEOUT", stalled_ms: 4000 } }));
  watchTx("0xabc", { rpcUrl: "u", rpc: moving, node: true, timers: c.timers, now: () => clock, onUpdate: (u) => updates.push(u.retrying), onDone: (d) => (done = d) });
  await c.tick(1);
  clock += 7 * MIN;
  await c.tick(6);
  assert.equal(done, null, "the network touched the transaction four seconds ago");
  assert.ok(updates.length >= 2 && updates.every((r) => r === true));
  assert.equal(c.running(), true);
});

test("the wait screen claims no acceptance from a node status alone", () => {
  // No transaction object on a node network: ACCEPTED and FINALIZED are also how a refused request
  // and one no proposer delivered end.
  assert.equal(finishKey("FINALIZED", null), "wait.finished");
  assert.equal(finishKey("ACCEPTED", null), "wait.finished");
  assert.equal(finishKey("LEADER_TIMEOUT", null), "");
  assert.equal(L("wait.finished").includes("Accepted"), false);
  assert.equal(L("wait.late").includes("Accepted"), false);
  assert.deepEqual(outcomeOf({ status: "FINALIZED", tx: null, out: {}, node: true }), { late: true });
  // A backstop end the Worker could not confirm: not finished, rather than "Nothing was recorded".
  assert.equal(outcomeOf({ status: "LEADER_TIMEOUT", tx: null, out: {}, node: true }).error.code, "stalled");
  assert.equal(outcomeOf({ status: "LEADER_TIMEOUT", tx: null, out: {} }).error.code, "timeout", "a Studio timeout is final");
  // An appeal comes after acceptance: never "in line".
  assert.equal(stageOf({ status: "APPEAL_COMMITTING" }).key, "accepted");
  assert.equal(stageOf({ status: "APPEAL_REVEALING" }).key, "accepted");
  for (const k of ["wait.finished", "wait.late", "wait.retrying", "wait.retrying_validators", "err.timeout.body", "err.stalled.title", "err.stalled.body"]) {
    assert.ok(Object.hasOwn(UI, k), k);
    assert.equal(/\u2014/.test(L(k)), false, k);
  }
  // The failure text names no party, and rows stored with the earlier wording are still recognised.
  assert.equal(S.TIMEOUT_MESSAGE, "No answer arrived in time.");
  assert.equal(L("err.timeout.body"), "No answer arrived in time. Nothing was recorded.");
  assert.equal(errorFromIngest({ status: "FINALIZED", message: "The validators ran out of time." }).code, "timeout");
  assert.equal(errorFromIngest({ status: "FINALIZED", message: S.TIMEOUT_MESSAGE }).code, "timeout");
  assert.equal(errorFromIngest({ status: "LEADER_TIMEOUT", message: S.TIMEOUT_MESSAGE }).code, "timeout", "a Studio's stored timeout");
  assert.equal(errorFromIngest({ status: "CANCELED", message: "The transaction was cancelled." }).code, "canceled");
});

test("timeouts until the network closes the request: /api/tx and /api/ingest wait, then one final failure, and Try again sends a new transaction", async () => {
  const w = H.relayWorld();
  const { hash, r } = await relayedClaim(w);
  for (const name of ["PROPOSING", "LEADER_TIMEOUT", "PROPOSING", "LEADER_TIMEOUT", "PROPOSING", "LEADER_TIMEOUT", "PROPOSING", "LEADER_TIMEOUT"]) {
    setStatus(r, name);
    assert.equal((await apiTx(w, hash)).status, name);
    assert.equal((await ingest(w, hash)).status, 202, name);
    assert.equal(txRow(w, hash), undefined);
  }
  // While it is open, the same request again is the same transaction.
  const twin = await H.post(w, H.claimBody(0), { ip: "203.0.113.1" });
  assert.deepEqual([twin.body.hash, twin.body.duplicate], [hash, true]);
  // The network closes it: FINALIZED, result 0, no execution result.
  setStatus(r, "FINALIZED", { patch: { result: 0, txExecutionResultName: "Absent" } });
  assert.equal((await apiTx(w, hash)).status, "FINALIZED");
  const out = await ingest(w, hash);
  assert.deepEqual(out, { status: 422, body: { error: "failed", status: "FINALIZED", message: S.TIMEOUT_MESSAGE } });
  assert.equal(errorFromIngest(out.body).code, "timeout");
  assert.deepEqual(txRow(w, hash), { id: null, status: "FINALIZED", error: S.TIMEOUT_MESSAGE });
  assert.deepEqual(relayRow(w, hash), { state: "sent", error: null });
  assert.equal(w.node.reads.length, 0);
  assert.deepEqual(w.db.all("SELECT type FROM events WHERE type IN ('check_error', 'check_no_majority', 'check_accepted')"), [{ type: "check_error" }]);
  resetState();
  assert.equal((await scheduled(w.env, w.deps, makeCtx())).relayed, 0);
  assert.equal(relayRow(w, hash).error, null, "the cron leaves it alone");

  // "Try again" on the failure screen: a new transaction, not the dead one handed back.
  const before = (await H.post(w, H.claimBody(5), { ip: "203.0.113.1" })).body.left;
  const retry = await H.post(w, H.claimBody(0), { ip: "203.0.113.1" });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.duplicate, false);
  assert.notEqual(retry.body.hash, hash);
  assert.equal(w.relay.sends.length, 3);
  // The dead row keeps its slot in the limits: the fee was paid.
  assert.equal(retry.body.left.visitor, before.visitor - 1);
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM relay WHERE state = 'sent'")[0].n, 3);
  // And the new transaction is the twin from now on.
  const third = await H.post(w, H.claimBody(0), { ip: "203.0.113.1" });
  assert.deepEqual([third.body.hash, third.body.duplicate], [retry.body.hash, true]);
  assert.equal(w.relay.sends.length, 3);
});

test("a leader timeout that ends as Canceled (seen live): a final timeout failure, stored once and not looked at again", async () => {
  const w = H.relayWorld();
  const { hash, r } = await relayedClaim(w);
  setStatus(r, "LEADER_TIMEOUT");
  assert.equal((await ingest(w, hash)).status, 202);
  setStatus(r, "CANCELED");
  assert.equal((await apiTx(w, hash)).status, "CANCELED");
  assert.equal(S.isDoneStatus("CANCELED", { node: true }), true);
  const out = await ingest(w, hash);
  assert.deepEqual(out, { status: 422, body: { error: "failed", status: "CANCELED", message: S.TIMEOUT_MESSAGE } });
  assert.equal(errorFromIngest(out.body).code, "timeout", "the visitor reads Timed out, which is what happened");
  assert.deepEqual(txRow(w, hash), { id: null, status: "CANCELED", error: S.TIMEOUT_MESSAGE });
  const calls = w.node.calls.length;
  assert.equal((await H.call(w, "/api/ingest", { method: "POST", body: { hash } })).status, 422);
  assert.equal(w.node.calls.length, calls, "answered from D1");
  assert.equal(w.node.reads.length, 0);
  resetState();
  assert.equal((await scheduled(w.env, w.deps, makeCtx())).relayed, 0);
  assert.equal(relayRow(w, hash).error, null);
});

test("a failure stored by the backstop is no dead twin: the same request again is the same transaction, since it may still be accepted", async () => {
  const w = H.relayWorld();
  const { hash, r } = await relayedClaim(w, 0, { createdAgoMs: 8 * MIN });
  setStatus(r, "LEADER_TIMEOUT", { agoMs: 7 * MIN });
  const out = await ingest(w, hash);
  assert.deepEqual([out.status, out.body.status, out.body.open], [422, "LEADER_TIMEOUT", true]);
  const twin = await H.post(w, H.claimBody(0), { ip: "203.0.113.1" });
  assert.deepEqual([twin.status, twin.body.hash, twin.body.duplicate], [200, hash, true]);
  assert.equal(w.relay.sends.length, 1);
});

test("an appeal after acceptance on a node receipt (seen live): mirrored as accepted, and the wait ends on ACCEPTED", async () => {
  const w = H.relayWorld();
  const { hash, r, id } = await relayedClaim(w);
  const accepted = { result: 1, txExecutionResultName: "FinishedWithReturn" };
  NODE.APPEAL_COMMITTING = [10, "AppealCommitting"];
  NODE.APPEAL_REVEALING = [9, "AppealRevealing"];
  const seq = ["REVEALING", "ACCEPTED", "APPEAL_COMMITTING", "APPEAL_REVEALING", "ACCEPTED"];
  for (const name of seq.slice(2)) {
    setStatus(r, name, { patch: accepted });
    assert.equal((await apiTx(w, hash)).status, name);
    const out = await ingest(w, hash);
    assert.deepEqual([out.status, out.body.kind, out.body.id], [200, "v", id], name);
    assert.equal(txRow(w, hash).error, null);
  }
  // A page that only sees the appeal keeps waiting and ends on the next ACCEPTED.
  const c = clockwork();
  let i = 0;
  const seen = [];
  let done = null;
  const walk = ["APPEAL_COMMITTING", "APPEAL_REVEALING", "ACCEPTED"];
  const fetchTx = async (h) => ({ ok: true, status: 200, data: { hash: h, status: walk[Math.min(i++, walk.length - 1)] } });
  watchTx(hash, { rpcUrl: "u", rpc: apiRpc(fetchTx), node: true, timers: c.timers, onUpdate: (u) => seen.push(u.status), onDone: (d) => (done = d) });
  await c.tick(20);
  assert.deepEqual(seen, walk);
  assert.deepEqual(done, { status: "ACCEPTED", tx: null });
});

test("the panel reader uses the shared status table: a node's 13 is a step, not a decided round", () => {
  assert.equal(jury({ node: true, status: 13, status_name: "LEADER_REVEALING" }), null);
  assert.equal(jury({ node: true, status: 13 }), null, "by number alone, in the node numbering");
  assert.equal(jury({ status: "COMMITTING" }), null);
});
