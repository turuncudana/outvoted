// The site on a network with fees (Testnet Bradbury): writes go to the Worker's relay instead of
// being signed and sent by the browser (docs/relay-design.md part C). Nothing here touches a
// network: /api/relay, /api/tx and /api/ingest are stubs, and the studionet path gets a stub writer.
//
// The maker proof vectors are the ones in docs/relay-design.md 1.4 (eth_account and viem agree).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import { verifyMessage } from "viem";

// Browser storage in memory, before anything reads it. The key is vector key 1.
const KEY = "0x" + "11".repeat(32);
const ADDRESS = "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A";
const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};
Object.defineProperty(globalThis, "localStorage", { value: memoryStorage(), configurable: true, writable: true });
localStorage.setItem("verdict.key", KEY);

const { relayWrite, blockFor, blockedByConfig, bannerKey, RELAY_BLOCK, IN_PROGRESS } = await import("../src/relay.js");
const { LOCK } = await import("../worker/relay.js");
const { writeRequest, classifyProbe, readLive, resetProbe } = await import("../src/chain.js");
const { normalizeConfig, RELAY_TIMEOUT_MS } = await import("../src/api.js");
const { describe, AppError, KNOWN_CODES, CONTRACT_CODES } = await import("../src/errors.js");
const { L, UI } = await import("../src/copy.js");
const { watchTx } = await import("../src/wait.js");
const { apiRpc, outcomeOf, ingestBudget, ingestOutcome, renderWait } = await import("../src/views/tx.js");
const { liveHtml } = await import("../src/views/check.js");
const { renderHow } = await import("../src/views/how.js");
const { renderLegal } = await import("../src/views/legal.js");
const { parseProof, proofMessage, contractsOf } = await import("../shared/relay.js");

const CHECKS = "0x51F09F54aCc40Be4776Eeb2c93b5001757459ad2";
const PROMISES = "0x8DA927F27DB06371C078b4ABa32DCB33cA3e437a";
const PROOF = { chain_id: 4221, contract: PROMISES.toLowerCase() };
const HASH = "0x9ea6f9bdb5c8c1930c382d833315f69ed7e30ddfd3dd32333a4d7a64c6b5fdff";

// /api/config as the Worker sends it on Bradbury with an open relay (docs/relay-design.md 3.4).
const bradbury = (over = {}) =>
  normalizeConfig({
    network: "bradbury", contract: CHECKS, contracts: { checks: CHECKS, promises: PROMISES }, gen: "b1",
    relay: { enabled: true, open: true, reason: "", daily_cap: 200, per_visitor: 10 }, proof: PROOF, ...over,
  });
const studionet = () => normalizeConfig({ network: "studionet", contract: CHECKS, gen: "s3" });

const V1 = {
  args: ["jack", "I will publish the source code under an open licence", "https://example.org/proof", "2026-12-31"],
  at: 1794480000000,
  message:
    "Outvoted maker proof 1\nchain 4221\ncontract 0x8da927f27db06371c078b4aba32dcb33ca3e437a\nmethod make_promise\nargs c16a075d740f15c7e9652a082454ec8a101baf82e3587f38cb221191995cca0e\nat 1794480000000",
  signature: "0x92e3bc1c5acd902c47238536952d42195c8501dd3e962b47808fb505ff7300500c71880dcdfdf16f3e4b3179f449b420936f7965fb14e9e5f521e3966b4e1eb01c",
};
V1.proof = `${ADDRESS.toLowerCase()}:${V1.at}:${V1.signature}`;
const V2 = {
  args: [100001, ["https://example.org/more"]],
  at: 1794480000001,
  signature: "0xbcc2f59207d84bdf370fe6f0aa804a2b90b10184147d85482697adc3bb55707b15ff70f53ae83177adc9f60b6db4af47440f6b4ffdc6adfd985355463b2c3c8e1c",
};

// A writer like src/write.js, signing with vector key 1; it counts how often it is loaded.
function stubWriter() {
  const account = privateKeyToAccount(KEY);
  const signed = [];
  const w = { loads: 0, signed };
  w.load = async () => {
    w.loads++;
    return { address: () => account.address, signProof: async (message) => (signed.push(message), account.signMessage({ message })) };
  };
  return w;
}
// POST /api/relay answering from a list (the last answer repeats); records the bodies.
function stubRelay(answers) {
  const bodies = [];
  let i = 0;
  const post = async (body) => {
    bodies.push(structuredClone(body));
    const a = answers[Math.min(i++, answers.length - 1)];
    return typeof a === "function" ? a(body) : a;
  };
  return { post, bodies };
}
const ok200 = { ok: true, status: 200, data: { hash: HASH, method: "x", contract: CHECKS, duplicate: false, left: { visitor: 9, day: 187 } } };
const refusal = (status, error, extra = {}) => ({ ok: false, status, data: { error, message: `${error}: a sentence from the Worker.`, ...extra } });
const noSleep = async () => {};

test("relayWrite: a promise carries the maker proof of design vector 1, signed by the browser key", async () => {
  const w = stubWriter();
  const r = stubRelay([ok200]);
  const hash = await relayWrite("make_promise", V1.args, bradbury(), { sign: true, loadWriter: w.load, post: r.post, now: () => V1.at });
  assert.equal(hash, HASH);
  assert.deepEqual(w.signed, [V1.message], "the signed text, line for line");
  assert.deepEqual(r.bodies, [{ method: "make_promise", args: V1.args, sig: V1.proof }]);
  // The method's own arguments are sent as they are: the Worker appends the proof for the contract.
  assert.equal(r.bodies[0].args.length, 4);
});

test("the real browser key module signs the same bytes (src/write.js signProof, genlayer-js 1.1.8)", async () => {
  const write = await import("../src/write.js");
  assert.equal(write.address(), ADDRESS);
  assert.equal(await write.signProof(V1.message), V1.signature);
  assert.equal(localStorage.getItem("verdict.addr"), ADDRESS.toLowerCase());
});

test("relayWrite: a maker's settle is signed over the id and the links (vector 2); anyone else sends an empty proof", async () => {
  const w = stubWriter();
  const r = stubRelay([ok200]);
  await relayWrite("settle_promise", V2.args, bradbury(), { sign: true, loadWriter: w.load, post: r.post, now: () => V2.at });
  assert.deepEqual(r.bodies[0], { method: "settle_promise", args: V2.args, sig: `${ADDRESS.toLowerCase()}:${V2.at}:${V2.signature}` });

  const other = stubWriter();
  const plain = stubRelay([ok200]);
  await relayWrite("settle_promise", V2.args, bradbury(), { sign: false, loadWriter: other.load, post: plain.post });
  assert.deepEqual(plain.bodies[0], { method: "settle_promise", args: V2.args, sig: "" });
  assert.equal(other.loads, 0, "no key is needed to ask for a check of someone else's promise");
});

test("relayWrite: checks and handle checks never load the SDK and never sign, whatever the caller asks", async () => {
  for (const [fn, args] of [
    ["check_claim", ["The Eiffel Tower is in Berlin", [], false]],
    ["check_post", ["https://x.com/jack/status/20", ["https://example.org/a"], true]],
    ["verify_handle", [100001, "https://x.com/jack/status/20"]],
  ]) {
    const w = stubWriter();
    const r = stubRelay([ok200]);
    assert.equal(await relayWrite(fn, args, bradbury(), { sign: true, loadWriter: w.load, post: r.post }), HASH);
    assert.equal(w.loads, 0, fn);
    assert.deepEqual(r.bodies, [{ method: fn, args }], fn);
  }
});

test("relayWrite: a clock that is off signs once more with the Worker's time, and only once", async () => {
  const w = stubWriter();
  const workerNow = V1.at + 3600000;
  const r = stubRelay([refusal(400, "proof_expired", { now: workerNow }), ok200]);
  assert.equal(await relayWrite("make_promise", V1.args, bradbury(), { sign: true, loadWriter: w.load, post: r.post, now: () => V1.at }), HASH);
  assert.equal(r.bodies.length, 2);
  assert.equal(parseProof(r.bodies[0].sig).at, V1.at);
  const again = parseProof(r.bodies[1].sig);
  assert.equal(again.at, workerNow);
  const message = await proofMessage({ chainId: 4221, contract: PROMISES, method: "make_promise", args: V1.args, at: workerNow });
  assert.equal(await verifyMessage({ address: ADDRESS, message, signature: again.signature }), true);

  const stuck = stubRelay([refusal(400, "proof_expired", { now: workerNow })]);
  await assert.rejects(
    relayWrite("make_promise", V1.args, bradbury(), { sign: true, loadWriter: stubWriter().load, post: stuck.post, now: () => V1.at, sleep: noSleep }),
    (e) => e.code === "proof_expired",
  );
  assert.equal(stuck.bodies.length, 2, "one new signature, then the error");
  // Without the Worker's clock there is nothing to sign again with.
  const blind = stubRelay([refusal(400, "proof_expired")]);
  await assert.rejects(relayWrite("make_promise", V1.args, bradbury(), { sign: true, loadWriter: stubWriter().load, post: blind.post, sleep: noSleep }), (e) => e.code === "proof_expired");
  assert.equal(blind.bodies.length, 1);
});

test("relayWrite: only a dropped connection and a busy relay are tried again (three times in all); a failed send is the visitor's call", async () => {
  const claim = ["check_claim", ["The Eiffel Tower is in Berlin", [], false], bradbury()];
  const waits = [];
  const sleep = async (ms) => void waits.push(ms);

  let r = stubRelay([{ ok: false, status: 0, data: null }, refusal(503, "relay_busy"), ok200]);
  assert.equal(await relayWrite(...claim, { post: r.post, sleep }), HASH);
  assert.equal(r.bodies.length, 3);
  assert.deepEqual(waits, [1500, 3000]);
  assert.deepEqual(r.bodies[0], r.bodies[2], "the same request each time: the Worker answers a repeat with the same transaction");

  // One click is one transaction: after these answers a transaction may be on its way.
  r = stubRelay([refusal(502, "send_failed")]);
  await assert.rejects(relayWrite(...claim, { post: r.post, sleep: noSleep }), (e) => e.code === "send_failed" && !e.retryable);
  assert.equal(r.bodies.length, 1);

  r = stubRelay([refusal(503, "unavailable")]);
  await assert.rejects(relayWrite(...claim, { post: r.post, sleep: noSleep }), (e) => e.code === "network" && !e.retryable);
  assert.equal(r.bodies.length, 1);

  r = stubRelay([refusal(503, "relay_busy")]);
  await assert.rejects(relayWrite(...claim, { post: r.post, sleep: noSleep }), (e) => e.code === "relay_busy");
  assert.equal(r.bodies.length, 3);

  // in_progress: the Worker is still sending this request. The site waits and asks again, and
  // takes the transaction when the Worker has it.
  const pauses = [];
  r = stubRelay([refusal(409, "in_progress"), refusal(409, "in_progress"), ok200]);
  assert.equal(await relayWrite(...claim, { post: r.post, sleep: async (ms) => void pauses.push(ms) }), HASH);
  assert.equal(r.bodies.length, 3);
  assert.deepEqual(pauses, [IN_PROGRESS.everyMs, IN_PROGRESS.everyMs]);
  assert.deepEqual(r.bodies[0], r.bodies[2]);
  // It asks for 90 s at most (longer than the Worker can hold a request), then says so.
  assert.ok(IN_PROGRESS.everyMs * IN_PROGRESS.tries >= 90000);
  assert.ok(RELAY_TIMEOUT_MS > LOCK.waitMs + LOCK.sendMs, "the browser waits longer than the Worker can hold a request");
  r = stubRelay([refusal(409, "in_progress")]);
  await assert.rejects(relayWrite(...claim, { post: r.post, sleep: noSleep }), (e) => e.code === "in_progress");
  assert.equal(r.bodies.length, IN_PROGRESS.tries + 1);

  r = stubRelay([{ ok: false, status: 0, data: null }]);
  await assert.rejects(relayWrite(...claim, { post: r.post, sleep: noSleep }), (e) => e.code === "network");
  assert.equal(r.bodies.length, 3);

  for (const [status, code] of [[429, "daily_cap"], [429, "visitor_limit"], [503, "relay_low_balance"], [503, "paused"], [400, "bad_args"]]) {
    r = stubRelay([refusal(status, code)]);
    await assert.rejects(relayWrite(...claim, { post: r.post, sleep: noSleep }), (e) => e instanceof AppError);
    assert.equal(r.bodies.length, 1, `${code} is not sent again`);
  }
  // An answer without a transaction id is never taken for one.
  r = stubRelay([{ ok: true, status: 200, data: { hash: "not a hash" } }]);
  await assert.rejects(relayWrite(...claim, { post: r.post, sleep: noSleep }), (e) => e.code === "unknown");
  // The id comes back lowercase.
  r = stubRelay([{ ok: true, status: 200, data: { hash: HASH.toUpperCase().replace("0X", "0x") } }]);
  assert.equal(await relayWrite(...claim, { post: r.post }), HASH);
});

// The words of docs/relay-design.md 4.3, as the page shows them.
const RELAY_COPY = {
  visitor_limit: ["That's all for today", "You have used today's free requests. This site pays the network fee for each one. Try again tomorrow.", 429],
  daily_cap: ["Today's requests are used up", "This site pays the network fee for every request and has reached today's limit. Try again after midnight UTC.", 429],
  relay_low_balance: ["Paused for a top-up", "This site pays the network fee for you and its balance needs a top-up. Please try again later.", 503],
  relay_unconfigured: ["Not available right now", "New requests are switched off on this site for now. Results you already have still work.", 503],
  relay_off: ["Not available right now", "This site could not send the request for you. Reload the page and try again.", 404],
  relay_busy: ["One moment", "Many requests arrived at once. Try again in a few seconds.", 503],
  in_progress: ["Already on its way", "This request is still being sent, and the network has not confirmed it yet. Wait a minute before trying again.", 409],
  send_failed: ["The network did not take it", "GenLayer's test network did not accept the request, so nothing was recorded. Try again in a minute.", 502],
  bad_proof: ["We could not confirm it is you", "This browser's key did not match the request. Reload the page and try again from the browser that made the promise.", 400],
  proof_required: ["We could not confirm it is you", "This browser's key did not match the request. Reload the page and try again from the browser that made the promise.", 400],
  proof_expired: ["That took too long", "The request was signed too long ago. Try again.", 400],
  proof_used: ["Already sent", "This request was sent before. Open your promises to see it.", 409],
};

test("every relay error code reaches the page with its own words and a next step", async () => {
  for (const [code, [title, body, status]] of Object.entries(RELAY_COPY)) {
    assert.ok(KNOWN_CODES.has(code), `${code} is a known code`);
    const r = stubRelay([refusal(status, code)]);
    const err = await relayWrite("check_claim", ["The Eiffel Tower is in Berlin", [], false], bradbury(), { post: r.post, sleep: noSleep }).catch((e) => e);
    const d = describe(err, { method: "check_claim" });
    assert.deepEqual([d.code, d.title, d.body], [code, title, body], code);
    assert.ok(d.actions.length > 0, code);
    assert.ok(!d.body.includes("a sentence from the Worker"), "the page uses its own words");
    assert.ok(!(d.title + d.body).includes(String.fromCharCode(0x2014)), "no em dash");
  }
  for (const code of ["bad_proof", "proof_expired", "proof_used"]) assert.ok(CONTRACT_CODES.includes(code), `the contract raises ${code} too`);
  const next = (code) => describe(new AppError(code)).actions;
  for (const code of ["visitor_limit", "daily_cap", "relay_low_balance", "relay_unconfigured"]) assert.deepEqual(next(code), ["home"], code);
  for (const code of ["relay_busy", "in_progress", "send_failed", "proof_expired"]) assert.deepEqual(next(code), ["retry", "home"], code);
  for (const code of ["bad_proof", "proof_required"]) assert.deepEqual(next(code), ["back", "home"], code);
  assert.deepEqual(next("proof_used"), ["back"]);
});

test("a rule the Worker already knows comes back with the contract's own code, and reads as on studionet", async () => {
  const cases = [
    ["promise_limit", "promise_limit: One promise every 10 minutes.", "promise_limit"],
    ["cooldown", "cooldown: This promise was checked recently.", "cooldown"],
    ["maker_only", "maker_only: Only the maker can add links before the deadline.", "maker_only"],
    ["bad_deadline", "bad_deadline: The deadline is in the past.", "bad_deadline"],
    ["already_settled", "already_settled: This promise is settled.", "already_settled"],
    ["no_handle", "This promise has no X handle to verify.", "no_handle"],
    ["no_handle", "An X handle is 1 to 15 letters, digits or underscores.", "bad_handle"],
    ["bad_url", "Links to X cannot be used as proof.", "bad_url_x"],
  ];
  for (const [error, message, want] of cases) {
    const r = stubRelay([{ ok: false, status: 409, data: { error, message } }]);
    const err = await relayWrite("settle_promise", [100001, []], bradbury(), { post: r.post, sleep: noSleep }).catch((e) => e);
    const d = describe(err, { method: "settle_promise" });
    assert.equal(d.code, want);
    assert.equal(d.title, UI[`err.${want}.title`]);
    assert.equal(r.bodies.length, 1);
  }
});

// ------------------------------------------------------------------ writeRequest

// fetch as the browser has it, answering by path; records every request.
function withFetch(answer, run) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), method: init.method || "GET", body });
    const a = await answer(String(url), body);
    return { ok: a.status >= 200 && a.status < 300, status: a.status, headers: { get: () => null }, text: async () => JSON.stringify(a.data) };
  };
  return Promise.resolve(run(calls)).finally(() => {
    globalThis.fetch = real;
    resetProbe();
  });
}

test("writeRequest on a network with fees: one POST to /api/relay, no RPC call, no SDK for a check", async () => {
  await withFetch(
    () => ({ status: 200, data: ok200.data }),
    async (calls) => {
      const writer = { loads: 0 };
      const loader = async () => (writer.loads++, { send: async () => assert.fail("the browser must not send on a network with fees") });
      const hash = await writeRequest("check_claim", ["The Eiffel Tower is in Berlin", [], false], bradbury(), { loader });
      assert.equal(hash, HASH);
      assert.deepEqual(calls, [{ url: "/api/relay", method: "POST", body: { method: "check_claim", args: ["The Eiffel Tower is in Berlin", [], false] } }]);
      assert.equal(writer.loads, 0);
    },
  );
});

test("writeRequest on a network with fees: a promise is signed by this browser's key and sent through the relay", async () => {
  await withFetch(
    () => ({ status: 200, data: ok200.data }),
    async (calls) => {
      const before = Date.now();
      assert.equal(await writeRequest("make_promise", V1.args, bradbury(), { sign: true }), HASH);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "/api/relay");
      assert.deepEqual(calls[0].body.args, V1.args);
      const proof = parseProof(calls[0].body.sig);
      assert.equal(proof.maker, ADDRESS.toLowerCase());
      assert.ok(proof.at >= before && proof.at <= Date.now());
      const message = await proofMessage({ chainId: 4221, contract: PROMISES, method: "make_promise", args: V1.args, at: proof.at });
      assert.equal(await verifyMessage({ address: ADDRESS, message, signature: proof.signature }), true);
      // Bound to the promises contract and the chain: the same signature is nothing elsewhere.
      const elsewhere = await proofMessage({ chainId: 4221, contract: CHECKS, method: "make_promise", args: V1.args, at: proof.at });
      assert.equal(await verifyMessage({ address: ADDRESS, message: elsewhere, signature: proof.signature }), false);
    },
  );
  // Without the proof domain from /api/config nothing can be signed, and nothing is sent.
  await withFetch(
    () => ({ status: 200, data: ok200.data }),
    async (calls) => {
      await assert.rejects(writeRequest("make_promise", V1.args, bradbury({ proof: null }), { sign: true }), (e) => e.code === "relay_unconfigured");
      assert.deepEqual(calls, []);
    },
  );
});

test("writeRequest on studionet is unchanged: probe, then the browser's own SDK send, never the relay", async () => {
  await withFetch(
    (url, body) => {
      if (body?.method === "eth_chainId") return { status: 200, data: { jsonrpc: "2.0", id: body.id, result: "0xf22f" } };
      if (body?.method === "sim_getFeeConfig") return { status: 200, data: { jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found: sim_getFeeConfig" } } };
      return { status: 500, data: {} };
    },
    async (calls) => {
      const sent = [];
      const loader = async () => ({ send: async (config, fn, args) => (sent.push([config.contract, fn, args]), HASH) });
      const relay = async () => assert.fail("studionet needs no relay");
      const config = studionet();
      assert.equal(await writeRequest("make_promise", V1.args, config, { sign: true, loader, relay }), HASH);
      assert.deepEqual(sent, [[CHECKS, "make_promise", V1.args]], "four arguments, as the contract live on studionet takes them");
      assert.deepEqual(calls.map((c) => [c.url, c.body.method]).sort(), [["https://studio.genlayer.com/api", "eth_chainId"], ["https://studio.genlayer.com/api", "sim_getFeeConfig"]]);
      assert.ok(!calls.some((c) => c.url.includes("/api/relay")));
      // The relay keys in the config default to off there.
      assert.deepEqual(config.relay, { enabled: false, open: false, reason: "" });
      assert.equal(config.proof, null);
      assert.deepEqual(config.contracts, { checks: CHECKS, promises: CHECKS });
    },
  );
});

test("site config: two contracts, the relay's state and the proof domain come from /api/config with safe defaults", () => {
  const b = bradbury();
  assert.equal(b.contract, CHECKS);
  assert.deepEqual(b.contracts, { checks: CHECKS, promises: PROMISES });
  assert.deepEqual(b.relay, { enabled: true, open: true, reason: "" });
  assert.deepEqual(b.proof, PROOF);
  assert.deepEqual(normalizeConfig({ network: "bradbury", proof: { chain_id: "4221", contract: PROMISES } }).proof, PROOF, "lowercase, a number");
  const old = normalizeConfig({ network: "bradbury", contract: CHECKS });
  assert.deepEqual(old.contracts, { checks: CHECKS, promises: CHECKS });
  assert.deepEqual(old.relay, { enabled: false, open: false, reason: "" });
  assert.equal(old.proof, null);
  // Without a relay a network with fees still blocks; with one the probe (never run by the browser there) passes.
  assert.equal(classifyProbe({ chainId: "0x107d" }, old).reason, "fees_required");
  assert.equal(classifyProbe({ chainId: "0x107d" }, b).stack, "relay");
  assert.deepEqual(contractsOf({ CONTRACT: CHECKS, CONTRACT_PROMISES: PROMISES }), { checks: CHECKS, promises: PROMISES, split: true });
});

// ------------------------------------------------------------------ banners

test("the banner says why new requests are off: paused, switched off, out of funds, or today's limit", () => {
  const closed = (reason, extra = {}) => bradbury({ relay: { enabled: true, open: false, reason }, ...extra });
  assert.equal(blockedByConfig(bradbury()), "");
  assert.equal(blockedByConfig(closed("paused", { writes_paused: true })), "paused");
  assert.equal(blockedByConfig(closed("paused")), "paused");
  assert.equal(blockedByConfig(closed("relay_unconfigured")), "relay_off");
  assert.equal(blockedByConfig(closed("relay_low_balance")), "relay_empty");
  assert.equal(blockedByConfig(closed("daily_cap")), "relay_cap");
  assert.equal(blockedByConfig(closed("")), "relay_off", "a Worker without a relay on a network with fees");
  // Until /api/config has answered nothing is known, so nothing is claimed.
  assert.equal(blockedByConfig(normalizeConfig({})), "");
  assert.equal(blockedByConfig({ ...closed("daily_cap"), loaded: false }), "");
  // Studionet: only the pause switch.
  assert.equal(blockedByConfig(studionet()), "");
  assert.equal(blockedByConfig(normalizeConfig({ network: "studionet", writes_paused: true })), "paused");

  const text = (state) => L(bannerKey(state));
  assert.equal(text("paused"), "New requests are paused for a moment. Results you already have still work.");
  assert.equal(text("maintenance"), "GenLayer's test network is being upgraded, so new requests are paused. Results you already have still work.");
  assert.equal(text("relay_off"), "New requests are switched off on this site for now. Results you already have still work.");
  assert.equal(text("relay_empty"), "New requests are paused: this site pays the network fee for you and its balance needs a top-up. Results you already have still work.");
  assert.equal(text("relay_cap"), "Today's free requests are used up. New requests open again after midnight UTC. Results you already have still work.");
  assert.equal(bannerKey("something else"), "banner.paused");
  // On a network with fees the "being upgraded" banner is never the answer to a closed relay.
  for (const reason of Object.keys(RELAY_BLOCK)) assert.notEqual(blockedByConfig(closed(reason)), "maintenance");

  // A write that fails with one of these raises the same banner; a visitor's own limit does not.
  assert.equal(blockFor("daily_cap"), "relay_cap");
  assert.equal(blockFor("relay_low_balance"), "relay_empty");
  assert.equal(blockFor("relay_unconfigured"), "relay_off");
  assert.equal(blockFor("paused"), "paused");
  assert.equal(blockFor("maintenance"), "maintenance");
  for (const code of ["visitor_limit", "relay_busy", "in_progress", "send_failed", "bad_proof", "network"]) assert.equal(blockFor(code), "", code);
});

test("submitWrite: a relay refusal that holds for everyone raises its banner; the job's sign flag reaches the relay", async () => {
  const { submitWrite } = await import("../src/submit.js");
  const run = async (answer, job) => {
    const seen = { blocked: [], toasts: [], errors: [], navigated: [] };
    const config = bradbury();
    const ctx = {
      L, config, ready: Promise.resolve(config), navigate: (p) => seen.navigated.push(p),
      setBlocked: (c) => seen.blocked.push(c), toast: (t, o) => seen.toasts.push([t, !!o?.sticky]),
    };
    await withFetch(
      () => answer,
      async (calls) => {
        await submitWrite(job, ctx, { onError: (d) => seen.errors.push(d.code) });
        seen.calls = calls.filter((c) => c.url === "/api/relay");
      },
    );
    return seen;
  };
  const claim = { fn: "check_claim", args: ["The Eiffel Tower is in Berlin", [], false], preview: "The Eiffel Tower is in Berlin", back: "/" };

  const cap = await run({ status: 429, data: { error: "daily_cap", message: "Today's relayed requests are used up." } }, claim);
  assert.deepEqual([cap.errors, cap.blocked], [["daily_cap"], ["relay_cap"]]);
  const mine = await run({ status: 429, data: { error: "visitor_limit", message: "This visitor reached today's limit." } }, claim);
  assert.deepEqual([mine.errors, mine.blocked], [["visitor_limit"], []]);
  const empty = await run({ status: 503, data: { error: "relay_low_balance", message: "The relay's balance is low." } }, claim);
  assert.deepEqual(empty.blocked, ["relay_empty"]);

  const done = await run({ status: 200, data: ok200.data }, claim);
  assert.deepEqual(done.navigated, [`/t/${HASH}`]);
  assert.deepEqual(done.toasts, [["Sending your request...", true], ["", false]], "says it is on its way, then clears");

  const promise = await run({ status: 200, data: ok200.data }, { fn: "make_promise", args: V1.args, preview: V1.args[1], back: "/promises", sign: true });
  assert.equal(parseProof(promise.calls[0].body.sig).maker, ADDRESS.toLowerCase());
  const settle = await run({ status: 200, data: ok200.data }, { fn: "settle_promise", args: V2.args, preview: "x", back: "/p/100001", sign: false });
  assert.equal(settle.calls[0].body.sig, "");
});

test("the promise forms ask for a maker proof: always for a new promise, for a settle only by its maker", () => {
  const src = (f) => readFileSync(new URL(`../src/views/${f}`, import.meta.url), "utf8");
  assert.match(src("promises.js"), /fn: "make_promise",\s+args: checked\.args,[\s\S]{0,200}sign: true/);
  assert.match(src("promise.js"), /fn: "settle_promise", args: \[Number\(p\.id\), extra\][^\n]*sign: !!maker/);
  assert.match(src("promise.js"), /mountSettle\(el, p, ctx, state\?\.maker\)/);
  assert.doesNotMatch(src("promise.js"), /fn: "verify_handle"[^\n]*sign/);
  assert.doesNotMatch(src("home.js") + src("check.js"), /sign: /);
});

// ------------------------------------------------------------------ the wait screen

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
  return { timers, tick };
}

test("wait screen on a node network: the status comes from /api/tx, there is no transaction object, and it ends on the item", async () => {
  const answers = [
    { ok: false, status: 404, data: { error: "not_found" } },
    { ok: true, status: 200, data: { hash: HASH, status: "PENDING" } },
    { ok: true, status: 200, data: { hash: HASH, status: "PROPOSING" } },
    { ok: false, status: 503, data: { error: "unavailable" } },
    { ok: true, status: 200, data: { hash: HASH, status: "COMMITTING" } },
    { ok: true, status: 200, data: { hash: HASH, status: "ACCEPTED" } },
  ];
  const asked = [];
  let i = 0;
  const fetchTx = async (h) => (asked.push(h), answers[Math.min(i++, answers.length - 1)]);
  const c = clockwork();
  const updates = [];
  const errors = [];
  let done = null;
  watchTx(HASH, {
    rpcUrl: "https://rpc-bradbury.genlayer.com", rpc: apiRpc(fetchTx), timers: c.timers,
    onUpdate: (u) => updates.push(u.notFound ? "not found" : u.status),
    onError: (e) => errors.push(e.code),
    onDone: (d) => (done = d),
  });
  await c.tick(40);
  assert.deepEqual(updates, ["not found", "PENDING", "PROPOSING", "COMMITTING", "ACCEPTED"]);
  assert.deepEqual(errors, ["network"], "a Worker hiccup is a connection note, and polling goes on");
  assert.deepEqual(done, { status: "ACCEPTED", tx: null });
  assert.ok(asked.every((h) => h === HASH));
  // The adapter answers nothing but the status: the browser never asks for the transaction.
  assert.equal(await apiRpc(fetchTx)("u", "eth_getTransactionByHash", [HASH]), null);

  // The Worker names the item (it looked the id up after acceptance): open it.
  const ingest = async () => ({ ok: true, status: 200, data: { kind: "v", id: 100007, status: "ACCEPTED", provisional: true } });
  const out = await ingestOutcome(HASH, () => true, { ingest, wait: async () => {}, ...ingestBudget(bradbury()) });
  assert.deepEqual(outcomeOf({ status: "ACCEPTED", tx: null, out, fn: "check_claim" }), { ref: { kind: "v", id: 100007 }, method: "check_claim", flash: null });
  // A settle without a transaction object shows no result flash (the promise page reads the item).
  const settled = outcomeOf({ status: "ACCEPTED", tx: null, out: { ref: { kind: "p", id: 100001 } }, fn: "settle_promise" });
  assert.deepEqual(settled, { ref: { kind: "p", id: 100001 }, method: "settle_promise", flash: null });
  assert.deepEqual(outcomeOf({ status: "ACCEPTED", tx: null, out: { ref: { kind: "p", id: 100001 } }, fn: "verify_handle" }).flash, { verified: true });
  // Why nothing was recorded still comes from the Worker.
  const refused = { ok: false, status: 422, data: { error: "failed", status: "ACCEPTED", message: "forecast: That is a prediction." } };
  const bad = await ingestOutcome(HASH, () => true, { ingest: async () => refused, wait: async () => {} });
  assert.equal(outcomeOf({ status: "ACCEPTED", tx: null, out: bad, fn: "check_claim" }).error.code, "forecast");
  assert.equal(outcomeOf({ status: "UNDETERMINED", tx: null, out: {}, fn: "check_claim" }).error.code, "no_majority");
  // Accepted, but the Worker has not found the item in time: not a failure.
  assert.deepEqual(outcomeOf({ status: "ACCEPTED", tx: null, out: {}, fn: "check_claim" }), { late: true });
  assert.equal(L("wait.late"), "The network finished this request, but the result is not on this site yet. Reload this page in a minute.");
});

test("the Worker gets longer to name a new item on a node network; studionet keeps its budget", async () => {
  assert.deepEqual(ingestBudget(bradbury()), { tries: 20, budgetMs: 180000 });
  assert.deepEqual(ingestBudget(studionet()), {});
  // 503 "the contract did not return this item yet" is asked again, up to the node budget.
  let n = 0;
  const notYet = async () => (n++, { ok: false, status: 503, data: { error: "unavailable", message: "The contract did not return this item yet." }, retryAfter: 0 });
  assert.deepEqual(await ingestOutcome(HASH, () => true, { ingest: notYet, wait: async () => {}, ...ingestBudget(bradbury()) }), {});
  assert.equal(n, 20);
  n = 0;
  await ingestOutcome(HASH, () => true, { ingest: notYet, wait: async () => {}, ...ingestBudget(studionet()) });
  assert.equal(n, 8);
});

test("progress text is honest about the time: one to three minutes on a node network, under 2 minutes on studionet", () => {
  const node = renderWait({ hash: HASH, fn: "check_post", explorer: "https://explorer-bradbury.genlayer.com", node: true }, { L });
  // No number of validators: live panels vary in size.
  assert.ok(node.includes("Usually one to three minutes: a panel of validators on GenLayer&#39;s test network checks every request."), node);
  assert.ok(!/\b(?:five|5) validators\b/i.test(node), node);
  assert.ok(!node.includes("Usually under 2 minutes"));
  assert.ok(node.includes(`https://explorer-bradbury.genlayer.com/tx/${HASH}`), "the explorer link stays");
  const studio = renderWait({ hash: HASH, fn: "check_post", explorer: "https://explorer-studio.genlayer.com" }, { L });
  assert.ok(studio.includes("Usually under 2 minutes, longer if others are in line."));
  assert.ok(!studio.includes("one to three minutes"));
  assert.equal(L("wait.sending"), "Sending your request...");
});

// ------------------------------------------------------------------ pages

test("on a node network the page never offers a live read of the contract from the browser", async () => {
  const item = { id: 100001, gen: "b1", kind: "v" };
  assert.equal(liveHtml(item, { L, config: bradbury() }), "");
  assert.equal(await readLive(bradbury(), "v", 100001), null);
  const s = normalizeConfig({ network: "studionet", contract: CHECKS, gen: "b1" });
  assert.ok(liveHtml(item, { L, config: s }).includes('data-act="live"'), "studionet keeps it");
});

test("How it works and Privacy say who sends and pays on a network with fees, and only there", () => {
  const relayHow = "On GenLayer's test network every request carries a small network fee. This site sends the request for you and pays that fee, within a daily limit.";
  const plainText = (html) => html.replace(/&#39;/g, "'");
  assert.ok(plainText(renderHow({ L, config: bradbury() })).includes(relayHow));
  assert.ok(!plainText(renderHow({ L, config: studionet() })).includes("pays that fee"));
  const privacy = plainText(renderLegal("privacy", { L, config: bradbury() }));
  assert.ok(privacy.includes("this site sends your request for you and pays its fee, within a daily limit"));
  assert.ok(privacy.includes("for 90 days, never the IP address itself"));
  assert.ok(!privacy.includes("{events}"));
  assert.ok(!plainText(renderLegal("privacy", { L, config: studionet() })).includes("pays its fee"));
  assert.ok(!plainText(renderLegal("terms", { L, config: bradbury() })).includes("pays its fee"));
  // Where the site sends the request, no page says the browser talks to GenLayer, that every
  // request carries the browser key's address, or that the network is free.
  const said = [privacy, plainText(renderLegal("terms", { L, config: bradbury() })), plainText(renderHow({ L, config: bradbury() }))].join("\n");
  for (const stale of ["straight from your browser", "recorded with each request you send", "so checks are free", "which is free to use"]) {
    assert.ok(!said.includes(stale), stale);
    const plain = [renderLegal("privacy", { L, config: studionet() }), renderLegal("terms", { L, config: studionet() }), renderHow({ L, config: studionet() })].map(plainText).join("\n");
    assert.ok(plain.includes(stale), `studionet keeps: ${stale}`);
  }
  assert.ok(privacy.includes("Your requests go to this site, which sends them to GenLayer's network for you"));
  assert.ok(privacy.includes("A check is recorded with this site's sending address, not with yours."));
  assert.ok(said.includes("the network fee of each request is paid by this site, within a daily limit"));
  for (const k of ["how.s6.b.fees", "privacy.s2.b.fees", "privacy.s5.b.fees", "terms.s5.b.fees"]) assert.ok(!UI[k].includes(String.fromCharCode(0x2014)), k);
  for (const k of ["how.s6.relay", "privacy.s2.relay"]) assert.ok(!UI[k].includes(String.fromCharCode(0x2014)), k);
});

// ------------------------------------------------------------------ the bundle

const WEB = fileURLToPath(new URL("..", import.meta.url));
function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...filesUnder(p));
    else out.push(p);
  }
  return out;
}

test("no site source imports the 2.x SDK, and only src/write.js imports an SDK at all", () => {
  const sources = filesUnder(join(WEB, "src")).filter((f) => f.endsWith(".js"));
  assert.ok(sources.length > 20);
  for (const f of sources) {
    const text = readFileSync(f, "utf8");
    assert.doesNotMatch(text, /(from|import\()\s*["']genlayer-js-v2/, f);
    if (!f.endsWith("write.js")) assert.doesNotMatch(text, /(from|import\()\s*["'](genlayer-js|viem)/, f);
  }
  // The relay path reaches the SDK module only through a dynamic import.
  const relay = readFileSync(join(WEB, "src", "relay.js"), "utf8");
  assert.doesNotMatch(relay, /^import .*write\.js/m);
  assert.doesNotMatch(readFileSync(join(WEB, "src", "chain.js"), "utf8"), /^import .*write\.js/m);
});

test("the browser bundle: the SDK sits in its own lazy chunk and genlayer-js 2.x is nowhere in it", async () => {
  const { build } = await import("esbuild");
  const result = await build({
    entryPoints: [join(WEB, "src", "app.js")], bundle: true, splitting: true, format: "esm", platform: "browser", target: "es2022",
    minify: true, outdir: join(WEB, "public", "js"), chunkNames: "chunks/[name]-[hash]", write: false, metafile: true, logLevel: "silent",
  });
  const inputs = Object.keys(result.metafile.inputs);
  assert.ok(inputs.some((p) => p.includes("node_modules/genlayer-js/")), "the 1.1.8 SDK is bundled for studionet");
  assert.ok(!inputs.some((p) => p.includes("genlayer-js-v2")), "the 2.x SDK is not");
  for (const f of result.outputFiles) assert.ok(!f.text.includes("2.0.0-rc"), f.path);
  // What a page loads up front (the entry and the chunks it imports statically) holds no SDK code.
  const outputs = result.metafile.outputs;
  const entry = Object.keys(outputs).find((k) => outputs[k].entryPoint?.endsWith("src/app.js"));
  const eager = new Set([entry]);
  for (const k of eager) for (const imp of outputs[k].imports) if (imp.kind === "import-statement") eager.add(imp.path);
  for (const k of eager) {
    const from = Object.keys(outputs[k].inputs);
    assert.ok(!from.some((p) => /node_modules\/(genlayer-js|viem|@noble)/.test(p)), `${k} holds SDK code: ${from.filter((p) => p.includes("node_modules")).slice(0, 3)}`);
    assert.ok(!from.some((p) => p.endsWith("src/write.js")), `${k} holds src/write.js`);
  }
  assert.ok(Object.keys(outputs).some((k) => !eager.has(k) && Object.keys(outputs[k].inputs).some((p) => p.endsWith("src/write.js"))), "src/write.js is a lazy chunk");

  // The files `npm run build` wrote, when they are there.
  const built = join(WEB, "public", "js");
  if (existsSync(built)) {
    for (const f of filesUnder(built).filter((p) => p.endsWith(".js"))) assert.ok(!readFileSync(f, "utf8").includes("2.0.0-rc"), f);
  }
});
