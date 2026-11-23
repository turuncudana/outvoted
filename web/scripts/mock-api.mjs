// Dev server for the website without the Worker or a network: node scripts/mock-api.mjs [port]
// (port 8794 by default; `npm run dev:mock` builds first).
//
// Serves web/public, answers the /api/* routes of docs/v2-spec.md section 4 with fixture items
// (checks with juries, open and settled promises, a hidden item, a typed claim waiting for
// review; all in English, like the site), renders /v/<id> and /p/<id> with the Worker's own page
// code (web/worker/ssr.js: meta tags, a server-rendered article and the #boot JSON; 410 for the
// hidden item, 404 above the known ids, 503 for /v/42), and serves the page shell for unknown
// paths.
//
// It also answers JSON-RPC at /rpc with transactions that move through PENDING -> PROPOSING ->
// COMMITTING -> REVEALING -> ACCEPTED -> FINALIZED in about 45 s, so /t/<hash> can be watched
// end to end. /api/config points the app at it unless you pass --real-rpc. Test hashes:
//   0x111…1  check_post that resolves to check #7      0x222…2  no majority (UNDETERMINED)
//   0x333…3  leader error post_unavailable             0x444…4  make_promise -> promise #1
//   0x555…5  settle_promise -> NOT_YET for promise #1   0x666…6  a re-vote (new proposer)
//   0x777…7  LEADER_TIMEOUT                             0x888…8  make_promise with a bad handle
//   0x999…9  typed claim not in English (not_english)   0xab…    another contract's transaction (403)
//   0xccc…c  with --relay: a proposer runs out of time, a new one takes over, then accepted (#2)
//   any other 0x+64 hex: check_claim -> #2
// With --relay the statuses are a node network's (web/shared/status.js): 0xccc…c passes
// LEADER_TIMEOUT and LEADER_REVEALING on its way to ACCEPTED, and 0x777…7 stays LEADER_TIMEOUT,
// which the wait screen follows as "The network may pick a new one" until the mock reports the
// backstop as reached (about 20 s later) and the "Not finished" screen follows.
// Writes on studionet cannot be mocked (they need the real SDK and network); use the hashes above.
//
// --relay shows the site as it is on a network with fees (Testnet Bradbury, docs/relay-design.md):
// /api/config names two contracts, an open relay and the proof domain; POST /api/relay takes the
// five write methods and answers with one of the hashes above (nothing is signed or sent anywhere);
// GET /api/tx gives the status the wait screen follows. RELAY_REASON=daily_cap (or paused,
// relay_unconfigured, relay_low_balance) closes the relay so the banner can be seen, and
// RELAY_ERROR=visitor_limit (any code of the design) makes every relay request fail with it.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCT_NAME, label, unlabel, verifyCode } from "../shared/copy.js";
import { normClaim } from "../shared/claim.js";
import { publiclyListed } from "../shared/listing.js";
import { TIMEOUT_BACKSTOP_MS, isDoneStatus, isTimeoutStatus } from "../shared/status.js";

// The Worker's page code, so pages here have exactly the structure the Worker serves. If it does
// not load (it is another track's file), a small stand-in below fills the shell instead.
const ssr = await import("../worker/ssr.js").catch((e) => {
  console.warn(`[mock] web/worker/ssr.js did not load (${e.message}); using the stand-in page filler`);
  return null;
});
// The beacon types the Worker takes from browsers (it records the others itself).
const CLIENT_EVENT_TYPES = (await import("../worker/metrics.js").catch(() => null))?.CLIENT_EVENT_TYPES || [
  "page_view", "share_click", "check_submitted", "check_error",
];

const ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const PUBLIC = join(ROOT, "public");
const args = process.argv.slice(2);
const PORT = Number(args.find((a) => /^\d+$/.test(a)) || process.env.PORT || 8794);
const REAL_RPC = args.includes("--real-rpc");
const RELAY = args.includes("--relay");
const RELAY_REASON = RELAY ? String(process.env.RELAY_REASON || "") : "";
const RELAY_ERROR = RELAY ? String(process.env.RELAY_ERROR || "") : "";
const ORIGIN = `http://localhost:${PORT}`;
// The live contract from web/config.js (written by the deploy script), so links and the
// "Verify on GenLayer" read follow a redeploy; the items themselves are fixtures.
const LIVE = await import("../config.js").catch(() => ({}));
const CONTRACT = LIVE.CONTRACT || "0x0000000000000000000000000000000000000000";
const EXPLORER = RELAY ? "https://explorer-bradbury.genlayer.com" : "https://explorer-studio.genlayer.com";
// The second contract of a pair (promises); the same address where config.js names one contract.
const CONTRACT_PROMISES = LIVE.CONTRACT_PROMISES || (RELAY ? "0x8DA927F27DB06371C078b4ABa32DCB33cA3e437a" : CONTRACT);
const GEN = LIVE.GEN || "s1";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".png": "image/png", ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8", ".json": "application/json",
  ".map": "application/json", ".woff": "font/woff", ".woff2": "font/woff2", ".xml": "application/xml; charset=utf-8",
};

const now = Date.now();
const ago = (ms) => new Date(now - ms).toISOString();
const inDays = (d) => new Date(now + d * 864e5).toISOString().slice(0, 10);
const MIN = 60e3;
const HOUR = 3600e3;
const DAY = 864e5;

// ---------------------------------------------------------------- fixtures

const seat = (role, vote, extra = {}) => ({ role, vote, disagreed_at: null, note: null, setup: null, ...extra });
function jury(rounds) {
  const final = rounds[rounds.length - 1].seats;
  const count = (v) => final.filter((s) => s.vote === v).length;
  const agreed = count("agreed");
  const disagreed = count("disagreed");
  return {
    agreed, disagreed, not_needed: count("not_needed"), timed_out: count("timed_out"), errors: count("error"),
    voted: agreed + disagreed, seats: final.length, rounds_count: rounds.length, rotations: rounds.length - 1, rounds,
  };
}

const JURY_ROTATED = jury([
  { result: "rejected", seats: [seat("proposer", "disagreed", { disagreed_at: "verdict" }), seat("validator", "disagreed", { disagreed_at: "verdict" }), seat("validator", "disagreed", { disagreed_at: "verdict" }), seat("validator", "not_needed"), seat("validator", "not_needed")] },
  { result: "accepted", seats: [seat("proposer", "agreed", { note: "VJ2:FALSE:1" }), seat("validator", "agreed", { note: "VJ2:FALSE:1" }), seat("validator", "agreed", { note: "VJ2:MISLEADING:1" }), seat("validator", "not_needed"), seat("validator", "disagreed", { disagreed_at: "verdict", note: "VJ2:UNVERIFIABLE:1" })] },
]);
const JURY_CLEAN = jury([{ result: "accepted", seats: [seat("proposer", "agreed"), seat("validator", "agreed"), seat("validator", "agreed"), seat("validator", "not_needed"), seat("validator", "not_needed")] }]);
const JURY_CLAIM_DISSENT = jury([{ result: "accepted", seats: [seat("proposer", "agreed", { note: "VJ2:MISLEADING:1" }), seat("validator", "agreed", { note: "VJ2:MISLEADING:1" }), seat("validator", "disagreed", { disagreed_at: "claim", note: "VJ2:MISLEADING:0" }), seat("validator", "agreed", { note: "VJ2:FALSE:1" }), seat("validator", "not_needed")] }]);

const MAKER = "0xab12cd34ef56ab12cd34ef56ab12cd34ef56ab12";
const POST = "1851234567890123456";
const POST2 = "1852345678901234567";

function check(o) {
  const c = {
    id: o.id, post_id: o.post_id || "", post_url: o.post_id ? `https://x.com/i/status/${o.post_id}` : "", author: o.author || "",
    lang: "en", claim: o.claim, query: o.query || o.claim.slice(0, 60), verdict: o.verdict, confidence: o.confidence || "high",
    summary: o.summary, reasoning: o.reasoning, sources: o.sources || [], evidence_count: o.evidence_count ?? (o.sources || []).length,
    flags: o.flags || { has_media: false, truncated: false }, prev_id: o.prev_id || 0, requested_by: MAKER, created_at: o.created_at, extra: {},
  };
  return {
    ...c, kind: "v", gen: GEN, tx_hash: o.tx_hash ?? `0x${String(o.id).padStart(2, "0").repeat(32)}`, settle_tx_hash: null,
    jury: o.jury ?? null, provisional: o.provisional ?? false, requests: o.requests || 1, reviewed: o.reviewed ?? true,
    explorer_url: `${EXPLORER}/tx/${o.tx_hash ?? `0x${String(o.id).padStart(2, "0").repeat(32)}`}`, hidden: !!o.hidden,
  };
}

const src = (id, title, outlet, url) => ({ id, title, outlet, url });

const CHECKS = [
  check({
    id: 1, post_id: POST, author: "examplenews", claim: "The SEC approved a spot Solana ETF on 3 November 2026",
    verdict: "FALSE", summary: "False: The SEC has not approved a spot Solana ETF; its decision deadline was extended to January.",
    reasoning: "News coverage from 4 November reports that the SEC extended its review [N1], and the agency's own notice sets a January deadline [N2]. No outlet reports an approval [N3].",
    sources: [
      src("N1", "SEC delays decision on spot Solana ETFs", "Reuters", "https://www.reuters.com/markets/example-solana-etf"),
      src("N2", "Notice of designation of a longer period", "sec.gov", "https://www.sec.gov/rules/sro/example"),
      src("N3", "Solana ETF hopes pushed into 2027", "CoinDesk", "https://www.coindesk.com/policy/example"),
    ],
    jury: JURY_ROTATED, requests: 14, created_at: ago(2 * DAY), flags: { has_media: true, truncated: false },
  }),
  check({
    id: 2, claim: "Bitcoin's supply is capped at 21 million coins", verdict: "TRUE",
    summary: "True: The Bitcoin protocol limits issuance to just under 21 million coins.",
    reasoning: "Wikipedia's article on Bitcoin describes the fixed issuance schedule [W1], and recent coverage repeats the cap [N1].",
    sources: [src("W1", "Bitcoin", "Wikipedia", "https://en.wikipedia.org/wiki/Bitcoin"), src("N1", "What happens when all bitcoin is mined", "Forbes", "https://www.forbes.com/example-bitcoin")],
    jury: JURY_CLEAN, requests: 3, created_at: ago(3 * DAY),
  }),
  check({
    id: 3, post_id: POST2, author: "examplewire", claim: "A crypto exchange was hacked and all of its users' funds were lost",
    verdict: "MISLEADING", confidence: "medium",
    summary: "Misleading: The exchange confirmed an attack, but only a small share of user funds, held in one hot wallet, was affected.",
    reasoning: "The exchange's own statement confirms the attack [N1]; coverage reports that the losses were limited to a hot wallet [N2].",
    sources: [
      src("N1", "Statement on today's security incident", "Example Exchange", "https://blog.example-exchange.com/security-incident"),
      src("N2", "Crypto exchange loses hot wallet funds in hack", "The Block", "https://www.theblock.co/post/example"),
    ],
    jury: JURY_CLAIM_DISSENT, requests: 5, created_at: ago(5 * HOUR),
  }),
  // The first example chip on the home page, so trying it shows "Already checked".
  check({
    id: 4, claim: "The Great Wall of China is visible from the Moon with the naked eye", verdict: "FALSE",
    summary: "False: Astronauts report that the Great Wall cannot be seen from the Moon with the naked eye.",
    reasoning: "Wikipedia's article on the wall calls the claim a myth [W1], and NASA notes that it is hard to see even from low Earth orbit [N1].",
    sources: [
      src("W1", "Great Wall of China", "Wikipedia", "https://en.wikipedia.org/wiki/Great_Wall_of_China"),
      src("N1", "The Great Wall from space", "NASA", "https://www.nasa.gov/example-great-wall"),
    ],
    jury: JURY_CLEAN, requests: 2, created_at: ago(4 * DAY),
  }),
  check({
    id: 5, claim: "A major bank launched its own stablecoin yesterday", verdict: "UNVERIFIABLE", confidence: "low",
    summary: "Not enough evidence: No coverage of such a launch was found.", reasoning: "The validators could not fetch any coverage of this launch.",
    sources: [], evidence_count: 0, jury: JURY_CLEAN, created_at: ago(30 * HOUR),
  }),
  check({ id: 6, claim: "A claim about a private person", verdict: "FALSE", summary: "False: hidden.", reasoning: "hidden", hidden: true, created_at: ago(6 * DAY) }),
  check({
    id: 7, post_id: POST, author: "examplenews", claim: "The SEC approved a spot Solana ETF on 3 November 2026", verdict: "MISLEADING",
    confidence: "medium", summary: "Misleading: An SEC committee discussed the filing, but no approval was issued.",
    reasoning: "Coverage describes a meeting, not an approval [N1].", sources: [src("N1", "SEC staff meet Solana ETF issuers", "Bloomberg", "https://www.bloomberg.com/example")],
    jury: JURY_CLAIM_DISSENT, prev_id: 1, provisional: true, created_at: ago(10 * MIN),
  }),
  check({ id: 8, claim: "This typed claim is waiting for review", verdict: "TRUE", summary: "True: example.", reasoning: "Example.", reviewed: false, created_at: ago(2 * HOUR) }),
];

function promise(o) {
  const p = {
    id: o.id, maker: o.maker || MAKER, handle: o.handle || "", handle_verified: !!o.handle_verified, text: o.text, proof_url: o.proof_url,
    deadline: o.deadline, status: o.status || "OPEN", reasoning: o.reasoning || "", evidence_urls: o.evidence_urls || [],
    created_at: o.created_at, last_try_at: o.last_try_at || "", last_result: o.last_result || "", settled_at: o.settled_at || "", extra: {},
  };
  const tx = `0x${("p" + o.id).padStart(4, "0").replace(/p/, "a").repeat(16)}`;
  return {
    ...p, kind: "p", gen: GEN, tx_hash: tx, settle_tx_hash: o.settle_tx_hash || null, jury: o.jury || null,
    provisional: o.provisional ?? false, requests: 1, reviewed: true, verify_code: verifyCode({ id: o.id, maker: o.maker || MAKER }),
    // As web/worker/mirror.js toItem(): the creating transaction (the settle one is settle_tx_hash).
    explorer_url: `${EXPLORER}/tx/${tx}`,
  };
}

const PROMISES = [
  promise({ id: 1, handle: "builderjane", text: "I will ship version 1.0 of my note-taking app as a GitHub release", proof_url: "https://github.com/builderjane/notes/releases", deadline: inDays(52), created_at: ago(1 * DAY) }),
  promise({
    id: 2, handle: "shipfast", handle_verified: true, text: "I will launch the beta of myapp.xyz with working signup", proof_url: "https://myapp.xyz",
    deadline: inDays(-10), status: "KEPT", reasoning: "Kept: The page shows a public beta with a working signup form, dated before the deadline.",
    evidence_urls: ["https://myapp.xyz", "https://github.com/shipfast/myapp/releases/tag/v0.9"], settled_at: ago(12 * DAY), created_at: ago(40 * DAY),
    settle_tx_hash: "0x217cc90d1bfcb30149158b33ac8930e16250faeae08eb108674cfb7618b3fd5d", jury: JURY_ROTATED,
  }),
  promise({
    id: 3, text: "I will publish the first three episodes of my new podcast", proof_url: "https://open.spotify.com/show/example", deadline: inDays(-3),
    last_result: "UNCLEAR", last_try_at: ago(2 * DAY), created_at: ago(20 * DAY),
  }),
];

// Dates as the Worker serves them (YYYY-MM-DD).
const HIDDEN = [{ kind: "v", id: 6, reason: "private_person", date: ago(1 * DAY).slice(0, 10) }];
const isHidden = (kind, id) => HIDDEN.some((h) => h.kind === kind && h.id === Number(id));
const strip = (item) => {
  const { hidden, ...rest } = item;
  return rest;
};

// ---------------------------------------------------------------- the mock chain

const enc = (() => {
  const uleb = (n, out) => {
    let v = BigInt(n);
    do {
      let b = Number(v & 0x7fn);
      v >>= 7n;
      if (v) b |= 0x80;
      out.push(b);
    } while (v);
  };
  const value = (v, out) => {
    if (v === null || v === undefined) return out.push(0);
    if (v === true) return out.push(16);
    if (v === false) return out.push(8);
    if (typeof v === "number") return v >= 0 ? uleb((BigInt(v) << 3n) | 1n, out) : uleb(((-1n - BigInt(v)) << 3n) | 2n, out);
    if (typeof v === "string") {
      const b = Buffer.from(v, "utf8");
      uleb((BigInt(b.length) << 3n) | 4n, out);
      return out.push(...b);
    }
    if (Array.isArray(v)) {
      uleb((BigInt(v.length) << 3n) | 5n, out);
      return v.forEach((x) => value(x, out));
    }
    const keys = Object.keys(v).sort();
    uleb((BigInt(keys.length) << 3n) | 6n, out);
    for (const k of keys) {
      const kb = Buffer.from(k, "utf8");
      uleb(kb.length, out);
      out.push(...kb);
      value(v[k], out);
    }
  };
  return (v) => {
    const out = [];
    value(v, out);
    return Buffer.from(out);
  };
})();

const SCRIPTS = {
  ["0x" + "1".repeat(64)]: { method: "check_post", args: [`https://x.com/i/status/${POST}`, [], true], ret: 7 },
  ["0x" + "2".repeat(64)]: { method: "check_claim", args: ["Humans only use 10% of their brains", [], false], end: "UNDETERMINED" },
  ["0x" + "3".repeat(64)]: { method: "check_post", args: ["https://x.com/i/status/1", [], false], error: "post_unavailable: X did not show this post." },
  ["0x" + "4".repeat(64)]: { method: "make_promise", args: ["builderjane", PROMISES[0].text, PROMISES[0].proof_url, PROMISES[0].deadline], ret: 1 },
  ["0x" + "5".repeat(64)]: { method: "settle_promise", args: [1, []], ret: "NOT_YET" },
  ["0x" + "6".repeat(64)]: { method: "check_post", args: [`https://x.com/i/status/${POST}`, [], false], ret: 1, rotate: true },
  ["0x" + "7".repeat(64)]: { method: "check_claim", args: ["Lightning never strikes the same place twice", [], false], end: "LEADER_TIMEOUT" },
  ["0x" + "8".repeat(64)]: {
    method: "make_promise", args: ["not a handle!", "I will ship my app", "https://example.com", inDays(10)],
    error: "no_handle: An X handle is 1 to 15 letters, digits or underscores.",
  },
  // A claim typed in Spanish: check_claim refuses typed claims that are not written in English
  // (a post in any language is still checked, its claim restated in English).
  ["0x" + "9".repeat(64)]: {
    method: "check_claim", args: ["La Gran Muralla China se ve desde la Luna", [], false],
    error: "not_english: Claims are checked in English, so type the claim in English.", // the contract's own message
  },
  // A node network (--relay): the first proposer runs out of time and a new one takes over.
  ["0x" + "c".repeat(64)]: { method: "check_claim", args: ["The Great Wall of China is visible from the Moon with the naked eye", [], false], ret: 2, retry: true },
};
const seen = new Map();

function txState(hash) {
  const script = SCRIPTS[hash] || { method: "check_claim", args: [CHECKS[1].claim, [], false], ret: 2 };
  if (!seen.has(hash)) seen.set(hash, Date.now());
  const t = (Date.now() - seen.get(hash)) / 1000;
  const rot = script.rotate ? 12 : 0;
  let status;
  if (script.retry && RELAY) {
    const steps = [[8, "PENDING"], [14, "PROPOSING"], [20, "LEADER_TIMEOUT"], [26, "PROPOSING"], [34, "COMMITTING"], [38, "LEADER_REVEALING"], [41, "REVEALING"], [55, "ACCEPTED"]];
    status = (steps.find(([until]) => t < until) || [0, "FINALIZED"])[1];
    return { script, t, status, rotated: false, stalledMs: 3000 };
  }
  if (t < 8) status = "PENDING";
  else if (t < 16) status = "PROPOSING";
  else if (t < 28) status = "COMMITTING";
  else if (script.rotate && t < 28 + rot) status = t < 34 ? "PROPOSING" : "COMMITTING";
  else if (t < 31 + rot) status = "REVEALING";
  else if (script.end) status = script.end;
  else status = t < 45 + rot ? "ACCEPTED" : "FINALIZED";
  const rotated = !!script.rotate && t >= 28;
  // A timeout the network never comes back from: after 20 s the mock calls the backstop reached.
  const stalledMs = isTimeoutStatus(status) ? (t >= 51 ? TIMEOUT_BACKSTOP_MS : Math.round((t - 31) * 1000)) : null;
  return { script, t, status, rotated, stalledMs };
}

function rawTx(hash) {
  const { script, t, status, rotated } = txState(hash);
  const monitoring = {};
  if (status === "COMMITTING") {
    const phase = rotated ? Math.max(0, t - 34) : t - 16;
    for (let i = 0; i < 5; i++) {
      monitoring[`COMMITTING.VALIDATOR_${i}.RUN_START`] = 1;
      if (phase > 2 + i * 2.2) monitoring[`COMMITTING.VALIDATOR_${i}.RUN_END`] = 1;
    }
  }
  const ok = !script.error;
  const result = ok ? Buffer.concat([Buffer.from([0]), enc(script.ret ?? null)]) : Buffer.concat([Buffer.from([1]), Buffer.from(script.error, "utf8")]);
  const leader = { mode: "leader", vote: null, execution_result: ok ? "SUCCESS" : "ERROR", result: result.toString("base64") };
  return {
    hash, status, to_address: CONTRACT, from_address: MAKER, created_at: new Date(seen.get(hash)).toISOString(),
    data: { calldata: enc({ args: script.args, method: script.method }).toString("base64") },
    num_of_initial_validators: 5, rotation_count: rotated ? 1 : 0,
    consensus_data: ["PENDING", "PROPOSING"].includes(status) ? null : { leader_receipt: [leader, { ...leader, mode: "validator", vote: "agree" }], validators: [], votes: {} },
    consensus_history: { current_monitoring: monitoring, consensus_results: rotated ? [{ consensus_round: "Leader Rotation" }] : [] },
  };
}

function rpcAnswer(body) {
  const { id = 1, method, params = [] } = body || {};
  const ok = (result) => ({ jsonrpc: "2.0", id, result });
  const err = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  const hash = String(params[0] || "").toLowerCase();
  const valid = /^0x[0-9a-f]{64}$/.test(hash);
  switch (method) {
    case "eth_chainId":
      return ok("0xf22f");
    case "sim_getFeeConfig":
      return err(-32601, "Method not found: sim_getFeeConfig");
    case "gen_getTransactionStatus":
      return valid && !/^0xab/.test(hash) ? ok(txState(hash).status) : err(-32001, `Transaction ${hash} not found`);
    case "eth_getTransactionByHash":
      return valid && !/^0xab/.test(hash) ? ok(rawTx(hash)) : ok(null);
    default:
      return err(-32601, `Method not found: ${method}`);
  }
}

// ---------------------------------------------------------------- HTTP helpers

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { "cache-control": "no-store", ...headers });
  res.end(body);
};
const json = (res, status, data, headers = {}) => send(res, status, JSON.stringify(data), { "content-type": "application/json", ...headers });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return null;
  }
}

function config() {
  const paused = process.env.WRITES_PAUSED === "true";
  const base = {
    site_origin: ORIGIN, product: PRODUCT_NAME, network: "studionet", chain_id: 61999,
    rpc: REAL_RPC ? "https://studio.genlayer.com/api" : `${ORIGIN}/rpc`, explorer: EXPLORER, contract: CONTRACT, gen: GEN,
    mention_genlayer: false, show_model_setup: false, writes_paused: paused,
    contracts: { checks: CONTRACT, promises: CONTRACT_PROMISES },
    relay: { enabled: false, open: false, reason: "", daily_cap: 200, per_visitor: 10 },
    proof: null,
  };
  if (!RELAY) return base;
  // A network with fees: the browser never talks to the RPC, the relay sends for it.
  const reason = paused ? "paused" : RELAY_REASON;
  return {
    ...base, network: "bradbury", network_label: "Testnet Bradbury", chain_id: 4221, fees: true,
    relay: { enabled: true, open: !reason, reason, daily_cap: 200, per_visitor: 10 },
    proof: { chain_id: 4221, contract: CONTRACT_PROMISES.toLowerCase() },
  };
}

// POST /api/relay in --relay mode: the steps of the real route that a page can show (method,
// pause, proof present, a chosen error), then a hash whose mock transaction fits the method.
const RELAY_HASH = { check_post: "1", make_promise: "4", settle_promise: "5", verify_handle: "5" };
const RELAY_STATUS = { daily_cap: 429, visitor_limit: 429, relay_low_balance: 503, relay_unconfigured: 503, relay_busy: 503, paused: 503, send_failed: 502, in_progress: 409, proof_used: 409 };
function relayAnswer(body) {
  const refuse = (status, error, message) => ({ status, data: { error, message } });
  if (!RELAY) return refuse(404, "relay_off", "This network needs no relay.");
  if (!body || typeof body !== "object") return refuse(400, "bad_request", "Send a JSON object with method, args and an optional sig.");
  const method = String(body.method || "");
  if (!["check_post", "check_claim", "make_promise", "verify_handle", "settle_promise"].includes(method)) return refuse(400, "bad_method", "This method cannot be relayed.");
  if (!Array.isArray(body.args)) return refuse(400, "bad_args", "The arguments must be a list.");
  const closed = config().relay.reason;
  if (closed) return refuse(RELAY_STATUS[closed] || 503, closed, "The relay takes no requests right now.");
  if (method === "make_promise" && !body.sig) return refuse(400, "proof_required", "A promise needs its maker's signature.");
  if (RELAY_ERROR) return refuse(RELAY_STATUS[RELAY_ERROR] || 400, RELAY_ERROR, "A refusal chosen with RELAY_ERROR.");
  const digit = RELAY_HASH[method];
  const hash = digit ? "0x" + digit.repeat(64) : "0x" + Array.from({ length: 64 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("").replace(/^ab/, "cd");
  seen.delete(hash);
  return { status: 200, data: { hash, method, contract: method.startsWith("check") ? CONTRACT : CONTRACT_PROMISES, duplicate: false, left: { visitor: 9, day: 187 } } };
}

const items = (kind) => (kind === "p" ? PROMISES : CHECKS);
const findItem = (kind, id) => items(kind).find((x) => x.id === Number(id)) || null;

function feed(kind, before, limit) {
  const list = items(kind)
    .filter((x) => !isHidden(kind, x.id) && publiclyListed(x))
    .filter((x) => !before || x.id < before)
    .sort((a, b) => b.id - a.id);
  const page = list.slice(0, limit);
  return { items: page.map(strip), next: list.length > limit ? page[page.length - 1].id : null };
}

let shellCache = null;
async function shell() {
  shellCache ||= await readFile(join(PUBLIC, "index.html"), "utf8");
  return shellCache;
}

// What the Worker does for /v/<id> and /p/<id> (docs/v2-spec.md section 5): with web/worker/ssr.js
// when it loads, else with the stand-in below.
function page(html, kind, id, { item, removed, error }) {
  const conf = config();
  if (ssr) {
    if (item) return ssr.fillShell(html, ssr.itemParts({ item: strip(item), config: conf, site: ORIGIN, noindex: !publiclyListed(item) }));
    if (removed) return ssr.fillShell(html, ssr.removedParts({ kind, id, removed, config: conf }));
    return ssr.fillShell(html, ssr.errorParts({ kind, id, error, config: conf }));
  }
  if (item) return fill(html, kind, item);
  const boot = `<script id="boot" type="application/json">${JSON.stringify(removed ? { kind, id, removed, config: conf } : { kind, id, error, config: conf }).replace(/</g, "\\u003c")}</script>`;
  const note = removed
    ? `Removed from this site: ${esc(String(removed.reason).replace(/_/g, " "))}, ${esc(removed.date)}. The record on GenLayer's network is not controlled by this site.`
    : error === "not_found" ? "There is nothing at this address yet." : "GenLayer's test network is busy. Try again in a minute.";
  return html.replace("<!--ssr-->", () => `<article class="ssr ssr-notice"><p>${note}</p></article>`).replace("<!--boot-->", () => boot);
}

function fill(html, kind, item) {
  const status = kind === "v" ? item.verdict : item.status;
  const quote = kind === "v" ? item.claim : item.text;
  const title = `${label(status)}: ${quote}`.slice(0, 110);
  const desc = kind === "v" ? unlabel(item.summary) : item.reasoning || `Due ${item.deadline}`;
  const url = `${ORIGIN}/${kind}/${item.id}`;
  const img = `${ORIGIN}/og/${kind}/${item.id}.png?s=${status}`;
  const meta = `<title>${esc(title)} · ${esc(PRODUCT_NAME)}</title>
  <meta name="description" content="${esc(desc)}">
  <link rel="canonical" href="${esc(url)}">
  <meta property="og:type" content="article">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:url" content="${esc(url)}">
  <meta property="og:image" content="${esc(img)}">
  <meta property="og:image:alt" content="${esc(title)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:image:alt" content="${esc(title)}">`;
  const ssr = `<article class="ssr"><blockquote>“${esc(quote)}”</blockquote><h1>${esc(label(status))}</h1>${
    kind === "v" ? `<h2>What the evidence shows</h2><p>${esc(unlabel(item.summary))}</p><h2>Reasoning</h2><p>${esc(item.reasoning)}</p>` : `<p>${esc(item.reasoning || "")}</p>`
  }</article>`;
  const boot = `<script id="boot" type="application/json">${JSON.stringify({ kind, item: strip(item), config: config() }).replace(/</g, "\\u003c")}</script>`;
  // Replacer functions, so "$&" and friends in user text are not treated as patterns. The page
  // stays <html lang="en">: the site is English only.
  return html
    .replace(/<!--meta-->[\s\S]*<!--\/meta-->/, () => meta)
    .replace("<!--ssr-->", () => ssr)
    .replace("<!--boot-->", () => boot);
}

async function serveStatic(res, pathname) {
  const rel = normalize(decodeURIComponent(pathname)).replace(/^[\\/]+/, "");
  const file = join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + sep) && file !== PUBLIC) return false;
  try {
    const body = await readFile(file);
    send(res, 200, body, { "content-type": TYPES[extname(file)] || "application/octet-stream" });
    return true;
  } catch {
    return false;
  }
}

const reports = new Map();

async function handle(req, res) {
  const url = new URL(req.url, ORIGIN);
  const p = url.pathname;
  const q = url.searchParams;
  let m;

  if (p === "/rpc" && req.method === "POST") return json(res, 200, rpcAnswer(await readBody(req)));
  if (p === "/api/config") return json(res, 200, config());
  if (p === "/api/stats") {
    const verdicts = {};
    for (const c of CHECKS) verdicts[c.verdict] = (verdicts[c.verdict] || 0) + 1;
    return json(res, 200, { checks: CHECKS.length, promises: PROMISES.length, verdicts, writes_paused: config().writes_paused, updated_at: new Date().toISOString() });
  }
  if (p === "/api/feed") {
    const kind = q.get("kind") === "p" ? "p" : "v";
    return json(res, 200, feed(kind, Number(q.get("before")) || 0, Math.min(50, Number(q.get("limit")) || 20)));
  }
  if ((m = p.match(/^\/api\/(v|p)\/(\d+)$/))) {
    const [, kind, id] = m;
    if (isHidden(kind, id)) {
      const h = HIDDEN.find((x) => x.kind === kind && x.id === Number(id));
      return json(res, 410, { error: "removed", reason: h.reason, date: h.date });
    }
    if (kind === "v" && Number(id) === 42) return json(res, 503, { error: "unavailable", message: "GenLayer's test network is busy. Try again in a moment." }, { "retry-after": "5", "cache-control": "no-store" });
    const item = findItem(kind, id);
    return item ? json(res, 200, strip(item)) : json(res, 404, { error: "not_found" });
  }
  if (p === "/api/find") {
    let item = null;
    if (q.get("post")) item = CHECKS.filter((c) => c.post_id === q.get("post") && !c.hidden).sort((a, b) => b.id - a.id)[0] || null;
    else if (q.get("claim")) {
      // The contract's claim key (shared/claim.js, as in web/worker/mirror.js claimKey): spacing, case,
      // links and the punctuation at the end do not matter.
      const n = normClaim;
      item = CHECKS.filter((c) => !c.post_id && !c.hidden && n(c.claim) === n(q.get("claim"))).sort((a, b) => b.id - a.id)[0] || null;
    }
    return json(res, 200, { item: item ? strip(item) : null });
  }
  if (p === "/api/ingest" && req.method === "POST") {
    const body = await readBody(req);
    const hash = String(body?.hash || "").toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(hash)) return json(res, 400, { error: "bad_hash" });
    if (/^0xab/.test(hash)) return json(res, 403, { error: "not_ours" });
    const { script, status, stalledMs } = txState(hash);
    // The Worker's rule (web/shared/status.js): on a node network a timeout is a passing state.
    if (!isDoneStatus(status, { node: RELAY, stalledMs })) return json(res, 202, { status });
    // open: a timeout status that ended by the backstop only (the Worker keeps looking at it).
    const open = RELAY && isTimeoutStatus(status);
    if (script.end || script.error) return json(res, 422, { error: "failed", status, message: script.error || "", ...(open ? { open: true } : {}) });
    const kind = script.method.startsWith("check") ? "v" : "p";
    const id = typeof script.ret === "number" ? script.ret : Number(script.args[0]);
    return json(res, 200, { kind, id, status, provisional: status !== "FINALIZED" });
  }
  if (p === "/api/relay" && req.method === "POST") {
    const a = relayAnswer(await readBody(req));
    return json(res, a.status, a.data);
  }
  // The status of a transaction, for the wait screen on a network the browser does not talk to.
  if (p === "/api/tx") {
    const hash = String(q.get("hash") || "").toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(hash)) return json(res, 400, { error: "bad_hash" });
    if (/^0xab/.test(hash)) return json(res, 404, { error: "not_found" });
    const { status, stalledMs } = txState(hash);
    return json(res, 200, { hash, status, ...(RELAY && isTimeoutStatus(status) ? { stalled_ms: stalledMs } : {}) });
  }
  if (p === "/api/queue") {
    const hash = String(q.get("hash") || "").toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(hash)) return json(res, 400, { error: "bad_hash" });
    if (/^0xab/.test(hash)) return json(res, 403, { error: "not_ours", message: "This transaction was sent to another contract." });
    const { status, t } = txState(hash);
    const place = status === "PENDING" ? { position: Math.max(1, 3 - Math.floor(t / 3)), pending: 3 } : { position: 0, pending: 0 };
    return json(res, 200, { ...place, status }, { "cache-control": "public, max-age=5" });
  }
  if (p === "/api/report" && req.method === "POST") {
    const body = await readBody(req);
    const key = req.socket.remoteAddress || "x";
    const n = (reports.get(key) || 0) + 1;
    reports.set(key, n);
    if (!body || !["v", "p"].includes(body.kind) || !body.category) return json(res, 400, { error: "bad_report" });
    if (n > 3) return json(res, 429, { error: "rate_limited" });
    console.log("[report]", JSON.stringify(body));
    return json(res, 201, { ok: true });
  }
  if (p === "/api/e" && req.method === "POST") {
    const body = await readBody(req);
    if (!CLIENT_EVENT_TYPES.includes(body?.type)) return json(res, 400, { error: "bad_type" });
    console.log("[beacon]", JSON.stringify(body));
    return send(res, 204, "");
  }
  if (p === "/api/metrics") {
    // The shape of computeMetrics() in web/worker/metrics.js: counts are all time, rates (0..1, or
    // null) and times (seconds) cover the last window_days.
    const days = Array.from({ length: 14 }, (_, i) => ({ day: new Date(now - (13 - i) * DAY).toISOString().slice(0, 10), checks: [2, 4, 3, 7, 5, 9, 12, 8, 6, 11, 15, 9, 13, 10][i] }));
    const shares = { xr: 10, xp: 14, fb: 5, th: 3, wa: 9, tg: 4, sh: 6, cp: 0 };
    const visits = { xr: 34, xp: 29, fb: 11, th: 8, wa: 50, tg: 7, sh: 15, cp: 6, direct: 120, x: 12 };
    const verdicts = { TRUE: 0, FALSE: 0, MISLEADING: 0, UNVERIFIABLE: 0 };
    for (const c of CHECKS) verdicts[c.verdict] += 1;
    return json(res, 200, {
      updated_at: new Date().toISOString(), window_days: 30, checks: CHECKS.length, promises: PROMISES.length, verdicts,
      unique_requesters: 61, unique_requesters_window: 44, checks_per_day: days,
      time_to_verdict: { samples: 96, median_s: 104, p90_s: 231, queue_median_s: 38, queue_p90_s: 120, exec_median_s: 61, exec_p90_s: 140 },
      share_rate: 0.27, share_action_rate: 0.077, conversion: 0.152,
      visits_per_share: Object.fromEntries(Object.keys(shares).map((c) => [c, shares[c] ? Math.round((visits[c] / shares[c]) * 1000) / 1000 : null])),
      shares_by_channel: shares, visits_by_channel: visits, card_fetches_by_channel: { x: 40, wa: 22, tg: 3, browser: 70 },
      not_enough_evidence_rate: 0.31, dissent_rate: 0.12, revote_rate: 0.22, instant_answer_rate: 0.18, removals: HIDDEN.length, reports: reports.size,
      events: { page_view: { events: 610, visitors: 402 }, share_click: { events: 44, visitors: 31 }, check_submitted: { events: 120, visitors: 61 } },
    }, { "cache-control": "public, max-age=60" });
  }
  if (p === "/api/removed") return json(res, 200, { items: HIDDEN });
  if (p.startsWith("/api/")) return json(res, 404, { error: "not_found" });

  if ((m = p.match(/^\/og\/(v|p)\/(\d+)\.png$/))) {
    return (await serveStatic(res, "/og-home.png")) || send(res, 404, "no image");
  }
  if (p === "/sitemap.xml") {
    const urls = [...CHECKS.filter((c) => !isHidden("v", c.id) && publiclyListed(c)).map((c) => `/v/${c.id}`), ...PROMISES.filter((x) => !isHidden("p", x.id) && publiclyListed(x)).map((x) => `/p/${x.id}`)];
    return send(res, 200, `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${ORIGIN}${u}</loc></url>`).join("")}</urlset>`, { "content-type": TYPES[".xml"] });
  }
  if ((m = p.match(/^\/(v|p)\/(\d+)\/?$/))) {
    const [, kind, raw] = m;
    const id = Number(raw);
    const html = await shell();
    const headers = { "content-type": TYPES[".html"] };
    if (isHidden(kind, id)) {
      const h = HIDDEN.find((x) => x.kind === kind && x.id === id);
      const removed = { reason: h.reason, date: h.date };
      return send(res, 410, page(html, kind, id, { removed }), { ...headers, "x-robots-tag": "noindex" });
    }
    if (kind === "v" && id === 42) return send(res, 503, page(html, kind, id, { error: "unavailable" }), { ...headers, "retry-after": "30", "x-robots-tag": "noindex" });
    const item = findItem(kind, id);
    if (!item) return send(res, 404, page(html, kind, id, { error: "not_found" }), { ...headers, "x-robots-tag": "noindex" });
    return send(res, 200, page(html, kind, id, { item }), headers);
  }
  if ((m = p.match(/^\/t\/([^/]*)\/?$/))) {
    const hash = m[1].toLowerCase();
    const valid = /^0x[0-9a-f]{64}$/.test(hash);
    if (valid) {
      const { script, status } = txState(hash);
      if (["ACCEPTED", "FINALIZED"].includes(status) && !script.error && !script.end && seen.get(hash) < Date.now() - 60e3) {
        const kind = script.method.startsWith("check") ? "v" : "p";
        const id = typeof script.ret === "number" ? script.ret : Number(script.args[0]);
        return send(res, 302, "", { location: `/${kind}/${id}` });
      }
    }
    const html = ssr ? ssr.absolutizeMeta(ssr.noindexShell(await shell()), ORIGIN) : await shell();
    return send(res, valid ? 200 : 404, html, { "content-type": TYPES[".html"], "x-robots-tag": "noindex" });
  }
  if (p === "/" || p === "/index.html") return send(res, 200, await shell(), { "content-type": TYPES[".html"] });
  if (await serveStatic(res, p)) return;
  if (extname(p)) return send(res, 404, "not found", { "content-type": TYPES[".txt"] });
  return send(res, 200, await shell(), { "content-type": TYPES[".html"] });
}

createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e);
    send(res, 500, "mock error");
  });
}).listen(PORT, () => console.log(`Mock API and site on ${ORIGIN}${RELAY ? " (a network with fees: mock relay at /api/relay)" : REAL_RPC ? " (real studionet RPC)" : " (mock RPC at /rpc)"}`));
