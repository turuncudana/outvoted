// The send lock (docs/relay-design.md 3.3, step 14): one send at a time across isolates, because
// the SDK reads the pending nonce itself. A row in `settings` is the lock; it expires by itself.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { resetState } from "../worker/api.js";
import { LOCK } from "../worker/relay.js";
import { claimBody, hashOf, post, relayWorld } from "./fixtures/relay-helpers.mjs";

beforeEach(() => resetState());

const lockValue = (w) => w.db.all("SELECT value FROM settings WHERE key = 'relay_lock'")[0]?.value ?? null;
const setLock = (w, value) =>
  w.db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('relay_lock', ?1, 'x') ON CONFLICT (key) DO UPDATE SET value = ?1").bind(String(value)).run();
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const ipOf = (i) => `203.0.113.${i}`;

test("the lock's timing: tried every 500 ms for at most 20 s, held at most 60 s, a send waited for less than that and followed 25 s more", () => {
  assert.deepEqual(LOCK, { waitMs: 20000, pollMs: 500, ttlMs: 60000, sendMs: 50000, followMs: 25000 });
  assert.ok(LOCK.sendMs < LOCK.ttlMs, "a send is given up before its lock can be taken over");
});

test("two requests at the same moment send one after the other", async () => {
  const w = relayWorld();
  const events = [];
  w.relay.onSend = async (c) => {
    events.push(`start ${c.args[0].slice(-1)}`);
    await pause(25);
    events.push(`end ${c.args[0].slice(-1)}`);
    return { hash: hashOf(++w.relay.n), fee_wei: "100000000000000000" };
  };
  const [a, b] = await Promise.all([post(w, claimBody(1), { ip: ipOf(1) }), post(w, claimBody(2), { ip: ipOf(2) })]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal(events.length, 4);
  assert.match(events.join(","), /^start (\d),end \1,start (\d),end \2$/, "never two sends open at once");
  assert.equal(lockValue(w), "0", "released");
});

test("the nonce: ten parallel requests each get their own pending nonce, with no collision and no retry", async () => {
  const w = relayWorld({ timing: { pollMs: 1 } });
  // A node as the SDK meets it: the pending nonce is read, the transaction signed and sent a moment
  // later. Two sends that read the same nonce collide.
  let pending = 0;
  const used = [];
  w.relay.onSend = async () => {
    const nonce = pending;
    await pause(4);
    if (used.includes(nonce)) throw Object.assign(new Error("nonce too low"), { kind: "nonce" });
    used.push(nonce);
    pending = nonce + 1;
    return { hash: hashOf(nonce + 1), fee_wei: "100000000000000000" };
  };
  const all = await Promise.all(Array.from({ length: 10 }, (_, i) => post(w, claimBody(i), { ip: ipOf(i + 1) })));
  assert.deepEqual(all.map((r) => r.status), Array(10).fill(200));
  assert.deepEqual(used, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(w.relay.sends.length, 10, "no send had to be repeated");
  assert.equal(new Set(all.map((r) => r.body.hash)).size, 10);
});

test("a held lock: the request waits, then answers 503 relay_busy with retry-after 5, signs nothing and gives its slot back", async () => {
  const w = relayWorld({ env: { RELAY_DAILY_CAP: "1" }, timing: { waitMs: 40, pollMs: 5 } });
  const held = Date.now() + 60000;
  await setLock(w, held);
  const t0 = Date.now();
  const r = await post(w, claimBody());
  assert.ok(Date.now() - t0 >= 30, "it waited for the lock");
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "relay_busy");
  assert.equal(r.res.headers.get("retry-after"), "5");
  assert.equal(w.relay.sends.length, 0);
  assert.equal(lockValue(w), String(held), "someone else's lock is left alone");
  assert.deepEqual(w.db.all("SELECT state, error FROM relay"), [{ state: "failed", error: "busy" }]);
  // The slot came back: with the lock free, the same visitor's request goes out under a cap of one.
  await setLock(w, 0);
  assert.equal((await post(w, claimBody())).status, 200);
});

test("an expired lock (its holder died) is taken over", async () => {
  const w = relayWorld({ timing: { waitMs: 40, pollMs: 5 } });
  await setLock(w, Date.now() - 1);
  const r = await post(w, claimBody());
  assert.equal(r.status, 200);
  assert.equal(lockValue(w), "0");
  // A lock that is about to expire is waited for and then taken.
  await setLock(w, Date.now() + 20);
  assert.equal((await post(w, claimBody(2))).status, 200);
});

test("the lock is released when the send fails; a send that never returns keeps it until it expires", async () => {
  const w = relayWorld({ timing: { pollMs: 2, sendMs: 30, ttlMs: 120, waitMs: 2000, followMs: 20 } });
  w.relay.onSend = () => {
    throw Object.assign(new Error("execution reverted"), { kind: "rejected" });
  };
  assert.equal((await post(w, claimBody(1))).status, 502);
  assert.equal(lockValue(w), "0");
  w.relay.onSend = () => {
    throw new TypeError("something unexpected inside the SDK");
  };
  assert.equal((await post(w, claimBody(2))).status, 502);
  assert.equal(lockValue(w), "0");
  // A send that hangs is no longer waited for after sendMs: 503. Nobody knows whether it went
  // out, so its row stays counted (unknown) and it keeps the lock, which expires by itself: the
  // next send cannot overlap it.
  w.relay.onSend = () => new Promise(() => {});
  const t0 = Date.now();
  const hung = await post(w, claimBody(3));
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(hung.status, 503);
  assert.equal(hung.body.error, "unavailable");
  assert.notEqual(lockValue(w), "0", "the hung send still holds the lock");
  assert.deepEqual(w.db.all("SELECT state FROM relay").map((r) => r.state), ["failed", "failed", "unknown"]);
  w.relay.onSend = null;
  const next = await post(w, claimBody(4));
  assert.equal(next.status, 200, "the next request goes out once the lock has expired");
  assert.ok(Date.now() - t0 >= 100, "not before the hung send's lock expired");
  assert.equal(lockValue(w), "0");
});

test("a holder whose lock expired does not release the lock of whoever took it over", async () => {
  const w = relayWorld({ timing: { waitMs: 2000, pollMs: 2, ttlMs: 25, sendMs: 1500 } });
  let n = 0;
  w.relay.onSend = async () => {
    const mine = ++n;
    await pause(mine === 1 ? 80 : 250);
    return { hash: hashOf(mine), fee_wei: "100000000000000000" };
  };
  const first = post(w, claimBody(1), { ip: ipOf(1) });
  await pause(5);
  const second = post(w, claimBody(2), { ip: ipOf(2) });
  assert.equal((await first).status, 200);
  // The first holder is done; the second took the lock over when it expired and is still sending.
  assert.equal(n, 2);
  assert.notEqual(lockValue(w), "0", "the second holder's lock is still set");
  assert.equal((await second).status, 200);
  assert.equal(lockValue(w), "0");
});
