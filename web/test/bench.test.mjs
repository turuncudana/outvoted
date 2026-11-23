// Tests for the accuracy benchmark harness (BN-16): the dataset rules, the dry run end to end, resuming,
// the one-pending-transaction rule, the safety refusals, transaction decoding on real studionet fixtures,
// and the scoring math on a hand-made JSONL file.
// Nothing here touches the network: the CLI runs use --dry-run (with network access blocked) or fail
// before any client is created, and runBench runs against an in-memory chain.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as bench from "../scripts/bench.mjs";
import * as score from "../scripts/score.mjs";
import { PRODUCT_NAME } from "../shared/copy.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, "..");
const ROOT = resolve(WEB, "..");
const SAMPLE = join(ROOT, "bench", "claims.sample.json");
const SCHEMA = join(ROOT, "bench", "claims.schema.json");
const README = join(ROOT, "bench", "README.md");
const BENCH = join(WEB, "scripts", "bench.mjs");
const SCORE = join(WEB, "scripts", "score.mjs");
const FIXTURES = join(HERE, "fixtures");

const DIR = mkdtempSync(join(tmpdir(), "outvoted-bench-test-"));
after(() => rmSync(DIR, { recursive: true, force: true }));

// Loaded before bench.mjs in the dry-run CLI test: any network use, or loading genlayer-js, fails loudly.
const NO_NETWORK = join(DIR, "no-network.mjs");
writeFileSync(NO_NETWORK, `
import module from "node:module";
import net from "node:net";
import tls from "node:tls";
import http from "node:http";
import https from "node:https";
const boom = (what) => () => { throw new Error("network used in a dry run: " + what); };
globalThis.fetch = boom("fetch");
net.connect = net.createConnection = boom("net.connect");
tls.connect = boom("tls.connect");
http.request = http.get = https.request = https.get = boom("http");
if (typeof module.registerHooks === "function") {
  module.registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith("genlayer-js")) throw new Error("genlayer-js loaded in a dry run");
      return next(specifier, context);
    },
  });
}
`);

const run = (script, args, { noNetwork = false } = {}) =>
  spawnSync(process.execPath, [...(noNetwork ? ["--import", pathToFileURL(NO_NETWORK).href] : []), script, ...args],
    { cwd: WEB, encoding: "utf8", timeout: 60_000, env: { ...process.env, BENCH_KEY: "" } });
const lines = (file) => readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const phase = (r) => (r.status === bench.SENDING || r.status === bench.PENDING ? r.status : "final");
const sample = JSON.parse(readFileSync(SAMPLE, "utf8"));
const N = sample.rows.length;
const fixture = (name) => JSON.parse(readFileSync(join(FIXTURES, name), "utf8")).result;
// Built from code points or pieces, so this file contains none of them itself.
const EM_DASH = new RegExp(String.fromCharCode(0x2014));
const TURKISH_LETTERS = new RegExp(`[${String.fromCharCode(0x11e, 0x11f, 0x130, 0x131, 0x15e, 0x15f)}]`);
const OLD_NAME = new RegExp(`\\b${"Ver"}${"dict"}\\b`); // the old product name; "verdict" as a plain word is fine
const MIN = 60_000;

// ---------------------------------------------------------------- dataset

test("the sample has 10 valid English rows that cover every label", () => {
  const { rows, errors, warnings } = bench.loadDataset(SAMPLE);
  assert.deepEqual(errors, []);
  assert.deepEqual(warnings, []);
  assert.equal(rows.length, 10);
  for (const r of rows) {
    assert.equal(r.lang, "en", r.id);
    assert.match(r.id, /^en-\d{3}$/);
    assert.ok(r.rating && r.checker && r.date, r.id);
  }
  // every label occurs, so the sample exercises the whole confusion matrix
  assert.deepEqual([...new Set(rows.map((r) => r.label))].sort(), [...bench.LABELS].sort());
});

test("the schema and the validator agree on fields, enums and patterns", () => {
  const schema = JSON.parse(readFileSync(SCHEMA, "utf8"));
  const row = schema.$defs.row;
  assert.deepEqual(row.required, bench.REQUIRED_FIELDS);
  assert.deepEqual(Object.keys(row.properties).sort(), [...bench.REQUIRED_FIELDS, ...bench.OPTIONAL_FIELDS].sort());
  assert.deepEqual(row.properties.label.enum, bench.LABELS);
  assert.deepEqual(bench.LANGS, ["en"]);
  assert.deepEqual(row.properties.lang.enum, bench.LANGS);
  assert.equal(row.properties.claim.minLength, 12);
  assert.equal(row.properties.claim.maxLength, 400);
  assert.equal(row.properties.rating.maxLength, 80);
  assert.equal(row.additionalProperties, false);
  for (const r of sample.rows) {
    for (const f of ["id", "claim", "url", "date"]) assert.match(r[f], new RegExp(row.properties[f].pattern), `${r.id} ${f}`);
  }
});

test("the validator rejects rows the contract or the scoring would get wrong", () => {
  const base = { rating: "False", checker: "PolitiFact", url: "https://example.org/a", date: "2021-01-01", label: "FALSE", lang: "en" };
  const { errors } = bench.validateDataset({
    rows: [
      { ...base, id: "en-001", claim: "Too short", url: "http://example.org/a", date: "2099-01-01" },
      { ...base, id: "en-001", claim: "The Golden Gate Bridge is the longest bridge.", label: "WRONG", date: "2021-02-30", extra: 1 },
      { ...base, id: "en-007", lang: "de", claim: "A row left over from an older dataset." },
      { ...base, id: "en-002", claim: "The Eiffel Tower is in Paris, France." },
      { ...base, id: "en-003", claim: "the eiffel tower is in  Paris, France." },
      { ...base, id: "Bad Id", claim: "A claim with a line\nbreak in the middle." },
      { ...base, id: "en-004", claim: "The Eiffel Tower is in Paris, France?!" },
      { ...base, id: "en-005", claim: "A rating that is a whole paragraph.", rating: "x".repeat(81) },
    ],
  });
  const all = errors.join("\n");
  for (const want of [
    "claim must be 12 to 400 characters", "url must be an https link", "date must be a real YYYY-MM-DD date",
    "duplicate id", "label must be one of", 'unknown field "extra"', 'row 3 (en-007): lang must be "en" (the benchmark is English only)',
    "same claim as row 4", "id must be lowercase", "claim must be one line",
    "row 7 (en-004): same claim as row 4", "rating must be the checker's rating word",
  ]) assert.ok(all.includes(want), `missing error: ${want}\n${all}`);
  assert.match(bench.validateDataset([]).errors[0], /must be an object/);
  assert.match(bench.validateDataset({ rows: [] }).errors[0], /non-empty array/);
  const { lang, ...noLang } = base;
  assert.ok(bench.validateDataset({ rows: [{ ...noLang, id: "en-008", claim: "A row without a language field." }] })
    .errors.some((e) => e.includes("missing lang")));
  // an English claim may still contain letters from other languages, for example in a name
  const accented = { ...base, id: "en-009", claim: "Anders Ångström mapped the solar spectrum in 1868." };
  assert.deepEqual(bench.validateDataset({ rows: [accented] }).errors, []);
});

test("claim length is counted the way the contract counts it (spaces collapsed, code points)", () => {
  const base = { rating: "False", checker: "PolitiFact", url: "https://example.org/a", date: "2021-01-01", label: "FALSE", lang: "en" };
  const { errors } = bench.validateDataset({
    rows: [
      { ...base, id: "en-001", claim: "Sky   is   red" }, // 14 characters as typed, 10 once the contract collapses spaces
      { ...base, id: "en-002", claim: String.fromCodePoint(0x1f600).repeat(6) }, // 12 UTF-16 units, 6 code points
      { ...base, id: "en-003", claim: `${String.fromCodePoint(0x1f600).repeat(6)} is fine` }, // 14 code points
    ],
  });
  const all = errors.join("\n");
  assert.ok(all.includes("row 1 (en-001): claim must be 12 to 400 characters"), all);
  assert.ok(all.includes("row 2 (en-002): claim must be 12 to 400 characters"), all);
  assert.ok(!all.includes("row 3"), all);
});

test("a claims file saved with a byte order mark still loads", () => {
  const file = join(DIR, "bom.json");
  writeFileSync(file, `﻿${readFileSync(SAMPLE, "utf8")}`);
  const { rows, errors } = bench.loadDataset(file);
  assert.deepEqual(errors, []);
  assert.equal(rows.length, N);
});

test("duplicates are judged with the contract's claim key", () => {
  // the same results as _norm_claim(_typed(claim)) in contracts/outvoted.py (test/fixtures/claim-keys.json
  // pins shared/claim.js to the contract)
  assert.equal(bench.contractClaimKey("The Earth is flat;"), "the earth is flat");
  assert.equal(bench.contractClaimKey("The Earth is flat https://a.example/x ,"), "the earth is flat");
  assert.equal(bench.contractClaimKey("  The  Earth is FLAT!!  "), "the earth is flat");
  assert.equal(bench.contractClaimKey("The ÅNGSTRÖM unit is named after Anders Ångström?!. "),
    "the ångström unit is named after anders ångström");
  assert.equal(bench.contractClaimKey("a b\tc\nd"), "a b c d");
  assert.equal(bench.contractClaimKey("Why? Because."), "why? because");
  assert.equal(bench.contractClaimKey(`${"A".repeat(399)} .b`), "a".repeat(399));
  assert.notEqual(bench.claimSha("The Earth is flat."), bench.claimSha("The Earth is flat"), "any edit reruns a row");
});

test("bench files are English only, use the product's name and contain no em dashes", () => {
  for (const f of [SAMPLE, SCHEMA, README, BENCH, SCORE, fileURLToPath(import.meta.url)]) {
    const text = readFileSync(f, "utf8");
    assert.doesNotMatch(text, EM_DASH, f);
    assert.doesNotMatch(text, TURKISH_LETTERS, f);
    assert.doesNotMatch(text, OLD_NAME, f);
    assert.doesNotMatch(text, /contracts\/verdict\.py/, f);
  }
  assert.match(readFileSync(README, "utf8"), new RegExp(`^# ${PRODUCT_NAME} accuracy benchmark$`, "m"));
});

// ---------------------------------------------------------------- safety (command line)

test("refuses the production contract from web/config.js, even in a dry run", async (t) => {
  const prod = [...(await bench.productionAddresses())];
  if (!prod.length) return t.skip("web/config.js has no contract address");
  const out = join(DIR, "refused.jsonl");
  for (const addr of [prod[0], `0x${prod[0].slice(2).toUpperCase()}`]) {
    const r = run(BENCH, ["--dry-run", "--contract", addr, "--claims", SAMPLE, "--out", out]);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stderr, /refusing to run against/);
  }
  assert.equal(existsSync(out), false);
});

test("refuses earlier production contracts and live runs without --contract", () => {
  // v1, and generation s1 (still refused once a redeploy replaces it in web/config.js): the first s1
  // contract, and the one the English-only redeploy of 10 November 2026 replaced
  for (const addr of ["0xC5d807ee4dbdA3678EB1a1082203550Fc1449262", "0x22B26a5563D79cd7eC6FdC6bE7bf4030B6873fbf", "0x2205BC06d596256Bc5A70DdFa886eda173F405d5"]) {
    const refused = run(BENCH, ["--dry-run", "--contract", addr, "--claims", SAMPLE]);
    assert.equal(refused.status, 1, addr);
    assert.match(refused.stderr, /refusing to run against/);
  }
  let r = run(BENCH, ["--claims", SAMPLE]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--contract is required/);
  r = run(BENCH, ["--contract", "0x1234", "--claims", SAMPLE]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /40 hex characters/);
});

test("a second run on the same results file is refused while the lock exists", () => {
  const out = join(DIR, "locked.jsonl");
  writeFileSync(`${out}.lock`, "pid 1\n");
  const r = run(BENCH, ["--dry-run", "--claims", SAMPLE, "--out", out]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /lock file/);
  assert.ok(existsSync(`${out}.lock`), "someone else's lock must not be removed");
  assert.equal(existsSync(out), false);
});

test("never mixes mocked and real results, and recovers from a line cut short", () => {
  const live = join(DIR, "live.jsonl");
  const realPending = { v: 1, id: "en-001", status: "pending", mode: "live", contract: bench.DRY_CONTRACT, tx_hash: "0x01" };
  writeFileSync(live, `${JSON.stringify(realPending)}\n`);
  const r = run(BENCH, ["--dry-run", "--claims", SAMPLE, "--out", live]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /already holds live results/);
  assert.equal(lines(live).length, 1, "the real pending record was not touched");

  const cut = join(DIR, "cut.jsonl");
  writeFileSync(cut, '{"v":1,"id":"en-001","status":"pen');
  const r2 = run(BENCH, ["--dry-run", "--claims", SAMPLE, "--out", cut, "--only", "en-001", "--pause", "0"]);
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /ignored 1 unreadable line/);
  const { records, bad } = bench.readResults(cut);
  assert.equal(bad, 1);
  assert.deepEqual(records.map(phase), ["sending", "pending", "final"]);
});

// ---------------------------------------------------------------- dry run end to end

test("dry run: no network, one transaction at a time, a full JSONL record per row, resumable, scorable", () => {
  const out = join(DIR, "dry.jsonl");
  const args = ["--dry-run", "--claims", SAMPLE, "--out", out, "--seed", "7", "--pause", "0"];
  const r1 = run(BENCH, args, { noNetwork: true });
  assert.equal(r1.status, 0, r1.stderr);
  assert.ok(r1.stdout.includes(`${PRODUCT_NAME} benchmark (DRY RUN`), r1.stdout);
  assert.equal(existsSync(`${out}.lock`), false, "lock removed after the run");

  const recs = lines(out);
  assert.equal(recs.length, 3 * N);
  for (let i = 0; i < recs.length; i += 3) {
    // each row is recorded before the send, again once sent, and decided before the next row is sent
    assert.deepEqual(recs.slice(i, i + 3).map(phase), ["sending", "pending", "final"]);
    assert.equal(new Set(recs.slice(i, i + 3).map((x) => x.id)).size, 1);
    assert.equal(recs[i].tx_hash, null);
    assert.match(recs[i + 1].tx_hash, /^0x[0-9a-f]{64}$/);
    assert.equal(recs[i + 2].tx_hash, recs[i + 1].tx_hash);
  }
  const finals = recs.filter((r) => phase(r) === "final");
  assert.deepEqual(finals.map((r) => r.id), sample.rows.map((r) => r.id));
  for (const f of finals) {
    assert.ok(bench.FINAL_STATUSES.includes(f.status), f.status);
    for (const k of ["tx_hash", "label", "confidence", "evidence_count", "rounds", "rotations", "duration_s", "expected", "claim_sha"]) {
      assert.ok(k in f, `${f.id} lacks ${k}`);
    }
    for (const k of ["lang", "panel_lang"]) assert.equal(k in f, false, `${f.id} has ${k}: every row is English`);
    assert.equal(f.mode, "dry-run");
    assert.equal(f.network, "none");
    assert.ok(f.rounds >= 1 && f.rotations === f.rounds - 1);
    assert.ok(f.duration_s > 0);
    if (f.status === "done") {
      assert.ok(bench.LABELS.includes(f.label));
      assert.ok(["high", "medium", "low"].includes(f.confidence));
      assert.ok(Number.isInteger(f.evidence_count));
      assert.equal(f.reused, false);
      if (f.evidence_count === 0) assert.equal(f.label, "UNVERIFIABLE");
    }
  }

  const r2 = run(BENCH, args, { noNetwork: true });
  assert.equal(r2.status, 0, r2.stderr);
  assert.match(r2.stdout, /nothing to send/);
  assert.equal(lines(out).length, 3 * N, "a finished run sends nothing again");

  const s = run(SCORE, [out, "--claims", SAMPLE], { noNetwork: true });
  assert.equal(s.status, 0, s.stderr);
  for (const want of [`${PRODUCT_NAME} benchmark score`, "DRY RUN", "Accuracy, rows with a panel label", "Confusion matrix",
    "Not enough evidence", "54.5%"]) {
    assert.ok(s.stdout.includes(want), `score output lacks ${want}`);
  }
  assert.doesNotMatch(s.stdout, /By language/);
  assert.doesNotMatch(s.stdout, EM_DASH);
});

test("dry run: the same --seed gives the same mocked results", () => {
  const a = join(DIR, "seed-a.jsonl");
  const b = join(DIR, "seed-b.jsonl");
  for (const out of [a, b]) {
    const r = run(BENCH, ["--dry-run", "--claims", SAMPLE, "--out", out, "--seed", "3", "--pause", "0"], { noNetwork: true });
    assert.equal(r.status, 0, r.stderr);
  }
  const fate = (f) => lines(f).filter((x) => phase(x) === "final").map((x) => [x.id, x.status, x.label, x.confidence, x.evidence_count, x.rounds]);
  assert.deepEqual(fate(a), fate(b));
});

test("--limit and --seed take whole numbers only", () => {
  for (const args of [["--limit", "2.5"], ["--seed", "1.5"]]) {
    const r = run(BENCH, ["--dry-run", "--claims", SAMPLE, "--out", join(DIR, "whole.jsonl"), ...args]);
    assert.equal(r.status, 1, args.join(" "));
    assert.match(r.stderr, /whole number/);
  }
});

test("a pending transaction is finished before anything new is sent", () => {
  const out = join(DIR, "resume.jsonl");
  const en2 = sample.rows.find((r) => r.id === "en-002");
  const pending = {
    v: 1, id: "en-002", expected: en2.label, claim_sha: bench.claimSha(en2.claim), contract: bench.DRY_CONTRACT,
    network: "none", mode: "dry-run", status: "pending", tx_hash: `0x${"ab".repeat(32)}`, submitted_at: new Date().toISOString(),
  };
  writeFileSync(out, `${JSON.stringify(pending)}\n`);
  const r = run(BENCH, ["--dry-run", "--claims", SAMPLE, "--out", out, "--only", "en-003", "--pause", "0"]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /picking up pending transaction/);
  const recs = lines(out);
  assert.deepEqual(recs.map((x) => `${x.id}:${phase(x)}`),
    ["en-002:pending", "en-002:final", "en-003:sending", "en-003:pending", "en-003:final"]);
  assert.equal(recs[1].tx_hash, pending.tx_hash, "the same transaction was finished, not sent again");
});

test("--limit, --only and --retry pick the right rows; there is no --lang", () => {
  const out = join(DIR, "limit.jsonl");
  const finals = () => lines(out).filter((x) => phase(x) === "final");
  let r = run(BENCH, ["--dry-run", "--claims", SAMPLE, "--out", out, "--limit", "3", "--pause", "0"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(finals().map((x) => x.id), ["en-001", "en-002", "en-003"]);
  r = run(BENCH, ["--dry-run", "--claims", SAMPLE, "--out", out, "--only", "en-008,en-007", "--pause", "0"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(finals().slice(3).map((x) => x.id), ["en-007", "en-008"], "--only runs rows in dataset order");
  r = run(BENCH, ["--dry-run", "--claims", SAMPLE, "--out", out, "--lang", "en", "--pause", "0"]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Unknown option '--lang'/);
  assert.equal(finals().length, 5, "a refused run sends nothing");

  const rows = sample.rows;
  const rest = rows.slice(6).map((x) => x.id); // the rows after en-006, untouched below
  const now = Date.parse("2026-11-09T12:00:00Z");
  const latest = new Map([
    ["en-001", { id: "en-001", status: "done", claim_sha: bench.claimSha(rows[0].claim) }],
    ["en-002", { id: "en-002", status: "no_majority", claim_sha: bench.claimSha(rows[1].claim) }],
    ["en-003", { id: "en-003", status: "done", claim_sha: "0000000000000000" }],
    ["en-004", { id: "en-004", status: "pending", tx_hash: "0xabc" }],
    ["en-005", { id: "en-005", status: "sending", tx_hash: null, submitted_at: new Date(now - 1 * MIN).toISOString() }],
    ["en-006", { id: "en-006", status: "sending", tx_hash: null, submitted_at: new Date(now - 60 * MIN).toISOString() }],
  ]);
  let plan = bench.planRuns(rows, latest, { nowMs: now, holdMs: 20 * MIN });
  assert.deepEqual(plan.pending.map((x) => x.id), ["en-004"]);
  assert.deepEqual(plan.held.map((x) => x.id), ["en-005"]);
  assert.deepEqual(plan.interrupted, ["en-006"]);
  assert.deepEqual(plan.todo.map((x) => x.id), ["en-003", "en-005", "en-006", ...rest]);
  assert.deepEqual(plan.stale, ["en-003"]);
  assert.equal(plan.done, 2);
  plan = bench.planRuns(rows, latest, { retry: ["no_majority"], nowMs: now, holdMs: 20 * MIN });
  assert.deepEqual(plan.todo.map((x) => x.id), ["en-002", "en-003", "en-005", "en-006", ...rest]);
  plan = bench.planRuns(rows, latest, { only: ["en-001", "en-003"], nowMs: now, holdMs: 20 * MIN });
  assert.deepEqual(plan.todo.map((x) => x.id), ["en-003"]);
  assert.deepEqual(plan.held.map((x) => x.id), ["en-005"], "a held send blocks every row, whatever the filter");
});

// ---------------------------------------------------------------- the runner on an in-memory chain

const F = "0x00000000000000000000000000000000000000f1";

// A transaction decides after `polls` reads. submit() counts a violation if another transaction is still
// undecided: the harness must never let that happen. `o` stays live, so a test can change it between runs.
function fakeChain(options = {}) {
  const o = { polls: 2, statusCall: "yes", unknownHashes: false, sendFails: false, readFails: false, chainTime: true, onSend: null, ...options };
  let clock = Date.parse("2026-11-09T12:00:00.000Z");
  let n = 0;
  const txs = new Map();
  const counts = { sends: 0, violations: 0, statusReads: 0, txReads: 0 };
  const view = (hash) => {
    if (o.readFails) throw new Error("fetch failed");
    const t = txs.get(hash);
    if (!t || o.unknownHashes) return null;
    if (++t.reads > o.polls) t.decided = true;
    return {
      hash, status: t.decided ? "ACCEPTED" : "PENDING", result_name: t.decided ? "MAJORITY_AGREE" : null,
      created_at: new Date(t.at).toISOString(), timestamp_awaiting_finalization: t.decided && o.chainTime ? Math.round(t.at / 1000) + 90 : null,
      rotation_count: 0, num_of_rounds: "1", consensus_history: { consensus_results: [{ consensus_round: "Accepted" }] },
      consensus_data: { leader_receipt: [{ mode: "leader", result: bench.encodeResult("return", t.id) }] },
    };
  };
  const chain = {
    address: F, fixedKey: true, o, counts,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    advance: (ms) => {
      clock += ms;
    },
    stats: async () => ({ first_id: 900001, checks: n }),
    async submit(claim, p) {
      counts.sends++;
      if ([...txs.values()].some((t) => !t.decided)) counts.violations++;
      if (o.onSend) o.onSend(p);
      if (o.sendFails) throw new Error("socket hang up");
      const id = 900001 + n++;
      const hash = `0x${id.toString(16).padStart(64, "0")}`;
      txs.set(hash, { at: clock, id, reads: 0, decided: false, expected: p.expected });
      return hash;
    },
    async getTx(hash) {
      counts.txReads++;
      return view(hash);
    },
    async getCheck(id) {
      const t = [...txs.values()].find((x) => x.id === id);
      return { id, verdict: t.expected, confidence: "high", evidence_count: 4, lang: "en", created_at: new Date(t.at + 1000).toISOString() };
    },
  };
  if (o.statusCall === "yes") {
    chain.getStatus = async (hash) => {
      counts.statusReads++;
      const tx = view(hash);
      return tx ? tx.status : null;
    };
  } else if (o.statusCall === "missing") {
    chain.getStatus = async () => {
      counts.statusReads++;
      throw Object.assign(new Error("gen_getTransactionStatus: Method not found"), { code: -32601 });
    };
  }
  return chain;
}

function runner(name, chain, extra = {}) {
  const out = join(DIR, `${name}.jsonl`);
  const logs = [];
  const go = (more = {}) => bench.runBench({
    rows: sample.rows, chain, contract: F, network: "studionet", mode: "live", out, log: (m) => logs.push(m),
    intervalMs: 5000, timeoutMs: 20 * MIN, pauseMs: 0, ...extra, ...more,
  });
  return { out, logs, go, recs: () => lines(out) };
}

test("runBench keeps one transaction pending at most, polls the cheap status call, reads each transaction once", async () => {
  const chain = fakeChain({ polls: 3 });
  const r = runner("one-at-a-time", chain);
  assert.equal(await r.go(), 0, r.logs.join("\n"));
  assert.equal(chain.counts.sends, N);
  assert.equal(chain.counts.violations, 0);
  assert.equal(chain.counts.txReads, N, "one whole-transaction read per check, once it is decided");
  assert.equal(chain.counts.statusReads, 4 * N);
  const finals = r.recs().filter((x) => phase(x) === "final");
  assert.equal(finals.length, N);
  for (const f of finals) {
    assert.deepEqual([f.status, f.label, f.duration_s, f.duration_from, f.reused, f.check_id > 900000], ["done", f.expected, 90, "chain", false, true]);
  }
});

test("runBench reads whole transactions when Studio has no status call", async () => {
  const chain = fakeChain({ statusCall: "missing" });
  const r = runner("no-status-call", chain, { rows: sample.rows.slice(0, 2) });
  assert.equal(await r.go(), 0, r.logs.join("\n"));
  assert.equal(chain.counts.statusReads, 1, "asked once, then switched to whole reads");
  assert.deepEqual(r.recs().filter((x) => phase(x) === "final").map((x) => x.status), ["done", "done"]);
  assert.equal(chain.counts.violations, 0);
});

test("a send that fails holds back new sends for --timeout minutes, then the row is sent again", async () => {
  const rows = sample.rows.slice(0, 2);
  const failing = fakeChain({ sendFails: true });
  const r = runner("send-fails", failing, { rows });
  assert.equal(await r.go(), 1);
  assert.match(r.logs.join("\n"), /sending failed \(socket hang up\)/);
  assert.deepEqual(r.recs().map(phase), ["sending"]);

  const chain = fakeChain();
  assert.equal(await r.go({ chain }), 2, "held: the first send may have created a transaction");
  assert.match(r.logs.join("\n"), /nothing is sent before 2026-11-09T12:20:00\.000Z/);
  assert.equal(chain.counts.sends, 0);

  chain.advance(21 * MIN);
  assert.equal(await r.go({ chain }), 0, r.logs.join("\n"));
  assert.match(r.logs.join("\n"), /last send of en-001 was interrupted more than 20 min ago/);
  assert.equal(chain.counts.sends, 2);
  assert.deepEqual(r.recs().filter((x) => phase(x) === "final").map((x) => x.id), ["en-001", "en-002"]);
});

test("Ctrl+C during a send stops once the transaction is recorded; the next run finishes it first", async () => {
  const guard = { busy: false, stop: false };
  const chain = fakeChain({
    onSend: () => {
      assert.equal(guard.busy, true);
      guard.stop = true;
      chain.o.onSend = null;
    },
  });
  const r = runner("interrupted", chain);
  assert.equal(await r.go({ guard }), 130);
  assert.equal(guard.busy, false);
  const first = r.recs();
  assert.deepEqual(first.map(phase), ["sending", "pending"]);
  assert.match(first[1].tx_hash, /^0x/);

  assert.equal(await r.go(), 0, r.logs.join("\n"));
  assert.match(r.logs.join("\n"), /en-001: picking up pending transaction/);
  assert.equal(chain.counts.sends, N);
  assert.equal(chain.counts.violations, 0);
  const finals = r.recs().filter((x) => phase(x) === "final");
  assert.equal(finals[0].tx_hash, first[1].tx_hash);
});

test("a held send still lets the run finish a pending transaction, but nothing new is sent", async () => {
  const guard = { busy: false, stop: false };
  const chain = fakeChain({ onSend: () => { guard.stop = true; chain.o.onSend = null; } });
  const r = runner("held-and-pending", chain);
  assert.equal(await r.go({ guard }), 130);
  const en2 = sample.rows[1];
  bench.appendRecord(r.out, {
    v: 1, id: "en-002", expected: en2.label, claim_sha: bench.claimSha(en2.claim), contract: F, network: "studionet",
    mode: "live", status: "sending", tx_hash: null, submitted_at: new Date(chain.now()).toISOString(),
  });
  assert.equal(await r.go(), 2);
  assert.equal(chain.counts.sends, 1);
  assert.deepEqual(r.recs().map((x) => `${x.id}:${phase(x)}`),
    ["en-001:sending", "en-001:pending", "en-002:sending", "en-001:final"]);
});

test("a transaction that stays pending stops the run (exit 2) and is picked up by the next one", async () => {
  const chain = fakeChain({ polls: 1e9 });
  const r = runner("slow", chain, { rows: sample.rows.slice(0, 2) });
  assert.equal(await r.go(), 2);
  assert.match(r.logs.join("\n"), /still pending after 20 min/);
  assert.equal(chain.counts.sends, 1);
  chain.o.polls = 0;
  assert.equal(await r.go(), 0, r.logs.join("\n"));
  assert.equal(chain.counts.sends, 2);
  assert.equal(chain.counts.violations, 0);
  const recs = r.recs();
  assert.equal(recs.find((x) => x.id === "en-001" && phase(x) === "final").tx_hash, recs[1].tx_hash);
});

test("a transaction picked up by a later run gets no wall-clock duration (it would include the gap between runs)", async () => {
  const chain = fakeChain({ polls: 1e9, chainTime: false });
  const r = runner("resumed-duration", chain, { rows: sample.rows.slice(0, 2) });
  assert.equal(await r.go(), 2);
  chain.advance(3 * 60 * MIN); // the next run starts three hours later
  chain.o.polls = 0;
  assert.equal(await r.go(), 0, r.logs.join("\n"));
  const finals = r.recs().filter((x) => phase(x) === "final");
  assert.deepEqual(finals.map((x) => x.id), ["en-001", "en-002"]);
  assert.deepEqual([finals[0].duration_s, finals[0].duration_from], [null, null], "resumed: no honest duration");
  assert.equal(finals[1].duration_from, "wall", "watched from the send: the wall clock is fine");
  assert.ok(finals[1].duration_s < 60, String(finals[1].duration_s));
});

test("when the chain cannot be read, the run stops with exit 2 (a transaction may be pending)", async () => {
  const chain = fakeChain({ readFails: true });
  const r = runner("unreachable", chain, { rows: sample.rows.slice(0, 2) });
  assert.equal(await r.go(), 2);
  assert.equal(chain.counts.sends, 1);
  assert.deepEqual(r.recs().map(phase), ["sending", "pending"]);
});

test("a transaction the chain never knew is closed as tx_not_found after --timeout", async () => {
  const chain = fakeChain({ unknownHashes: true });
  const r = runner("unknown", chain, { rows: sample.rows.slice(0, 1) });
  assert.equal(await r.go(), 0, r.logs.join("\n"));
  const final = r.recs().at(-1);
  assert.deepEqual([final.status, final.error, final.duration_s, final.label], ["error", "tx_not_found", null, null]);
});

test("runBench refuses a results file of another contract, or a pending transaction from another network", async () => {
  const r = runner("other-contract", fakeChain());
  writeFileSync(r.out, `${JSON.stringify({ v: 1, id: "en-001", status: "done", mode: "live", contract: `0x${"e".repeat(40)}` })}\n`);
  assert.equal(await r.go(), 1);
  assert.match(r.logs.join("\n"), /holds results for contract 0xe{40}/);

  const n = runner("other-network", fakeChain());
  writeFileSync(n.out, `${JSON.stringify({ v: 1, id: "en-001", status: "pending", mode: "live", contract: F, network: "localnet", tx_hash: "0x01" })}\n`);
  assert.equal(await n.go(), 1);
  assert.match(n.logs.join("\n"), /run with --network localnet/);
});

// ---------------------------------------------------------------- transactions

test("decodes real studionet transactions from the fixtures", () => {
  const claim2 = fixture("claim2.raw.json");
  assert.deepEqual(bench.decodeCalldata(Buffer.from(claim2.data.calldata, "base64")),
    { args: ["Humans only use 10% of their brains", []], method: "check_claim" });
  const o = bench.outcomeFromTx(claim2);
  assert.equal(o.status, "done");
  assert.equal(o.check_id, 2);
  assert.equal(o.tx_status, "FINALIZED");
  assert.equal(o.rounds, 1);
  assert.equal(o.rotations, 0);
  assert.equal(bench.chainSeconds(claim2), 222.6);
  assert.equal(bench.isDecided(claim2), true);

  const mixed = bench.outcomeFromTx(fixture("mixed.raw.json")); // another contract, returns a string
  assert.equal(mixed.rounds, 3);
  assert.equal(mixed.rotations, 2);
  assert.equal(mixed.status, "error");
  assert.equal(mixed.error, "bad_result");

  const settle = bench.outcomeFromTx(fixture("settle.raw.json"));
  assert.equal(settle.rounds, 2);
  assert.equal(settle.rotations, 1);

  assert.equal(bench.isDecided(fixture("stuck.raw.json")), false);
});

test("maps every decided state to a benchmark status", () => {
  const leader = (result) => ({ consensus_data: { leader_receipt: [{ mode: "leader", result }] } });
  const ret = bench.encodeResult("return", 5);
  assert.deepEqual(bench.leaderResult(leader(ret)), { kind: "return", value: 5n });
  assert.equal(bench.outcomeFromTx({ status: "ACCEPTED", ...leader(ret) }).check_id, 5);
  assert.equal(bench.outcomeFromTx({ status: "5", ...leader(ret) }).status, "done");
  assert.equal(bench.outcomeFromTx({ status: "ACCEPTED", ...leader({ raw: ret, status: "return" }) }).check_id, 5);
  // the rejected leader's answer must not count when no majority formed
  assert.equal(bench.outcomeFromTx({ status: "UNDETERMINED", ...leader(ret) }).status, "no_majority");
  assert.equal(bench.outcomeFromTx({ status: "FINALIZED", result_name: "NO_MAJORITY", ...leader(ret) }).status, "no_majority");
  const forecast = bench.outcomeFromTx({ status: "ACCEPTED", ...leader(bench.encodeResult("rollback", "forecast: We check what already happened.")) });
  assert.deepEqual([forecast.status, forecast.error, forecast.message], ["declined", "forecast", "We check what already happened."]);
  // The contract's own message, as studionet raised it live on 10 November 2026.
  const english = bench.outcomeFromTx({ status: "FINALIZED", ...leader(bench.encodeResult("rollback", "not_english: Claims are checked in English, so type the claim in English.")) });
  assert.deepEqual([english.status, english.error], ["declined", "not_english"]);
  const other = bench.outcomeFromTx({ status: "ACCEPTED", ...leader(bench.encodeResult("rollback", "too_short: The claim is too short to check.")) });
  assert.deepEqual([other.status, other.error], ["error", "too_short"]);
  assert.deepEqual(bench.outcomeFromTx({ status: "LEADER_TIMEOUT" }).error, "leader_timeout");
  assert.equal(bench.outcomeFromTx({ status: "ACCEPTED" }).error, "no_result");
  assert.equal(bench.isDecided({ status: "COMMITTING" }), false);
});

test("a check older than its transaction is flagged as reused, judged by chain times", () => {
  const p = { id: "en-001", tx_hash: "0x1", submitted_at: "2026-11-09T12:00:00.000Z", expected: "FALSE" };
  const tx = { status: "ACCEPTED", created_at: "2026-11-09T12:00:01.123456+00:00", timestamp_awaiting_finalization: null };
  const check = { verdict: "FALSE", confidence: "high", evidence_count: 7, lang: "en", created_at: "2026-11-09T10:00:00+00:00" };
  const outcome = { status: "done", check_id: 4, tx_status: "ACCEPTED", rounds: 1, rotations: 0 };
  const rec = bench.finalRecord(p, tx, outcome, check, Date.parse("2026-11-09T12:00:30Z"));
  assert.equal(rec.reused, true);
  assert.equal(rec.label, "FALSE");
  assert.deepEqual([rec.duration_s, rec.duration_from], [30, "wall"]);
  const fresh = bench.finalRecord(p, tx, outcome, { ...check, created_at: "2026-11-09T12:03:00+00:00" }, Date.parse("2026-11-09T12:03:30Z"));
  assert.equal(fresh.reused, false);
  // a local clock 5 minutes fast must not make a fresh check look reused
  const skewed = bench.finalRecord({ ...p, submitted_at: "2026-11-09T12:05:00.000Z" }, tx,
    outcome, { ...check, created_at: "2026-11-09T12:00:01+00:00" }, Date.parse("2026-11-09T12:08:00Z"));
  assert.equal(skewed.reused, false);
  const bad = bench.finalRecord(p, tx, outcome, { ...check, verdict: "PANTS_ON_FIRE" }, Date.now());
  assert.deepEqual([bad.status, bad.error, bad.label], ["error", "bad_check", null]);
});

// ---------------------------------------------------------------- scoring

const R = (id, expected, status, label, extra = {}) => ({
  v: 1, id, expected, contract: "0xbench", network: "studionet", mode: "live", status,
  tx_hash: `0x${id}`, label, rounds: 1, rotations: 0, ...extra,
});
const HAND = [
  R("e7", "TRUE", "error", null, { error: "leader_timeout", duration_s: 900 }), // superseded below
  R("e1", "TRUE", "done", "TRUE", { duration_s: 100 }),
  R("e2", "FALSE", "done", "FALSE", { duration_s: 200 }),
  R("e3", "FALSE", "done", "MISLEADING", { rounds: 2, rotations: 1, duration_s: 300 }),
  R("e4", "MISLEADING", "done", "FALSE", { duration_s: 400 }),
  R("e5", "FALSE", "done", "UNVERIFIABLE", { duration_s: 500, reused: true }),
  R("e6", "UNVERIFIABLE", "done", "UNVERIFIABLE", { rounds: 3, rotations: 2, duration_s: 600 }),
  R("e7", "TRUE", "no_majority", null, { rounds: 3, rotations: 2, duration_s: 700 }),
  R("e8", "FALSE", "declined", null, { error: "not_checkable", duration_s: 50 }),
  R("e9", "FALSE", "pending", null),
  R("e9", "FALSE", "done", "FALSE", { duration_s: 150 }),
  R("e10", "TRUE", "done", "FALSE", { rounds: 2, rotations: 1, duration_s: 250 }),
  R("e11", "MISLEADING", "done", "UNVERIFIABLE", { duration_s: 350 }),
  R("e12", "FALSE", "error", null, { error: "leader_timeout", duration_s: null }),
  R("e13", "TRUE", "pending", null),
  R("e14", "TRUE", "sending", null, { tx_hash: null }),
];
const kn = (r) => [r.k, r.n];

test("scoring math on a hand-made results list", () => {
  const res = score.scoreRecords(HAND);
  const o = res.overall;
  assert.equal(res.rows.scored, 12);
  assert.equal(res.rows.pending, 2, "pending and sending rows have no result yet");
  assert.deepEqual([o.attempted, o.labelled, o.correct, o.committed], [12, 9, 4, 6]);
  assert.deepEqual(kn(o.accuracy), [4, 9]);
  assert.deepEqual(kn(o.accuracy_strict), [4, 12]);
  assert.deepEqual(kn(o.agreement_committed), [3, 6]);
  assert.deepEqual(kn(o.agreement_committed_one_side), [5, 6]);
  assert.deepEqual(kn(o.not_enough_evidence), [3, 9]);
  assert.deepEqual(kn(o.no_label), [3, 12]);
  assert.deepEqual([o.no_majority, o.declined, o.error], [1, 1, 1]);
  assert.deepEqual([o.baseline.label, ...kn(o.baseline)], ["FALSE", 6, 12]);
  assert.ok(Math.abs(o.accuracy.value - 4 / 9) < 1e-12);

  const m = res.confusion.matrix;
  assert.deepEqual(m.TRUE, { TRUE: 1, FALSE: 1, MISLEADING: 0, UNVERIFIABLE: 0, NO_LABEL: 1 });
  assert.deepEqual(m.FALSE, { TRUE: 0, FALSE: 2, MISLEADING: 1, UNVERIFIABLE: 1, NO_LABEL: 2 });
  assert.deepEqual(m.MISLEADING, { TRUE: 0, FALSE: 1, MISLEADING: 0, UNVERIFIABLE: 1, NO_LABEL: 0 });
  assert.deepEqual(m.UNVERIFIABLE, { TRUE: 0, FALSE: 0, MISLEADING: 0, UNVERIFIABLE: 1, NO_LABEL: 0 });

  const run = res.run;
  assert.equal(run.timed, 10);
  assert.equal(run.median_s, 275);
  assert.equal(run.p90_s, 600);
  assert.deepEqual(kn(run.multi_round), [4, 11]);
  assert.ok(Math.abs(run.rotations_per_check - 6 / 11) < 1e-12);
  assert.equal(run.reused, 1);
  assert.deepEqual(res.modes, ["live"]);
  // English only: no per-language numbers
  for (const k of ["by_lang", "confusion_by_lang"]) assert.equal(k in res, false, k);
  assert.equal("lang_mismatch" in run, false);
});

test("results written before the switch to English only still score, ignoring their language fields", () => {
  const old = HAND.map((r) => ({ ...r, lang: "en", panel_lang: "en" }));
  assert.deepEqual(score.scoreRecords(old), score.scoreRecords(HAND));
});

test("Wilson intervals, median and percentile", () => {
  const [lo, hi] = score.wilson(8, 10);
  assert.ok(Math.abs(lo - 0.4902) < 1e-3 && Math.abs(hi - 0.9433) < 1e-3, `${lo} ${hi}`);
  assert.deepEqual(score.wilson(0, 5).map((x) => Math.round(x * 1e4) / 1e4), [0, 0.4345]);
  assert.equal(score.wilson(1, 0), null);
  assert.equal(score.median([1, 2, 3]), 2);
  assert.equal(score.median([1, 2, 3, 4]), 2.5);
  assert.equal(score.percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9);
  assert.equal(score.percentile([], 0.9), null);
});

test("with --claims, the dataset decides the expected label, and edited rows are left out", () => {
  const rows = [
    { id: "x1", lang: "en", claim: "Claim number one is long enough.", label: "FALSE" },
    { id: "x2", lang: "en", claim: "Claim number two is long enough.", label: "TRUE" },
    { id: "x3", lang: "en", claim: "Claim number three is long enough.", label: "TRUE" },
  ];
  const recs = [
    R("x1", "TRUE", "done", "FALSE", { claim_sha: bench.claimSha(rows[0].claim) }), // label corrected since
    R("x2", "TRUE", "done", "TRUE", { claim_sha: "deadbeefdeadbeef" }), // claim edited since
    R("zz", "TRUE", "done", "TRUE"),
  ];
  const res = score.scoreRecords(recs, { rows });
  assert.equal(res.rows.scored, 1);
  assert.deepEqual(kn(res.overall.accuracy), [1, 1]);
  assert.deepEqual(res.rows.stale, ["x2"]);
  assert.deepEqual(res.rows.not_run, ["x3"]);
  assert.deepEqual(res.rows.unknown, ["zz"]);
});

test("score.mjs prints the report and JSON for a hand-made JSONL file", () => {
  const file = join(DIR, "hand.jsonl");
  writeFileSync(file, `${HAND.map((r) => JSON.stringify(r)).join("\n")}\n{"cut short by a cra\n`);
  const j = run(SCORE, [file, "--json"]);
  assert.equal(j.status, 0, j.stderr);
  const res = JSON.parse(j.stdout);
  assert.equal(res.bad_lines, 1);
  assert.deepEqual(kn(res.overall.accuracy), [4, 9]);
  assert.equal(res.references[0].url, "https://osf.io/preprints/psyarxiv/85quw_v1");
  assert.equal("by_lang" in res || "confusion_by_lang" in res, false);

  const t = run(SCORE, [file]);
  assert.equal(t.status, 0, t.stderr);
  assert.ok(t.stdout.startsWith(`${PRODUCT_NAME} benchmark score\n`), t.stdout);
  for (const want of ["44.4%", "4 of 9", "50.0%", "3 of 6", "83.3%", "5 of 6", "Baseline: always answering FALSE", "6 of 12",
    "Confusion matrix", "2 pending", "launch target: at most 35%",
    "54.5%", "57.7%", "64.0%", "version 1", "Not directly comparable", "median 4.6 min",
    "Fewer than 30 labelled rows", "Typed English claims only"]) {
    assert.ok(t.stdout.includes(want), `report lacks "${want}"\n${t.stdout}`);
  }
  assert.doesNotMatch(t.stdout, /DRY RUN|By language|another language than the dataset/);
  assert.doesNotMatch(t.stdout, EM_DASH);

  const none = run(SCORE, [join(DIR, "missing.jsonl")]);
  assert.equal(none.status, 1);
});
