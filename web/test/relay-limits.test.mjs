// The relay's limits (docs/relay-design.md 3.3, steps 12 and 13): per visitor, per address, the
// daily cap and its reset at UTC midnight, repeats, and that neither a failed send nor a burst of
// parallel requests can break the cap.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { resetState, scheduled } from "../worker/api.js";
import { pruneOld } from "../worker/metrics.js";
import { RELAY_DEFAULTS, RESERVE_TTL_MS, relaySettings } from "../worker/relay.js";
import { makeCtx } from "./worker-shim.test.mjs";
import { GEN_PER, call, claimBody, hashOf, post, relayWorld } from "./fixtures/relay-helpers.mjs";

beforeEach(() => resetState());

const rows = (w) => w.db.all("SELECT * FROM relay ORDER BY id");
const sentRows = (w) => rows(w).filter((r) => r.state === "sent").length;
const ipOf = (i) => `203.0.113.${i}`;

test("defaults and Worker vars: 200 a day, 10 per visitor, 30 per address, a floor of 2 GEN", () => {
  assert.deepEqual(RELAY_DEFAULTS, { daily_cap: 200, per_visitor: 10, per_address: 30, min_balance_gen: 2 });
  assert.deepEqual(relaySettings({}), { daily_cap: 200, per_visitor: 10, per_address: 30, min_balance_wei: 2n * GEN_PER });
  assert.deepEqual(
    relaySettings({ RELAY_DAILY_CAP: "50", RELAY_PER_VISITOR_DAY: "3", RELAY_PER_ADDRESS_DAY: "7", RELAY_MIN_BALANCE_GEN: "0.5" }),
    { daily_cap: 50, per_visitor: 3, per_address: 7, min_balance_wei: GEN_PER / 2n }
  );
  // Zero is a real value (the relay is shut); nonsense falls back to the default, never to "no limit".
  assert.equal(relaySettings({ RELAY_DAILY_CAP: "0" }).daily_cap, 0);
  for (const junk of ["", "-5", "1e9", "many", "12.5", " "]) assert.equal(relaySettings({ RELAY_DAILY_CAP: junk }).daily_cap, 200, junk);
  for (const junk of ["", "-1", "lots", "NaN"]) assert.equal(relaySettings({ RELAY_MIN_BALANCE_GEN: junk }).min_balance_wei, 2n * GEN_PER, junk);
});

test("per visitor: the limit is reached exactly, answers 429 visitor_limit with retry-after, and another visitor is not affected", async () => {
  const w = relayWorld({ env: { RELAY_PER_VISITOR_DAY: "3" } });
  for (let i = 0; i < 3; i++) {
    const r = await post(w, claimBody(i));
    assert.equal(r.status, 200, `request ${i + 1}`);
    assert.equal(r.body.left.visitor, 2 - i);
  }
  const over = await post(w, claimBody(3));
  assert.equal(over.status, 429);
  assert.equal(over.body.error, "visitor_limit");
  assert.equal(over.res.headers.get("cache-control"), "no-store");
  const wait = Number(over.res.headers.get("retry-after"));
  assert.ok(wait >= 1 && wait <= 86400, `retry-after ${wait}`);
  assert.equal(w.relay.sends.length, 3, "nothing is signed for the refused request");
  assert.equal(rows(w).length, 3, "and nothing is counted for it");
  // Another browser on the same address, and another address, still have their own allowance.
  assert.equal((await post(w, claimBody(4), { ua: "Another browser" })).status, 200);
  assert.equal((await post(w, claimBody(5), { ip: ipOf(9) })).status, 200);
});

test("per address: changing the user agent does not get past the address limit", async () => {
  const w = relayWorld({ env: { RELAY_PER_VISITOR_DAY: "2", RELAY_PER_ADDRESS_DAY: "5" } });
  const got = [];
  for (let i = 0; i < 8; i++) got.push((await post(w, claimBody(i), { ua: `Browser ${Math.floor(i / 2)}` })).status);
  assert.deepEqual(got, [200, 200, 200, 200, 200, 429, 429, 429]);
  const over = await post(w, claimBody(20), { ua: "Yet another browser" });
  assert.equal(over.body.error, "visitor_limit", "an address at its limit reads as the visitor's limit, not the site's");
  assert.equal(w.relay.sends.length, 5);
  assert.equal((await post(w, claimBody(21), { ip: ipOf(2) })).status, 200);
});

test("the daily cap: the last slot is given, the next request is 429 daily_cap for everyone, with what is left counted down", async () => {
  const w = relayWorld({ env: { RELAY_DAILY_CAP: "4" } });
  for (let i = 0; i < 4; i++) {
    const r = await post(w, claimBody(i), { ip: ipOf(i) });
    assert.equal(r.status, 200, `request ${i + 1} of 4`);
    assert.equal(r.body.left.day, 3 - i);
  }
  for (const ip of [ipOf(0), ipOf(77)]) {
    const over = await post(w, claimBody(`x ${ip}`), { ip });
    assert.equal(over.status, 429);
    assert.equal(over.body.error, "daily_cap");
    assert.ok(Number(over.res.headers.get("retry-after")) >= 1);
  }
  assert.equal(w.relay.sends.length, 4);
  assert.equal(sentRows(w), 4);
});

test("the reset: a day is a UTC date, so the cap and the visitor's allowance open again after midnight UTC", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 10, 12, 23, 59, 0) });
  const w = relayWorld({ env: { RELAY_DAILY_CAP: "2", RELAY_PER_VISITOR_DAY: "2" } });
  assert.equal((await post(w, claimBody(1))).status, 200);
  assert.equal((await post(w, claimBody(2))).status, 200);
  const over = await post(w, claimBody(3));
  assert.equal(over.status, 429);
  assert.equal(over.res.headers.get("retry-after"), "60", "seconds to the next UTC midnight");
  t.mock.timers.setTime(Date.UTC(2026, 10, 12, 23, 59, 59, 900));
  assert.equal((await post(w, claimBody(4))).status, 429, "one tenth of a second before midnight");
  t.mock.timers.setTime(Date.UTC(2026, 10, 13, 0, 0, 0, 100));
  resetState(); // a new day brings a new salt and, in practice, a new isolate
  const next = await post(w, claimBody(5));
  assert.equal(next.status, 200);
  assert.deepEqual(next.body.left, { visitor: 1, day: 1 });
  assert.deepEqual(rows(w).map((r) => r.day), ["2026-11-12", "2026-11-12", "2026-11-13"]);
});

test("a failed send frees its slot at once: failed rows never count against any limit", async () => {
  const w = relayWorld({ env: { RELAY_DAILY_CAP: "2", RELAY_PER_VISITOR_DAY: "2" } });
  let fail = true;
  w.relay.onSend = () => {
    if (fail) throw Object.assign(new Error("execution reverted"), { kind: "rejected" });
    return { hash: hashOf(++w.relay.n), fee_wei: "100000000000000000" };
  };
  for (let i = 0; i < 6; i++) assert.equal((await post(w, claimBody(i))).status, 502, `failed send ${i + 1}`);
  assert.equal(rows(w).filter((r) => r.state === "failed").length, 6);
  fail = false;
  assert.equal((await post(w, claimBody(10))).status, 200, "six failures did not use up a cap of two");
  assert.equal((await post(w, claimBody(11))).status, 200);
  assert.equal((await post(w, claimBody(12))).body.error, "visitor_limit");
  // The same request that failed a moment ago may be sent again (it is not a repeat of a sent
  // one). The failure came before anything was broadcast (the fee estimate), so it is known.
  resetState();
  const again = relayWorld();
  let first = true;
  again.relay.onSend = () => {
    if (first) {
      first = false;
      throw Object.assign(new Error("fetch failed"), { kind: "network", before: true });
    }
    return { hash: hashOf(5), fee_wei: "1" };
  };
  assert.equal((await post(again, claimBody())).status, 503);
  const retry = await post(again, claimBody());
  assert.equal(retry.status, 200);
  assert.equal(retry.body.duplicate, false);
});

test("a repeat of a sent request (same visitor, same method and arguments, within 10 minutes) answers the same hash and sends nothing", async () => {
  const w = relayWorld({ env: { RELAY_DAILY_CAP: "1" } });
  const first = await post(w, claimBody());
  assert.equal(first.status, 200);
  assert.equal(first.body.duplicate, false);
  for (let i = 0; i < 3; i++) {
    const again = await post(w, claimBody());
    assert.equal(again.status, 200, "also when the day's cap is used up: it costs nothing");
    assert.deepEqual(again.body, { ...first.body, duplicate: true });
  }
  assert.equal(w.relay.sends.length, 1);
  assert.equal(rows(w).length, 1);
  // Another visitor's identical request is its own request (here: over the cap).
  assert.equal((await post(w, claimBody(), { ip: ipOf(3) })).body.error, "daily_cap");
  // Other arguments are another request.
  assert.equal((await post(w, { method: "check_claim", args: [claimBody().args[0], [], true] })).body.error, "daily_cap");
  // After 10 minutes the same request is a new one.
  await w.db.prepare("UPDATE relay SET created_at = ?").bind(new Date(Date.now() - 11 * 60e3).toISOString()).run();
  assert.equal((await post(w, claimBody())).body.error, "daily_cap", "a new request, and the cap is used up");
});

test("in_progress: the same request again while the first is still being sent is 409, and is sent once", async () => {
  const w = relayWorld();
  let release;
  const gate = new Promise((r) => (release = r));
  w.relay.onSend = async () => {
    await gate;
    return { hash: hashOf(9), fee_wei: "100000000000000000" };
  };
  const first = post(w, claimBody());
  await new Promise((r) => setTimeout(r, 30));
  const second = await post(w, claimBody());
  assert.equal(second.status, 409);
  assert.equal(second.body.error, "in_progress");
  release();
  assert.equal((await first).status, 200);
  assert.equal(w.relay.sends.length, 1);
  const after = await post(w, claimBody());
  assert.deepEqual([after.status, after.body.duplicate, after.body.hash], [200, true, hashOf(9)]);
});

test("a double click: two identical requests at the same moment are sent once", async () => {
  const w = relayWorld();
  const both = await Promise.all([post(w, claimBody()), post(w, claimBody())]);
  // One of them is the request; the other is told it is under way, or (when the first is already
  // out) gets the same hash back as a repeat.
  assert.equal(both.filter((r) => r.status === 200 && r.body.duplicate === false).length, 1);
  const other = both.find((r) => !(r.status === 200 && r.body.duplicate === false));
  assert.ok(other.body.error === "in_progress" || (other.body.duplicate === true && other.body.hash === hashOf(1)), JSON.stringify(other.body));
  assert.equal(w.relay.sends.length, 1);
  assert.equal(rows(w).length, 1);
});

test("20 parallel requests from 20 addresses never exceed the cap", async () => {
  const w = relayWorld({ env: { RELAY_DAILY_CAP: "5" }, timing: { pollMs: 1 } });
  let inFlight = 0, most = 0;
  w.relay.onSend = async () => {
    most = Math.max(most, ++inFlight);
    await new Promise((r) => setTimeout(r, 3));
    inFlight--;
    return { hash: hashOf(++w.relay.n), fee_wei: "100000000000000000" };
  };
  const all = await Promise.all(Array.from({ length: 20 }, (_, i) => post(w, claimBody(i), { ip: ipOf(i + 1) })));
  const by = (code) => all.filter((r) => (r.status === 200 ? "ok" : r.body.error) === code).length;
  assert.equal(by("ok"), 5, all.map((r) => r.status).join(","));
  assert.equal(by("daily_cap"), 15);
  assert.equal(w.relay.sends.length, 5, "the relay signed five times, not once more");
  assert.equal(sentRows(w), 5);
  assert.equal(rows(w).length, 5, "a refused request leaves no row");
  assert.equal(most, 1, "and one at a time");
  assert.equal(new Set(all.filter((r) => r.status === 200).map((r) => r.body.hash)).size, 5);
});

test("20 parallel requests from one visitor never exceed the visitor's limit, even when some sends fail", async () => {
  const w = relayWorld({ env: { RELAY_PER_VISITOR_DAY: "4" }, timing: { pollMs: 1 } });
  let n = 0;
  w.relay.onSend = async () => {
    await new Promise((r) => setTimeout(r, 2));
    if (++n % 2 === 0) throw Object.assign(new Error("execution reverted"), { kind: "rejected" });
    return { hash: hashOf(n), fee_wei: "100000000000000000" };
  };
  const all = await Promise.all(Array.from({ length: 20 }, (_, i) => post(w, claimBody(i))));
  const ok = all.filter((r) => r.status === 200).length;
  assert.ok(ok <= 4, `${ok} sent`);
  assert.ok(w.relay.sends.length <= 4, "never more than the limit in flight, so never more signed");
  assert.equal(sentRows(w), ok);
  assert.ok(all.every((r) => [200, 429, 502].includes(r.status)), all.map((r) => r.status).join(","));
  // The slots the failed sends gave back can be used afterwards, up to the limit and no further.
  let more = 0;
  w.relay.onSend = () => ({ hash: hashOf(100 + ++more), fee_wei: "1" });
  for (let i = 0; i < 6; i++) await post(w, claimBody(`later ${i}`));
  assert.equal(sentRows(w), 4);
});

test("an abandoned reservation (the isolate died mid-send) is closed by the cron as unknown, which counts: nobody knows whether it was sent", async () => {
  const w = relayWorld({ env: { RELAY_DAILY_CAP: "1" } });
  const today = new Date().toISOString().slice(0, 10);
  const insert = (createdAt) =>
    w.db
      .prepare("INSERT INTO relay (day, created_at, visitor, address_hash, method, contract, args_hash, state) VALUES (?, ?, 'v', 'a', 'check_claim', '0x', 'h', 'reserved')")
      .bind(today, createdAt)
      .run();
  // A young reservation holds its slot.
  await insert(new Date(Date.now() - 60e3).toISOString());
  assert.equal((await post(w, claimBody())).body.error, "daily_cap");
  // An old one does not.
  await w.db.prepare("UPDATE relay SET created_at = ?").bind(new Date(Date.now() - RESERVE_TTL_MS - 1000).toISOString()).run();
  assert.equal((await post(w, claimBody())).status, 200);
  await scheduled(w.env, w.deps, makeCtx());
  assert.deepEqual(rows(w).map((r) => [r.state, r.error]), [["unknown", "abandoned"], ["sent", null]]);
  // An unknown row counts against every limit.
  resetState();
  const cap = relayWorld({ env: { RELAY_DAILY_CAP: "2" } });
  await cap.db
    .prepare("INSERT INTO relay (day, created_at, visitor, address_hash, method, contract, args_hash, state) VALUES (?, ?, 'v', 'a', 'check_claim', '0x', 'h', 'unknown')")
    .bind(today, new Date(Date.now() - 3 * 3600e3).toISOString())
    .run();
  assert.equal((await post(cap, claimBody(1))).status, 200);
  assert.equal((await post(cap, claimBody(2))).body.error, "daily_cap");
});

test("housekeeping: relay rows older than the events retention are deleted by the cron's prune", async () => {
  const w = relayWorld();
  assert.equal((await post(w, claimBody(1))).status, 200);
  assert.equal((await post(w, claimBody(2))).status, 200);
  await w.db.prepare("UPDATE relay SET created_at = ? WHERE id = 1").bind(new Date(Date.now() - 91 * 86400e3).toISOString()).run();
  await pruneOld(w.db, { force: true });
  assert.deepEqual(rows(w).map((r) => r.id), [2]);
});

test("limits are counted in D1, not in the isolate: a new isolate sees the same day", async () => {
  const w = relayWorld({ env: { RELAY_DAILY_CAP: "2" } });
  assert.equal((await post(w, claimBody(1))).status, 200);
  resetState();
  assert.equal((await post(w, claimBody(2))).status, 200);
  resetState();
  assert.equal((await post(w, claimBody(3))).body.error, "daily_cap");
  assert.equal((await call(w, "/api/config").then((r) => r.json())).relay.reason, "daily_cap");
});
