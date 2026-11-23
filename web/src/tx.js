// Pure helpers for GenLayer transactions (BN-02). They accept the `result` object of the raw
// JSON-RPC call eth_getTransactionByHash (the shape in web/test/fixtures/*.raw.json) and, where
// it differs, the decoded shape genlayer-js returns from getTransaction(). No DOM, no network.

import { SUCCESS_STATUSES, isDoneStatus } from "../shared/status.js";

// The statuses a Studio transaction stays in. On a node network (Testnet Bradbury) the two
// timeouts are a passing state, so ask isDone(status, {node, stalledMs}): the rule itself is in
// web/shared/status.js, which the Worker reads too.
export const DONE_STATUSES = ["ACCEPTED", "FINALIZED", "UNDETERMINED", "CANCELED", "LEADER_TIMEOUT", "VALIDATORS_TIMEOUT"];
export { SUCCESS_STATUSES };

// opts {node, stalledMs}: without them the Studio rule applies.
export const isDone = (status, opts) => isDoneStatus(status, opts);

export function statusOf(tx) {
  if (!tx) return "";
  const s = tx.statusName ?? tx.status_name ?? tx.status;
  return typeof s === "string" ? s.toUpperCase() : "";
}

// The receipt with mode "leader" from consensus_data.leader_receipt (an array or one object).
export function leaderOf(tx) {
  const lr = tx?.consensus_data?.leader_receipt;
  if (!lr) return null;
  const list = Array.isArray(lr) ? lr : [lr];
  return list.find((r) => r && r.mode === "leader") || list.find(Boolean) || null;
}

// Consensus results of a round no majority accepted. An UNDETERMINED transaction later reads
// FINALIZED with MAJORITY_DISAGREE: nothing was recorded, although its last leader's receipt
// still says SUCCESS and returns an id (that of an unrelated item, or none at all).
export const NO_MAJORITY_RESULTS = ["MAJORITY_DISAGREE", "NO_MAJORITY"];
const RESULT_NAMES = { 5: "NO_MAJORITY", 6: "MAJORITY_AGREE", 7: "MAJORITY_DISAGREE" };

// result_name in the raw JSON-RPC shape, resultName in genlayer-js's decoded one, else the number.
export function resultNameOf(tx) {
  const name = tx?.result_name ?? tx?.resultName;
  if (typeof name === "string" && name) return name.toUpperCase();
  const r = tx?.result;
  return typeof r === "number" || /^\d+$/.test(typeof r === "string" ? r : "") ? RESULT_NAMES[Number(r)] || "" : "";
}

// A finished transaction that no majority accepted, whatever its status says.
export const noMajority = (tx) => isDone(statusOf(tx)) && NO_MAJORITY_RESULTS.includes(resultNameOf(tx));

export function isSuccess(tx) {
  return SUCCESS_STATUSES.includes(statusOf(tx)) && leaderOf(tx)?.execution_result === "SUCCESS" && !noMajority(tx);
}

// ---------------------------------------------------------------- GenVM calldata

export function b64ToBytes(b64) {
  if (typeof b64 !== "string" || !b64) return new Uint8Array(0);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const utf8 = (bytes) => new TextDecoder("utf-8").decode(bytes);
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const toNum = (big) => (big <= BigInt(Number.MAX_SAFE_INTEGER) && big >= BigInt(Number.MIN_SAFE_INTEGER) ? Number(big) : big);

function readUleb(data, st) {
  let res = 0n;
  let shift = 0n;
  let byte;
  do {
    if (st.i >= data.length) throw new Error("calldata: truncated");
    byte = data[st.i++];
    res |= BigInt(byte & 0x7f) << shift;
    shift += 7n;
  } while (byte & 0x80);
  return res;
}

function take(data, st, n) {
  if (st.i + n > data.length) throw new Error("calldata: truncated");
  const out = data.slice(st.i, st.i + n);
  st.i += n;
  return out;
}

// The genlayer calldata format: ULEB128 headers whose low 3 bits are the type.
function decodeValue(data, st) {
  const cur = readUleb(data, st);
  if (cur === 0n) return null;
  if (cur === 8n) return false;
  if (cur === 16n) return true;
  if (cur === 24n) return "0x" + hex(take(data, st, 20));
  const type = Number(cur & 7n);
  const rest = cur >> 3n;
  switch (type) {
    case 1:
      return toNum(rest);
    case 2:
      return toNum(-1n - rest);
    case 3:
      return take(data, st, Number(rest));
    case 4:
      return utf8(take(data, st, Number(rest)));
    case 5: {
      const out = [];
      for (let k = 0n; k < rest; k++) out.push(decodeValue(data, st));
      return out;
    }
    case 6: {
      const out = {};
      for (let k = 0n; k < rest; k++) {
        const key = utf8(take(data, st, Number(readUleb(data, st))));
        out[key] = decodeValue(data, st);
      }
      return out;
    }
    default:
      throw new Error(`calldata: unknown type ${type}`);
  }
}

export function decodeCalldata(bytes) {
  const st = { i: 0 };
  const v = decodeValue(bytes, st);
  if (st.i !== bytes.length) throw new Error("calldata: trailing bytes");
  return v;
}

// A GenVM result: base64 bytes whose first byte is the result code.
const RESULT_CODES = { 0: "return", 1: "rollback", 2: "contract_error", 3: "error", 4: "none", 5: "no_leaders" };

export function decodeResult(b64) {
  const bytes = b64ToBytes(b64);
  if (!bytes.length) return { code: "none" };
  const code = RESULT_CODES[bytes[0]] || "unknown";
  if (bytes[0] === 0) {
    try {
      return { code, value: decodeCalldata(bytes.slice(1)) };
    } catch {
      return { code: "unknown" };
    }
  }
  if (bytes[0] === 1 || bytes[0] === 2) return { code, message: utf8(bytes.slice(1)) };
  return { code };
}

function parseReadable(s) {
  const t = String(s).trim();
  if (/^-?\d+$/.test(t)) return toNum(BigInt(t));
  if (t === "true") return true;
  if (t === "false") return false;
  if (t === "null") return null;
  if (/^".*"$/s.test(t)) {
    try {
      return JSON.parse(t);
    } catch {
      return t.slice(1, -1);
    }
  }
  return t;
}

// The value the contract method returned: an id for check_post, check_claim and make_promise,
// the attempt's result ("KEPT", "NOT_YET"...) for settle_promise, true for verify_handle.
export function returnedValue(tx) {
  const r = leaderOf(tx)?.result;
  if (r === null || r === undefined) return undefined;
  if (typeof r === "string") {
    const d = decodeResult(r);
    return d.code === "return" ? d.value : undefined;
  }
  if (typeof r === "object") {
    const readable = r.payload?.readable;
    return typeof readable === "string" ? parseReadable(readable) : undefined;
  }
  return undefined;
}

// The contract's error text when the leader's execution was rolled back (a UserError).
export function leaderError(tx) {
  const r = leaderOf(tx)?.result;
  if (typeof r === "string") {
    const d = decodeResult(r);
    return d.message ?? null;
  }
  if (r && typeof r === "object" && (r.status === "rollback" || r.status === "contract_error")) {
    return typeof r.payload === "string" ? r.payload : JSON.stringify(r.payload ?? "");
  }
  return null;
}

// {method, args} from the transaction's calldata.
export function callOf(tx) {
  const cd = tx?.data?.calldata;
  try {
    if (typeof cd === "string") {
      const v = decodeCalldata(b64ToBytes(cd));
      return { method: v?.method || "", args: Array.isArray(v?.args) ? v.args : [] };
    }
  } catch {
    /* fall through */
  }
  return { method: "", args: [] };
}

export const METHOD_KIND = {
  check_post: "v",
  check_claim: "v",
  make_promise: "p",
  settle_promise: "p",
  verify_handle: "p",
};

// Which item a successful transaction created or changed.
export function itemRefFromTx(tx, method = callOf(tx).method) {
  const kind = METHOD_KIND[method];
  if (!kind) return null;
  if (method === "settle_promise" || method === "verify_handle") {
    const id = Number(callOf(tx).args[0]);
    return Number.isFinite(id) && id > 0 ? { kind, id } : null;
  }
  const id = Number(returnedValue(tx));
  return Number.isFinite(id) && id > 0 ? { kind, id } : null;
}

// ---------------------------------------------------------------- progress

export const monitoringOf = (tx) => tx?.consensus_history?.current_monitoring || {};

// Validators that finished in the current round, from COMMITTING.VALIDATOR_<i>.RUN_END keys.
export function validatorsProgress(tx) {
  const seen = new Set();
  const done = new Set();
  for (const key of Object.keys(monitoringOf(tx))) {
    const m = key.match(/^COMMITTING\.VALIDATOR_(\d+)\.([A-Z_]+)$/);
    if (!m) continue;
    seen.add(m[1]);
    if (m[2] === "RUN_END") done.add(m[1]);
  }
  const total = Math.max(seen.size, Number(tx?.num_of_initial_validators) || 0);
  return { done: done.size, total };
}

// True once a round was rejected and a new proposer took over.
export function wasRotated(tx) {
  if (Number(tx?.rotation_count) > 0) return true;
  const rounds = tx?.consensus_history?.consensus_results || [];
  return rounds.some((r) => /rotation/i.test(String(r?.consensus_round || "")));
}

// Seconds since the transaction was created, from created_at (ISO) or created_timestamp.
export function createdMs(tx) {
  const iso = Date.parse(tx?.created_at || "");
  if (Number.isFinite(iso)) return iso;
  const ts = Number(tx?.created_timestamp);
  return Number.isFinite(ts) && ts > 0 ? ts * 1000 : null;
}
