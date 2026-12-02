// Talking to GenLayer from the browser (BN-13, BN-14).
//
// Reads that only need JSON-RPC (transaction status, the network probe) use fetch, so pages
// never download the SDK. genlayer-js is imported dynamically from src/write.js, only for
// writes and the optional live read, and prefetched when someone starts typing.

import { AppError, BUSY_RPC_CODES, withRetry } from "./errors.js";
import { probeCache, myAddress, hasBrowserKey, canPersist } from "./store.js";
import { NETWORK } from "../config.js";
import { NETWORKS, networkOrDefault } from "../shared/networks.js";
import { relayWrite } from "./relay.js";

// The network this build was deployed for (web/config.js NETWORK), used until /api/config has
// answered and for anything it leaves out. Everything about it comes from web/shared/networks.js.
export const BUILD_NETWORK = networkOrDefault(NETWORK);
export const DEFAULT_RPC = BUILD_NETWORK.rpc;
export const STUDIONET_CHAIN_ID = NETWORKS.studionet.chain_id;

let rpcId = 0;

// One JSON-RPC call. Throws AppError: "busy" for Studio's rate-limit codes, "network"
// (retryable) for HTML error pages, 5xx answers and dropped connections, "rpc" otherwise.
export async function rpc(url, method, params = [], { fetchImpl, timeoutMs = 15000 } = {}) {
  const doFetch = fetchImpl || globalThis.fetch;
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  let res;
  let text;
  try {
    res = await doFetch(url || DEFAULT_RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
      signal: ctrl?.signal,
    });
    text = await res.text();
  } catch (e) {
    throw new AppError("network", String(e?.message || e), { retryable: true });
  } finally {
    if (timer) clearTimeout(timer);
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new AppError("network", `HTTP ${res.status}`, { retryable: true, httpStatus: res.status, html: /<html|<!doctype/i.test(text || "") });
  }
  if (body && body.error) {
    const code = Number(body.error.code);
    if (BUSY_RPC_CODES.includes(code)) throw new AppError("busy", String(body.error.message || ""), { rpcCode: code });
    throw new AppError("rpc", String(body.error.message || ""), { rpcCode: code });
  }
  if (!res.ok) throw new AppError("network", `HTTP ${res.status}`, { retryable: true, httpStatus: res.status });
  return body ? body.result : undefined;
}

export function parseChainId(v) {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v) return v.startsWith("0x") ? parseInt(v, 16) : Number(v);
  return NaN;
}

const isMethodNotFound = (e) => e?.rpcCode === -32601 || /method not found/i.test(String(e?.detail || e?.message || ""));

// What the probe answers mean (BN-13 (2), (3)). `expected` is the site's config (chain_id, fees,
// studio; see normalizeConfig in src/api.js); without it the build's own network is assumed.
//   A chain id other than the configured network's blocks writes (chain_mismatch).
//   A network that charges fees (Testnet Bradbury): the browser's throwaway key holds no GEN. With
//   the Worker's relay (expected.relay.enabled) writes go through it (stack "relay"); without one
//   they are blocked (fees_required). On such a network the browser does not probe at all:
//   writeRequest takes the relay path first.
// On a Studio network without fees in its table row:
//   stable: today's studionet (sim_getFeeConfig does not exist): writes with genlayer-js 1.1.8.
//   next:   the next Studio line (v0.123) answers sim_getFeeConfig. With fees on, 1.1.8 writes are
//           rejected, and this build has no 2.x client, so writes pause behind a banner.
// A probe that fails on the network does not block anything; the write reports its own error.
export function classifyProbe({ chainId, chainError, fee, feeError }, expected = BUILD_NETWORK) {
  if (chainError) return { ok: true, stack: "unknown", reason: "probe_failed" };
  const want = Number(expected?.chain_id);
  if (!want || parseChainId(chainId) !== want) return { ok: false, stack: "unknown", reason: "chain_mismatch" };
  if (expected?.fees) return expected.relay?.enabled ? { ok: true, stack: "relay", reason: "" } : { ok: false, stack: "node", reason: "fees_required" };
  if (feeError) {
    if (isMethodNotFound(feeError)) return { ok: true, stack: "stable", reason: "" };
    return { ok: true, stack: "unknown", reason: "probe_failed" };
  }
  const flags = [fee, fee?.enabled, fee?.fees_enabled, fee?.feesEnabled, fee?.fee_accounting, fee?.feeAccounting];
  if (flags.some((f) => f === true)) return { ok: false, stack: "next", reason: "fees_enabled" };
  if (flags.some((f) => f === false)) return { ok: true, stack: "next", reason: "" };
  return { ok: true, stack: "next", reason: "fee_config_unknown" };
}

let probeMemo = null;

// target: the site's config ({rpc, chain_id, fees, studio}), or just an RPC URL (the build's own
// network is then expected there).
export async function probeNetwork(target, { fetchImpl, force = false, useCache = true } = {}) {
  const expected = target && typeof target === "object" ? target : BUILD_NETWORK;
  const rpcUrl = target && typeof target === "object" ? target.rpc : target;
  if (!force && probeMemo) return probeMemo;
  if (!force && useCache) {
    const cached = probeCache.get();
    if (cached && cached.rpc === (rpcUrl || DEFAULT_RPC)) return (probeMemo = cached.result);
  }
  // sim_getFeeConfig is a Studio method; a node RPC is not asked.
  const askFee = expected?.studio !== false && !expected?.fees;
  const [a, b] = await Promise.allSettled([
    rpc(rpcUrl, "eth_chainId", [], { fetchImpl, timeoutMs: 10000 }),
    askFee ? rpc(rpcUrl, "sim_getFeeConfig", [], { fetchImpl, timeoutMs: 10000 }) : Promise.resolve(undefined),
  ]);
  const result = classifyProbe({
    chainId: a.status === "fulfilled" ? a.value : undefined,
    chainError: a.status === "rejected" ? a.reason : null,
    fee: b.status === "fulfilled" ? b.value : undefined,
    feeError: b.status === "rejected" ? b.reason : null,
  }, expected);
  // Cache for the session, except when the probe itself could not reach the network.
  if (result.reason !== "probe_failed") {
    probeMemo = result;
    if (useCache) probeCache.set({ rpc: rpcUrl || DEFAULT_RPC, result });
  }
  return result;
}

export const resetProbe = () => {
  probeMemo = null;
};

// ---------------------------------------------------------------- the SDK, loaded on demand

let writer = null;
export function loadWriter() {
  if (!writer) {
    writer = import("./write.js").catch((e) => {
      writer = null;
      throw new AppError("network", String(e?.message || e), { retryable: true });
    });
  }
  return writer;
}

// Called when someone starts typing. On a network with fees the browser sends nothing itself, so
// there is nothing to fetch ahead: a check never needs the SDK there, and a promise loads it only
// to sign its maker proof.
export function prefetchWriter(config = BUILD_NETWORK) {
  if (config?.fees) return;
  loadWriter().catch(() => {});
}

// Every write goes through here. Returns the transaction hash.
//   Where writes are free (studionet): the paused switch, the network probe, then the SDK, retrying
//   Studio's HTML and 5xx answers three times with backoff. The browser key signs the transaction.
//   Where a write costs a fee (Testnet Bradbury): the paused switch, then the Worker's relay
//   (src/relay.js). The browser sends nothing to the network and needs no GEN. `sign` asks for a
//   maker proof from the browser key: make_promise always, settle_promise by the promise's maker.
//
// A promise belongs to the key that signed it (only that key can ask for an early check or verify
// the handle), so make_promise is refused where the browser cannot keep its key: the key would be
// gone with the tab and the promise could never be managed. Checks need no identity and still work.
// loader and relay are replaced in tests.
export async function writeRequest(fn, args, config, { sign = false, loader = loadWriter, relay = relayWrite } = {}) {
  if (config?.contract_missing) throw new AppError("maintenance", "contract_missing");
  if (config?.writes_paused) throw new AppError("paused");
  if (fn === "make_promise" && !canPersist()) throw new AppError("no_storage");
  if (config?.fees) {
    // /api/config has not answered (src/api.js normalizeConfig: loaded false): nothing is known
    // about the relay, so this is "no answer", not "switched off" (which would raise the banner).
    if (config.loaded === false) throw new AppError("network", "the site's config did not load", { retryable: true });
    if (!config.relay?.open) throw new AppError(config.relay?.reason || "relay_unconfigured");
    return relay(fn, args, config, { sign, loadWriter: loader });
  }
  const probe = await probeNetwork(config && config.chain_id ? config : config?.rpc);
  if (!probe.ok) throw new AppError("maintenance", probe.reason);
  const w = await loader();
  return withRetry(() => w.send(config, fn, args), { tries: 3, base: 1500 });
}

// One read of the contract from the browser with an account-less client (BN-06 (6)). Only on a
// Studio network: elsewhere the browser never talks to the RPC, and the answer is null.
export async function readLive(config, kind, id) {
  if (config?.studio === false) return null;
  const w = await loadWriter();
  return w.readItem(config, kind, id);
}

// This browser's address, if it has made a request before. Loading the SDK just to derive an
// address only happens when `derive` is set and a key exists.
export async function browserAddress({ derive = false } = {}) {
  const known = myAddress();
  if (known || !derive || !hasBrowserKey()) return known;
  try {
    const w = await loadWriter();
    return String(w.address() || "").toLowerCase();
  } catch {
    return "";
  }
}
