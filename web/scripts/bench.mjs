// Accuracy benchmark runner (BN-16). How to curate, run and read it: bench/README.md.
//
// Sends check_claim(claim, [], false) for each benchmark row to a dedicated benchmark contract, one
// transaction at a time, and appends every step to a JSONL results file that the next run resumes.
// Score the file with scripts/score.mjs.
//
//   node scripts/bench.mjs --contract 0xBENCH... [--claims ../bench/claims.json] [--out FILE]
//                          [--limit N] [--only en-001,en-002] [--retry no_majority,error]
//   node scripts/bench.mjs --dry-run [--claims FILE] [--out FILE] [--seed N]
//
// The benchmark, like the product, is English only: every row is an English claim.
//
// Safety: it refuses every contract address in web/config.js (production) and the earlier production
// contracts. It keeps at most one of its own transactions pending: every send is recorded before it is
// made, the next claim goes out only after the previous transaction is decided, a run that times out
// stops (the next run picks the same transaction up), and a send that was interrupted before its hash
// was recorded holds back new sends for --timeout minutes. It signs with BENCH_KEY or a fresh throwaway
// key, never the deployer key. --dry-run mocks the chain: no network, no keys, no writes.
//
// Exit codes: 0 finished, 1 error, 2 stopped while a transaction may still be pending (run the same
// command later), 130 interrupted.

import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { PRODUCT_NAME } from "../shared/copy.js";
import { normClaim as contractNorm } from "../shared/claim.js";
import { STUDIO_STATUS_NAMES } from "../shared/status.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const WEB_DIR = resolve(HERE, "..");
export const ROOT_DIR = resolve(WEB_DIR, "..");
export const BENCH_DIR = join(ROOT_DIR, "bench");

export const LABELS = ["TRUE", "FALSE", "MISLEADING", "UNVERIFIABLE"];
export const LANGS = ["en"]; // the only value a row's lang may have
export const REQUIRED_FIELDS = ["id", "lang", "claim", "label", "rating", "checker", "url", "date"];
export const OPTIONAL_FIELDS = ["topic", "note"];
export const FINAL_STATUSES = ["done", "no_majority", "declined", "error"];
export const RETRYABLE = ["no_majority", "declined", "error"];
// Records that are not a result yet: a send about to be made (no hash yet), and a sent transaction.
export const SENDING = "sending";
export const PENDING = "pending";
export const DRY_CONTRACT = "0x0000000000000000000000000000000000000000";

// Production contracts that are no longer in web/config.js. Add the old address here whenever a
// redeploy replaces the one in web/config.js. 0x22B2... is the first generation s1 contract (from
// before the rename), which contracts/outvoted.py at 0x2205BC06d596256Bc5A70DdFa886eda173F405d5
// replaced on 10 November 2026; 0xcB36Aa5119f179D47A2028606082be0471d2A657 (typed claims must be
// English) replaced 0x2205... the same day, and 0x593870c8286067f4bcBd18bD01A523F08A9468a0 (the
// leader judges from the same post and author handle as the validators, finding F3) replaced
// 0xcB36... on 10 November 2026, again as generation s1. 0x593870c8... was in turn replaced on
// 10 November 2026 by 0x27014E51b1A7bE7BC00E99e4896Ee586BEAaEedc (a claim must not copy the post or
// describe the post itself, findings F4 and F5), deployed as generation s2. 0x27014E51... was
// replaced on 11 November 2026 by 0x1A330297EC96B6C836D3326bB098eFd9A9E6b4d3 (the security audit's
// fixes), deployed as generation s3.
const EARLIER_PRODUCTION = ["0xC5d807ee4dbdA3678EB1a1082203550Fc1449262", "0x3a0c031576e329443eeE17885Bd61C74364b633f",
  "0x22B26a5563D79cd7eC6FdC6bE7bf4030B6873fbf", "0x2205BC06d596256Bc5A70DdFa886eda173F405d5",
  "0xcB36Aa5119f179D47A2028606082be0471d2A657", "0x593870c8286067f4bcBd18bD01A523F08A9468a0",
  "0x27014E51b1A7bE7BC00E99e4896Ee586BEAaEedc"];
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ID_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
// Outcomes the panel agrees on inside consensus and then raises as a UserError (BN-09). A benchmark
// row is an English claim, so not_english (a typed claim the panel found not written in English) is
// a refusal like the other two, and the score report names it.
const DECLINE_CODES = new Set(["not_checkable", "forecast", "not_english"]);
// The benchmark runs on a Studio only (liveChain refuses any other network), so the Studio's
// numbering applies, and there a timeout status is where a transaction stays (web/shared/status.js).
const STATUS_NAMES = STUDIO_STATUS_NAMES;
const DECIDED = new Set(["ACCEPTED", "UNDETERMINED", "FINALIZED", "READY_TO_FINALIZE", "CANCELED", "LEADER_TIMEOUT", "VALIDATORS_TIMEOUT"]);
const FAILED = new Set(["CANCELED", "LEADER_TIMEOUT", "VALIDATORS_TIMEOUT"]);
const NO_MAJORITY_RESULTS = new Set(["NO_MAJORITY", "MAJORITY_DISAGREE"]);
const RESULT_KINDS = ["return", "rollback", "contract_error", "error", "none", "no_leaders"];

const USAGE = `Usage:
  node scripts/bench.mjs --contract 0xBENCH... [options]   run against a dedicated benchmark contract
  node scripts/bench.mjs --dry-run [options]               mocked results, no network, no writes

Options:
  --claims FILE     benchmark rows (default ../bench/claims.json, else ../bench/claims.sample.json)
  --out FILE        JSONL results, resumed on the next run (default ../bench/results/<contract>.jsonl,
                    or ../bench/results/dry-run.jsonl); one file per contract
  --limit N         send at most N new transactions in this run
  --only IDS        comma-separated row ids
  --retry LIST      send again rows whose latest result is one of: no_majority, declined, error
  --network NAME    a Studio network from genlayer-js/chains (default studionet)
  --interval S      seconds between status polls (default 5, at least 2)
  --timeout MIN     minutes to wait for one transaction before stopping, and to hold back new sends
                    after an interrupted one (default 20)
  --pause S         seconds between transactions (default 5)
  --seed N          dry run only: seed for the mocked results (default 1)

Environment: BENCH_KEY=0x<64 hex> signs with a fixed throwaway key; without it each run uses a new one.
Never use the deployer key.
Exit codes: 0 finished, 1 error, 2 stopped while a transaction may be pending (run again later), 130 interrupted.`;

// ---------------------------------------------------------------- dataset

export const normClaim = (s) => String(s).normalize("NFC").replace(/\s+/g, " ").trim();
// Detects any edit to a row's claim text between runs.
export const claimSha = (s) => createHash("sha256").update(normClaim(s)).digest("hex").slice(0, 16);

// What the contract hashes into a typed claim's key, _norm_claim(_typed(claim)) in contracts/outvoted.py
// (shared/claim.js): links and invisible characters dropped, spaces collapsed, cut at 400 characters, case
// folded, the punctuation at the end ( . ! ? ; : , and an ellipsis) dropped. Two rows with the same key
// would get one check between them (BN-08), so a dataset must not have both.
export const contractClaimKey = (s) => contractNorm(s);

function isHttpsUrl(u) {
  if (/\s/.test(u)) return false;
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
}

function isRealPastDate(d, today) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d && d <= today;
}

// The same rules as bench/claims.schema.json, plus the ones a schema cannot express.
export function validateDataset(data, today = new Date().toISOString().slice(0, 10)) {
  const errors = [];
  const warnings = [];
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { rows: [], errors: ["the file must be an object with a rows array"], warnings };
  }
  for (const k of Object.keys(data)) if (k !== "rows" && k !== "$schema") errors.push(`unknown top-level field "${k}"`);
  if (!Array.isArray(data.rows) || data.rows.length === 0) {
    errors.push("rows must be a non-empty array");
    return { rows: [], errors, warnings };
  }
  const ids = new Map();
  const claims = new Map();
  data.rows.forEach((row, i) => {
    const at = `row ${i + 1}${row && typeof row.id === "string" ? ` (${row.id})` : ""}`;
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      errors.push(`${at}: not an object`);
      return;
    }
    for (const f of REQUIRED_FIELDS) if (typeof row[f] !== "string" || row[f] === "") errors.push(`${at}: missing ${f}`);
    for (const k of Object.keys(row)) {
      if (!REQUIRED_FIELDS.includes(k) && !OPTIONAL_FIELDS.includes(k)) errors.push(`${at}: unknown field "${k}"`);
    }
    const { id, lang, claim, label, rating, checker, url, date, topic, note } = row;
    if (typeof id === "string" && id) {
      if (!ID_RE.test(id) || id.length > 40) errors.push(`${at}: id must be lowercase letters, digits and dashes (for example en-001)`);
      if (ids.has(id)) errors.push(`${at}: duplicate id (also row ${ids.get(id)})`);
      else ids.set(id, i + 1);
    }
    if (lang !== undefined && !LANGS.includes(lang)) errors.push(`${at}: lang must be "en" (the benchmark is English only)`);
    if (typeof claim === "string" && claim) {
      // Counted as the contract counts it: spaces collapsed, then Python characters (code points).
      const chars = [...claim.split(/\s+/).filter(Boolean).join(" ")].length;
      if (chars < 12 || claim.length > 400) errors.push(`${at}: claim must be 12 to 400 characters`);
      if (/[\r\n]/.test(claim) || claim !== claim.trim()) errors.push(`${at}: claim must be one line without leading or trailing spaces`);
      const key = contractClaimKey(claim);
      if (claims.has(key)) {
        errors.push(`${at}: same claim as row ${claims.get(key)} for the contract (case, spacing, links and the punctuation at the end do not count), so both would get one check`);
      } else claims.set(key, i + 1);
    }
    if (label !== undefined && !LABELS.includes(label)) errors.push(`${at}: label must be one of ${LABELS.join(", ")}`);
    if (typeof rating === "string" && rating.length > 80) errors.push(`${at}: rating must be the checker's rating word or short phrase (at most 80 characters)`);
    if (typeof checker === "string" && checker && (checker.length < 2 || checker.length > 80)) errors.push(`${at}: checker must be 2 to 80 characters`);
    if (typeof url === "string" && url && (!isHttpsUrl(url) || url.length > 500)) errors.push(`${at}: url must be an https link`);
    if (typeof date === "string" && date && !isRealPastDate(date, today)) errors.push(`${at}: date must be a real YYYY-MM-DD date, not in the future`);
    if (topic !== undefined && (typeof topic !== "string" || topic.length > 40)) errors.push(`${at}: topic must be a short string`);
    if (note !== undefined && (typeof note !== "string" || note.length > 300)) errors.push(`${at}: note must be at most 300 characters`);
  });
  return { rows: errors.length ? [] : data.rows, errors, warnings };
}

export function loadDataset(path) {
  let data;
  try {
    data = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, "")); // some Windows editors add a BOM
  } catch (e) {
    return { rows: [], errors: [`could not read ${path}: ${e.message}`], warnings: [] };
  }
  return validateDataset(data);
}

export function defaultClaimsPath() {
  const full = join(BENCH_DIR, "claims.json");
  return existsSync(full) ? full : join(BENCH_DIR, "claims.sample.json");
}

// ---------------------------------------------------------------- results file (JSONL)

export function readResults(path) {
  if (!existsSync(path)) return { records: [], bad: 0 };
  const records = [];
  let bad = 0;
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r && typeof r === "object" && typeof r.id === "string" && typeof r.status === "string") records.push(r);
      else bad++;
    } catch {
      bad++; // for example a line cut short by a crash
    }
  }
  return { records, bad };
}

// The newest record per row id wins (optionally only records for one contract).
export function latestById(records, contract = null) {
  const out = new Map();
  for (const r of records) {
    if (contract && String(r.contract || "").toLowerCase() !== contract.toLowerCase()) continue;
    out.set(r.id, r);
  }
  return out;
}

export function appendRecord(path, rec) {
  // Start on a fresh line if an earlier run died halfway through writing one.
  let prefix = "";
  const size = existsSync(path) ? statSync(path).size : 0;
  if (size > 0) {
    const last = Buffer.alloc(1);
    const fd = openSync(path, "r");
    try {
      readSync(fd, last, 0, 1, size - 1);
    } finally {
      closeSync(fd);
    }
    if (last[0] !== 0x0a) prefix = "\n";
  }
  appendFileSync(path, `${prefix}${JSON.stringify(rec)}\n`);
}

const unsent = (r) => r.status === SENDING || (r.status === PENDING && !r.tx_hash);

// What this run has to do:
// - pending: sent transactions to finish before anything else;
// - held: sends interrupted less than holdMs ago, before their hash was recorded. A transaction may exist,
//   so nothing new may be sent yet (an interrupted send older than holdMs is sent again);
// - todo: rows to send, in dataset order; stale: rows whose claim text changed since their last run;
// - interrupted: rows in todo whose last send was interrupted; done: rows with a result to keep.
export function planRuns(rows, latest, { only = null, retry = [], nowMs = Date.now(), holdMs = 20 * 60_000 } = {}) {
  const pending = [];
  const held = [];
  for (const r of latest.values()) {
    if (r.status === PENDING && r.tx_hash) pending.push(r);
    else if (unsent(r)) {
      const at = Date.parse(r.submitted_at);
      if (Number.isFinite(at) && nowMs - at < holdMs) held.push(r);
    }
  }
  const pendingIds = new Set(pending.map((r) => r.id));
  const heldIds = new Set(held.map((r) => r.id));
  const todo = [];
  const stale = [];
  const interrupted = [];
  let done = 0;
  for (const row of rows) {
    if (only && !only.includes(row.id)) continue;
    if (pendingIds.has(row.id)) continue;
    const last = latest.get(row.id);
    if (!last || unsent(last)) {
      if (last && !heldIds.has(row.id)) interrupted.push(row.id);
      todo.push(row);
    } else if (last.claim_sha && last.claim_sha !== claimSha(row.claim)) {
      stale.push(row.id); // the claim text changed since it was run
      todo.push(row);
    } else if (retry.includes(last.status)) todo.push(row);
    else done++;
  }
  return { pending, held, todo, stale, interrupted, done };
}

// ---------------------------------------------------------------- transactions

export function statusName(s) {
  if (typeof s === "number" || /^\d+$/.test(String(s ?? ""))) return STATUS_NAMES[Number(s)] || String(s);
  return String(s ?? "").toUpperCase();
}

export const isDecided = (tx) => !!tx && DECIDED.has(statusName(tx.status ?? tx.status_name ?? tx.statusName));

function readULeb128(bytes, at) {
  let res = 0n;
  let shift = 0n;
  for (;;) {
    if (at.i >= bytes.length) throw new Error("calldata ends early");
    const b = bytes[at.i++];
    res += BigInt(b & 127) << shift;
    shift += 7n;
    if (b < 128) return res;
  }
}

function decodeValue(bytes, at) {
  const cur = readULeb128(bytes, at);
  if (cur === 0n) return null;
  if (cur === 8n) return false; // 1 << 3
  if (cur === 16n) return true; // 2 << 3
  if (cur === 24n) {
    const a = bytes.subarray(at.i, at.i + 20);
    at.i += 20;
    return `0x${Buffer.from(a).toString("hex")}`;
  }
  const type = Number(cur & 7n);
  const rest = cur >> 3n;
  const take = (n) => {
    const s = bytes.subarray(at.i, at.i + Number(n));
    at.i += Number(n);
    return s;
  };
  switch (type) {
    case 1: return rest;
    case 2: return -1n - rest;
    case 3: return `0x${Buffer.from(take(rest)).toString("hex")}`;
    case 4: return Buffer.from(take(rest)).toString("utf8");
    case 5: {
      const arr = [];
      for (let n = rest; n > 0n; n--) arr.push(decodeValue(bytes, at));
      return arr;
    }
    case 6: {
      const obj = {};
      for (let n = rest; n > 0n; n--) {
        const key = Buffer.from(take(readULeb128(bytes, at))).toString("utf8");
        obj[key] = decodeValue(bytes, at);
      }
      return obj;
    }
    default:
      throw new Error(`unknown calldata type ${type}`);
  }
}

// GenLayer calldata (the encoding of arguments and return values). Integers come back as BigInt.
export function decodeCalldata(bytes) {
  return decodeValue(bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes), { i: 0 });
}

function encodeULeb128(n) {
  const out = [];
  let v = BigInt(n);
  do {
    let b = Number(v & 127n);
    v >>= 7n;
    if (v > 0n) b |= 128;
    out.push(b);
  } while (v > 0n);
  return out;
}

// A leader result as Studio stores it: one result-kind byte, then calldata (return) or text (errors).
export function encodeResult(kind, value) {
  if (kind === "return") return Buffer.from([0, ...encodeULeb128((BigInt(value) << 3n) | 1n)]).toString("base64");
  const code = RESULT_KINDS.indexOf(kind);
  return Buffer.concat([Buffer.from([code < 0 ? 3 : code]), Buffer.from(String(value ?? ""), "utf8")]).toString("base64");
}

// The final leader's result: { kind: "return", value } or { kind: "rollback" | ..., message }.
export function leaderResult(tx) {
  const lr = tx?.consensus_data?.leader_receipt;
  const list = Array.isArray(lr) ? lr : lr ? [lr] : [];
  const leader = list.find((r) => r?.mode === "leader") || list[0];
  let raw = leader?.result;
  if (raw && typeof raw === "object") raw = raw.raw ?? null; // genlayer-js decoded form
  if (typeof raw !== "string" || !raw) return null;
  const bytes = /^0x[0-9a-fA-F]*$/.test(raw) ? Buffer.from(raw.slice(2), "hex") : Buffer.from(raw, "base64");
  if (!bytes.length) return null;
  const kind = RESULT_KINDS[bytes[0]] || "unknown";
  const body = bytes.subarray(1);
  if (kind === "return") {
    try {
      return { kind, value: decodeCalldata(body) };
    } catch (e) {
      return { kind: "unknown", message: `undecodable result: ${e.message}` };
    }
  }
  return { kind, message: body.toString("utf8") };
}

export function roundsOf(tx) {
  const list = tx?.consensus_history?.consensus_results;
  if (Array.isArray(list) && list.length) return list.length;
  const n = Number(tx?.num_of_rounds);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export const rotationsOf = (tx) => (Number.isFinite(Number(tx?.rotation_count)) ? Number(tx.rotation_count) : null);

// Studio writes microseconds (2026-11-09T13:31:29.402880+00:00); Date.parse takes at most milliseconds.
const parseTime = (s) => Date.parse(String(s || "").replace(/(\.\d{3})\d+/, "$1"));

// Seconds from the transaction's creation to its acceptance, from the chain's own timestamps.
export function chainSeconds(tx) {
  const created = parseTime(tx?.created_at);
  const accepted = Number(tx?.timestamp_awaiting_finalization);
  if (!Number.isFinite(created) || !(accepted > 0)) return null;
  const s = accepted - created / 1000;
  return s >= 0 && s < 86400 ? Math.round(s * 10) / 10 : null;
}

// What a decided check_claim transaction means for the benchmark.
export function outcomeFromTx(tx) {
  const txStatus = statusName(tx?.status ?? tx?.status_name ?? tx?.statusName);
  const base = { tx_status: txStatus, tx_result: tx?.result_name ?? null, rounds: roundsOf(tx), rotations: rotationsOf(tx) };
  if (FAILED.has(txStatus)) return { ...base, status: "error", error: txStatus.toLowerCase() };
  // An undetermined round can still carry the rejected leader's answer, so check this first.
  if (txStatus === "UNDETERMINED" || NO_MAJORITY_RESULTS.has(tx?.result_name)) return { ...base, status: "no_majority" };
  const r = leaderResult(tx);
  if (!r) return { ...base, status: "error", error: "no_result" };
  if (r.kind === "return") {
    const id = typeof r.value === "bigint" ? Number(r.value) : NaN;
    if (!Number.isSafeInteger(id) || id <= 0) return { ...base, status: "error", error: "bad_result", message: "the contract did not return a check id" };
    return { ...base, status: "done", check_id: id };
  }
  if (r.kind === "rollback") {
    const m = /^([a-z_]+):\s*([\s\S]*)$/.exec(r.message || "");
    const code = m ? m[1] : "rollback";
    return { ...base, status: DECLINE_CODES.has(code) ? "declined" : "error", error: code, message: (m ? m[2] : r.message || "").slice(0, 300) };
  }
  return { ...base, status: "error", error: r.kind, message: (r.message || "").slice(0, 300) };
}

const iso = (ms) => new Date(ms).toISOString();

// The final record for a transaction. `tx` is the decided transaction, or null when it was never found.
// `watched` is false for a transaction picked up from an earlier run: its wall-clock time would include
// the gap between the runs, so it gets a duration only from the chain's own timestamps.
export function finalRecord(p, tx, outcome, check, decidedAtMs, { watched = true } = {}) {
  const rec = {
    v: 1, id: p.id, expected: p.expected, claim_sha: p.claim_sha, contract: p.contract,
    network: p.network, mode: p.mode, status: outcome.status, tx_hash: p.tx_hash, tx_status: outcome.tx_status ?? null,
    check_id: outcome.check_id ?? null, label: null, confidence: null, evidence_count: null,
    rounds: outcome.rounds ?? null, rotations: outcome.rotations ?? null, duration_s: null, duration_from: null, reused: false,
    error: outcome.error ?? null, message: outcome.message ?? null, submitted_at: p.submitted_at, decided_at: iso(decidedAtMs),
  };
  if (check) {
    if (LABELS.includes(check.verdict)) rec.label = check.verdict;
    else Object.assign(rec, { status: "error", error: "bad_check", message: `unexpected verdict ${String(check.verdict).slice(0, 40)}` });
    rec.confidence = typeof check.confidence === "string" ? check.confidence : null;
    rec.evidence_count = Number.isFinite(Number(check.evidence_count)) ? Number(check.evidence_count) : null;
    // check_claim answers a claim it checked recently from the stored check, without a new panel (BN-08).
    // Both times come from the chain when the transaction is known, so the local clock does not matter.
    const created = parseTime(check.created_at);
    const txCreated = parseTime(tx?.created_at);
    const sent = Number.isFinite(txCreated) ? txCreated : Date.parse(p.submitted_at);
    rec.reused = Number.isFinite(created) && Number.isFinite(sent) && created < sent - 60_000;
  }
  if (tx) {
    const chainS = chainSeconds(tx);
    if (chainS != null) Object.assign(rec, { duration_s: chainS, duration_from: "chain" });
    else if (watched && Number.isFinite(Date.parse(p.submitted_at))) {
      Object.assign(rec, { duration_s: Math.round((decidedAtMs - Date.parse(p.submitted_at)) / 100) / 10, duration_from: "wall" });
    }
  }
  return rec;
}

export function describe(rec) {
  const tx = rec.tx_hash ? `tx ${String(rec.tx_hash).slice(0, 14)}...` : "";
  const runs = [
    rec.evidence_count != null ? `${rec.evidence_count} evidence` : null,
    rec.rounds != null ? `${rec.rounds} round${rec.rounds === 1 ? "" : "s"}` : null,
    rec.rotations ? `${rec.rotations} rotation${rec.rotations === 1 ? "" : "s"}` : null,
    rec.duration_s != null ? `${rec.duration_s} s` : null,
    rec.reused ? "reused an earlier check" : null,
  ].filter(Boolean).join(", ");
  let what;
  if (rec.status === "done") what = `panel ${rec.label} (${rec.confidence || "?"}) ${rec.label === rec.expected ? "match" : "differs"}`;
  else if (rec.status === "no_majority") what = "no majority";
  else what = `${rec.status}: ${rec.error || "?"}`;
  return `${rec.id.padEnd(8)} expected ${String(rec.expected).padEnd(12)} ${what}${runs ? `  ${runs}` : ""}  ${tx}`;
}

// ---------------------------------------------------------------- chains
//
// A chain is { address, fixedKey, now(), sleep(ms), stats(), submit(claim, p), getStatus(hash, p),
// getTx(hash, p), getCheck(id) }. getStatus is optional (a cheap poll); getTx returns the raw
// eth_getTransactionByHash result, and both return null for a hash the chain does not know.

const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function rpcCall(url, method, params, { tries = 3, notFoundIsNull = false } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    if (i > 0) await realSleep(1500 * i);
    let body;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        signal: AbortSignal.timeout(30_000),
      });
      body = JSON.parse(await res.text()); // Studio sometimes answers with an HTML error page
    } catch (e) {
      last = e;
      continue;
    }
    if (body?.error) {
      const { code, message = "" } = body.error;
      // Studio answers an unknown transaction hash with -32001 "... not found" (as web/worker/chain.js).
      if (notFoundIsNull && code === -32001 && /not found/i.test(message)) return null;
      last = Object.assign(new Error(`${method}: ${String(message || JSON.stringify(body.error)).slice(0, 200)}`), { code });
      if (code === -32601) break; // method not found: asking again will not help
      continue;
    }
    return body?.result ?? null;
  }
  throw last;
}

// The real chain, through genlayer-js (loaded only here, so --dry-run never touches it).
export async function liveChain({ contract, network }) {
  const { createClient, createAccount, generatePrivateKey } = await import("genlayer-js");
  const chains = await import("genlayer-js/chains");
  const chain = chains[network];
  if (!chain?.isStudio) {
    const names = Object.keys(chains).filter((k) => chains[k]?.isStudio).join(", ");
    throw new Error(`--network must be a Studio network (${names}); got "${network}"`);
  }
  const key = process.env.BENCH_KEY;
  if (key && !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("BENCH_KEY must be 0x followed by 64 hex characters");
  const account = createAccount(key || generatePrivateKey());
  const client = createClient({ chain, account });
  const rpc = chain.rpcUrls.default.http[0];
  return {
    address: account.address,
    fixedKey: !!key,
    now: Date.now,
    sleep: realSleep,
    stats: () => client.readContract({ address: contract, functionName: "stats", args: [] }),
    // Returns once the transaction is registered (genlayer-js waits for the consensus contract's event).
    submit: (claim) => client.writeContract({ address: contract, functionName: "check_claim", args: [claim, [], false], value: 0n }),
    async getStatus(hash) {
      const r = await rpcCall(rpc, "gen_getTransactionStatus", [hash], { notFoundIsNull: true });
      const s = r && typeof r === "object" ? (r.status ?? r.status_name ?? r.name) : r;
      return s === null || s === undefined || s === "" ? null : statusName(s);
    },
    getTx: (hash) => rpcCall(rpc, "eth_getTransactionByHash", [hash], { notFoundIsNull: true }),
    getCheck: (id) => client.readContract({ address: contract, functionName: "get_check", args: [id] }),
  };
}

// A fake chain for --dry-run: deterministic per seed, built in the same shapes Studio returns
// (raw eth_getTransactionByHash results and Check dicts), so the parsing code runs for real.
// Time is virtual: sleep() moves the clock instead of waiting. startMs must not be earlier than the
// times already in the results file, so a resumed transaction is never "sent in the future".
// A row's mocked fate depends only on the seed, the row, its claim and how many times it was sent before
// (`priorSends`: row id to the number of earlier sends in the results file), so a seed reproduces a run.
export function dryRunChain({ seed = 1, startMs = Date.now(), priorSends = new Map() } = {}) {
  let clock = startMs;
  let counter = 0;
  let nextId = 900001;
  const sentAt = new Map();
  const fateKey = new Map();
  const sends = new Map(priorSends);
  const checks = new Map();
  const idOf = new Map();
  const bytes = (s) => createHash("sha256").update(s).digest();
  const WORDS = { TRUE: "True", FALSE: "False", MISLEADING: "Misleading", UNVERIFIABLE: "Unverifiable" };
  return {
    address: "0x00000000000000000000000000000000000000d1",
    fixedKey: true,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    stats: async () => ({ first_id: 900001, checks: checks.size }),
    async submit(claim, p) {
      const hash = `0x${bytes(`dry|${seed}|${p.id}|${p.claim_sha}|${counter++}|${clock}`).toString("hex")}`;
      sentAt.set(hash, clock);
      const n = (sends.get(p.id) || 0) + 1;
      sends.set(p.id, n);
      fateKey.set(hash, `${seed}|${p.id}|${p.claim_sha}|${n}`);
      return hash;
    },
    async getStatus(hash, p) {
      const tx = await this.getTx(hash, p);
      return tx ? statusName(tx.status) : null;
    },
    async getTx(hash, p) {
      const b = bytes(`fate|${fateKey.get(hash) ?? `${seed}|${hash}`}`); // a resumed hash: from the hash
      if (!sentAt.has(hash)) sentAt.set(hash, Math.min(clock, Date.parse(p.submitted_at) || clock)); // resumed
      const t0 = sentAt.get(hash);
      const rounds = b[0] < 191 ? 1 : b[0] < 237 ? 2 : 3;
      const ms = Math.round((45 + (b[1] / 255) * 200 + (rounds - 1) * 60) * 1000);
      const created_at = iso(t0);
      if (clock < t0 + ms) return { hash, status: clock - t0 < 15_000 ? "PENDING" : "COMMITTING", created_at };
      const undetermined = b[2] < 15; // about 6%
      const declined = !undetermined && b[2] < 23; // about 3%
      const history = Array.from({ length: rounds }, (_, i) => ({
        consensus_round: i < rounds - 1 ? "Leader Rotation" : undetermined ? "Undetermined" : "Accepted",
      }));
      let result;
      if (declined) result = encodeResult("rollback", "not_checkable: nothing checkable here: it reads as opinion, a joke or a question");
      else if (undetermined) result = encodeResult("return", 1); // the rejected leader's proposal stays in the receipt
      else {
        if (!idOf.has(hash)) {
          const evidence = b[5] % 12;
          const u = b[3] / 256;
          const others = LABELS.filter((l) => l !== p.expected);
          let label = u < 0.62 ? p.expected : u < 0.8 ? "UNVERIFIABLE" : others[b[4] % others.length];
          if (!LABELS.includes(label)) label = "UNVERIFIABLE";
          if (evidence === 0) label = "UNVERIFIABLE"; // no evidence, no definite label (BN-04)
          const id = nextId++;
          idOf.set(hash, id);
          checks.set(id, {
            id, post_id: "", post_url: "", author: "", lang: "en", claim: "(dry run)", query: "(dry run)",
            verdict: label, confidence: ["high", "medium", "low"][b[6] % 3], summary: `${WORDS[label]}: dry run`,
            reasoning: "Dry run: mocked result.", sources: [], evidence_count: evidence,
            flags: { has_media: false, truncated: false }, prev_id: 0, requested_by: "0x00000000000000000000000000000000000000d1",
            created_at: iso(t0 + ms - 5000), extra: {},
          });
        }
        result = encodeResult("return", idOf.get(hash));
      }
      return {
        hash, status: undetermined ? "UNDETERMINED" : "ACCEPTED", result_name: undetermined ? "NO_MAJORITY" : "MAJORITY_AGREE",
        created_at, timestamp_awaiting_finalization: undetermined ? null : Math.round((t0 + ms) / 1000),
        rotation_count: rounds - 1, num_of_rounds: String(rounds),
        consensus_history: { consensus_results: history },
        consensus_data: { leader_receipt: [{ mode: "leader", execution_result: "SUCCESS", result }] },
      };
    },
    async getCheck(id) {
      if (!checks.has(id)) throw new Error("no_such_check: there is no check with that id");
      return checks.get(id);
    },
  };
}

// ---------------------------------------------------------------- runner

const TIMEOUT = Symbol("timeout");
const UNREACHABLE = Symbol("unreachable");
const NOT_FOUND = Symbol("not_found");

// Polls until the transaction is decided. Uses the cheap status call when the chain has one and reads
// the whole transaction once it is decided (falls back to whole reads if the status call is missing).
async function waitDecided(chain, p, { intervalMs, timeoutMs, log }) {
  const deadline = chain.now() + timeoutMs;
  let useStatus = typeof chain.getStatus === "function" && !chain.noStatusCall;
  let failures = 0;
  let shown = null;
  let found = false;
  for (;;) {
    let status = null;
    let tx = null;
    try {
      if (useStatus) status = await chain.getStatus(p.tx_hash, p);
      else {
        tx = await chain.getTx(p.tx_hash, p);
        status = tx ? statusName(tx.status ?? tx.status_name ?? tx.statusName) : null;
      }
      if (status && DECIDED.has(status) && !tx) tx = await chain.getTx(p.tx_hash, p);
      failures = 0;
    } catch (e) {
      if (useStatus && e?.code === -32601) {
        // This Studio has no gen_getTransactionStatus: read whole transactions from now on.
        useStatus = false;
        chain.noStatusCall = true;
        continue;
      }
      if (++failures >= 6) {
        log(`  ${p.id}: could not read the transaction (${String(e?.message || e).slice(0, 200)})`);
        return UNREACHABLE;
      }
    }
    if (status) found = true;
    if (isDecided(tx)) return tx;
    if (status && status !== shown) {
      log(`  ${p.id}: ${status.toLowerCase()}`);
      shown = status;
    }
    if (chain.now() >= deadline) {
      // A hash the chain has never known, long after it was sent, is not pending: Studio registers a
      // transaction before writeContract returns its hash. Ask for the whole transaction to be sure.
      if (!found && chain.now() - Date.parse(p.submitted_at) >= timeoutMs) {
        let again = null;
        try {
          again = await chain.getTx(p.tx_hash, p);
        } catch {
          return TIMEOUT;
        }
        if (!again) return NOT_FOUND;
        if (isDecided(again)) return again;
      }
      return TIMEOUT;
    }
    await chain.sleep(intervalMs);
  }
}

async function readCheck(chain, id) {
  for (let i = 0; i < 3; i++) {
    try {
      const c = await chain.getCheck(id);
      if (c && typeof c === "object") return c instanceof Map ? Object.fromEntries(c) : c;
    } catch {
      /* retried below */
    }
    await chain.sleep(3000 * (i + 1));
  }
  return null;
}

// Runs the plan. Returns an exit code: 0 finished, 1 error, 2 stopped while a transaction may be pending,
// 130 stopped on request (guard.stop set while a send was in flight).
export async function runBench(o) {
  const { rows, chain, contract, network, mode, out, log = console.log, guard = { busy: false, stop: false } } = o;
  const { only = null, retry = [], limit = Infinity, intervalMs = 5000, timeoutMs = 20 * 60_000, pauseMs = 5000 } = o;
  const { records, bad } = readResults(out);
  if (bad) log(`note: ignored ${bad} unreadable line(s) in ${out}`);
  // One results file per contract and mode: a dry run must never "finish" a real pending transaction, and
  // another contract's pending transaction must not be invisible to this run.
  const mixed = records.find((r) => (r.mode || "live") !== mode);
  if (mixed) {
    log(`${out} already holds ${mixed.mode || "live"} results; use another --out file for a ${mode} run.`);
    return 1;
  }
  const other = records.find((r) => String(r.contract || "").toLowerCase() !== contract.toLowerCase());
  if (other) {
    log(`${out} holds results for contract ${other.contract || "(none)"}; use another --out file for ${contract}.`);
    return 1;
  }
  const plan = planRuns(rows, latestById(records), { only, retry, nowMs: chain.now(), holdMs: timeoutMs });
  const elsewhere = plan.pending.find((p) => p.network && p.network !== network);
  if (elsewhere) {
    log(`${elsewhere.id}: its pending transaction ${elsewhere.tx_hash} was sent on ${elsewhere.network}; run with --network ${elsewhere.network}.`);
    return 1;
  }
  if (plan.stale.length) log(`note: the claim text changed for ${plan.stale.join(", ")}; these rows run again`);
  if (plan.interrupted.length) {
    log(`note: the last send of ${plan.interrupted.join(", ")} was interrupted more than ${Math.round(timeoutMs / 60_000)} min ago; sending again`);
  }
  const toSend = plan.held.length ? 0 : Math.min(plan.todo.length, limit);
  log(`plan: ${plan.pending.length} pending to finish, ${toSend} to send${plan.todo.length > toSend ? ` (of ${plan.todo.length}${plan.held.length ? ", on hold" : ", --limit"})` : ""}, ${plan.done} already done`);
  if (!plan.pending.length && !plan.held.length && !toSend) {
    log("nothing to send.");
    return 0;
  }

  const settle = async (p, watched = true) => {
    const tx = await waitDecided(chain, p, { intervalMs, timeoutMs, log });
    if (tx === TIMEOUT) {
      log(`${p.id}: ${p.tx_hash} is still pending after ${Math.round(timeoutMs / 60_000)} min. Stopping so that no second ` +
        "transaction is sent; run the same command later to pick it up.");
      return 2;
    }
    if (tx === UNREACHABLE) {
      // The transaction may still be pending: exit 2, like a timeout.
      log(`${p.id}: stopping; run the same command later to pick up ${p.tx_hash}.`);
      return 2;
    }
    let rec;
    if (tx === NOT_FOUND) {
      rec = finalRecord(p, null, { status: "error", error: "tx_not_found", message: "the chain does not know this transaction" }, null, chain.now());
    } else {
      const outcome = outcomeFromTx(tx);
      let check = null;
      if (outcome.status === "done") {
        check = await readCheck(chain, outcome.check_id);
        if (!check) {
          log(`${p.id}: could not read check ${outcome.check_id}; stopping, the next run reads it again.`);
          return 1;
        }
      }
      rec = finalRecord(p, tx, outcome, check, chain.now(), { watched });
    }
    appendRecord(out, rec);
    log(describe(rec));
    return 0;
  };

  for (const p of plan.pending) {
    log(`${p.id}: picking up pending transaction ${p.tx_hash}`);
    const code = await settle(p, false);
    if (code) return code;
  }
  if (plan.held.length) {
    const h = plan.held[0];
    const until = iso(Date.parse(h.submitted_at) + timeoutMs);
    log(`${h.id}: a send at ${h.submitted_at} was interrupted before its transaction hash was recorded, so a transaction ` +
      `may still be running. To keep at most one pending, nothing is sent before ${until}; run the same command then.`);
    return 2;
  }
  let sent = 0;
  for (const row of plan.todo) {
    if (sent >= limit) break;
    if (sent > 0 && pauseMs > 0) await chain.sleep(pauseMs);
    const p = {
      v: 1, id: row.id, expected: row.label, claim_sha: claimSha(row.claim), contract, network, mode,
      status: SENDING, tx_hash: null, submitted_at: iso(chain.now()),
    };
    appendRecord(out, p); // if the send is interrupted, this marker holds back the next send
    guard.busy = true;
    try {
      p.tx_hash = await chain.submit(row.claim, p);
    } catch (e) {
      log(`${row.id}: sending failed (${String(e?.message || e).slice(0, 300)}). Stopping. The transaction may have been ` +
        `created anyway, so the next run sends nothing before ${iso(Date.parse(p.submitted_at) + timeoutMs)}.`);
      return 1;
    } finally {
      guard.busy = false;
    }
    p.status = PENDING;
    appendRecord(out, p); // written before waiting, so a crash leaves a pending record to resume
    sent++;
    log(`[${sent}/${toSend}] ${row.id} sent ${p.tx_hash}`);
    if (guard.stop) {
      log("stopped: the pending transaction is recorded and the next run picks it up.");
      return 130;
    }
    const code = await settle(p);
    if (code) return code;
  }
  log(`finished: sent ${sent} transaction(s). Results: ${out}`);
  return 0;
}

// ---------------------------------------------------------------- command line

// Every contract address in web/config.js (fails if the file cannot be read).
export async function productionAddresses(configPath = join(WEB_DIR, "config.js")) {
  const mod = await import(`${pathToFileURL(configPath).href}?t=${Date.now()}`);
  const found = new Set();
  const walk = (v, depth) => {
    if (typeof v === "string" && ADDRESS_RE.test(v)) found.add(v.toLowerCase());
    else if (depth < 3 && v && typeof v === "object") Object.values(v).forEach((x) => walk(x, depth + 1));
  };
  walk({ ...mod }, 0);
  return found;
}

// Dry run: start the virtual clock after every time already recorded in the results file, and count the
// earlier sends of each row (so a retried row gets a new mocked fate).
function dryRunState(out) {
  let t = Date.now();
  const priorSends = new Map();
  for (const r of readResults(out).records) {
    const x = Date.parse(r.decided_at || r.submitted_at);
    if (Number.isFinite(x) && x + 1000 > t) t = x + 1000;
    if (r.status === SENDING) priorSends.set(r.id, (priorSends.get(r.id) || 0) + 1);
  }
  return { startMs: t, priorSends };
}

function intOption(v, name, min, fallback, whole = false) {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min) throw new Error(`${name} must be a number of at least ${min}`);
  if (whole && !Number.isInteger(n)) throw new Error(`${name} must be a whole number`);
  return n;
}

export async function main(argv) {
  let args;
  try {
    args = parseArgs({
      args: argv,
      options: {
        contract: { type: "string" }, claims: { type: "string" }, out: { type: "string" }, limit: { type: "string" },
        only: { type: "string" }, retry: { type: "string" }, network: { type: "string" },
        interval: { type: "string" }, timeout: { type: "string" }, pause: { type: "string" }, seed: { type: "string" },
        "dry-run": { type: "boolean" }, help: { type: "boolean", short: "h" },
      },
    }).values;
  } catch (e) {
    console.error(`bench: ${e.message}\n\n${USAGE}`);
    return 1;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  const dry = !!args["dry-run"];
  const fail = (msg) => {
    console.error(`bench: ${msg}`);
    return 1;
  };

  let contract = (args.contract || "").trim();
  if (contract && !ADDRESS_RE.test(contract)) return fail("--contract must be a 0x address with 40 hex characters");
  if (!contract && !dry) return fail("--contract is required: the address of a dedicated benchmark contract (see bench/README.md)");
  let production;
  try {
    production = await productionAddresses();
  } catch (e) {
    if (!dry) return fail(`could not read web/config.js (${e.message}); refusing to run without knowing the production address`);
    production = new Set();
  }
  for (const a of EARLIER_PRODUCTION) production.add(a.toLowerCase());
  if (contract && production.has(contract.toLowerCase())) {
    return fail(`refusing to run against ${contract}: it is a production contract (web/config.js). ` +
      "Deploy a separate benchmark contract and pass its address.");
  }
  if (!contract) contract = DRY_CONTRACT;
  else if (!dry && /^0x0{40}$/.test(contract)) return fail("--contract cannot be the zero address");

  const claimsPath = resolve(args.claims || defaultClaimsPath());
  const { rows, errors, warnings } = loadDataset(claimsPath);
  for (const w of warnings) console.warn(`warning: ${w}`);
  if (errors.length) return fail(`${claimsPath} has ${errors.length} problem(s):\n  ${errors.join("\n  ")}`);

  let limit, intervalMs, timeoutMs, pauseMs, seed;
  try {
    limit = intOption(args.limit, "--limit", 1, Infinity, true);
    intervalMs = intOption(args.interval, "--interval", 2, 5) * 1000;
    timeoutMs = intOption(args.timeout, "--timeout", 1, 20) * 60_000;
    pauseMs = intOption(args.pause, "--pause", 0, 5) * 1000;
    seed = intOption(args.seed, "--seed", 0, 1, true);
  } catch (e) {
    return fail(e.message);
  }
  const list = (v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : null);
  const only = list(args.only);
  const unknown = (only || []).filter((id) => !rows.some((r) => r.id === id));
  if (unknown.length) return fail(`--only: no row with id ${unknown.join(", ")}`);
  const retry = list(args.retry) || [];
  const badRetry = retry.filter((s) => !RETRYABLE.includes(s));
  if (badRetry.length) return fail(`--retry takes ${RETRYABLE.join(", ")}`);
  const network = dry ? "none" : args.network || "studionet";

  const out = resolve(args.out || join(BENCH_DIR, "results", dry ? "dry-run.jsonl" : `${contract.toLowerCase()}.jsonl`));
  mkdirSync(dirname(out), { recursive: true });
  const lock = `${out}.lock`;
  try {
    closeSync(openSync(lock, "wx"));
    writeFileSync(lock, `pid ${process.pid} since ${new Date().toISOString()}\n`);
  } catch {
    return fail(`another run seems to be using ${out} (lock file ${lock}). If no run is active, delete the lock file.`);
  }
  const unlock = () => {
    try {
      unlinkSync(lock);
    } catch {
      /* already gone */
    }
  };
  // Ctrl+C while a send is in flight waits for its hash, so the transaction is recorded; a second one quits.
  const guard = { busy: false, stop: false };
  const onSignal = () => {
    if (guard.busy && !guard.stop) {
      guard.stop = true;
      console.error("\nbench: finishing the send so its transaction is recorded, then stopping. Press Ctrl+C again to quit now.");
      return;
    }
    unlock();
    console.error(guard.busy
      ? `\nbench: stopped during a send. The next run sends nothing for ${timeoutMs / 60_000} min, in case the transaction was created.`
      : "\nbench: stopped. A pending transaction, if any, is recorded and the next run picks it up.");
    process.exit(130);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  try {
    const chain = dry ? dryRunChain({ seed, ...dryRunState(out) }) : await liveChain({ contract, network });
    console.log(`${PRODUCT_NAME} benchmark${dry ? " (DRY RUN: mocked results, no network, no writes)" : ""}`);
    console.log(`  claims:   ${claimsPath} (${rows.length} rows)`);
    console.log(`  contract: ${contract}${dry ? "" : ` on ${network}`}`);
    console.log(`  results:  ${out}`);
    if (!dry) {
      console.log(`  sender:   ${chain.address}${chain.fixedKey ? " (BENCH_KEY)" : " (new throwaway key; set BENCH_KEY to keep one address)"}`);
      let s;
      try {
        s = await chain.stats();
      } catch (e) {
        return fail(`stats() failed on ${contract} (${String(e.message || e).slice(0, 200)}); is it a deployment of contracts/outvoted.py on ${network}?`);
      }
      if (!s || typeof s !== "object" || !("first_id" in s)) return fail(`${contract} did not answer stats() like contracts/outvoted.py`);
      const known = new Set(readResults(out).records.filter((r) => r.check_id != null).map((r) => Number(r.check_id))).size;
      console.log(`  contract has ${s.checks} checks (first id ${s.first_id}); this results file knows ${known}`);
      if (Number(s.checks) > known) console.warn("warning: the contract has checks this file does not know about; make sure nobody else uses it");
    }
    return await runBench({ rows, chain, contract, network, mode: dry ? "dry-run" : "live", out, guard, only, retry, limit, intervalMs, timeoutMs, pauseMs });
  } catch (e) {
    return fail(String(e.message || e));
  } finally {
    unlock();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
}

const invoked = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invoked.toLowerCase() === import.meta.url.toLowerCase()) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
