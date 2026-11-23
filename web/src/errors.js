// Turns every way a request can fail into one AppError with a code, then into plain copy with
// a next step (BN-14 (6)). Pure apart from the optional sleep in withRetry.

import { leaderError, noMajority, statusOf } from "./tx.js";
import { msg } from "./copy.js";
import { unwrapUserError } from "../shared/errors.js";
import { isTimeoutMessage, isTimeoutStatus } from "../shared/status.js";

// Contract UserErrors arrive as "<code>: <plain English sentence>" (docs/v2-spec.md section 2).
// not_english: check_claim refuses a typed claim that is not written in English (posts in any
// language are still checked: their claim is restated in English).
export const CONTRACT_CODES = [
  "post_unavailable", "x_unavailable", "not_checkable", "forecast", "not_english", "too_short", "bad_url", "bad_deadline",
  "second_opinion_too_soon", "no_such_check", "no_such_promise", "already_settled", "cooldown", "no_handle",
  "handle_not_verified", "promise_limit", "maker_only",
  // The maker proof a relayed promise carries (docs/relay-design.md 1.6). The Worker raises the
  // first two as well, before it spends a fee.
  "bad_proof", "proof_expired", "proof_used",
];

// Final transaction statuses that mean nothing was recorded. The two timeouts are final on a
// Studio; on a node network they are a passing state and reach this table only once the network
// has given the transaction up (web/shared/status.js).
export const TX_CODES = {
  UNDETERMINED: "no_majority",
  LEADER_TIMEOUT: "timeout",
  VALIDATORS_TIMEOUT: "timeout",
  CANCELED: "canceled",
};

// Studio's JSON-RPC errors for rate limits and full queues.
export const BUSY_RPC_CODES = [-32005, -32006, -32029, -32030, -32031];

// "contract" is any other "<code>: <sentence>" from the contract (model_error, bad_start_id or a
// code added later): it gets a generic message. "bad_handle" is no_handle raised by make_promise
// for a handle that is not 1 to 15 letters, digits or underscores. "bad_url_x" is bad_url raised for
// a link to X, to a mirror of it or to a page that wraps one (the contract reads X only through oEmbed).
const OTHER_CODES = [
  "no_majority", "timeout", "stalled", "canceled", "busy", "network", "maintenance", "paused", "not_ours", "failed", "contract", "bad_handle", "unknown",
  "no_storage", "bad_url_x",
  // A node network's receipt shows that the contract refused but not always why (the Worker then
  // says "refused: ...", web/worker/chain.js REFUSED_MESSAGE). Sending the same request again
  // gives the same answer, so this code never offers a plain retry.
  "refused",
  // The relay found an argument it does not take (POST /api/relay 400 bad_args): the form let
  // through something the Worker refuses. The same request would be refused again, so the way on
  // is to edit it.
  "bad_args",
  // The Worker's relay (POST /api/relay), where this site sends requests and pays the network fee.
  "proof_required", "relay_off", "relay_unconfigured", "relay_low_balance", "daily_cap", "visitor_limit", "relay_busy", "in_progress", "send_failed",
];
export const KNOWN_CODES = new Set([...CONTRACT_CODES, ...OTHER_CODES]);

// make_promise and verify_handle both raise no_handle, and bad_url covers every refused link; only
// the sentence tells them apart.
export const refineCode = (code, message) => refine(code, message);
function refine(code, message) {
  const sentence = String(message || "");
  if (code === "no_handle" && /letters|digits|underscore/i.test(sentence)) return "bad_handle";
  if (code === "bad_url" && /^Links to X\b/i.test(sentence)) return "bad_url_x";
  return code;
}

export class AppError extends Error {
  constructor(code, detail = "", extra = {}) {
    super(detail || code);
    this.name = "AppError";
    this.code = code;
    this.detail = String(detail || "");
    Object.assign(this, extra);
  }
}

const CODE_RE = new RegExp(`\\b(${CONTRACT_CODES.join("|")}):\\s*([\\s\\S]*)$`);

// GenVM v0.3 can hand the refusal on as UserError('<code>: <sentence>'): the wrapper comes off first.
export function parseContractError(text) {
  const s = unwrapUserError(text);
  const m = s.match(CODE_RE);
  if (m) return { code: refine(m[1], m[2]), message: m[2].trim() };
  const g = s.match(/^([a-z][a-z0-9_]{2,40}):\s+([\s\S]+)$/);
  if (g) return { code: g[1] === "refused" ? "refused" : "contract", message: g[2].trim(), raw_code: g[1] };
  return { code: "contract", message: s };
}

// Why a finished transaction did not produce a result. One that reads FINALIZED after no majority
// formed (result MAJORITY_DISAGREE or NO_MAJORITY) recorded nothing, like UNDETERMINED.
export function errorFromTx(tx, status = statusOf(tx)) {
  const st = String(status || "").toUpperCase();
  if (TX_CODES[st]) return new AppError(TX_CODES[st], "", { status: st });
  if (tx && noMajority(tx)) return new AppError("no_majority", "", { status: st });
  const text = leaderError(tx);
  if (text) {
    const p = parseContractError(text);
    return new AppError(p.code, p.message, { status: st });
  }
  return new AppError("failed", "", { status: st });
}

// A timeout status the network has left untouched for the backstop on a node network: the wait
// is over, but the network has not closed the request and may still accept it, so the screen does
// not say that nothing was recorded.
export const stalledError = (status) => new AppError("stalled", "", { status: String(status || "").toUpperCase() });

// POST /api/ingest answered 422 {error: "failed", status, message, open?}. open: the Worker stored
// the failure by the backstop only and keeps looking at the transaction.
export function errorFromIngest(body) {
  const st = String(body?.status || "").toUpperCase();
  if (body?.open === true && isTimeoutStatus(st)) return stalledError(st);
  // A node network closes a transaction no proposer delivered as FINALIZED (seen once: CANCELED);
  // the Worker says why.
  if (isTimeoutMessage(body?.message)) return new AppError("timeout", "", { status: st });
  if (TX_CODES[st]) return new AppError(TX_CODES[st], "", { status: st });
  if (body?.message) {
    const p = parseContractError(body.message);
    return new AppError(p.code, p.message, { status: st });
  }
  return new AppError("failed", "", { status: st });
}

function* chain(err) {
  let e = err;
  for (let i = 0; e && i < 8; i++) {
    yield e;
    e = e.cause;
  }
}

// Anything thrown while talking to Studio or our API, as an AppError.
export function classifyError(err) {
  if (err instanceof AppError) return err;
  let rpcCode = null;
  let httpStatus = null;
  const texts = [];
  for (const e of chain(err)) {
    if (typeof e === "string") {
      texts.push(e);
      continue;
    }
    if (rpcCode === null && Number.isInteger(e?.code) && e.code < 0) rpcCode = e.code;
    if (httpStatus === null && Number.isInteger(e?.status) && e.status >= 100) httpStatus = e.status;
    for (const k of ["shortMessage", "message", "details"]) if (typeof e?.[k] === "string") texts.push(e[k]);
  }
  const text = texts.join(" \n ");
  if (rpcCode !== null && BUSY_RPC_CODES.includes(rpcCode)) return new AppError("busy", "", { rpcCode });
  const busyInText = text.match(/"code"\s*:\s*(-320(?:05|06|29|30|31))\b/);
  if (busyInText) return new AppError("busy", "", { rpcCode: Number(busyInText[1]) });
  const contract = texts.map((t) => unwrapUserError(t.split("\n")[0]).match(CODE_RE)).find(Boolean) || text.match(CODE_RE);
  if (contract) {
    const sentence = contract[2].split("\n")[0].trim();
    return new AppError(refine(contract[1], sentence), sentence);
  }
  const html = /<!doctype html|<html[\s>]/i.test(text);
  const status5xx = (httpStatus !== null && httpStatus >= 500) || /\bstatus(?: code)?:?\s*5\d\d\b/i.test(text);
  const offline = /failed to fetch|networkerror|network request failed|load failed|fetch failed|timed? ?out|aborted/i.test(text);
  if (html || status5xx || offline) return new AppError("network", "", { retryable: true, httpStatus });
  const first = text.split("\n")[0].trim().slice(0, 160);
  return new AppError("unknown", first);
}

export const isRetryable = (err) => !!classifyError(err).retryable;

// Run fn up to `tries` times, waiting base, 2*base, 4*base ms between tries, but only for
// errors worth retrying (Studio's HTML error pages, 5xx answers, dropped connections).
export async function withRetry(fn, { tries = 3, base = 1500, sleep } = {}) {
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn(i);
    } catch (e) {
      last = classifyError(e);
      if (!last.retryable || i === tries - 1) throw last;
      await wait(base * 2 ** i);
    }
  }
  throw last;
}

// The next steps each failure offers. "retry" resubmits the saved draft.
const ACTIONS = {
  no_majority: ["retry_panel", "home"],
  timeout: ["retry", "home"],
  stalled: ["home"],
  canceled: ["retry", "home"],
  busy: ["retry", "home"],
  network: ["retry", "home"],
  maintenance: ["home"],
  paused: ["home"],
  no_storage: ["home"],
  post_unavailable: ["paste_text", "home"],
  x_unavailable: ["retry", "home"],
  not_checkable: ["edit", "home"],
  forecast: ["edit", "home"],
  not_english: ["edit", "home"],
  too_short: ["edit", "home"],
  bad_url: ["edit", "home"],
  bad_deadline: ["edit", "back"],
  second_opinion_too_soon: ["back", "home"],
  no_such_check: ["home"],
  no_such_promise: ["home"],
  already_settled: ["back"],
  cooldown: ["back", "home"],
  promise_limit: ["edit", "home"],
  maker_only: ["back", "home"],
  visitor_limit: ["home"],
  daily_cap: ["home"],
  relay_low_balance: ["home"],
  relay_unconfigured: ["home"],
  relay_off: ["home"],
  relay_busy: ["retry", "home"],
  in_progress: ["retry", "home"],
  send_failed: ["retry", "home"],
  proof_expired: ["retry", "home"],
  bad_proof: ["back", "home"],
  proof_required: ["back", "home"],
  proof_used: ["back"],
  bad_url_x: ["edit", "home"],
  no_handle: ["back"],
  bad_handle: ["edit", "back"],
  handle_not_verified: ["back"],
  not_ours: ["home"],
  failed: ["retry", "home"],
  refused: ["edit", "home"],
  bad_args: ["edit", "home"],
  contract: ["retry", "home"],
  unknown: ["retry", "home"],
};

const CHECK_METHODS = ["check_post", "check_claim"];
// Requests about an existing promise: there is no form to go back and edit.
const NO_FORM_METHODS = ["settle_promise", "verify_handle"];

// Plain copy for a failure. Unknown codes get the generic message; the raw text stays in
// `detail` (for the console), never on the page. `method` is the contract method that failed:
// pasting a post's words instead is a next step for checks only. verify_handle raises
// post_unavailable too (the maker's own post), and then the way on is back to the promise.
export function describe(err, { method = "" } = {}) {
  const e = classifyError(err);
  const code = KNOWN_CODES.has(e.code) ? e.code : "unknown";
  let actions = ACTIONS[code] || ["home"];
  let body = msg(`err.${code}.body`);
  if (method && !CHECK_METHODS.includes(method) && actions.includes("paste_text")) {
    actions = ["back", "retry"];
    if (code === "post_unavailable") body = msg("err.post_unavailable.verify");
  }
  if ((code === "refused" || code === "bad_args") && NO_FORM_METHODS.includes(method)) actions = ["back", "home"];
  return {
    code,
    title: msg(`err.${code}.title`),
    body,
    actions,
    retryable: !!e.retryable,
    detail: String(e.detail || "").slice(0, 300),
  };
}
