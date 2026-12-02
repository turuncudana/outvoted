// Writing through the Worker's relay (docs/relay-design.md). On a network where a write costs a
// fee (Testnet Bradbury) a visitor's browser holds no GEN, so it never talks to the network: it
// posts the request to /api/relay, and the Worker sends the transaction and pays the fee deposit,
// within a daily limit.
//
// A promise still belongs to its maker, not to the relay: the browser key signs a maker proof (a
// short text that names the chain, the promises contract, the method, its arguments and the time)
// and the contract checks that signature itself. That is the only thing the key does here. Checks
// and handle checks need no identity, so they load no SDK at all.

import { AppError, refineCode, withRetry } from "./errors.js";
import { api } from "./api.js";
import { SIGNED_METHODS, encodeProof, proofMessage } from "../shared/relay.js";

// Why the relay takes no requests (config.relay.reason, or the code of a refused request), as the
// banner to show: banner.<state> in src/copy.js.
export const RELAY_BLOCK = { paused: "paused", relay_unconfigured: "relay_off", relay_off: "relay_off", relay_low_balance: "relay_empty", daily_cap: "relay_cap" };

// Why new requests are off, each with its own honest sentence (banner.<state> in src/copy.js): the
// network is being upgraded (maintenance), the owner paused them (paused), or, where this site
// sends requests for its visitors, the relay is switched off (relay_off), out of funds
// (relay_empty) or at today's limit (relay_cap).
export const BANNERS = ["maintenance", "paused", "relay_off", "relay_empty", "relay_cap"];
export const bannerKey = (blocked) => `banner.${BANNERS.includes(blocked) ? blocked : "paused"}`;

// The banner state for a failed write's code, or "" when the failure is this request's alone.
export const blockFor = (code) => (code === "maintenance" ? "maintenance" : RELAY_BLOCK[code] || "");

// The banner state a loaded config asks for, or "". Before /api/config has answered nothing is
// known about the relay, so nothing is blocked yet.
// contract_missing (the Worker found that the chain no longer knows the site's contract: GenLayer
// redeployed the test network) comes first: it holds on every network, and its banner is the
// honest one ("the network is being upgraded"). A relay closed for any other reason never shows
// that banner.
export function blockedByConfig(config) {
  if (config?.contract_missing) return "maintenance";
  if (config?.writes_paused) return "paused";
  if (!config?.fees || !config.loaded || config.relay?.open) return "";
  return RELAY_BLOCK[config.relay?.reason] || "relay_off";
}

const HASH = /^0x[0-9a-f]{64}$/;
// One click is one transaction. The site tries again by itself only where nothing was sent:
// relay_busy (the Worker never started the send), and a request that got no answer at all (the
// Worker refuses a twin of a request it is still handling, so that repeat cannot send twice).
// send_failed and unavailable are shown to the visitor, who decides with the retry button: after
// "unavailable" the transaction may already be on its way.
const AGAIN = { 503: ["relay_busy"] };
// in_progress: the Worker is sending this very request, or does not know yet how its send ended.
// The site waits and asks again; the Worker answers with the transaction as soon as it has one.
// It can hold a request for 70 s (20 s for its turn, 50 s for the send), so the site asks for 90 s.
export const IN_PROGRESS = { everyMs: 3000, tries: 30 };

function relayError(r) {
  const d = r?.data && typeof r.data === "object" ? r.data : {};
  const code = String(d.error || "");
  const text = String(d.message || "");
  if (!r || r.status === 0) return new AppError("network", String(r?.error?.message || ""), { retryable: true });
  const retryable = (AGAIN[r.status] || []).includes(code);
  if (code === "unavailable") return new AppError("network", text, { retryable, httpStatus: r.status });
  if (!code) return new AppError(r.status >= 500 ? "network" : "unknown", `HTTP ${r.status}`, { retryable: r.status >= 500, httpStatus: r.status });
  return new AppError(refineCode(code, text), text, { retryable, httpStatus: r.status });
}

// relayWrite(fn, args, config, { sign }) -> the transaction hash (lowercase). Throws AppError.
//   sign: make_promise always; settle_promise when this browser is the promise's maker.
// args are the method's own arguments; the Worker appends the proof for the contract.
// loadWriter, post, now and sleep are replaced in tests.
export async function relayWrite(fn, args, config, { sign = false, loadWriter = () => import("./write.js"), post = api.relay, now = Date.now, sleep } = {}) {
  const signed = Object.hasOwn(SIGNED_METHODS, fn);
  const proof = async (at) => {
    if (!config?.proof?.contract || !config.proof.chain_id) throw new AppError("relay_unconfigured", "no proof domain in the site's config");
    const w = await loadWriter();
    const message = await proofMessage({ chainId: config.proof.chain_id, contract: config.proof.contract, method: fn, args, at });
    const signature = await w.signProof(message);
    return encodeProof({ maker: w.address(), at, signature });
  };
  let sig = sign && signed ? await proof(now()) : "";
  let resigned = false;
  let asked = 0;
  const pause = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  return withRetry(
    async () => {
      for (;;) {
        const r = await post(signed ? { method: fn, args, sig } : { method: fn, args });
        const d = r?.data;
        if (r?.ok && HASH.test(String(d?.hash || "").toLowerCase())) return String(d.hash).toLowerCase();
        // This browser's clock is off: sign once more with the Worker's time.
        if (r?.status === 400 && d?.error === "proof_expired" && Number.isFinite(d.now) && sig && !resigned) {
          resigned = true;
          sig = await proof(Number(d.now));
          continue;
        }
        if (r?.status === 409 && d?.error === "in_progress" && asked < IN_PROGRESS.tries) {
          asked++;
          await pause(IN_PROGRESS.everyMs);
          continue;
        }
        if (r?.ok) throw new AppError("unknown", "the relay answered without a transaction");
        throw relayError(r);
      }
    },
    { tries: 3, base: 1500, sleep },
  );
}
