// BN-02: transaction helpers on real studionet dumps (web/test/fixtures, read-only).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  isDone, isSuccess, leaderOf, returnedValue, decodeResult, leaderError, callOf, itemRefFromTx, validatorsProgress,
  wasRotated, statusOf, createdMs, DONE_STATUSES, noMajority, resultNameOf,
} from "../src/tx.js";

const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.raw.json`, import.meta.url), "utf8")).result;
const b64 = (bytes) => Buffer.from(bytes).toString("base64");

test("returnedValue reads the leader's return value: post1 1, claim2 2, make 1, settle KEPT", () => {
  assert.equal(returnedValue(load("post1")), 1);
  assert.equal(returnedValue(load("claim2")), 2);
  assert.equal(returnedValue(load("make")), 1);
  assert.equal(returnedValue(load("settle")), "KEPT");
});

test("isSuccess is true for the finalized fixtures and false once the status is UNDETERMINED", () => {
  for (const f of ["post1", "claim2", "make", "settle"]) assert.equal(isSuccess(load(f)), true, f);
  const copy = structuredClone(load("claim2"));
  copy.status = "UNDETERMINED";
  assert.equal(isSuccess(copy), false);
});

// Live on 10 November 2026, x.com/jack/status/20 ended UNDETERMINED, then read FINALIZED with result
// MAJORITY_DISAGREE (7) while its last leader's receipt said SUCCESS and returned 1, the id of an
// unrelated check. Nothing was recorded, so the page must not open check 1.
test("isSuccess is false for a transaction no majority accepted, even once it reads FINALIZED", () => {
  const lost = (patch) => Object.assign(structuredClone(load("post1")), patch);
  for (const tx of [
    lost({ result_name: "MAJORITY_DISAGREE", result: 7 }),
    lost({ result_name: undefined, result: 7 }),
    lost({ result_name: undefined, result: undefined, resultName: "MAJORITY_DISAGREE" }),
    lost({ result_name: "NO_MAJORITY", result: 5 }),
    lost({ status: "ACCEPTED", result_name: "MAJORITY_DISAGREE" }),
  ]) {
    assert.equal(returnedValue(tx), 1, "the last leader still returned an id");
    assert.equal(noMajority(tx), true);
    assert.equal(isSuccess(tx), false);
  }
  assert.equal(resultNameOf(lost({ result_name: undefined, result: "7" })), "MAJORITY_DISAGREE");
  assert.equal(noMajority(load("post1")), false, "MAJORITY_AGREE");
  assert.equal(noMajority(lost({ status: "COMMITTING", result_name: "NO_MAJORITY" })), false, "a round in progress is not finished");
});

test("isSuccess requires the leader's execution_result to be SUCCESS", () => {
  const copy = structuredClone(load("settle"));
  for (const r of [].concat(copy.consensus_data.leader_receipt)) r.execution_result = "ERROR";
  assert.equal(isSuccess(copy), false);
  const pending = structuredClone(load("make"));
  pending.status = "COMMITTING";
  assert.equal(isSuccess(pending), false);
});

test("isDone is true only for final statuses", () => {
  for (const s of DONE_STATUSES) assert.equal(isDone(s), true, s);
  for (const s of ["ACCEPTED", "FINALIZED", "UNDETERMINED", "CANCELED", "LEADER_TIMEOUT", "VALIDATORS_TIMEOUT"]) assert.ok(isDone(s));
  for (const s of ["PENDING", "PROPOSING", "COMMITTING", "REVEALING", "", undefined]) assert.equal(isDone(s), false, String(s));
  assert.equal(isDone("accepted"), true);
});

test("leaderOf takes the receipt with mode leader from an array or a single object", () => {
  const tx = load("claim2");
  assert.equal(leaderOf(tx).mode, "leader");
  const single = { consensus_data: { leader_receipt: { mode: "leader", execution_result: "SUCCESS" } } };
  assert.equal(leaderOf(single).mode, "leader");
  const reversed = { consensus_data: { leader_receipt: [...tx.consensus_data.leader_receipt].reverse() } };
  assert.equal(leaderOf(reversed).mode, "leader");
  assert.equal(leaderOf({}), null);
  assert.equal(leaderOf(null), null);
});

test("returnedValue also reads genlayer-js's decoded shape and strips JSON quotes", () => {
  const decoded = (readable) => ({
    status: "ACCEPTED",
    consensus_data: { leader_receipt: [{ mode: "leader", execution_result: "SUCCESS", result: { status: "return", payload: { readable } } }] },
  });
  assert.equal(returnedValue(decoded('"KEPT"')), "KEPT");
  assert.equal(returnedValue(decoded("12")), 12);
  assert.equal(returnedValue(decoded("true")), true);
  assert.equal(isSuccess(decoded("1")), true);
});

test("decodeResult and leaderError read a rolled-back UserError", () => {
  const msg = "forecast: We check what already happened.";
  const r = b64([1, ...Buffer.from(msg, "utf8")]);
  assert.deepEqual(decodeResult(r), { code: "rollback", message: msg });
  const tx = { status: "ACCEPTED", consensus_data: { leader_receipt: [{ mode: "leader", execution_result: "ERROR", result: r }] } };
  assert.equal(leaderError(tx), msg);
  assert.equal(returnedValue(tx), undefined);
  assert.equal(isSuccess(tx), false);
  assert.equal(leaderError(load("claim2")), null);
  assert.deepEqual(decodeResult(""), { code: "none" });
});

test("callOf decodes the method and its arguments from the calldata", () => {
  assert.deepEqual(callOf(load("settle")), { method: "settle_promise", args: [1, []] });
  assert.deepEqual(callOf(load("claim2")), { method: "check_claim", args: ["Humans only use 10% of their brains", []] });
  assert.equal(callOf(load("post1")).method, "check_post");
  assert.equal(callOf(load("make")).method, "make_promise");
  assert.deepEqual(callOf({}), { method: "", args: [] });
});

test("itemRefFromTx: new ids from the return value, promise ids from the arguments", () => {
  assert.deepEqual(itemRefFromTx(load("post1")), { kind: "v", id: 1 });
  assert.deepEqual(itemRefFromTx(load("claim2")), { kind: "v", id: 2 });
  assert.deepEqual(itemRefFromTx(load("make")), { kind: "p", id: 1 });
  assert.deepEqual(itemRefFromTx(load("settle")), { kind: "p", id: 1 });
  assert.equal(itemRefFromTx(load("fb")), null); // another contract's method
});

test("validatorsProgress counts COMMITTING.VALIDATOR_<i>.RUN_END keys", () => {
  assert.deepEqual(validatorsProgress(load("stuck")), { done: 0, total: 5 });
  const tx = structuredClone(load("stuck"));
  tx.consensus_history.current_monitoring["COMMITTING.VALIDATOR_0.RUN_END"] = 1;
  tx.consensus_history.current_monitoring["COMMITTING.VALIDATOR_3.RUN_END"] = 1;
  assert.deepEqual(validatorsProgress(tx), { done: 2, total: 5 });
  assert.deepEqual(validatorsProgress({}), { done: 0, total: 0 });
});

test("wasRotated sees the leader rotation in the settle transaction (BN-05 How it works example)", () => {
  assert.equal(wasRotated(load("settle")), true);
  assert.equal(wasRotated(load("claim2")), false);
  assert.equal(load("settle").hash, "0x217cc90d1bfcb30149158b33ac8930e16250faeae08eb108674cfb7618b3fd5d");
});

test("statusOf and createdMs", () => {
  assert.equal(statusOf(load("stuck")), "COMMITTING");
  assert.equal(statusOf({ statusName: "accepted" }), "ACCEPTED");
  assert.equal(statusOf(null), "");
  assert.equal(createdMs(load("claim2")), Date.parse("2026-11-09T13:31:29.402880+00:00"));
});
