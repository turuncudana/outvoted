// HTTP routes of the Worker (docs/v2-spec.md section 4): the JSON API, item pages with
// server-rendered meta, article and boot JSON, share cards, /t/<hash>, the sitemap and the cron.
//
// Everything Cloudflare-specific arrives through `deps` (built in index.js): config (web/config.js),
// jury (web/worker/jury.js), cards (web/worker/card.js), cache() (caches.default), and optionally
// fetch, chain and log for tests. So node:test drives this module with stubs.

import { PAGE_META, PRODUCT_NAME, votesLost } from "../shared/copy.js";
import {
  STUDIO_RPC, cronLimiter, explorerLimiter, genOfAddress, ingestLimiter, isTimeoutStatus, makeChain, networkProfile, nodeStalledMs, queuePosition,
  readLimiter, readTx, txLimiter,
} from "./chain.js";
import {
  ITEM_LANG, LIVE_GEN, LIVE_SLACK, MISSING_MEMO_MS, ROW_COLS, SLACK_PER_MINUTE, VISIBLE_GEN, claimKey, contractOf, devOverrides, genForId, getRow, guessProvisional, ingest,
  isGone, isUnknownTx, knownLatest, latestIds, liveFirstId, liveGeneration, liveRead, loadContext, normalizeDict, nowIso, parseJson, refreshListing, auditListing, rememberUnknownTx,
  resetMirrorState, runCron, statusOfDict, toItem,
} from "./mirror.js";
import {
  REPORTED_SQL, addReport, bumpDrev, checkAdmin, hide, hideReason, listRemoved, listQueue, listReports, reportCategory, review, reviewState, setPaused, unhide, writesPaused,
} from "./moderation.js";
import {
  SHARE_CODES, channelOf, computeMetrics, crawlerOf, dropOldSalts, pruneOld, lineHash, recordClientEvent, recordEvent, resetMetricsState, visitorHash,
} from "./metrics.js";
import { relayAdmin, relayCron, relayHealth, relayPublic, relayRequest, resetRelayState } from "./relay.js";
import * as ssr from "./ssr.js";
import { publiclyListed } from "../shared/listing.js";

const HASH_RE = /^0x[0-9a-f]{64}$/;
const PROMISE_STATUSES = new Set(["OPEN", "KEPT", "BROKEN", "UNCLEAR"]);
const YEAR = 31536000;

const posInt = (x) => {
  if (x === null || x === undefined || x === "") return null;
  const n = Number(x);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

// ------------------------------------------------------------------ app (per request)

// The network (web/config.js NETWORK) picks the RPC, the explorer and the transaction shapes
// (web/shared/networks.js). env.RPC_URL and env.EXPLORER_API (both optional, local testing only)
// point the reads at another endpoint of the same kind, for example a dead host to check that pages still render from D1. Like DEV_GEN and
// DEV_CONTRACT they apply only with ALLOW_DEV_OVERRIDES = "true" (mirror.js devOverrides).
export function makeApp(env, deps = {}, { request = null, ctx = null, cron = false } = {}) {
  const url = request ? new URL(request.url) : null;
  const origin = url ? url.origin : "";
  const site = String(env.SITE_ORIGIN || origin || "").replace(/\/+$/, "");
  const log = deps.log || ((line) => console.log(line));
  const limiter = deps.limiter !== undefined ? deps.limiter : cron ? cronLimiter : readLimiter;
  const dev = devOverrides(env);
  const live = liveGeneration(deps.config || {}, env);
  const chain =
    deps.chain ||
    makeChain({
      network: live.network, rpcUrl: (dev && env.RPC_URL) || undefined, explorerUrl: (dev && env.EXPLORER_API) || undefined, fetchFn: deps.fetch, log, limiter,
      txLimiter: cron ? null : txLimiter, explorerLimiter: cron ? null : explorerLimiter,
    });
  const waitUntil = (p) => {
    const safe = Promise.resolve(p).catch((e) => log(JSON.stringify({ background_error: String(e?.message || e) })));
    if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(safe);
    return safe;
  };
  let memo = null;
  let cache = null;
  try {
    cache = deps.cache ? deps.cache() : globalThis.caches?.default || null;
  } catch {
    cache = null;
  }
  return {
    env, deps, request, url, origin, site, chain, live, log, waitUntil, cache,
    db: env.DB,
    jury: typeof deps.jury === "function" ? deps.jury : null,
    cards: deps.cards || null,
    showSetup: env.SHOW_MODEL_SETUP === "true",
    ingestLimiter: deps.limiter !== undefined ? deps.limiter : ingestLimiter,
    rawContract: dev && env.DEV_GEN && env.DEV_CONTRACT ? env.DEV_CONTRACT : deps.config?.CONTRACT || null,
    context(probe) {
      if (probe) return loadContext(env.DB, live, probe, log);
      return (memo ||= loadContext(env.DB, live, null, log));
    },
    event(ev) {
      return waitUntil(recordEvent(env.DB, request, ev));
    },
  };
}

// chain_id, rpc and explorer are the live network's (web/shared/networks.js); fees says that a write
// there needs a funded sender, which a browser's throwaway key is not.
// contract is the checks contract (or the only one); contracts names both parts of the product (the
// same address twice with one contract). relay says whether the Worker sends writes for visitors
// and whether it would take one now; proof is what a maker proof must name (null without fees).
// contract_missing: the chain answers "contract not found" for this generation's contract (the
// cron noticed; mirror.js "generations that left the chain"). The site then shows the "network is
// being upgraded" banner and sends no new request; everything mirrored still renders.
export function publicConfig(app, ctx) {
  const net = networkProfile(app.live.network);
  const contract = app.rawContract || app.live.address || null;
  const promises = app.live.address_p || contract;
  return {
    site_origin: app.site,
    product: PRODUCT_NAME,
    network: app.live.network,
    network_label: net.label,
    chain_id: net.chain_id ?? null,
    rpc: net.rpc,
    explorer: net.explorer,
    fees: !!net.fees,
    contract,
    contracts: { checks: contract, promises },
    gen: app.live.gen,
    contract_missing: isGone(ctx, app.live.gen),
    mention_genlayer: app.env.MENTION_GENLAYER === "true",
    show_model_setup: app.showSetup,
    writes_paused: writesPaused(app.env, ctx?.settings),
    relay: relayPublic(app, ctx),
    proof: net.fees && promises
      ? { chain_id: Number(app.env.PROOF_CHAIN_ID) || net.chain_id, contract: String(promises).toLowerCase() }
      : null,
  };
}

// ------------------------------------------------------------------ responses and cache

const JSON_HEADERS = { "content-type": "application/json", "x-robots-tag": "noindex" };
export function json(body, status = 200, headers = {}) {
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { ...JSON_HEADERS, ...headers } });
}
const fail = (status, error, message, headers = {}) => json(message ? { error, message } : { error }, status, headers);
const NO_STORE = { "cache-control": "no-store" };
const UNAVAILABLE_HEADERS = { "retry-after": "30", "cache-control": "no-store" };
const unavailableJson = () =>
  fail(503, "unavailable", "GenLayer's test network is busy. Try again in a moment.", UNAVAILABLE_HEADERS);

// Cache keys live under /__cache on the request's origin; the stored copy carries the edge TTL,
// and the browser TTL travels in x-browser-cache-control.
export function cacheKey(app, path, params = {}) {
  const u = new URL(`${app.origin || "https://worker.invalid"}/__cache${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  return new Request(u.toString());
}

async function fromCache(app, key) {
  if (!app.cache) return null;
  try {
    const hit = await app.cache.match(key);
    if (!hit) return null;
    const res = new Response(hit.body, hit);
    const browser = res.headers.get("x-browser-cache-control");
    res.headers.delete("x-browser-cache-control");
    if (browser) res.headers.set("cache-control", browser);
    // The cache adds Age (and its own status) to what it returns. Age counts from when the edge
    // copy was stored, which can be far beyond the browser lifetime set here, and a browser would
    // then treat the answer as expired on arrival.
    res.headers.delete("age");
    res.headers.delete("cf-cache-status");
    res.headers.set("x-cache", "hit");
    return res;
  } catch {
    return null;
  }
}

function toCache(app, key, res, edgeSeconds) {
  if (!app.cache || !(edgeSeconds > 0) || res.status !== 200) return;
  try {
    const copy = new Response(res.clone().body, res);
    copy.headers.set("x-browser-cache-control", res.headers.get("cache-control") || "no-store");
    copy.headers.set("cache-control", `public, max-age=${edgeSeconds}`);
    app.waitUntil(app.cache.put(key, copy));
  } catch {
    /* the cache is an optimisation only */
  }
}

// Edge and browser lifetimes for an item (BN-06 (4)).
export function itemTtl(item) {
  if (item.provisional) return { edge: 30, browser: 30 };
  if (item.kind === "p" && item.status === "OPEN") return { edge: 3600, browser: 60 };
  if (item.kind === "v") return { edge: YEAR, browser: 300 };
  return { edge: 86400, browser: 300 };
}

// ------------------------------------------------------------------ items

// gone: the generations that left the chain (ctx.gone). An item of one of them links the chain
// explorer's page of its contract, the one place that still shows it.
function buildItem(app, row, gen, gone = null) {
  // An item links the explorer of the network its own generation lives on.
  const net = networkProfile(gen?.network || app.live.network);
  const archived = !!gen && !!gone && Object.hasOwn(gone, gen.gen);
  return toItem(row, { gen, showSetup: app.showSetup, explorer: net.explorer, archived, archive: archived ? net.chain_explorer || "" : "" });
}

// A row built from a live read, before the upsert lands. `base` is the stale mirrored row.
function rowFromDict(gen, kind, dict, base = null) {
  const d = normalizeDict(kind, dict);
  const status = statusOfDict(kind, d);
  const when = kind === "p" ? d.settled_at || d.last_try_at || d.created_at : d.created_at;
  return {
    ...(base || {}),
    gen: gen.gen, kind, id: Number(d.id), data: JSON.stringify(d), status, lang: ITEM_LANG,
    tx_hash: base?.tx_hash ?? null, settle_tx_hash: base?.settle_tx_hash ?? null, jury: base?.jury ?? null,
    provisional: base && base.status === status ? base.provisional : guessProvisional(when),
    hidden: 0, reviewed: base?.reviewed ?? 0, requests: base?.requests ?? 1, post_id: kind === "v" ? d.post_id : "",
  };
}

const NOT_FOUND = { status: 404, error: "not_found" };
const UNAVAILABLE = { status: 503, error: "unavailable" };
const NOT_FOUND_CACHE = "public, max-age=10";

// Counts confirmed by stats() within this window are trusted for a 404 without a contract read.
export const COUNT_FRESH_MS = 10 * 60e3;

// Not mirrored yet: 404 only when the id is above the known count. Far above a recently
// confirmed count (or outside a closed generation) that costs nothing; the margin grows with the
// count's age, so items created since the last stats() call are still read. Otherwise one
// (deduplicated) contract read decides, and 503 when the chain cannot answer. A stale count
// (the cron cannot reach Studio) never turns into a 404 on its own.
// The contract's "no such id" is remembered for a minute in two places: in the isolate (mirror.js
// liveRead) and in the edge cache, under a key no visitor can request (cacheKey puts it below
// /__cache), so the other isolates of the location answer the next request for that id without a
// read of their own. The key holds the generation and the count the 404 was decided against: when
// the contract's count moves, the note is not found again and the id is read afresh. Only reached
// for an id that is not mirrored, so an item that exists never meets it.
const missKey = (app, gen, kind, id, known) => cacheKey(app, `/miss/${kind}/${id}`, { gen: gen.gen, n: known ?? "" });
async function knownMissing(app, key) {
  if (!app.cache) return false;
  try {
    return !!(await app.cache.match(key));
  } catch {
    return false;
  }
}
async function resolveMiss(app, ctx, kind, id) {
  const gen = ctx.gen;
  const isLive = gen === ctx.live;
  const known = await knownLatest(app.db, gen, kind);
  let fresh = true;
  let slack = 0;
  if (isLive) {
    const age = gen.stats_at ? Math.max(0, Date.now() - Date.parse(gen.stats_at)) : Infinity;
    fresh = age < COUNT_FRESH_MS;
    slack = LIVE_SLACK + Math.ceil(age / 60e3) * SLACK_PER_MINUTE;
  }
  if (known !== null && fresh && id > known + slack) return NOT_FOUND;
  const above = known === null || id > known;
  const key = above ? missKey(app, gen, kind, id, known) : null;
  if (key && (await knownMissing(app, key))) return NOT_FOUND;
  const r = await liveRead(app, gen, kind, id);
  if (r.ok) return { status: 200, row: rowFromDict(gen, kind, r.dict) };
  // The generation left the chain: what is not in the mirror cannot be served by anyone.
  if (r.gone) return NOT_FOUND;
  if (r.missing && above) {
    toCache(app, key, new Response("missing", { status: 200, headers: { "cache-control": "no-store" } }), Math.round(MISSING_MEMO_MS / 1000));
    return NOT_FOUND;
  }
  return UNAVAILABLE;
}

// A share link for a settled promise carries ?s=<status>. When the mirror still says OPEN, read
// the chain once before answering, so the preview and the card show the new status.
async function refreshIfSettled(app, ctx, kind, id, row) {
  const want = app.url.searchParams.get("s");
  if (!row || kind !== "p" || row.status !== "OPEN" || !want || want === "OPEN" || !PROMISE_STATUSES.has(want)) return row;
  const r = await liveRead(app, ctx.gen, kind, id);
  return r.ok ? rowFromDict(ctx.gen, kind, r.dict, row) : row;
}

async function apiItem(app, kind, id) {
  const ctx = await app.context({ kind, id });
  if (!ctx.gen) return fail(404, "not_found", undefined, { "cache-control": NOT_FOUND_CACHE });
  if (ctx.hidden) {
    return json({ error: "removed", reason: ctx.hidden.reason, date: String(ctx.hidden.date).slice(0, 10) }, 410, { "cache-control": "public, max-age=60" });
  }
  const key = cacheKey(app, `/api/${kind}/${id}`, { gen: ctx.gen.gen, rev: ctx.rev, drev: ctx.drev, setup: app.showSetup ? 1 : 0 });
  const hit = await fromCache(app, key);
  if (hit) return hit;
  let row = await getRow(app.db, ctx.gen.gen, kind, id);
  if (!row) {
    const miss = await resolveMiss(app, ctx, kind, id);
    if (miss.status === 404) return fail(404, "not_found", undefined, { "cache-control": NOT_FOUND_CACHE });
    if (miss.status !== 200) return unavailableJson();
    row = miss.row;
  }
  const item = buildItem(app, row, ctx.gen, ctx.gone);
  const ttl = itemTtl(item);
  const res = json(item, 200, { "cache-control": `public, max-age=${ttl.browser}` });
  toCache(app, key, res, ttl.edge);
  return res;
}

const NOT_HIDDEN = "i.hidden = 0 AND NOT EXISTS (SELECT 1 FROM hidden h WHERE h.gen = i.gen AND h.kind = i.kind AND h.id = i.id)";
// Not reported by enough different visitors (LIST_REPORTS_TO_UNLIST, counted by REPORTERS_SQL in
// moderation.js). Reports are deleted after their retention period (metrics.js pruneOld), and the
// item may be listed again then.
const NOT_REPORTED = `NOT (${REPORTED_SQL("i.kind", "i.id")})`;
// Public lists (feed, sitemap): nothing hidden, only the CURRENT generation (LIVE_GEN in mirror.js:
// items of the contract before a redeploy keep their pages, noindex, but are not listed next to
// the current ones, where the same claim or promise would show twice), and then the owner's
// decision first (items.reviewed: 1 approved, -1 unlisted), else the automatic rule
// (items.listed, computed by web/shared/listing.js when the mirror stores the row) for items that
// do not count as reported. The same rule in JavaScript: publiclyListed() in web/shared/listing.js.
// No bound parameter.
const FEED_FILTER = `${NOT_HIDDEN} AND ${LIVE_GEN} AND (i.reviewed = 1 OR (i.reviewed = 0 AND i.listed = 1 AND ${NOT_REPORTED}))`;
// The home lists (feed only, never the sitemap) also show the generation right before the current
// one on the same network, under the current items and marked as archive by the site: its
// contract may have left the chain, but the mirrored results are real and keep their dates. An
// archived check steps aside when the current generation holds a check of the same post or claim,
// an archived promise when it holds a promise with the same words.
const PREV_GEN =
  "i.gen = (SELECT g2.gen FROM generations g2 WHERE g2.last_id IS NOT NULL AND g2.network = (SELECT g3.network FROM generations g3 WHERE g3.last_id IS NULL LIMIT 1) ORDER BY g2.first_id DESC LIMIT 1)";
const LISTING_RULE_SQL = `(i.reviewed = 1 OR (i.reviewed = 0 AND i.listed = 1 AND ${NOT_REPORTED}))`;
const RECHECKED_LIVE =
  `EXISTS (SELECT 1 FROM items n WHERE n.kind = i.kind AND ${LIVE_GEN.replace(/\bi\./g, "n.")} AND ${NOT_HIDDEN.replace(/\bi\./g, "n.")} ` +
  `AND ((i.claim_key IS NOT NULL AND i.claim_key != '' AND n.claim_key = i.claim_key) OR (i.post_id IS NOT NULL AND i.post_id != '' AND n.post_id = i.post_id) OR (i.kind = 'p' AND json_extract(n.data, '$.text') = json_extract(i.data, '$.text'))))`;
const ARCHIVE_FILTER = `${NOT_HIDDEN} AND ${PREV_GEN} AND ${LISTING_RULE_SQL} AND NOT ${RECHECKED_LIVE}`;
const SELECT_ROWS = `SELECT ${ROW_COLS.split(", ").map((c) => `i.${c}`).join(", ")} FROM items i`;
// A second opinion is a new check that names the one before it (prev_id in the contract's data).
// Every check keeps its page, but the public lists show a post or claim once: a check that has a
// newer LISTED check anywhere further up its chain is left out, so only the newest listed check of
// a chain is on the lists. "Listed" is the same rule (FEED_FILTER) applied to the newer row, here
// aliased "n": a newer check that is hidden, unlisted or of another generation does not take the
// older one off the lists.
// The walk is transitive (a recursive query): it starts at what the listed checks name and goes on
// down through every check of the current generation, listed or not. A chain 1 <- 2 <- 3 where 2
// is unlisted (an unverifiable second opinion, say) and 3 is listed still lists only 3.
// UNION (not UNION ALL) drops ids already found, so the walk ends even if the data ever held a
// loop. SUPERSEDED_IDS is not correlated with the outer row, so SQLite works it out once per
// query, and it takes no bound parameter, like FEED_FILTER. Promises have no chain (and share
// their id numbers with checks), so only checks are compared.
const LISTED_NEWER = FEED_FILTER.replace(/\bi\./g, "n.");
const prevOf = (a) => `CAST(json_extract(${a}.data, '$.prev_id') AS INTEGER)`;
const SUPERSEDED_IDS =
  `WITH RECURSIVE older(id) AS (` +
  `SELECT ${prevOf("n")} FROM items n WHERE n.kind = 'v' AND ${prevOf("n")} > 0 AND ${LISTED_NEWER} ` +
  `UNION SELECT ${prevOf("i")} FROM items i JOIN older o ON i.id = o.id WHERE i.kind = 'v' AND ${prevOf("i")} > 0 AND ${LIVE_GEN}` +
  `) SELECT id FROM older`;
const NEWEST_OF_CHAIN = `(i.kind != 'v' OR i.id NOT IN (${SUPERSEDED_IDS}))`;
// The same walk inside the archived generation.
const ARCHIVE_SUPERSEDED = SUPERSEDED_IDS.split(LIVE_GEN).join(PREV_GEN).split(LIVE_GEN.replace(/\bi\./g, "n.")).join(PREV_GEN.replace(/\bi\./g, "n."));
const ARCHIVE_NEWEST = `(i.kind != 'v' OR i.id NOT IN (${ARCHIVE_SUPERSEDED}))`;

// The newest listed check further up this one's chain (0 when there is none): its page is then the
// one the public lists show. The same walk as SUPERSEDED_IDS in the other direction: from this
// check up through every check of its generation that names one already found, listed or not.
async function newerListedCheck(app, row) {
  if (!row || row.kind !== "v" || !row.gen) return 0;
  try {
    const id = await app.db
      .prepare(
        `WITH RECURSIVE later(id) AS (SELECT ? UNION SELECT m.id FROM items m JOIN later l ON ${prevOf("m")} = l.id WHERE m.gen = ? AND m.kind = 'v') ` +
          `SELECT n.id FROM items n WHERE n.gen = ? AND n.kind = 'v' AND n.id != ? AND n.id IN (SELECT id FROM later) AND ${LISTED_NEWER} ORDER BY n.id DESC LIMIT 1`
      )
      .bind(row.id, row.gen, row.gen, row.id)
      .first("id");
    return Number(id) || 0;
  } catch {
    return 0;
  }
}

// Page sizes of /api/feed: the home page asks for FEED_DEFAULT rows at a time.
export const FEED_DEFAULT = 20;
export const FEED_MAX = 50;

async function feed(app) {
  const q = app.url.searchParams;
  const kindParam = q.get("kind");
  if (kindParam && kindParam !== "v" && kindParam !== "p") return fail(400, "bad_request", "kind must be v or p.");
  const kind = kindParam || "v";
  if (q.get("before") && !posInt(q.get("before"))) return fail(400, "bad_request", "before must be an id.");
  const before = posInt(q.get("before"));
  const limit = Math.min(FEED_MAX, posInt(q.get("limit")) || FEED_DEFAULT);
  const ctx = await app.context();
  const key = cacheKey(app, "/api/feed", { kind, before: before || 0, limit, rev: ctx.rev, drev: ctx.drev, setup: app.showSetup ? 1 : 0 });
  const hit = await fromCache(app, key);
  if (hit) return hit;
  const { results } = await app.db
    .prepare(`${SELECT_ROWS} WHERE i.kind = ? AND i.id < ? AND ((${FEED_FILTER} AND ${NEWEST_OF_CHAIN}) OR (${ARCHIVE_FILTER} AND ${ARCHIVE_NEWEST})) ORDER BY i.id DESC, i.gen DESC LIMIT ?`)
    .bind(kind, before || Number.MAX_SAFE_INTEGER, limit + 1)
    .all();
  const items = results.slice(0, limit).map((r) => buildItem(app, r, ctx.gens.find((g) => g.gen === r.gen), ctx.gone));
  const res = json({ items, next: results.length > limit ? items[items.length - 1].id : null }, 200, { "cache-control": "public, max-age=15" });
  toCache(app, key, res, 15);
  return res;
}

// The newest visible check of an X post (by status id) or of a typed claim (by the contract's
// claim key, so spacing, case, links and the punctuation at the end do not matter). Checks that are not on the public lists are
// found too: whoever types the same claim gets the same answer at once.
// Only checks of the CURRENT generation (LIVE_GEN, no bound parameter): "Already checked" must
// lead to an answer of the contracts the site writes to today, where a fresh check or a second
// panel can follow it. A check of a contract before a redeploy keeps its page for whoever holds
// its link, but it is not an answer to "was this checked": the form then offers a new check.
async function find(app) {
  const q = app.url.searchParams;
  const ctx = await app.context();
  let row = null;
  const post = q.get("post");
  const claim = q.get("claim");
  const where = `i.kind = 'v' AND ${NOT_HIDDEN} AND ${LIVE_GEN}`;
  if (post) {
    const m = String(post).trim().match(/^(\d{1,25})$/) || String(post).match(/\/status(?:es)?\/(\d{1,25})/);
    if (!m) return fail(400, "bad_request", "post must be an X status id.");
    const id = BigInt(m[1]).toString(); // the contract stores ids without leading zeros
    row = await app.db.prepare(`${SELECT_ROWS} WHERE i.post_id = ? AND ${where} ORDER BY i.id DESC LIMIT 1`).bind(id).first();
  } else if (claim) {
    const key = await claimKey(claim);
    if (!key) return fail(400, "bad_request", "claim is empty.");
    row = await app.db.prepare(`${SELECT_ROWS} WHERE i.claim_key = ? AND ${where} ORDER BY i.id DESC LIMIT 1`).bind(key).first();
  } else {
    return fail(400, "bad_request", "Send post=<status id> or claim=<text>.");
  }
  const item = row ? buildItem(app, row, ctx.gens.find((g) => g.gen === row.gen), ctx.gone) : null;
  return json({ item }, 200, { "cache-control": "public, max-age=10" });
}

// Totals for /api/stats and /api/metrics: per served generation, the contract's own counts from
// the cached stats() (they include items not mirrored yet) or the mirrored rows, whichever is
// higher.
async function totals(app, ctx) {
  const liveFirst = liveFirstId(ctx);
  const served = ctx.gens.filter((g) => g.last_id === null || g.last_id < liveFirst);
  const [counts, verdicts] = await app.db.batch([
    app.db.prepare(`SELECT i.gen, i.kind, COUNT(*) AS n FROM items i WHERE ${VISIBLE_GEN} GROUP BY i.gen, i.kind`).bind(liveFirst),
    app.db.prepare(`SELECT i.gen, i.status, COUNT(*) AS n FROM items i WHERE i.kind = 'v' AND ${VISIBLE_GEN} GROUP BY i.gen, i.status`).bind(liveFirst),
  ]);
  const out = { checks: 0, promises: 0, verdicts: { TRUE: 0, FALSE: 0, MISLEADING: 0, UNVERIFIABLE: 0 }, updated_at: null };
  const add = (label, n) => (out.verdicts[label] = (out.verdicts[label] || 0) + (Number(n) || 0));
  for (const g of served) {
    const s = parseJson(g.stats);
    const rows = (kind) => counts.results.find((r) => r.gen === g.gen && r.kind === kind)?.n || 0;
    out.checks += Number.isFinite(s?.checks) ? Math.max(s.checks, rows("v")) : rows("v");
    out.promises += Number.isFinite(s?.promises) ? Math.max(s.promises, rows("p")) : rows("p");
    if (s?.verdicts && typeof s.verdicts === "object") for (const [k, n] of Object.entries(s.verdicts)) add(k, n);
    else for (const r of verdicts.results) if (r.gen === g.gen) add(r.status, r.n);
    if (g.stats_at && (!out.updated_at || g.stats_at > out.updated_at)) out.updated_at = g.stats_at;
  }
  out.updated_at ||= nowIso();
  return out;
}

async function statsRoute(app) {
  const ctx = await app.context();
  const paused = writesPaused(app.env, ctx.settings);
  const key = cacheKey(app, "/api/stats", { rev: ctx.rev, drev: ctx.drev, paused: paused ? 1 : 0 });
  const hit = await fromCache(app, key);
  if (hit) return hit;
  const t = await totals(app, ctx);
  const res = json({ checks: t.checks, promises: t.promises, verdicts: t.verdicts, writes_paused: paused, updated_at: t.updated_at }, 200, {
    "cache-control": "public, max-age=60",
  });
  toCache(app, key, res, 60);
  return res;
}

async function metricsRoute(app) {
  const ctx = await app.context();
  const key = cacheKey(app, "/api/metrics", { rev: ctx.rev, slot: Math.floor(Date.now() / 300e3) });
  const hit = await fromCache(app, key);
  if (hit) return hit;
  const body = await computeMetrics(app.db, { liveFirst: liveFirstId(ctx), totals: await totals(app, ctx) });
  const res = json(body, 200, { "cache-control": "public, max-age=60" });
  toCache(app, key, res, 300);
  return res;
}

// For an uptime monitor: 200 while the cron runs and the contract's counts are fresh, else 503.
// Nothing here is secret (the same facts are on /api/stats and the explorer).
// reason says why it is not ok, most specific first:
//   contract_missing  the chain answers "contract not found" for the current generation's
//                     contract: the network's GenLayer deployment was replaced and the contracts
//                     must be deployed again (docs/testnet.md). Not an outage that passes.
//   no_contract       web/config.js names no contract
//   cron_stale        the cron has not run for HEALTH_CRON_MS
//   stats_stale       the contract's counts could not be read for HEALTH_STATS_MS (the network
//                     does not answer, or answers with errors)
export const HEALTH_CRON_MS = 10 * 60e3;
export const HEALTH_STATS_MS = 15 * 60e3;
async function healthRoute(app) {
  const ctx = await app.context();
  const live = ctx.live;
  const [cron, rows] = await app.db.batch([
    app.db.prepare("SELECT value FROM settings WHERE key = 'cron_at'"),
    app.db.prepare("SELECT kind, COUNT(*) AS n FROM items WHERE gen = ? GROUP BY kind").bind(live?.gen ?? ""),
  ]);
  const cronAt = cron.results[0]?.value || null;
  const age = (iso) => (iso && Number.isFinite(Date.parse(iso)) ? Math.max(0, Date.now() - Date.parse(iso)) : null);
  const have = (kind) => rows.results.find((r) => r.kind === kind)?.n || 0;
  const latest = live ? latestIds(live) : { v: null, p: null };
  const missing = (kind) => (latest[kind] === null ? null : Math.max(0, latest[kind] - live.first_id + 1 - have(kind)));
  const cronAge = age(cronAt);
  const statsAge = age(live?.stats_at);
  const contractMissing = isGone(ctx, live);
  const cronOk = cronAge !== null && cronAge < HEALTH_CRON_MS;
  const ok = !!live && !contractMissing && cronOk && statsAge !== null && statsAge < HEALTH_STATS_MS;
  const reason = ok ? "" : contractMissing ? "contract_missing" : !live ? "no_contract" : !cronOk ? "cron_stale" : "stats_stale";
  return json(
    {
      ok,
      reason,
      contract_missing: contractMissing,
      contract_missing_since: contractMissing ? ctx.gone[live.gen] || null : null,
      gen: live?.gen ?? null,
      network: app.live.network,
      writes_paused: writesPaused(app.env, ctx.settings),
      cron_at: cronAt,
      stats_at: live?.stats_at ?? null,
      stats_age_s: statsAge === null ? null : Math.round(statsAge / 1000),
      mirror: { checks: have("v"), promises: have("p"), missing_checks: missing("v"), missing_promises: missing("p") },
      contracts: { checks: app.live.address || null, promises: app.live.address_p || app.live.address || null },
      relay: relayHealth(app, ctx),
    },
    ok ? 200 : 503,
    NO_STORE
  );
}

function sameSite(app) {
  const origin = app.request?.headers.get("origin");
  if (!origin) return true;
  return origin === app.origin || origin === app.site;
}

async function removedRoute(app) {
  const ctx = await app.context();
  const key = cacheKey(app, "/api/removed", { rev: ctx.rev });
  const hit = await fromCache(app, key);
  if (hit) return hit;
  const res = json({ items: await listRemoved(app.db) }, 200, { "cache-control": "public, max-age=60" });
  toCache(app, key, res, 300);
  return res;
}

// A small JSON body, read no further than `max` bytes: a huge upload is refused without being
// buffered (an isolate has 128 MB).
async function readJson(request, max) {
  if (Number(request.headers.get("content-length")) > max) return undefined;
  const bytes = [];
  let size = 0;
  try {
    const reader = request.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return undefined;
      }
      bytes.push(value);
    }
  } catch {
    return undefined;
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const b of bytes) {
    all.set(b, at);
    at += b.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(all));
  } catch {
    return undefined;
  }
}

async function ingestRoute(app) {
  const body = await readJson(app.request, 2048);
  const hash = String(body?.hash ?? "").trim().toLowerCase();
  if (!HASH_RE.test(hash)) return fail(400, "bad_hash", "Send {\"hash\": \"0x\" followed by 64 hex characters}.");
  const r = await ingest(app, hash);
  return json(r.body, r.status, { ...NO_STORE, ...(r.headers || {}) });
}

async function queueRoute(app) {
  const hash = String(app.url.searchParams.get("hash") || "").trim().toLowerCase();
  if (!HASH_RE.test(hash)) return fail(400, "bad_hash");
  const key = cacheKey(app, "/api/queue", { hash });
  const hit = await fromCache(app, key);
  if (hit) return hit;
  const unknown = () => fail(404, "not_found", "No transaction with this hash yet.", { "cache-control": "public, max-age=5" });
  if (isUnknownTx(hash)) return unknown();
  let tx;
  try {
    tx = await app.chain.getTx(hash);
  } catch {
    return unavailableJson();
  }
  if (!tx) {
    rememberUnknownTx(hash, 5000);
    return unknown();
  }
  const t = readTx(tx);
  const ctx = await app.context();
  const gen = t.to ? genOfAddress(ctx.gens, t.to) : null;
  if (!gen) return fail(403, "not_ours", "This transaction was sent to another contract.");
  let q;
  try {
    // The line of the contract the transaction went to (the promises contract of a pair has its own).
    const address = gen.address_p && String(gen.address_p).toLowerCase() === t.to ? gen.address_p : gen.address;
    q = await queuePosition(app.chain, { address, created_at: t.created_at, status: t.status });
  } catch {
    return unavailableJson();
  }
  const res = json({ position: q.position, pending: q.pending, status: t.status }, 200, { "cache-control": "public, max-age=5" });
  toCache(app, key, res, 5);
  return res;
}

// The status of a transaction, for the wait screen on a network whose RPC the browser does not
// talk to: one status read from the transaction budget, cached 4 s at the edge. 404 while the node
// does not list the id.
// On a node network a timeout status (LEADER_TIMEOUT, VALIDATORS_TIMEOUT) is a passing state: the
// network picks a new proposer and goes on (web/shared/status.js). The answer then also carries
// stalled_ms, how long the network has left the transaction untouched (one receipt read), so the
// wait screen can apply the same backstop as the Worker. Without it the site keeps waiting.
async function txRoute(app) {
  const hash = String(app.url.searchParams.get("hash") || "").trim().toLowerCase();
  if (!HASH_RE.test(hash)) return fail(400, "bad_hash");
  const key = cacheKey(app, "/api/tx", { hash });
  const hit = await fromCache(app, key);
  if (hit) return hit;
  const unknown = () => fail(404, "not_found", "No transaction with this hash yet.", { "cache-control": "public, max-age=4" });
  if (isUnknownTx(hash)) return unknown();
  let status;
  try {
    status = await app.chain.getTxStatus(hash);
  } catch {
    return unavailableJson();
  }
  if (!status) {
    rememberUnknownTx(hash, 4000);
    return unknown();
  }
  const body = { hash, status };
  if (app.chain.studio === false && isTimeoutStatus(status)) {
    try {
      const stalled = nodeStalledMs((await app.chain.getTx(hash))?.node_receipt, Date.now());
      if (stalled !== null) body.stalled_ms = stalled;
    } catch {
      /* the status alone: the site keeps waiting */
    }
  }
  const res = json(body, 200, { "cache-control": "public, max-age=4" });
  toCache(app, key, res, 4);
  return res;
}

// POST /api/relay: on a network with fees the Worker sends the visitor's write (worker/relay.js).
async function relayRoute(app) {
  const r = await relayRequest(app, await readJson(app.request, 8192));
  return json(r.body, r.status, { ...NO_STORE, ...(r.headers || {}) });
}

async function reportRoute(app) {
  const body = await readJson(app.request, 8192);
  const kind = body?.kind;
  const id = posInt(body?.id);
  const category = reportCategory(body?.category);
  if ((kind !== "v" && kind !== "p") || !id || !category) {
    return fail(400, "bad_request", "Send kind (v or p), id and a category.");
  }
  // Only items that exist can be reported: mirrored, or within the contract's own count.
  const ctx = await app.context({ kind, id, row: true });
  const exists = !!ctx.gen && (!!ctx.row || !!ctx.hidden || ((await knownLatest(app.db, ctx.gen, kind)) ?? 0) >= id);
  if (!exists) return fail(404, "not_found", "There is no such item to report.", NO_STORE);
  const gen = ctx.gen.gen;
  const reporter = await visitorHash(app.db, app.request);
  // Per line (an IPv6 /64 counts as one address): reports from LIST_REPORTS_TO_UNLIST different
  // lines take an item off the public lists, so a subscriber who picks a new IPv6 address for every
  // request must not get a fresh allowance or count as a second reporter.
  const address = await lineHash(app.db, app.request);
  const r = await addReport(app.db, { gen, kind, id, category, note: typeof body?.note === "string" ? body.note : "", reporter, address });
  if (r.limited) return fail(429, "rate_limited", "Too many reports today. Please try again tomorrow.", NO_STORE);
  // An item that now counts as reported leaves the public lists (FEED_FILTER): new cache keys, so
  // it leaves them now. Only the report that crosses the threshold changes a list; the ones before
  // and after it leave the caches alone.
  if (r.crossed) await bumpDrev(app.db).run();
  return json({ ok: true }, 201, NO_STORE);
}

async function eventRoute(app) {
  const body = await readJson(app.request, 4096);
  let own = "";
  try {
    own = new URL(app.site).host;
  } catch {
    /* no site origin */
  }
  const r = await recordClientEvent(app.db, app.request, body || {}, own);
  if (r.error) return fail(400, r.error);
  return new Response(null, { status: 204, headers: NO_STORE });
}

async function adminRoute(app, action) {
  const auth = await checkAdmin(app.request, app.env);
  if (auth === "disabled") return fail(503, "admin_disabled", "Set the ADMIN_TOKEN secret first.", NO_STORE);
  if (auth !== "ok") return fail(401, "unauthorized", undefined, NO_STORE);
  const db = app.db;
  if (action === "relay") return json(await relayAdmin(app), 200, NO_STORE);
  if (action === "reports" || action === "queue") {
    const limit = Math.min(500, posInt(app.url.searchParams.get("limit")) || 100);
    if (action === "reports") return json({ items: await listReports(db, limit) }, 200, NO_STORE);
    return json({ items: await listQueue(db, limit) }, 200, NO_STORE);
  }
  const body = (await readJson(app.request, 4096)) || {};
  if (action === "pause") {
    // An explicit true or false: an empty or mistyped request never flips the switch.
    const on = body.paused === true || body.paused === "true";
    const off = body.paused === false || body.paused === "false";
    if (!on && !off) return fail(400, "bad_request", "Send {\"paused\": true} or {\"paused\": false}.", NO_STORE);
    const paused = on;
    await setPaused(db, paused);
    return json({ ok: true, writes_paused: writesPaused(app.env, { writes_paused: paused ? "true" : "false" }) }, 200, NO_STORE);
  }
  const kind = body.kind;
  const id = posInt(body.id);
  if ((kind !== "v" && kind !== "p") || !id) return fail(400, "bad_request", "Send kind (v or p) and id.", NO_STORE);
  const ctx = await app.context();
  const gen = (body.gen && ctx.gens.find((g) => g.gen === body.gen)) || genForId(ctx, id) || ctx.live;
  if (!gen) return fail(404, "not_found", "No generation holds this id.", NO_STORE);
  if (action === "hide") {
    const reason = hideReason(body.reason);
    if (!reason) return fail(400, "bad_request", "reason must be one of: wrong_author, private_person, harassment, illegal, copyright, legal, other.", NO_STORE);
    const r = await hide(db, { gen: gen.gen, kind, id, reason });
    return json({ ok: true, kind, id, gen: gen.gen, reason, rev: r.rev }, 200, NO_STORE);
  }
  if (action === "unhide") {
    const r = await unhide(db, { gen: gen.gen, kind, id });
    return json({ ok: true, kind, id, gen: gen.gen, was_hidden: r.removed, rev: r.rev }, 200, NO_STORE);
  }
  // review: the owner's decision about the public lists (approve, unlist, or back to automatic)
  const state = reviewState(body);
  if (!state) return fail(400, "bad_request", "state must be one of: approve, unlist, auto (or reviewed: true or false).", NO_STORE);
  const r = await review(db, { gen: gen.gen, kind, id, state });
  if (!r.found) return fail(404, "not_found", "This item is not mirrored yet.", NO_STORE);
  return json({ ok: true, kind, id, gen: gen.gen, state, reviewed: state === "approve", rev: r.rev }, 200, NO_STORE);
}

// ------------------------------------------------------------------ pages

const FALLBACK_SHELL =
  '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
  "<!--meta--><!--/meta-->\n" +
  '<link rel="stylesheet" href="/styles.css">\n</head>\n<body>\n<main id="app"><!--ssr--></main>\n<!--boot-->\n' +
  '<script type="module" src="/js/app.js"></script>\n</body>\n</html>\n';

let shellCache = { at: 0, html: "" };

async function getShell(app) {
  if (shellCache.html && Date.now() - shellCache.at < 30000) return shellCache.html;
  let html = "";
  try {
    const res = await app.env.ASSETS.fetch(new Request(new URL("/", app.origin).toString()));
    if (res.ok) html = await res.text();
  } catch {
    html = "";
  }
  if (!html || !/<html/i.test(html)) html = FALLBACK_SHELL;
  shellCache = { at: Date.now(), html };
  return html;
}

const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

// Security headers on every response the Worker returns (static files that skip the Worker get
// theirs from web/public/_headers). Pages: scripts only from this site and X's embed loader
// (loaded after a click on "Show the post"), no inline script (the boot block is
// type=application/json, which is data), connections only to this site and the GenLayer RPC the
// browser writes to, and no framing by anyone: writes are one click, so a framed page would be a
// clickjacking target. Everything else (JSON, images, XML) may load nothing and be framed nowhere.
const originOf = (u) => {
  try {
    return new URL(u).origin;
  } catch {
    return "";
  }
};
// rpc: the RPC of the network the site writes to (web/config.js NETWORK).
export const pageCsp = (rpc = STUDIO_RPC) => [
  "default-src 'self'",
  "script-src 'self' https://platform.twitter.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://*.twimg.com https://platform.twitter.com https://syndication.twitter.com",
  "font-src 'self'",
  `connect-src 'self' ${originOf(rpc)}`.trim(),
  "frame-src https://platform.twitter.com https://syndication.twitter.com",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'self'",
].join("; ");
export const PAGE_CSP = pageCsp();
export const DATA_CSP = "default-src 'none'; frame-ancestors 'none'";
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$/;
// Hosts that only exist on a developer's machine: never sent to https.
const DEV_HOST = /(^|\.)(localhost|test)$/;

export function withSecurityHeaders(res, url, rpc) {
  const out = new Response(res.body, res);
  const h = out.headers;
  const html = /text\/html/i.test(h.get("content-type") || "");
  h.set("content-security-policy", html ? pageCsp(rpc) : DATA_CSP);
  h.set("x-content-type-options", "nosniff");
  h.set("x-frame-options", "DENY");
  if (!h.has("referrer-policy")) h.set("referrer-policy", "strict-origin-when-cross-origin");
  // The share buttons copy the card image (clipboard-write) and open the phone's share sheet
  // (web-share); both only for this site's own pages, never for a frame.
  h.set("permissions-policy", "geolocation=(), camera=(), microphone=(), payment=(), usb=(), clipboard-write=(self), web-share=(self)");
  // Only over https, so a local http://localhost run is never pinned to https.
  if (url.protocol === "https:") h.set("strict-transport-security", "max-age=31536000");
  return out;
}

async function shellPage(app, parts, status, headers = {}) {
  const html = ssr.fillShell(await getShell(app), parts);
  return new Response(html, { status, headers: { ...HTML_HEADERS, ...headers } });
}

const siteHost = (app) => {
  try {
    return new URL(app.site).host;
  } catch {
    return "";
  }
};

// A real visit to an item page the Worker renders (/v/<id>, /p/<id>): a page_view event whose
// channel is the share code in ?r= (xr, xp, fb, th, wa, tg, sh, cp), else the referrer's domain. Crawlers,
// link unfurlers and prefetches are not visits. Every other arrival (/, /promises, ...) is counted
// by the app's own page_view beacon, which the Worker drops for item pages (metrics.js).
function pageView(app, ev = {}) {
  const req = app.request;
  if (!req || req.method !== "GET" || !app.db) return;
  const h = req.headers;
  if (crawlerOf(h.get("user-agent"))) return;
  if (/prefetch|prerender/i.test(`${h.get("sec-purpose") || ""} ${h.get("purpose") || ""} ${h.get("x-purpose") || ""}`)) return;
  const r = String(app.url.searchParams.get("r") || "").toLowerCase();
  const channel = SHARE_CODES.includes(r) ? r : channelOf(h.get("referer") || "", siteHost(app));
  app.event({ type: "page_view", channel, ...ev });
}

async function pageRoute(app, kind, id) {
  const ctx = await app.context({ kind, id, row: true });
  const config = publicConfig(app, ctx);
  const notFound = () =>
    shellPage(app, ssr.errorParts({ kind, id, error: "not_found", config }), 404, { "cache-control": NOT_FOUND_CACHE, "x-robots-tag": "noindex" });
  if (!ctx.gen) return notFound();
  if (ctx.hidden) {
    const removed = { reason: ctx.hidden.reason, date: String(ctx.hidden.date).slice(0, 10) };
    return shellPage(app, ssr.removedParts({ kind, id, removed, config }), 410, { "cache-control": "public, max-age=60", "x-robots-tag": "noindex" });
  }
  let row = await refreshIfSettled(app, ctx, kind, id, ctx.row);
  if (!row) {
    const miss = await resolveMiss(app, ctx, kind, id);
    if (miss.status === 404) return notFound();
    if (miss.status !== 200) {
      return shellPage(app, ssr.errorParts({ kind, id, error: "unavailable", config }), 503, { ...UNAVAILABLE_HEADERS, "x-robots-tag": "noindex" });
    }
    row = miss.row;
  }
  const item = buildItem(app, row, ctx.gen, ctx.gone);
  pageView(app, { gen: item.gen, kind, id });
  // Every item has a page for whoever holds its link, but search engines are only asked in when
  // the item is on the public lists (the same rule as the feed and the sitemap): never an item of
  // an older generation, whose page stays for whoever holds its link.
  // Nor a check that a newer listed check replaced on those lists (a second opinion): its page
  // stays, says where the newer one is, and leaves the search result to that one.
  const listed = ctx.gen.last_id === null && publiclyListed(row, !!ctx.reported);
  const newer = listed ? await newerListedCheck(app, row) : 0;
  const quiet = !listed || newer > 0;
  return shellPage(app, ssr.itemParts({ item, config, site: app.site, noindex: quiet, newer }), 200, {
    "cache-control": "public, max-age=60",
    ...(quiet ? { "x-robots-tag": "noindex" } : {}),
  });
}

async function txPage(app, raw) {
  const hash = String(raw || "").toLowerCase();
  if (HASH_RE.test(hash)) {
    const row = await app.db.prepare("SELECT kind, id FROM txs WHERE hash = ? AND id IS NOT NULL").bind(hash).first();
    if (row) return new Response(null, { status: 302, headers: { location: `/${row.kind}/${row.id}`, "cache-control": "no-store" } });
  }
  const html = ssr.absolutizeMeta(ssr.noindexShell(await getShell(app)), app.site);
  return new Response(html, { status: HASH_RE.test(hash) ? 200 : 404, headers: { ...HTML_HEADERS, "cache-control": "no-store", "x-robots-tag": "noindex" } });
}

async function sitemapRoute(app) {
  const ctx = await app.context();
  // drev changes with every mirrored item, so a new item is listed at once.
  const key = cacheKey(app, "/sitemap.xml", { rev: ctx.rev, drev: ctx.drev, site: app.site });
  const hit = await fromCache(app, key);
  if (hit) return hit;
  const { results } = await app.db
    .prepare(`SELECT i.kind, i.id, i.created_at, i.updated_at FROM items i WHERE ${FEED_FILTER} AND ${NEWEST_OF_CHAIN} ORDER BY i.id DESC LIMIT 45000`)
    .all();
  const res = new Response(ssr.sitemapXml(app.site, results), {
    headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=300" },
  });
  toCache(app, key, res, 300);
  return res;
}

// ------------------------------------------------------------------ share cards

const renderInflight = new Map();
let greyCache = null;

// A card render is by far the most expensive thing the Worker does (satori, then a PNG encoder),
// and Cloudflare stops a Worker that uses too much CPU with its own error page (1102), on every
// route, not only this one. So renders are rationed per isolate: at most this many new ones in any
// 60 seconds (env.CARD_RENDERS_PER_MINUTE overrides it; "0" switches rendering off). Past that, and
// whenever a render fails, the answer is the site's own static card (/og-home.png) with a
// lifetime of zero, so the next request tries again. Cached cards are never affected.
// Two fifths of the ration (rounded down) are kept for link-preview crawlers: browsers stop at the
// rest, so visitors copying or saving cards cannot leave X's or Facebook's crawler with the
// stand-in (those services keep a link's preview for days).
// This ration is per isolate and Cloudflare runs many, so it bounds a burst, it does not replace
// the CPU limit of a paid plan (web/DEPLOY.md, "Limits").
export const CARD_RENDERS_PER_MINUTE = 10;
let renderTimes = [];
function renderBudget(app) {
  const raw = app.env?.CARD_RENDERS_PER_MINUTE;
  const n = raw === undefined || raw === null || raw === "" ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : CARD_RENDERS_PER_MINUTE;
}
export const crawlerRenderShare = (budget) => Math.floor(budget * 0.4);
function takeRender(app, crawler) {
  const now = Date.now();
  renderTimes = renderTimes.filter((t) => now - t < 60e3);
  const budget = renderBudget(app);
  if (renderTimes.length >= (crawler ? budget : budget - crawlerRenderShare(budget))) return false;
  renderTimes.push(now);
  return true;
}

// The stand-in for a card that cannot be drawn now: the static home card, else plain grey.
let fallbackCache = null;
async function fallbackPng(app) {
  if (fallbackCache) return fallbackCache.slice(0);
  try {
    const res = await app.env.ASSETS.fetch(new Request(new URL("/og-home.png", app.origin || "https://worker.invalid").toString()));
    if (res.ok && /^image\/png/i.test(res.headers.get("content-type") || "")) {
      const bytes = await res.arrayBuffer();
      if (bytes.byteLength > 8) {
        fallbackCache = bytes;
        return fallbackCache.slice(0);
      }
    }
  } catch {
    /* grey below */
  }
  return greyPng();
}
const fallbackImage = async (app, why) =>
  new Response(await fallbackPng(app), {
    status: 200,
    headers: { "content-type": "image/png", "cache-control": "no-store", "x-card": `fallback; ${why}`, "x-robots-tag": "noindex" },
  });

// Card cache keys carry a version: a hash of sample cards rendered as HTML, so a redeploy with a
// new card design or new words misses every image cached under the old one (cached cards live up
// to a year). card.js may export CARD_VERSION to set it by hand instead.
const SAMPLE_JURY = { agreed: 3, disagreed: 1, not_needed: 1, timed_out: 0, errors: 0, voted: 4, seats: 5, rounds_count: 2, rotations: 1, rounds: [] };
let cardVer = { cards: undefined, v: "1" };
const fnv = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};
export function cardVersion(app) {
  const cards = app.cards;
  if (cards?.CARD_VERSION) return String(cards.CARD_VERSION);
  if (cardVer.cards === cards) return cardVer.v;
  let v = "1";
  try {
    const at = "2026-01-01T00:00:00+00:00";
    const o = { domain: "example.test" };
    v = fnv(
      [
        cards.checkCard({ kind: "v", id: 7, verdict: "MISLEADING", claim: "Sample claim for the card version", summary: "Misleading: sample", created_at: at, jury: SAMPLE_JURY }, o),
        cards.checkCard({ kind: "v", id: 8, verdict: "UNVERIFIABLE", claim: "Sample claim", summary: "", created_at: at, jury: null }, o),
        cards.promiseCard({ kind: "p", id: 9, status: "KEPT", text: "Sample promise for the card version", reasoning: "Sample", deadline: "2026-12-31", handle: "someone", handle_verified: true, maker: `0x${"ab".repeat(20)}`, jury: SAMPLE_JURY }, o),
        cards.promiseCard({ kind: "p", id: 10, status: "OPEN", text: "Sample promise", reasoning: "", deadline: "2026-12-31", handle: "", handle_verified: false, maker: `0x${"cd".repeat(20)}`, jury: null }, o),
        typeof cards.removedCard === "function" ? cards.removedCard() : "",
      ].join("\n")
    );
  } catch {
    v = "1";
  }
  cardVer = { cards, v };
  return v;
}

// What the card shows of the panel: a card cached before the jury was known (or before it was
// refreshed at FINALIZED) is never served after. Seats that timed out or failed are drawn too
// (card.js seats); they are added to the signature only when there are any, so the cached card of
// every panel without one keeps its key and is not drawn again.
export const jurySig = (j) => {
  if (!j || !Number.isFinite(j.agreed)) return "0";
  const sig = [j.agreed, j.disagreed, j.not_needed, j.voted, j.rounds_count].map((n) => Number(n) || 0).join(".");
  const lost = votesLost(j);
  return lost.timed_out + lost.failed ? `${sig}.t${lost.timed_out}.e${lost.failed}` : sig;
};

// Browser lifetimes for a card. The Worker's own edge copy of a final card lives a year (its key
// changes with every hide), but browsers keep theirs at most a day, so a takedown reaches
// everyone who looks again.
export function imageCacheControl(item, matches) {
  if (!matches || item.provisional) return "public, max-age=60";
  if (item.kind === "p" && item.status === "OPEN") return "public, max-age=3600";
  return "public, max-age=86400";
}
const imageEdgeTtl = (item) => (item.provisional ? 60 : item.kind === "p" && item.status === "OPEN" ? 3600 : YEAR);

// Concurrent requests for the same card share one render; each gets its own copy of the bytes.
async function renderOnce(key, fn) {
  let p = renderInflight.get(key);
  if (!p) {
    p = (async () => fn())();
    renderInflight.set(key, p);
    p.finally(() => renderInflight.delete(key)).catch(() => {});
  }
  const png = await p;
  return png instanceof ArrayBuffer ? png.slice(0) : ArrayBuffer.isView(png) ? png.slice() : png;
}

// The card (English, like every page), with the site's host (SITE_ORIGIN, else the request's) as
// the address in its footer. Hidden items never get here (removedCard).
async function renderCard(app, item) {
  const cards = app.cards;
  if (!cards || typeof cards.renderPng !== "function") throw new Error("card renderer missing");
  const domain = siteHost(app);
  const html = item.kind === "v" ? cards.checkCard(item, { domain }) : cards.promiseCard(item, { domain });
  return cards.renderPng(html, app.env, app.origin);
}

const pngResponse = (body, status, cacheControl, extra = {}) =>
  new Response(body, { status, headers: { "content-type": "image/png", "cache-control": cacheControl, ...extra } });

async function removedImage(app) {
  const key = cacheKey(app, "/og/removed.png", { v: cardVersion(app) });
  const hit = await fromCache(app, key);
  if (hit) return new Response(hit.body, { status: 410, headers: { "content-type": "image/png", "cache-control": "public, max-age=300", "x-robots-tag": "noindex" } });
  let png = null;
  try {
    if (app.cards && typeof app.cards.removedCard === "function" && typeof app.cards.renderPng === "function") {
      png = await renderOnce(key.url, () => app.cards.renderPng(app.cards.removedCard(), app.env, app.origin));
    }
  } catch (e) {
    app.log(JSON.stringify({ card_error: String(e?.message || e), card: "removed" }));
  }
  if (!png) png = await greyPng();
  const res = pngResponse(png instanceof ArrayBuffer ? png.slice(0) : png, 200, "public, max-age=300");
  toCache(app, key, res, 86400);
  return new Response(png, { status: 410, headers: { "content-type": "image/png", "cache-control": "public, max-age=300", "x-robots-tag": "noindex" } });
}

async function imageRoute(app, kind, id) {
  const ctx = await app.context({ kind, id, row: true });
  if (!ctx.gen) return new Response("not found", { status: 404, headers: { "cache-control": NOT_FOUND_CACHE } });
  if (ctx.hidden) return removedImage(app);
  let row = await refreshIfSettled(app, ctx, kind, id, ctx.row);
  if (!row) {
    const miss = await resolveMiss(app, ctx, kind, id);
    if (miss.status === 404) return new Response("not found", { status: 404, headers: { "cache-control": NOT_FOUND_CACHE } });
    if (miss.status !== 200) return new Response("unavailable", { status: 503, headers: UNAVAILABLE_HEADERS });
    row = miss.row;
  }
  const item = buildItem(app, row, ctx.gen, ctx.gone);
  const status = row.status;
  const want = app.url.searchParams.get("s");
  // The key holds everything the card shows that can change: the item's real status (never the
  // link's ?s, so a wrong ?s cannot poison it), final or not, a verified handle, the panel, the
  // site's host, the moderation rev and the card design. Every render is stored under it; a link
  // whose ?s is not the real status only gets a short browser lifetime.
  const matches = want === status;
  // A card fetch counts once the card exists: every fetch by a link-preview crawler, and for
  // browsers only the render (a cache hit writes nothing).
  const crawler = crawlerOf(app.request.headers.get("user-agent"));
  const fetched = () => app.event({ type: "card_fetch", channel: crawler || "browser", gen: ctx.gen.gen, kind, id });
  const key = cacheKey(app, `/og/${kind}/${id}.png`, {
    gen: row.gen, s: status, f: item.provisional ? 0 : 1, hv: item.handle_verified ? 1 : 0, j: jurySig(item.jury),
    d: siteHost(app), rev: ctx.rev, v: cardVersion(app),
  });
  const cc = imageCacheControl(item, matches);
  const hit = await fromCache(app, key);
  if (hit) {
    hit.headers.set("cache-control", cc);
    if (crawler) fetched();
    return hit;
  }
  // HEAD never draws a card: the headers of the card, and nothing stored.
  if (app.request.method === "HEAD") return pngResponse(null, 200, "public, max-age=60");
  // A new render only within the isolate's ration (joining one already under way is free).
  if (!renderInflight.has(key.url) && !takeRender(app, crawler)) {
    app.log(JSON.stringify({ card_deferred: "render_budget", kind, id, by: crawler || "browser" }));
    return fallbackImage(app, "busy");
  }
  let png;
  try {
    png = await renderOnce(key.url, () => renderCard(app, item));
  } catch (e) {
    app.log(JSON.stringify({ card_error: String(e?.message || e), kind, id }));
    return fallbackImage(app, "error");
  }
  fetched();
  const res = pngResponse(png, 200, cc);
  toCache(app, key, res, imageEdgeTtl(item));
  return res;
}

// ------------------------------------------------------------------ plain grey PNG

// A solid grey 1200x630 PNG, built once per isolate (fallback for removed items).
export async function greyPng() {
  if (greyCache) return greyCache.slice(0);
  const W = 1200, H = 630, G = 0xd9;
  const raw = new Uint8Array(H * (1 + W * 3));
  for (let y = 0; y < H; y++) raw.fill(G, y * (1 + W * 3) + 1, (y + 1) * (1 + W * 3));
  const zipped = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes) => {
    let c = 0xffffffff;
    for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const u32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const chunk = (type, data) => {
    const td = [...type].map((ch) => ch.charCodeAt(0)).concat(Array.from(data));
    return [...u32(data.length), ...td, ...u32(crc(td))];
  };
  const ihdr = new Uint8Array([...u32(W), ...u32(H), 8, 2, 0, 0, 0]);
  const bytes = new Uint8Array([
    137, 80, 78, 71, 13, 10, 26, 10, ...chunk("IHDR", ihdr), ...chunk("IDAT", zipped), ...chunk("IEND", new Uint8Array(0)),
  ]);
  greyCache = bytes.buffer;
  return greyCache.slice(0);
}

// ------------------------------------------------------------------ router

const API_GET = new Set(["/api/config", "/api/stats", "/api/feed", "/api/find", "/api/queue", "/api/tx", "/api/metrics", "/api/removed", "/api/health"]);
const API_POST = new Set(["/api/ingest", "/api/relay", "/api/report", "/api/e"]);

async function apiRoute(app, path, method) {
  const get = method === "GET" || method === "HEAD";
  // A POST from another site's page (its Origin header says so) is refused. Requests without an
  // Origin (curl, the admin script) pass: this keeps other sites from using visitors' browsers,
  // it is not what bounds the upstream calls (the budgets in chain.js do that).
  if (method === "POST" && !sameSite(app)) return fail(403, "cross_origin", "This request came from another site.", NO_STORE);
  let m;
  if ((m = path.match(/^\/api\/(v|p)\/([^/]+)\/?$/))) {
    if (!get) return fail(405, "method_not_allowed", undefined, { allow: "GET" });
    const id = /^\d{1,16}$/.test(m[2]) ? posInt(m[2]) : null;
    if (!id) return fail(404, "not_found");
    return apiItem(app, m[1], id);
  }
  if ((m = path.match(/^\/api\/admin\/(hide|unhide|review|pause|reports|queue|relay)\/?$/))) {
    const reads = m[1] === "reports" || m[1] === "queue" || m[1] === "relay";
    if (reads ? !get : method !== "POST") return fail(405, "method_not_allowed", undefined, { allow: reads ? "GET" : "POST" });
    return adminRoute(app, m[1]);
  }
  if (API_GET.has(path) && !get) return fail(405, "method_not_allowed", undefined, { allow: "GET" });
  if (API_POST.has(path) && method !== "POST") return fail(405, "method_not_allowed", undefined, { allow: "POST" });
  switch (path) {
    case "/api/config": {
      const ctx = await app.context();
      return json(publicConfig(app, ctx), 200, { "cache-control": "public, max-age=60" });
    }
    case "/api/stats": return statsRoute(app);
    case "/api/feed": return feed(app);
    case "/api/find": return find(app);
    case "/api/queue": return queueRoute(app);
    case "/api/tx": return txRoute(app);
    case "/api/relay": return relayRoute(app);
    case "/api/metrics": return metricsRoute(app);
    case "/api/removed": return removedRoute(app);
    case "/api/health": return healthRoute(app);
    case "/api/ingest": return ingestRoute(app);
    case "/api/report": return reportRoute(app);
    case "/api/e": return eventRoute(app);
    default: return fail(404, "not_found");
  }
}

// /robots.txt with an absolute "Sitemap:" line: crawlers find the sitemap from it, and only the
// Worker knows the site's origin. A file that already names a sitemap is served as it is.
export async function robotsWithSitemap(res, site) {
  const base = String(site || "").replace(/\/+$/, "");
  if (!/^https?:\/\/[^/]+$/i.test(base)) return res;
  const text = await res.clone().text();
  if (/^\s*sitemap\s*:/im.test(text)) return res;
  const headers = new Headers(res.headers);
  headers.delete("content-length");
  headers.delete("etag");
  return new Response(`${text.replace(/\s*$/, "")}\n\nSitemap: ${base}/sitemap.xml\n`, { status: 200, headers });
}

// Every other path is a static file, or the page shell (wrangler.toml sends every path but the
// built files through the Worker). The shell is the same file for every page, so the Worker gives
// it the page's own head: absolute og:url and og:image links (link previews need absolute URLs
// and only the Worker knows SITE_ORIGIN), a canonical link, and for the app's own pages
// (/promises, /how, ...) their title and description. A path the app does not know gets the shell
// with status 404 and noindex: the app then shows its own "Page not found". (Visits are counted by
// the app's page_view beacon.) /robots.txt gains its Sitemap line. Anything unexpected serves the
// file untouched.
async function staticRoute(request, env, ctx, deps, path) {
  const res = await env.ASSETS.fetch(request);
  const head = request.method === "HEAD";
  if ((request.method !== "GET" && !head) || res.status !== 200) return res;
  if (path === "/robots.txt" && /text\/plain/i.test(res.headers.get("content-type") || "")) {
    if (head) return res;
    try {
      return await robotsWithSitemap(res, makeApp(env, deps, { request, ctx }).site);
    } catch {
      return res;
    }
  }
  if (!/text\/html/i.test(res.headers.get("content-type") || "")) return res;
  const clean = path.length > 1 ? path.replace(/\/+$/, "") : path;
  const home = clean === "/" || clean === "/index.html";
  const page = Object.hasOwn(PAGE_META, clean) ? PAGE_META[clean] : null;
  if (head) {
    if (home || page) return res;
    return new Response(null, { status: 404, headers: { "content-type": "text/html; charset=utf-8", "x-robots-tag": "noindex" } });
  }
  try {
    const app = makeApp(env, deps, { request, ctx });
    const shell = await res.clone().text();
    const headers = new Headers(res.headers);
    headers.delete("content-length");
    headers.delete("etag");
    if (home) return new Response(ssr.absolutizeMeta(shell, app.site, { canonical: `${app.site}/` }), { status: 200, headers });
    if (page) {
      const html = ssr.absolutizeMeta(ssr.pageMeta(shell, { ...page, url: `${app.site}${clean}` }), app.site);
      return new Response(html, { status: 200, headers });
    }
    headers.set("cache-control", NOT_FOUND_CACHE);
    headers.set("x-robots-tag", "noindex");
    return new Response(ssr.absolutizeMeta(ssr.noindexShell(ssr.pageMeta(shell, ssr.NOT_FOUND_META)), app.site), { status: 404, headers });
  } catch {
    return res;
  }
}

let warnedOrigin = false;

// Every request: the canonical host first, then the routes, then the security headers.
//   - SITE_ORIGIN empty on a public host: links (canonical, og:url, cards, sitemap) would follow
//     whatever host was asked for, so this is logged once per isolate. Set it before deploying.
//   - ENFORCE_SITE_ORIGIN = "true": any other host (the workers.dev address, an old domain) is
//     redirected to SITE_ORIGIN, so there is one address per page. Never for local development.
//   - SITE_ORIGIN is https and the request came over plain http: GET and HEAD are redirected (301)
//     to the same path over https, and anything else (a POST to /api/relay or /api/report) is
//     refused, so nothing is ever answered or accepted in clear text. Never for a local host.
//     Static files that skip the Worker (/js/*, /fonts/*, the stylesheet, the images) are not
//     covered by this: turn on "Always Use HTTPS" for the zone (web/DEPLOY.md).
export async function handle(request, env, ctx, deps = {}) {
  const url = new URL(request.url);
  const local = LOCAL_HOST.test(url.hostname);
  const site = String(env.SITE_ORIGIN || "").replace(/\/+$/, "");
  const rpc = networkProfile(liveGeneration(deps.config || {}, env).network).rpc;
  if (!site && !local && !warnedOrigin) {
    warnedOrigin = true;
    (deps.log || ((line) => console.log(line)))(JSON.stringify({ warning: "site_origin_empty", host: url.host }));
  }
  const getLike = request.method === "GET" || request.method === "HEAD";
  const moved = (location) =>
    withSecurityHeaders(new Response(null, { status: 301, headers: { location, "cache-control": "public, max-age=3600" } }), url, rpc);
  if (site && !local && env.ENFORCE_SITE_ORIGIN === "true" && getLike) {
    let want = "";
    try {
      want = new URL(site).host;
    } catch {
      want = "";
    }
    if (want && want !== url.host) return moved(`${site}${url.pathname}${url.search}`);
  }
  if (url.protocol === "http:" && /^https:\/\//i.test(site) && !local && !DEV_HOST.test(url.hostname)) {
    if (getLike) return moved(`https://${url.host}${url.pathname}${url.search}`);
    return withSecurityHeaders(fail(403, "https_required", "Send this request over https.", NO_STORE), url, rpc);
  }
  return withSecurityHeaders(await route(request, env, ctx, deps, url), url, rpc);
}

async function route(request, env, ctx, deps, url) {
  const path = url.pathname;
  const isApi = path.startsWith("/api/");
  const workerPath = isApi || /^\/(v|p|og|t)\//.test(path) || path === "/sitemap.xml";
  if (!workerPath) return staticRoute(request, env, ctx, deps, path);
  if (!env.DB) {
    if (isApi) return unavailableJson();
    return env.ASSETS.fetch(request);
  }
  const app = makeApp(env, deps, { request, ctx });
  try {
    if (isApi) return await apiRoute(app, path, request.method);
    const get = request.method === "GET" || request.method === "HEAD";
    if (!get) return new Response("method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    let m;
    if ((m = path.match(/^\/og\/(v|p)\/(\d{1,16})\.png$/)) && posInt(m[2])) return await imageRoute(app, m[1], posInt(m[2]));
    if ((m = path.match(/^\/(v|p)\/(\d{1,16})\/?$/)) && posInt(m[2])) return await pageRoute(app, m[1], posInt(m[2]));
    if ((m = path.match(/^\/t\/([^/]*)\/?$/))) return await txPage(app, m[1]);
    if (path === "/sitemap.xml") return await sitemapRoute(app);
    if (/^\/(v|p)\//.test(path)) {
      const config = publicConfig(app, await app.context());
      return shellPage(app, ssr.errorParts({ kind: path[1], id: null, error: "not_found", config }), 404, {
        "cache-control": NOT_FOUND_CACHE, "x-robots-tag": "noindex",
      });
    }
    if (path.startsWith("/og/")) return new Response("not found", { status: 404, headers: { "cache-control": NOT_FOUND_CACHE } });
    return staticRoute(request, env, ctx, deps, path);
  } catch (e) {
    app.log(JSON.stringify({ error: String(e?.stack || e).slice(0, 800), path }));
    if (isApi) return fail(500, "internal", undefined, NO_STORE);
    return new Response("Something went wrong. Please try again.", { status: 500, headers: { "content-type": "text/plain; charset=utf-8", ...NO_STORE } });
  }
}

// ------------------------------------------------------------------ cron

export async function scheduled(env, deps = {}, ctx = null) {
  if (!env.DB) return { errors: ["no database"] };
  const app = makeApp(env, deps, { ctx, cron: true });
  // Rows whose listing flag an older rule computed (or none, before migration 0006): first, and
  // without the chain, so the lists fill even while the network is unreachable.
  let relisted = 0;
  let relistError = null;
  try {
    relisted = await refreshListing(env.DB);
  } catch (e) {
    relistError = `listing: ${String(e?.message || e).slice(0, 200)}`;
  }
  const report = await runCron(app);
  report.relisted = relisted;
  // After the mirror's own work: stored flags that no longer match the rule (a row an older Worker
  // changed during a rollback), a slice of the table per run.
  try {
    report.relist_fixed = await auditListing(env.DB);
  } catch (e) {
    report.relist_fixed = 0;
    report.errors.push(`listing audit: ${String(e?.message || e).slice(0, 200)}`);
  }
  if (relistError) report.errors.push(relistError);
  try {
    // The relay's balance and today's count, for /api/config and /api/health (fee networks only).
    await relayCron(app);
  } catch (e) {
    report.errors.push(`relay: ${String(e?.message || e).slice(0, 200)}`);
  }
  try {
    await dropOldSalts(env.DB);
    await pruneOld(env.DB);
    await env.DB
      .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('cron_at', ?1, ?1) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = ?1")
      .bind(nowIso())
      .run();
  } catch (e) {
    report.errors.push(`housekeeping: ${e?.message || e}`);
  }
  app.log(JSON.stringify({ cron: { ...report, stats: report.stats ? "ok" : null } }));
  return report;
}

// For tests: forget per-isolate caches and budgets.
export function resetState() {
  resetMirrorState();
  resetMetricsState();
  resetRelayState();
  renderInflight.clear();
  renderTimes = [];
  fallbackCache = null;
  shellCache = { at: 0, html: "" };
  cardVer = { cards: undefined, v: "1" };
  for (const l of [readLimiter, cronLimiter, ingestLimiter, txLimiter, explorerLimiter]) l.reset();
  warnedOrigin = false;
}
