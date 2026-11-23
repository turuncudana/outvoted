// The id of a new item on a node RPC (docs/relay-design.md 3.2). A Bradbury receipt of a creating
// method carries no return value, so /api/ingest looks the item up: find_claim, find_post, or the
// newest promise of the maker. Receipts are built from the recorded one
// (test/fixtures/bradbury-receipt.raw.json). Also the cron's backfill of relayed transactions.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { resetState, scheduled } from "../worker/api.js";
import { CONFIG, makeCtx, world } from "./worker-shim.test.mjs";
import {
  CHECKS, CLAIM_ARGS, FIRST, MAKER, OTHER_KEY, POST_ARGS, PROMISES, PROMISE_ARGS, RECEIPT_AT, RELAY_ADDRESS, call, checkDict, claimBody, contractState,
  hashOf, ourReceipt, post, promiseDict, relayWorld, signProof,
} from "./fixtures/relay-helpers.mjs";
import { privateKeyToAccount } from "viem/accounts";

beforeEach(() => resetState());

const at = (ms) => new Date(RECEIPT_AT + ms).toISOString();
const ingest = async (w, hash) => {
  const res = await call(w, "/api/ingest", { method: "POST", body: { hash } });
  return { status: res.status, body: await res.json() };
};
const item = (w, kind, id) => w.db.all("SELECT * FROM items WHERE kind = ? AND id = ?", kind, id)[0];
const tx = (w, hash) => w.db.all("SELECT * FROM txs WHERE hash = ?", hash)[0];

test("check_claim: the item is found with find_claim (one contract read) and mirrored with its transaction", async () => {
  const r = ourReceipt(CHECKS, "check_claim", CLAIM_ARGS);
  const checks = contractState({ checks: { [FIRST]: checkDict(FIRST) }, claims: { [CLAIM_ARGS[0]]: FIRST } });
  const w = relayWorld({ receipts: [r], contracts: { [CHECKS]: checks, [PROMISES]: contractState() } });
  const out = await ingest(w, r.id);
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { kind: "v", id: FIRST, status: "FINALIZED", provisional: false });
  assert.deepEqual(w.node.reads, [{ to: CHECKS, method: "find_claim", args: [CLAIM_ARGS[0]] }], "no second read for the item");
  const row = item(w, "v", FIRST);
  assert.equal(row.tx_hash, r.id, "this transaction made the item");
  assert.equal(row.status, "FALSE");
  assert.match(row.claim_key, /^c:[0-9a-f]{64}$/);
  assert.equal(row.requests, 1);
  const t = tx(w, r.id);
  assert.deepEqual([t.gen, t.kind, t.id, t.method, t.status, t.result, t.error], ["b1", "v", FIRST, "check_claim", "FINALIZED", "null", null]); // the receipt returned nothing
  assert.equal(t.created_at, "2026-11-11T14:58:54.000Z");
  assert.ok(t.queue_ms >= 0 && t.exec_ms > 0);
  // The item is served, findable by its claim, and /t/<hash> leads to it.
  const served = await (await call(w, `/api/v/${FIRST}`)).json();
  assert.equal(served.tx_hash, r.id);
  assert.equal(served.explorer_url, `https://explorer-bradbury.genlayer.com/tx/${r.id}`);
  const found = await (await call(w, `/api/find?claim=${encodeURIComponent(CLAIM_ARGS[0])}`)).json();
  assert.equal(found.item.id, FIRST);
  assert.equal((await call(w, `/t/${r.id}`)).headers.get("location"), `/v/${FIRST}`);
  // A second ingest is answered from D1.
  const reads = w.node.reads.length;
  assert.equal((await ingest(w, r.id)).status, 200);
  assert.equal(w.node.reads.length, reads);
});

test("check_post: the item is found with find_post", async () => {
  const r = ourReceipt(CHECKS, "check_post", POST_ARGS, { status: 5, statusName: "Accepted" });
  const dict = checkDict(FIRST + 1, { post_url: "https://x.com/jack/status/20", claim: "The author was setting up his account.", verdict: "TRUE", author: "jack" });
  const checks = contractState({ checks: { [FIRST + 1]: dict }, posts: { [POST_ARGS[0]]: FIRST + 1 } });
  const w = relayWorld({ receipts: [r], contracts: { [CHECKS]: checks, [PROMISES]: contractState() } });
  const out = await ingest(w, r.id);
  assert.deepEqual(out, { status: 200, body: { kind: "v", id: FIRST + 1, status: "ACCEPTED", provisional: true } });
  assert.deepEqual(w.node.reads, [{ to: CHECKS, method: "find_post", args: [POST_ARGS[0]] }]);
  const row = item(w, "v", FIRST + 1);
  assert.equal(row.tx_hash, r.id);
  assert.equal(row.post_id, "20");
  const served = await (await call(w, `/api/v/${FIRST + 1}`)).json();
  assert.equal(served.author, undefined, "never the post's author");
  assert.equal(served.post_url, "https://x.com/i/status/20");
});

test("make_promise: the newest promise of the proof's maker near the transaction's time, read from the promises contract", async () => {
  const sig = await signProof("make_promise", PROMISE_ARGS, { at: RECEIPT_AT });
  const r = ourReceipt(PROMISES, "make_promise", [...PROMISE_ARGS, sig]);
  const other = privateKeyToAccount(OTHER_KEY).address;
  const promises = contractState({
    promises: {
      [FIRST]: promiseDict(FIRST, { created_at: at(-3600e3) }), // the maker's older promise
      [FIRST + 1]: promiseDict(FIRST + 1, { maker: other, created_at: at(500) }), // someone else's, at the same moment
      [FIRST + 2]: promiseDict(FIRST + 2, { created_at: at(2000) }), // this one
      [FIRST + 3]: promiseDict(FIRST + 3, { maker: RELAY_ADDRESS, created_at: at(3000) }), // an unsigned one by the relay itself
    },
  });
  const w = relayWorld({ receipts: [r], contracts: { [CHECKS]: contractState(), [PROMISES]: promises } });
  const out = await ingest(w, r.id);
  assert.deepEqual(out, { status: 200, body: { kind: "p", id: FIRST + 2, status: "FINALIZED", provisional: false } });
  assert.deepEqual(w.node.reads, [{ to: PROMISES, method: "get_promises", args: [0, 20] }]);
  const row = item(w, "p", FIRST + 2);
  assert.equal(row.tx_hash, r.id);
  assert.equal(row.actor, MAKER.toLowerCase(), "the maker is the signer, not the relay");
  const served = await (await call(w, `/api/p/${FIRST + 2}`)).json();
  assert.equal(served.maker, MAKER);
  assert.match(served.verify_code, new RegExp(`-${FIRST + 2}-${MAKER.slice(2, 8).toLowerCase()}$`, "i"));

  // Without a proof (a direct call, call.mjs): the maker is the sender.
  resetState();
  const direct = ourReceipt(PROMISES, "make_promise", [...PROMISE_ARGS, ""], { id: hashOf(0xac) });
  const w2 = relayWorld({ receipts: [direct], contracts: { [CHECKS]: contractState(), [PROMISES]: promises } });
  assert.equal((await ingest(w2, direct.id)).body.id, FIRST + 3);
});

test("make_promise ingested late: of the maker's promises the one nearest the transaction is taken, never a later one's", async () => {
  const sig = await signProof("make_promise", PROMISE_ARGS, { at: RECEIPT_AT });
  const first = ourReceipt(PROMISES, "make_promise", [...PROMISE_ARGS, sig], { id: hashOf(0xb1) });
  const later = ourReceipt(PROMISES, "make_promise", [...PROMISE_ARGS, sig], { id: hashOf(0xb2) });
  later.timestamps = { ...later.timestamps, Created: later.timestamps.Created + 1200 };
  const promises = contractState({
    promises: { [FIRST]: promiseDict(FIRST, { created_at: at(1000) }), [FIRST + 1]: promiseDict(FIRST + 1, { created_at: at(1201e3) }) },
  });
  const w = relayWorld({ receipts: [first, later], contracts: { [CHECKS]: contractState(), [PROMISES]: promises } });
  assert.equal((await ingest(w, first.id)).body.id, FIRST);
  assert.equal((await ingest(w, later.id)).body.id, FIRST + 1);
  assert.equal(item(w, "p", FIRST).tx_hash, first.id);
  assert.equal(item(w, "p", FIRST + 1).tx_hash, later.id);
});

test("nothing found yet: 503 unavailable with a retry, nothing mirrored; the same hash succeeds once the contract answers", async () => {
  const claim = ourReceipt(CHECKS, "check_claim", CLAIM_ARGS, { id: hashOf(0xc1) });
  const promise = ourReceipt(PROMISES, "make_promise", [...PROMISE_ARGS, await signProof("make_promise", PROMISE_ARGS, { at: RECEIPT_AT })], { id: hashOf(0xc2) });
  const checks = contractState();
  // Only an old promise of the maker and a fresh one by someone else: neither is this transaction's.
  const promises = contractState({
    promises: {
      [FIRST]: promiseDict(FIRST, { created_at: at(-121e3) }),
      [FIRST + 1]: promiseDict(FIRST + 1, { maker: privateKeyToAccount(OTHER_KEY).address, created_at: at(1000) }),
    },
  });
  const w = relayWorld({ receipts: [claim, promise], contracts: { [CHECKS]: checks, [PROMISES]: promises } });
  for (const hash of [claim.id, promise.id]) {
    const res = await call(w, "/api/ingest", { method: "POST", body: { hash } });
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("retry-after"), "30");
    assert.deepEqual(await res.json(), { error: "unavailable", message: "The contract did not return this item yet." });
  }
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM items")[0].n, 0);
  assert.equal(w.db.all("SELECT COUNT(*) AS n FROM txs")[0].n, 0);
  checks.checks[FIRST] = checkDict(FIRST);
  checks.claims[CLAIM_ARGS[0]] = FIRST;
  promises.promises[FIRST + 2] = promiseDict(FIRST + 2, { created_at: at(-119e3) });
  assert.deepEqual((await ingest(w, claim.id)).body, { kind: "v", id: FIRST, status: "FINALIZED", provisional: false });
  assert.equal((await ingest(w, promise.id)).body.id, FIRST + 2, "not more than 120 s before the transaction");

  // A node that cannot answer the lookup: 503 too, and an id below the generation's first is not ours.
  resetState();
  const down = relayWorld({ receipts: [claim], contracts: { [CHECKS]: contractState({ down: true }), [PROMISES]: contractState() } });
  assert.equal((await ingest(down, claim.id)).status, 503);
  resetState();
  const foreign = contractState({ checks: { 7: checkDict(7) }, claims: { [CLAIM_ARGS[0]]: 7 } });
  const odd = relayWorld({ receipts: [claim], contracts: { [CHECKS]: foreign, [PROMISES]: contractState() } });
  assert.equal((await ingest(odd, claim.id)).status, 503);
});

test("the creator rule: a repeated check that got an existing item back is a request for it, not its creation", async () => {
  const again = ourReceipt(CHECKS, "check_claim", CLAIM_ARGS, { id: hashOf(0xd1) });
  // The contract answered with a check made ten minutes before this transaction.
  const checks = contractState({ checks: { [FIRST]: checkDict(FIRST, { created_at: at(-600e3) }) }, claims: { [CLAIM_ARGS[0]]: FIRST } });
  const w = relayWorld({ receipts: [again], contracts: { [CHECKS]: checks, [PROMISES]: contractState() } });
  assert.deepEqual((await ingest(w, again.id)).body, { kind: "v", id: FIRST, status: "FINALIZED", provisional: false });
  const row = item(w, "v", FIRST);
  assert.equal(row.tx_hash, null, "not the creating transaction");
  assert.equal(tx(w, again.id).id, FIRST, "but a verified request for the item");

  // The transaction that did create it (the item is 60 s older than the receipt says: inside the window).
  const maker = ourReceipt(CHECKS, "check_claim", CLAIM_ARGS, { id: hashOf(0xd2) });
  maker.timestamps = { ...maker.timestamps, Created: maker.timestamps.Created - 540 };
  w.node.byId.set(maker.id, maker);
  assert.equal((await ingest(w, maker.id)).status, 200);
  assert.equal(item(w, "v", FIRST).tx_hash, maker.id);
  assert.equal(item(w, "v", FIRST).requests, 2, "the creation and one repeat");
  // Once the item has its transaction, no later request replaces it.
  const third = ourReceipt(CHECKS, "check_claim", CLAIM_ARGS, { id: hashOf(0xd3) });
  third.timestamps = { ...third.timestamps, Created: third.timestamps.Created - 590 };
  w.node.byId.set(third.id, third);
  assert.equal((await ingest(w, third.id)).status, 200);
  assert.equal(item(w, "v", FIRST).tx_hash, maker.id);
  assert.equal(item(w, "v", FIRST).requests, 3);
});

test("a pair: a check sent to the promises contract, or a promise sent to the checks contract, is not ours; another contract neither", async () => {
  const wrongA = ourReceipt(PROMISES, "check_claim", CLAIM_ARGS, { id: hashOf(0xe1) });
  const wrongB = ourReceipt(CHECKS, "settle_promise", [FIRST, [], ""], { id: hashOf(0xe2) });
  const theirs = ourReceipt("0x" + "77".repeat(20), "check_claim", CLAIM_ARGS, { id: hashOf(0xe3) });
  const settle = ourReceipt(PROMISES, "settle_promise", [FIRST, [], ""], { id: hashOf(0xe4) });
  const promises = contractState({ promises: { [FIRST]: promiseDict(FIRST, { status: "KEPT", settled_at: at(5000) }) } });
  const w = relayWorld({ receipts: [wrongA, wrongB, theirs, settle], contracts: { [CHECKS]: contractState(), [PROMISES]: promises } });
  for (const [r, message] of [[wrongA, /not a check or a promise/], [wrongB, /not a check or a promise/], [theirs, /another contract/]]) {
    const out = await ingest(w, r.id);
    assert.equal(out.status, 403);
    assert.equal(out.body.error, "not_ours");
    assert.match(out.body.message, message);
  }
  assert.equal(w.node.reads.length, 0);
  // An updating method on the promises contract is read from the promises contract.
  assert.deepEqual((await ingest(w, settle.id)).body, { kind: "p", id: FIRST, status: "FINALIZED", provisional: false });
  assert.deepEqual(w.node.reads, [{ to: PROMISES, method: "get_promise", args: [FIRST] }]);
  assert.equal(item(w, "p", FIRST).settle_tx_hash, settle.id);
});

test("a failed or pending relayed transaction: 422 with the reason, 202 while the validators work", async () => {
  const failed = ourReceipt(CHECKS, "check_claim", CLAIM_ARGS, { id: hashOf(0xf1), txExecutionResultName: "FinishedWithError" });
  const split = ourReceipt(CHECKS, "check_claim", CLAIM_ARGS, { id: hashOf(0xf2), status: 6, statusName: "Undetermined" });
  const pending = ourReceipt(CHECKS, "check_claim", CLAIM_ARGS, { id: hashOf(0xf3), status: 3, statusName: "Committing" });
  const w = relayWorld({ receipts: [failed, split, pending] });
  const f = await ingest(w, failed.id);
  assert.equal(f.status, 422);
  assert.equal(f.body.error, "failed");
  assert.equal((await ingest(w, split.id)).body.status, "UNDETERMINED");
  assert.deepEqual(await ingest(w, pending.id), { status: 202, body: { status: "COMMITTING" } });
  assert.equal(w.node.reads.length, 0, "no contract read for a transaction that made nothing");
});

test("a relayed transaction is recorded with the visitor's daily hash as its sender, so requesters do not collapse to the relay", async () => {
  const w = relayWorld();
  const texts = ["one", "two", "three"].map((n) => `${CLAIM_ARGS[0]} ${n}`);
  const checks = w.node.contracts[CHECKS];
  // Two visitors send three checks through the relay.
  const sent = [];
  for (const [i, text] of texts.entries()) {
    const r = await post(w, { method: "check_claim", args: [text, [], false] }, { ip: i < 2 ? "203.0.113.1" : "203.0.113.2" });
    assert.equal(r.status, 200);
    sent.push(r.body.hash);
    checks.checks[FIRST + i] = checkDict(FIRST + i, { claim: text });
    checks.claims[text] = FIRST + i;
    w.node.byId.set(r.body.hash, ourReceipt(CHECKS, "check_claim", [text, [], false], { id: r.body.hash }));
  }
  for (const hash of sent) assert.equal((await ingest(w, hash)).status, 200);
  const senders = w.db.all("SELECT sender FROM txs ORDER BY created_at, hash").map((r) => r.sender);
  assert.ok(senders.every((s) => /^relay:[0-9a-f]{32}$/.test(s)), senders.join(","));
  assert.equal(new Set(senders).size, 2, "two visitors, not one relay address");
  const visitors = w.db.all("SELECT visitor FROM relay ORDER BY id").map((r) => `relay:${r.visitor}`);
  assert.deepEqual([...senders].sort(), [...visitors].sort());
  // A transaction nobody relayed keeps its own sender.
  const direct = ourReceipt(CHECKS, "check_claim", [`${CLAIM_ARGS[0]} four`, [], false], { id: hashOf(0x99), sender: "0x" + "ab".repeat(20) });
  checks.checks[FIRST + 3] = checkDict(FIRST + 3);
  checks.claims[`${CLAIM_ARGS[0]} four`] = FIRST + 3;
  w.node.byId.set(direct.id, direct);
  assert.equal((await ingest(w, direct.id)).status, 200);
  assert.equal(tx(w, direct.id).sender, "0x" + "ab".repeat(20));
});

test("the cron ingests relayed transactions nobody followed: up to three a run, oldest first, only young ones", async () => {
  const w = relayWorld();
  const checks = w.node.contracts[CHECKS];
  const sent = [];
  for (let i = 0; i < 5; i++) {
    const text = `${CLAIM_ARGS[0]} ${i}`;
    const r = await post(w, claimBody(i), { ip: `203.0.113.${i + 1}` });
    assert.equal(r.status, 200);
    sent.push(r.body.hash);
    checks.checks[FIRST + i] = checkDict(FIRST + i, { claim: text });
    checks.claims[text] = FIRST + i;
    w.node.byId.set(r.body.hash, ourReceipt(CHECKS, "check_claim", [text, [], false], { id: r.body.hash }));
  }
  // The visitor of the second one stayed and ingested it; the fifth is too old to bother with.
  assert.equal((await ingest(w, sent[1])).status, 200);
  await w.db.prepare("UPDATE relay SET created_at = ? WHERE hash = ?").bind(new Date(Date.now() - 25 * 3600e3).toISOString(), sent[4]).run();
  const known = () => w.db.all("SELECT hash FROM txs").map((r) => r.hash).sort();

  resetState();
  const first = await scheduled(w.env, w.deps, makeCtx());
  assert.equal(first.relayed, 3, "the first, third and fourth; the second was already there and the fifth is too old");
  assert.deepEqual(known(), [sent[0], sent[1], sent[2], sent[3]].sort());
  assert.deepEqual(first.errors, []);
  for (const i of [0, 2, 3]) assert.equal(item(w, "v", FIRST + i).tx_hash, sent[i], `check ${i} got its transaction`);
  assert.equal(item(w, "v", FIRST + 4).tx_hash, null, "mirrored by the id sync, without a transaction");
  assert.match(tx(w, sent[0]).sender, /^relay:[0-9a-f]{32}$/);
  resetState();
  const second = await scheduled(w.env, w.deps, makeCtx());
  assert.equal(second.relayed, 0, "nothing left to do");

  // Three a run: six waiting take two runs.
  resetState();
  const many = relayWorld();
  const hashes = [];
  for (let i = 0; i < 6; i++) {
    const text = `${CLAIM_ARGS[0]} ${i}`;
    const r = await post(many, claimBody(i), { ip: `203.0.113.${i + 1}` });
    hashes.push(r.body.hash);
    many.node.contracts[CHECKS].checks[FIRST + i] = checkDict(FIRST + i, { claim: text });
    many.node.contracts[CHECKS].claims[text] = FIRST + i;
    many.node.byId.set(r.body.hash, ourReceipt(CHECKS, "check_claim", [text, [], false], { id: r.body.hash }));
  }
  resetState();
  assert.equal((await scheduled(many.env, many.deps, makeCtx())).relayed, 3);
  assert.deepEqual(many.db.all("SELECT hash FROM txs").map((r) => r.hash).sort(), hashes.slice(0, 3).sort(), "oldest first");
  resetState();
  assert.equal((await scheduled(many.env, many.deps, makeCtx())).relayed, 3);
});

test("the cron's backfill: a hash the node never lists moves to the back after ten minutes and does not block the others", async () => {
  const w = relayWorld();
  const checks = w.node.contracts[CHECKS];
  const sent = [];
  for (let i = 0; i < 5; i++) sent.push((await post(w, claimBody(i), { ip: `203.0.113.${i + 1}` })).body.hash);
  // The node lists only the last two; the first three were sent 20 minutes ago and never appeared.
  for (const i of [3, 4]) {
    const text = `${CLAIM_ARGS[0]} ${i}`;
    checks.checks[FIRST + i] = checkDict(FIRST + i, { claim: text });
    checks.claims[text] = FIRST + i;
    w.node.byId.set(sent[i], ourReceipt(CHECKS, "check_claim", [text, [], false], { id: sent[i] }));
  }
  await w.db.prepare("UPDATE relay SET created_at = ? WHERE id <= 3").bind(new Date(Date.now() - 20 * 60e3).toISOString()).run();
  resetState();
  assert.equal((await scheduled(w.env, w.deps, makeCtx())).relayed, 0, "the first run meets the three missing ones");
  const marks = w.db.all("SELECT error FROM relay ORDER BY id").map((r) => r.error);
  for (const m of marks.slice(0, 3)) assert.match(m, /^backfill: \d{4}-\d{2}-\d{2}T[0-9:.]+Z not_found$/);
  assert.deepEqual(marks.slice(3), [null, null]);
  resetState();
  assert.equal((await scheduled(w.env, w.deps, makeCtx())).relayed, 2, "the second run reaches the ones that exist");
});

test("studionet: the cron does not look at the relay table and ingest answers as before", async () => {
  const w = world();
  w.deps.config = CONFIG;
  await w.db
    .prepare("INSERT INTO relay (day, created_at, visitor, address_hash, method, contract, args_hash, state, hash) VALUES ('2026-11-12', ?, 'v', 'a', 'check_claim', '0x', 'h', 'sent', ?)")
    .bind(new Date().toISOString(), hashOf(0x55))
    .run();
  const before = w.studio.calls.status;
  const report = await scheduled(w.env, w.deps, makeCtx());
  assert.equal(report.relayed, 0);
  assert.equal(w.studio.calls.status, before, "no status read for the relay row");
  assert.equal(w.db.all("SELECT error FROM relay")[0].error, null);
});
