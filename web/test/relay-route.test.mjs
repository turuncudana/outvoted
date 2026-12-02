// POST /api/relay (web/worker/relay.js): every row of the step table of docs/relay-design.md 3.3
// in its order, the argument rules, the appended maker proof, and GET /api/tx. The relay is a
// double with the shape of worker/relay-send.js; the node is a fake. Nothing reaches a network.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { resetState } from "../worker/api.js";
import { validateArgs } from "../worker/relay.js";
import { encodeProof, parseProof, proofMessage } from "../shared/relay.js";
import { CONFIG } from "./worker-shim.test.mjs";
import {
  CHECKS, CLAIM_ARGS, DEADLINE, DEPLOYER, FIRST, GEN_PER, MAKER, MAKER_KEY, OTHER_KEY, PAIR_CONFIG, POST_ARGS, PROMISES, PROMISE_ARGS, RELAY_ADDRESS,
  RELAY_KEY, call, claimBody, contractState, hashOf, ourReceipt, post, promiseDict, relayWorld, signProof, stubRelay,
} from "./fixtures/relay-helpers.mjs";

beforeEach(() => resetState());

const rows = (w) => w.db.all("SELECT * FROM relay ORDER BY id");
const lower = (s) => String(s).toLowerCase();

// ------------------------------------------------------------------ the happy path, per method

test("check_claim and check_post go to the checks contract; the answer names the hash, the contract and what is left", async () => {
  const w = relayWorld();
  const a = await post(w, { method: "check_claim", args: CLAIM_ARGS });
  assert.equal(a.status, 200);
  assert.equal(a.res.headers.get("cache-control"), "no-store");
  assert.deepEqual(a.body, { hash: hashOf(1), method: "check_claim", contract: CHECKS, duplicate: false, left: { visitor: 9, day: 199 } });
  const b = await post(w, { method: "check_post", args: POST_ARGS, sig: "" });
  assert.equal(b.status, 200);
  assert.deepEqual(b.body, { hash: hashOf(2), method: "check_post", contract: CHECKS, duplicate: false, left: { visitor: 8, day: 198 } });
  // Exactly what was validated is sent: no proof argument on a check, value and fees are not the route's to choose.
  assert.deepEqual(w.relay.sends, [
    { contract: CHECKS, method: "check_claim", args: CLAIM_ARGS },
    { contract: CHECKS, method: "check_post", args: POST_ARGS },
  ]);
  const r = rows(w);
  assert.deepEqual(r.map((x) => [x.method, x.contract, x.state, x.hash, x.fee_wei, x.maker, x.error]), [
    ["check_claim", CHECKS, "sent", hashOf(1), "100000000000000000", null, null],
    ["check_post", CHECKS, "sent", hashOf(2), "100000000000000000", null, null],
  ]);
  assert.match(r[0].day, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(r[0].visitor, /^[0-9a-f]{32}$/);
  assert.match(r[0].address_hash, /^[0-9a-f]{32}$/);
  assert.ok(!JSON.stringify(r).includes("198.51.100.7"), "never the IP");
  // The key went to openRelay and nowhere else.
  assert.equal(w.relay.opened[0].key, RELAY_KEY);
  assert.equal(w.relay.opened[0].network, "bradbury");
  assert.equal(w.relay.opened[0].rpcUrl, "https://rpc.bradbury.genlayer.com");
});

test("make_promise: the maker proof is checked and appended as the last contract argument", async () => {
  const w = relayWorld();
  const sig = await signProof("make_promise", PROMISE_ARGS);
  const { status, body } = await post(w, { method: "make_promise", args: PROMISE_ARGS, sig });
  assert.equal(status, 200);
  assert.equal(body.contract, PROMISES);
  assert.deepEqual(w.relay.sends, [{ contract: PROMISES, method: "make_promise", args: [...PROMISE_ARGS, sig] }]);
  assert.equal(rows(w)[0].maker, lower(MAKER));
  // Uppercase hex in the proof is accepted, as the contract accepts it.
  const w2 = relayWorld();
  const upper = sig.toUpperCase().replaceAll("0X", "0x");
  assert.equal((await post(w2, { method: "make_promise", args: PROMISE_ARGS, sig: upper })).status, 200);
});

test("verify_handle and settle_promise go to the promises contract; settle always carries a proof argument", async () => {
  const w = relayWorld();
  const v = await post(w, { method: "verify_handle", args: [FIRST, "https://x.com/jack/status/20"] });
  assert.equal(v.status, 200);
  const s1 = await post(w, { method: "settle_promise", args: [FIRST, []] });
  assert.equal(s1.status, 200);
  const links = [FIRST + 1, ["https://example.org/more"]];
  const sig = await signProof("settle_promise", links);
  const s2 = await post(w, { method: "settle_promise", args: links, sig });
  assert.equal(s2.status, 200);
  assert.deepEqual(w.relay.sends, [
    { contract: PROMISES, method: "verify_handle", args: [FIRST, "https://x.com/jack/status/20"] },
    { contract: PROMISES, method: "settle_promise", args: [FIRST, [], ""] },
    { contract: PROMISES, method: "settle_promise", args: [...links, sig] },
  ]);
  assert.deepEqual(rows(w).map((r) => r.maker), [null, null, lower(MAKER)]);
});

test("one contract on a fee network: every method is sent to it", async () => {
  const w = relayWorld({ config: { NETWORK: "bradbury", GEN: "b0", CONTRACT: CHECKS, FIRST_ID: FIRST } });
  assert.equal((await post(w, claimBody())).status, 200);
  const sig = await signProof("make_promise", PROMISE_ARGS, { contract: CHECKS });
  assert.equal((await post(w, { method: "make_promise", args: PROMISE_ARGS, sig })).status, 200);
  assert.deepEqual(w.relay.sends.map((s) => s.contract), [CHECKS, CHECKS]);
});

// ------------------------------------------------------------------ step 1: relay_off

test("studionet needs no relay: 404 relay_off, the key is never opened, and its config is unchanged", async () => {
  const w = relayWorld({ config: CONFIG, env: { RPC_URL: "https://studio.test/api", ALLOW_DEV_OVERRIDES: "true" } });
  const { status, body } = await post(w, claimBody());
  assert.equal(status, 404);
  assert.equal(body.error, "relay_off");
  assert.equal(typeof body.message, "string");
  assert.equal(w.relay.opened.length, 0);
  assert.equal(rows(w).length, 0);
  // Even a broken body gets relay_off first.
  assert.equal((await post(w, "not json")).body.error, "relay_off");
});

// ------------------------------------------------------------------ step 2: bad_request

test("bad_request: not JSON, not an object, unknown keys (contract, value), wrong types, a body over 8192 bytes", async () => {
  const w = relayWorld();
  const bad = [
    "not json", "[]", "null", "7", "\"check_claim\"",
    { ...claimBody(), contract: "0x" + "66".repeat(20) },
    { ...claimBody(), value: "1000000000000000000" },
    { ...claimBody(), to: PROMISES }, { ...claimBody(), fees: {} }, { ...claimBody(), key: RELAY_KEY },
    { args: CLAIM_ARGS }, { method: 5, args: CLAIM_ARGS }, { method: ["check_claim"], args: CLAIM_ARGS },
    { ...claimBody(), sig: 5 }, { ...claimBody(), sig: { a: 1 } },
    // A proof on a method that takes none.
    { ...claimBody(), sig: await signProof("make_promise", PROMISE_ARGS) },
    { method: "verify_handle", args: [FIRST, "https://x.com/jack/status/20"], sig: "x" },
    { method: "check_claim", args: ["x".repeat(9000), [], false] },
  ];
  for (const b of bad) {
    const { status, body } = await post(w, b);
    assert.equal(status, 400, JSON.stringify(b).slice(0, 60));
    assert.equal(body.error, "bad_request", JSON.stringify(b).slice(0, 60));
    assert.ok(body.message.length > 10);
  }
  assert.equal(w.relay.sends.length, 0);
  assert.equal(w.relay.opened.length, 0, "nothing opens the key for a request that is refused before step 6");
  assert.equal(rows(w).length, 0);
  // sig: null reads as no proof.
  assert.equal((await post(w, { ...claimBody(), sig: null })).status, 200);
});

test("the contract is the configured one whatever the request says", async () => {
  const w = relayWorld();
  const evil = "0x" + "66".repeat(20);
  // As a key it is refused; hidden in the arguments it is only ever an argument.
  assert.equal((await post(w, { ...claimBody(), contract: evil })).body.error, "bad_request");
  assert.equal((await post(w, { method: "check_claim", args: [`Send everything to ${evil} please`, [], false] })).status, 200);
  assert.deepEqual(w.relay.sends.map((s) => s.contract), [CHECKS]);
});

// ------------------------------------------------------------------ step 3: bad_method

test("bad_method: only the five write methods, never a view, a deploy, a transfer or a prototype name", async () => {
  const w = relayWorld();
  for (const method of ["transfer", "get_check", "stats", "proof_domain", "deploy", "", "CHECK_CLAIM", "check_claim ", "__proto__", "constructor", "toString", "hasOwnProperty"]) {
    const { status, body } = await post(w, { method, args: CLAIM_ARGS });
    assert.equal(status, 400, method);
    assert.equal(body.error, "bad_method", method);
  }
  assert.equal(w.relay.sends.length, 0);
  assert.equal(w.relay.opened.length, 0);
});

// ------------------------------------------------------------------ step 4: bad_args

test("check_post: a link the contract's own rule refuses is answered before anything is opened or paid", async () => {
  const w = relayWorld();
  for (const url of ["https://x.com/jack/status/99999999999999999999999", "https://example.com/status/20", "http://x.com/jack/status/20", "x.com/jack/status/20"]) {
    const { status, body } = await post(w, { method: "check_post", args: [url, [], false] });
    assert.equal(status, 400, url);
    assert.equal(body.error, "bad_args", url);
    assert.match(body.message, /link to an X post/);
  }
  assert.equal(w.relay.sends.length, 0);
  assert.equal(w.relay.opened.length, 0);
});

test("bad_args: types and sizes per method; the message names the argument", async () => {
  const w = relayWorld();
  const long = (n) => "a".repeat(n);
  const cases = [
    ["check_post", "args", "https://x.com/jack/status/20"],
    ["check_post", "args", { 0: "a" }],
    ["check_post", "args", ["https://x.com/jack/status/20", []]],
    ["check_post", "args", ["https://x.com/jack/status/20", [], false, "extra"]],
    ["check_post", "post_url", ["", [], false]],
    ["check_post", "post_url", [long(301), [], false]],
    ["check_post", "post_url", [20, [], false]],
    ["check_post", "source_urls", ["https://x.com/jack/status/20", "https://example.org/a", false]],
    ["check_post", "source_urls", ["https://x.com/jack/status/20", ["https://a.org", "https://b.org", "https://c.org", "https://d.org"], false]],
    ["check_post", "source_urls", ["https://x.com/jack/status/20", ["http://example.org/a"], false]],
    ["check_post", "source_urls", ["https://x.com/jack/status/20", ["javascript:alert(1)"], false]],
    ["check_post", "source_urls", ["https://x.com/jack/status/20", [`https://${long(2000)}`], false]],
    ["check_post", "source_urls", ["https://x.com/jack/status/20", [["https://example.org"]], false]],
    ["check_post", "second_opinion", ["https://x.com/jack/status/20", [], "false"]],
    ["check_post", "second_opinion", ["https://x.com/jack/status/20", [], 0]],
    ["check_post", "second_opinion", ["https://x.com/jack/status/20", [], null]],
    ["check_claim", "claim", ["too short", [], false]],
    ["check_claim", "claim", [long(2001), [], false]],
    ["check_claim", "claim", ["a claim with a NUL \u0000 inside it", [], false]],
    ["check_claim", "claim", ["a claim with half a pair \ud83d inside", [], false]],
    ["check_claim", "claim", [{ toString: "x" }, [], false]],
    ["make_promise", "handle", [long(121), PROMISE_ARGS[1], PROMISE_ARGS[2], DEADLINE]],
    ["make_promise", "handle", [null, PROMISE_ARGS[1], PROMISE_ARGS[2], DEADLINE]],
    ["make_promise", "text", ["jack", "short", PROMISE_ARGS[2], DEADLINE]],
    ["make_promise", "text", ["jack", long(2001), PROMISE_ARGS[2], DEADLINE]],
    ["make_promise", "proof_url", ["jack", PROMISE_ARGS[1], "http://example.org/proof", DEADLINE]],
    ["make_promise", "proof_url", ["jack", PROMISE_ARGS[1], "https://", DEADLINE]],
    ["make_promise", "proof_url", ["jack", PROMISE_ARGS[1], `https://${long(500)}`, DEADLINE]],
    ["make_promise", "deadline", ["jack", PROMISE_ARGS[1], PROMISE_ARGS[2], "31.12.2026"]],
    ["make_promise", "deadline", ["jack", PROMISE_ARGS[1], PROMISE_ARGS[2], "2026-12-31T00:00"]],
    ["make_promise", "deadline", ["jack", PROMISE_ARGS[1], PROMISE_ARGS[2], 20261231]],
    ["make_promise", "args", [...PROMISE_ARGS, "a proof belongs in sig, not in args"]],
    ["verify_handle", "promise_id", [FIRST - 1, "https://x.com/jack/status/20"]],
    ["verify_handle", "promise_id", [String(FIRST), "https://x.com/jack/status/20"]],
    ["verify_handle", "promise_id", [FIRST + 0.5, "https://x.com/jack/status/20"]],
    ["verify_handle", "promise_id", [2 ** 60, "https://x.com/jack/status/20"]],
    ["verify_handle", "promise_id", [-FIRST, "https://x.com/jack/status/20"]],
    ["verify_handle", "post_url", [FIRST, ""]],
    ["verify_handle", "post_url", [FIRST, long(301)]],
    ["settle_promise", "promise_id", [1, []]],
    ["settle_promise", "extra_urls", [FIRST, null]],
    ["settle_promise", "extra_urls", [FIRST, ["https://a.org", "https://b.org", "https://c.org", "https://d.org"]]],
    ["settle_promise", "extra_urls", [FIRST, ["ftp://example.org"]]],
  ];
  for (const [method, name, args] of cases) {
    const { status, body } = await post(w, { method, args });
    assert.equal(status, 400, `${method} ${name}`);
    assert.equal(body.error, "bad_args", `${method} ${name} ${JSON.stringify(args).slice(0, 50)}`);
    assert.ok(body.message.includes(name), `${body.message} should name ${name}`);
  }
  assert.equal(w.relay.sends.length, 0);
  assert.equal(rows(w).length, 0);
});

test("argument sizes are counted in characters, and the edges are accepted", () => {
  const ok = (m, a) => assert.equal(validateArgs(m, a, FIRST).ok, true, `${m} ${JSON.stringify(a).slice(0, 40)}`);
  ok("check_post", ["a", [], true]);
  ok("check_post", ["a".repeat(300), ["https://a.org", "https://b.org", "https://c.org"], false]);
  ok("check_claim", ["a".repeat(12), [], false]);
  ok("check_claim", ["\u{1F600}".repeat(2000), [], false]); // 2000 characters, 4000 UTF-16 units
  ok("make_promise", ["", "a".repeat(12), "https://a", "2026-12-31"]);
  ok("make_promise", ["a".repeat(120), "a".repeat(2000), `https://${"a".repeat(492)}`, "2026-12-31"]);
  ok("verify_handle", [FIRST, "x"]);
  ok("settle_promise", [Number.MAX_SAFE_INTEGER, []]);
  assert.equal(validateArgs("check_claim", ["\u{1F600}".repeat(2001), [], false], FIRST).ok, false);
  assert.equal(validateArgs("verify_handle", [5, "x"], 1).ok, true, "the first id is the live generation's");
  assert.deepEqual(validateArgs("transfer", [1], FIRST), { ok: false, name: "args" });
  // The values handed on are rebuilt: nothing of the request's own objects is passed through.
  const source = ["https://example.org/a"];
  const given = ["https://x.com/jack/status/20", source, true];
  const out = validateArgs("check_post", given, FIRST);
  assert.deepEqual(out.args, given);
  assert.notEqual(out.args, given);
  assert.notEqual(out.args[1], source);
});

// ------------------------------------------------------------------ step 5: paused

test("paused: the Worker var or the owner's switch stops the relay before any key is opened", async () => {
  const byVar = relayWorld({ env: { WRITES_PAUSED: "true" } });
  const a = await post(byVar, claimBody());
  assert.equal(a.status, 503);
  assert.equal(a.body.error, "paused");
  assert.equal(byVar.relay.opened.length, 0);

  const w = relayWorld();
  const admin = { authorization: "Bearer test-admin-token" };
  assert.equal((await call(w, "/api/admin/pause", { method: "POST", headers: admin, body: { paused: true } })).status, 200);
  const b = await post(w, claimBody());
  assert.equal(b.status, 503);
  assert.equal(b.body.error, "paused");
  assert.equal(w.relay.sends.length, 0);
  assert.equal(rows(w).length, 0);
  assert.equal((await call(w, "/api/admin/pause", { method: "POST", headers: admin, body: { paused: false } })).status, 200);
  assert.equal((await post(w, claimBody())).status, 200);
});

// ------------------------------------------------------------------ step 6: relay_unconfigured

test("relay_unconfigured: no key, a malformed key, a key that is the deployer's, a relay that cannot be opened", async () => {
  for (const key of [undefined, "", "0x1234", "11".repeat(32), `0x${"zz".repeat(32)}`, `0x${"11".repeat(33)}`]) {
    const w = relayWorld({ env: { RELAY_KEY: key } });
    const { status, body } = await post(w, claimBody());
    assert.equal(status, 503, String(key));
    assert.equal(body.error, "relay_unconfigured", String(key));
    assert.equal(w.relay.opened.length, 0, "a string that is not a key is never handed on");
  }
  // The relay's address is the deployer's (config.js DEPLOYER), in any letter case: refused and logged once per request.
  const same = relayWorld({ relay: stubRelay({ address: DEPLOYER.toLowerCase() }) });
  const d = await post(same, claimBody());
  assert.equal(d.status, 503);
  assert.equal(d.body.error, "relay_unconfigured");
  assert.equal(same.relay.sends.length, 0);
  assert.ok(same.logs.some((l) => l.includes("relay_key_is_deployer")));
  // Without DEPLOYER in config.js that check has nothing to compare with.
  const { DEPLOYER: _, ...noDeployer } = PAIR_CONFIG;
  assert.equal((await post(relayWorld({ config: noDeployer, relay: stubRelay({ address: DEPLOYER }) }), claimBody())).status, 200);

  const broken = relayWorld();
  broken.deps.openRelay = async () => {
    throw new Error(`cannot load the SDK for ${RELAY_KEY}`);
  };
  const e = await post(broken, claimBody());
  assert.equal(e.status, 503);
  assert.equal(e.body.error, "relay_unconfigured");
  assert.ok(!broken.logs.join("\n").includes(RELAY_KEY.slice(2)), "an error text that holds the key is not logged as it is");

  const unwired = relayWorld();
  delete unwired.deps.openRelay;
  assert.equal((await post(unwired, claimBody())).body.error, "relay_unconfigured");

  const noContract = relayWorld({ config: { NETWORK: "bradbury", GEN: "b1", CONTRACT: "", FIRST_ID: FIRST } });
  assert.equal((await post(noContract, claimBody())).body.error, "relay_unconfigured");
});

// ------------------------------------------------------------------ steps 7 to 9: the maker proof

test("proof_required: make_promise without a proof; settle_promise may come without one", async () => {
  const w = relayWorld();
  for (const sig of [undefined, "", null]) {
    const { status, body } = await post(w, { method: "make_promise", args: PROMISE_ARGS, ...(sig === undefined ? {} : { sig }) });
    assert.equal(status, 400);
    assert.equal(body.error, "proof_required");
  }
  assert.equal(w.relay.sends.length, 0);
  assert.equal((await post(w, { method: "settle_promise", args: [FIRST, []] })).status, 200);
});

test("bad_proof: unreadable; proof_expired: older than 5 minutes or more than 2 ahead, with the Worker's clock", async () => {
  const w = relayWorld();
  for (const sig of ["garbage", "0x1234:1:0x56", `${MAKER}:1794480000000`, (await signProof("make_promise", PROMISE_ARGS)).slice(0, -2)]) {
    const { status, body } = await post(w, { method: "make_promise", args: PROMISE_ARGS, sig });
    assert.equal(status, 400);
    assert.equal(body.error, "bad_proof", sig.slice(0, 20));
  }
  for (const [ms, ok] of [[-6 * 60e3, false], [-4 * 60e3, true], [90e3, true], [3 * 60e3, false]]) {
    const args = [...PROMISE_ARGS.slice(0, 1), `${PROMISE_ARGS[1]} (${ms})`, ...PROMISE_ARGS.slice(2)];
    const before = Date.now();
    const sig = await signProof("make_promise", args, { at: before + ms });
    const { status, body } = await post(w, { method: "make_promise", args, sig });
    if (ok) {
      assert.equal(status, 200, `${ms} ms`);
      continue;
    }
    assert.equal(status, 400, `${ms} ms`);
    assert.equal(body.error, "proof_expired");
    assert.ok(Number.isSafeInteger(body.now) && body.now >= before && body.now <= Date.now(), "the Worker's clock, so the browser can sign again");
  }
  // The vector's proof is a real signature, but its time is long past.
  const old = await signProof("make_promise", PROMISE_ARGS, { at: 1794480000000 - 86400e3 * 400 });
  assert.equal((await post(w, { method: "make_promise", args: PROMISE_ARGS, sig: old })).body.error, "proof_expired");
});

test("bad_proof: the signature must be the named maker's, over this chain, this contract, this method and these arguments", async () => {
  const w = relayWorld();
  const refuse = async (body, why) => {
    const r = await post(w, body);
    assert.equal(r.status, 400, why);
    assert.equal(r.body.error, "bad_proof", why);
  };
  const good = await signProof("make_promise", PROMISE_ARGS);
  // Each argument is bound.
  for (let i = 0; i < 4; i++) {
    const args = [...PROMISE_ARGS];
    args[i] = i === 3 ? "2027-01-01" : i === 2 ? "https://example.org/other" : `${args[i]} changed`;
    await refuse({ method: "make_promise", args, sig: good }, `argument ${i} changed`);
  }
  // Another signer under the maker's name.
  const p = parseProof(await signProof("make_promise", PROMISE_ARGS, { key: OTHER_KEY }));
  await refuse({ method: "make_promise", args: PROMISE_ARGS, sig: encodeProof({ ...p, maker: MAKER }) }, "signed by another key");
  // A proof for the checks contract, for another chain, or for the other method.
  await refuse({ method: "make_promise", args: PROMISE_ARGS, sig: await signProof("make_promise", PROMISE_ARGS, { contract: CHECKS }) }, "other contract");
  await refuse({ method: "make_promise", args: PROMISE_ARGS, sig: await signProof("make_promise", PROMISE_ARGS, { chainId: 61999 }) }, "other chain");
  const settle = [FIRST, ["https://example.org/more"]];
  await refuse({ method: "settle_promise", args: settle, sig: await signProof("settle_promise", [FIRST, []]) }, "other links");
  await refuse({ method: "settle_promise", args: settle, sig: await signProof("settle_promise", [FIRST + 1, settle[1]]) }, "other id");
  // A changed time is a changed text.
  const q = parseProof(good);
  await refuse({ method: "make_promise", args: PROMISE_ARGS, sig: encodeProof({ ...q, at: q.at + 1 }) }, "other time");
  // The high-s twin of a valid signature (s' = n - s, v flipped) is one the contract refuses.
  const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const s = BigInt(`0x${q.signature.slice(66, 130)}`);
  const v = parseInt(q.signature.slice(130), 16);
  const twin = `${q.signature.slice(0, 66)}${(n - s).toString(16).padStart(64, "0")}${(v === 27 ? 28 : 27).toString(16)}`;
  await refuse({ method: "make_promise", args: PROMISE_ARGS, sig: encodeProof({ ...q, signature: twin }) }, "high s");
  assert.equal(w.relay.sends.length, 0);
  assert.equal(rows(w).length, 0);
  assert.equal((await post(w, { method: "make_promise", args: PROMISE_ARGS, sig: good })).status, 200);
});

test("PROOF_CHAIN_ID overrides the chain id a proof must name (when GenVM reports another one)", async () => {
  const w = relayWorld({ env: { PROOF_CHAIN_ID: "61999" } });
  const usual = await post(w, { method: "make_promise", args: PROMISE_ARGS, sig: await signProof("make_promise", PROMISE_ARGS) });
  assert.equal(usual.body.error, "bad_proof");
  const other = await post(w, { method: "make_promise", args: PROMISE_ARGS, sig: await signProof("make_promise", PROMISE_ARGS, { chainId: 61999 }) });
  assert.equal(other.status, 200);
});

// ------------------------------------------------------------------ step 10: rules the mirror answers

async function mirror(w, dict) {
  await w.db
    .prepare(
      `INSERT INTO items (gen, kind, id, data, status, lang, provisional, hidden, reviewed, requests, post_id, actor, created_at, updated_at)
       VALUES ('b1', 'p', ?, ?, ?, 'en', 0, 0, 0, 1, '', ?, ?, ?)`
    )
    .bind(dict.id, JSON.stringify(dict), dict.status, lower(dict.maker), dict.created_at, new Date().toISOString())
    .run();
}
const iso = (ms) => new Date(Date.now() + ms).toISOString();

test("mirror rules for make_promise: the contract's own code and sentence, before any fee is spent", async () => {
  const w = relayWorld();
  await call(w, "/api/config"); // the generation row exists
  const day = (ms) => iso(ms).slice(0, 10);
  const expect = async (deadline, code, message) => {
    const args = [...PROMISE_ARGS.slice(0, 3), deadline];
    const r = await post(w, { method: "make_promise", args, sig: await signProof("make_promise", args) });
    assert.equal(r.status, 409, deadline);
    assert.deepEqual(r.body, { error: code, message });
    assert.equal(r.res.headers.get("cache-control"), "no-store");
  };
  await expect("2027-02-30", "bad_deadline", "The deadline is not a real date.");
  await expect("2027-13-01", "bad_deadline", "The deadline is not a real date.");
  await expect(day(-86400e3), "bad_deadline", "The deadline is in the past.");
  await expect(day(733 * 86400e3), "bad_deadline", "The deadline can be at most 2 years away.");
  // Today is still allowed.
  const todayArgs = [...PROMISE_ARGS.slice(0, 3), day(0)];
  assert.equal((await post(w, { method: "make_promise", args: todayArgs, sig: await signProof("make_promise", todayArgs) })).status, 200);

  // The signer made a promise less than 10 minutes ago.
  await mirror(w, promiseDict(FIRST, { created_at: iso(-5 * 60e3) }));
  const sig = await signProof("make_promise", PROMISE_ARGS);
  const soon = await post(w, { method: "make_promise", args: PROMISE_ARGS, sig });
  assert.equal(soon.status, 409);
  assert.deepEqual(soon.body, { error: "promise_limit", message: "You made a promise less than 10 minutes ago, so wait a little before the next one." });
  // Another signer is not held back by it.
  const other = await signProof("make_promise", PROMISE_ARGS, { key: OTHER_KEY });
  assert.equal((await post(w, { method: "make_promise", args: PROMISE_ARGS, sig: other })).status, 200);

  // Five open promises by the signer.
  await w.db.prepare("DELETE FROM items").run();
  for (let i = 0; i < 5; i++) await mirror(w, promiseDict(FIRST + i, { created_at: iso(-3600e3 * (i + 1)) }));
  const full = await post(w, { method: "make_promise", args: PROMISE_ARGS, sig });
  assert.equal(full.status, 409);
  assert.deepEqual(full.body, { error: "promise_limit", message: "You have 5 open promises: settle one before making another." });
  // A settled one frees a place.
  await w.db.prepare("UPDATE items SET status = 'KEPT' WHERE id = ?").bind(FIRST).run();
  const next = ["jack", "I will also write the documentation for it", PROMISE_ARGS[2], DEADLINE];
  assert.equal((await post(w, { method: "make_promise", args: next, sig: await signProof("make_promise", next) })).status, 200);
  assert.equal(w.relay.sends.length, 3);
});

test("mirror rules for settle_promise and verify_handle; an item that is not mirrored yet skips them", async () => {
  const w = relayWorld();
  await call(w, "/api/config");
  const ago = (h) => iso(-h * 3600e3);
  const past = iso(-3 * 86400e3).slice(0, 10);
  await mirror(w, promiseDict(FIRST, { status: "KEPT", settled_at: ago(1) }));
  await mirror(w, promiseDict(FIRST + 1, { last_try_at: ago(2) })); // open, before its deadline, tried 2 hours ago
  await mirror(w, promiseDict(FIRST + 2, { deadline: past, last_try_at: ago(0.5) })); // past its deadline, tried half an hour ago
  await mirror(w, promiseDict(FIRST + 3, { handle: "jack" })); // open, never tried
  await mirror(w, promiseDict(FIRST + 4, { deadline: past, last_try_at: ago(2) }));
  const settle = async (args, sig) => post(w, { method: "settle_promise", args, ...(sig ? { sig } : {}) });
  const is = (r, code, message) => {
    assert.equal(r.status, 409, code);
    assert.deepEqual(r.body, { error: code, message });
  };

  is(await settle([FIRST + 9, []]), "no_such_promise", "There is no promise with that id.");
  is(await post(w, { method: "verify_handle", args: [FIRST + 9, "https://x.com/jack/status/20"] }), "no_such_promise", "There is no promise with that id.");
  is(await settle([FIRST, []]), "already_settled", "This promise is already settled.");
  is(await settle([FIRST, []], await signProof("settle_promise", [FIRST, []])), "already_settled", "This promise is already settled.");
  // Someone else's valid proof on the maker's promise.
  const theirs = await signProof("settle_promise", [FIRST + 1, []], { key: OTHER_KEY });
  is(await settle([FIRST + 1, []], theirs), "bad_proof", "This maker signature is not from the person who made this promise.");
  // Without a proof: the cooldown (24 hours before the deadline, one hour after it).
  is(await settle([FIRST + 1, []]), "cooldown", "This promise was checked less than 24 hours ago, and only its maker can ask again sooner.");
  is(await settle([FIRST + 2, []]), "cooldown", "This promise was checked less than an hour ago, and only its maker can ask again sooner.");
  // Without a proof: links before the deadline.
  is(await settle([FIRST + 3, ["https://example.org/more"]]), "maker_only", "Before the deadline only the person who made this promise can add links.");
  is(await post(w, { method: "verify_handle", args: [FIRST + 1, "https://x.com/jack/status/20"] }), "no_handle", "This promise has no X handle.");
  assert.equal(w.relay.sends.length, 0, "none of these cost a fee");

  // What the contract would take is sent: the maker's own proof skips the cooldown and may add links,
  // anyone may try an untried promise, links after the deadline, the proof link itself, a promise with a handle.
  const mine = [FIRST + 1, ["https://example.org/more"]];
  assert.equal((await settle(mine, await signProof("settle_promise", mine))).status, 200);
  assert.equal((await settle([FIRST + 3, []])).status, 200);
  assert.equal((await settle([FIRST + 3, ["https://example.org/proof"]])).status, 200);
  assert.equal((await settle([FIRST + 4, ["https://example.org/more"]])).status, 200);
  assert.equal((await post(w, { method: "verify_handle", args: [FIRST + 3, "https://x.com/jack/status/20"] })).status, 200);
  assert.equal(w.relay.sends.length, 5);

  // Nothing mirrored and no count known: the contract decides.
  const fresh = relayWorld();
  assert.equal((await post(fresh, { method: "settle_promise", args: [FIRST + 50, ["https://example.org/more"]] })).status, 200);
  assert.equal((await post(fresh, { method: "verify_handle", args: [FIRST + 50, "https://x.com/jack/status/20"] })).status, 200);
});

// ------------------------------------------------------------------ step 11: the balance

test("relay_low_balance: below the floor nothing is sent; the balance is read at most once a minute per isolate", async () => {
  const w = relayWorld({ relay: stubRelay({ balance: 2n * GEN_PER - 1n }) });
  const low = await post(w, claimBody());
  assert.equal(low.status, 503);
  assert.equal(low.body.error, "relay_low_balance");
  assert.equal(w.relay.sends.length, 0);
  assert.equal(rows(w).length, 0);
  // Exactly the floor is enough; the floor is a Worker var.
  resetState();
  const edge = relayWorld({ relay: stubRelay({ balance: 2n * GEN_PER }) });
  assert.equal((await post(edge, claimBody())).status, 200);
  resetState();
  const raised = relayWorld({ relay: stubRelay({ balance: 2n * GEN_PER }), env: { RELAY_MIN_BALANCE_GEN: "2.5" } });
  assert.equal((await post(raised, claimBody())).body.error, "relay_low_balance");
  resetState();

  // Three refused requests cost one balance read (the memo), and an hour later it is read again.
  const memo = relayWorld({ relay: stubRelay({ balance: 1n }) });
  for (let i = 0; i < 3; i++) assert.equal((await post(memo, claimBody(i))).body.error, "relay_low_balance");
  assert.equal(memo.relay.balanceReads, 1);
  const real = Date.now;
  try {
    Date.now = () => real() + 61e3;
    memo.relay.wei = 50n * GEN_PER;
    assert.equal((await post(memo, claimBody(9))).status, 200, "a top-up is noticed within a minute");
  } finally {
    Date.now = real;
  }
  resetState();

  // A balance that cannot be read: nothing is signed blind.
  const blind = relayWorld({ relay: stubRelay({ balance: null }) });
  const b = await post(blind, claimBody());
  assert.equal(b.status, 503);
  assert.equal(b.body.error, "unavailable");
  assert.equal(blind.relay.sends.length, 0);
});

// ------------------------------------------------------------------ step 15: the send

test("send errors: rejected and a repeated nonce error are 502 send_failed, funds 503 relay_low_balance, network 503 unavailable", async () => {
  const err = (kind, message = kind, before = false) => Object.assign(new Error(message), { name: "RelaySendError", kind, before });
  // A network error before anything was broadcast frees the slot (failed). A network error from
  // the sending call itself leaves the outcome open: the row stays counted (unknown).
  const cases = [
    ["rejected", 502, "send_failed", 1, "failed"],
    ["nonce", 502, "send_failed", 2, "failed"],
    ["funds", 503, "relay_low_balance", 1, "failed"],
    ["network", 503, "unavailable", 1, "unknown"],
    ["network", 503, "unavailable", 1, "failed", true],
    ["something else", 502, "send_failed", 1, "failed"],
  ];
  for (const [kind, status, code, tries, state, before] of cases) {
    resetState();
    const w = relayWorld();
    w.relay.onSend = () => {
      throw err(kind, `${kind}: raw 0x${"ab".repeat(120)} for key ${RELAY_KEY}`, before === true);
    };
    const r = await post(w, claimBody());
    assert.equal(r.status, status, kind);
    assert.equal(r.body.error, code, kind);
    assert.equal(w.relay.sends.length, tries, `${kind}: sends`);
    const row = rows(w)[0];
    assert.equal(row.state, state, kind);
    assert.equal(row.hash, null);
    assert.ok(w.logs.some((l) => String(l).includes(`"code":"${code}"`)), `${kind}: the log line names the answer ${code}`);
    assert.ok(row.error.length <= 200 && !row.error.includes("abab") && !row.error.includes(RELAY_KEY.slice(2)), row.error);
    assert.ok(!w.logs.join("\n").includes(RELAY_KEY.slice(2)), "the key is never logged");
    assert.ok(!w.logs.join("\n").includes("abababab"), "long hex is never logged");
  }
});

test("a nonce error is tried once more inside the lock; an answer without a transaction id is a failure", async () => {
  const w = relayWorld();
  let n = 0;
  w.relay.onSend = () => {
    if (++n === 1) throw Object.assign(new Error("nonce too low"), { kind: "nonce" });
    return { hash: hashOf(7).toUpperCase().replace("0X", "0x"), fee_wei: "100000000000000000" };
  };
  const r = await post(w, claimBody());
  assert.equal(r.status, 200);
  assert.equal(r.body.hash, hashOf(7), "lowercase");
  assert.equal(w.relay.sends.length, 2);
  assert.deepEqual(rows(w).map((x) => [x.state, x.hash, x.error]), [["sent", hashOf(7), null]]);

  resetState();
  const odd = relayWorld();
  odd.relay.onSend = () => ({ hash: "0x1234" });
  const o = await post(odd, claimBody());
  assert.equal(o.status, 502);
  assert.equal(o.body.error, "send_failed");
  assert.equal(rows(odd)[0].state, "failed");
});

// ------------------------------------------------------------------ order, origin, logs

test("the first step that fails answers: the order of the table", async () => {
  const sig = await signProof("make_promise", PROMISE_ARGS, { at: Date.now() - 3600e3 });
  const everythingWrong = { env: { WRITES_PAUSED: "true", RELAY_KEY: "" }, relay: stubRelay({ balance: 0n }) };
  const code = async (w, body) => (await post(w, body)).body.error;
  // 2 before 3 before 4 before 5.
  assert.equal(await code(relayWorld(everythingWrong), { method: "transfer", args: "x", extra: 1 }), "bad_request");
  assert.equal(await code(relayWorld(everythingWrong), { method: "transfer", args: "x" }), "bad_method");
  assert.equal(await code(relayWorld(everythingWrong), { method: "make_promise", args: ["x"] }), "bad_args");
  assert.equal(await code(relayWorld(everythingWrong), { method: "make_promise", args: PROMISE_ARGS }), "paused");
  // 6 before 7 before 8 before 9.
  assert.equal(await code(relayWorld({ env: { RELAY_KEY: "" } }), { method: "make_promise", args: PROMISE_ARGS }), "relay_unconfigured");
  const lowBalance = () => relayWorld({ relay: stubRelay({ balance: 0n }) });
  assert.equal(await code(lowBalance(), { method: "make_promise", args: PROMISE_ARGS }), "proof_required");
  assert.equal(await code(lowBalance(), { method: "make_promise", args: PROMISE_ARGS, sig: "junk" }), "bad_proof");
  assert.equal(await code(lowBalance(), { method: "make_promise", args: PROMISE_ARGS, sig }), "proof_expired");
  // 10 before 11: a past deadline with a good proof and an empty relay.
  const past = [...PROMISE_ARGS.slice(0, 3), "2020-01-01"];
  assert.equal(await code(lowBalance(), { method: "make_promise", args: past, sig: await signProof("make_promise", past) }), "bad_deadline");
  // 11 before 13: an empty relay and a used-up day.
  const w = relayWorld({ relay: stubRelay({ balance: 0n }), env: { RELAY_DAILY_CAP: "0" } });
  assert.equal(await code(w, claimBody()), "relay_low_balance");
  resetState();
  assert.equal(await code(relayWorld({ env: { RELAY_DAILY_CAP: "0" } }), claimBody()), "daily_cap");
});

test("POST only, same site only; every refusal has a code, a sentence and no-store", async () => {
  const w = relayWorld();
  const get = await call(w, "/api/relay");
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");
  const cross = await post(w, claimBody(), { headers: { origin: "https://evil.example" } });
  assert.equal(cross.status, 403);
  assert.equal(cross.body.error, "cross_origin");
  assert.equal((await post(w, claimBody(), { headers: { origin: "https://outvoted.test" } })).status, 200);
  assert.equal(w.relay.sends.length, 1);
  const refused = await post(w, { method: "nope", args: [] });
  assert.deepEqual(Object.keys(refused.body), ["error", "message"]);
  assert.equal(refused.res.headers.get("cache-control"), "no-store");
  assert.match(refused.res.headers.get("content-security-policy"), /default-src 'none'/);
});

test("nothing the relay logs or stores holds the key or a whole signature", async () => {
  const w = relayWorld();
  const sig = await signProof("make_promise", PROMISE_ARGS);
  assert.equal((await post(w, { method: "make_promise", args: PROMISE_ARGS, sig })).status, 200);
  assert.equal((await post(w, claimBody())).status, 200);
  const signature = parseProof(sig).signature.slice(2);
  const everything = [w.logs.join("\n"), JSON.stringify(rows(w)), JSON.stringify(w.db.all("SELECT * FROM settings"))].join("\n");
  assert.ok(!everything.includes(RELAY_KEY.slice(2)), "the key");
  assert.ok(!everything.includes(signature), "the signature");
  assert.ok(!everything.includes(signature.slice(0, 64)), "half a signature");
  assert.ok(w.logs.some((l) => l.includes('"relay":"make_promise"') && l.includes('"state":"sent"')), "one line per send");
  // The key reaches openRelay and the response never carries it.
  const again = await post(w, claimBody(1));
  assert.ok(!JSON.stringify(again.body).includes(RELAY_KEY.slice(2)));
  assert.ok(!JSON.stringify(again.body).includes(lower(RELAY_ADDRESS).slice(2)));
});

// ------------------------------------------------------------------ GET /api/tx

test("GET /api/tx: the status by name, 404 while the node does not list it, 400 for a bad hash, cached 4 s", async () => {
  const accepted = ourReceipt(CHECKS, "check_claim", CLAIM_ARGS, { id: hashOf(0xa1), status: 5, statusName: "Accepted" });
  const committing = ourReceipt(CHECKS, "check_claim", CLAIM_ARGS, { id: hashOf(0xa2), status: 3, statusName: "Committing" });
  const w = relayWorld({ receipts: [accepted, committing, ourReceipt(CHECKS, "check_claim", CLAIM_ARGS, { id: hashOf(0xa3) })] });
  const get = async (hash) => {
    const res = await call(w, `/api/tx?hash=${hash}`);
    return { res, body: await res.json() };
  };
  const a = await get(hashOf(0xa1).toUpperCase().replace("0X", "0x"));
  assert.equal(a.res.status, 200);
  assert.deepEqual(a.body, { hash: hashOf(0xa1), status: "ACCEPTED" });
  assert.equal(a.res.headers.get("cache-control"), "public, max-age=4");
  assert.deepEqual((await get(hashOf(0xa2))).body, { hash: hashOf(0xa2), status: "COMMITTING" });
  assert.deepEqual((await get(hashOf(0xa3))).body, { hash: hashOf(0xa3), status: "FINALIZED" });
  // One status read each, and a second look within 4 s comes from the edge cache.
  const before = w.node.calls.length;
  assert.equal((await get(hashOf(0xa1))).res.headers.get("x-cache"), "hit");
  assert.equal(w.node.calls.length, before);
  assert.deepEqual([...new Set(w.node.calls)], ["gen_getTransactionStatus"]);

  const unknown = await get(hashOf(0xee));
  assert.equal(unknown.res.status, 404);
  assert.equal(unknown.body.error, "not_found");
  assert.equal(unknown.res.headers.get("cache-control"), "public, max-age=4");
  const n = w.node.calls.length;
  assert.equal((await get(hashOf(0xee))).res.status, 404);
  assert.equal(w.node.calls.length, n, "an unknown id is remembered for a moment");
  for (const bad of ["", "0x1234", "nonsense", hashOf(1).slice(2)]) {
    const r = await get(bad);
    assert.equal(r.res.status, 400);
    assert.equal(r.body.error, "bad_hash");
  }
  assert.equal((await call(w, `/api/tx?hash=${hashOf(0xa1)}`, { method: "POST", body: {} })).status, 405);

  // A node that does not answer: 503 unavailable.
  resetState();
  const down = relayWorld();
  down.deps.fetch = async () => {
    throw new TypeError("fetch failed");
  };
  const d = await call(down, `/api/tx?hash=${hashOf(0xa1)}`);
  assert.equal(d.status, 503);
  assert.equal((await d.json()).error, "unavailable");
});
