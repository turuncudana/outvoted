// A send whose outcome nobody saw (docs/relay-design.md 3.3 step 15 and 4.2): the Worker stopped
// waiting, or the connection dropped after the transaction was handed to the node. Such a row is
// "unknown": it keeps its slot in every limit, a repeat of the request is never sent again, and
// the row is closed with what really happened when the send ends later. Also: the per address
// limit is per line (an IPv6 /64), and the proof is forwarded in its canonical form.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { resetState } from "../worker/api.js";
import { lineOf } from "../worker/metrics.js";
import { RelaySendError, openRelay } from "../worker/relay-send.js";
import { CHECKS, CLAIM_ARGS, PROMISE_ARGS, RELAY_ADDRESS, RELAY_KEY, claimBody, hashOf, post, relayWorld, signProof } from "./fixtures/relay-helpers.mjs";

beforeEach(() => resetState());
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = (w) => w.db.all("SELECT state, hash, error, fee_wei FROM relay ORDER BY id");
const lockValue = (w) => w.db.all("SELECT value FROM settings WHERE key = 'relay_lock'")[0]?.value ?? null;

test("a send that outlives the wait: 503 unavailable, the row is unknown and counted, and the late answer closes it as sent", async () => {
  const w = relayWorld({ env: { RELAY_DAILY_CAP: "1" }, timing: { pollMs: 2, sendMs: 20, ttlMs: 5000 } });
  w.relay.onSend = async () => {
    await pause(70);
    return { hash: hashOf(9), fee_wei: "100000000000000000" };
  };
  const first = post(w, claimBody());
  await pause(40);
  // The Worker has answered nothing yet for the visitor's twin, and nothing is free for others.
  assert.deepEqual(rows(w).map((r) => r.state), ["unknown"]);
  assert.notEqual(lockValue(w), "0", "the running send keeps the lock");
  const twin = await post(w, claimBody());
  assert.equal(twin.status, 409);
  assert.equal(twin.body.error, "in_progress");
  const other = await post(w, claimBody("other"), { ip: "203.0.113.9" });
  assert.equal(other.body.error, "daily_cap", "the unknown row holds the day's only slot");
  const a = await first; // handle() returns after waitUntil: the late answer has landed
  assert.equal(a.status, 503);
  assert.equal(a.body.error, "unavailable");
  assert.match(a.body.message, /may still go through/);
  assert.deepEqual(rows(w), [{ state: "sent", hash: hashOf(9), error: null, fee_wei: "100000000000000000" }]);
  assert.equal(lockValue(w), "0", "released when the send ended");
  const again = await post(w, claimBody());
  assert.equal(again.status, 200);
  assert.deepEqual([again.body.hash, again.body.duplicate], [hashOf(9), true]);
  assert.equal(w.relay.sends.length, 1, "one transaction for the three requests");
  assert.ok(w.logs.some((l) => String(l).includes('"state":"unknown"')));
});

test("a late answer that is a known refusal frees the slot; a late network error keeps it", async () => {
  const w = relayWorld({ env: { RELAY_DAILY_CAP: "1" }, timing: { pollMs: 2, sendMs: 20, ttlMs: 5000 } });
  w.relay.onSend = async () => {
    await pause(50);
    throw Object.assign(new Error("execution reverted"), { kind: "rejected" });
  };
  assert.equal((await post(w, claimBody(1))).status, 503);
  assert.equal(rows(w)[0].state, "failed");
  assert.match(rows(w)[0].error, /^late rejected: /);
  assert.equal(lockValue(w), "0");

  w.relay.onSend = async () => {
    await pause(50);
    throw Object.assign(new Error("timed out waiting for the receipt"), { kind: "network" });
  };
  assert.equal((await post(w, claimBody(2))).status, 503);
  assert.equal(rows(w)[1].state, "unknown");
  w.relay.onSend = null;
  assert.equal((await post(w, claimBody(3))).body.error, "daily_cap", "an unknown send still counts");
  assert.equal((await post(w, claimBody(2))).body.error, "in_progress", "and its request is not sent again");
  assert.equal(w.relay.sends.length, 2);
});

test("a network error thrown by the sending call (no timeout) is unknown too; one from before the broadcast is failed", async () => {
  const w = relayWorld();
  w.relay.onSend = () => {
    throw Object.assign(new Error("HTTP request failed"), { kind: "network" });
  };
  const a = await post(w, claimBody(1));
  assert.deepEqual([a.status, a.body.error], [503, "unavailable"]);
  assert.equal(rows(w)[0].state, "unknown");
  assert.equal(lockValue(w), "0", "nothing is running, so the lock is free");
  assert.equal((await post(w, claimBody(1))).body.error, "in_progress");
  w.relay.onSend = () => {
    throw Object.assign(new Error("fetch failed"), { kind: "network", before: true });
  };
  assert.equal((await post(w, claimBody(2))).status, 503);
  assert.equal(rows(w)[1].state, "failed");
});

test("relay-send.js: an error of the fee estimate is marked `before`, an error of the write is not", async () => {
  const sdk = (over) => ({
    chains: { testnetBradbury: {} },
    createAccount: () => ({ address: "0x" + "12".repeat(20) }),
    createClient: () => ({
      estimateTransactionFees: async () => ({ distribution: {}, feeValue: 1n }),
      writeContract: async () => hashOf(1),
      ...over,
    }),
  });
  const call = { contract: "0x" + "ab".repeat(20), method: "check_claim", args: ["x", [], false] };
  const open = (over) => openRelay({ key: RELAY_KEY, network: "bradbury", rpcUrl: "https://rpc.example", sdk: sdk(over) });
  const early = await (await open({ estimateTransactionFees: async () => { throw new Error("fetch failed"); } })).send(call).catch((e) => e);
  assert.deepEqual([early.kind, early.before], ["network", true]);
  const late = await (await open({ writeContract: async () => { throw new Error("Timed out while waiting for transaction receipt"); } })).send(call).catch((e) => e);
  assert.deepEqual([late.kind, late.before], ["network", false]);
  const refused = await (await open({ writeContract: async () => { throw new Error("insufficient funds for transfer"); } })).send(call).catch((e) => e);
  assert.deepEqual([refused.kind, refused.before], ["funds", false]);
});

// genlayer-js 2.1 and later estimate the gas before they sign and refuse to broadcast a
// transaction the consensus contract would revert. Nothing went out, so the relay's row is a
// failure that gives its slot back, never "unknown".
test("relay-send.js: the SDK's own refusal before signing ('would revert', 'fees are required') is marked `before`", async () => {
  for (const [message, kind] of [
    ["Transaction would revert: FeeValueMustBeNonZero (execution reverted)", "rejected"],
    ["Transaction would revert: TooFewValidatorsForAdmission (0x024e1a36)", "rejected"],
    ["fees are required on this chain: build them with estimateTransactionFees()", "rejected"],
  ]) {
    const sdk = {
      chains: { testnetBradbury: { id: 4221 } },
      createAccount: () => ({ address: RELAY_ADDRESS }),
      createClient: () => ({
        estimateTransactionFees: async () => ({ distribution: {}, feeValue: 1n }),
        writeContract: async () => { throw new Error(message); },
      }),
    };
    const relay = await openRelay({ key: RELAY_KEY, network: "bradbury", sdk });
    const e = await relay.send({ contract: CHECKS, method: "check_claim", args: CLAIM_ARGS }).catch((x) => x);
    assert.ok(e instanceof RelaySendError, message);
    assert.deepEqual([e.kind, e.before], [kind, true], message);
  }
  // Any other error of the sending call stays open: the transaction may be out.
  const sdk = {
    chains: { testnetBradbury: { id: 4221 } },
    createAccount: () => ({ address: RELAY_ADDRESS }),
    createClient: () => ({ estimateTransactionFees: async () => ({ distribution: {}, feeValue: 1n }), writeContract: async () => { throw new Error("fetch failed"); } }),
  };
  const relay = await openRelay({ key: RELAY_KEY, network: "bradbury", sdk });
  const e = await relay.send({ contract: CHECKS, method: "check_claim", args: CLAIM_ARGS }).catch((x) => x);
  assert.deepEqual([e.kind, e.before], ["network", false]);
});

test("lineOf: IPv6 counts by its /64, IPv4 by the whole address", () => {
  const same = ["2001:db8:1234:5678::1", "2001:0db8:1234:5678:ffff:ffff:ffff:ffff", "2001:DB8:1234:5678:0:0:0:28", "2001:db8:1234:5678::"];
  assert.deepEqual([...new Set(same.map(lineOf))], ["2001:db8:1234:5678::/64"]);
  assert.notEqual(lineOf("2001:db8:1234:5679::1"), lineOf("2001:db8:1234:5678::1"));
  assert.equal(lineOf("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(lineOf("::1"), "0:0:0:0::/64");
  assert.equal(lineOf("fe80::1%eth0"), "fe80:0:0:0::/64");
  assert.equal(lineOf("198.51.100.7"), "198.51.100.7");
  assert.notEqual(lineOf("198.51.100.7"), lineOf("198.51.100.8"));
  assert.equal(lineOf("::ffff:198.51.100.7"), "198.51.100.7");
  assert.equal(lineOf("64:ff9b::198.51.100.7"), "64:ff9b:0:0::/64");
  for (const odd of ["", "not an address", "1:2:3", "1::2::3", "g::1"]) assert.equal(lineOf(odd), odd);
});

test("the per address limit: hosts of one /64 share it, another /64 and IPv4 hosts do not", async () => {
  const w = relayWorld({ env: { RELAY_PER_ADDRESS_DAY: "2", RELAY_PER_VISITOR_DAY: "1" } });
  const from = (ip, n) => post(w, claimBody(n), { ip });
  assert.equal((await from("2001:db8:1:2::1", 1)).status, 200);
  assert.equal((await from("2001:db8:1:2::2", 2)).status, 200);
  const third = await from("2001:db8:1:2:aaaa::3", 3);
  assert.deepEqual([third.status, third.body.error], [429, "visitor_limit"]);
  assert.equal((await from("2001:db8:1:3::1", 4)).status, 200, "the neighbour's line is its own");
  assert.equal((await from("198.51.100.1", 5)).status, 200);
  assert.equal((await from("198.51.100.2", 6)).status, 200);
  assert.equal((await from("198.51.100.3", 7)).status, 200, "IPv4 hosts are counted one by one");
});

test("the proof is forwarded in its canonical form whatever surrounded it in the request", async () => {
  const sig = await signProof("make_promise", PROMISE_ARGS);
  for (const [i, wrapped] of ["﻿" + sig, ` ${sig}\n`, sig.toUpperCase().replace(/^0X/, "0x").replace(/:0X/g, ":0x"), " " + sig + " "].entries()) {
    resetState();
    const w = relayWorld();
    const r = await post(w, { method: "make_promise", args: PROMISE_ARGS, sig: wrapped });
    assert.equal(r.status, 200, `case ${i}`);
    assert.equal(w.relay.sends[0].args[4], sig, `case ${i}`);
    assert.match(w.relay.sends[0].args[4], /^0x[0-9a-f]{40}:[0-9]{13}:0x[0-9a-f]{130}$/);
  }
  // A settle without a proof still carries the empty string.
  resetState();
  const w = relayWorld();
  const r = await post(w, { method: "settle_promise", args: [100001, []] });
  if (r.status === 200) assert.equal(w.relay.sends[0].args[2], "");
});
