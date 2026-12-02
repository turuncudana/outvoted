// Pieces several views share. Pure functions returning HTML strings, plus loadItem().

import { esc, clip } from "../html.js";
import { label, fmtDate, countdown, voteShort, votesLost, SEATS_MAX } from "../copy.js";
import { api } from "../api.js";

export const kindOf = (item) => item?.kind || (item?.verdict ? "v" : "p");
export const statusOf = (item) => (kindOf(item) === "v" ? item?.verdict : item?.status);
export const sameGen = (item, config) => !item?.gen || !config?.gen || item.gen === config.gen;

export const tag = (status) => `<span class="tag ${esc(status)}">${esc(label(status))}</span>`;

export const loadingHtml = (L) => `<p class="empty" role="status">${esc(L("loading"))}</p>`;
export const emptyHtml = (text) => `<p class="empty">${esc(text)}</p>`;

// One row in a feed. Check rows never show author handles; promise rows show a handle only
// once it is verified (BN-10 (6), BN-17 (2)).
export function feedItem(item, L) {
  const kind = kindOf(item);
  if (kind === "v") {
    const meta = [fmtDate(item.created_at)];
    if (Number(item.requests) > 1) meta.push(L.plural("found.people", Number(item.requests)));
    if (item.archived === true) meta.push(L("feed.archive"));
    return `<a class="item" href="/v/${esc(item.id)}">${tag(item.verdict)}<span class="txt"><span class="t">${esc(clip(item.claim, 160))}</span><span class="m">${esc(meta.filter(Boolean).join(" · "))}</span></span></a>`;
  }
  const meta = [];
  if (item.handle_verified && item.handle) meta.push(`@${item.handle}`);
  meta.push(item.status === "OPEN" ? countdown(item.deadline) : fmtDate(item.settled_at || item.created_at));
  if (item.archived === true) meta.push(L("feed.archive"));
  return `<a class="item" href="/p/${esc(item.id)}">${tag(item.status)}<span class="txt"><span class="t">${esc(clip(item.text, 160))}</span><span class="m">${esc(meta.filter(Boolean).join(" · "))}</span></span></a>`;
}

// The "Load more" row under a feed: the button for the next page (next is its cursor), or nothing
// on the last page. failed: that page could not be loaded; the button is there again, enabled and
// with the same cursor, and a line says so.
export function moreHtml(next, L, { failed = false } = {}) {
  if (!next) return "";
  const button = `<button type="button" class="btn ghost small" data-next="${esc(next)}">${esc(L("load_more"))}</button>`;
  return failed ? `${button}<p class="hint" role="status" data-more-note>${esc(L("load_more_failed"))}</p>` : button;
}
// A next page failed: put the row back so one more click asks for the same page, and keep the
// keyboard where it was (the disabled button had the focus).
export function moreFailed(row, next, L) {
  if (!row) return;
  const had = typeof document !== "undefined" && (row.contains(document.activeElement) || document.activeElement === document.body);
  row.innerHTML = moreHtml(next, L, { failed: true });
  if (had) row.querySelector("[data-next]")?.focus();
}

// The vote, drawn, for the band of a result page: one pip per validator (agreed, then disagreed,
// then timed out or failed, then not needed) beside "4 of 5 validators agreed". The pips are
// decoration (shape, not only colour, tells them apart); the sentence carries the meaning, and it
// counts the same seats: a validator that timed out is a pip and part of the "of 5". "" without a counted vote; a
// panel too large to draw in a row (more than SEATS_MAX, the share card's limit too) keeps the
// sentence and loses only the pips.
export function tallyHtml(jury) {
  const line = voteShort(jury);
  if (!line) return "";
  const count = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
  const lost = votesLost(jury);
  const groups = [["pip-yes", count(jury.agreed)], ["pip-no", count(jury.disagreed)], ["pip-out", lost.timed_out + lost.failed], ["pip-idle", count(jury.not_needed)]];
  const total = groups.reduce((n, [, k]) => n + k, 0);
  if (total < 1) return "";
  const pips = total <= SEATS_MAX ? `<span class="pips" aria-hidden="true">${groups.map(([cls, k]) => `<i class="${cls}"></i>`.repeat(k)).join("")}</span>` : "";
  return `<p class="tally">${pips}<span class="tally-line">${esc(line)}</span></p>`;
}

// Provisional (ACCEPTED) or Final (FINALIZED) chip (BN-05 (4)).
export function statusChip(item, L) {
  const prov = item?.provisional !== false;
  const key = prov ? "provisional" : "final";
  return `<span class="chip chip-${key}" title="${esc(L(`chip.${key}_tip`))}" data-chip>${esc(L(`chip.${key}`))}</span>`;
}
// What "Provisional" means, as a line under the chips: a title attribute is never shown on a touch
// screen and cannot be reached with a keyboard. "Final" needs no line. Removed when the chip turns
// Final (views/check.js refreshWhileProvisional).
export function chipNote(item, L) {
  if (item?.provisional === false) return "";
  return `<p class="hint chip-note" data-chip-note>${esc(L("chip.provisional_tip"))}</p>`;
}

// "AI generated assessment, can be wrong · as of <date> · independent app built on GenLayer".
// The date is the assessment's: a promise's settlement, else its latest attempt, else creation.
export function disclaimerLine(item, L) {
  const when = item?.settled_at || item?.last_try_at || item?.created_at;
  const parts = [L("disclaimer")];
  const d = fmtDate(when);
  if (d) parts.push(L("check.as_of", { date: d }));
  parts.push(L("built_on"));
  return parts.join(" · ");
}

// When a fresh check or a second panel makes sense for the newest check of a post or claim
// (the contract's rule from BN-08): a plain re-check after 24 hours (1 hour for "Not enough
// evidence"), a second panel after 1 hour, otherwise wait.
export function recheckOption(item, now = Date.now()) {
  const created = Date.parse(item?.created_at || "");
  if (!Number.isFinite(created)) return { mode: "second" };
  const age = now - created;
  const HOUR = 3600e3;
  if (age >= (item.verdict === "UNVERIFIABLE" ? HOUR : 24 * HOUR)) return { mode: "fresh" };
  if (age >= HOUR) return { mode: "second" };
  return { mode: "wait", minutes: Math.max(1, Math.ceil((HOUR - age) / 60000)) };
}

// The Worker's hide reasons (web/worker/moderation.js HIDE_REASONS), named as categories.
const KNOWN_REASONS = ["wrong_author", "private_person", "harassment", "illegal", "copyright", "legal", "other"];
export function reasonLabel(code, L) {
  const c = String(code || "other");
  return L(`reason.${KNOWN_REASONS.includes(c) ? c : "other"}`);
}

// "Removed from this site: <reason category>, <date>." (BN-10 (2))
export function removedLine(data, L) {
  const reason = reasonLabel(data?.reason, L);
  const date = fmtDate(data?.date);
  return date ? L("removed.line", { reason, date }) : L("removed.line_nodate", { reason });
}

export function removedHtml(kind, id, data, L) {
  const what = kind === "p" ? L("promise.number", { id }) : L("check.number", { id });
  const line = removedLine(data, L);
  return `<section class="notice">
    <h1 tabindex="-1">${esc(what)}</h1>
    <p>${esc(line)}</p>
    <p>${esc(L("removed.network"))}</p>
    <p><a href="/removed">${esc(L("removed.see_log"))}</a> · <a href="/">${esc(L("act.home"))}</a></p>
  </section>`;
}

export function missingHtml(kind, id, L) {
  const text = kind === "p" ? L("promise.not_found", { id }) : L("check.not_found", { id });
  return `<section class="notice"><h1 tabindex="-1">${esc(L("nf.title"))}</h1><p>${esc(text)}</p><p><a class="btn" href="/">${esc(L("cta"))}</a></p></section>`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Items this browser has just changed (a settle, a verify, a new check): the next read skips the
// browser's HTTP cache and the in-memory copy, so the page shows the new state.
const stale = new Set();
export function markStale(kind, id) {
  stale.add(`${kind}:${id}`);
  recent.delete(`${kind}:${id}`);
}

// Read an item from the API. 503 (the Worker could not reach GenLayer and has no copy yet) is
// retried after Retry-After; 404 and 410 are answers, not errors (BN-06 (5), BN-10 (2)).
export async function loadItem(kind, id, ctx, el) {
  const fresh = stale.delete(`${kind}:${id}`);
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await api.item(kind, id, { fresh });
    if (!ctx.alive()) return {};
    if (r.ok && r.data && typeof r.data === "object" && r.data.id !== undefined) return { item: remember({ ...r.data, kind }) };
    if (r.status === 404) return { notFound: true };
    if (r.status === 410) return { removed: r.data || {} };
    if (el) el.innerHTML = `<p class="empty" role="status">${esc(ctx.L("item.unavailable"))}</p>`;
    await sleep(Math.min(30, Math.max(3, r.retryAfter || 5)) * 1000);
    if (!ctx.alive()) return {};
  }
  return { error: true };
}

// What the Worker's boot JSON says about this page, when it is for this kind and id:
// {item}, {removed: {reason, date}} (410) or {notFound: true} (404). An "unavailable" boot
// (503) returns null, so the page asks the API, which retries.
export function fromBoot(ctx, kind, id) {
  const b = ctx.boot;
  if (!b || b.used || b.kind !== kind) return null;
  const bootId = b.item ? b.item.id : b.id;
  if (bootId === null || bootId === undefined || Number(bootId) !== Number(id)) return null;
  b.used = true;
  if (b.item && typeof b.item === "object") return { item: remember({ ...b.item, kind }) };
  if (b.removed && typeof b.removed === "object") return { removed: b.removed };
  if (b.error === "not_found") return { notFound: true };
  return null;
}

// Share links need SITE_ORIGIN from /api/config. It is usually there already (from the boot JSON
// or the request made at start); wait a little for it otherwise.
export function configSettled(ctx, ms = 3000) {
  if (!ctx.ready) return Promise.resolve();
  return Promise.race([Promise.resolve(ctx.ready).catch(() => {}), sleep(ms)]);
}

// An item page's data: from the boot JSON, from memory, or from the API.
export async function resolveItem(kind, id, ctx, el) {
  const boot = fromBoot(ctx, kind, id);
  if (boot) return boot;
  const known = recall(kind, id);
  if (known) return { item: known };
  el.innerHTML = loadingHtml(ctx.L);
  const res = await loadItem(kind, id, ctx, el);
  if (res.item) await configSettled(ctx);
  return res;
}

// A short-lived copy of items already shown, so a quick back-and-forth re-renders without
// another request.
const recent = new Map();
export function remember(item) {
  if (item && item.id !== undefined) recent.set(`${kindOf(item)}:${item.id}`, { item, at: Date.now() });
  return item;
}
export function recall(kind, id, maxAgeMs = 30000) {
  if (stale.has(`${kind}:${id}`)) return null;
  const hit = recent.get(`${kind}:${id}`);
  return hit && Date.now() - hit.at < maxAgeMs ? hit.item : null;
}
