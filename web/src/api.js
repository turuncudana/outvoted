// The Worker's HTTP API (docs/v2-spec.md section 4). Pages read items from here, never from the
// contract (BN-06 (6)); the browser only talks to GenLayer to write and to follow its own
// transactions.

import { PRODUCT_NAME } from "./copy.js";
// A named import (not `import * as`): a namespace object would pull esbuild's export helper into
// a shared chunk that every page then has to fetch before it can start.
import { CONTRACT, NETWORK } from "../config.js";
import { networkOrDefault } from "../shared/networks.js";

const TIMEOUT = 15000;

// fresh: revalidate instead of using the browser's cached copy (after this browser changed the item).
async function request(path, { method = "GET", body, timeoutMs = TIMEOUT, fresh = false } = {}) {
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetch(path, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl?.signal,
      ...(fresh ? { cache: "no-cache" } : {}),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    const retryAfter = Number(res.headers.get("retry-after")) || 0;
    return { ok: res.ok, status: res.status, data, retryAfter };
  } catch (error) {
    return { ok: false, status: 0, data: null, retryAfter: 0, error };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const qs = (o) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  return q.toString();
};

export const RELAY_TIMEOUT_MS = 80000;

export const api = {
  config: () => request("/api/config"),
  stats: () => request("/api/stats"),
  feed: (kind, { before, limit = 20 } = {}) => request(`/api/feed?${qs({ kind, before, limit })}`),
  item: (kind, id, { fresh = false } = {}) => request(`/api/${kind === "p" ? "p" : "v"}/${encodeURIComponent(id)}`, { fresh }),
  find: (q) => request(`/api/find?${qs(q)}`),
  ingest: (hash) => request("/api/ingest", { method: "POST", body: { hash }, timeoutMs: 30000 }),
  queue: (hash) => request(`/api/queue?${qs({ hash })}`),
  // A network with fees: the Worker sends the request and pays its fee (docs/relay-design.md).
  // The Worker may hold a request for 70 s (20 s for its turn to send, 50 s for the send), so the
  // browser waits longer than that.
  relay: (body) => request("/api/relay", { method: "POST", body, timeoutMs: RELAY_TIMEOUT_MS }),
  // The status of a transaction on a network the browser does not talk to itself.
  tx: (hash) => request(`/api/tx?${qs({ hash })}`, { fresh: true }),
  report: (r) => request("/api/report", { method: "POST", body: r }),
  metrics: () => request("/api/metrics"),
  removed: () => request("/api/removed"),
};

export const SHARE_CHANNELS = ["xr", "xp", "fb", "th", "wa", "tg", "sh", "cp"];

// The page_view beacon for an arrival (BN-12 (1)): the share channel from ?r=, else the host of
// the referring site (never its full URL), so the Worker can count visits per share by channel.
// The Worker counts item pages (/v/<id>, /p/<id>) itself when it serves them and drops this beacon
// for them (it carries kind and id); every other arrival is counted only by this beacon.
export function arrivalEvent({ search = "", referrer = "", origin = "", route = {}, gen } = {}) {
  const r = new URLSearchParams(String(search || "")).get("r");
  let channel = SHARE_CHANNELS.includes(r) ? r : "";
  if (!channel && referrer) {
    try {
      const u = new URL(referrer);
      if (u.origin !== origin && /^https?:$/.test(u.protocol)) channel = u.hostname;
    } catch {
      /* no usable referrer */
    }
  }
  const ev = { type: "page_view" };
  if (channel) ev.channel = channel;
  if (route.name === "check" || route.name === "promise") {
    ev.kind = route.name === "check" ? "v" : "p";
    ev.id = route.id;
  }
  if (gen) ev.gen = gen;
  return ev;
}

// Metrics beacon (BN-12 (4)): {type, kind?, id?, channel?}. Fire and forget. The site is English
// only, so beacons carry no lang (the spec's lang field is optional).
export function beacon(event) {
  const body = JSON.stringify(event);
  try {
    if (typeof navigator !== "undefined" && navigator.sendBeacon) {
      if (navigator.sendBeacon("/api/e", new Blob([body], { type: "application/json" }))) return;
    }
  } catch {
    /* fall back to fetch */
  }
  try {
    fetch("/api/e", { method: "POST", body, headers: { "content-type": "application/json" }, keepalive: true }).catch(() => {});
  } catch {
    /* metrics must never break the page */
  }
}

const yes = (v) => v === true || v === "true";

// /api/config (or the boot JSON's config) with safe defaults for anything missing. The network
// name and the contract address fall back to web/config.js (written by the deploy script), which
// the Worker reads too; chain id, RPC and explorer fall back to that network's row in
// web/shared/networks.js. Nothing here assumes studionet.
export function normalizeConfig(raw = {}, origin = "") {
  const r = raw && typeof raw === "object" ? raw : {};
  const network = String(r.network || NETWORK || "");
  const net = networkOrDefault(network);
  return {
    site_origin: String(r.site_origin || origin || "").replace(/\/+$/, ""),
    product: r.product || PRODUCT_NAME,
    network,
    network_label: String(r.network_label || net.label || network),
    chain_id: Number(r.chain_id) || net.chain_id || 0,
    rpc: r.rpc || net.rpc,
    explorer: String(r.explorer || net.explorer).replace(/\/+$/, ""),
    fees: "fees" in r ? yes(r.fees) : !!net.fees,
    studio: net.studio !== false,
    contract: r.contract || CONTRACT || "",
    // Two contracts on a node network (checks and promises); one address for both on studionet.
    contracts: { checks: r.contracts?.checks || r.contract || CONTRACT || "", promises: r.contracts?.promises || r.contract || CONTRACT || "" },
    // The Worker's relay: it sends requests for visitors where a write costs a fee. enabled: this
    // network uses it; open: a request would be taken now; reason: why not.
    relay: { enabled: yes(r.relay?.enabled), open: yes(r.relay?.open), reason: String(r.relay?.reason || "") },
    // What a maker proof must name (src/relay.js), or null where promises are signed as transactions.
    proof: r.proof?.contract ? { chain_id: Number(r.proof.chain_id), contract: String(r.proof.contract).toLowerCase() } : null,
    gen: r.gen || "",
    // The chain answers "contract not found" for this generation's contract (the Worker's cron
    // noticed): new requests are off and the "being upgraded" banner shows (src/relay.js).
    contract_missing: yes(r.contract_missing),
    mention_genlayer: yes(r.mention_genlayer),
    show_model_setup: yes(r.show_model_setup),
    writes_paused: yes(r.writes_paused),
    loaded: !!raw && Object.keys(r).length > 0,
  };
}
