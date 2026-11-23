// BN-14 (6) and BN-02 (3): every failure becomes plain copy with a next step.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AppError, parseContractError, errorFromTx, errorFromIngest, classifyError, withRetry, describe, CONTRACT_CODES, KNOWN_CODES,
} from "../src/errors.js";
import { UI, PRODUCT_NAME } from "../src/copy.js";

const rolledBack = (message, status = "ACCEPTED") => ({
  status,
  consensus_data: { leader_receipt: [{ mode: "leader", execution_result: "ERROR", result: Buffer.from([1, ...Buffer.from(message)]).toString("base64") }] },
});

test("contract errors are read as <code>: <sentence>", () => {
  assert.deepEqual(parseContractError("forecast: We check what already happened."), { code: "forecast", message: "We check what already happened." });
  assert.equal(parseContractError("UserError: post_unavailable: X did not show this post").code, "post_unavailable");
  assert.equal(parseContractError("[rollback] cooldown: this promise was checked less than an hour ago").code, "cooldown");
  const other = parseContractError("brand_new_code: Something new happened");
  assert.equal(other.code, "contract");
  assert.equal(other.message, "Something new happened");
  assert.deepEqual(parseContractError("the claim is too short to check"), { code: "contract", message: "the claim is too short to check" });
  // Track A's extra codes are not in the spec's list: they get the generic message.
  assert.equal(parseContractError("model_error: The model answer had no valid verdict.").code, "contract");
  assert.equal(parseContractError("bad_start_id: start_id must be 1 or more.").code, "contract");
});

test("no_handle from make_promise (a malformed handle) reads differently from verify_handle's", () => {
  assert.equal(parseContractError("no_handle: An X handle is 1 to 15 letters, digits or underscores.").code, "bad_handle");
  assert.equal(parseContractError("no_handle: This promise has no X handle.").code, "no_handle");
  assert.equal(classifyError(new Error("UserError: no_handle: An X handle is 1 to 15 letters, digits or underscores.")).code, "bad_handle");
  const d = describe(errorFromIngest({ error: "failed", status: "ACCEPTED", message: "no_handle: An X handle is 1 to 15 letters, digits or underscores." }));
  assert.equal(d.body, "An X handle is 1 to 15 letters, digits or underscores.");
  assert.ok(d.actions.includes("edit"));
});

test("unknown codes and unexpected errors get a generic, friendly message without raw text", () => {
  const model = describe(errorFromIngest({ error: "failed", status: "ACCEPTED", message: "model_error: The model answer had no valid verdict." }));
  assert.equal(model.code, "contract");
  assert.equal(model.title, "The validators could not finish");
  assert.ok(!model.body.includes("model answer"), "the raw sentence stays off the page");
  assert.equal(model.detail, "The model answer had no valid verdict.", "but is kept for the console");
  assert.ok(model.actions.includes("retry"));
  const odd = describe(new Error("Cannot read properties of undefined (reading 'x')"));
  assert.equal(odd.code, "unknown");
  assert.equal(odd.body, "Nothing was recorded. Try again in a moment.");
});

test("final statuses that record nothing get their own screens", () => {
  assert.equal(errorFromTx({ status: "UNDETERMINED" }).code, "no_majority");
  assert.equal(errorFromTx({ status: "LEADER_TIMEOUT" }).code, "timeout");
  assert.equal(errorFromTx({ status: "VALIDATORS_TIMEOUT" }).code, "timeout");
  assert.equal(errorFromTx({ status: "CANCELED" }).code, "canceled");
  const e = errorFromTx(rolledBack("not_checkable: it reads as an opinion"));
  assert.equal(e.code, "not_checkable");
  assert.equal(e.detail, "it reads as an opinion");
  assert.equal(errorFromTx({ status: "ACCEPTED" }).code, "failed");
  // An UNDETERMINED transaction later reads FINALIZED with result MAJORITY_DISAGREE (live:
  // x.com/jack/status/20), its last leader's receipt still SUCCESS: still nothing was recorded.
  const lost = { status: "FINALIZED", result_name: "MAJORITY_DISAGREE", result: 7, consensus_data: { leader_receipt: [{ mode: "leader", execution_result: "SUCCESS", result: "AAk=" }] } };
  assert.equal(errorFromTx(lost).code, "no_majority");
  assert.equal(errorFromTx(lost, "FINALIZED").code, "no_majority");
  assert.deepEqual(describe(errorFromTx(lost), { method: "check_post" }).actions, ["retry_panel", "home"]);
});

test("the Worker's 422 answer maps the same way", () => {
  assert.equal(errorFromIngest({ error: "failed", status: "UNDETERMINED" }).code, "no_majority");
  assert.equal(errorFromIngest({ error: "failed", status: "ACCEPTED", message: "x_unavailable: X did not answer" }).code, "x_unavailable");
  assert.equal(errorFromIngest({ error: "failed", status: "ACCEPTED" }).code, "failed");
});

test("Studio's busy codes, HTML pages, 5xx answers and dropped connections are recognised", () => {
  for (const code of [-32005, -32006, -32029, -32030, -32031]) assert.equal(classifyError({ code, message: "rate limited" }).code, "busy", String(code));
  const nested = new Error("RPC Request failed.", { cause: { code: -32029, message: "Too many requests" } });
  assert.equal(classifyError(nested).code, "busy");
  const html = classifyError(new Error("HTTP request failed. Status: 502 Details: <!DOCTYPE html><html>Bad gateway</html>"));
  assert.equal(html.code, "network");
  assert.equal(html.retryable, true);
  assert.equal(classifyError(Object.assign(new Error("Server error"), { status: 503 })).code, "network");
  assert.equal(classifyError(new TypeError("Failed to fetch")).code, "network");
  assert.equal(classifyError(new Error("execution reverted: forecast: We check what already happened.")).code, "forecast");
  const odd = classifyError(new Error("Something odd\nwith a second line"));
  assert.equal(odd.code, "unknown");
  assert.equal(odd.detail, "Something odd");
  const same = new AppError("paused");
  assert.equal(classifyError(same), same);
});

test("withRetry retries network failures three times with backoff, and nothing else", async () => {
  const waits = [];
  const sleep = async (ms) => void waits.push(ms);
  let calls = 0;
  await assert.rejects(
    withRetry(async () => {
      calls++;
      throw new Error("HTTP request failed. Status: 500");
    }, { sleep, base: 100 }),
    (e) => e.code === "network"
  );
  assert.equal(calls, 3);
  assert.deepEqual(waits, [100, 200]);

  calls = 0;
  await assert.rejects(withRetry(async () => { calls++; throw { code: -32029 }; }, { sleep }), (e) => e.code === "busy");
  assert.equal(calls, 1);

  calls = 0;
  const v = await withRetry(async () => {
    if (++calls < 2) throw new TypeError("Failed to fetch");
    return "0xabc";
  }, { sleep });
  assert.equal(v, "0xabc");
  assert.equal(calls, 2);
});

test("every known failure has a title, a body and a next step", () => {
  for (const code of KNOWN_CODES) {
    assert.ok(UI[`err.${code}.title`], `title for ${code}`);
    assert.ok(UI[`err.${code}.body`], `body for ${code}`);
    const d = describe(new AppError(code, "detail text"));
    assert.equal(d.title, UI[`err.${code}.title`].replace("{product}", PRODUCT_NAME));
    assert.equal(d.body, UI[`err.${code}.body`]);
    assert.equal(d.code, code);
    assert.ok(d.actions.length > 0, code);
  }
  for (const code of CONTRACT_CODES) assert.ok(KNOWN_CODES.has(code));
});

test("a handle check X could not read sends the maker back to the promise, never to paste a claim", () => {
  const err = errorFromIngest({ error: "failed", status: "ACCEPTED", message: "post_unavailable: That post is deleted, private or does not exist." });
  const d = describe(err, { method: "verify_handle" });
  assert.ok(!d.actions.includes("paste_text"), "pasting a post's words is a claim check, not a handle check");
  assert.ok(d.actions.includes("back"), "back to the promise, to paste another link");
  assert.ok(!/paste its words/i.test(d.body), d.body);
  assert.equal(d.body, UI["err.post_unavailable.verify"]);
  // A post check keeps its one-tap switch to pasting the text (BN-14 (6)).
  assert.ok(describe(err, { method: "check_post" }).actions.includes("paste_text"));
  assert.ok(describe(err).actions.includes("paste_text"));
  assert.ok(!describe(new AppError("post_unavailable"), { method: "settle_promise" }).actions.includes("paste_text"));
});

// check_claim refuses a typed claim that is not written in English: the validators agree on it as
// data, like a forecast, and the contract then raises "not_english: <sentence>".
test("a typed claim that is not in English gets its own screen and goes back to the form", () => {
  // The contract's own sentence (contracts/outvoted.py OUTCOMES), as studionet raised it live.
  const sentence = "Claims are checked in English, so type the claim in English.";
  const message = `not_english: ${sentence}`;
  assert.ok(CONTRACT_CODES.includes("not_english") && KNOWN_CODES.has("not_english"));
  assert.deepEqual(parseContractError(message), { code: "not_english", message: sentence });
  assert.equal(parseContractError(`UserError: ${message}`).code, "not_english");
  assert.equal(errorFromTx(rolledBack(message)).code, "not_english");
  assert.equal(classifyError(new Error(`execution reverted: ${message}`)).code, "not_english");
  const d = describe(errorFromIngest({ error: "failed", status: "ACCEPTED", message }), { method: "check_claim" });
  assert.equal(d.code, "not_english");
  assert.deepEqual(d.actions, ["edit", "home"], "edit the claim, or check something else");
  assert.deepEqual(d.actions, describe(new AppError("forecast")).actions, "the same next steps as a forecast");
  assert.equal(d.title, "Not in English");
  assert.equal(d.body, "Claims are checked in English, so please type yours in English. A link to an X post works in any language.");
  assert.equal(d.detail, sentence, "the contract's own sentence stays in the console");
  assert.equal(d.retryable, false, "sending the same words again would be refused again");
});

test("the next steps match the spec", () => {
  assert.ok(describe(new AppError("post_unavailable")).actions.includes("paste_text"));
  assert.ok(describe(new AppError("no_majority")).actions.includes("retry_panel"));
  assert.ok(describe(new AppError("timeout")).actions.includes("retry"));
  assert.ok(describe(new AppError("not_checkable")).actions.includes("edit"));
  assert.ok(!describe(new AppError("not_english")).actions.includes("retry"), "a refused claim is edited, not resent");
  assert.equal(describe(new AppError("forecast")).body, "We check what already happened. Predictions about the future can't be checked.");
  assert.equal(describe(new AppError("busy")).body, "GenLayer's test network is busy. Try again in a minute.");
  assert.equal(describe(new AppError("contract", "deadline is not a real date")).body, "The validators could not complete this request, so nothing was recorded. Try again in a moment.");
  assert.equal(describe(new Error("weird")).code, "unknown");
  assert.equal(describe(new AppError("brand_new_code")).code, "unknown", "a code nobody knows");
});

// R-01: the hardened contract's refusals. A refusal that will always be refused never offers Retry.
test("promise_limit, maker_only and a link to X get their own screens, without Retry", () => {
  const limit = "You have 5 open promises: settle one before making another.";
  const soon = "You made a promise less than 10 minutes ago, so wait a little before the next one.";
  assert.deepEqual(parseContractError(`promise_limit: ${limit}`), { code: "promise_limit", message: limit });
  assert.equal(parseContractError(`promise_limit: ${soon}`).code, "promise_limit");
  assert.equal(parseContractError("maker_only: Before the deadline only the person who made this promise can add links.").code, "maker_only");
  const x = parseContractError("bad_url: Links to X cannot be added: give a public page instead.");
  assert.equal(x.code, "bad_url_x");
  assert.equal(parseContractError("bad_url: Links must be public https:// pages.").code, "bad_url");
  assert.equal(parseContractError("bad_url: Paste a link to an X post, like x.com/name/status/123.").code, "bad_url");
  for (const code of ["promise_limit", "maker_only", "bad_url_x", "cooldown"]) {
    const d = describe(new AppError(code));
    assert.ok(KNOWN_CODES.has(code), code);
    assert.ok(!d.actions.includes("retry") && !d.actions.includes("retry_panel"), `${code} offers no retry`);
    assert.notEqual(d.title, UI["err.contract.title"], code);
    assert.doesNotMatch(d.body, /try again in a moment/i, code);
  }
  assert.match(describe(new AppError("promise_limit")).body, /5 open promises/);
  assert.match(describe(new AppError("promise_limit")).body, /10 minutes/);
  assert.match(describe(new AppError("bad_url_x")).body, /Links to X/);
  assert.equal(errorFromIngest({ error: "failed", status: "ACCEPTED", message: `promise_limit: ${limit}` }).code, "promise_limit");
  assert.equal(errorFromTx(rolledBack(`maker_only: Before the deadline only the person who made this promise can add links.`)).code, "maker_only");
});

test("the GenVM v0.3 wrapper UserError('...') is taken off before the code is read", () => {
  const limit = "You have 5 open promises: settle one before making another.";
  for (const wrapped of [
    `UserError('promise_limit: ${limit}')`,
    `UserError("promise_limit: ${limit}")`,
    `UserError(message='promise_limit: ${limit}')`,
    `genlayer.vm.UserError('promise_limit: ${limit}')`,
    `UserError: promise_limit: ${limit}`,
  ]) {
    assert.deepEqual(parseContractError(wrapped), { code: "promise_limit", message: limit }, wrapped);
    assert.equal(classifyError(new Error(wrapped)).detail, limit, wrapped);
  }
  const cool = parseContractError("UserError('cooldown: This promise was checked less than 24 hours ago, and only its maker can ask again sooner.')");
  assert.deepEqual(cool, { code: "cooldown", message: "This promise was checked less than 24 hours ago, and only its maker can ask again sooner." });
  // a sentence with an apostrophe inside the wrapper (Python prints it with double quotes or escaped)
  assert.equal(parseContractError(`UserError("bad_url: One of the links isn't public.")`).message, "One of the links isn't public.");
  assert.equal(parseContractError(`UserError('bad_url: One of the links isn\\'t public.')`).message, "One of the links isn't public.");
  const other = parseContractError("UserError('brand_new_code: Something new happened')");
  assert.deepEqual(other, { code: "contract", message: "Something new happened", raw_code: "brand_new_code" });
  // text that only ends like a wrapper is left alone
  assert.equal(parseContractError("forecast: We check what already happened (see 'How it works')").message, "We check what already happened (see 'How it works')");
  assert.equal(errorFromTx(rolledBack(`UserError('maker_only: Before the deadline only the person who made this promise can add links.')`)).code, "maker_only");
});

test("the cooldown copy names both waits: 24 hours before the deadline, 1 hour after it", () => {
  const body = UI["err.cooldown.body"];
  assert.match(body, /24 hours before the deadline/);
  assert.match(body, /1 hour after it/);
  assert.doesNotMatch(body, /less than an hour/);
});
