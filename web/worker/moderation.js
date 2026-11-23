// Takedowns, reports and the owner's switches (BN-10, BN-13). Hiding lives in the Worker: the
// v2 contract has no moderator key. Every hide, unhide and review bumps the global `rev`, which
// is part of every image and API cache key, because cache.delete only clears one data centre.

export const REPORT_CATEGORIES = ["wrong_author", "private_person", "harassment", "illegal", "copyright", "other"];
export const HIDE_REASONS = [...REPORT_CATEGORIES, "legal"];
export const REPORTS_PER_DAY = 5; // per reporter (daily visitor hash)
// per line (an IPv4 address or an IPv6 /64, metrics.js lineHash), whatever its user agent, so one
// subscriber cannot use up the daily total, or take more than this many items off the public lists
export const REPORTS_PER_ADDRESS_PER_DAY = 10;
export const REPORTS_GLOBAL_PER_DAY = 2000; // keeps a flood from filling the database
export const NOTE_MAX = 1000;

const ALIASES = {
  harassment_or_hate: "harassment", hate: "harassment", harassment_hate: "harassment",
  illegal_content: "illegal", private: "private_person", author: "wrong_author",
  legal_request: "legal", court_order: "legal",
};

import { APPROVED, LISTING_RULE, LIST_REPORTS_TO_UNLIST, UNDECIDED, UNLISTED, isReported, listing, sourceCount } from "../shared/listing.js";
// A cycle with mirror.js (which imports this file); both sides use the other's names only inside
// functions, so the order of loading does not matter.
import { LIVE_GEN } from "./mirror.js";

const nowIso = () => new Date().toISOString();
const norm = (s) => String(s ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");

export function reportCategory(s) {
  const k = ALIASES[norm(s)] || norm(s);
  return REPORT_CATEGORIES.includes(k) ? k : null;
}

export function hideReason(s) {
  const k = ALIASES[norm(s)] || norm(s);
  return HIDE_REASONS.includes(k) ? k : null;
}

// ------------------------------------------------------------------ admin auth

async function sha(s) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s))));
}

// "ok", "unauthorized" or "disabled" (no ADMIN_TOKEN configured). Compares digests in constant time.
export async function checkAdmin(request, env) {
  const token = env?.ADMIN_TOKEN;
  if (!token) return "disabled";
  const m = /^Bearer\s+(\S+)\s*$/i.exec(request.headers.get("authorization") || "");
  if (!m) return "unauthorized";
  const [a, b] = await Promise.all([sha(m[1]), sha(token)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0 ? "ok" : "unauthorized";
}

// ------------------------------------------------------------------ revisions

const bumpStmt = (db, key) =>
  db
    .prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES (?1, '2', ?2) " +
        "ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(settings.value AS INTEGER) + 1 AS TEXT), updated_at = ?2"
    )
    .bind(key, nowIso());

export const bumpRev = (db) => bumpStmt(db, "rev");
export const bumpDrev = (db) => bumpStmt(db, "drev");

export async function readRev(db) {
  return Number(await db.prepare("SELECT value FROM settings WHERE key = 'rev'").first("value")) || 1;
}

// ------------------------------------------------------------------ hide / unhide / review

export async function hide(db, { gen, kind, id, reason }) {
  const at = nowIso();
  await db.batch([
    db
      .prepare(
        "INSERT INTO hidden (gen, kind, id, reason_code, created_at) VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT (gen, kind, id) DO UPDATE SET reason_code = excluded.reason_code"
      )
      .bind(gen, kind, id, reason, at),
    db.prepare("UPDATE items SET hidden = 1 WHERE gen = ? AND kind = ? AND id = ?").bind(gen, kind, id),
    bumpRev(db),
  ]);
  return { rev: await readRev(db) };
}

export async function unhide(db, { gen, kind, id }) {
  const res = await db.batch([
    db.prepare("DELETE FROM hidden WHERE gen = ? AND kind = ? AND id = ?").bind(gen, kind, id),
    db.prepare("UPDATE items SET hidden = 0 WHERE gen = ? AND kind = ? AND id = ?").bind(gen, kind, id),
    bumpRev(db),
  ]);
  return { removed: (res[0]?.meta?.changes || 0) > 0, rev: await readRev(db) };
}

// The owner's decision about the public lists (feed and sitemap), kept in items.reviewed:
// "approve" lists the item even when the automatic rule would not, "unlist" keeps it off the lists
// while its page stays reachable, "auto" hands the decision back to the automatic rule
// (web/shared/listing.js). Hiding is separate and always wins.
export const REVIEW_STATES = { approve: APPROVED, auto: UNDECIDED, unlist: UNLISTED };

// What POST /api/admin/review asks for: {state: "approve" | "unlist" | "auto"}, or the older
// {reviewed: true | false} (approve, auto). Neither field given means approve (the older
// `review v 12` command). null: not understood, and the route then changes nothing: a field that
// was sent but is empty, null or mistyped ({state: ""}, {reviewed: 0}) never approves an item,
// because approving overrides the automatic rule, the reports and an earlier unlist.
export function reviewState(body) {
  const b = body && typeof body === "object" ? body : {};
  if (Object.hasOwn(b, "state")) return typeof b.state === "string" && Object.hasOwn(REVIEW_STATES, b.state) ? b.state : null;
  if (!Object.hasOwn(b, "reviewed")) return "approve";
  if (b.reviewed === true || b.reviewed === "true") return "approve";
  if (b.reviewed === false || b.reviewed === "false") return "auto";
  return null;
}

export async function review(db, { gen, kind, id, state = "approve" }) {
  const res = await db.batch([
    db.prepare("UPDATE items SET reviewed = ? WHERE gen = ? AND kind = ? AND id = ?").bind(REVIEW_STATES[state] ?? UNDECIDED, gen, kind, id),
    bumpRev(db),
  ]);
  return { found: (res[0]?.meta?.changes || 0) > 0, rev: await readRev(db) };
}

export async function hiddenEntry(db, { gen, kind, id }) {
  const r = await db.prepare("SELECT reason_code, created_at FROM hidden WHERE gen = ? AND kind = ? AND id = ?").bind(gen, kind, id).first();
  return r ? { reason: r.reason_code, date: r.created_at } : null;
}

export async function listRemoved(db, limit = 500) {
  const { results } = await db
    .prepare("SELECT kind, id, reason_code, created_at FROM hidden ORDER BY created_at DESC, id DESC LIMIT ?")
    .bind(limit)
    .all();
  return results.map((r) => ({ kind: r.kind, id: r.id, reason: r.reason_code, date: String(r.created_at).slice(0, 10) }));
}

// ------------------------------------------------------------------ writes paused (BN-13)

export async function setPaused(db, paused) {
  await db
    .batch([
      db
        .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('writes_paused', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = ?2")
        .bind(paused ? "true" : "false", nowIso()),
      bumpRev(db),
    ]);
}

// The Worker var wins when it is "true"; otherwise the D1 row decides.
export const writesPaused = (env, settings) => env?.WRITES_PAUSED === "true" || settings?.writes_paused === "true";

// ------------------------------------------------------------------ reports

// How many different reporters named an item: a SQL expression for the item whose kind and id are
// the given SQL expressions (columns or placeholders). A reporter is a line (address_day_hash:
// metrics.js lineHash, the IPv4 address or the IPv6 /64, hashed with the day's salt), so changing
// the user agent or the address inside a /64 does not make a second reporter. Rows without a line
// (stored before migration 0004) count by their visitor hash instead.
// The salt changes every UTC day, so a hash only means something inside its own day: the same line
// has another hash tomorrow. Reporters are therefore counted per UTC day (of created_at) and the
// number is the highest single day. One line reporting the same item day after day stays one
// reporter and can never take an item off the lists alone. Limits: two different visitors who
// report on two different days count as one, everyone behind one shared address counts as one, and
// someone with two networks on the same day counts as two.
// kind and id each appear once, so two placeholders bind as (kind, id). 0 without reports.
const REPORTER_KEY = (r) => `COALESCE(NULLIF(${r}.address_day_hash, ''), ${r}.reporter_day_hash)`;
export const REPORTERS_SQL = (kind, id, r = "r") =>
  `COALESCE((SELECT COUNT(DISTINCT ${REPORTER_KEY(r)}) AS n FROM reports ${r} WHERE ${r}.kind = ${kind} AND ${r}.item_id = ${id} ` +
  `GROUP BY substr(${r}.created_at, 1, 10) ORDER BY n DESC LIMIT 1), 0)`;
// True for an item that counts as reported (LIST_REPORTS_TO_UNLIST different reporters). The
// number is a constant of the code, never input.
export const REPORTED_SQL = (kind, id, r = "r") => `(${REPORTERS_SQL(kind, id, r)} >= ${Number(LIST_REPORTS_TO_UNLIST)})`;

// { ok: true, crossed } or { limited: true }; crossed says this report is the one that made the
// item count as reported (it had fewer than LIST_REPORTS_TO_UNLIST different reporters on any one
// day before and has that many now), which is when the public lists change. The
// reporter is a daily visitor hash and the address a daily hash of the line (metrics.js lineHash:
// the IPv4 address or the IPv6 /64), never an IP. The caller checks that the item exists. Once
// the day's ceiling is reached, the first report on an item nobody reported today is still
// taken, so a flood cannot close the takedown channel (that is at most one more row per item).
export async function addReport(db, { gen, kind, id, category, note, reporter, address = null }) {
  const day = nowIso().slice(0, 10);
  const [mine, fromAddress, all, onItem, before] = await db.batch([
    db.prepare("SELECT COUNT(*) AS n FROM reports WHERE reporter_day_hash = ? AND created_at >= ?").bind(reporter, day),
    db.prepare("SELECT COUNT(*) AS n FROM reports WHERE address_day_hash = ? AND created_at >= ?").bind(address ?? "", day),
    db.prepare("SELECT COUNT(*) AS n FROM reports WHERE created_at >= ?").bind(day),
    db.prepare("SELECT COUNT(*) AS n FROM reports WHERE kind = ? AND item_id = ? AND created_at >= ?").bind(kind, id, day),
    db.prepare(`SELECT ${REPORTERS_SQL("?", "?")} AS n`).bind(kind, id),
  ]);
  if (
    (mine.results[0]?.n || 0) >= REPORTS_PER_DAY ||
    (address && (fromAddress.results[0]?.n || 0) >= REPORTS_PER_ADDRESS_PER_DAY) ||
    ((all.results[0]?.n || 0) >= REPORTS_GLOBAL_PER_DAY && (onItem.results[0]?.n || 0) > 0)
  ) {
    return { limited: true };
  }
  // Counted again after the insert, in the same batch: of two reports that arrive together, at
  // least one sees the threshold crossed.
  const [, after] = await db.batch([
    db
      .prepare("INSERT INTO reports (gen, kind, item_id, category, note, created_at, reporter_day_hash, address_day_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(gen, kind, id, category, String(note || "").slice(0, NOTE_MAX), nowIso(), reporter, address),
    db.prepare(`SELECT ${REPORTERS_SQL("?", "?")} AS n`).bind(kind, id),
  ]);
  return { ok: true, crossed: !isReported(before.results[0]?.n) && isReported(after.results[0]?.n) };
}

// ------------------------------------------------------------------ the owner's reading list

// Reports, newest first, with how many reports the same item has, from how many different
// reporters (REPORTERS_SQL: the item counts as reported from LIST_REPORTS_TO_UNLIST on) and
// whether it is hidden.
// Never the reporter or address hashes.
export async function listReports(db, limit = 100) {
  const { results } = await db
    .prepare(
      `SELECT r.id AS report_id, r.gen, r.kind, r.item_id, r.category, r.note, r.created_at,
         (SELECT COUNT(*) FROM reports x WHERE x.kind = r.kind AND x.item_id = r.item_id) AS reports_for_item,
         ${REPORTERS_SQL("r.kind", "r.item_id", "y")} AS reporters_for_item,
         EXISTS (SELECT 1 FROM hidden h WHERE h.kind = r.kind AND h.id = r.item_id) AS hidden
       FROM reports r ORDER BY r.created_at DESC, r.id DESC LIMIT ?`
    )
    .bind(limit)
    .all();
  return results.map((r) => ({
    report_id: r.report_id, gen: r.gen, kind: r.kind, id: r.item_id, category: r.category, note: r.note || "", created_at: r.created_at,
    path: `/${r.kind}/${r.item_id}`, reports_for_item: r.reports_for_item, reporters_for_item: r.reporters_for_item, hidden: !!r.hidden,
  }));
}

// Checks and promises the automatic rule keeps off the public lists (or that enough different
// visitors reported, REPORTED_SQL) and the owner has not decided yet: the borderline ones, to
// approve or to leave. Only rows of the current generation (LIVE_GEN, like the feed and the
// sitemap): an item of an older generation is on no public list, so there is nothing to decide. A check that is still
// provisional is not here; it gets its answer when its transaction is final. reason says why it is
// not listed: verdict, sources, language or reported. verdict is the check's verdict or the
// promise's status, claim the check's claim or the promise's text. A row whose listed flag was not
// computed by the current rule yet (right after a deploy, until the cron has been round) is not
// here: nothing is known about it. Nor is a row whose stored flag says "not listed" while the rule
// lists it and nobody reported it: there is nothing to decide, the stored flag is out of date and
// the cron corrects it (mirror.js auditListing).
// Two bound parameters: LISTING_RULE and the limit.
export async function listQueue(db, limit = 100) {
  const { results } = await db
    .prepare(
      `SELECT i.gen, i.kind, i.id, i.status, i.provisional, i.created_at, i.data,
         ${REPORTED_SQL("i.kind", "i.id")} AS reported
       FROM items i
       WHERE i.kind IN ('v', 'p') AND i.reviewed = 0 AND (i.kind = 'p' OR i.provisional = 0) AND i.hidden = 0
         AND NOT EXISTS (SELECT 1 FROM hidden h WHERE h.gen = i.gen AND h.kind = i.kind AND h.id = i.id)
         AND ${LIVE_GEN}
         AND ((i.listed = 0 AND i.listed_rule = ?) OR ${REPORTED_SQL("i.kind", "i.id", "r2")})
       ORDER BY i.id DESC, i.kind DESC LIMIT ?`
    )
    .bind(LISTING_RULE, limit)
    .all();
  const out = [];
  for (const r of results) {
    let d = {};
    try {
      d = JSON.parse(r.data) || {};
    } catch {
      d = {};
    }
    if (!d || typeof d !== "object") d = {};
    const auto = listing(r);
    const reported = !!r.reported;
    if (auto.listed && !reported) continue;
    out.push({
      kind: r.kind, gen: r.gen, id: r.id, verdict: r.status, claim: String((r.kind === "p" ? d.text : d.claim) || ""), created_at: r.created_at,
      path: `/${r.kind}/${r.id}`, reason: auto.listed ? "reported" : auto.reason, sources: r.kind === "v" ? sourceCount(d.sources) : 0, reported,
    });
  }
  return out;
}
