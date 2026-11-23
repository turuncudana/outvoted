// Launch metrics (BN-12): an events table fed by the client beacon (POST /api/e), the pages and
// cards the Worker serves and verified ingests, plus the aggregates behind the public /stats
// page. Never stores raw IPs: visitors are sha-256(IP, user agent, daily salt), and old salts are
// deleted by the cron.

import { RETENTION } from "../shared/copy.js";
import { VISIBLE_GEN } from "./mirror.js";

export const EVENT_TYPES = ["page_view", "share_click", "check_submitted", "check_accepted", "check_no_majority", "check_error", "card_fetch"];
// What the browser may send (web/src: app.js, submit.js, views/share-ui.js); web/test/router.test.mjs
// (track C) checks that the website sends exactly these. The Worker records the rest itself, so
// nothing is counted twice: page_view when it serves /v/<id> or /p/<id> (it sees ?r= and the
// referrer on arrival, so the app's own page_view for an item page is dropped), card_fetch from
// the image route, and check_accepted, check_no_majority and a failed transaction's check_error
// from a verified /api/ingest. The app's page_view counts every other arrival (/, /promises, /how,
// /stats, /t/<hash>), which the asset layer serves without the Worker. The browser's check_error
// covers only writes that never produced a transaction.
export const CLIENT_EVENT_TYPES = ["page_view", "share_click", "check_submitted", "check_error"];
export const SHARE_CODES = ["xr", "xp", "fb", "th", "wa", "tg", "sh", "cp"];
// Caps on the events table, so plain GETs and beacons cannot fill it (or the public stats):
// per visitor (address + user agent) and day, per address and day whatever its user agent, and a
// ceiling for the whole site. Events the Worker derives from a verified transaction (ingest) are
// not capped: the chain bounds those. The address count lives in this isolate's memory (the table
// has no address column); the visitor cap and the ceiling are counted in D1.
export const EVENTS_PER_VISITOR_DAY = 500;
export const EVENTS_PER_ADDRESS_DAY = 1000;
export const EVENTS_GLOBAL_PER_DAY = 200000;
// Events older than this are deleted by the cron (the stats window is 30 days); reports are kept
// a year. The privacy page states both.
export const EVENT_RETENTION_DAYS = RETENTION.events_days;
export const REPORT_RETENTION_DAYS = RETENTION.reports_days;
const CAPPED_TYPES = new Set(["page_view", "share_click", "check_submitted", "check_error", "card_fetch"]);

const nowIso = () => new Date().toISOString();
const toHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

// ------------------------------------------------------------------ channels

const CRAWLERS = [
  [/Twitterbot/i, "x"],
  [/WhatsApp/i, "wa"],
  [/TelegramBot/i, "tg"],
  [/Discordbot/i, "discord"],
  [/facebookexternalhit|Facebot|meta-externalagent/i, "fb"],
  [/Slackbot/i, "slack"],
  [/LinkedInBot/i, "linkedin"],
  [/bot\b|crawler|spider|preview/i, "bot"],
];

export function crawlerOf(ua) {
  const s = String(ua || "");
  for (const [re, tag] of CRAWLERS) if (re.test(s)) return tag;
  return null;
}

const REFERRERS = [
  [/(^|\.)(t\.co|x\.com|twitter\.com)$/, "x"],
  [/(^|\.)whatsapp\.(com|net)$|^wa\.me$/, "wa"],
  [/(^|\.)(t\.me|telegram\.org|telegram\.me)$/, "tg"],
  [/(^|\.)(facebook\.com|fb\.com|instagram\.com)$/, "fb"],
  [/(^|\.)threads\.(com|net)$/, "th"],
  [/(^|\.)discord(app)?\.com$/, "discord"],
  [/(^|\.)reddit\.com$/, "reddit"],
  [/(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|yandex\.[a-z.]+)$/, "search"],
];

// A ?r= code (xr, xp, fb, th, wa, tg, sh, cp) wins; else the referrer's site, grouped for known sites. Any
// other site is "other": a Referer header is whatever the sender likes, and the public stats
// list channels by name.
export function channelOf(value, ownHost = "") {
  const v = String(value || "").trim().toLowerCase();
  if (!v) return "direct";
  if (SHARE_CODES.includes(v)) return v;
  let hostName = v;
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(v)) {
    try {
      hostName = new URL(v).hostname;
    } catch {
      return "other";
    }
  }
  hostName = hostName.replace(/^www\./, "");
  if (!/^[a-z0-9.-]{1,80}$/.test(hostName)) return "other";
  if (ownHost && hostName === String(ownHost).toLowerCase().replace(/^www\./, "")) return "direct";
  for (const [re, tag] of REFERRERS) if (re.test(hostName)) return tag;
  return "other";
}

// ------------------------------------------------------------------ visitors

let saltCache = { day: "", value: "" };
let addressCounts = { day: "", map: new Map() };
let globalCount = { day: "", n: 0, at: 0 };
let prunedDay = "";
export const resetMetricsState = () => {
  saltCache = { day: "", value: "" };
  addressCounts = { day: "", map: new Map() };
  globalCount = { day: "", n: 0, at: 0 };
  prunedDay = "";
};

async function dailySalt(db) {
  const day = nowIso().slice(0, 10);
  if (saltCache.day === day && saltCache.value) return saltCache.value;
  const fresh = toHex(crypto.getRandomValues(new Uint8Array(16)));
  await db.prepare("INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)").bind(`salt:${day}`, fresh, nowIso()).run();
  const value = (await db.prepare("SELECT value FROM settings WHERE key = ?").bind(`salt:${day}`).first("value")) || fresh;
  saltCache = { day, value };
  return value;
}

// Only the header Cloudflare's edge sets: X-Forwarded-For is whatever the client sends. Without
// it (a local run), every request counts as one address.
const clientIp = (request) => request.headers.get("cf-connecting-ip") || "";

export async function visitorHash(db, request) {
  const ua = request.headers.get("user-agent") || "";
  const salt = await dailySalt(db);
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${clientIp(request)}\n${ua}\n${salt}`));
  return toHex(new Uint8Array(buf)).slice(0, 32);
}

// The network address alone (no user agent), hashed with the same daily salt: caps what one
// address can do however often it changes its user agent. Never the IP itself.
export async function addressHash(db, request) {
  const salt = await dailySalt(db);
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`address\n${clientIp(request)}\n${salt}`));
  return toHex(new Uint8Array(buf)).slice(0, 32);
}

// The line a request comes from. An IPv6 subscriber owns at least a /64 and can pick a new source
// address for every request, so for IPv6 only the first 64 bits count. IPv4 (also written as an
// IPv4-mapped IPv6 address) stays the whole address. Text that is no address is used as it is.
export function lineOf(ip) {
  const s = String(ip || "").trim().toLowerCase().replace(/%.*$/, "");
  if (!s.includes(":")) return s;
  const mapped = /^(?:::ffff:|0{1,4}(?::0{1,4}){4}:ffff:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (mapped) return mapped[1];
  const halves = s.split("::");
  if (halves.length > 2) return s;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  // A dotted quad at the end stands for two groups.
  const tailGroups = tail.length + (tail.length && tail[tail.length - 1].includes(".") ? 1 : 0);
  const groups = halves.length === 2 ? [...head, ...Array(Math.max(0, 8 - head.length - tailGroups)).fill("0"), ...tail] : head;
  if (groups.length < 4 || groups.slice(0, 4).some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return s;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

// Like addressHash, but per line (lineOf): what the relay's and the reports' per address limits
// are keyed on.
export async function lineHash(db, request) {
  const salt = await dailySalt(db);
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`line\n${lineOf(clientIp(request))}\n${salt}`));
  return toHex(new Uint8Array(buf)).slice(0, 32);
}

// Deletes every salt but today's, so yesterday's hashes can no longer be recomputed.
export async function dropOldSalts(db) {
  await db.prepare("DELETE FROM settings WHERE key LIKE 'salt:%' AND key < ?").bind(`salt:${nowIso().slice(0, 10)}`).run();
}

// ------------------------------------------------------------------ recording

// The events table keeps its lang column for older rows, but nothing records a language any more:
// the product is English only (a beacon's lang field is ignored).
export async function recordEvent(db, request, ev, { visitor } = {}) {
  if (!EVENT_TYPES.includes(ev.type)) return false;
  const v = visitor || (request ? await visitorHash(db, request) : null);
  const capped = !!request && CAPPED_TYPES.has(ev.type);
  if (capped && !(await underCaps(db, request))) return false;
  const day = nowIso().slice(0, 10);
  // The per-visitor cap is part of the insert itself, so parallel requests cannot pass it.
  const res = await db
    .prepare(
      "INSERT INTO events (ts, type, channel, gen, kind, item_id, country, visitor_day_hash) SELECT ?, ?, ?, ?, ?, ?, ?, ?8 " +
        "WHERE ?9 = 0 OR (SELECT COUNT(*) FROM events WHERE visitor_day_hash = ?8 AND ts >= ?10) < ?11"
    )
    .bind(
      nowIso(),
      ev.type,
      ev.channel ?? null,
      ev.gen ?? null,
      ev.kind === "v" || ev.kind === "p" ? ev.kind : null,
      Number.isSafeInteger(ev.id) ? ev.id : null,
      request?.cf?.country ? String(request.cf.country).slice(0, 2) : null,
      v,
      capped && v ? 1 : 0,
      day,
      EVENTS_PER_VISITOR_DAY
    )
    .run();
  const stored = (res?.meta?.changes ?? 1) > 0;
  if (stored && capped) globalCount.n++;
  return stored;
}

// The per-address count (this isolate's memory) and the site's daily ceiling (counted in D1 at
// most once a minute, then kept up to date locally).
async function underCaps(db, request) {
  const day = nowIso().slice(0, 10);
  if (globalCount.day !== day || Date.now() - globalCount.at > 60000) {
    const n = await db.prepare("SELECT COUNT(*) AS n FROM events WHERE ts >= ?").bind(day).first("n");
    globalCount = { day, n: Number(n) || 0, at: Date.now() };
  }
  if (globalCount.n >= EVENTS_GLOBAL_PER_DAY) return false;
  if (addressCounts.day !== day) addressCounts = { day, map: new Map() };
  const key = await addressHash(db, request);
  const used = addressCounts.map.get(key) || 0;
  if (used >= EVENTS_PER_ADDRESS_DAY) return false;
  if (!used && addressCounts.map.size >= 20000) addressCounts.map.delete(addressCounts.map.keys().next().value);
  addressCounts.map.set(key, used + 1);
  return true;
}

// Once a day (per isolate), from the cron: forget events, relay rows and reports past their retention.
export async function pruneOld(db, { force = false } = {}) {
  const day = nowIso().slice(0, 10);
  if (!force && prunedDay === day) return false;
  const before = (days) => new Date(Date.now() - days * 86400e3).toISOString();
  await db.batch([
    db.prepare("DELETE FROM events WHERE ts < ?").bind(before(EVENT_RETENTION_DAYS)),
    db.prepare("DELETE FROM reports WHERE created_at < ?").bind(before(REPORT_RETENTION_DAYS)),
    db.prepare("DELETE FROM relay WHERE created_at < ?").bind(before(EVENT_RETENTION_DAYS)),
  ]);
  prunedDay = day;
  return true;
}

// The beacon: validates, then records under the caps above (recordEvent). A share_click's channel
// is one of the share codes; a page_view's is a share code or a known site, else "other".
export async function recordClientEvent(db, request, body, ownHost) {
  const type = String(body?.type || "");
  if (!CLIENT_EVENT_TYPES.includes(type)) return { error: "bad_type" };
  // An item page was counted when the Worker served it; a crawler that runs scripts is no visit.
  if (type === "page_view" && (body?.kind || body?.id || crawlerOf(request.headers.get("user-agent")))) return { dropped: true };
  const id = Number(body?.id);
  const visitor = await visitorHash(db, request);
  const given = String(body?.channel || "").trim().toLowerCase();
  const channel =
    type === "page_view" ? (given ? channelOf(given, ownHost) : "direct") : SHARE_CODES.includes(given) ? given : null;
  const stored = await recordEvent(
    db,
    request,
    {
      type,
      kind: body?.kind,
      id: Number.isSafeInteger(id) && id > 0 ? id : null,
      // A visit without a share code or another site's referrer is "direct", as the Worker records it.
      channel,
      gen: typeof body?.gen === "string" && /^[a-z0-9_-]{1,16}$/i.test(body.gen) ? body.gen : null,
    },
    { visitor }
  );
  return stored ? { ok: true } : { dropped: true };
}

// ------------------------------------------------------------------ aggregates for /stats

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos), hi = Math.ceil(pos);
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo));
}
const rate = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : null);
const secs = (ms) => (ms === null || ms === undefined ? null : Math.round(ms / 100) / 10);

// The numbers behind the public /stats page (the shape web/src/views/stats.js reads). Rates are
// 0..1 or null when there is nothing to divide by; times are seconds. Rates and times cover the
// last `days` days; counts are all time. Visitors are daily hashes, so a person who comes back
// on another day counts again (approximate, like requesters: one browser key each).
//   liveFirst: liveFirstId(ctx), so only generations the site serves count.
//   totals: {checks, promises, verdicts} as /api/stats reports them (they include items the
//   mirror has not read yet).
export async function computeMetrics(db, { days = 30, liveFirst = Number.MAX_SAFE_INTEGER, totals = null } = {}) {
  const since = new Date(Date.now() - days * 86400e3).toISOString();
  const q = (sql, ...args) => db.prepare(sql).bind(...args);
  const checks = `i.kind = 'v' AND ${VISIBLE_GEN}`;
  const [perDay, requesters, timings, byType, shares, visits, cards, labels, panel, removals, reports, sharers, instant] = await db.batch([
    q(`SELECT substr(i.created_at, 1, 10) AS day, COUNT(*) AS n FROM items i WHERE i.created_at >= ? AND ${checks} GROUP BY day ORDER BY day`, since, liveFirst),
    // Requesters: whoever created a check or sent a check transaction the Worker verified
    // (repeated requests the contract answered with an existing check included).
    q(
      `SELECT COUNT(*) AS all_time, COALESCE(SUM(recent), 0) AS recent FROM (
         SELECT a, MAX(at >= ?) AS recent FROM (
           SELECT i.actor AS a, i.created_at AS at FROM items i WHERE i.actor IS NOT NULL AND ${checks}
           UNION ALL
           SELECT lower(t.sender) AS a, t.created_at AS at FROM txs t WHERE t.sender IS NOT NULL AND t.method IN ('check_post', 'check_claim')
         ) GROUP BY a)`,
      since, liveFirst
    ),
    // Time to verdict: the transactions that created checks (repeat requests answered from an
    // existing check are the instant answers, counted apart).
    q(
      `SELECT t.queue_ms, t.exec_ms FROM txs t JOIN items i ON i.gen = t.gen AND i.kind = t.kind AND i.id = t.id AND i.tx_hash = t.hash
       WHERE t.method IN ('check_post', 'check_claim') AND t.exec_ms IS NOT NULL AND t.error IS NULL AND t.created_at >= ? AND ${checks}
       ORDER BY t.created_at DESC LIMIT 5000`,
      since, liveFirst
    ),
    q("SELECT type, COUNT(*) AS n, COUNT(DISTINCT visitor_day_hash) AS visitors FROM events WHERE ts >= ? GROUP BY type", since),
    q("SELECT channel, COUNT(*) AS n FROM events WHERE type = 'share_click' AND ts >= ? GROUP BY channel", since),
    q("SELECT channel, COUNT(*) AS n FROM events WHERE type = 'page_view' AND ts >= ? GROUP BY channel", since),
    q("SELECT channel, COUNT(*) AS n FROM events WHERE type = 'card_fetch' AND ts >= ? GROUP BY channel", since),
    q(`SELECT COUNT(*) AS n, COALESCE(SUM(i.status = 'UNVERIFIABLE'), 0) AS unverifiable FROM items i WHERE ${checks}`, liveFirst),
    q(
      `SELECT COUNT(*) AS n, SUM(COALESCE(json_extract(i.jury, '$.disagreed'), 0) > 0) AS dissent,
         SUM(COALESCE(json_extract(i.jury, '$.rounds_count'), 1) > 1) AS revote FROM items i WHERE i.jury IS NOT NULL AND ${checks}`,
      liveFirst
    ),
    q("SELECT COUNT(*) AS n FROM hidden"),
    q("SELECT COUNT(*) AS n FROM reports WHERE created_at >= ?", since),
    q(
      "SELECT COUNT(*) AS n FROM (SELECT visitor_day_hash FROM events WHERE ts >= ? AND type IN ('check_submitted', 'share_click') " +
        "GROUP BY visitor_day_hash HAVING SUM(type = 'check_submitted') > 0 AND SUM(type = 'share_click') > 0)",
      since
    ),
    q(`SELECT COALESCE(SUM(i.requests), 0) AS requests, COUNT(*) AS items FROM items i WHERE ${checks}`, liveFirst),
  ]);

  const total = timings.results.map((r) => (r.queue_ms ?? 0) + r.exec_ms).sort((a, b) => a - b);
  const queue = timings.results.map((r) => r.queue_ms).filter(Number.isFinite).sort((a, b) => a - b);
  const exec = timings.results.map((r) => r.exec_ms).sort((a, b) => a - b);
  const types = Object.fromEntries(byType.results.map((r) => [r.type, { events: r.n, visitors: r.visitors }]));
  const vis = (type) => types[type]?.visitors || 0;
  const shareBy = Object.fromEntries(shares.results.map((r) => [r.channel || "unknown", r.n]));
  const visitBy = Object.fromEntries(visits.results.map((r) => [r.channel || "direct", r.n]));
  const allChecks = labels.results[0]?.n || 0;
  const allNee = labels.results[0]?.unverifiable || 0;
  const p0 = panel.results[0] || {};
  const inst = instant.results[0] || {};
  const verdicts = { TRUE: 0, FALSE: 0, MISLEADING: 0, UNVERIFIABLE: 0, ...(totals?.verdicts || {}) };

  return {
    updated_at: nowIso(),
    window_days: days,
    checks: totals ? totals.checks : allChecks,
    promises: totals ? totals.promises : null,
    verdicts,
    unique_requesters: requesters.results[0]?.all_time || 0,
    unique_requesters_window: requesters.results[0]?.recent || 0,
    checks_per_day: perDay.results.map((r) => ({ day: r.day, checks: r.n })),
    time_to_verdict: {
      samples: total.length,
      median_s: secs(quantile(total, 0.5)),
      p90_s: secs(quantile(total, 0.9)),
      queue_median_s: secs(quantile(queue, 0.5)),
      queue_p90_s: secs(quantile(queue, 0.9)),
      exec_median_s: secs(quantile(exec, 0.5)),
      exec_p90_s: secs(quantile(exec, 0.9)),
    },
    share_rate: rate(sharers.results[0]?.n || 0, vis("check_submitted")), // requesters who share
    share_action_rate: rate(vis("share_click"), vis("page_view")), // visitors who share
    conversion: rate(vis("check_submitted"), vis("page_view")), // visitors who ask the panel
    visits_per_share: Object.fromEntries(SHARE_CODES.map((c) => [c, rate(visitBy[c] || 0, shareBy[c] || 0)])),
    shares_by_channel: shareBy,
    visits_by_channel: visitBy,
    card_fetches_by_channel: Object.fromEntries(cards.results.map((r) => [r.channel || "browser", r.n])),
    not_enough_evidence_rate: rate(allNee, allChecks),
    dissent_rate: rate(p0.dissent || 0, p0.n || 0),
    revote_rate: rate(p0.revote || 0, p0.n || 0),
    instant_answer_rate: rate(Math.max(0, (inst.requests || 0) - (inst.items || 0)), inst.requests || 0),
    removals: removals.results[0]?.n || 0,
    reports: reports.results[0]?.n || 0,
    events: types,
  };
}
