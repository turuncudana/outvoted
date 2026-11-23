// web/scripts/call.mjs: which contract a command goes to, for one contract (studionet) and for a
// pair (Bradbury: checks and promises), and what it sends. Pure helpers from scripts/net.mjs plus
// runs of the script that end before any network call. Nothing is sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { NETWORKS } from "../shared/networks.js";
import { callTarget, lookupAfter, mergeStats, statsTargets, writeArgs } from "../scripts/net.mjs";
import { VIEW_METHODS, WRITE_METHODS } from "../shared/relay.js";

const CHECKS = "0x51F09F54aCc40Be4776Eeb2c93b5001757459ad2";
const PROMISES = "0x8DA927F27DB06371C078b4ABa32DCB33cA3e437a";
const ONE = "0x1A330297EC96B6C836D3326bB098eFd9A9E6b4d3";
const PAIR = { NETWORK: "bradbury", GEN: "b1", CONTRACT: CHECKS, CONTRACT_PROMISES: PROMISES, FIRST_ID: 100001 };
const SINGLE = { NETWORK: "studionet", GEN: "s3", CONTRACT: ONE, FIRST_ID: 1 };
const NO_ENV = {};

test("call routing: each method reaches the contract that holds it; one contract answers for everything", () => {
  const checks = ["check_post", "check_claim", "get_check", "get_checks", "find_post", "find_claim"];
  const promises = ["make_promise", "verify_handle", "settle_promise", "get_promise", "get_promises", "verify_code", "proof_domain"];
  assert.deepEqual([...Object.keys(WRITE_METHODS), ...Object.keys(VIEW_METHODS)].sort(), [...checks, ...promises].sort(), "every method of the product is routed");
  for (const m of checks) {
    assert.equal(callTarget(PAIR, m, NO_ENV), CHECKS, m);
    assert.equal(callTarget(SINGLE, m, NO_ENV), ONE, m);
  }
  for (const m of promises) {
    assert.equal(callTarget(PAIR, m, NO_ENV), PROMISES, m);
    assert.equal(callTarget(SINGLE, m, NO_ENV), ONE, m);
  }
  // An empty CONTRACT_PROMISES is one contract.
  assert.equal(callTarget({ ...SINGLE, CONTRACT_PROMISES: "" }, "make_promise", NO_ENV), ONE);
  // A method the product does not have is refused, not sent somewhere by guess. stats is read from both.
  assert.throws(() => callTarget(PAIR, "transfer", NO_ENV), /no contract for method transfer/);
  assert.throws(() => callTarget(PAIR, "stats", NO_ENV), /no contract for method stats/);
  assert.throws(() => callTarget({}, "check_claim", NO_ENV), /names no contract/);
  // CALL_CONTRACT (experiments) overrides the routing.
  assert.equal(callTarget(PAIR, "make_promise", { CALL_CONTRACT: ONE }), ONE);
  assert.equal(callTarget(PAIR, "anything", { CALL_CONTRACT: ONE }), ONE);
});

test("stats: both contracts of a pair, merged into the shape one contract answers", () => {
  assert.deepEqual(statsTargets(PAIR, NO_ENV), [CHECKS, PROMISES]);
  assert.deepEqual(statsTargets(SINGLE, NO_ENV), [ONE]);
  assert.deepEqual(statsTargets(PAIR, { CALL_CONTRACT: ONE }), [ONE]);

  // Each contract reports zeros for the half it does not hold.
  const fromChecks = {
    first_id: 100001, checks: 12, latest_check_id: 100012, verdicts: { TRUE: 5, FALSE: 4, MISLEADING: 2, UNVERIFIABLE: 1 },
    promises: 0, latest_promise_id: 0, promise_status: { OPEN: 0, KEPT: 0, BROKEN: 0, UNCLEAR: 0 },
  };
  const fromPromises = {
    first_id: 100001, checks: 0, latest_check_id: 0, verdicts: { TRUE: 0, FALSE: 0, MISLEADING: 0, UNVERIFIABLE: 0 },
    promises: 3, latest_promise_id: 100003, promise_status: { OPEN: 2, KEPT: 1, BROKEN: 0, UNCLEAR: 0 },
  };
  const merged = {
    first_id: 100001,
    checks: 12, latest_check_id: 100012, verdicts: { TRUE: 5, FALSE: 4, MISLEADING: 2, UNVERIFIABLE: 1 },
    promises: 3, latest_promise_id: 100003, promise_status: { OPEN: 2, KEPT: 1, BROKEN: 0, UNCLEAR: 0 },
  };
  assert.deepEqual(mergeStats(fromChecks, fromPromises), merged);
  // The SDK hands dicts back as Maps with bigint numbers.
  const asMap = (o) => new Map(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? BigInt(v) : new Map(Object.entries(v))]));
  const viaMaps = mergeStats(asMap(fromChecks), asMap(fromPromises));
  assert.deepEqual({ ...viaMaps, verdicts: Object.fromEntries(Object.entries(viaMaps.verdicts)), promise_status: Object.fromEntries(Object.entries(viaMaps.promise_status)) }, merged);
});

test("write arguments: a node network always carries the maker proof argument, studionet keeps today's lists", () => {
  const promise = ["jack", "I will publish the source code under an open licence", "https://example.org/proof", "2026-12-31"];
  assert.deepEqual(writeArgs(NETWORKS.bradbury, "make_promise", promise), [...promise, ""]);
  assert.deepEqual(writeArgs(NETWORKS.bradbury, "settle_promise", [100001, ["https://example.org/more"]]), [100001, ["https://example.org/more"], ""]);
  assert.deepEqual(writeArgs(NETWORKS.bradbury, "settle_promise", [100001, []]), [100001, [], ""]);
  assert.deepEqual(writeArgs(NETWORKS.bradbury, "verify_handle", [100001, "https://x.com/jack/status/20"]), [100001, "https://x.com/jack/status/20"]);
  assert.deepEqual(writeArgs(NETWORKS.bradbury, "check_claim", ["The Eiffel Tower is in Berlin", [], false]), ["The Eiffel Tower is in Berlin", [], false]);
  assert.deepEqual(writeArgs(NETWORKS.bradbury, "check_post", ["https://x.com/jack/status/20", [], true]), ["https://x.com/jack/status/20", [], true]);
  // The contract live on studionet has no such parameter.
  assert.deepEqual(writeArgs(NETWORKS.studionet, "make_promise", promise), promise);
  assert.deepEqual(writeArgs(NETWORKS.studionet, "settle_promise", [7, []]), [7, []]);
  // Only the five write methods are ever sent, and the caller's list is not changed.
  assert.throws(() => writeArgs(NETWORKS.bradbury, "stats", []), /not a write method/);
  assert.throws(() => writeArgs(NETWORKS.bradbury, "transfer", []), /not a write method/);
  writeArgs(NETWORKS.bradbury, "make_promise", promise);
  assert.equal(promise.length, 4);
});

test("after a write without a return value the new item is found again through a view", () => {
  const claim = lookupAfter("check_claim", ["The Eiffel Tower is in Berlin", [], false]);
  assert.deepEqual([claim.view, claim.args], ["find_claim", ["The Eiffel Tower is in Berlin"]]);
  assert.deepEqual(claim.pick({ id: 100007, verdict: "FALSE" }), { id: 100007, verdict: "FALSE" });
  assert.equal(claim.pick({}), null, "find_claim answers {} when there is no check yet");
  assert.equal(claim.pick(null), null);
  const post = lookupAfter("check_post", ["https://x.com/jack/status/20", [], false]);
  assert.deepEqual([post.view, post.args], ["find_post", ["https://x.com/jack/status/20"]]);

  const me = "0xFBFeA7Eeeb4C2c9F63c6bd7A92CEC21d08B83f34";
  const mine = lookupAfter("make_promise", ["jack", "I will ...", "https://example.org", "2026-12-31"], me);
  assert.deepEqual([mine.view, mine.args], ["get_promises", [0, 5]]);
  const list = [
    { id: 100005, maker: "0x00000000000000000000000000000000000000aa" },
    { id: 100004, maker: me.toLowerCase() },
    { id: 100002, maker: me },
  ];
  assert.equal(mine.pick(list).id, 100004, "the newest promise of the address that signed");
  assert.equal(mine.pick([...list].reverse()).id, 100004);
  assert.equal(mine.pick([list[0]]), null);
  assert.equal(mine.pick(undefined), null);
  // Updates name their promise themselves.
  assert.equal(lookupAfter("settle_promise", [100001, []]), null);
  assert.equal(lookupAfter("verify_handle", [100001, "https://x.com/jack/status/20"]), null);
});

const script = fileURLToPath(new URL("../scripts/call.mjs", import.meta.url));
const run = (args, env = {}) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 30000, env: { ...process.env, CALL_CONTRACT: "", ...env } });

test("call.mjs: usage, an unknown network and an unknown view end before any network call", () => {
  const usage = run([]);
  assert.equal(usage.status, 2);
  for (const line of ["proof_domain", "stats", "make_promise handle", "CALL_CONTRACT=0x", "genlayer-js-v2"]) assert.ok(usage.stdout.includes(line), line);
  assert.equal(run(["frobnicate"]).status, 2);
  const mars = run(["stats", "--network", "mars"]);
  assert.equal(mars.status, 2);
  assert.match(mars.stderr, /unknown network "mars"/);
  const view = run(["read", "transfer_everything", "1"]);
  assert.equal(view.status, 2);
  assert.match(view.stderr, /no contract for method transfer_everything/);
  // Arguments are checked before a key is read or a client is made.
  assert.equal(run(["make_promise", "only", "three", "arguments"]).status, 2);
  assert.equal(run(["verify_code", "not-a-number"]).status, 2);
  assert.equal(run(["proof_domain", "extra"]).status, 2);
});

test("admin.mjs relay: a read-only GET of /api/admin/relay with the token, a day and a limit", async () => {
  const { plan } = await import("../scripts/admin.mjs");
  const site = "https://outvoted.example";
  assert.deepEqual(plan([site, "relay"]), { url: `${site}/api/admin/relay`, method: "GET", auth: true });
  assert.deepEqual(plan([site, "relay", "2026-11-12"]), { url: `${site}/api/admin/relay?day=2026-11-12`, method: "GET", auth: true });
  assert.deepEqual(plan([site, "relay", "2026-11-12", "50"]), { url: `${site}/api/admin/relay?day=2026-11-12&limit=50`, method: "GET", auth: true });
  assert.deepEqual(plan([site, "relay", "9999"]), { url: `${site}/api/admin/relay?limit=500`, method: "GET", auth: true });
  assert.match(plan([site, "relay", "yesterday"]).error, /Usage: relay/);
  assert.match(plan([site, "nope"]).error, /relay/);
});

test("deploy-site.mjs warns about a missing RELAY_KEY only on a network with fees, and never reads a value", async () => {
  const { relayWarning } = await import("../scripts/deploy-site.mjs");
  const none = '[\n  {\n    "name": "ADMIN_TOKEN",\n    "type": "secret_text"\n  }\n]';
  const both = '[{"name":"ADMIN_TOKEN","type":"secret_text"},{"name":"RELAY_KEY","type":"secret_text"}]';
  assert.equal(relayWarning("studionet", none), "", "studionet needs no relay");
  assert.equal(relayWarning("bradbury", both), "");
  const w = relayWarning("bradbury", none);
  assert.match(w, /^Warning: Testnet Bradbury charges a fee for every request and the RELAY_KEY secret is not set\./);
  assert.match(w, /read only/);
  assert.match(w, /never the deployer's/);
  assert.match(w, /npx wrangler secret put RELAY_KEY --env production/);
  const src = readFileSync(fileURLToPath(new URL("../scripts/deploy-site.mjs", import.meta.url)), "utf8");
  assert.doesNotMatch(src, /\.dev\.vars|process\.env\.RELAY_KEY/);
});

test("call.mjs reads config.js in a way that survives both shapes, and takes its SDK from net.mjs", () => {
  const src = readFileSync(script, "utf8");
  assert.match(src, /import \* as CONFIG from "\.\.\/config\.js";/);
  assert.doesNotMatch(src, /import \{[^}]*\} from "\.\.\/config\.js"/, "a named import of a missing export is a load error");
  assert.doesNotMatch(src, /from ["']genlayer-js|import\(["']genlayer-js/);
  assert.match(src, /writeArgs\(profile, functionName, methodArgs\)/);
  assert.equal(src.split("writeContract(").length - 1, 1, "one place sends a write");
});
