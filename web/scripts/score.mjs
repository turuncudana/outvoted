// Score a benchmark results file written by scripts/bench.mjs (BN-16). Definitions: bench/README.md.
//
//   node scripts/score.mjs ../bench/results/<contract>.jsonl [--claims ../bench/claims.json] [--json]
//
// The newest line per row id counts. With --claims, expected labels come from the current dataset,
// rows whose claim text changed since the run are left out as stale, and rows without a result are
// listed as not run. --json prints the numbers for the methods page.

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { PRODUCT_NAME } from "../shared/copy.js";
import { FINAL_STATUSES, LABELS, PENDING, SENDING, claimSha, latestById, loadDataset, readResults } from "./bench.mjs";

// Checked against the preprint's version 1 abstract on 9 November 2026. The unversioned link now opens a
// later version with another title, so the link names version 1.
export const REFERENCE_POINTS = [
  {
    text: "On 100 fact-checked posts, the Grok bot's ratings agreed with professional fact-checkers 54.5% of " +
      "the time and the Perplexity bot's 57.7%, against 64.0% agreement between fact-checkers. API-access " +
      "versions of Grok agreed more often, at a rate not significantly different from the agreement between fact-checkers.",
    source: 'Renault, Mosleh and Rand, "@Grok Is This True? LLM-Powered Fact-Checking on Social Media", ' +
      "PsyArXiv preprint, version 1 (December 2025); later versions are titled \"Fact-Checking Using AI\"",
    url: "https://osf.io/preprints/psyarxiv/85quw_v1",
  },
];
export const REFERENCE_CAVEAT =
  "Not directly comparable: different claims, label scales, time periods and matching rules.";
// Launch target from the go-to-market plan (research/study/report.md, week 1): on curated claims.
export const NOT_ENOUGH_EVIDENCE_TARGET = 0.35;

const NO_LABEL = "NO_LABEL";

// Wilson score interval for k successes out of n (95% by default).
export function wilson(k, n, z = 1.959964) {
  if (!n) return null;
  const p = k / n;
  const z2 = z * z;
  const den = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / den;
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

const rate = (k, n) => ({ k, n, value: n ? k / n : null, ci95: wilson(k, n) });
const side = (label) => (label === "MISLEADING" ? "FALSE" : label);

export function median(sorted) {
  if (!sorted.length) return null;
  const m = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
}

// Nearest-rank percentile of an ascending list.
export function percentile(sorted, q) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

// The headline numbers for a list of scored items ({expected, status, label}).
export function metrics(items) {
  const labelled = items.filter((i) => i.status === "done" && LABELS.includes(i.label));
  const correct = labelled.filter((i) => i.label === i.expected).length;
  const committed = labelled.filter((i) => i.label !== "UNVERIFIABLE");
  const count = (s) => items.filter((i) => i.status === s).length;
  // What always giving the most common professional label would score on the same rows.
  const common = LABELS.map((l) => [l, items.filter((i) => i.expected === l).length]).sort((a, b) => b[1] - a[1])[0];
  return {
    attempted: items.length,
    labelled: labelled.length,
    correct,
    accuracy: rate(correct, labelled.length),
    accuracy_strict: rate(correct, items.length),
    committed: committed.length,
    agreement_committed: rate(committed.filter((i) => i.label === i.expected).length, committed.length),
    agreement_committed_one_side: rate(committed.filter((i) => side(i.label) === side(i.expected)).length, committed.length),
    not_enough_evidence: rate(labelled.filter((i) => i.label === "UNVERIFIABLE").length, labelled.length),
    no_label: rate(items.length - labelled.length, items.length),
    baseline: { label: common[0], ...rate(common[1], items.length) },
    no_majority: count("no_majority"),
    declined: count("declined"),
    error: items.length - labelled.length - count("no_majority") - count("declined"),
  };
}

// Rows: the fact-checker's label. Columns: the panel's label, or NO_LABEL.
export function confusion(items) {
  const cols = [...LABELS, NO_LABEL];
  const matrix = Object.fromEntries(LABELS.map((e) => [e, Object.fromEntries(cols.map((c) => [c, 0]))]));
  for (const i of items) {
    if (!matrix[i.expected]) continue;
    const col = i.status === "done" && LABELS.includes(i.label) ? i.label : NO_LABEL;
    matrix[i.expected][col]++;
  }
  return { rows: LABELS, cols, matrix };
}

export function scoreRecords(records, { rows = null } = {}) {
  const latest = latestById(records);
  const byId = rows ? new Map(rows.map((r) => [r.id, r])) : null;
  const items = [];
  const stale = [];
  const unknown = [];
  let pending = 0;
  for (const rec of latest.values()) {
    let { expected } = rec;
    if (byId) {
      const row = byId.get(rec.id);
      if (!row) {
        unknown.push(rec.id);
        continue;
      }
      if (rec.claim_sha && rec.claim_sha !== claimSha(row.claim)) {
        stale.push(rec.id);
        continue;
      }
      expected = row.label;
    }
    if (rec.status === PENDING || rec.status === SENDING) {
      pending++;
      continue;
    }
    if (!FINAL_STATUSES.includes(rec.status) || !LABELS.includes(expected)) {
      unknown.push(rec.id);
      continue;
    }
    items.push({
      id: rec.id, expected, status: rec.status, label: rec.status === "done" ? rec.label : null,
      rounds: Number.isFinite(rec.rounds) ? rec.rounds : null, rotations: Number.isFinite(rec.rotations) ? rec.rotations : 0,
      duration_s: Number.isFinite(rec.duration_s) ? rec.duration_s : null, reused: !!rec.reused,
    });
  }

  const fresh = items.filter((i) => !i.reused); // reused answers had no panel of their own
  const durations = fresh.map((i) => i.duration_s).filter((d) => d != null).sort((a, b) => a - b);
  const withRounds = fresh.filter((i) => i.rounds > 0);
  const values = [...latest.values()];
  return {
    modes: [...new Set(values.map((r) => r.mode || "live"))],
    contracts: [...new Set(values.map((r) => String(r.contract || "").toLowerCase()).filter(Boolean))],
    rows: {
      scored: items.length,
      pending,
      not_run: byId ? rows.filter((r) => !latest.has(r.id)).map((r) => r.id) : [],
      stale,
      unknown,
    },
    overall: metrics(items),
    confusion: confusion(items),
    run: {
      timed: durations.length,
      median_s: median(durations),
      p90_s: percentile(durations, 0.9),
      multi_round: rate(withRounds.filter((i) => i.rounds > 1).length, withRounds.length),
      rotations_per_check: withRounds.length ? withRounds.reduce((s, i) => s + i.rotations, 0) / withRounds.length : null,
      reused: items.length - fresh.length,
    },
    references: REFERENCE_POINTS,
    reference_caveat: REFERENCE_CAVEAT,
  };
}

// ---------------------------------------------------------------- text report

// Word-wrap text to lines of at most `width` characters, each starting with `indent`.
function wrap(text, width, indent) {
  const lines = [];
  let cur = "";
  for (const word of text.split(/\s+/)) {
    if (cur && indent.length + cur.length + 1 + word.length > width) {
      lines.push(indent + cur);
      cur = word;
    } else cur = cur ? `${cur} ${word}` : word;
  }
  if (cur) lines.push(indent + cur);
  return lines;
}

const pct = (r) => (r.value == null ? "n/a" : `${(r.value * 100).toFixed(1)}%`);
const ci = (r) => (r.ci95 ? `95% CI ${(r.ci95[0] * 100).toFixed(1)} to ${(r.ci95[1] * 100).toFixed(1)}` : "");
const minutes = (s) => (s == null ? "n/a" : `${(s / 60).toFixed(1)} min`);

function line(name, r, withCi, tail = "") {
  return `  ${name.padEnd(46)}${pct(r).padStart(7)}  ${(withCi ? ci(r) : "").padEnd(24)}${r.k} of ${r.n}${tail}`;
}

export function formatReport(res, { source = "", claims = "", badLines = 0 } = {}) {
  const out = [];
  const o = res.overall;
  const dry = res.modes.includes("dry-run");
  out.push(`${PRODUCT_NAME} benchmark score`);
  if (source) out.push(`  results:  ${source}`);
  out.push(`  mode:     ${res.modes.join(", ")}; contract ${res.contracts.join(", ") || "unknown"}`);
  const r = res.rows;
  const counts = [`${r.scored} rows scored`, r.pending ? `${r.pending} pending` : null,
    claims ? `${r.not_run.length} not run yet` : null, r.stale.length ? `${r.stale.length} stale (claim edited since the run)` : null,
    r.unknown.length ? `${r.unknown.length} ignored (not in the dataset)` : null, badLines ? `${badLines} unreadable lines` : null];
  out.push(`  rows:     ${counts.filter(Boolean).join(", ")}`);
  if (claims) out.push(`  dataset:  ${claims}`);
  if (res.contracts.length > 1) out.push("  WARNING: results from more than one contract are mixed in this file.");
  if (dry) out.push("", "DRY RUN: mocked results from bench.mjs --dry-run. These numbers measure nothing.");
  if (!o.attempted) {
    out.push("", "No final results yet.");
    return out.join("\n");
  }

  out.push("", `Overall (${o.attempted} rows with a final result)`);
  out.push(line("Accuracy, rows with a panel label", o.accuracy, true));
  out.push(line("Accuracy, rows without a label count as wrong", o.accuracy_strict, false));
  out.push(line(`Baseline: always answering ${o.baseline.label}`, o.baseline, false));
  out.push(line("Agreement when the panel commits to a label", o.agreement_committed, true));
  out.push(line("  same, with FALSE and MISLEADING as one side", o.agreement_committed_one_side, false));
  out.push(line('"Not enough evidence" rate', o.not_enough_evidence, false,
    ` panel labels (launch target: at most ${Math.round(NOT_ENOUGH_EVIDENCE_TARGET * 100)}%)`));
  out.push(line("No label (no majority, declined, error)", o.no_label, false,
    `: ${o.no_majority} no majority, ${o.declined} declined, ${o.error} error`));

  const c = res.confusion;
  const head = ["TRUE", "FALSE", "MISLEADING", "UNVERIFIABLE", "no label", "total"];
  const widths = head.map((h) => Math.max(h.length, 5));
  const row = (name, cells) => `  ${name.padEnd(14)}${cells.map((x, i) => String(x).padStart(widths[i] + 2)).join("")}`;
  out.push("", "Confusion matrix (rows: fact-checker label, columns: panel label)");
  out.push(row("", head));
  const totals = Array(c.cols.length + 1).fill(0);
  for (const e of c.rows) {
    const cells = c.cols.map((col) => c.matrix[e][col]);
    cells.push(cells.reduce((s, x) => s + x, 0));
    cells.forEach((x, i) => (totals[i] += x));
    out.push(row(e, cells));
  }
  out.push(row("total", totals));

  const run = res.run;
  out.push("", "Panel runs");
  out.push(`  Time per check: median ${minutes(run.median_s)}, 90th percentile ${minutes(run.p90_s)} (${run.timed} timed)`);
  out.push(`  More than one round: ${pct(run.multi_round)} (${run.multi_round.k} of ${run.multi_round.n}); ` +
    `leader rotations per check: ${run.rotations_per_check == null ? "n/a" : run.rotations_per_check.toFixed(2)}`);
  if (run.reused) out.push(`  Answers reused from an earlier check: ${run.reused} (left out of time and rounds)`);

  out.push("", "Published reference points", `  ${res.reference_caveat}`);
  for (const p of res.references) {
    const [first, ...rest] = wrap(p.text, 100, "    ");
    out.push(`  - ${first.trimStart()}`, ...rest, ...wrap(`${p.source}: ${p.url}`, 100, "    "));
  }

  const width = o.accuracy.ci95 ? Math.round((o.accuracy.ci95[1] - o.accuracy.ci95[0]) * 100) : null;
  out.push("", "Caveats");
  out.push(`  - Intervals are Wilson 95% intervals${width != null ? `; with ${o.labelled} labelled rows the accuracy interval is ${width} points wide` : ""}.`);
  if (o.labelled < 30) out.push("  - Fewer than 30 labelled rows: treat every number above as anecdotal.");
  out.push("  - Labels come from mapping each fact-checker's own scale to four labels (bench/README.md);",
    "    the line between FALSE and MISLEADING, and UNVERIFIABLE, are the least stable mappings.");
  out.push("  - The professional fact-check can itself be among the evidence the validators find.");
  out.push("  - Typed English claims only: the set does not measure checks of X posts, or of posts in other languages.");
  out.push("  - The numbers describe this contract, its prompts and the validators' setup on the run dates only.");
  return out.join("\n");
}

// ---------------------------------------------------------------- command line

const USAGE = "Usage: node scripts/score.mjs RESULTS.jsonl [--claims ../bench/claims.json] [--json]";

export async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { claims: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } } });
  } catch (e) {
    console.error(`score: ${e.message}\n${USAGE}`);
    return 1;
  }
  const { values: args, positionals } = parsed;
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  if (positionals.length !== 1) {
    console.error(`score: give one results file\n${USAGE}`);
    return 1;
  }
  const file = resolve(positionals[0]);
  if (!existsSync(file)) {
    console.error(`score: ${file} does not exist`);
    return 1;
  }
  const { records, bad } = readResults(file);
  if (!records.length) {
    console.error(`score: no results in ${file}`);
    return 1;
  }
  let rows = null;
  let claims = "";
  if (args.claims) {
    claims = resolve(args.claims);
    const d = loadDataset(claims);
    if (d.errors.length) {
      console.error(`score: ${claims} has ${d.errors.length} problem(s):\n  ${d.errors.join("\n  ")}`);
      return 1;
    }
    rows = d.rows;
  }
  const res = scoreRecords(records, { rows });
  if (args.json) console.log(JSON.stringify({ source: file, claims: claims || null, bad_lines: bad, ...res }, null, 2));
  else console.log(formatReport(res, { source: file, claims, badLines: bad }));
  return 0;
}

const invoked = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : "";
if (invoked.toLowerCase() === import.meta.url.toLowerCase()) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
