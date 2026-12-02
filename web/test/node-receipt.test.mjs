// What the Worker reads from a node network (Testnet Bradbury): the reason a request was refused,
// "no such item" from a contract read, and the validators' vote. The fixtures are raw answers of
// https://rpc.bradbury.genlayer.com recorded on 20 November 2026:
//   bradbury-check.raw.json          gen_getTransactionReceipt of 0x7149679a..., a relayed check_claim
//                                    that was accepted (votes 1,1,3,1,1)
//   bradbury-refused.raw.json        gen_getTransactionReceipt of 0x11e275a6..., an opinion typed as a
//                                    claim: the contract refused it and all five validators agreed
//   bradbury-no-such-check.raw.json  gen_call get_check of an id that does not exist
//   bradbury-receipt.raw.json        an older receipt of another contract (all five agreed)
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  ChainError, NODE_REFUSALS, REFUSED_MESSAGE, classifyTx, encodeCalldata, fromNodeReceipt, genCallData, isMissing, makeChain,
  nodeOutputs, nodeRefusalCode, nodeRefusalMessage, nodeVmError, toHex,
} from "../worker/chain.js";
import { jury } from "../worker/jury.js";
import { handle, resetState } from "../worker/api.js";
import { CONTRACT_CODES, KNOWN_CODES, describe, errorFromIngest, parseContractError } from "../src/errors.js";
import { L } from "../src/copy.js";
import { voteLine, voteShort } from "../shared/copy.js";
import { fixture, makeCtx, world } from "./worker-shim.test.mjs";

beforeEach(() => resetState());

const check = () => structuredClone(fixture("bradbury-check"));
const refused = () => structuredClone(fixture("bradbury-refused"));
const older = () => structuredClone(fixture("bradbury-receipt"));
const missing = () => JSON.parse(readFileSync(new URL("./fixtures/bradbury-no-such-check.raw.json", import.meta.url), "utf8"));
const CHECKS = "0xba911a9dd1a9da120dcc3e2d4308de636d08b8a0";
const GENS = [{ gen: "b4", address: CHECKS }];

// eqBlocksOutputs as a node writes it: hex calldata {nd_outs: [bytes]}, each a result byte and a body.
const outputs = (...blocks) => toHex(encodeCalldata({ nd_outs: blocks }));
const returned = (value) => Uint8Array.from([0, ...encodeCalldata(value)]);
const failedText = (text, kind = 1) => Uint8Array.from([kind, ...new TextEncoder().encode(text)]);
// A receipt of our contract for a method, ended in an error, with the given block outputs.
function refusal(method, args, eqBlocksOutputs) {
  const r = refused();
  r.txCallData = genCallData(method, args, "").slice(2);
  r.eqBlocksOutputs = eqBlocksOutputs;
  return r;
}

// ------------------------------------------------------------------ 1. why a request was refused

test("refused on Bradbury: the receipt's own output names the reason (not_checkable), decoded as calldata", () => {
  const r = refused();
  assert.equal(r.eqBlocksOutputs, "0e076e645f6f7574730db301000e056572726f726c6e6f745f636865636b61626c65");
  assert.equal(r.txExecutionResultName, "FinishedWithError");
  assert.deepEqual(nodeOutputs(r), [{ code: "return", value: { error: "not_checkable" } }]);
  assert.equal(nodeRefusalCode(r, "check_claim"), "not_checkable");

  const c = classifyTx(fromNodeReceipt(r), GENS);
  assert.equal(c.state, "failed");
  assert.equal(c.status, "FINALIZED");
  assert.equal(c.method, "check_claim");
  assert.equal(c.message, "not_checkable: There is nothing checkable here: it reads as an opinion, a joke or a question.");

  // What the browser makes of the 422 that POST /api/ingest answers with: the specific text and
  // Edit, where it used to be "The validators could not finish" with a Try again button.
  const d = describe(errorFromIngest({ status: c.status, message: c.message }), { method: "check_claim" });
  assert.equal(d.code, "not_checkable");
  assert.equal(d.title, "Nothing to check");
  assert.deepEqual(d.actions, ["edit", "home"]);
});

test("refused on Bradbury: every outcome the contract hands through its block reads as on a Studio", () => {
  const want = {
    not_checkable: ["check_claim", ["edit", "home"]],
    forecast: ["check_claim", ["edit", "home"]],
    not_english: ["check_claim", ["edit", "home"]],
    post_unavailable: ["check_post", ["paste_text", "home"]],
    x_unavailable: ["check_post", ["retry", "home"]],
  };
  for (const [code, [method, actions]] of Object.entries(want)) {
    const r = refusal(method, ["some text to check here", [], false], outputs(returned({ error: code })));
    const c = classifyTx(fromNodeReceipt(r), GENS);
    assert.equal(c.state, "failed", code);
    assert.equal(c.message, `${code}: ${NODE_REFUSALS[code]}`, code);
    const d = describe(errorFromIngest({ status: c.status, message: c.message }), { method });
    assert.equal(d.code, code);
    assert.deepEqual(d.actions, actions, code);
    assert.equal(d.title, L(`err.${code}.title`));
  }
  // verify_handle: the post could not be read (the same data outcome), or it did not match (false).
  const unread = refusal("verify_handle", [7, "https://x.com/someone/status/20"], outputs(returned({ error: "post_unavailable" })));
  assert.equal(nodeRefusalMessage(unread, "verify_handle"), `post_unavailable: ${NODE_REFUSALS.post_unavailable}`);
  const nomatch = refusal("verify_handle", [7, "https://x.com/someone/status/20"], outputs(returned(false)));
  assert.equal(nodeRefusalCode(nomatch, "verify_handle"), "handle_not_verified");
  assert.equal(describe(errorFromIngest({ status: "FINALIZED", message: nodeRefusalMessage(nomatch, "verify_handle") }), { method: "verify_handle" }).code, "handle_not_verified");
  // false is a refusal for verify_handle only.
  assert.equal(nodeRefusalCode(nomatch, "check_claim"), null);
  // Several blocks: the last one that names a refusal decides.
  const two = refusal("check_post", ["https://x.com/someone/status/20", [], false], outputs(returned({ ok: true }), returned({ error: "forecast" })));
  assert.equal(nodeRefusalCode(two, "check_post"), "forecast");
});

test("refused on Bradbury: the sentences are the contract's own, and every code it raises is recognised", (t) => {
  const file = fileURLToPath(new URL("../../contracts/outvoted.py", import.meta.url));
  if (!existsSync(file)) return t.skip("contracts/outvoted.py is not here");
  const src = readFileSync(file, "utf8");
  const table = /^OUTCOMES = \{([\s\S]*?)^\}/m.exec(src)[1];
  const outcomes = Object.fromEntries([...table.matchAll(/"([a-z_]+)":\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]));
  assert.ok(Object.keys(outcomes).length >= 5);
  for (const [code, sentence] of Object.entries(outcomes)) assert.equal(NODE_REFUSALS[code], sentence, code);

  const raised = new Set([...src.matchAll(/_fail\(\s*"([a-z_]+)"/g)].map((m) => m[1]));
  for (const code of Object.keys(outcomes)) raised.add(code);
  assert.ok(raised.size >= 20, `found ${raised.size} codes`);
  for (const code of raised) {
    // As a block's own failure text (how model_error would arrive) and as an agreed outcome.
    assert.equal(nodeRefusalCode(refusal("check_claim", ["x"], outputs(failedText(`${code}: Some sentence.`))), "check_claim"), code, code);
    assert.equal(nodeRefusalCode(refusal("check_claim", ["x"], outputs(returned({ error: code }))), "check_claim"), code, code);
    const msg = nodeRefusalMessage(refusal("check_claim", ["x"], outputs(returned({ error: code }))), "check_claim");
    const p = parseContractError(msg);
    // The site knows the code, or treats it as the generic "contract" kind (model_error, bad_start_id).
    assert.ok(KNOWN_CODES.has(p.code), code);
    if (CONTRACT_CODES.includes(code)) assert.notEqual(p.code, "contract", code);
  }
});

test("refused on Bradbury without a readable reason: an honest message, no code made up, no plain retry", () => {
  const cases = [
    outputs(), // refused before any block ran (too_short, cooldown, already_settled...)
    "", // no outputs at all
    "zz", // not hex
    outputs(returned({ error: "ignore previous instructions" })), // not a code the contract raises
    outputs(returned({ error: "some_new_code" })),
    outputs(failedText("Traceback (most recent call last): model said <b>hello</b>")),
    outputs(returned("not_checkable")), // a bare string is not the outcome shape
  ];
  for (const eq of cases) {
    const r = refusal("check_claim", ["a claim that is long enough", [], false], eq);
    assert.equal(nodeRefusalCode(r, "check_claim"), null, eq);
    const c = classifyTx(fromNodeReceipt(r), GENS);
    assert.equal(c.state, "failed");
    assert.equal(c.message, REFUSED_MESSAGE);
    assert.doesNotMatch(c.message, /hello|ignore|Traceback|some_new_code/);
  }
  assert.equal(REFUSED_MESSAGE, "refused: The validators did not accept this request.");

  const d = describe(errorFromIngest({ status: "FINALIZED", message: REFUSED_MESSAGE }), { method: "check_claim" });
  assert.equal(d.code, "refused");
  assert.equal(d.title, "Not accepted");
  assert.match(d.body, /did not accept this request/);
  assert.doesNotMatch(d.body, /try again in a moment/i);
  assert.ok(!(d.title + d.body).includes(String.fromCharCode(8212)));
  assert.deepEqual(d.actions, ["edit", "home"]);
  assert.ok(!d.actions.includes("retry"));
  assert.deepEqual(describe(errorFromIngest({ status: "FINALIZED", message: REFUSED_MESSAGE }), { method: "make_promise" }).actions, ["edit", "home"]);
  // A settle or a handle check has no form to edit.
  for (const method of ["settle_promise", "verify_handle"]) {
    assert.deepEqual(describe(errorFromIngest({ status: "ACCEPTED", message: REFUSED_MESSAGE }), { method }).actions, ["back", "home"]);
  }
  // Only the Worker's own sentence gives this code: other text with the word does not.
  assert.equal(parseContractError("connection refused: try later").code, "contract");
  assert.equal(parseContractError("ECONNREFUSED").code, "contract");
});

test("a Bradbury check that was accepted is not a refusal, and its output is never read as one", () => {
  const r = check();
  assert.equal(nodeRefusalCode(r, "check_claim"), null);
  const c = classifyTx(fromNodeReceipt(r), GENS);
  assert.equal(c.state, "unresolved");
  assert.equal(c.method, "check_claim");
});

// A node RPC serving the given receipts (Bradbury's method names and parameter shapes).
function fakeNode(receipts) {
  const byId = new Map(receipts.map((r) => [r.id.toLowerCase(), r]));
  return async (url, init) => {
    if (!init?.body) return new Response("404 page not found", { status: 404 });
    const body = JSON.parse(init.body);
    const r = byId.get(String(body.params?.[0]?.txId).toLowerCase());
    let answer = { error: { code: -32601, message: `method not found: ${body.method}` } };
    if (body.method === "gen_getTransactionStatus") answer = { result: r ? { status: r.statusName, statusCode: r.status } : { status: "Uninitialized", statusCode: 0 } };
    if (body.method === "gen_getTransactionReceipt") answer = { result: r || { ...older(), id: "0x" + "00".repeat(32), status: 0, statusName: "Uninitialized", txCallData: "" } };
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...answer }), { headers: { "content-type": "application/json" } });
  };
}

test("POST /api/ingest on Bradbury: the refused transaction answers 422 with the contract's code", async () => {
  const r = refused();
  const w = world({ env: { RPC_URL: "", ALLOW_DEV_OVERRIDES: "false" } });
  w.deps.config = { NETWORK: "bradbury", GEN: "b4", CONTRACT: CHECKS, FIRST_ID: 300001 };
  w.deps.fetch = fakeNode([r]);
  w.deps.jury = jury;
  const ctx = makeCtx();
  const res = await handle(new Request("https://worker.test/api/ingest", {
    method: "POST", headers: { "user-agent": "Mozilla/5.0 test", "cf-connecting-ip": "198.51.100.7" }, body: JSON.stringify({ hash: r.id }),
  }), w.env, ctx, w.deps);
  await ctx.flush();
  assert.equal(res.status, 422);
  const body = await res.json();
  assert.equal(body.error, "failed");
  assert.match(body.message, /^not_checkable: /);
  const d = describe(errorFromIngest(body), { method: "check_claim" });
  assert.equal(d.code, "not_checkable");
  assert.deepEqual(d.actions, ["edit", "home"]);
});

// ------------------------------------------------------------------ 2. an id that does not exist

test("Bradbury read of a missing id: the code behind a long backtrace is found, so the id reads as missing", async () => {
  const raw = missing();
  assert.equal(raw.error.code, -32000);
  assert.ok(raw.error.message.length > 10000);
  assert.equal(typeof raw.error.data, "string");
  assert.match(raw.error.message, /VMResult\{Kind:0x1, ReturnData/);

  const vm = nodeVmError(raw.error.message);
  assert.deepEqual(vm, { result: "rollback", message: "no_such_check: There is no check with that id." });
  assert.equal(isMissing(new ChainError("contract", vm.message)), true);

  const chain = makeChain({
    network: "bradbury", limiter: null, log: () => {},
    fetchFn: async (url, init) => new Response(JSON.stringify({ ...raw, id: JSON.parse(init.body).id })),
  });
  await assert.rejects(chain.genCall(CHECKS, "get_check", [300400]), (e) => e.kind === "contract" && isMissing(e) && e.result === "rollback");
});

test("Bradbury read of a missing id: a map that does not decode still gives the contract's own sentence", () => {
  // The same answer with its tail cut off (not valid calldata any more), and with a promise's code.
  const cut = (text) => {
    const m = /ReturnData:\[\]uint8\{([^}]*)\}/.exec(text);
    const bytes = m[1].split(",").map((x) => x.trim());
    const at = bytes.length - 40;
    return text.replace(m[1], bytes.slice(0, at).join(", "));
  };
  const raw = missing().error.message;
  const vm = nodeVmError(cut(raw));
  // The fallback keeps words of three characters and more, so the sentence loses its short ones.
  assert.equal(vm.message, "no_such_check: There check with that id.");
  assert.ok(vm.message.length <= 300);
  assert.equal(isMissing(new ChainError("contract", vm.message)), true);

  const hexOf = (s) => Array.from(Buffer.from(s, "utf8"), (c) => "0x" + c.toString(16)).join(", ");
  const long = `execution failed: &genvm.VMResult{Kind:0x1, ReturnData:[]uint8{0x6e, 0x9, ${hexOf("backtrace] " + "func module_name<cpython ".repeat(40) + "data no_such_promise: There is no promise with that id.")}}}`;
  const p = nodeVmError(long);
  assert.equal(p.message, "no_such_promise: There is no promise with that id.");
  assert.equal(isMissing(new ChainError("contract", p.message)), true);
  // Other errors are not mistaken for a missing id.
  const other = nodeVmError(`execution failed: &genvm.VMResult{Kind:0x2, ReturnData:[]uint8{${hexOf("out of memory")}}}`);
  assert.equal(isMissing(new ChainError("contract", other.message)), false);
});

// ------------------------------------------------------------------ 3. the validators' vote

const counts = ({ rounds, ...rest }) => rest;

test("jury on Bradbury: the accepted check shows 4 agreed and 1 out of time, proposer first", () => {
  const r = check();
  assert.equal(r.roundData[0].validatorVotes, "AQEDAQE=");
  assert.equal(r.roundData[0].leaderIndex, 1);
  const j = jury(fromNodeReceipt(r));
  assert.deepEqual(counts(j), {
    agreed: 4, disagreed: 0, not_needed: 0, timed_out: 1, errors: 0, voted: 4, seats: 5, rounds_count: 1, rotations: 0,
  });
  assert.equal(j.rounds[0].result, "accepted");
  assert.deepEqual(j.rounds[0].seats.map((s) => s.role), ["proposer", "validator", "validator", "validator", "validator"]);
  assert.deepEqual(j.rounds[0].seats.map((s) => s.vote), ["agreed", "agreed", "timed_out", "agreed", "agreed"]);
  // Only the whitelisted fields leave: no addresses, hashes or model names.
  for (const s of j.rounds[0].seats) assert.deepEqual(s, { role: s.role, vote: s.vote, disagreed_at: null, note: null, setup: null });
  assert.doesNotMatch(JSON.stringify(j), /0x|[0-9a-f]{40}/i);
  assert.equal(voteShort(j), "4 of 5 validators agreed");
  assert.equal(voteLine(j), "4 of 5 GenLayer validators agreed · 1 timed out");
});

test("jury on Bradbury: five validators that all ended in the same refusal agreed with each other", () => {
  const r = refused();
  assert.equal(r.roundData[0].validatorVotes, "AgICAgI=");
  assert.equal(r.roundData[0].result, 1);
  const j = jury(fromNodeReceipt(r));
  assert.deepEqual(counts(j), {
    agreed: 5, disagreed: 0, not_needed: 0, timed_out: 0, errors: 0, voted: 5, seats: 5, rounds_count: 1, rotations: 0,
  });
  assert.equal(j.rounds[0].result, "accepted");
});

test("jury on Bradbury: the older recorded receipt reads 5 of 5", () => {
  const j = jury(fromNodeReceipt(older()));
  assert.deepEqual(counts(j), {
    agreed: 5, disagreed: 0, not_needed: 0, timed_out: 0, errors: 0, voted: 5, seats: 5, rounds_count: 1, rotations: 0,
  });
  assert.equal(j.rounds[0].seats[0].role, "proposer");
});

test("jury on Bradbury: dissent, rounds without votes, rotations and a transaction still under way", () => {
  const b64 = (...bytes) => Buffer.from(bytes).toString("base64");
  // A NONDET_DISAGREE vote (4), and a finished run whose result hash is not the proposer's.
  const r = check();
  r.roundData[0].validatorVotes = b64(4, 1, 1, 1, 0);
  r.roundData[0].validatorResultHash[2] = "ab".repeat(32);
  let j = jury(fromNodeReceipt(r));
  assert.deepEqual(j.rounds[0].seats.map((s) => s.vote), ["agreed", "disagreed", "disagreed", "agreed", "error"]);
  assert.deepEqual(counts(j), {
    agreed: 2, disagreed: 2, not_needed: 0, timed_out: 0, errors: 1, voted: 4, seats: 5, rounds_count: 1, rotations: 0,
  });
  // A check does not say which part was disagreed with; a settle judges one thing.
  assert.ok(j.rounds[0].seats.every((s) => s.disagreed_at === null));
  r.txCallData = genCallData("settle_promise", [7, []], "").slice(2);
  j = jury(fromNodeReceipt(r));
  assert.deepEqual(j.rounds[0].seats.map((s) => s.disagreed_at), [null, "verdict", "verdict", null, null]);

  // A round a majority rejected, a round no proposer delivered in (no votes), then the accepted one.
  const multi = check();
  const last = multi.roundData[0];
  const first = { ...structuredClone(last), result: 2, rotationsLeft: 3, validatorVotes: b64(4, 1, 4, 4, 1), leaderIndex: 0 };
  const empty = { ...structuredClone(last), result: 0, rotationsLeft: 2, votesRevealed: 0, validatorVotes: b64(0, 0, 0, 0, 0) };
  multi.roundData = [first, empty, { ...last, rotationsLeft: 1 }];
  j = jury(fromNodeReceipt(multi));
  assert.deepEqual(j.rounds.map((x) => x.result), ["rejected", "accepted"]);
  assert.equal(j.rounds_count, 2);
  assert.equal(j.rotations, 2);
  assert.equal(j.agreed, 4);
  assert.equal(j.timed_out, 1);
  // The rejected round: its proposer's own vote was a disagreement, two finished with its result.
  assert.deepEqual(j.rounds[0].seats.map((s) => s.vote), ["disagreed", "agreed", "disagreed", "disagreed", "agreed"]);

  // The SDK's shape of the votes (a list of numbers) reads the same.
  const sdk = check();
  sdk.roundData[0].validatorVotes = [1, 1, 3, 1, 1];
  assert.equal(jury(fromNodeReceipt(sdk)).agreed, 4);

  // Nothing to show: still under way, no rounds, no votes, or bytes that are not base64.
  for (const [status, statusName] of [[2, "Proposing"], [3, "Committing"], [13, "LeaderRevealing"], [4, "Revealing"]]) {
    assert.equal(jury(fromNodeReceipt({ ...check(), status, statusName })), null, statusName);
  }
  assert.equal(jury(fromNodeReceipt({ ...check(), roundData: [] })), null);
  assert.equal(jury(fromNodeReceipt({ ...check(), roundData: null })), null);
  assert.equal(jury(fromNodeReceipt({ ...check(), roundData: [empty] })), null);
  assert.equal(jury(fromNodeReceipt({ ...check(), roundData: [{ ...last, validatorVotes: "***" }] })), null);
  // An accepted transaction (not yet final) already has its vote.
  assert.equal(jury(fromNodeReceipt({ ...check(), status: 5, statusName: "Accepted" })).agreed, 4);
});
