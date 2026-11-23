// Independent security review of the relay (reviewer file). Each test states the property that
// should hold; a failing test is a proven defect.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { resetState } from "../worker/api.js";
import { CHECKS, PROMISES, PROMISE_ARGS, claimBody, hashOf, post, relayWorld, signProof, call } from "./fixtures/relay-helpers.mjs";

beforeEach(() => resetState());
const rows = (w) => w.db.all("SELECT * FROM relay ORDER BY id");

test("REVIEW per address: one IPv6 /64 (a single home line) cannot use more than the per address limit", async () => {
  const w = relayWorld({ env: { RELAY_DAILY_CAP: "40", RELAY_PER_VISITOR_DAY: "2", RELAY_PER_ADDRESS_DAY: "5" } });
  let ok = 0;
  for (let i = 0; i < 40; i++) {
    const r = await post(w, claimBody(i), { ip: `2001:db8:1234:5678::${(i + 1).toString(16)}` });
    if (r.status === 200) ok++;
  }
  assert.ok(ok <= 5, `one /64 sent ${ok} relayed transactions, the per address limit is 5 (daily cap 40)`);
});

test("REVIEW cap: a send that outlives the send timeout but reaches the network still counts against the cap", async () => {
  const w = relayWorld({ env: { RELAY_DAILY_CAP: "3", RELAY_PER_VISITOR_DAY: "50", RELAY_PER_ADDRESS_DAY: "50" }, timing: { pollMs: 2, sendMs: 20 } });
  let broadcast = 0;
  w.relay.onSend = async () => {
    await new Promise((r) => setTimeout(r, 60)); // slow RPC: the SDK returns after the Worker gave up
    broadcast++;
    return { hash: hashOf(broadcast), fee_wei: "100000000000000000" };
  };
  const answers = [];
  for (let i = 0; i < 8; i++) answers.push((await post(w, claimBody(i))).body.error || "ok");
  await new Promise((r) => setTimeout(r, 200));
  const counted = rows(w).filter((r) => r.state === "sent").length;
  assert.ok(broadcast <= 3, `cap 3, but ${broadcast} transactions were broadcast (rows counted as sent: ${counted}; answers: ${answers.join(",")})`);
});

test("REVIEW same request retried after a timed out send is not sent twice", async () => {
  const w = relayWorld({ timing: { pollMs: 2, sendMs: 20 } });
  let broadcast = 0;
  w.relay.onSend = async () => {
    await new Promise((r) => setTimeout(r, 60));
    broadcast++;
    return { hash: hashOf(broadcast), fee_wei: "1" };
  };
  const a = await post(w, claimBody("same"));
  await new Promise((r) => setTimeout(r, 100));
  const b = await post(w, claimBody("same")); // what the site's withRetry does on "unavailable"
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(broadcast, 1, `the same request was broadcast ${broadcast} times (answers ${a.body.error}, ${b.body.error})`);
});

test("REVIEW proof whitespace: what the Worker accepts and forwards is what the contract can read", async () => {
  const w = relayWorld();
  const sig = await signProof("make_promise", PROMISE_ARGS);
  const r = await post(w, { method: "make_promise", args: PROMISE_ARGS, sig: "\uFEFF" + sig });
  // Python's str.strip() does not remove U+FEFF, so the contract answers bad_proof for this argument.
  if (r.status === 200) assert.equal(w.relay.sends[0].args[4], sig, `forwarded with the BOM: ${JSON.stringify(w.relay.sends[0].args[4].slice(0, 6))}`);
});

test("REVIEW (expected to pass) only the five methods, only the configured contracts, no cross origin", async () => {
  const w = relayWorld();
  const bad = [
    { method: "__proto__", args: [] }, { method: "constructor", args: [] }, { method: "toString", args: [] },
    { method: "stats", args: [] }, { method: "transfer", args: [] }, { method: "check_claim ", args: claimBody().args },
    { ...claimBody(), contract: "0x" + "ab".repeat(20) }, { ...claimBody(), value: 5 }, { ...claimBody(), to: "0x" + "ab".repeat(20) },
    { method: ["check_claim"], args: claimBody().args }, { method: "check_claim", args: { 0: "x".repeat(20), 1: [], 2: false, length: 3 } },
    { method: "check_claim", args: [...claimBody().args, "extra"] }, { method: "check_claim", args: [claimBody().args[0], [], false], sig: "x" },
    { method: "verify_handle", args: [100001, "https://x.com/a/status/1"], sig: "x" },
    { method: "make_promise", args: PROMISE_ARGS }, { method: "make_promise", args: PROMISE_ARGS, sig: " " },
    { method: "settle_promise", args: [1e21, []] }, { method: "settle_promise", args: ["100001", []] }, { method: "settle_promise", args: [100001.5, []] },
    { method: "check_claim", args: ["x".repeat(2001), [], false] }, { method: "check_claim", args: [claimBody().args[0], ["https://a.example", "https://b.example", "https://c.example", "https://d.example"], false] },
    { method: "check_claim", args: [claimBody().args[0], [], "true"] },
  ];
  for (const b of bad) {
    const r = await post(w, b);
    assert.ok(r.status >= 400 && r.status < 500, `${JSON.stringify(b).slice(0, 80)} -> ${r.status}`);
  }
  assert.equal(w.relay.sends.length, 0);
  for (const origin of ["https://evil.example", "null", "http://worker.test", "https://worker.test.evil.example"]) {
    const r = await post(w, claimBody("o"), { headers: { origin, "content-type": "text/plain" } });
    assert.equal(r.status, 403, origin);
  }
  assert.equal(w.relay.sends.length, 0);
  const ok = await post(w, claimBody("fine"));
  assert.equal(ok.status, 200);
  assert.equal(w.relay.sends[0].contract, CHECKS);
  const text = JSON.stringify(ok.body) + JSON.stringify([...ok.res.headers]);
  assert.ok(!/33{20}/.test(text));
  const g = await call(w, "/api/relay");
  assert.ok(g.status >= 400);
});

test("REVIEW (expected to pass) forged and replayed maker proofs never reach a send", async () => {
  const w = relayWorld();
  const other = [...PROMISE_ARGS]; other[1] += " and more";
  const cases = [
    await signProof("make_promise", other),
    await signProof("settle_promise", PROMISE_ARGS).catch(() => "x"),
    await signProof("make_promise", PROMISE_ARGS, { chainId: 61999 }),
    await signProof("make_promise", PROMISE_ARGS, { contract: CHECKS }),
    await signProof("make_promise", PROMISE_ARGS, { at: Date.now() - 6 * 60e3 }),
    await signProof("make_promise", PROMISE_ARGS, { at: Date.now() + 3 * 60e3 }),
  ];
  // high s twin and a named maker that did not sign
  const good = await signProof("make_promise", PROMISE_ARGS);
  const [maker, at, s] = good.split(":");
  const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const hi = (N - BigInt("0x" + s.slice(66, 130))).toString(16).padStart(64, "0");
  const v = parseInt(s.slice(130), 16);
  cases.push(`${maker}:${at}:${s.slice(0, 66)}${hi}${(v === 27 ? 28 : 27).toString(16)}`);
  cases.push(`0x${"12".repeat(20)}:${at}:${s}`);
  cases.push(`${maker}:${Number(at) + 1}:${s}`);
  for (const sig of cases) {
    const r = await post(w, { method: "make_promise", args: PROMISE_ARGS, sig });
    assert.equal(r.status, 400, sig.slice(0, 60));
  }
  assert.equal(w.relay.sends.length, 0);
  const r = await post(w, { method: "make_promise", args: PROMISE_ARGS, sig: good });
  assert.equal(r.status, 200);
  assert.equal(w.relay.sends[0].contract, PROMISES);
});
