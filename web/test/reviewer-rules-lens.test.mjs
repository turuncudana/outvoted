// REVIEWER TESTS (rules and user-facing lens), written as web/review-tests/ and moved into the
// suite after the defects were fixed. Each test states the behaviour the brief or the docs promise.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resetState } from "../worker/api.js";
import { claimBody, hashOf, post, relayWorld } from "./fixtures/relay-helpers.mjs";
import { relayWrite } from "../src/relay.js";
import { renderLegal } from "../src/views/legal.js";
import { L } from "../src/copy.js";

beforeEach(() => resetState());
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const rows = (w) => w.db.all("SELECT state, hash, error FROM relay ORDER BY id");

// R1. src/relay.js retries a 503 "unavailable" and says: "The Worker answers a repeat of the same
// request with the same transaction, so trying again never sends twice." The Worker gives a send
// up after LOCK.sendMs and answers 503 unavailable, while the SDK call it raced is still running
// and can still broadcast. The row is marked failed, so the site's automatic retry is a brand new
// request: a second transaction and a second fee deposit for one click, and the first transaction
// is on no row (it counts against no cap and is never backfilled).
test("R1: a send the Worker gave up on is not sent a second time by the site's own retry", async () => {
  const w = relayWorld({ timing: { pollMs: 2, sendMs: 30 } });
  const broadcast = [];
  w.relay.onSend = async () => {
    await pause(80); // slower than sendMs: the Worker has answered 503 by now
    const hash = hashOf(broadcast.length + 1);
    broadcast.push(hash); // the transaction reached the network all the same
    return { hash, fee_wei: "100000000000000000" };
  };
  const answers = [];
  const hash = await relayWrite("check_claim", claimBody().args, { fees: true, relay: { open: true } }, {
    sleep: () => pause(100),
    post: async (body) => {
      const r = await post(w, body);
      answers.push(`${r.status} ${r.body.error || "ok"}`);
      return { ok: r.status === 200, status: r.status, data: r.body };
    },
  }).catch((e) => `threw ${e.code}`);
  await pause(200);
  console.log("R1 answers:", answers, "result:", hash, "broadcast:", broadcast.length, "rows:", JSON.stringify(rows(w)));
  assert.equal(broadcast.length, 1, `one click produced ${broadcast.length} transactions`);
});

// R1b. The same, seen from the daily cap: with a cap of 1, a given-up send frees its slot although
// its transaction went out, so the relay pays for more transactions than the cap allows.
test("R1b: the daily cap bounds what the relay actually sends", async () => {
  const w = relayWorld({ env: { RELAY_DAILY_CAP: "1" }, timing: { pollMs: 2, sendMs: 30 } });
  let broadcast = 0;
  w.relay.onSend = async () => {
    await pause(60);
    broadcast++;
    return { hash: hashOf(broadcast), fee_wei: "100000000000000000" };
  };
  const statuses = [];
  for (let i = 0; i < 3; i++) {
    statuses.push((await post(w, claimBody(i), { ip: `203.0.113.${i + 1}` })).status);
    await pause(80);
  }
  console.log("R1b statuses:", statuses, "broadcast:", broadcast, "cap: 1");
  assert.ok(broadcast <= 1, `cap 1, but ${broadcast} transactions were broadcast`);
});

// R2. The privacy page on a fee network. The relay paragraph is added, but section 5 still says
// that sending a request talks to GenLayer's network straight from the browser, which is no longer
// what happens there (the brief: the browser never talks to the RPC on a fee network).
test("R2: the privacy page on a fee network does not say the browser talks to GenLayer directly", () => {
  const html = renderLegal("privacy", { L, config: { fees: true } });
  assert.match(html, /sends your request for you/, "the relay paragraph is shown");
  assert.doesNotMatch(html, /straight from your browser/);
});

// R3. DEPLOY.md tells the operator to watch the logs for `send_failed`. No log line of the Worker
// holds that word: a failed send is logged as {"relay": method, "state": "failed", "kind": ...}.
test("R3: the log word DEPLOY.md tells the operator to watch is one the Worker logs", async () => {
  assert.match(readFileSync(new URL("../DEPLOY.md", import.meta.url), "utf8"), /In the logs, watch `send_failed`/);
  const w = relayWorld();
  w.relay.onSend = async () => {
    throw Object.assign(new Error("execution reverted"), { kind: "rejected" });
  };
  const r = await post(w, claimBody());
  const lines = w.logs.map(String); // deps.log: what the Worker writes to Workers Logs
  assert.equal(r.body.error, "send_failed");
  console.log("R3 log lines:", lines);
  assert.ok(lines.some((l) => l.includes("send_failed")), "no log line names send_failed");
});

// R4. The browser gives POST /api/relay 60 s (src/api.js), but the Worker may hold a request for
// LOCK.waitMs + LOCK.sendMs = 70 s (worker/relay.js). When the browser gives up first, its own
// retry meets the still running first request and is answered 409 in_progress, which the site
// shows as a failure with a Try again button although the request is going through. Scaled down
// here: the browser's wait ends after 20 ms, the send takes 100 ms.
test("R4: a request the Worker is still sending does not end on an error screen", async () => {
  const w = relayWorld();
  w.relay.onSend = async () => {
    await pause(100);
    return { hash: hashOf(1), fee_wei: "100000000000000000" };
  };
  let n = 0;
  const first = { done: null };
  const out = await relayWrite("check_claim", claimBody().args, { fees: true, relay: { open: true } }, {
    sleep: () => pause(5),
    post: async (body) => {
      if (n++ === 0) {
        first.done = post(w, body); // still running in the Worker
        await pause(20);
        return { ok: false, status: 0, data: null, error: new Error("timeout") }; // the browser's abort
      }
      const r = await post(w, body);
      return { ok: r.status === 200, status: r.status, data: r.body };
    },
  }).catch((e) => `threw ${e.code}`);
  const sent = await first.done;
  console.log("R4 the visitor gets:", out, "| the first request ended:", sent.status, sent.body.hash?.slice(0, 10));
  assert.equal(out, hashOf(1));
});
