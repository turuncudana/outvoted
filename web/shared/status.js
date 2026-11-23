// Transaction statuses, and the one rule for when a transaction is over. The browser app
// (web/src) and the Worker (web/worker) both read it from here, so they cannot disagree.
// No imports, so every runtime can load it.
//
// What the networks do (docs/testnet.md, "Statuses on Bradbury", has the record):
//
//   A Studio (studionet) numbers its statuses as genlayer-js 1.x does: 11 READY_TO_FINALIZE,
//   12 VALIDATORS_TIMEOUT, 13 LEADER_TIMEOUT. There a timeout status is where the transaction
//   stays: nothing was recorded.
//
//   A node network (Testnet Bradbury) numbers them as genlayer-js 2.x does: 11 VALIDATORS_TIMEOUT,
//   12 LEADER_TIMEOUT, 13 LEADER_REVEALING, and has no READY_TO_FINALIZE. Watched live on
//   18 November 2026:
//     - every transaction that goes well passes PENDING, PROPOSING, COMMITTING, LEADER_REVEALING
//       (a few seconds, code 13), REVEALING, ACCEPTED, FINALIZED;
//     - a proposer that runs out of time gives LEADER_TIMEOUT (code 12) for a few seconds, then
//       the network picks a new proposer and the status is PROPOSING again. This repeats while
//       rotations are left;
//     - when no proposer delivered, the status stays LEADER_TIMEOUT for about a minute and then
//       reads FINALIZED with result IDLE (0) and no execution result. That FINALIZED is the end.
//       Seen once instead: CANCELED (result 0, no execution result) ten seconds after a timeout;
//     - the receipt's roundData grew by two entries with every new proposer (1, 3, 5) on the
//       transactions watched (all sent with 2 rotations), and the timeout with 5 entries was the
//       last. That was seen for 2 rotations only (this site sends 3), so the rule below does not
//       rely on it and the site never promises that a new proposer will come.
//   So on a node network a timeout status never ends the wait by itself. The end is FINALIZED,
//   CANCELED or UNDETERMINED, and as a backstop a timeout status the network has left untouched
//   for TIMEOUT_BACKSTOP_MS.

export const STUDIO_STATUS_NAMES = [
  "UNINITIALIZED", "PENDING", "PROPOSING", "COMMITTING", "REVEALING", "ACCEPTED", "UNDETERMINED",
  "FINALIZED", "CANCELED", "APPEAL_REVEALING", "APPEAL_COMMITTING", "READY_TO_FINALIZE",
  "VALIDATORS_TIMEOUT", "LEADER_TIMEOUT",
];
export const NODE_STATUS_NAMES = [
  "UNINITIALIZED", "PENDING", "PROPOSING", "COMMITTING", "REVEALING", "ACCEPTED", "UNDETERMINED",
  "FINALIZED", "CANCELED", "APPEAL_REVEALING", "APPEAL_COMMITTING", "VALIDATORS_TIMEOUT",
  "LEADER_TIMEOUT", "LEADER_REVEALING",
];

// A node receipt's numeric result (genlayer-js 2.x transactionResultNumberToName). Seen live:
// 1 on accepted transactions, 2 and 5 on undetermined ones, 0 where no proposer delivered.
export const NODE_RESULT_NAMES = ["IDLE", "MAJORITY_AGREE", "MAJORITY_DISAGREE", "MAJORITY_TIMEOUT", "DETERMINISTIC_VIOLATION", "NO_MAJORITY"];

// "LeaderRevealing" (a node's word) and "LEADER_REVEALING" both read LEADER_REVEALING.
const upperSnake = (s) => String(s).trim().replace(/([a-z0-9])([A-Z])/g, "$1_$2").toUpperCase();

// The status name for a name or a number, or null for nothing. node: use the node numbering.
export function statusName(s, { node = false } = {}) {
  if (s === null || s === undefined || s === "") return null;
  const str = String(s).trim();
  if (/^\d+$/.test(str)) return (node ? NODE_STATUS_NAMES : STUDIO_STATUS_NAMES)[Number(str)] || str;
  return upperSnake(str);
}

// A node says both a word and a number ({status: "LeaderTimeout", statusCode: 12}). The word
// wins: it stays right if the numbering moves again.
export function nodeStatusName(name, code) {
  if (typeof name === "string" && name.trim() && !/^\d+$/.test(name.trim())) return upperSnake(name);
  return statusName(code ?? name, { node: true });
}

export const SUCCESS_STATUSES = ["ACCEPTED", "FINALIZED"];
export const TIMEOUT_STATUSES = ["LEADER_TIMEOUT", "VALIDATORS_TIMEOUT"];
const up = (status) => String(status || "").toUpperCase();
export const isTimeoutStatus = (status) => TIMEOUT_STATUSES.includes(up(status));

// How long a node network may leave a timeout status untouched before we call it the end. The
// network itself closes such a transaction after about a minute; six minutes is generous.
export const TIMEOUT_BACKSTOP_MS = 6 * 60 * 1000;

// What a failure for running out of time says (the Worker's message, which the site recognises).
// It names no party: every timeout seen on Bradbury was a proposer that never delivered, and a
// Studio has both kinds. The earlier wording is still recognised (rows stored before the change).
export const TIMEOUT_MESSAGE = "No answer arrived in time.";
const TIMEOUT_MESSAGES = [TIMEOUT_MESSAGE, "The validators ran out of time."];
export const isTimeoutMessage = (message) => TIMEOUT_MESSAGES.includes(String(message ?? ""));

// Is a timeout status the end? Always on a Studio. On a node network only once the network has
// left it untouched for the backstop (stalledMs: how long nothing has happened to the transaction).
export function timeoutIsFinal({ node = false, stalledMs = null } = {}) {
  if (!node) return true;
  return Number.isFinite(stalledMs) && stalledMs >= TIMEOUT_BACKSTOP_MS;
}

// A timeout the network has not closed yet: it may pick a new proposer, or close the transaction.
export const isRetrying = (status, opts) => isTimeoutStatus(status) && !timeoutIsFinal(opts);

// Ended, and nothing was recorded.
export function isFailedStatus(status, opts) {
  const s = up(status);
  if (s === "UNDETERMINED" || s === "CANCELED") return true;
  return isTimeoutStatus(s) && timeoutIsFinal(opts);
}

// The wait is over: accepted, final, or failed.
export const isDoneStatus = (status, opts) => SUCCESS_STATUSES.includes(up(status)) || isFailedStatus(status, opts);

// How long nothing has happened to a node transaction: now minus the newest of its receipt's
// timestamps (whole seconds), in milliseconds. null when the receipt carries no time.
export function nodeStalledMs(receipt, now = Date.now()) {
  let newest = 0;
  for (const v of Object.values(receipt?.timestamps || {})) {
    const n = Number(v);
    if (Number.isFinite(n) && n > newest) newest = n;
  }
  return newest > 0 ? Math.max(0, now - newest * 1000) : null;
}

// A status answer in either shape, a name ("PROPOSING") or {status, stalled_ms} (what the wait
// screen gets from GET /api/tx on a node network), as {status, stalledMs}.
export function statusAnswer(a) {
  if (a && typeof a === "object") {
    const ms = Number(a.stalled_ms);
    return { status: up(a.status), stalledMs: a.stalled_ms !== null && a.stalled_ms !== undefined && Number.isFinite(ms) ? ms : null };
  }
  return { status: up(a), stalledMs: null };
}
