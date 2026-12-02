// The D1 mirror of the contract (BN-06): generations, items, verified transactions and the
// settings row. Pure logic over a D1-compatible `db` and a chain client from chain.js, so
// node:test runs it against node:sqlite.
//
// `app` (built in api.js) carries: db, chain, live (the generation from config), jury (from
// web/worker/jury.js), waitUntil, log, and event(ev) for metrics.

import { verifyCode } from "../shared/copy.js";
import { normClaim } from "../shared/claim.js";
import { contractsOf, parseProof } from "../shared/relay.js";
import { APPROVED, LISTING_RULE, listing } from "../shared/listing.js";
import { ACCEPTED_LIKE, CREATING, FAILED, METHODS, classifyTx, isContractGone, isMissing, isPair, isTimeoutStatus, toHex } from "./chain.js";
import { REPORTED_SQL, bumpDrev } from "./moderation.js";

// The product is English only: every claim, summary and reasoning is written in English, whatever
// language the post was in. Items are served (and their items.lang column kept) as "en"; checks
// mirrored from an earlier contract may still carry another language code on chain.
export const ITEM_LANG = "en";

export const nowIso = () => new Date().toISOString();
const lc = (s) => String(s ?? "").toLowerCase();
const posInt = (x) => {
  const n = Number(x);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
export function parseJson(s, fallback = null) {
  if (s === null || s === undefined || s === "") return fallback;
  if (typeof s !== "string") return s;
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
}
const sameInstant = (a, b) => {
  const x = Date.parse(a), y = Date.parse(b);
  return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 2000;
};

// How far above the cached count a live read is still tried, to catch items created since the
// last stats() call (a contract finishes at most about one transaction a minute). The slack
// grows by SLACK_PER_MINUTE for every minute the cached count has aged.
export const LIVE_SLACK = 5;
export const SLACK_PER_MINUTE = 2;

// An item whose transaction is unknown counts as final once its last change is this old (on
// studionet a transaction is final a few minutes after it is accepted).
export const GUESS_FINAL_MS = 3600e3;

// ------------------------------------------------------------------ generations

// The live generation comes from web/config.js (NETWORK, GEN, CONTRACT, FIRST_ID; defaults
// studionet, s1 and 1 while config.js still holds only CONTRACT). A local-only override
// (DEV_GEN + DEV_CONTRACT, optionally DEV_FIRST_ID and DEV_NETWORK, passed with
// `wrangler dev --var` or set in web/.dev.vars) points the Worker at another contract for
// testing without editing config.js. It applies only together with ALLOW_DEV_OVERRIDES = "true",
// which production never sets: a stray DEV_* var must not repoint the live site (and drop its
// mirrored rows). The address keeps its checksummed case: Studio's gen_call does not find
// "0xc5d8..." lowercase. Compare addresses lowercased.
//
// A pair (docs/relay-design.md): `address` is the checks contract and `address_p` the promises
// contract (config.js CONTRACT_PROMISES, or DEV_CONTRACT_PROMISES next to DEV_CONTRACT). With one
// contract for everything `address_p` is "".
export const devOverrides = (env) => env?.ALLOW_DEV_OVERRIDES === "true";
export function liveGeneration(config = {}, env = {}) {
  if (devOverrides(env) && env.DEV_GEN && env.DEV_CONTRACT) {
    const c = contractsOf({ CONTRACT: env.DEV_CONTRACT, CONTRACT_PROMISES: env.DEV_CONTRACT_PROMISES });
    return {
      gen: String(env.DEV_GEN),
      network: String(env.DEV_NETWORK || config.NETWORK || "studionet"),
      address: c.checks,
      address_p: c.split ? c.promises : "",
      first_id: posInt(env.DEV_FIRST_ID) || 1,
    };
  }
  const c = contractsOf(config);
  return {
    gen: String(config.GEN || "s1"),
    network: String(config.NETWORK || "studionet"),
    address: c.checks,
    address_p: c.split ? c.promises : "",
    first_id: posInt(config.FIRST_ID) || 1,
  };
}

// The contract that holds a kind of item ("v" checks, "p" promises) in a generation: the promises
// contract of a pair for promises, else the generation's one address.
export const contractOf = (gen, kind) => (kind === "p" && gen?.address_p ? gen.address_p : gen?.address);

// ------------------------------------------------------------------ generations that left the chain
//
// A testnet can redeploy its consensus contracts on the same chain (Testnet Bradbury did on
// 24 November 2026, docs/testnet.md). The node then answers "contract not found" for every
// contract of the deployment before: nothing can be read from it again, and nothing will ever
// change in it. Such a generation is "gone". Its items stay exactly as the mirror holds them
// (pages, cards, vote tallies), and the Worker stops asking the chain about them:
//   - the cron does not finalize, tally or page them (runCron), and a provisional row becomes
//     final by age;
//   - an id of such a generation that is not mirrored is a 404, not "the network is busy";
//   - an item links the chain explorer's page of its contract (which still exists there) and not
//     the GenLayer explorer's transaction page (which no longer knows the transaction).
// When it is the CURRENT generation that is gone, the site says so: /api/config and /api/health
// carry contract_missing, the relay takes no requests ("maintenance") and the pages show the
// "network is being upgraded" banner, until web/config.js names a new generation.
//
// The names live in one settings row, {"<gen>": "<when it was first seen gone>"}, which
// loadContext reads with the other settings: no extra round trip, no schema change.
export const GONE_KEY = "contracts_gone";
export const goneOf = (settings) => {
  const v = parseJson(settings?.[GONE_KEY], {});
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
};
// Closed generations are asked too, by the cron (runCron step 1b): the owner may switch config.js to
// a new generation before any cron run of this Worker saw the old one missing, and then nothing
// else would ever ask (every id of the old generation is mirrored, so no visitor read reaches the
// chain). One settings row holds when each closed generation is due again, {"<gen>": "<when>"}:
// a day after its contract answered, an hour after a read that failed for another reason.
export const PROBE_KEY = "gone_probe";
export const PROBE_EVERY_MS = 24 * 3600e3;
export const PROBE_RETRY_MS = 3600e3;
export const isGone = (ctx, gen) => !!gen && Object.hasOwn(ctx?.gone || {}, typeof gen === "string" ? gen : gen.gen);

// Writes the row when it changes: `add` are generation names seen gone now, `remove` ones that
// answer again. Updates ctx.gone in place and bumps drev (cached items carry their links).
export async function setGone(app, ctx, { add = [], remove = [] } = {}) {
  const next = { ...(ctx.gone || {}) };
  const added = add.filter((g) => g && !Object.hasOwn(next, g));
  const removed = remove.filter((g) => Object.hasOwn(next, g));
  if (!added.length && !removed.length) return false;
  for (const g of added) next[g] = nowIso();
  for (const g of removed) delete next[g];
  await app.db.batch([
    app.db
      .prepare("INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT (key) DO UPDATE SET value = ?2, updated_at = ?3")
      .bind(GONE_KEY, JSON.stringify(next), nowIso()),
    bumpDrev(app.db),
  ]);
  ctx.gone = next;
  // One line when it happens, not one per run.
  if (added.length) app.log?.(JSON.stringify({ contract_missing: added }));
  if (removed.length) app.log?.(JSON.stringify({ contract_back: removed }));
  return true;
}

const GEN_COLS = "gen, network, address, address_p, first_id, last_id, stats, stats_at";

// Makes the live generation the open one and closes every other open generation at the highest
// id it reached. Returns all generation rows. When the live generation's name now points at
// another contract (a local setting changed, or config.js was rewritten by a redeploy), the rows
// mirrored from the old contract are dropped: they would answer for ids of the new one.
// Takedowns stay (hiding too much is the safe side).
export async function ensureGeneration(db, live, log = null) {
  if (!live?.address) return (await db.prepare(`SELECT ${GEN_COLS} FROM generations`).all()).results;
  const cur = await db.prepare("SELECT address, address_p FROM generations WHERE gen = ?").bind(live.gen).first();
  const stmts = [];
  if (cur && (lc(cur.address) !== lc(live.address) || lc(cur.address_p) !== lc(live.address_p))) {
    stmts.push(db.prepare("DELETE FROM items WHERE gen = ?").bind(live.gen));
    stmts.push(db.prepare("DELETE FROM txs WHERE gen = ?").bind(live.gen));
    stmts.push(bumpDrev(db));
    log?.(JSON.stringify({ generation_moved: live.gen, from: lc(cur.address).slice(0, 10), to: lc(live.address).slice(0, 10) }));
  }
  stmts.push(
    db
      .prepare(
        `INSERT INTO generations (gen, network, address, first_id, last_id, created_at, address_p) VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6)
         ON CONFLICT (gen) DO UPDATE SET network = ?2, first_id = ?4, last_id = NULL,
           stats = CASE WHEN lower(generations.address) = lower(?3) AND lower(COALESCE(generations.address_p, '')) = lower(COALESCE(?6, ''))
             THEN generations.stats ELSE NULL END,
           stats_at = CASE WHEN lower(generations.address) = lower(?3) AND lower(COALESCE(generations.address_p, '')) = lower(COALESCE(?6, ''))
             THEN generations.stats_at ELSE NULL END,
           address = ?3, address_p = ?6`
      )
      .bind(live.gen, live.network, live.address, live.first_id, nowIso(), live.address_p || null)
  );
  await db.batch(stmts);
  const gens = (await db.prepare(`SELECT ${GEN_COLS} FROM generations`).all()).results;
  for (const g of gens) {
    if (g.gen === live.gen || g.last_id !== null) continue;
    const maxRow = await db.prepare("SELECT MAX(id) AS m FROM items WHERE gen = ?").bind(g.gen).first("m");
    const s = latestIds(g);
    g.last_id = Math.max(g.first_id - 1, maxRow || 0, s.v || 0, s.p || 0);
    await db.prepare("UPDATE generations SET last_id = ? WHERE gen = ?").bind(g.last_id, g.gen).run();
  }
  return gens;
}

// Highest check and promise ids according to a generation's cached stats() (v1: counts from 1;
// v2: latest_check_id / latest_promise_id). null when unknown.
export function latestIds(g) {
  const s = parseJson(g?.stats);
  if (!s || typeof s !== "object") return { v: null, p: null };
  const first = Number.isFinite(s.first_id) ? s.first_id : g.first_id;
  const pick = (latest, count) =>
    Number.isFinite(latest) && latest > 0 ? latest : Number.isFinite(count) ? first - 1 + count : null;
  return { v: pick(s.latest_check_id, s.checks), p: pick(s.latest_promise_id, s.promises) };
}

// The generation that owns an id: the live one from its first id up, else a closed one whose
// range holds it.
export function genForId(ctx, id) {
  const live = ctx.live;
  if (live && id >= live.first_id) return live;
  let best = null;
  for (const g of ctx.gens) {
    if (g === live || g.last_id === null) continue;
    if (id >= g.first_id && id <= g.last_id && (!best || g.first_id > best.first_id)) best = g;
  }
  return best;
}

// SQL condition (on items aliased "i", one bound parameter: liveFirstId(ctx)) for rows a
// generation still serves: the live one, and closed ones within their id range below the live
// first id, the same rule as genForId. A stale or test generation never mixes into the feed,
// the sitemap, find or the counts.
export const VISIBLE_GEN =
  "EXISTS (SELECT 1 FROM generations g WHERE g.gen = i.gen AND (g.last_id IS NULL OR (i.id >= g.first_id AND i.id <= g.last_id AND i.id < ?)))";
// SQL condition (on items aliased "i", no bound parameter) for rows of the CURRENT generation: the
// open one (last_id NULL), from its first id up. The public lists (feed, sitemap) and the owner's
// queue use it: after a redeploy the items of the contract before it keep their pages for whoever
// holds a link (VISIBLE_GEN, served noindex), but they are not listed next to the current ones.
export const LIVE_GEN = "EXISTS (SELECT 1 FROM generations g WHERE g.gen = i.gen AND g.last_id IS NULL AND i.id >= g.first_id)";
export const liveFirstId = (ctx) => (ctx?.live ? Number(ctx.live.first_id) : Number.MAX_SAFE_INTEGER);

export const ROW_COLS =
  "gen, kind, id, data, status, lang, tx_hash, settle_tx_hash, jury, provisional, hidden, reviewed, requests, post_id, claim_key, actor, created_at, updated_at, checked_at, listed, listed_rule";

// One D1 round trip for what every route needs: settings (rev, drev, writes_paused), the
// generations, and optionally the hidden entry and the mirrored row for (kind, id).
export async function loadContext(db, live, probe = null, log = null) {
  const stmts = [
    db.prepare(`SELECT key, value FROM settings WHERE key IN ('rev', 'drev', 'writes_paused', 'relay_state', '${GONE_KEY}', '${PROBE_KEY}')`),
    db.prepare(`SELECT ${GEN_COLS} FROM generations`),
  ];
  if (probe) {
    stmts.push(db.prepare("SELECT gen, reason_code, created_at FROM hidden WHERE kind = ? AND id = ?").bind(probe.kind, probe.id));
    if (probe.row) {
      stmts.push(db.prepare(`SELECT ${ROW_COLS} FROM items WHERE kind = ? AND id = ?`).bind(probe.kind, probe.id));
      stmts.push(db.prepare(`SELECT ${REPORTED_SQL("?", "?")} AS n`).bind(probe.kind, probe.id));
    }
  }
  const res = await db.batch(stmts);
  const settings = Object.fromEntries(res[0].results.map((r) => [r.key, r.value]));
  let gens = res[1].results;
  const cur = gens.find((g) => g.gen === live?.gen);
  const stale =
    live?.address &&
    (!cur || cur.address !== live.address || (cur.address_p || "") !== (live.address_p || "") || cur.first_id !== live.first_id ||
      cur.network !== live.network ||
      cur.last_id !== null || gens.some((g) => g.gen !== live.gen && g.last_id === null));
  if (stale) gens = await ensureGeneration(db, live, log);
  const ctx = {
    settings,
    rev: Number(settings.rev) || 1,
    drev: Number(settings.drev) || 1,
    gens,
    live: live?.address ? gens.find((g) => g.gen === live.gen) || null : null,
    gone: goneOf(settings),
  };
  if (probe) {
    ctx.gen = genForId(ctx, probe.id);
    const h = ctx.gen ? res[2].results.find((r) => r.gen === ctx.gen.gen) : null;
    ctx.hidden = h ? { reason: h.reason_code, date: h.created_at } : null;
    if (probe.row) {
      ctx.row = ctx.gen ? res[3].results.find((r) => r.gen === ctx.gen.gen) || null : null;
      // Whether enough different visitors reported the item (LIST_REPORTS_TO_UNLIST; ids never
      // repeat across generations).
      ctx.reported = Number(res[4].results[0]?.n) === 1;
    }
  }
  return ctx;
}

// Highest id known for (generation, kind): cached stats or the mirror, whichever is higher;
// a closed generation is bounded by its last id. null when nothing is known.
export async function knownLatest(db, gen, kind) {
  const fromStats = latestIds(gen)[kind];
  const fromRows = await db.prepare("SELECT MAX(id) AS m FROM items WHERE gen = ? AND kind = ?").bind(gen.gen, kind).first("m");
  const vals = [fromStats, fromRows].filter((x) => Number.isFinite(x));
  if (vals.length) return Math.max(...vals);
  return gen.last_id ?? null;
}

// ------------------------------------------------------------------ items

const X_STATUS = /\/status(?:es)?\/(\d{1,25})/;

// The contract dict as stored and served: v1 and v2 shapes, never X post text.
export function normalizeDict(kind, d) {
  const o = { ...(d && typeof d === "object" ? d : {}) };
  delete o.post_text;
  if (kind === "v") {
    if (typeof o.post_id !== "string") {
      const m = String(o.post_url || "").match(X_STATUS);
      o.post_id = m ? m[1] : "";
    }
    o.lang = ITEM_LANG;
    if (!Array.isArray(o.sources)) o.sources = [];
  } else {
    if (typeof o.handle_verified !== "boolean") o.handle_verified = false;
    if (!Array.isArray(o.evidence_urls)) o.evidence_urls = [];
  }
  return o;
}

export const statusOfDict = (kind, d) => String((kind === "v" ? d?.verdict : d?.status) || "");

// The contract's key for a typed claim, _claim_key(_typed(claim)): "c:" + sha-256 hex of the claim as
// the contract compares it (shared/claim.js: links and invisible characters dropped, compatibility
// forms folded, spacing collapsed, cut at 400 characters, case folded, the punctuation at the end
// removed). The same claim typed with other spacing, case, a link or a final full stop finds the
// same check, exactly as check_claim would answer it (R-04).
export async function claimKey(text) {
  const norm = normClaim(text);
  if (!norm) return null;
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(norm));
  return "c:" + toHex(new Uint8Array(buf));
}

export async function getRow(db, gen, kind, id) {
  return db.prepare(`SELECT ${ROW_COLS} FROM items WHERE gen = ? AND kind = ? AND id = ?`).bind(gen, kind, id).first();
}

const MIRROR_FIELDS = [
  "data", "status", "lang", "tx_hash", "settle_tx_hash", "jury", "provisional", "post_id", "claim_key", "actor", "created_at", "listed", "listed_rule",
];

// items.listed for a row: the automatic listing rule's answer (web/shared/listing.js).
const listedFlag = (row) => (listing(row).listed ? 1 : 0);

// When the transaction behind a change is unknown: provisional while the change is recent.
export function guessProvisional(when) {
  const t = Date.parse(when || "");
  return Number.isFinite(t) && Date.now() - t < GUESS_FINAL_MS ? 1 : 0;
}

// The moment of an item's latest change, and a mark that differs whenever the dict changed in a
// way a transaction caused (a promise settled, re-tried or verified).
const changedAt = (kind, d) => (kind === "p" ? d.settled_at || d.last_try_at || d.created_at : d.created_at);
const changeMark = (kind, d) =>
  kind === "p" ? [d.status, d.settled_at, d.last_try_at, d.handle_verified].join("|") : String(d.created_at || "");

// The transaction that decides whether an item is final: the creating one for checks, the latest
// settle or verify transaction (else the creating one) for promises.
export const governingHash = (row) => (row.kind === "p" ? row.settle_tx_hash || row.tx_hash : row.tx_hash) || null;

// Insert or update the mirror-owned columns of an item (never hidden or reviewed, which belong
// to moderation). listed (the automatic listing rule's answer) is computed here from what is stored,
// so it follows every change of the verdict, the sources, the text and the provisional flag. input: { gen, kind, dict, tx_hash?, settle_tx_hash?, jury?, provisional?,
// claimText? }. tx_hash is only set when the row has none; jury and provisional only when given
// (without them, an unchanged item keeps its flag and a changed one is guessed from its age).
export async function upsertItem(db, input) {
  const { gen, kind } = input;
  const d = normalizeDict(kind, input.dict);
  const id = Number(d.id);
  if (!Number.isSafeInteger(id) || id < 1) throw new Error("upsertItem: dict without a valid id");
  const old = await getRow(db, gen, kind, id);
  const typed = kind === "v" && !d.post_id;
  const key = typed ? (await claimKey(input.claimText)) || old?.claim_key || (await claimKey(d.claim)) : null;
  const created = d.created_at || old?.created_at || null;
  const oldData = old ? parseJson(old.data, {}) || {} : null;
  const next = {
    data: JSON.stringify(d),
    status: statusOfDict(kind, d),
    lang: ITEM_LANG,
    tx_hash: old?.tx_hash || input.tx_hash || null,
    settle_tx_hash: input.settle_tx_hash || old?.settle_tx_hash || null,
    jury: input.jury ? JSON.stringify(input.jury) : old?.jury ?? null,
    provisional:
      input.provisional === true || input.provisional === false
        ? Number(input.provisional)
        : old && changeMark(kind, oldData) === changeMark(kind, d)
          ? old.provisional
          : guessProvisional(changedAt(kind, d)),
    post_id: kind === "v" ? d.post_id : "",
    claim_key: key,
    actor: lc(kind === "v" ? d.requested_by : d.maker) || null,
    created_at: created,
    listed_rule: LISTING_RULE,
  };
  next.listed = listedFlag({ kind, ...next });
  if (old && MIRROR_FIELDS.every((f) => (old[f] ?? null) === (next[f] ?? null))) return { changed: false, row: old };
  const now = nowIso();
  await db.batch([
    db
      .prepare(
        `INSERT INTO items (gen, kind, id, data, status, lang, tx_hash, settle_tx_hash, jury, provisional, hidden, reviewed, requests,
           post_id, claim_key, actor, created_at, updated_at, checked_at, listed, listed_rule)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10,
           EXISTS (SELECT 1 FROM hidden h WHERE h.gen = ?1 AND h.kind = ?2 AND h.id = ?3), 0, 1, ?11, ?12, ?13, ?14, ?15, ?15, ?16, ?17)
         ON CONFLICT (gen, kind, id) DO UPDATE SET data = ?4, status = ?5, lang = ?6, tx_hash = ?7, settle_tx_hash = ?8,
           jury = ?9, provisional = ?10, post_id = ?11, claim_key = ?12, actor = ?13, created_at = ?14, updated_at = ?15, checked_at = ?15,
           listed = ?16, listed_rule = ?17`
      )
      .bind(gen, kind, id, next.data, next.status, next.lang, next.tx_hash, next.settle_tx_hash, next.jury, next.provisional,
        next.post_id, next.claim_key, next.actor, next.created_at, now, next.listed, next.listed_rule),
    bumpDrev(db),
  ]);
  return { changed: true, row: { ...old, gen, kind, id, ...next, updated_at: now } };
}

// Rows whose listed flag was computed by an older rule, or never (every row mirrored before
// migration 0006, and every row after LISTING_RULE is raised): compute it now, at most `limit` rows
// per call. The cron calls this on every run, before it talks to the chain, so the backlog clears
// even while the network is unreachable. Returns how many rows were brought up to date.
// The condition is written as two ranges so the index items_listed_rule (migration 0007) answers it:
// a run that finds nothing reads no item row.
export async function refreshListing(db, limit = 500) {
  const { results } = await db
    .prepare("SELECT gen, kind, id, data, status, provisional FROM items WHERE (listed_rule < ?1 OR listed_rule > ?1) ORDER BY id DESC LIMIT ?2")
    .bind(LISTING_RULE, limit)
    .all();
  if (!results.length) return 0;
  const stmts = results.map((r) =>
    db
      // Not a row the mirror stored again meanwhile: that one is already up to date.
      .prepare("UPDATE items SET listed = ?2, listed_rule = ?1 WHERE gen = ?3 AND kind = ?4 AND id = ?5 AND listed_rule != ?1")
      .bind(LISTING_RULE, listedFlag(r), r.gen, r.kind, r.id)
  );
  stmts.push(bumpDrev(db));
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return results.length;
}

// A second look at rows the current rule already computed, `limit` rows per call, going round the
// table (the place is kept in settings.listing_cursor): a stored flag that no longer matches what
// the rule says about the row is corrected. That happens when something changed the row without
// recomputing the flag, which the current code never does but an older Worker does (after
// `wrangler rollback` it writes data, status and provisional and leaves listed alone). The feed and
// the sitemap read the stored flag while an item page computes the rule, so this is also what
// brings the two back in line. Returns how many flags were corrected.
export async function auditListing(db, limit = 100) {
  const from = Number(await db.prepare("SELECT value FROM settings WHERE key = 'listing_cursor'").first("value")) || 0;
  const { results } = await db
    .prepare(
      "SELECT rowid AS rid, gen, kind, id, data, status, provisional, listed, updated_at FROM items WHERE listed_rule = ? AND rowid > ? ORDER BY rowid LIMIT ?"
    )
    .bind(LISTING_RULE, from, limit)
    .all();
  const wrong = results.filter((r) => listedFlag(r) !== Number(r.listed));
  const stmts = wrong.map((r) =>
    db
      // Only the row as it was read: one the mirror stored again meanwhile is already right.
      .prepare("UPDATE items SET listed = ?1 WHERE gen = ?2 AND kind = ?3 AND id = ?4 AND listed_rule = ?5 AND provisional = ?6 AND status IS ?7 AND updated_at IS ?8")
      .bind(listedFlag(r), r.gen, r.kind, r.id, LISTING_RULE, r.provisional, r.status, r.updated_at)
  );
  if (wrong.length) stmts.push(bumpDrev(db));
  // Round again from the start once the end is reached.
  const next = results.length < limit ? 0 : Number(results[results.length - 1].rid);
  if (next !== from) {
    stmts.push(
      db
        .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('listing_cursor', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = ?2")
        .bind(String(next), nowIso())
    );
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  return wrong.length;
}

// requests = accepted creating transactions that resolved to this item (at least 1). Called
// once per newly verified creating transaction; bumps drev so cached API copies refresh.
export async function refreshRequests(db, gen, kind, id) {
  await db.batch([
    db
      .prepare(
        `UPDATE items SET requests = MAX(1,
           (SELECT COUNT(*) FROM txs WHERE txs.gen = items.gen AND txs.kind = items.kind AND txs.id = items.id
              AND txs.method IN ('check_post', 'check_claim', 'make_promise') AND txs.error IS NULL)
           + CASE WHEN items.tx_hash IS NOT NULL AND NOT EXISTS (SELECT 1 FROM txs WHERE txs.hash = items.tx_hash) THEN 1 ELSE 0 END)
         WHERE gen = ? AND kind = ? AND id = ?`
      )
      .bind(gen, kind, id),
    bumpDrev(db),
  ]);
}

// r: { hash, gen, kind, id?, method, status, result?, error?, timings?, created_at, sender }
async function recordTx(db, r) {
  await db
    .prepare(
      `INSERT INTO txs (hash, gen, kind, id, method, status, result, error, queue_ms, exec_ms, created_at, sender, checked_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
       ON CONFLICT (hash) DO UPDATE SET gen = COALESCE(?2, txs.gen), kind = COALESCE(?3, txs.kind), id = COALESCE(?4, txs.id),
         method = COALESCE(?5, txs.method), status = ?6, result = COALESCE(?7, txs.result), error = ?8,
         queue_ms = COALESCE(?9, txs.queue_ms), exec_ms = COALESCE(?10, txs.exec_ms),
         sender = COALESCE(?12, txs.sender), checked_at = ?13`
    )
    .bind(
      r.hash, r.gen ?? null, r.kind ?? null, r.id ?? null, r.method ?? null, r.status ?? null,
      r.result === undefined ? null : JSON.stringify(r.result), r.error ?? null,
      r.timings?.queue_ms ?? null, r.timings?.exec_ms ?? null, r.created_at ?? null, r.sender || null, nowIso()
    )
    .run();
}

// What the contract stores about a post but no page, card or API answer may carry: the post's
// words, its author's handle, the search query (it may name the author) and the text hash.
const NEVER_SERVED = ["post_text", "author", "query", "text_hash"];

// Item as served by the API, the boot JSON and the feed (docs/v2-spec.md section 3). A post's
// link is always the handle-free https://x.com/i/status/<id>.
// archived: the item's generation is gone from the chain (see "generations that left the chain").
// Its link is then `archive`, the chain explorer's page of the contract (or nothing where the
// network has no such explorer), and the item says archived: true so the site builds no
// transaction link of its own.
export function toItem(row, { gen, showSetup = false, explorer, archived = false, archive = "" }) {
  const data = parseJson(row.data, {}) || {};
  for (const k of NEVER_SERVED) delete data[k];
  if (row.kind === "v" && /^\d{1,25}$/.test(String(data.post_id || ""))) data.post_url = `https://x.com/i/status/${data.post_id}`;
  const tx = row.tx_hash || null;
  const item = {
    ...data,
    kind: row.kind,
    gen: row.gen,
    tx_hash: tx,
    settle_tx_hash: row.kind === "p" ? row.settle_tx_hash || null : null,
    jury: stripSetup(parseJson(row.jury), showSetup),
    provisional: !!row.provisional,
    requests: Math.max(1, Number(row.requests) || 1),
    reviewed: Number(row.reviewed) === APPROVED, // the owner approved it for the public lists
    explorer_url: archived
      ? (archive ? `${archive}/address/${contractOf(gen, row.kind) || ""}` : "")
      : tx ? `${explorer}/tx/${tx}` : `${explorer}/address/${contractOf(gen, row.kind) || ""}`,
  };
  if (archived) item.archived = true;
  if (row.kind === "v") item.lang = ITEM_LANG; // also for rows mirrored before the product was English only
  if (row.kind === "p") item.verify_code = verifyCode(item);
  return item;
}

// The configured model label leaves the Worker only when SHOW_MODEL_SETUP is "true".
export function stripSetup(jury, show) {
  if (!jury || typeof jury !== "object") return null;
  if (show) return jury;
  const copy = structuredClone(jury);
  for (const round of Array.isArray(copy.rounds) ? copy.rounds : []) {
    for (const seat of Array.isArray(round?.seats) ? round.seats : []) if (seat && typeof seat === "object") delete seat.setup;
  }
  if (Array.isArray(copy.seats)) for (const seat of copy.seats) if (seat && typeof seat === "object") delete seat.setup;
  return copy;
}

// ------------------------------------------------------------------ ingest (POST /api/ingest)

const unavailable = (message) => ({
  status: 503,
  body: { error: "unavailable", message: message || "GenLayer's test network is busy. Try again in a moment." },
  headers: { "retry-after": "30", "cache-control": "no-store" },
});

function safeJury(app, tx) {
  try {
    return app.jury ? app.jury(tx) || null : null;
  } catch (e) {
    app.log?.(JSON.stringify({ jury_error: String(e?.message || e) }));
    return null;
  }
}

// The item's governing transaction reached FINALIZED: read that transaction again (the jury is
// stored when it is ACCEPTED and refreshed now) and the item once (an appeal can still change
// the result before finality), then clear the provisional flag. One gen_call. Throws when the
// chain cannot answer; the caller keeps the row provisional and the cron tries again.
export async function finalizeRow(app, row, hash, gens) {
  const g = gens.find((x) => x.gen === row.gen);
  if (!g) return false;
  const tx = await app.chain.getTx(hash);
  const dict = await app.chain.genCall(contractOf(g, row.kind), row.kind === "v" ? "get_check" : "get_promise", [Number(row.id)]);
  if (!dict || typeof dict !== "object" || Number(dict.id) !== Number(row.id)) throw new Error("the contract did not return this item");
  const c = tx ? classifyTx(tx, gens) : null;
  const input = { gen: row.gen, kind: row.kind, dict, provisional: false };
  if (c?.state === "done" && (row.kind === "v" ? !!CREATING[c.method] : c.method === "settle_promise")) {
    const j = safeJury(app, tx);
    if (j) input.jury = j;
  }
  await upsertItem(app.db, input);
  if (c?.status) await app.db.prepare("UPDATE txs SET status = ?, checked_at = ? WHERE hash = ?").bind(c.status, nowIso(), hash).run();
  return true;
}

// A transaction verified before: answer from D1. While it is not final, a cheap status read
// (at most every 15 s) notices FINALIZED; then the item is finalized (finalizeRow) if this
// transaction is the one that governs it.
async function answerKnown(app, known) {
  const { db, chain } = app;
  const row = await getRow(db, known.gen, known.kind, known.id);
  if (!row) return null;
  let status = known.status;
  // A generation that left the chain: its transactions are not known there any more.
  const gone = isGone(await app.context(), known.gen);
  if (!gone && status !== "FINALIZED" && !(Date.now() - Date.parse(known.checked_at) < 15000)) {
    try {
      status = (await chain.getTxStatus(known.hash)) || status;
    } catch {
      /* keep what we know */
    }
    await db.prepare("UPDATE txs SET status = ?, checked_at = ? WHERE hash = ?").bind(status, nowIso(), known.hash).run();
    if (status === "FINALIZED" && row.provisional && governingHash(row) === known.hash) {
      try {
        const ctx = await app.context();
        if (await finalizeRow(app, row, known.hash, ctx.gens)) row.provisional = 0;
      } catch (e) {
        app.log?.(JSON.stringify({ finalize_later: known.hash.slice(0, 12), reason: String(e?.message || e).slice(0, 120) }));
      }
    }
  }
  return { status: 200, body: { kind: known.kind, id: known.id, status, provisional: !!row.provisional } };
}

// Verifies a transaction hash against the chain and mirrors the item it created or changed.
// Accepts only our contracts (generations), the five methods, ACCEPTED or FINALIZED status and a
// SUCCESS leader result. Exactly one gen_call per new transaction; repeated calls are answered
// from D1. Returns { status, body, headers? }.
export async function ingest(app, hash) {
  const { db, chain } = app;
  const known = await db.prepare("SELECT hash, gen, kind, id, method, status, error, checked_at FROM txs WHERE hash = ?").bind(hash).first();
  // On a node network a timeout is a passing state (web/shared/status.js): a failure stored with a
  // timeout status is looked at again, so a transaction that was accepted later is still mirrored.
  const recheck = !!known && known.error !== null && chain.studio === false && isTimeoutStatus(known.status);
  if (known && known.error !== null && !recheck && (FAILED.has(known.status) || known.status === "FINALIZED")) {
    return { status: 422, body: { error: "failed", status: known.status, message: known.error } };
  }
  if (known && known.id !== null && known.error === null) {
    const ans = await answerKnown(app, known);
    if (ans) return ans;
  }

  const notFound = { status: 404, body: { error: "not_found", message: "No transaction with this hash." } };
  if (isUnknownTx(hash)) return notFound;
  let status;
  try {
    status = await chain.getTxStatus(hash);
  } catch (e) {
    return unavailable();
  }
  if (!status) {
    rememberUnknownTx(hash);
    return notFound;
  }
  if (!FAILED.has(status) && status !== "FINALIZED" && !ACCEPTED_LIKE.has(status)) return { status: 202, body: { status } };

  // A timeout status goes on to the receipt as well: classifyTx tells a passing timeout (pending,
  // answered 202 below) from one the network has given up on.
  let tx;
  try {
    tx = await chain.getTx(hash);
  } catch {
    return unavailable();
  }
  if (!tx) {
    rememberUnknownTx(hash);
    return notFound;
  }

  const ctx = await app.context();
  const c = classifyTx(tx, ctx.gens);
  if (c.state === "not_ours") {
    return {
      status: 403,
      body: { error: "not_ours", message: c.reason === "contract" ? "This transaction was sent to another contract." : "This transaction is not a check or a promise." },
    };
  }
  if (c.state === "not_found") return { status: 404, body: { error: "not_found" } };
  if (c.state === "pending") return { status: 202, body: { status: c.status, ...(c.retrying ? { retrying: true } : {}) } };
  // A relayed transaction's sender is the relay for everyone: count the visitor behind it instead.
  const sender = c.tx?.node ? await relaySender(db, hash, c.tx.from) : c.tx?.from;
  if (c.state === "failed") {
    await recordTx(db, {
      hash, gen: c.gen, kind: c.kind, method: c.method, status: c.status, error: String(c.message || "failed").slice(0, 500),
      timings: c.tx.timings, created_at: c.tx.created_at, sender,
    });
    // How a check ended, counted here once per transaction: the website ingests every finished
    // request (the wait screen, and Your checks on the home page) and sends no beacon for it. The
    // browser's own check_error covers only writes that never produced a transaction.
    if (!known && c.kind === "v" && CREATING[c.method]) {
      app.event?.({ type: c.status === "UNDETERMINED" ? "check_no_majority" : "check_error", gen: c.gen, kind: "v" });
    }
    // open: stored by the backstop only (a timeout status on a node network). The network has not
    // closed the transaction, so it is looked at again and the site does not call it lost.
    const open = !!c.tx?.node && isTimeoutStatus(c.status);
    return { status: 422, body: { error: "failed", status: c.status, message: String(c.message || ""), ...(open ? { open: true } : {}) } };
  }

  // done: exactly one contract read for the item, from the ingest budget (cache misses that
  // someone provokes spend another one).
  // unresolved (a node receipt of a creating method, which carries no return value): the same one
  // read, but a lookup that names the new item (resolveNew); its answer is the item's dict.
  const gen = ctx.gens.find((g) => g.gen === c.gen);
  const t = c.tx;
  const readOpts = app.ingestLimiter !== undefined ? { limiter: app.ingestLimiter } : {};
  let dict;
  try {
    dict = c.state === "unresolved"
      ? await resolveNew(chain, gen, t, readOpts)
      : await chain.genCall(contractOf(gen, c.kind), c.kind === "v" ? "get_check" : "get_promise", [c.id], readOpts);
  } catch (e) {
    return unavailable();
  }
  if (c.state === "unresolved") {
    if (!dict) return unavailable("The contract did not return this item yet.");
    c.id = Number(dict.id);
    c.returned = null;
  }
  if (!dict || typeof dict !== "object" || Number(dict.id) !== c.id) return unavailable("The contract did not return this item yet.");

  const old = await getRow(db, c.gen, c.kind, c.id);
  const input = { gen: c.gen, kind: c.kind, dict };
  if (CREATING[c.method]) {
    // A v2 contract answers a repeated check_post with the existing id: that transaction is a
    // request for the item, not its creation. A Studio transaction and the item it made carry the
    // same instant; a node receipt's time is the transaction's, so the item it made is not more
    // than CREATED_WINDOW_MS older.
    const creator = old?.tx_hash === hash ||
      (!old?.tx_hash && (t.node ? madeBy(dict.created_at, t.created_at) : sameInstant(dict.created_at, t.created_at) || !dict.created_at));
    if (creator) {
      input.tx_hash = hash;
      input.provisional = !c.final;
      if (c.kind === "v") input.jury = safeJury(app, tx);
    }
    // The typed text becomes the item's lookup key only when this transaction made the item, or
    // when it is the item's own claim: a receipt that names another item's id never moves a key.
    if (c.method === "check_claim") {
      const typedKey = await claimKey(t.args[0]);
      if (creator || (typedKey && (typedKey === old?.claim_key || typedKey === (await claimKey(dict.claim))))) input.claimText = t.args[0];
      else app.log?.(JSON.stringify({ claim_key_mismatch: hash.slice(0, 12), kind: c.kind, id: c.id }));
    }
  } else {
    const prev = old?.settle_tx_hash && old.settle_tx_hash !== hash
      ? await db.prepare("SELECT created_at FROM txs WHERE hash = ?").bind(old.settle_tx_hash).first("created_at")
      : null;
    if (!prev || Date.parse(t.created_at) >= Date.parse(prev)) {
      input.settle_tx_hash = hash;
      input.provisional = !c.final;
      if (c.method === "settle_promise") input.jury = safeJury(app, tx);
    }
  }
  await upsertItem(db, input);
  await recordTx(db, {
    hash, gen: c.gen, kind: c.kind, id: c.id, method: c.method, status: c.status, result: c.returned, timings: t.timings,
    created_at: t.created_at, sender,
  });
  if (CREATING[c.method]) await refreshRequests(db, c.gen, c.kind, c.id);
  if ((!known || recheck) && c.kind === "v" && CREATING[c.method]) app.event?.({ type: "check_accepted", gen: c.gen, kind: "v", id: c.id });
  const row = await getRow(db, c.gen, c.kind, c.id);
  return { status: 200, body: { kind: c.kind, id: c.id, status: c.status, provisional: !!row?.provisional } };
}

// An item is taken for the one a node transaction made when it is not more than this much older
// than the transaction (docs/relay-design.md 3.2).
export const CREATED_WINDOW_MS = 120e3;
const madeBy = (itemAt, txAt) => {
  const a = Date.parse(itemAt), b = Date.parse(txAt);
  return Number.isFinite(a) && Number.isFinite(b) && a >= b - CREATED_WINDOW_MS;
};

// The item a creating transaction made, where the receipt does not name it (a node receipt): one
// contract read. check_claim and check_post ask the contract for the newest check of the same
// claim or post; make_promise takes, from the newest 20 promises, the one by the same maker (the
// maker proof's signer, else the sender) that is not more than CREATED_WINDOW_MS older than the
// transaction. When several qualify (the transaction is ingested late and the maker made another
// promise since), the one nearest in time is taken. Returns the dict, or null when nothing fits.
async function resolveNew(chain, gen, t, opts) {
  const ours = (d) =>
    d && typeof d === "object" && !Array.isArray(d) && Number.isSafeInteger(Number(d.id)) && Number(d.id) >= gen.first_id ? d : null;
  if (t.method === "check_claim" || t.method === "check_post") {
    return ours(await chain.genCall(contractOf(gen, "v"), t.method === "check_claim" ? "find_claim" : "find_post", [String(t.args[0] ?? "")], opts));
  }
  const list = await chain.genCall(contractOf(gen, "p"), "get_promises", [0, 20], opts);
  const maker = lc(parseProof(t.args[4])?.maker ?? t.from);
  const at = Date.parse(t.created_at);
  let best = null;
  for (const d of Array.isArray(list) ? list : []) {
    if (!ours(d) || !maker || lc(d.maker) !== maker || !madeBy(d.created_at, t.created_at)) continue;
    if (!best || Math.abs(Date.parse(d.created_at) - at) < Math.abs(Date.parse(best.created_at) - at)) best = d;
  }
  return best;
}

// txs.sender for a transaction the relay sent: "relay:<visitor hash>", so that unique requesters
// do not collapse to the relay's one address. Any other transaction keeps its own sender.
async function relaySender(db, hash, from) {
  try {
    const visitor = await db.prepare("SELECT visitor FROM relay WHERE hash = ? AND state = 'sent'").bind(hash).first("visitor");
    return visitor ? `relay:${visitor}` : from;
  } catch {
    return from;
  }
}

// ------------------------------------------------------------------ live reads on a miss

const inflight = new Map();
const recent = new Map();
const unknownTx = new Map();
export function resetMirrorState() {
  inflight.clear();
  recent.clear();
  unknownTx.clear();
}

// Hashes the chain did not know a moment ago: asked again within UNKNOWN_TX_MS, they are answered
// without another upstream call (per isolate; a random hash costs Studio one call, not one per
// request).
export const UNKNOWN_TX_MS = 10000;
export function isUnknownTx(hash) {
  const until = unknownTx.get(hash);
  if (until && until > Date.now()) return true;
  if (until) unknownTx.delete(hash);
  return false;
}
export function rememberUnknownTx(hash, ms = UNKNOWN_TX_MS) {
  if (unknownTx.size >= 2000) unknownTx.delete(unknownTx.keys().next().value);
  unknownTx.set(hash, Date.now() + ms);
}

// How long a live read's answer is remembered in this isolate: an item 30 s (it is in the mirror
// by then), "no such id" a minute, an error 5 s. Cloudflare runs many isolates, so this alone does
// not bound the reads for one id: resolveMiss in api.js also keeps "no such id" in the edge cache
// for the same minute, which every isolate of a location shares. Together, probing ids above the
// count costs about one read per id, minute and location.
export const MISSING_MEMO_MS = 60000;

// One contract read per (generation, kind, id) at a time, remembered briefly, so a burst of
// requests for a fresh item costs at most one gen_call. Results: { ok, dict } |
// { ok: false, missing } | { ok: false, error }. A hit is upserted through waitUntil.
// A generation that left the chain is not asked: { ok: false, missing: true, gone: true }. The
// first read that finds its contract gone marks it (a closed generation nobody had asked since).
export async function liveRead(app, gen, kind, id) {
  const GONE = { ok: false, missing: true, gone: true, error: "gone" };
  const ctx = typeof app.context === "function" ? await app.context() : null;
  if (isGone(ctx, gen)) return GONE;
  const key = `${gen.gen}/${kind}/${id}`;
  const hit = recent.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    try {
      const dict = await app.chain.genCall(contractOf(gen, kind), kind === "v" ? "get_check" : "get_promise", [id]);
      if (!dict || typeof dict !== "object" || Number(dict.id) !== id) return { ok: false, missing: false, error: "bad_answer" };
      return { ok: true, dict };
    } catch (e) {
      if (isContractGone(e)) {
        if (ctx) await setGone(app, ctx, { add: [gen.gen] }).catch(() => {});
        return GONE;
      }
      return { ok: false, missing: isMissing(e), error: e?.kind || "error" };
    }
  })();
  inflight.set(key, p);
  let value;
  try {
    value = await p;
  } finally {
    inflight.delete(key);
  }
  if (recent.size > 500) recent.delete(recent.keys().next().value);
  recent.set(key, { value, until: Date.now() + (value.ok ? 30000 : value.missing ? MISSING_MEMO_MS : 5000) });
  if (value.ok) app.waitUntil(upsertItem(app.db, { gen: gen.gen, kind, dict: value.dict }));
  return value;
}

// ------------------------------------------------------------------ cron (every 2 minutes)

const minutesAgo = (m) => new Date(Date.now() - m * 60e3).toISOString();

// The two halves of the contract's stats(): a pair's checks contract answers for the first, its
// promises contract for the second (each reports zeros for the other half).
const CHECK_STATS = ["checks", "latest_check_id", "verdicts"];
const PROMISE_STATS = ["promises", "latest_promise_id", "promise_status"];

// One stats object for a pair, with the keys the contract's own stats() has. A half that could
// not be read this run (null) keeps what `stored` holds for it.
export function mergeStats(checks, promises, stored = null, firstId = null) {
  const prev = stored && typeof stored === "object" ? stored : {};
  const out = { first_id: checks?.first_id ?? promises?.first_id ?? prev.first_id ?? firstId };
  for (const k of CHECK_STATS) {
    const v = (checks || prev)[k];
    if (v !== undefined) out[k] = v;
  }
  for (const k of PROMISE_STATS) {
    const v = (promises || prev)[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

// One stats() call (two for a pair of contracts, merged into one object); asks closed generations
// of the same network whether their contract is still on the chain (step 1b); pages get_checks /
// get_promises 20 at a time for ids missing in D1; refreshes stale open promises; re-reads
// provisional rows until FINALIZED; finds the creating (and settling) transactions of rows that
// have none through the explorer API; on a node RPC, ingests relayed transactions nobody followed.
export async function runCron(app, limits = {}) {
  const { pages = 5, finals = 3, lookups = 3, relays = 3, juries = 2, probes = 2 } = limits;
  const { db, chain } = app;
  const report = { gen: null, stats: null, upserted: 0, finalized: 0, backfilled: 0, tallied: 0, relayed: 0, reads: 0, errors: [] };
  const ctx = await app.context();
  const gen = ctx.live;
  if (!gen) {
    report.errors.push("no contract configured");
    return report;
  }
  report.gen = gen.gen;
  const budget = { pages, finals, lookups };
  const note = (where, e) => report.errors.push(`${where}: ${String(e?.message || e).slice(0, 200)}`);
  // The current generation's contract is not on the chain (see "generations that left the
  // chain"). While that is so, each run asks once (the stats read of the checks contract, which
  // is also how a contract that answers again is noticed) and does nothing else on the chain. It
  // is reported as contract_missing, not as an error on every run.
  const wasGone = isGone(ctx, gen);
  let missing = false;

  // 1. stats
  if (isPair(gen)) {
    // A pair: check keys from the checks contract, promise keys from the promises contract. When
    // one read fails, that half stays as stored, and stats_at moves only when both are from this run.
    const half = async (address, where) => {
      try {
        const s = await chain.genCall(address, "stats", []);
        report.reads++;
        return s && typeof s === "object" && !Array.isArray(s) ? s : null;
      } catch (e) {
        if (isContractGone(e)) missing = true;
        else note(where, e);
        return null;
      }
    };
    const checks = await half(gen.address, "stats");
    const promises = missing ? null : await half(gen.address_p, "stats promises");
    if (checks || promises) {
      const merged = mergeStats(checks, promises, parseJson(gen.stats), gen.first_id);
      gen.stats = JSON.stringify(merged);
      if (checks && promises) {
        gen.stats_at = nowIso();
        await db.prepare("UPDATE generations SET stats = ?, stats_at = ? WHERE gen = ?").bind(gen.stats, gen.stats_at, gen.gen).run();
      } else {
        await db.prepare("UPDATE generations SET stats = ? WHERE gen = ?").bind(gen.stats, gen.gen).run();
      }
      report.stats = merged;
    }
  } else {
    try {
      const stats = await chain.genCall(gen.address, "stats", []);
      report.reads++;
      if (stats && typeof stats === "object") {
        gen.stats = JSON.stringify(stats);
        await db.prepare("UPDATE generations SET stats = ?, stats_at = ? WHERE gen = ?").bind(gen.stats, nowIso(), gen.gen).run();
        report.stats = stats;
      }
    } catch (e) {
      if (isContractGone(e)) missing = true;
      else note("stats", e);
    }
  }
  if (missing) {
    // The node knows no contract at the current generation's address: the network's GenLayer
    // deployment was replaced, so every generation mirrored from this network went with it.
    report.contract_missing = true;
    await setGone(app, ctx, { add: ctx.gens.filter((g) => g.network === gen.network).map((g) => g.gen) }).catch((e) => note("contract missing", e));
  } else if (wasGone && report.stats) {
    await setGone(app, ctx, { remove: [gen.gen] }).catch((e) => note("contract back", e));
  }
  // Nothing below asks the chain about the current generation while its contract is gone.
  const liveGone = missing || isGone(ctx, gen);

  // 1b. closed generations of the same network that nobody has marked: is their contract still
  // there? At most `probes` reads a run, newest generation first, each generation once a day (see
  // PROBE_KEY). Only while the current contract answers: when it does not, the step above has
  // marked them all, and when the network is down nothing can be learned.
  if (report.stats && !liveGone && probes > 0) {
    const due = goneOf({ [GONE_KEY]: ctx.settings?.[PROBE_KEY] });
    const closed = ctx.gens.filter((g) => g.gen !== gen.gen && g.last_id !== null && g.network === gen.network && g.address && !isGone(ctx, g));
    const ask = closed.filter((g) => !(Date.parse(due[g.gen]) > Date.now())).sort((a, b) => b.first_id - a.first_id).slice(0, probes);
    const found = [];
    for (const g of ask) {
      report.reads++;
      try {
        await chain.genCall(g.address, "stats", []);
        due[g.gen] = new Date(Date.now() + PROBE_EVERY_MS).toISOString();
      } catch (e) {
        if (isContractGone(e)) found.push(g.gen);
        else due[g.gen] = new Date(Date.now() + PROBE_RETRY_MS).toISOString();
      }
    }
    if (found.length) await setGone(app, ctx, { add: found }).catch((e) => note("closed generations", e));
    if (ask.length) {
      // Keep only generations that can still be asked.
      const keep = Object.fromEntries(closed.filter((g) => !isGone(ctx, g) && due[g.gen]).map((g) => [g.gen, due[g.gen]]));
      try {
        await db
          .prepare("INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT (key) DO UPDATE SET value = ?2, updated_at = ?3")
          .bind(PROBE_KEY, JSON.stringify(keep), nowIso())
          .run();
      } catch (e) {
        note("closed generations", e);
      }
    }
  }

  // 2. ids missing in D1, newest first
  if (report.stats && !liveGone) {
    for (const kind of ["v", "p"]) {
      const latest = latestIds(gen)[kind];
      if (!latest || latest < gen.first_id) continue;
      const have = new Set(
        (await db.prepare("SELECT id FROM items WHERE gen = ? AND kind = ? AND id BETWEEN ? AND ?").bind(gen.gen, kind, gen.first_id, latest).all())
          .results.map((r) => r.id)
      );
      let cursor = latest;
      while (budget.pages > 0) {
        while (cursor >= gen.first_id && have.has(cursor)) cursor--;
        if (cursor < gen.first_id) break;
        let list;
        try {
          list = await chain.genCall(contractOf(gen, kind), kind === "v" ? "get_checks" : "get_promises", [cursor, 20]);
          report.reads++;
        } catch (e) {
          note(`page ${kind}`, e);
          break;
        } finally {
          budget.pages--;
        }
        if (!Array.isArray(list) || !list.length) break;
        let low = cursor;
        for (const d of list) {
          const id = Number(d?.id);
          if (!Number.isSafeInteger(id) || id < gen.first_id) continue;
          const r = await upsertItem(db, { gen: gen.gen, kind, dict: d });
          if (r.changed) report.upserted++;
          have.add(id);
          low = Math.min(low, id);
        }
        cursor = low - 1;
      }
    }
  }

  // 3. open promises whose mirror copy is older than 30 minutes (one page)
  if (budget.pages > 0 && !liveGone) {
    const stale = await db
      .prepare("SELECT MAX(id) AS id FROM items WHERE gen = ? AND kind = 'p' AND status = 'OPEN' AND COALESCE(checked_at, updated_at) < ?")
      .bind(gen.gen, minutesAgo(30))
      .first("id");
    if (stale) {
      try {
        const list = await chain.genCall(contractOf(gen, "p"), "get_promises", [stale, 20]);
        report.reads++;
        budget.pages--;
        const ids = [];
        for (const d of Array.isArray(list) ? list : []) {
          if (!Number.isSafeInteger(Number(d?.id))) continue;
          const r = await upsertItem(db, { gen: gen.gen, kind: "p", dict: d });
          if (r.changed) report.upserted++;
          ids.push(Number(d.id));
        }
        if (ids.length) {
          await db
            .prepare(`UPDATE items SET checked_at = ? WHERE gen = ? AND kind = 'p' AND id IN (${ids.map(() => "?").join(",")})`)
            .bind(nowIso(), gen.gen, ...ids)
            .run();
        }
      } catch (e) {
        note("open promises", e);
      }
    }
  }

  // 4. provisional rows: re-read until their transaction is FINALIZED
  const prov = (
    await db
      .prepare(`SELECT ${ROW_COLS} FROM items WHERE provisional = 1 ORDER BY COALESCE(checked_at, updated_at) ASC LIMIT 8`)
      .all()
  ).results;
  for (const r of prov) {
    const g = ctx.gens.find((x) => x.gen === r.gen);
    const h = governingHash(r);
    const touch = () => db.prepare("UPDATE items SET checked_at = ? WHERE gen = ? AND kind = ? AND id = ?").bind(nowIso(), r.gen, r.kind, r.id).run();
    // No transaction to ask about: once the row's last change is old (GUESS_FINAL_MS), it is final.
    const finalByAge = async () => {
      const d = parseJson(r.data, {}) || {};
      if (!guessProvisional(changedAt(r.kind, d) || r.created_at)) {
        await db.batch([
          db
            .prepare("UPDATE items SET provisional = 0, checked_at = ?, listed = ?, listed_rule = ? WHERE gen = ? AND kind = ? AND id = ?")
            .bind(nowIso(), listedFlag({ ...r, provisional: 0 }), LISTING_RULE, r.gen, r.kind, r.id),
          bumpDrev(db),
        ]);
      } else await touch();
    };
    if (!g || !h || isGone(ctx, r.gen)) {
      // Unknown transaction (step 5 looks for it), or a generation that left the chain: no answer
      // will ever come, so the age rule decides and the chain is not asked.
      await finalByAge();
      continue;
    }
    let st;
    try {
      st = await chain.getTxStatus(h);
    } catch (e) {
      note("status", e);
      // Back of the line: a row whose status read keeps failing must not fill the window on
      // every run and keep the others from being finalized (and so from being listed).
      await touch();
      continue;
    }
    if (st) await db.prepare("UPDATE txs SET status = ?, checked_at = ? WHERE hash = ?").bind(st, nowIso(), h).run();
    if (!st) {
      // The chain does not know this hash (the network was reset, or the row belongs to a
      // generation on another network): no answer will ever come, so the age rule decides, as for
      // a row without a hash. Otherwise the row would stay provisional, and unlisted, for good.
      await finalByAge();
      continue;
    }
    if (st !== "FINALIZED") {
      await touch();
      continue;
    }
    // Out of contract reads for this run: keep the row's place, so it goes first next time.
    if (budget.finals <= 0) continue;
    try {
      budget.finals--;
      report.reads++;
      if (await finalizeRow(app, r, h, ctx.gens)) report.finalized++;
    } catch (e) {
      note("finalize", e);
    }
    // Back of the line, also after a failure: rows that keep failing never starve the others.
    await touch();
  }

  // 5. rows without their transaction: search the explorer by exact time, confirm by decoding
  const missingTx = liveGone ? [] : (
    await db
      .prepare(
        `SELECT ${ROW_COLS} FROM items WHERE gen = ? AND created_at IS NOT NULL
           AND (tx_hash IS NULL OR (kind = 'p' AND settle_tx_hash IS NULL
                AND (COALESCE(json_extract(data, '$.settled_at'), '') != '' OR COALESCE(json_extract(data, '$.last_try_at'), '') != '')))
           AND (tx_lookup_at IS NULL OR tx_lookup_at < ?)
         ORDER BY id DESC LIMIT ?`
      )
      .bind(gen.gen, minutesAgo(60), budget.lookups)
      .all()
  ).results;
  for (const r of missingTx) {
    await db.prepare("UPDATE items SET tx_lookup_at = ? WHERE gen = ? AND kind = ? AND id = ?").bind(nowIso(), r.gen, r.kind, r.id).run();
    const data = parseJson(r.data, {});
    const targets = [];
    if (!r.tx_hash) targets.push({ at: r.created_at, creating: true });
    if (r.kind === "p" && !r.settle_tx_hash && (data.settled_at || data.last_try_at)) targets.push({ at: data.settled_at || data.last_try_at, creating: false });
    for (const target of targets) {
      try {
        const found = await findTx(app, gen, r, target);
        if (!found) continue;
        const { full, c } = found;
        const input = { gen: r.gen, kind: r.kind, dict: data, provisional: c.status !== "FINALIZED" };
        if (target.creating) {
          input.tx_hash = c.tx.hash;
          if (r.kind === "v") input.jury = safeJury(app, full);
          if (c.method === "check_claim") input.claimText = c.tx.args[0];
        } else {
          input.settle_tx_hash = c.tx.hash;
          if (c.method === "settle_promise") input.jury = safeJury(app, full);
        }
        await upsertItem(db, input);
        await recordTx(db, {
          hash: c.tx.hash, gen: r.gen, kind: r.kind, id: r.id, method: c.method, status: c.status, result: c.returned,
          timings: c.tx.timings, created_at: c.tx.created_at, sender: c.tx.from,
        });
        if (target.creating) await refreshRequests(db, r.gen, r.kind, r.id);
        report.backfilled++;
      } catch (e) {
        note("backfill", e);
      }
    }
  }

  // 5b. rows that have their transaction but no vote tally (mirrored before the Worker could read
  // a node receipt's votes, or while the receipt held none yet): read the transaction again and
  // store the tally. A check's tally comes from its creating transaction, a promise's from its
  // settle transaction. Each row is asked at most once in six hours (tx_lookup_at), so a
  // transaction that never yields a tally costs one read then and no more this run. Provisional
  // rows are left to step 4, which reads the tally when it finalizes them.
  if (juries > 0 && app.jury && !liveGone) {
    try {
      const untallied = (
        await db
          .prepare(
            `SELECT ${ROW_COLS} FROM items WHERE gen = ? AND jury IS NULL AND provisional = 0
               AND ((kind = 'v' AND tx_hash IS NOT NULL) OR (kind = 'p' AND settle_tx_hash IS NOT NULL))
               AND (tx_lookup_at IS NULL OR tx_lookup_at < ?)
             ORDER BY id DESC LIMIT ?`
          )
          .bind(gen.gen, minutesAgo(360), juries)
          .all()
      ).results;
      for (const r of untallied) {
        await db.prepare("UPDATE items SET tx_lookup_at = ? WHERE gen = ? AND kind = ? AND id = ?").bind(nowIso(), r.gen, r.kind, r.id).run();
        try {
          report.reads++;
          const tx = await chain.getTx(governingHash(r));
          const c = tx ? classifyTx(tx, ctx.gens) : null;
          // The hash is the row's own (stored when the row was verified). A node receipt does not
          // name a new item's id ("unresolved"), so the id is compared only where the answer has one.
          if (!c || (c.state !== "done" && c.state !== "unresolved") || c.gen !== r.gen || c.kind !== r.kind) continue;
          if (c.state === "done" && Number(c.id) !== Number(r.id)) continue;
          if (r.kind === "v" ? !CREATING[c.method] : c.method !== "settle_promise") continue;
          const j = safeJury(app, tx);
          if (!j) continue;
          const out = await upsertItem(db, { gen: r.gen, kind: r.kind, dict: parseJson(r.data, {}), jury: j });
          if (out.changed) report.tallied++;
        } catch (e) {
          note("tally", e);
        }
      }
    } catch (e) {
      note("tally", e);
    }
  }

  // 6. relayed transactions without a verified row (the visitor closed the tab): on a network
  // without an explorer API this is the only way such an item gets its transaction and its panel.
  // Oldest first. A transaction that is still not mirrored ten minutes after it was sent, for any
  // reason (the node does not list it, it is still pending, its item cannot be found, a read
  // failed), is marked (relay.error "backfill: ...") and goes to the back of the line, so it
  // cannot hold up the rest. Marked rows are tried again in turn: the least recently tried first.
  if (chain.studio === false && relays > 0 && !liveGone) {
    try {
      const waiting = (
        await db
          .prepare(
            `SELECT r.id, r.hash, r.created_at FROM relay r WHERE r.state = 'sent' AND r.hash IS NOT NULL AND r.created_at >= ?
               AND NOT EXISTS (SELECT 1 FROM txs t WHERE t.hash = r.hash
                 AND NOT (t.error IS NOT NULL AND t.status IN ('LEADER_TIMEOUT', 'VALIDATORS_TIMEOUT')))
             ORDER BY (r.error IS NOT NULL), r.error, r.id LIMIT ?`
          )
          .bind(minutesAgo(24 * 60), relays)
          .all()
      ).results;
      for (const r of waiting) {
        // The cron's own read budget, not the visitors' ingest budget.
        const ans = await ingest({ ...app, ingestLimiter: undefined }, r.hash);
        if (ans.status === 200) report.relayed++;
        else if (ans.status === 422 && !isTimeoutStatus(ans.body?.status)) {
          // Mirrored as a transaction that failed in the contract: recordTx wrote it, so it is done.
        } else if (r.created_at < minutesAgo(10)) {
          // Also a failure stored with a timeout status: on a node network that is a passing state,
          // so the row stays in line (at the back) and is mirrored if the network accepts it later.
          // The time first, so ORDER BY r.error puts the least recently tried row in front.
          const why = String(ans.body?.error || ans.body?.status || ans.status).slice(0, 60);
          await db.prepare("UPDATE relay SET error = ? WHERE id = ?").bind(`backfill: ${nowIso()} ${why}`, r.id).run();
        }
      }
    } catch (e) {
      note("relay backfill", e);
    }
  }

  return report;
}

// The transaction that created (or last settled) a row. The contract stamps items with its
// transaction's created_at, so an exact-time search normally finds it; a wider window (+-2 min)
// is the fallback, and there only a transaction stamped within 2 s of the item counts, so a later
// request that the contract answered with the same id is never taken for the creator. Every
// candidate is confirmed by decoding (contract, method, id).
async function findTx(app, gen, row, target) {
  const at = Date.parse(target.at);
  if (!Number.isFinite(at)) return null;
  const want = (c) =>
    c.state === "done" && c.kind === row.kind && c.id === row.id &&
    (target.creating ? !!CREATING[c.method] : !CREATING[c.method] && !!METHODS[c.method]) &&
    sameInstant(c.tx.created_at, target.at);
  const windows = [
    { from_date: target.at, to_date: target.at },
    { from_date: new Date(at - 120e3).toISOString(), to_date: new Date(at + 120e3).toISOString() },
  ];
  for (const w of windows) {
    const list = await app.chain.explorerTransactions({ address: contractOf(gen, row.kind), ...w, limit: 20 });
    for (const t of list.transactions) {
      const c = classifyTx(t, [gen]);
      if (!want(c)) continue;
      // The explorer list carries the full transaction too, but read it the documented way.
      const full = (await app.chain.getTx(c.tx.hash)) || t;
      const again = classifyTx(full, [gen]);
      return { full, c: want(again) ? again : c };
    }
  }
  return null;
}
