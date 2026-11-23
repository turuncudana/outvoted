// /stats: the public numbers (BN-12 (5)) from GET /api/metrics, with the totals and the answers
// by label from GET /api/stats. Every block renders only when its numbers are present, so the
// page works while the Worker's aggregates grow.
//
// /api/metrics (web/worker/metrics.js computeMetrics):
//   {updated_at, window_days, checks, promises, verdicts, unique_requesters,
//    checks_per_day: [{day, checks}], time_to_verdict: {median_s, p90_s, queue_median_s, exec_median_s},
//    share_rate (requesters who share), share_action_rate (visitors who share), conversion,
//    visits_per_share: {xr, xp, fb, th, wa, tg, sh, cp}, not_enough_evidence_rate, dissent_rate, revote_rate,
//    instant_answer_rate, removals, reports}
// Rates are 0..1 (or null when there is nothing to divide by). normalizeMetrics() also reads the
// Worker's earlier draft of this shape (milliseconds, {day, n}). The site is English only, so a
// split by language, if the Worker still sends one, is not shown.

import { esc } from "../html.js";
import { label, fmtDate, fmtNumber, fmtPercent, fmtDuration } from "../copy.js";
import { api } from "../api.js";
import { loadingHtml, emptyHtml, tag } from "./common.js";

const num = (v) => (v === null || v === undefined || v === "" || typeof v === "object" ? NaN : Number(v));
const has = (v) => Number.isFinite(num(v));
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const first = (...vals) => vals.find(has);
const seconds = (ms) => (has(ms) ? num(ms) / 1000 : undefined);

// One flat shape for the page, from /api/metrics and /api/stats (either may be missing).
export function normalizeMetrics(metrics, stats) {
  const m = obj(metrics);
  const s = obj(stats);
  const ttv = obj(m.time_to_verdict); // seconds
  const ms = obj(m.time_to_verdict_ms); // the earlier draft, in milliseconds
  const requesters = m.unique_requesters;
  return {
    updated_at: m.updated_at || m.generated_at || s.updated_at || "",
    window_days: has(m.window_days) ? num(m.window_days) : null,
    checks: first(s.checks, m.checks),
    promises: first(s.promises, m.promises),
    verdicts: Object.keys(obj(s.verdicts)).length ? obj(s.verdicts) : obj(m.verdicts),
    unique_requesters: has(requesters) ? num(requesters) : first(obj(requesters).all_time),
    checks_per_day: (Array.isArray(m.checks_per_day) ? m.checks_per_day : [])
      .map((r) => ({ day: r?.day, checks: first(r?.checks, r?.n) }))
      .filter((r) => r.day && has(r.checks)),
    median_s: first(ttv.median_s, seconds(ms.median)),
    p90_s: first(ttv.p90_s, seconds(ms.p90)),
    queue_median_s: first(ttv.queue_median_s, seconds(ms.queue_median)),
    exec_median_s: first(ttv.exec_median_s, seconds(ms.exec_median)),
    requester_share_rate: first(m.share_rate, m.requester_share_rate),
    share_action_rate: first(m.share_action_rate),
    conversion: first(m.conversion, m.visitor_to_checker),
    instant_rate: first(m.instant_answer_rate),
    nee_rate: first(m.not_enough_evidence_rate),
    dissent_rate: first(m.dissent_rate),
    revote_rate: first(m.revote_rate),
    removals: first(m.removals),
    reports: first(m.reports),
    visits_per_share: obj(m.visits_per_share),
  };
}

function tile(name, value) {
  return `<div class="tile"><p class="tile-label">${esc(name)}</p><p class="tile-value">${esc(value)}</p></div>`;
}

// The Worker lists only days that had checks: fill the days between with zero, so the columns
// keep an even time scale (the last 30 days at most).
export function everyDay(rows) {
  const DAY = 864e5;
  const seen = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const t = Date.parse(`${String(r?.day || "").slice(0, 10)}T00:00:00Z`);
    if (Number.isFinite(t) && has(r.checks)) seen.set(t, (seen.get(t) || 0) + num(r.checks));
  }
  if (!seen.size) return [];
  const last = Math.max(...seen.keys());
  const first = Math.max(Math.min(...seen.keys()), last - 29 * DAY);
  const out = [];
  for (let t = first; t <= last; t += DAY) out.push({ day: new Date(t).toISOString().slice(0, 10), checks: seen.get(t) || 0 });
  return out;
}

// Checks per day: one series, so no legend; each column has a tooltip on hover and focus, and
// the same numbers are in the table below it.
export function perDayChart(rows, L) {
  const data = everyDay(rows);
  if (!data.length) return "";
  const max = Math.max(1, ...data.map((r) => num(r.checks)));
  const cols = data
    .map((r) => {
      const v = num(r.checks);
      const pct = v > 0 ? Math.max(2, Math.round((v / max) * 100)) : 0;
      const tip = `${fmtDate(r.day)}: ${fmtNumber(v)}`;
      return `<li class="col" tabindex="0" aria-label="${esc(tip)}"><span class="bar" style="height:${pct}%"></span><span class="tip" aria-hidden="true">${esc(tip)}</span></li>`;
    })
    .join("");
  const firstDay = fmtDate(data[0].day);
  const lastDay = fmtDate(data[data.length - 1].day);
  const table = data
    .map((r) => `<tr><td>${esc(fmtDate(r.day))}</td><td class="n">${esc(fmtNumber(r.checks))}</td></tr>`)
    .join("");
  return `<section class="chart" aria-labelledby="perday-h">
  <h2 class="section" id="perday-h">${esc(L("stats.per_day"))}</h2>
  <div class="cols-wrap">
    <p class="axis-max" aria-hidden="true">${esc(fmtNumber(max))}</p>
    <ol class="cols" aria-label="${esc(L("stats.per_day"))}">${cols}</ol>
    <p class="axis-x" aria-hidden="true"><span>${esc(firstDay)}</span><span>${esc(lastDay)}</span></p>
  </div>
  <details class="table-view"><summary>${esc(L("stats.day"))} · ${esc(L("stats.count"))}</summary>
    <table><thead><tr><th scope="col">${esc(L("stats.day"))}</th><th scope="col" class="n">${esc(L("stats.count"))}</th></tr></thead><tbody>${table}</tbody></table>
  </details>
</section>`;
}

function channelsTable(v, L) {
  const rows = ["xr", "xp", "fb", "th", "wa", "tg", "sh", "cp"]
    .filter((k) => has(v[k]))
    .map((k) => `<tr><th scope="row">${esc(L(`stats.channel.${k}`))}</th><td class="n">${esc(fmtNumber(v[k], { maximumFractionDigits: 1 }))}</td></tr>`)
    .join("");
  if (!rows) return "";
  return `<section aria-labelledby="chan-h"><h2 class="section" id="chan-h">${esc(L("stats.channels"))}</h2>
  <table class="stats-table"><thead><tr><th scope="col">${esc(L("stats.channel"))}</th><th scope="col" class="n">${esc(L("stats.visits"))}</th></tr></thead><tbody>${rows}</tbody></table></section>`;
}

function labelsTable(verdicts, L) {
  const list = ["TRUE", "FALSE", "MISLEADING", "UNVERIFIABLE"].filter((k) => has(verdicts[k]));
  if (!list.length) return "";
  const total = list.reduce((a, k) => a + num(verdicts[k]), 0) || 1;
  const rows = list
    .map((k) => `<tr><th scope="row">${tag(k)}</th><td class="n">${esc(fmtNumber(verdicts[k]))}</td><td class="n">${esc(fmtPercent(num(verdicts[k]) / total))}</td></tr>`)
    .join("");
  return `<section aria-labelledby="labels-h"><h2 class="section" id="labels-h">${esc(L("stats.labels"))}</h2><table class="stats-table"><tbody>${rows}</tbody></table></section>`;
}

// m: the result of normalizeMetrics().
export function renderStats(m, ctx) {
  const { L } = ctx;
  const tiles = [];
  const add = (key, v, fmt) => {
    if (has(v)) tiles.push(tile(L(key), fmt(v)));
  };
  add("stats.checks", m.checks, fmtNumber);
  add("stats.promises", m.promises, fmtNumber);
  add("stats.requesters", m.unique_requesters, fmtNumber);
  add("stats.median", m.median_s, fmtDuration);
  add("stats.p90", m.p90_s, fmtDuration);
  add("stats.queue", m.queue_median_s, fmtDuration);
  add("stats.exec", m.exec_median_s, fmtDuration);
  add("stats.share_rate", m.requester_share_rate, fmtPercent);
  add("stats.share_action", m.share_action_rate, fmtPercent);
  add("stats.conversion", m.conversion, fmtPercent);
  add("stats.instant", m.instant_rate, fmtPercent);
  add("stats.nee", m.nee_rate, fmtPercent);
  add("stats.dissent", m.dissent_rate, fmtPercent);
  add("stats.revote", m.revote_rate, fmtPercent);
  add("stats.removals", m.removals, fmtNumber);
  add("stats.reports", m.reports, fmtNumber);
  const body = [
    tiles.length ? `<div class="tiles">${tiles.join("")}</div>` : "",
    perDayChart(m.checks_per_day, L),
    channelsTable(m.visits_per_share || {}, L),
    labelsTable(m.verdicts || {}, L),
  ].join("");
  if (!body) return emptyHtml(L("stats.unavailable"));
  const notes = [
    m.window_days ? L("stats.window", { n: fmtNumber(m.window_days) }) : "",
    m.updated_at ? L("stats.updated", { date: fmtDate(m.updated_at) }) : "",
  ].filter(Boolean);
  return body + (notes.length ? `<p class="hint">${esc(notes.join(" "))}</p>` : "");
}

export async function showStats(el, route, ctx) {
  const { L } = ctx;
  ctx.setTitle(L("stats.title"));
  el.innerHTML = `<div class="stats"><h1 tabindex="-1">${esc(L("stats.title"))}</h1><p class="lead">${esc(L("stats.lead"))}</p><div data-stats>${loadingHtml(L)}</div></div>`;
  const box = el.querySelector("[data-stats]");
  const [metrics, stats] = await Promise.all([api.metrics(), api.stats()]);
  if (!ctx.alive()) return;
  const ok = (r) => r.ok && r.data && typeof r.data === "object";
  if (!ok(metrics) && !ok(stats)) {
    box.innerHTML = emptyHtml(L("stats.unavailable"));
    return;
  }
  box.innerHTML = renderStats(normalizeMetrics(ok(metrics) ? metrics.data : null, ok(stats) ? stats.data : null), ctx);
}
