// Read-only access to GenLayer for the Worker: JSON-RPC (gen_call, transactions, status), the GenVM
// calldata codec, transaction decoding and the explorer API. The network (web/config.js NETWORK)
// picks the endpoint and the shape of the answers from web/shared/networks.js: a hosted Studio
// (studionet) or a node RPC (Testnet Bradbury).
//
// No Cloudflare-only imports, so node:test can load this module directly. Every network call goes
// through an injected fetch, and every gen_call is logged as one JSON line ({"gen_call": ...}) so
// the read budget (Studio allows 30 contract reads a minute per IP) can be counted from the logs.

import { NETWORKS, networkOrDefault } from "../shared/networks.js";
import { unwrapUserError } from "../shared/errors.js";
import {
  NODE_RESULT_NAMES, TIMEOUT_MESSAGE, isFailedStatus, isTimeoutStatus, nodeStalledMs, nodeStatusName, statusName as sharedStatusName,
  timeoutIsFinal,
} from "../shared/status.js";

// Studionet's values, kept under their old names for callers and tests that mean studionet.
export const STUDIO_RPC = NETWORKS.studionet.rpc;
export const EXPLORER_WEB = NETWORKS.studionet.explorer;
export const CHAIN_IDS = Object.fromEntries(Object.values(NETWORKS).map((n) => [n.name, n.chain_id]));

// What the Worker needs to know about a network by name: {chain_id, rpc, explorer, studio, fees,
// explorer_api, label}. An unknown name reads like studionet with chain_id null.
export const networkProfile = (name) => networkOrDefault(name);
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

// Transaction methods the mirror understands. Creating methods return the new id; the others
// take the promise id as their first argument.
export const CREATING = { check_post: "v", check_claim: "v", make_promise: "p" };
export const UPDATING = { settle_promise: "p", verify_handle: "p" };
export const METHODS = { ...CREATING, ...UPDATING };

// Status names and numbers, and the rule for when a transaction is over, live in
// web/shared/status.js (the site reads the same module). A Studio and a node number the statuses
// differently: 13 is LEADER_TIMEOUT on a Studio and LEADER_REVEALING, a normal step, on a node.
// Accepted by a majority; the contract state already reflects it, but it may still change.
export const ACCEPTED_LIKE = new Set(["ACCEPTED", "READY_TO_FINALIZE", "APPEAL_REVEALING", "APPEAL_COMMITTING"]);
// Statuses that can mean "ended, nothing recorded". UNDETERMINED and CANCELED always do. The two
// timeouts do on a Studio; on a node network they are a passing state (a new proposer takes
// over), so ask isFailedStatus(status, {node, stalledMs}) rather than this set.
export const FAILED = new Set(["UNDETERMINED", "CANCELED", "LEADER_TIMEOUT", "VALIDATORS_TIMEOUT"]);
export { isFailedStatus, isTimeoutStatus, nodeStalledMs };
// Consensus results (result_name, or the numeric result) of a round no majority accepted. An
// UNDETERMINED transaction later reads FINALIZED with MAJORITY_DISAGREE: nothing was stored, yet
// its last leader's receipt still says SUCCESS and returns an id (live: x.com/jack/status/20 on
// 10 November 2026 returned 1, the id of an unrelated check).
export const NO_MAJORITY_RESULTS = new Set(["MAJORITY_DISAGREE", "NO_MAJORITY"]);
const RESULT_NAMES = { 5: "NO_MAJORITY", 6: "MAJORITY_AGREE", 7: "MAJORITY_DISAGREE" };
// A node receipt's numeric result has its own numbering: NODE_RESULT_NAMES in web/shared/status.js.

// A status name for a name or a number. node: the number is a node's (web/shared/status.js).
export const statusName = (s, node = false) => sharedStatusName(s, { node });

export function resultName(tx) {
  const name = tx?.result_name ?? tx?.resultName;
  if (typeof name === "string" && name) return name.toUpperCase();
  const r = tx?.result;
  return typeof r === "number" || /^\d+$/.test(typeof r === "string" ? r : "") ? RESULT_NAMES[Number(r)] || null : null;
}

// ------------------------------------------------------------------ calldata codec (GenVM ABI)
// Format: a ULEB128 header per value, low 3 bits = type. Same as genlayer-js abi.calldata.

const T_PINT = 1, T_NINT = 2, T_BYTES = 3, T_STR = 4, T_ARR = 5, T_MAP = 6;
const S_NULL = 0, S_FALSE = 8, S_TRUE = 16, S_ADDR = 24;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const utf8 = new TextEncoder();
const fromUtf8 = (b) => new TextDecoder("utf-8").decode(b);

export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export function fromHex(hex) {
  const h = String(hex || "").replace(/^0x/i, "");
  if (h.length % 2 || /[^0-9a-f]/i.test(h)) throw new ChainError("decode", "bad hex");
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
export function fromBase64(s) {
  const bin = atob(String(s || ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function uleb(out, n) {
  do {
    let b = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) b |= 0x80;
    out.push(b);
  } while (n > 0n);
}
const typed = (out, n, type) => uleb(out, (BigInt(n) << 3n) | BigInt(type));

function compareCodePoints(a, b) {
  const x = Array.from(a, (c) => c.codePointAt(0));
  const y = Array.from(b, (c) => c.codePointAt(0));
  for (let i = 0; i < x.length && i < y.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return x.length - y.length;
}

function encodeInto(out, v) {
  if (v === null || v === undefined) return void out.push(S_NULL);
  if (v === true) return void out.push(S_TRUE);
  if (v === false) return void out.push(S_FALSE);
  if (typeof v === "number") {
    if (!Number.isInteger(v)) throw new TypeError("calldata: floats are not supported");
    v = BigInt(v);
  }
  if (typeof v === "bigint") return v >= 0n ? typed(out, v, T_PINT) : typed(out, -v - 1n, T_NINT);
  if (typeof v === "string") {
    const b = utf8.encode(v);
    typed(out, b.length, T_STR);
    for (const c of b) out.push(c);
    return;
  }
  if (v instanceof Uint8Array) {
    typed(out, v.length, T_BYTES);
    for (const c of v) out.push(c);
    return;
  }
  if (Array.isArray(v)) {
    typed(out, v.length, T_ARR);
    for (const x of v) encodeInto(out, x);
    return;
  }
  if (typeof v === "object") {
    const entries = (v instanceof Map ? [...v.entries()] : Object.entries(v)).sort((a, b) => compareCodePoints(a[0], b[0]));
    typed(out, entries.length, T_MAP);
    for (const [k, x] of entries) {
      const kb = utf8.encode(k);
      uleb(out, BigInt(kb.length));
      for (const c of kb) out.push(c);
      encodeInto(out, x);
    }
    return;
  }
  throw new TypeError("calldata: unsupported value");
}

export function encodeCalldata(v) {
  const out = [];
  encodeInto(out, v);
  return Uint8Array.from(out);
}

function readUleb(b, st) {
  let r = 0n, shift = 0n, byte;
  do {
    if (st.i >= b.length) throw new ChainError("decode", "calldata truncated");
    byte = b[st.i++];
    r |= BigInt(byte & 0x7f) << shift;
    shift += 7n;
  } while (byte & 0x80);
  return r;
}

function take(b, st, n) {
  if (n > BigInt(b.length - st.i)) throw new ChainError("decode", "calldata truncated");
  const out = b.slice(st.i, st.i + Number(n));
  st.i += Number(n);
  return out;
}

const jsNum = (n) => (n <= MAX_SAFE && n >= -MAX_SAFE ? Number(n) : n.toString());

function decodeAt(b, st, depth) {
  if (depth > 64) throw new ChainError("decode", "calldata nested too deeply");
  const cur = readUleb(b, st);
  if (cur === BigInt(S_NULL)) return null;
  if (cur === BigInt(S_FALSE)) return false;
  if (cur === BigInt(S_TRUE)) return true;
  if (cur === BigInt(S_ADDR)) return "0x" + toHex(take(b, st, 20n));
  const type = Number(cur & 7n);
  const n = cur >> 3n;
  switch (type) {
    case T_PINT: return jsNum(n);
    case T_NINT: return jsNum(-1n - n);
    case T_BYTES: return "0x" + toHex(take(b, st, n));
    case T_STR: return fromUtf8(take(b, st, n));
    case T_ARR: {
      if (n > BigInt(b.length - st.i)) throw new ChainError("decode", "calldata truncated");
      const a = [];
      for (let k = 0n; k < n; k++) a.push(decodeAt(b, st, depth + 1));
      return a;
    }
    case T_MAP: {
      if (n > BigInt(b.length - st.i)) throw new ChainError("decode", "calldata truncated");
      const o = {};
      for (let k = 0n; k < n; k++) {
        const key = fromUtf8(take(b, st, readUleb(b, st)));
        // defineProperty: a key named "__proto__" must stay a plain key.
        Object.defineProperty(o, key, { value: decodeAt(b, st, depth + 1), enumerable: true, writable: true, configurable: true });
      }
      return o;
    }
    default:
      throw new ChainError("decode", `calldata: unknown type ${type}`);
  }
}

// Decodes to JSON-safe values: maps become objects, bytes and addresses "0x..." hex,
// integers numbers (or decimal strings beyond 2^53).
export function decodeCalldata(bytes) {
  const st = { i: 0 };
  const v = decodeAt(bytes, st, 0);
  if (st.i !== bytes.length) throw new ChainError("decode", "calldata has trailing bytes");
  return v;
}

// ------------------------------------------------------------------ RLP (gen_call data envelope)

function beBytes(n) {
  const out = [];
  while (n > 0) {
    out.unshift(n & 0xff);
    n = Math.floor(n / 256);
  }
  return out;
}
const rlpHeader = (len, offset) => (len <= 55 ? [offset + len] : [offset + 55 + beBytes(len).length, ...beBytes(len)]);
const rlpItem = (b) => (b.length === 1 && b[0] < 0x80 ? [b[0]] : [...rlpHeader(b.length, 0x80), ...b]);
function rlpList(items) {
  const payload = items.flatMap((b) => rlpItem(b));
  return Uint8Array.from([...rlpHeader(payload.length, 0xc0), ...payload]);
}

// The `data` field of a gen_call read: RLP([calldata, leader_only=false]), as genlayer-js builds it.
// methodKey: the calldata key for the method name, "method" on GenVM v0.2 (genlayer-js 1.x) and ""
// on GenVM v0.3 (genlayer-js 2.x, Testnet Bradbury); see method_key in web/shared/networks.js.
export function genCallData(method, args = [], methodKey = "method") {
  const call = { [methodKey]: method };
  if (args && args.length) call.args = args;
  return "0x" + toHex(rlpList([encodeCalldata(call), Uint8Array.of(0)]));
}

// ------------------------------------------------------------------ errors

export class ChainError extends Error {
  // kind: "network" (fetch failed or timed out), "http" (non-JSON or 5xx answer), "rpc" (JSON-RPC
  // error), "contract" (the view raised a UserError, e.g. "no such check"), "decode", "budget".
  constructor(kind, message, extra = {}) {
    super(message);
    this.name = "ChainError";
    this.kind = kind;
    Object.assign(this, extra);
  }
}

// True when the node says the contract itself is not there: -32001 "contract not found at address
// 0x..." (also "contract code not found", "contract state not found"). Seen on Testnet Bradbury on
// 2 December 2026 for every contract deployed before its consensus contracts were redeployed
// ("Phase 3", docs/testnet.md): the chain, its id and block 0 stayed, the node follows only the
// new deployment and no longer knows the old contracts. It is an answer, not an outage: asking
// again will not help, so the mirror marks the generation as off chain (mirror.js markGone).
export const isContractGone = (err) =>
  err instanceof ChainError && err.kind === "not_found" && /contract (code |state )?not found/i.test(String(err.message || ""));

// True when a contract read failed because the id does not exist (v1 "no such check",
// v2 "no_such_check: ...").
export const isMissing = (err) =>
  err instanceof ChainError && /no[ _]such[ _](check|promise)/i.test(String(err.message || ""));

// ------------------------------------------------------------------ result bytes of a receipt

const RESULT_CODES = ["return", "rollback", "contract_error", "error", "none", "no_leaders"];

// A receipt's `result` (base64): byte 0 is the code, then calldata (return) or UTF-8 text.
export function decodeResult(b64) {
  let raw;
  try {
    raw = fromBase64(b64);
  } catch {
    return { code: "error", message: "unreadable result" };
  }
  if (!raw.length) return { code: "none" };
  const code = RESULT_CODES[raw[0]] || `code_${raw[0]}`;
  if (raw[0] === 0) {
    try {
      return { code, value: decodeCalldata(raw.slice(1)) };
    } catch {
      return { code: "error", message: "unreadable return value" };
    }
  }
  // GenVM v0.3 can print a refusal as UserError('<code>: <sentence>'): hand on what is inside.
  return { code, message: unwrapUserError(fromUtf8(raw.slice(1))) };
}

// A node RPC reports a view that did not return as JSON-RPC error text of the form
//   execution failed: &genvm.VMResult{Kind:0x2, ReturnData:[]uint8{0x6e, 0x9, ...}}
// (seen on Testnet Bradbury for a VM error, Kind 2). Kind uses the result codes above; the bytes
// hold the message. Returns {result, message} with the readable text of the bytes, or null.
//
// On Bradbury the bytes are a calldata map of 13 keys (backtrace, data, data_fees_consumed, ...)
// for a contract's own refusal (Kind 1) as well: `data` holds the "<code>: <sentence>" text and the
// backtrace before it is thousands of characters long (recorded 20 November 2026 for get_check of
// an id that does not exist: web/test/fixtures/bradbury-no-such-check.raw.json). So the map is
// decoded first and its `data` is the message. Reading the words in order and cutting at 300
// characters lost the code behind the backtrace, and a missing id then read as a busy network.
const CODE_SENTENCE = /(?:^|[^a-z0-9_])([a-z][a-z0-9]*(?:_[a-z0-9]+)+: [\x20-\x7e]{1,240}?(?:\.(?= |$)|$))/;
export function nodeVmError(text) {
  const m = /VMResult\{Kind:0x([0-9a-f]+),\s*ReturnData:\[\]uint8\{([^}]*)\}/i.exec(String(text || ""));
  if (!m) return null;
  const bytes = Uint8Array.from(m[2].split(",").map((x) => parseInt(x.trim(), 16)).filter((n) => Number.isInteger(n) && n >= 0 && n < 256));
  const kind = parseInt(m[1], 16);
  let message = "";
  try {
    const v = decodeCalldata(bytes);
    if (v && typeof v === "object" && !Array.isArray(v) && typeof v.data === "string" && v.data.trim()) message = unwrapUserError(v.data);
  } catch {
    /* not a calldata map: read it as text below */
  }
  if (!message && kind === 1) {
    try {
      message = unwrapUserError(fromUtf8(bytes));
    } catch {
      message = "";
    }
  }
  // Anything else (a map that does not decode, for example one cut short): keep the words in it,
  // and of those the contract's own "<code>: <sentence>" when there is one, so that a long
  // backtrace in front of it cannot push it past the cut below.
  if (!message || /[\u0000-\u0008�]/.test(message)) {
    message = (Array.from(bytes, (c) => (c >= 32 && c < 127 ? String.fromCharCode(c) : " ")).join("").match(/[\x21-\x7e]{3,}/g) || []).join(" ");
  }
  if (message.length > 300 || !/^[a-z][a-z0-9_]*: /.test(message)) {
    const own = CODE_SENTENCE.exec(message);
    if (own) message = own[1];
  }
  return { result: RESULT_CODES[kind] || `code_${kind}`, message: (message || "contract error").slice(0, 300) };
}

// ------------------------------------------------------------------ transaction reading

const lc = (s) => String(s || "").toLowerCase();

export function leaderReceipt(tx) {
  const lr = tx?.consensus_data?.leader_receipt;
  const list = Array.isArray(lr) ? lr : lr ? [lr] : [];
  return list.find((r) => r?.mode === "leader") || list[0] || null;
}

function callOf(tx) {
  try {
    const c = decodeCalldata(fromBase64(tx?.data?.calldata));
    if (c && typeof c === "object" && !Array.isArray(c)) {
      // The method name sits under "method" (GenVM v0.2) or under "" (GenVM v0.3).
      const name = typeof c.method === "string" ? c.method : typeof c[""] === "string" ? c[""] : null;
      return { method: name, args: Array.isArray(c.args) ? c.args : [] };
    }
  } catch {
    /* not a contract call we can read */
  }
  return { method: null, args: [] };
}

const toNum = (x) => (x === null || x === undefined || x === "" ? null : Number(x));

// Seconds (float) -> integer milliseconds between two monitoring marks, or null.
const span = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b >= a ? Math.round((b - a) * 1000) : null);

// Time to verdict from the transaction's monitoring timestamps: time in line (submitted -> first
// proposal starts) and time the validators worked (first proposal -> accepted or undetermined).
export function txTimings(tx) {
  const rounds = tx?.consensus_history?.consensus_results || [];
  const cur = tx?.consensus_history?.current_monitoring || {};
  const first = rounds[0]?.monitoring || cur;
  const last = rounds[rounds.length - 1]?.monitoring || cur;
  const created = toNum(tx?.created_timestamp) ?? (Date.parse(tx?.created_at) / 1000);
  const start = toNum(first.PROPOSING) ?? toNum(first.PENDING) ?? toNum(cur.PROPOSING);
  const end =
    toNum(last.ACCEPTED) ?? toNum(cur.ACCEPTED) ?? toNum(last.UNDETERMINED) ?? toNum(cur.UNDETERMINED) ??
    toNum(last.LEADER_TIMEOUT) ?? toNum(last.VALIDATORS_TIMEOUT);
  const queue_ms = span(created, start);
  const exec_ms = span(start, end);
  return {
    queue_ms,
    exec_ms,
    total_ms: queue_ms !== null && exec_ms !== null ? queue_ms + exec_ms : null,
    finalized_at: toNum(cur.FINALIZED) ?? toNum(last.FINALIZED),
  };
}

// Everything the mirror needs from a raw eth_getTransactionByHash result.
export function readTx(tx) {
  if (!tx || typeof tx !== "object") return null;
  const { method, args } = callOf(tx);
  const leader = leaderReceipt(tx);
  return {
    hash: lc(tx.hash || tx.tx_id),
    to: lc(tx.to_address || tx.recipient),
    from: lc(tx.from_address || tx.sender),
    status: statusName(tx.status_name || tx.statusName || tx.status, !!tx.node),
    result_name: resultName(tx),
    method,
    args,
    created_at: tx.created_at || null,
    execution: leader?.execution_result || tx.node_execution || null,
    result: leader ? decodeResult(leader.result) : { code: "none" },
    timings: tx.node ? nodeTimings(tx.node_receipt) : txTimings(tx),
    ...(tx.node ? { node: true } : {}),
  };
}

// ------------------------------------------------------------------ node receipts (testnet)
// A node RPC (Testnet Bradbury) has no eth_getTransactionByHash for a GenLayer transaction id.
// (Checked again on Bradbury Phase 3, 2 December 2026: the receipt has the same keys, statuses and
// vote bytes as the fixtures recorded on 20 November; previousStatus is now always null.)
// gen_getTransactionReceipt [{txId}] answers {id, sender, recipient, status (number), statusName,
// txCallData (hex RLP [calldata, leader_only]), txExecutionResultName, timestamps (seconds),
// roundData, eqBlocksOutputs, fees, result}. It carries no leader receipt and no model names
// (recorded: web/test/fixtures/bradbury-receipt.raw.json). roundData holds who voted and how
// (web/worker/jury.js reads it); eqBlocksOutputs holds what the contract's non-deterministic
// block answered, which is where a refusal's code is read from (nodeRefusalCode below).

// The first item of an RLP list, as bytes (the calldata inside txCallData), or null.
export function rlpFirstItem(bytes) {
  const b = bytes;
  // [payload start, payload length] of the item whose prefix sits at `at`.
  const span2 = (at, base) => {
    const p = b[at];
    if (p === undefined || p < base) return null;
    if (p <= base + 55) return [at + 1, p - base];
    const n = p - base - 55;
    if (n > 4 || at + 1 + n > b.length) return null;
    let size = 0;
    for (let i = 0; i < n; i++) size = size * 256 + b[at + 1 + i];
    return [at + 1 + n, size];
  };
  const list = span2(0, 0xc0);
  if (!list || !list[1] || list[0] + list[1] > b.length) return null;
  const at = list[0];
  if (b[at] < 0x80) return b.slice(at, at + 1);
  if (b[at] >= 0xc0) return null;
  const item = span2(at, 0x80);
  if (!item || item[0] + item[1] > b.length) return null;
  return b.slice(item[0], item[0] + item[1]);
}

const toBase64 = (bytes) => btoa(Array.from(bytes, (c) => String.fromCharCode(c)).join(""));

// ------------------------------------------------------------------ refusals on a node network
// A node receipt has no leader receipt, but it does keep what the contract's non-deterministic
// block answered: eqBlocksOutputs is hex calldata {nd_outs: [bytes, ...]}, one entry per block,
// each a result byte (RESULT_CODES) followed by calldata (a return) or text (anything else).
// The contract hands its refusals through that block as data, {"error": "<code>"}, so that the
// validators can agree on them, and then raises "<code>: <sentence>". Recorded on Bradbury
// (web/test/fixtures/bradbury-refused.raw.json, transaction 0x11e275a6...): an opinion typed as a
// claim, five validators agreed, execution FinishedWithError and
//   eqBlocksOutputs 0e076e645f6f7574730db301000e056572726f726c6e6f745f636865636b61626c65
//   = {nd_outs: [00 + {error: "not_checkable"}]}.
//
// The sentences are the contract's own (contracts/outvoted.py OUTCOMES and verify_handle), so a
// refusal reads the same as on a Studio, where the leader receipt carries "<code>: <sentence>".
export const NODE_REFUSALS = {
  post_unavailable: "That post is deleted, private or does not exist.",
  x_unavailable: "X did not answer, so try again in a minute.",
  not_english: "Claims are checked in English, so type the claim in English.",
  not_checkable: "There is nothing checkable here: it reads as an opinion, a joke or a question.",
  forecast: "We check what already happened.",
  handle_not_verified: "That post is not from the promise's X account or does not contain its code.",
};
// Every other code the contract raises (grep _fail( in contracts/outvoted.py). These are raised
// before or outside the non-deterministic block, so a node receipt normally does not carry them;
// they are recognised when a block's own failure text names one. Nothing but a code from these
// two tables ever leaves this module: the bytes are the leader's and may hold anything.
const OTHER_REFUSALS = new Set([
  "model_error", "bad_url", "no_handle", "bad_proof", "proof_expired", "proof_used", "bad_start_id", "too_short",
  "second_opinion_too_soon", "bad_deadline", "promise_limit", "already_settled", "cooldown", "maker_only", "no_such_check",
  "no_such_promise",
]);
const knownRefusal = (code) => Object.hasOwn(NODE_REFUSALS, code) || OTHER_REFUSALS.has(code);
// What a refusal says when the receipt does not name its code. The site shows its own text for
// the code "refused" (web/src/copy.js err.refused.*): not accepted, and no "try again".
export const REFUSED_MESSAGE = "refused: The validators did not accept this request.";

// The blocks' answers of a node receipt: [{code, value?, text?}], or [] when there are none.
export function nodeOutputs(receipt) {
  const hex = receipt?.eqBlocksOutputs;
  if (typeof hex !== "string" || !hex) return [];
  let top;
  try {
    top = decodeCalldata(fromHex(hex));
  } catch {
    return [];
  }
  const outs = top && typeof top === "object" && !Array.isArray(top) && Array.isArray(top.nd_outs) ? top.nd_outs : [];
  return outs.map((o) => {
    try {
      const raw = fromHex(o);
      if (!raw.length) return { code: "none" };
      const code = RESULT_CODES[raw[0]] || `code_${raw[0]}`;
      if (raw[0] === 0) return { code, value: decodeCalldata(raw.slice(1)) };
      // A failed block: the result byte, then text or a calldata map whose `data` is the text.
      let text = "";
      try {
        const v = decodeCalldata(raw.slice(1));
        text = typeof v === "string" ? v : v && typeof v === "object" && typeof v.data === "string" ? v.data : "";
      } catch {
        text = fromUtf8(raw.slice(1));
      }
      return { code, text: unwrapUserError(text).slice(0, 300) };
    } catch {
      return { code: "error" };
    }
  });
}

// The refusal code a node receipt carries, or null. method: the contract method that was called
// (verify_handle answers false, not an error, when the post does not match).
export function nodeRefusalCode(receipt, method = "") {
  const outs = nodeOutputs(receipt);
  for (let i = outs.length - 1; i >= 0; i--) {
    const o = outs[i];
    if (o.code === "return") {
      const v = o.value;
      const code = v && typeof v === "object" && !Array.isArray(v) && typeof v.error === "string" ? v.error : null;
      if (code && knownRefusal(code)) return code;
      if (v === false && method === "verify_handle") return "handle_not_verified";
    } else if (typeof o.text === "string") {
      const m = /^([a-z][a-z0-9_]{2,40}):\s/.exec(o.text);
      if (m && knownRefusal(m[1])) return m[1];
    }
  }
  return null;
}

// "<code>: <sentence>" for a node transaction whose execution ended in an error, as a Studio's
// leader receipt reads; "<code>: The request could not be completed." (the contract's default
// sentence) for a code without a stored sentence; REFUSED_MESSAGE when no code can be read.
export function nodeRefusalMessage(receipt, method = "") {
  const code = nodeRefusalCode(receipt, method);
  if (!code) return REFUSED_MESSAGE;
  return `${code}: ${NODE_REFUSALS[code] || "The request could not be completed."}`;
}
const NODE_EXECUTION = { finishedwithreturn: "SUCCESS", finishedwitherror: "ERROR" };

// A node receipt in the shape readTx() and classifyTx() read (the Studio transaction's field
// names), or null for an id the node does not know (it answers a receipt full of zeros).
export function fromNodeReceipt(r) {
  if (!r || typeof r !== "object") return null;
  const code = Number(r.status);
  const id = String(r.id || "");
  if (!Number.isInteger(code) || code < 1 || !/^0x[0-9a-f]{64}$/i.test(id) || /^0x0+$/.test(id)) return null;
  let calldata = "";
  try {
    const item = rlpFirstItem(fromHex(r.txCallData));
    if (item) calldata = toBase64(item);
  } catch {
    /* not a call we can read */
  }
  const created = Number(r.timestamps?.Created) || 0;
  return {
    node: true,
    hash: id,
    to_address: r.recipient,
    from_address: r.sender,
    status: code,
    // The node's own word for the status ("LeaderRevealing"), else its number in the node numbering.
    status_name: nodeStatusName(r.statusName, code),
    result_name: NODE_RESULT_NAMES[Number(r.result)] || null,
    data: { calldata },
    created_at: created ? new Date(created * 1000).toISOString() : null,
    node_execution: NODE_EXECUTION[String(r.txExecutionResultName || "").toLowerCase()] || null,
    node_receipt: r,
  };
}

// Time in line (created -> activated) and time the validators worked (activated -> last vote),
// from a node receipt's timestamps (whole seconds). The receipt does not say when it became final.
export function nodeTimings(r) {
  const t = r?.timestamps || {};
  const at = (k) => (Number(t[k]) > 0 ? Number(t[k]) : null);
  const start = at("Activated") ?? at("Proposed");
  const queue_ms = span(at("Created"), start);
  const exec_ms = span(start, at("LastVote"));
  return { queue_ms, exec_ms, total_ms: queue_ms !== null && exec_ms !== null ? queue_ms + exec_ms : null, finalized_at: null };
}

// True when a generation is a pair: checks at `address`, promises at another `address_p`.
export const isPair = (g) => !!g?.address_p && lc(g.address_p) !== lc(g.address);

// The generation a transaction was sent to: its `to` is the generation's contract, or the promises
// contract of a pair.
export const genOfAddress = (generations, to) =>
  (generations || []).find((g) => lc(g.address) === lc(to) || (!!g.address_p && lc(g.address_p) === lc(to))) || null;

// Classify a raw transaction against the known generations ([{gen, address, address_p?}]).
//   not_found | not_ours (another contract or method) | pending | failed | done | unresolved
// unresolved: a node receipt (testnet) of a creating method that succeeded. Such a receipt does not
// carry the id the contract returned, so the item it made cannot be named from the transaction alone
// (mirror.js ingest looks the item up). For a pair, a check method sent to the promises contract or
// a promise method sent to the checks contract is not ours.
// A finished transaction no majority accepted (NO_MAJORITY_RESULTS) failed as UNDETERMINED, even
// once it reads FINALIZED, whatever its last leader returned.
// A timeout status on a node network is not the end (web/shared/status.js): such a transaction is
// pending with retrying: true while the network works on it, and failed only once the network has
// left it untouched for the backstop. now: the clock that is measured against (tests set it).
export function classifyTx(tx, generations, { now = Date.now() } = {}) {
  const t = readTx(tx);
  if (!t) return { state: "not_found" };
  const gen = t.to ? genOfAddress(generations, t.to) : null;
  if (!gen) return { state: "not_ours", reason: "contract", tx: t };
  if (!t.method || !METHODS[t.method]) return { state: "not_ours", reason: "method", tx: t, gen: gen.gen };
  if (isPair(gen) && METHODS[t.method] !== (lc(gen.address_p) === t.to ? "p" : "v")) {
    return { state: "not_ours", reason: "method", tx: t, gen: gen.gen };
  }
  const base = { gen: gen.gen, kind: METHODS[t.method], method: t.method, status: t.status, tx: t };
  const rule = { node: !!t.node, stalledMs: t.node ? nodeStalledMs(tx.node_receipt, now) : null };
  if (isTimeoutStatus(t.status) && !timeoutIsFinal(rule)) return { ...base, state: "pending", retrying: true };
  if (isFailedStatus(t.status, rule)) {
    // Seen live once: a proposer ran out of time and the network cancelled the transaction ten
    // seconds later (CANCELED, result IDLE, no execution result). That is a timeout to the visitor.
    const lapsed = !!t.node && t.status === "CANCELED" && !t.execution && (t.result_name === "IDLE" || t.result_name === null);
    return { ...base, state: "failed", message: lapsed ? TIMEOUT_MESSAGE : t.result.message || failureText(t.status) };
  }
  if (t.status !== "FINALIZED" && !ACCEPTED_LIKE.has(t.status)) return { ...base, state: "pending" };
  if (NO_MAJORITY_RESULTS.has(t.result_name)) {
    return { ...base, status: "UNDETERMINED", state: "failed", message: failureText("UNDETERMINED") };
  }
  if (t.node) {
    // No proposer delivered in time: the network closes the transaction as FINALIZED with result
    // IDLE and no execution result (seen live). Nothing was recorded.
    const idle = t.status === "FINALIZED" && !t.execution && (t.result_name === "IDLE" || t.result_name === null);
    if (idle || t.result_name === "MAJORITY_TIMEOUT") return { ...base, state: "failed", message: TIMEOUT_MESSAGE };
    if (t.result_name === "DETERMINISTIC_VIOLATION") return { ...base, state: "failed", message: failureText("") };
    // The contract refused and the validators agreed on that. The receipt names the reason when
    // the refusal went through the non-deterministic block (an opinion, a prediction, a post
    // that cannot be read...); the message then reads as a Studio's does.
    if (t.execution !== "SUCCESS") return { ...base, state: "failed", message: nodeRefusalMessage(tx.node_receipt, t.method) };
    if (CREATING[t.method]) return { ...base, state: "unresolved", final: t.status === "FINALIZED" };
    const target = Number(t.args[0]);
    if (!Number.isSafeInteger(target) || target < 1) return { ...base, state: "failed", message: "The transaction did not name an item." };
    return { ...base, state: "done", id: target, returned: null, final: t.status === "FINALIZED" };
  }
  if (t.execution !== "SUCCESS" || t.result.code !== "return") {
    return { ...base, state: "failed", message: t.result.message || "The contract returned an error." };
  }
  const id = CREATING[t.method] ? Number(t.result.value) : Number(t.args[0]);
  if (!Number.isSafeInteger(id) || id < 1) return { ...base, state: "failed", message: "The transaction did not name an item." };
  return { ...base, state: "done", id, returned: t.result.value, final: t.status === "FINALIZED" };
}

function failureText(status) {
  if (status === "UNDETERMINED") return "The validators did not reach a majority.";
  if (status === "CANCELED") return "The transaction was cancelled.";
  if (status === "LEADER_TIMEOUT" || status === "VALIDATORS_TIMEOUT") return TIMEOUT_MESSAGE;
  return "The transaction failed.";
}

// ------------------------------------------------------------------ network client

// Per-isolate guards on contract reads, so a burst of cache misses cannot spend the shared
// Studio budget (30 gen_call a minute per IP). When one is empty, reads fail with kind "budget"
// and the caller answers 503. Cache misses, ingests and the cron have separate budgets
// (10 + 8 + 10 < 30), so misses that someone provokes on purpose can never starve an ingest (a
// visitor's fresh result) or the mirror sync.
//
// Transaction lookups (status, transaction, explorer) cost Studio no contract read, but each one
// is an upstream call, so requests get a budget for those too: nobody can use the Worker as an
// unmetered proxy to Studio. The cron's own lookups are bounded by its batch sizes.
export function makeLimiter(perMinute) {
  let start = 0, used = 0;
  return {
    take() {
      const now = Date.now();
      if (now - start >= 60000) {
        start = now;
        used = 0;
      }
      if (used >= perMinute) return false;
      used++;
      return true;
    },
    reset() {
      start = 0;
      used = 0;
    },
  };
}
export const readLimiter = makeLimiter(10);
export const ingestLimiter = makeLimiter(8);
export const cronLimiter = makeLimiter(10);
export const txLimiter = makeLimiter(90);
export const explorerLimiter = makeLimiter(40);

// network: a name from web/shared/networks.js (default studionet). It sets the endpoint, whether
// transactions are read the Studio way or the node way, and whether an explorer API exists.
// rpcUrl and explorerUrl override the endpoint (local testing).
export function makeChain({
  network = "studionet", rpcUrl, explorerUrl, fetchFn, log, timeoutMs = 12000, limiter = readLimiter, txLimiter: txBudget = null,
  explorerLimiter: explorerBudget = null,
} = {}) {
  const profile = networkProfile(network);
  rpcUrl = rpcUrl || profile.rpc;
  const studio = profile.studio !== false;
  const methodKey = typeof profile.method_key === "string" ? profile.method_key : "method";
  const hasExplorer = !!explorerUrl || !!profile.explorer_api;
  const doFetch = fetchFn || ((...a) => fetch(...a));
  const say = log || ((line) => console.log(line));
  const explorerBase = explorerUrl || `${rpcUrl.replace(/\/+$/, "")}/explorer`;
  let seq = 0;

  async function post(body) {
    let res, text;
    try {
      res = await doFetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await res.text();
    } catch (e) {
      throw new ChainError("network", `RPC unreachable: ${e?.name || "error"}`);
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      // Studio sometimes answers with an HTML error page.
      throw new ChainError("http", `RPC answered HTTP ${res.status} without JSON`, { status: res.status });
    }
    return json;
  }

  // Studio sometimes answers with an HTML error page: cheap reads (status, transaction) are
  // tried once more. Contract reads are not, so each costs exactly one gen_call.
  async function rpc(method, params = []) {
    let json;
    try {
      json = await post({ jsonrpc: "2.0", id: ++seq, method, params });
    } catch (e) {
      if (method === "gen_call" || !(e instanceof ChainError) || e.kind !== "http") throw e;
      await new Promise((r) => setTimeout(r, 300));
      json = await post({ jsonrpc: "2.0", id: ++seq, method, params });
    }
    if (json && json.error) {
      const code = json.error.code;
      const msg = String(json.error.message || "RPC error").slice(0, 300);
      // A view that raised answers -32000 "execution failed" with the receipt attached; its
      // result bytes carry the UserError text. Never pass the rest of `data` on (it holds the
      // whole contract state).
      const receipt = json.error.data && typeof json.error.data === "object" ? json.error.data.receipt : null;
      if (receipt && receipt.result) {
        const r = decodeResult(receipt.result);
        throw new ChainError("contract", String(r.message || msg).slice(0, 300), { code, result: r.code });
      }
      const vm = nodeVmError(json.error.message);
      if (vm) throw new ChainError("contract", vm.message, { code, result: vm.result });
      if (code === -32001 && /not found/i.test(msg)) throw new ChainError("not_found", msg, { code });
      throw new ChainError("rpc", msg, { code });
    }
    if (!json || !("result" in json)) throw new ChainError("http", "RPC answer without result");
    return json.result;
  }

  const spend = (budget, what) => {
    if (budget && !budget.take()) {
      say(JSON.stringify({ lookup_refused: what, reason: "budget" }));
      throw new ChainError("budget", "transaction lookup budget spent for this minute");
    }
  };

  // Contract view through gen_call. Returns JSON-safe values. opts.limiter picks another budget
  // than the client's own (ingest has one of its own).
  async function genCall(address, fn, args = [], opts = {}) {
    const budget = opts.limiter !== undefined ? opts.limiter : limiter;
    if (budget && !budget.take()) {
      say(JSON.stringify({ gen_call_refused: fn, args, reason: "budget" }));
      throw new ChainError("budget", "contract read budget spent for this minute");
    }
    const t0 = Date.now();
    let ok = false;
    let failure = null;
    try {
      const result = await rpc("gen_call", [
        { type: "read", to: address, from: ZERO_ADDRESS, data: genCallData(fn, args, methodKey), transaction_hash_variant: "latest-nonfinal" },
      ]);
      let hex;
      if (typeof result === "string") hex = result;
      else if (result && typeof result === "object" && "data" in result) {
        if (result.status && result.status.code !== 0) {
          throw new ChainError("contract", String(result.status.message || "contract error"));
        }
        hex = result.data;
      } else throw new ChainError("decode", "unexpected gen_call answer");
      const value = decodeCalldata(fromHex(hex));
      ok = true;
      return value;
    } catch (e) {
      failure = `${e?.kind || e?.name || "error"}: ${String(e?.message || e).slice(0, 160)}`;
      throw e;
    } finally {
      say(JSON.stringify({ gen_call: fn, args, address: lc(address).slice(0, 10), ok, ms: Date.now() - t0, ...(failure ? { failure } : {}) }));
    }
  }

  // Raw transaction (the shape in web/test/fixtures/*.raw.json `result`), or null if unknown.
  async function getTx(hash) {
    spend(txBudget, "transaction");
    try {
      if (!studio) return fromNodeReceipt(await rpc("gen_getTransactionReceipt", [{ txId: hash }]));
      return (await rpc("eth_getTransactionByHash", [hash])) || null;
    } catch (e) {
      if (e.kind === "not_found") return null;
      throw e;
    }
  }

  // Cheap status read: "PENDING", "ACCEPTED", ... or null if the hash is unknown.
  async function getTxStatus(hash) {
    spend(txBudget, "status");
    let r;
    try {
      // A node wants an object and answers {status: "Finalized", statusCode: 7}; an id it does
      // not know reads Uninitialized (0).
      r = await rpc("gen_getTransactionStatus", [studio ? hash : { txId: hash }]);
    } catch (e) {
      if (e.kind === "not_found") return null;
      throw e;
    }
    if (r === null || r === undefined) return null;
    if (!studio) {
      const name = typeof r === "object" ? nodeStatusName(r.status, r.statusCode) : nodeStatusName(null, r);
      return name === "UNINITIALIZED" ? null : name;
    }
    if (typeof r === "object") return statusName(r.status ?? r.status_name ?? r.name);
    return statusName(r);
  }

  // GET /explorer/transactions with retries on 503 "Explorer busy". `params` is an object; dates
  // go through URLSearchParams, which encodes "+" as %2B (an unencoded "+" silently drops the filter).
  // On a network without an explorer API (a node RPC) the list is empty and nothing is fetched.
  async function explorerTransactions(params, { tries = 3 } = {}) {
    if (!hasExplorer) return { transactions: [], pagination: {} };
    spend(explorerBudget, "explorer");
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
    const url = `${explorerBase}/transactions?${qs}`;
    for (let i = 0; i < tries; i++) {
      let res;
      try {
        res = await doFetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
      } catch (e) {
        if (i === tries - 1) throw new ChainError("network", `explorer unreachable: ${e?.name || "error"}`);
        continue;
      }
      if (res.status === 503 || res.status === 429) {
        if (i === tries - 1) throw new ChainError("http", `explorer busy (HTTP ${res.status})`, { status: res.status });
        await new Promise((r) => setTimeout(r, 400 * (i + 1)));
        continue;
      }
      const text = await res.text();
      try {
        const j = JSON.parse(text);
        return { transactions: Array.isArray(j.transactions) ? j.transactions : [], pagination: j.pagination || {} };
      } catch {
        throw new ChainError("http", `explorer answered HTTP ${res.status} without JSON`, { status: res.status });
      }
    }
    throw new ChainError("http", "explorer unavailable");
  }

  return { rpc, genCall, getTx, getTxStatus, explorerTransactions, rpcUrl, network: profile.name, studio, hasExplorer };
}

// ------------------------------------------------------------------ queue position (BN-14)

// Place in line for a pending transaction: everything PENDING on the contract, minus what was
// created at or after it, plus one. Two explorer calls with limit=1, reading pagination.total.
// Without an explorer API (testnet) the place in line is not known: position 0, pending 0.
export async function queuePosition(chain, { address, created_at, status }) {
  if (chain.hasExplorer === false) return { position: 0, pending: 0 };
  const allPending = await chain.explorerTransactions({ address, status: "PENDING", limit: 1 });
  const pending = Number(allPending.pagination?.total ?? allPending.transactions.length) || 0;
  if (status !== "PENDING" || !created_at) return { position: 0, pending };
  const after = await chain.explorerTransactions({ address, status: "PENDING", from_date: created_at, limit: 1 });
  const atOrAfter = Number(after.pagination?.total ?? after.transactions.length) || 0;
  return { position: Math.max(1, pending - atOrAfter + 1), pending };
}
