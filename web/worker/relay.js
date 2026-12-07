// The relay (docs/relay-design.md section 3.3): on a network with fees the Worker sends visitors'
// writes with its own funded key and pays the fee deposit. This module is the route's logic:
// validation, the maker proof, the rules the mirror can already answer, limits, the daily cap, the
// send lock and the bookkeeping. The key and the SDK live in relay-send.js, reached only through
// deps.openRelay (index.js wires the real one; tests pass a double).
//
// What keeps the relay from signing anything else:
//   - env.RELAY_KEY is read in one place (relayKey below) and handed only to deps.openRelay.
//   - The method must be one of the five in WRITE_METHODS; relay-send.js checks that again.
//   - The contract address never comes from the request: it is the live generation's.
//   - Arguments are rebuilt by validateArgs into fresh strings, booleans and safe integers.
//   - No log line, response or D1 row holds the key or a whole signature.

import { SIGNED_METHODS, WRITE_METHODS, encodeProof, parseProof, proofMessage, sha256Hex } from "../shared/relay.js";
import { networkProfile } from "./chain.js";
import { contractOf, getRow, isGone, knownLatest, nowIso, parseJson } from "./mirror.js";
import { lineHash, visitorHash } from "./metrics.js";
import { writesPaused } from "./moderation.js";

const lc = (s) => String(s ?? "").toLowerCase();
const KEY_RE = /^0x[0-9a-f]{64}$/i;
const HASH_RE = /^0x[0-9a-f]{64}$/;
const WEI_PER_MICRO_GEN = 10n ** 12n;
// secp256k1 group order, halved: the contract accepts low s only.
const HALF_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n / 2n;

// ------------------------------------------------------------------ settings

export const RELAY_DEFAULTS = { daily_cap: 200, per_visitor: 10, per_address: 30, min_balance_gen: 2 };
// The Worker's window for a maker proof (the contract's is wider: 30 minutes back, 10 ahead).
export const PROOF_BACK_MS = 5 * 60e3;
export const PROOF_AHEAD_MS = 2 * 60e3;
// The same request from the same visitor within this time is a repeat, not a new request.
export const DUPLICATE_MS = 10 * 60e3;
// A reserved row older than this was abandoned (the isolate died mid-send). Nobody knows whether
// its transaction went out, so the cron marks it unknown and it counts again.
export const RESERVE_TTL_MS = 5 * 60e3;
export const BALANCE_MEMO_MS = 60e3;
// The send lock: tried every pollMs for at most waitMs; it expires by itself after ttlMs; a send
// that has not returned after sendMs is no longer waited for (before the lock expires). Such a
// send may still reach the network: its row becomes unknown, not failed (see step 15), and the
// Worker follows it for followMs more (after the answer, inside waitUntil) to record how it ended.
export const LOCK = { waitMs: 20000, pollMs: 500, ttlMs: 60000, sendMs: 50000, followMs: 25000 };

const count = (v, fallback) => (typeof v === "string" && /^\d{1,9}$/.test(v.trim()) ? Number(v.trim()) : fallback);
function minBalanceWei(env) {
  const n = Number(String(env?.RELAY_MIN_BALANCE_GEN ?? "").trim() || NaN);
  const gen = Number.isFinite(n) && n >= 0 && n <= 1e9 ? n : RELAY_DEFAULTS.min_balance_gen;
  return BigInt(Math.round(gen * 1e6)) * WEI_PER_MICRO_GEN;
}
export function relaySettings(env = {}) {
  return {
    daily_cap: count(env.RELAY_DAILY_CAP, RELAY_DEFAULTS.daily_cap),
    per_visitor: count(env.RELAY_PER_VISITOR_DAY, RELAY_DEFAULTS.per_visitor),
    per_address: count(env.RELAY_PER_ADDRESS_DAY, RELAY_DEFAULTS.per_address),
    min_balance_wei: minBalanceWei(env),
  };
}
export const weiToGen = (wei) => {
  try {
    return Number(BigInt(wei) / WEI_PER_MICRO_GEN) / 1e6;
  } catch {
    return null;
  }
};

// The one place the key is read. "" when it is not a private key.
function relayKey(env) {
  const key = String(env?.RELAY_KEY ?? "").trim();
  return KEY_RE.test(key) ? key : "";
}

const today = () => nowIso().slice(0, 10);
const secondsToMidnight = () => Math.max(1, Math.ceil((Date.parse(`${today()}T00:00:00.000Z`) + 86400e3 - Date.now()) / 1000));
// Long hex never reaches a log line or a D1 row (a key is 64 hex characters, a signature 130).
const scrub = (e) => String(e?.message || e || "error").replace(/(0x)?[0-9a-f]{48,}/gi, "[hex]").slice(0, 200);

// ------------------------------------------------------------------ answers

const MESSAGES = {
  relay_off: "This network needs no relay.",
  bad_request: "Send a JSON object with method, args and an optional sig.",
  bad_method: "This is not a method the relay sends.",
  paused: "New requests are paused for now.",
  maintenance: "GenLayer's test network is being upgraded, so new requests are paused.",
  relay_unconfigured: "New requests are switched off on this site for now.",
  proof_required: "A promise needs a maker signature from this browser.",
  bad_proof: "The maker signature does not match this request.",
  proof_expired: "The maker signature is too old. Please send the request again.",
  relay_low_balance: "This site pays the network fee and its balance needs a top-up.",
  in_progress: "This request is being sent right now.",
  visitor_limit: "You have used today's free requests.",
  daily_cap: "Today's free requests are used up.",
  relay_busy: "Many requests arrived at once. Try again in a few seconds.",
  send_failed: "GenLayer's test network did not accept the request.",
  unavailable: "GenLayer's test network is busy. Try again in a moment.",
};
const refuse = (status, error, { message, extra = {}, headers = {} } = {}) => ({
  status,
  body: { error, message: message || MESSAGES[error] || "The request was refused.", ...extra },
  headers: { "cache-control": "no-store", ...headers },
});

// ------------------------------------------------------------------ arguments (step 4)

const chars = (s) => {
  let n = 0;
  for (const _ of s) n++;
  return n;
};
const text = (v, min, max) =>
  typeof v === "string" && v.length <= max * 2 && v.isWellFormed() && !v.includes("\0") && chars(v) >= min && chars(v) <= max;
const link = (v, min, max) => text(v, min, max) && v.startsWith("https://");
const links = (v) => Array.isArray(v) && v.length <= 3 && v.every((u) => link(u, 1, 2000));
const itemId = (v, firstId) => typeof v === "number" && Number.isSafeInteger(v) && v >= firstId;

const ARG_NAMES = {
  check_post: ["post_url", "source_urls", "second_opinion"],
  check_claim: ["claim", "source_urls", "second_opinion"],
  make_promise: ["handle", "text", "proof_url", "deadline"],
  verify_handle: ["promise_id", "post_url"],
  settle_promise: ["promise_id", "extra_urls"],
};

const X_POST_LINK = /^https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:i\/web|i|[a-z0-9_]{1,15})\/status\/(\d{1,20})(?:[/?#]\S*)?$/i;

// Type and size only; the contract stays the judge of content. Returns { ok: true, args } with
// freshly built values (nothing of the request object is passed on), or { ok: false, name }.
export function validateArgs(method, args, firstId = 1) {
  const names = ARG_NAMES[method];
  if (!names || !Array.isArray(args) || args.length !== names.length) return { ok: false, name: "args" };
  const a = args;
  const rules = {
    check_post: [text(a[0], 1, 300), links(a[1]), typeof a[2] === "boolean"],
    check_claim: [text(a[0], 12, 2000), links(a[1]), typeof a[2] === "boolean"],
    make_promise: [text(a[0], 0, 120), text(a[1], 12, 2000), link(a[2], 9, 500), typeof a[3] === "string" && /^\d{4}-\d{2}-\d{2}$/.test(a[3])],
    verify_handle: [itemId(a[0], firstId), text(a[1], 1, 300)],
    settle_promise: [itemId(a[0], firstId), links(a[1])],
  }[method];
  const wrong = rules.findIndex((ok) => !ok);
  if (wrong >= 0) return { ok: false, name: names[wrong] };
  const fresh = a.map((v) => (Array.isArray(v) ? v.map((u) => String(u)) : typeof v === "string" ? String(v) : typeof v === "boolean" ? v === true : Number(v)));
  return { ok: true, args: fresh };
}

// ------------------------------------------------------------------ the maker proof (steps 8, 9)

async function checkProof(app, { method, args, sig, contract, chainId }) {
  const proof = parseProof(sig);
  if (!proof) return { error: refuse(400, "bad_proof", { message: "The maker signature cannot be read." }) };
  const now = Date.now();
  if (!(proof.at >= now - PROOF_BACK_MS && proof.at <= now + PROOF_AHEAD_MS)) {
    return { error: refuse(400, "proof_expired", { extra: { now } }) };
  }
  // What the contract would refuse anyway: v other than 0, 1, 27, 28, or a high s.
  const v = parseInt(proof.signature.slice(130), 16);
  let lowS = false;
  try {
    const s = BigInt(`0x${proof.signature.slice(66, 130)}`);
    lowS = s > 0n && s <= HALF_N;
  } catch {
    lowS = false;
  }
  let ok = false;
  if (lowS && [0, 1, 27, 28].includes(v)) {
    try {
      const message = await proofMessage({ chainId, contract, method, args, at: proof.at });
      const verify = app.deps.verifyMessage || (await import("viem")).verifyMessage;
      ok = (await verify({ address: proof.maker, message, signature: proof.signature })) === true;
    } catch {
      ok = false;
    }
  }
  return ok ? { proof } : { error: refuse(400, "bad_proof") };
}

// ------------------------------------------------------------------ rules the mirror answers (step 10)

const conflict = (error, message) => refuse(409, error, { message });
const MAX_OPEN_PROMISES = 5;
const PROMISE_EVERY_MS = 10 * 60e3;
const MAX_DEADLINE_DAYS = 731;

// Saves a fee where the answer is already known. Each refusal carries the contract's own code and
// sentence (contracts/outvoted.py), so the site shows the same text as on studionet. An item that
// is not mirrored yet skips these rules: the contract decides.
async function mirrorRules(app, gen, method, args, proof) {
  const db = app.db;
  if (method === "make_promise") {
    const deadline = args[3];
    const d = new Date(`${deadline}T00:00:00.000Z`);
    if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== deadline) return conflict("bad_deadline", "The deadline is not a real date.");
    if (deadline < today()) return conflict("bad_deadline", "The deadline is in the past.");
    if (deadline > new Date(Date.now() + MAX_DEADLINE_DAYS * 86400e3).toISOString().slice(0, 10)) {
      return conflict("bad_deadline", "The deadline can be at most 2 years away.");
    }
    if (proof) {
      const mine = await db
        .prepare("SELECT COALESCE(SUM(status = 'OPEN'), 0) AS open, MAX(created_at) AS newest FROM items WHERE gen = ? AND kind = 'p' AND actor = ?")
        .bind(gen.gen, proof.maker)
        .first();
      const newest = Date.parse(mine?.newest || "");
      if (Number.isFinite(newest) && Date.now() - newest < PROMISE_EVERY_MS) {
        return conflict("promise_limit", "You made a promise less than 10 minutes ago, so wait a little before the next one.");
      }
      if (Number(mine?.open || 0) >= MAX_OPEN_PROMISES) {
        return conflict("promise_limit", `You have ${MAX_OPEN_PROMISES} open promises: settle one before making another.`);
      }
    }
    return null;
  }
  if (method !== "settle_promise" && method !== "verify_handle") return null;
  const id = args[0];
  const latest = await knownLatest(db, gen, "p");
  if (latest !== null && id > latest) return conflict("no_such_promise", "There is no promise with that id.");
  const row = await getRow(db, gen.gen, "p", id);
  if (!row) return null;
  const p = parseJson(row.data, {}) || {};
  if (method === "verify_handle") {
    return String(p.handle || "") ? null : conflict("no_handle", "This promise has no X handle.");
  }
  if (row.status !== "OPEN") return conflict("already_settled", "This promise is already settled.");
  const maker = lc(row.actor || p.maker);
  if (proof && maker && proof.maker !== maker) {
    return conflict("bad_proof", "This maker signature is not from the person who made this promise.");
  }
  if (proof) return null;
  const before = today() <= String(p.deadline || "");
  const tried = Date.parse(p.last_try_at || "");
  if (Number.isFinite(tried) && Date.now() - tried < (before ? 24 : 1) * 3600e3) {
    return conflict("cooldown", `This promise was checked less than ${before ? "24 hours" : "an hour"} ago, and only its maker can ask again sooner.`);
  }
  if (before && args[1].some((u) => u !== p.proof_url)) {
    return conflict("maker_only", "Before the deadline only the person who made this promise can add links.");
  }
  return null;
}

// ------------------------------------------------------------------ balance and relay_state

let balanceMemo = { address: "", wei: null, at: 0 };
export function resetRelayState() {
  balanceMemo = { address: "", wei: null, at: 0 };
}

// The relay's balance in wei, read at most once a minute per isolate.
async function relayBalance(relay, { fresh = false } = {}) {
  if (!fresh && balanceMemo.address === lc(relay.address) && balanceMemo.wei !== null && Date.now() - balanceMemo.at < BALANCE_MEMO_MS) {
    return balanceMemo.wei;
  }
  const wei = BigInt(await relay.balance());
  balanceMemo = { address: lc(relay.address), wei, at: Date.now() };
  return wei;
}

// Rows that count against a limit: sent ones, ones whose outcome is unknown (the send was started
// and nobody saw how it ended, so the fee may have been paid), and reserved ones that are young.
// Only a send that is known not to have gone out (state failed) gives its slot back.
const LIVE_ROW = "(state IN ('sent', 'unknown') OR (state = 'reserved' AND created_at >= ?))";
// A sent row (alias d) whose transaction ended with nothing recorded: the mirror stored it as a
// failure for good. A failure stored with a timeout status is not that: on a node network it may
// still be accepted (web/shared/status.js). Such a dead row keeps its slot in the daily cap and
// the visitor's limit (the fee was paid), but it is no twin of a new request: "Try again" on the
// failure screen must send a new transaction, not hand back the one that failed.
const DEAD_TWIN = "EXISTS (SELECT 1 FROM txs t WHERE t.hash = d.hash AND t.error IS NOT NULL AND t.status NOT IN ('LEADER_TIMEOUT', 'VALIDATORS_TIMEOUT'))";
const reservedSince = () => new Date(Date.now() - RESERVE_TTL_MS).toISOString();

async function usedToday(db) {
  return Number(await db.prepare(`SELECT COUNT(*) AS n FROM relay WHERE day = ? AND ${LIVE_ROW}`).bind(today(), reservedSince()).first("n")) || 0;
}

// The relay_state settings row: what /api/config, /api/health and the admin page show without a
// network call. Written by the cron and after each send. A balance that cannot be read keeps the
// stored one.
export async function refreshRelayState(app, relay, { fresh = true } = {}) {
  const prev = parseJson((await app.context()).settings?.relay_state, {}) || {};
  const state = { address: relay.address, balance_wei: prev.address === relay.address ? prev.balance_wei ?? null : null, balance_at: prev.balance_at ?? null, day: today(), used: 0 };
  try {
    state.balance_wei = (await relayBalance(relay, { fresh })).toString();
    state.balance_at = nowIso();
  } catch (e) {
    app.log(JSON.stringify({ relay_balance_error: scrub(e) }));
  }
  state.used = await usedToday(app.db);
  await app.db
    .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('relay_state', ?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?1, updated_at = ?2")
    .bind(JSON.stringify(state), nowIso())
    .run();
  return state;
}

// From the cron: close abandoned reservations, and refresh relay_state when a key is set.
export async function relayCron(app) {
  if (!networkProfile(app.live.network).fees) return null;
  await app.db
    .prepare("UPDATE relay SET state = 'unknown', error = 'abandoned' WHERE state = 'reserved' AND created_at < ?")
    .bind(reservedSince())
    .run();
  const opened = await openConfigured(app);
  if (opened.relay) return refreshRelayState(app, opened.relay);
  if (opened.reason === "deployer") {
    // The key is the deployer's: name its address, so the site says "switched off" before anyone tries.
    const state = { address: opened.address, balance_wei: null, balance_at: null, day: today(), used: await usedToday(app.db) };
    await app.db
      .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('relay_state', ?1, ?2) ON CONFLICT (key) DO UPDATE SET value = ?1, updated_at = ?2")
      .bind(JSON.stringify(state), nowIso())
      .run();
    return state;
  }
  return null;
}

// ------------------------------------------------------------------ what the site is told

// For /api/config and the boot JSON: { enabled, open, reason, daily_cap, per_visitor }. No network
// call: the balance and today's count come from relay_state. An unknown balance counts as open.
// reason "contract_missing": the chain no longer knows this generation's contract (mirror.js
// "generations that left the chain"), so a request would be paid for and go nowhere.
export function relayPublic(app, ctx) {
  const set = relaySettings(app.env);
  const base = { enabled: false, open: false, reason: "", daily_cap: set.daily_cap, per_visitor: set.per_visitor };
  if (!networkProfile(app.live.network).fees) return base;
  const state = parseJson(ctx?.settings?.relay_state, {}) || {};
  const deployer = lc(app.deps?.config?.DEPLOYER);
  let reason = "";
  if (writesPaused(app.env, ctx?.settings)) reason = "paused";
  else if (isGone(ctx, app.live.gen)) reason = "contract_missing";
  else if (!relayKey(app.env) || typeof app.deps?.openRelay !== "function" || !app.live.address || (deployer && lc(state.address) === deployer)) {
    reason = "relay_unconfigured";
  } else if (/^\d+$/.test(String(state.balance_wei ?? "")) && BigInt(state.balance_wei) < set.min_balance_wei) reason = "relay_low_balance";
  else if (state.day === today() && Number(state.used) >= set.daily_cap) reason = "daily_cap";
  return { ...base, enabled: true, open: !reason, reason };
}

// For /api/health.
export function relayHealth(app, ctx) {
  const pub = relayPublic(app, ctx);
  const set = relaySettings(app.env);
  const state = pub.enabled ? parseJson(ctx?.settings?.relay_state, {}) || {} : {};
  return {
    enabled: pub.enabled, open: pub.open, reason: pub.reason,
    address: state.address || null,
    balance_gen: state.balance_wei ? weiToGen(state.balance_wei) : null,
    min_balance_gen: weiToGen(set.min_balance_wei),
    day: state.day || null,
    used_today: state.day === today() ? Number(state.used) || 0 : 0,
    daily_cap: set.daily_cap,
  };
}

// For GET /api/admin/relay (read only; no visitor hash leaves the Worker).
export async function relayAdmin(app) {
  const db = app.db;
  const q = app.url.searchParams;
  const day = /^\d{4}-\d{2}-\d{2}$/.test(q.get("day") || "") ? q.get("day") : today();
  const n = Number(q.get("limit"));
  const limit = Number.isSafeInteger(n) && n > 0 ? Math.min(500, n) : 100;
  const since = new Date(Date.now() - 29 * 86400e3).toISOString().slice(0, 10);
  const state = parseJson((await app.context()).settings?.relay_state, {}) || {};
  const [now, days, items] = await db.batch([
    db.prepare("SELECT state, COUNT(*) AS n FROM relay WHERE day = ? GROUP BY state").bind(today()),
    db
      .prepare(
        `SELECT day, COALESCE(SUM(state = 'sent'), 0) AS sent, COALESCE(SUM(state = 'failed'), 0) AS failed, COALESCE(SUM(state = 'unknown'), 0) AS unknown,
           COALESCE(SUM(CASE WHEN state = 'sent' THEN CAST(fee_wei AS REAL) ELSE 0 END), 0) / 1e18 AS deposit_gen
         FROM relay WHERE day >= ? GROUP BY day ORDER BY day DESC`
      )
      .bind(since),
    db.prepare("SELECT id, created_at, method, state, hash, fee_wei, maker, error FROM relay WHERE day = ? ORDER BY id DESC LIMIT ?").bind(day, limit),
  ]);
  const by = (s) => now.results.find((r) => r.state === s)?.n || 0;
  return {
    address: state.address || null,
    balance_wei: state.balance_wei ?? null,
    balance_gen: state.balance_wei ? weiToGen(state.balance_wei) : null,
    today: { day: today(), sent: by("sent"), failed: by("failed"), unknown: by("unknown"), reserved: by("reserved"), cap: relaySettings(app.env).daily_cap },
    days: days.results.map((r) => ({ day: r.day, sent: r.sent, failed: r.failed, unknown: r.unknown, deposit_gen: Math.round(Number(r.deposit_gen) * 1e6) / 1e6 })),
    items: items.results,
  };
}

// ------------------------------------------------------------------ the key (step 6)

// { relay } or { reason }. The relay is refused when no key is set, when nothing can open it, or
// when its address is the deployer's (config.js DEPLOYER).
async function openConfigured(app) {
  const key = relayKey(app.env);
  if (!key || typeof app.deps?.openRelay !== "function") return { reason: "no_key" };
  let relay;
  try {
    relay = await app.deps.openRelay({
      key, network: app.live.network, rpcUrl: app.chain?.rpcUrl || networkProfile(app.live.network).rpc,
      units: { leader: app.env.RELAY_LEADER_UNITS, validator: app.env.RELAY_VALIDATOR_UNITS },
    });
  } catch (e) {
    app.log(JSON.stringify({ relay_open_failed: scrub(e) }));
    return { reason: "open_failed" };
  }
  if (!relay || !/^0x[0-9a-f]{40}$/i.test(String(relay.address || ""))) return { reason: "open_failed" };
  const deployer = lc(app.deps?.config?.DEPLOYER);
  if (deployer && lc(relay.address) === deployer) {
    app.log(JSON.stringify({ relay_key_is_deployer: true }));
    return { reason: "deployer", address: relay.address };
  }
  return { relay };
}

// ------------------------------------------------------------------ the send lock (step 14)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One send at a time across isolates: the SDK reads the pending nonce itself, so two sends at the
// same moment would collide. Returns the lock's token, or null when it was not free in time.
async function acquireLock(db, timing) {
  const deadline = Date.now() + timing.waitMs;
  for (;;) {
    const now = Date.now();
    const token = String(now + timing.ttlMs);
    const res = await db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES ('relay_lock', ?1, ?2)
         ON CONFLICT (key) DO UPDATE SET value = ?1, updated_at = ?2 WHERE CAST(settings.value AS INTEGER) < ?3`
      )
      .bind(token, nowIso(), now)
      .run();
    if ((res?.meta?.changes || 0) === 1) return token;
    if (Date.now() + timing.pollMs > deadline) return null;
    await sleep(timing.pollMs);
  }
}
const releaseLock = (db, token) =>
  db.prepare("UPDATE settings SET value = '0' WHERE key = 'relay_lock' AND value = ?1").bind(token).run();

// relay.send, waited for at most sendMs so the request answers before the lock expires. The send
// itself cannot be cancelled: when the wait ends first the error carries the still running send
// as `pending`, and the caller keeps the row counted and follows the send to its end.
function sendWithin(relay, call, ms) {
  let timer;
  const pending = Promise.resolve().then(() => relay.send(call));
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("the send did not return in time"), { kind: "network", pending })), ms);
  });
  return Promise.race([pending, timeout]).finally(() => clearTimeout(timer));
}

// A send error after which the transaction cannot be on the network: the error came before
// anything was broadcast (relay-send.js sets `before`), or the SDK refused the transaction (funds,
// a nonce, a revert). A network error from the sending call itself (a timeout, a dropped
// connection while the SDK waited for the receipt) leaves the outcome unknown.
const knownUnsent = (e) => e?.before === true || e?.kind !== "network";

// ------------------------------------------------------------------ the route

const BODY_KEYS = new Set(["method", "args", "sig"]);

// POST /api/relay. `body` is the parsed JSON (undefined when it was not JSON or too large).
// Returns { status, body, headers }. Steps in the order of the design's table; the first that
// fails answers.
export async function relayRequest(app, body) {
  const net = networkProfile(app.live.network);
  // 1. this network needs a relay
  if (!net.fees) return refuse(404, "relay_off");
  // 2. a JSON object with known keys only
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((k) => !BODY_KEYS.has(k))) return refuse(400, "bad_request");
  const sigIn = body.sig === undefined || body.sig === null ? "" : body.sig;
  if (typeof body.method !== "string" || typeof sigIn !== "string") return refuse(400, "bad_request");
  // 3. one of the five methods
  const method = body.method;
  if (!Object.hasOwn(WRITE_METHODS, method)) return refuse(400, "bad_method");
  if (sigIn && !SIGNED_METHODS[method]) return refuse(400, "bad_request", { message: "This method takes no maker proof." });
  // 4. arguments of the right types and sizes, rebuilt
  const checked = validateArgs(method, body.args, app.live.first_id);
  if (!checked.ok) return refuse(400, "bad_args", { message: `The argument ${checked.name} is not valid.` });
  const args = checked.args;
  // 4b. The contract's own link rule for a post (X_POST_RE in contracts/outvoted.py). A refusal the
  // contract makes before its validators run leaves no readable reason on a node network, so a
  // link it would refuse is answered here, in its words, before a fee is paid.
  if ((method === "check_post" && !X_POST_LINK.test(args[0].trim())) || (method === "verify_handle" && !X_POST_LINK.test(args[1].trim()))) {
    return refuse(400, "bad_args", { message: "Paste a link to an X post, like x.com/name/status/123." });
  }
  // 5. the pause switch
  const ctx = await app.context();
  if (writesPaused(app.env, ctx.settings)) return refuse(503, "paused");
  // 5b. the contract is not on the chain any more (the network was redeployed): nothing to send to
  if (isGone(ctx, app.live.gen)) return refuse(503, "maintenance", { headers: { "retry-after": "3600" } });
  // 6. a usable key that is not the deployer's, and a contract to send to
  const gen = ctx.live;
  const kind = WRITE_METHODS[method] === "promises" ? "p" : "v";
  const contract = gen ? contractOf(gen, kind) : "";
  const opened = contract ? await openConfigured(app) : { reason: "no_contract" };
  if (!opened.relay) return refuse(503, "relay_unconfigured");
  const relay = opened.relay;
  // 7. a promise is made by whoever signs it
  if (SIGNED_METHODS[method] === "required" && !sigIn) return refuse(400, "proof_required");
  // 8, 9. the maker proof: readable, recent, and signed by the maker it names for this request
  let proof = null;
  if (sigIn) {
    const r = await checkProof(app, {
      method, args, sig: sigIn, contract: lc(contractOf(gen, "p")), chainId: Number(app.env.PROOF_CHAIN_ID) || net.chain_id,
    });
    if (r.error) return r.error;
    proof = r.proof;
  }
  // 10. what the mirror already knows the contract would refuse
  const known = await mirrorRules(app, gen, method, args, proof);
  if (known) return known;
  // 11. the balance
  const set = relaySettings(app.env);
  let balance;
  try {
    balance = await relayBalance(relay);
  } catch (e) {
    app.log(JSON.stringify({ relay_balance_error: scrub(e) }));
    return refuse(503, "unavailable", { headers: { "retry-after": "30" } });
  }
  if (balance < set.min_balance_wei) return refuse(503, "relay_low_balance");

  // 12. the same request from the same visitor a moment ago
  const db = app.db;
  const visitor = await visitorHash(db, app.request);
  // The address limit is per line, not per host: an IPv6 subscriber owns a whole /64.
  const address = await lineHash(db, app.request);
  const argsHash = await sha256Hex(JSON.stringify([method, args]));
  const day = today();
  const left = async () => {
    const [all, mine] = await db.batch([
      db.prepare(`SELECT COUNT(*) AS n FROM relay WHERE day = ? AND ${LIVE_ROW}`).bind(day, reservedSince()),
      db.prepare(`SELECT COUNT(*) AS n FROM relay WHERE day = ? AND visitor = ? AND ${LIVE_ROW}`).bind(day, visitor, reservedSince()),
    ]);
    return { visitor: Math.max(0, set.per_visitor - (mine.results[0]?.n || 0)), day: Math.max(0, set.daily_cap - (all.results[0]?.n || 0)) };
  };
  const repeat = async () => {
    const row = await db
      .prepare(`SELECT d.state, d.hash, d.method, d.contract FROM relay AS d WHERE d.visitor = ? AND d.args_hash = ? AND d.created_at >= ? AND ${LIVE_ROW} AND NOT ${DEAD_TWIN} ORDER BY d.id DESC LIMIT 1`)
      .bind(visitor, argsHash, new Date(Date.now() - DUPLICATE_MS).toISOString(), reservedSince())
      .first();
    if (!row) return null;
    if (row.state === "sent" && row.hash) {
      return { status: 200, body: { hash: row.hash, method: row.method, contract: row.contract, duplicate: true, left: await left() }, headers: { "cache-control": "no-store" } };
    }
    return refuse(409, "in_progress");
  };
  const again = await repeat();
  if (again) return again;

  // 13. reserve a slot. One statement inserts the row only when the day's cap, the visitor's and
  // the address's limits all allow it and no twin of this request is under way, so parallel
  // requests cannot share the last slot. Failed rows never count; unknown rows always do. A sent
  // row whose transaction failed for good counts in the limits but is no twin (DEAD_TWIN).
  const midnight = { "retry-after": String(secondsToMidnight()) };
  const reserved = await db
    .prepare(
      `INSERT INTO relay (day, created_at, visitor, address_hash, maker, method, contract, args_hash, state)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'reserved'
       WHERE (SELECT COUNT(*) FROM relay WHERE day = ?1 AND (state IN ('sent', 'unknown') OR (state = 'reserved' AND created_at >= ?12))) < ?9
         AND (SELECT COUNT(*) FROM relay WHERE day = ?1 AND visitor = ?3 AND (state IN ('sent', 'unknown') OR (state = 'reserved' AND created_at >= ?12))) < ?10
         AND (SELECT COUNT(*) FROM relay WHERE day = ?1 AND address_hash = ?4 AND (state IN ('sent', 'unknown') OR (state = 'reserved' AND created_at >= ?12))) < ?11
         AND NOT EXISTS (SELECT 1 FROM relay AS d WHERE d.visitor = ?3 AND d.args_hash = ?8 AND d.created_at >= ?13
                           AND (d.state IN ('sent', 'unknown') OR (d.state = 'reserved' AND d.created_at >= ?12))
                           AND NOT ${DEAD_TWIN})`
    )
    .bind(day, nowIso(), visitor, address, proof ? proof.maker : null, method, contract, argsHash, set.daily_cap, set.per_visitor, set.per_address,
      reservedSince(), new Date(Date.now() - DUPLICATE_MS).toISOString())
    .run();
  if ((reserved?.meta?.changes || 0) !== 1) {
    const twin = await repeat();
    if (twin) return twin;
    const [mine, here] = await db.batch([
      db.prepare(`SELECT COUNT(*) AS n FROM relay WHERE day = ? AND visitor = ? AND ${LIVE_ROW}`).bind(day, visitor, reservedSince()),
      db.prepare(`SELECT COUNT(*) AS n FROM relay WHERE day = ? AND address_hash = ? AND ${LIVE_ROW}`).bind(day, address, reservedSince()),
    ]);
    const personal = (mine.results[0]?.n || 0) >= set.per_visitor || (here.results[0]?.n || 0) >= set.per_address;
    return refuse(429, personal ? "visitor_limit" : "daily_cap", { headers: midnight });
  }
  const rowId = Number(reserved.meta.last_row_id);
  const fail = (error) => db.prepare("UPDATE relay SET state = 'failed', error = ? WHERE id = ?").bind(String(error).slice(0, 200), rowId).run();

  // 14. the send lock
  const timing = { ...LOCK, ...(app.deps.relayTiming || {}) };
  let token = null;
  try {
    token = await acquireLock(db, timing);
  } catch (e) {
    await fail(`lock: ${scrub(e)}`);
    throw e;
  }
  if (!token) {
    await fail("busy");
    return refuse(503, "relay_busy", { headers: { "retry-after": "5" } });
  }

  // 15. send (a nonce error once more, inside the lock). The proof goes out in its canonical form
  // (lowercase, nothing around it): exactly the text the contract reads.
  const t0 = Date.now();
  const call = { contract, method, args: SIGNED_METHODS[method] ? [...args, proof ? encodeProof(proof) : ""] : args };
  const line = { relay: method };
  const markSent = async (r) => {
    await db.prepare("UPDATE relay SET state = 'sent', hash = ?, fee_wei = ?, error = NULL WHERE id = ?").bind(r.hash, r.fee_wei, rowId).run();
    app.log(JSON.stringify({ ...line, ms: Date.now() - t0, state: "sent", hash: r.hash.slice(0, 12) }));
  };
  const read = (r) => {
    const hash = lc(r?.hash);
    if (!HASH_RE.test(hash)) throw Object.assign(new Error("the network returned no transaction id"), { kind: "rejected" });
    return { hash, fee_wei: /^\d+$/.test(String(r.fee_wei ?? "")) ? String(r.fee_wei) : null };
  };
  let sent = null, failure = null, held = true;
  try {
    for (let attempt = 0; attempt < 2 && !sent; attempt++) {
      try {
        sent = read(await sendWithin(relay, call, timing.sendMs));
      } catch (e) {
        failure = e;
        if (e?.kind !== "nonce") break;
      }
    }
  } finally {
    // A send that is still running keeps the lock (it expires by itself), so the next send does
    // not overlap it.
    if (sent || !failure?.pending) {
      held = false;
      await releaseLock(db, token).catch(() => {});
    }
  }
  if (!sent) {
    const kind2 = ["funds", "nonce", "rejected", "network"].includes(failure?.kind) ? failure.kind : "rejected";
    if (!knownUnsent(failure)) {
      // The outcome is not known: the transaction may be on the network and its fee paid. The row
      // keeps its slot in every limit and a repeat of this request is answered in_progress, never
      // sent again. When the send does end later, its row is closed with what really happened.
      await db.prepare("UPDATE relay SET state = 'unknown', error = ? WHERE id = ?").bind(`${kind2}: ${scrub(failure)}`.slice(0, 200), rowId).run();
      app.log(JSON.stringify({ ...line, ms: Date.now() - t0, state: "unknown", kind: kind2, code: "unavailable", error: scrub(failure) }));
      if (failure.pending) {
        let stop;
        const stopped = new Promise((resolve) => {
          stop = setTimeout(resolve, timing.followMs);
        });
        app.waitUntil(Promise.race([stopped,
          failure.pending
            .then((r) => markSent(read(r)))
            .catch(async (e) => {
              if (!knownUnsent(e)) return;
              const late = ["funds", "nonce", "rejected", "network"].includes(e?.kind) ? e.kind : "rejected";
              await fail(`late ${late}: ${scrub(e)}`);
              app.log(JSON.stringify({ ...line, ms: Date.now() - t0, state: "failed", kind: late, code: "send_failed", error: scrub(e) }));
            })
            .catch(() => {})
            .then(() => (held ? releaseLock(db, token) : null))
            .catch(() => {})
            .then(() => refreshRelayState(app, relay))
            .catch(() => {}),
        ]).finally(() => clearTimeout(stop)));
      } else app.waitUntil(refreshRelayState(app, relay));
      return refuse(503, "unavailable", {
        message: "GenLayer's test network did not answer in time. Your request may still go through. Try again in a moment.",
        headers: { "retry-after": "30" },
      });
    }
    // The balance passed step 11 (it holds the minimum, hundreds of fee deposits), so a "funds"
    // refusal here means the network quoted a fee far above normal (seen on Bradbury on 7 Dec 2026
    // while its node answered "failed to get fee inputs"): the network's trouble, not an empty relay.
    const code = kind2 === "funds" || kind2 === "network" ? "unavailable" : "send_failed";
    await fail(`${kind2}: ${scrub(failure)}`);
    app.log(JSON.stringify({ ...line, ms: Date.now() - t0, state: "failed", kind: kind2, code, error: scrub(failure) }));
    if (kind2 === "funds") {
      balanceMemo = { address: "", wei: null, at: 0 };
      app.waitUntil(refreshRelayState(app, relay));
      return refuse(503, "unavailable", {
        message: "GenLayer's test network is quoting a fee far above normal right now, so nothing was sent. Try again later.",
        headers: { "retry-after": "300" },
      });
    }
    if (kind2 === "network") return refuse(503, "unavailable", { headers: { "retry-after": "30" } });
    return refuse(502, "send_failed");
  }
  await markSent(sent);
  app.waitUntil(refreshRelayState(app, relay));
  return { status: 200, body: { hash: sent.hash, method, contract, duplicate: false, left: await left() }, headers: { "cache-control": "no-store" } };
}
