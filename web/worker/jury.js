// The validator panel behind one GenLayer transaction (docs/v2-spec.md section 3, BN-11).
//
// jury(tx) takes the `result` object of the raw JSON-RPC call eth_getTransactionByHash and returns
//
//   { agreed, disagreed, not_needed, timed_out, errors, voted, seats, rounds_count, rotations,
//     rounds: [ { result, seats: [ { role, vote, disagreed_at, note, setup } ] } ] }
//
// or null when there is no decided round yet: the transaction is still PENDING, PROPOSING,
// COMMITTING or REVEALING, or carries no votes at all. (A wait screen should read the
// transaction status instead.)
//
// - Rounds come from consensus_history.consensus_results (every round); consensus_data supplies the
//   final round when the history lacks it. Counts describe the final round; voted = agreed + disagreed.
// - The proposer's seat carries its own validator-mode vote (it can disagree with its own proposal).
// - A validator cancelled with CONSENSUS_VALIDATOR_QUORUM_REACHED (vote "idle") was not needed.
// - disagreed_at: promise settles and handle checks judge one thing, so a dissent there is "verdict".
//   For checks, a v2 juror note "VJ2:<label>:<1|0 claim ok>" decides (0 gives "claim"); without one,
//   v1 checks (two arguments, a claim block then a verdict block) map nondet_disagree 0 to "claim"
//   and 1 to "verdict". A failed validator (VJ2:ERR) or another contract's method gives null, and
//   so does a note about reading the post (VJ2:post_unavailable, VJ2:x_unavailable, VJ2:OK: there
//   the second field means "same as the leader"), as that dissent judged neither part. A note
//   naming a known outcome about the claim itself gives "claim": VJ2:not_checkable (nothing to
//   check), VJ2:forecast (a prediction) and VJ2:not_english (a typed claim not written in English).
// - Only the whitelisted fields above leave this module: never node_config, receipts, addresses,
//   outputs or stdout beyond the strict VJ2 pattern.
//
// A node network (Testnet Bradbury) has no consensus_history. Its transaction is a receipt of
// gen_getTransactionReceipt (chain.js fromNodeReceipt keeps it under node_receipt), and the votes
// are in its roundData: see juryFromNode below. Such a jury has the same shape, with note and
// setup always null: a node receipt carries no juror notes and no model names.

import { NODE_RESULT_NAMES, nodeStatusName, statusName as sharedStatusName } from "../shared/status.js";

const QUORUM = "CONSENSUS_VALIDATOR_QUORUM_REACHED";

// LEADER_REVEALING is a node network's step between COMMITTING and REVEALING.
const IN_PROGRESS = new Set(["UNINITIALIZED", "PENDING", "PROPOSING", "COMMITTING", "LEADER_REVEALING", "REVEALING"]);

// Methods whose consensus judges a single thing (the outcome), in v1 and v2 alike.
const ONE_STEP = new Set(["settle_promise", "verify_handle"]);
// Check methods: v1 (2 args) ran a claim block then a verdict block; v2 (3 args) runs one block.
const CHECKS = new Set(["check_post", "check_claim"]);

// "VJ2:FALSE:1", "VJ2:MISMATCH:0", "VJ2:post_unavailable:1" (the v2 contract prints error codes in
// lower case) or "VJ2:ERR". Letters and underscores only, so no user text can pass.
const NOTE = /^VJ2:(?:ERR|[A-Za-z_]{1,32}:[01])$/;
// Notes of a validator that compared whether the post could be read, not what it says.
const READ_NOTE = /^VJ2:(?:post_unavailable|x_unavailable|OK):[01]$/;
// Notes of a validator that compared whether there is a claim to check at all: the outcomes the
// contract agrees on about the claim itself (nothing checkable, a forecast, not in English).
const CLAIM_NOTE = /^VJ2:(?:not_checkable|forecast|not_english):[01]$/;
const SETUP = /^[\w.:/@+-]{1,80}$/;

export function jury(tx) {
  if (!tx || typeof tx !== "object") return null;
  if (IN_PROGRESS.has(statusOf(tx))) return null;
  if (tx.node) return juryFromNode(tx);

  const call = readCall(tx);
  const setups = setupsByAddress(tx);
  const history = Array.isArray(tx.consensus_history?.consensus_results) ? tx.consensus_history.consensus_results : [];
  const raw = history.map((h) => ({
    label: h?.consensus_round,
    leader: list(h?.leader_result),
    validators: list(h?.validator_results),
    votes: null,
  }));

  // The final round as consensus_data reports it, used when the history does not already hold it.
  const cd = tx.consensus_data;
  if (cd && typeof cd === "object") {
    const final = { label: null, leader: list(cd.leader_receipt), validators: list(cd.validators), votes: cd.votes || null };
    const known = Number(tx.num_of_rounds);
    const missing = !raw.length || (Number.isFinite(known) && raw.length < known && !sameRound(raw[raw.length - 1], final));
    if (missing && hasVotes(final)) raw.push(final);
  }

  const rounds = raw.filter(hasVotes).map((r, i, all) => {
    const seats = seatsOf(r, call, setups);
    const last = i === all.length - 1;
    return { result: roundResult(r.label, seats, last ? tx : null), seats };
  });
  if (!rounds.length) return null;

  const final = rounds[rounds.length - 1].seats;
  const count = (v) => final.filter((s) => s.vote === v).length;
  const agreed = count("agreed");
  const disagreed = count("disagreed");
  const rotation = Number(tx.rotation_count);
  return {
    agreed,
    disagreed,
    not_needed: count("not_needed"),
    timed_out: count("timed_out"),
    errors: count("error"),
    voted: agreed + disagreed,
    seats: final.length,
    rounds_count: rounds.length,
    rotations: Number.isInteger(rotation) && rotation >= 0 ? rotation : rounds.filter((r) => r.result === "rejected").length,
    rounds,
  };
}

// ------------------------------------------------------------------ node receipts (Testnet Bradbury)
// roundData is a list of rounds, each
//   { round, leaderIndex, votesRevealed, result, roundValidators: [address],
//     validatorVotes: base64 of one byte per validator (same order),
//     validatorResultHash: [hex] (same order), ... }
// A vote byte is the validator's own execution outcome (genlayer-js 2.x voteTypeNumberToName):
//   0 NOT_VOTED, 1 FINISHED_WITH_RETURN, 2 FINISHED_WITH_ERROR, 3 TIMEOUT, 4 NONDET_DISAGREE,
//   5 DETERMINISTIC_VIOLATION.
// Checked against two live transactions on 20 November 2026 (fixtures in web/test/fixtures):
//   - bradbury-check.raw.json (0x7149679a..., a check that was accepted): votes 1,1,3,1,1 with
//     round result 1 (MAJORITY_AGREE); the four 1s share the proposer's result hash, the 3 (ran
//     out of time) carries another. So 1 with the proposer's hash is "agreed" and 3 "timed_out".
//   - bradbury-refused.raw.json (0x11e275a6..., the contract refused an opinion): votes
//     2,2,2,2,2, one shared result hash, round result 1 (MAJORITY_AGREE). So 2 is not a dissent:
//     the validator's run ended in the same refusal as the proposer's. It agreed.
// So a seat agreed when its run finished (1 or 2) with the proposer's result hash, and disagreed
// when it finished with another hash or voted NONDET_DISAGREE (4). 0 and 5 read "error", as a
// Studio's not_voted and deterministic_violation do. Nothing here was seen live for 4, 5 or 0:
// their meaning is the SDK's names.
const NODE_VOTES = { 3: "timed_out", 4: "disagreed" };
const hashOf = (h) => String(h ?? "").toLowerCase().replace(/^0x/, "");
const usable = (h) => /^[0-9a-f]{64}$/.test(h) && !/^0+$/.test(h);

// One byte per validator from base64 (the node's own shape) or from a list of numbers (the SDK's).
function voteBytes(v) {
  if (Array.isArray(v)) return v.map((n) => Number(n));
  if (typeof v !== "string" || !v) return [];
  try {
    return Array.from(atob(v), (c) => c.charCodeAt(0));
  } catch {
    return [];
  }
}

function juryFromNode(tx) {
  const receipt = tx.node_receipt;
  const data = Array.isArray(receipt?.roundData) ? receipt.roundData.filter((r) => r && typeof r === "object") : [];
  const call = readCall(tx);
  const rounds = [];
  for (const r of data) {
    const votes = voteBytes(r.validatorVotes);
    const n = Array.isArray(r.roundValidators) ? r.roundValidators.length : votes.length;
    // A round nobody has revealed a vote in (a proposer that never delivered) shows no panel.
    if (!n || n > 1000 || !votes.some((b) => Number.isInteger(b) && b > 0)) continue;
    const hashes = Array.isArray(r.validatorResultHash) ? r.validatorResultHash.map(hashOf) : [];
    const lead = Number.isInteger(Number(r.leaderIndex)) && Number(r.leaderIndex) >= 0 && Number(r.leaderIndex) < n ? Number(r.leaderIndex) : -1;
    const proposal = lead >= 0 && usable(hashes[lead] || "") ? hashes[lead] : null;
    const seatAt = (i) => {
      const b = votes[i];
      let vote;
      if (b === 1 || b === 2) vote = proposal && usable(hashes[i] || "") && hashes[i] !== proposal ? "disagreed" : "agreed";
      else vote = NODE_VOTES[b] || "error";
      return {
        role: i === lead ? "proposer" : "validator",
        vote,
        // One thing judged (a settle, a handle check): a dissent is about the verdict. For a
        // check the receipt does not say which part a validator disagreed with.
        disagreed_at: vote === "disagreed" && ONE_STEP.has(call.method) ? "verdict" : null,
        note: null,
        setup: null,
      };
    };
    const seats = [];
    if (lead >= 0) seats.push(seatAt(lead)); // the proposer's seat comes first, as on a Studio
    for (let i = 0; i < n; i++) if (i !== lead) seats.push(seatAt(i));
    rounds.push({ result: nodeRoundResult(r.result, seats), seats, left: Number(r.rotationsLeft) });
  }
  if (!rounds.length) return null;

  const final = rounds[rounds.length - 1].seats;
  const count = (v) => final.filter((s) => s.vote === v).length;
  const agreed = count("agreed");
  const disagreed = count("disagreed");
  // Proposers replaced so far: what the transaction started with minus what its last round has left.
  const start = Number(receipt.initialRotations);
  const left = rounds[rounds.length - 1].left;
  const used = Number.isInteger(start) && Number.isInteger(left) && start >= left && left >= 0 ? start - left : null;
  return {
    agreed,
    disagreed,
    not_needed: count("not_needed"),
    timed_out: count("timed_out"),
    errors: count("error"),
    voted: agreed + disagreed,
    seats: final.length,
    rounds_count: rounds.length,
    rotations: used ?? rounds.filter((r) => r.result === "rejected").length,
    rounds: rounds.map((r) => ({ result: r.result, seats: r.seats })),
  };
}

function nodeRoundResult(result, seats) {
  const name = NODE_RESULT_NAMES[Number(result)];
  if (name === "MAJORITY_AGREE") return "accepted";
  if (name === "MAJORITY_DISAGREE") return "rejected";
  if (name === "MAJORITY_TIMEOUT" || name === "NO_MAJORITY" || name === "DETERMINISTIC_VIOLATION") return "undetermined";
  // IDLE (the round is not closed in the receipt) or a number we do not know: read the votes.
  const a = seats.filter((s) => s.vote === "agreed").length;
  const d = seats.filter((s) => s.vote === "disagreed").length;
  return a * 2 > seats.length ? "accepted" : d * 2 > seats.length ? "rejected" : "undetermined";
}

// The transaction's status name, from the one table the site and the Worker share
// (web/shared/status.js). A node receipt (tx.node, see chain.js fromNodeReceipt) numbers its
// statuses differently from a Studio: 13 is LEADER_REVEALING there, not LEADER_TIMEOUT.
function statusOf(tx) {
  if (tx.node) return nodeStatusName(tx.status_name, tx.status) || "";
  return sharedStatusName(tx.status) || "";
}

const list = (x) => (Array.isArray(x) ? x.filter((r) => r && typeof r === "object") : x && typeof x === "object" ? [x] : []);
const addressOf = (r) => String(r?.node_config?.address || "").toLowerCase();

function hasVotes(r) {
  if (r.validators.some((v) => v.vote != null)) return true;
  if (r.leader.some((v) => v.mode === "validator" && v.vote != null)) return true;
  return !!r.votes && Object.keys(r.votes).length > 0;
}

function sameRound(a, b) {
  const lead = (r) => addressOf(r.leader.find((x) => x.mode === "leader") || r.leader[0]);
  const key = (r) => r.validators.map((v) => `${addressOf(v)}=${v.vote}`).sort().join(",");
  return lead(a) === lead(b) && key(a) === key(b);
}

// Configured model labels by validator address. Validators cancelled after quorum carry only their
// address, so their setup is taken from any other receipt of the same validator in this transaction.
function setupsByAddress(tx) {
  const map = new Map();
  const add = (r) => {
    const a = addressOf(r);
    const m = r?.node_config?.primary_model?.model;
    if (a && typeof m === "string" && SETUP.test(m) && !map.has(a)) map.set(a, m);
  };
  for (const h of list(tx.consensus_history?.consensus_results)) [...list(h.leader_result), ...list(h.validator_results)].forEach(add);
  [...list(tx.consensus_data?.leader_receipt), ...list(tx.consensus_data?.validators)].forEach(add);
  return map;
}

function seatsOf(r, call, setups) {
  const seats = [];
  const leader = r.leader.find((x) => x.mode === "leader") || null;
  const own = r.leader.find((x) => x.mode === "validator") || null;
  if (leader || own) {
    let vote;
    if (own) vote = voteOf(own);
    else {
      const v = r.votes && Object.entries(r.votes).find(([a]) => a.toLowerCase() === addressOf(leader));
      vote = v ? voteOf({ vote: v[1] }) : /timeout/i.test(String(r.label || "")) ? "timed_out" : "error";
    }
    seats.push(seat("proposer", own || leader, vote, call, setups));
  }
  for (const v of r.validators) seats.push(seat("validator", v, voteOf(v), call, setups));
  return seats;
}

function seat(role, receipt, vote, call, setups) {
  const note = noteOf(receipt);
  return {
    role,
    vote,
    disagreed_at: disagreedAt(receipt, vote, note, call),
    note,
    setup: setups.get(addressOf(receipt)) ?? null,
  };
}

function voteOf(r) {
  if (r?.genvm_result?.error_code === QUORUM) return "not_needed";
  switch (String(r?.vote ?? "").toLowerCase()) {
    case "agree": return "agreed";
    case "disagree": return "disagreed";
    case "idle": return "not_needed";
    case "timeout": return "timed_out";
    default: return "error"; // deterministic_violation, not_voted or missing
  }
}

// The validator's own juror note, printed by the v2 contract. Only the strict pattern passes.
function noteOf(r) {
  const out = r?.genvm_result?.stdout;
  if (typeof out !== "string" || !out.includes("VJ2:")) return null;
  const lines = out.split(/\r?\n/).map((l) => l.trim()).filter((l) => NOTE.test(l));
  return lines.length ? lines[lines.length - 1] : null;
}

function disagreedAt(r, vote, note, call) {
  if (vote !== "disagreed") return null;
  if (note === "VJ2:ERR") return null; // the validator failed: not a judgement of either part
  if (note && READ_NOTE.test(note)) return null; // about reading the post: neither part judged
  if (ONE_STEP.has(call.method)) return "verdict"; // one thing judged, whatever the note says
  if (note && CLAIM_NOTE.test(note)) return "claim"; // whether there is a checkable claim in English
  if (note) return note.endsWith(":0") ? "claim" : "verdict";
  const i = r?.nondet_disagree;
  if (!Number.isInteger(i)) return null;
  if (CHECKS.has(call.method) && call.args === 2) return i === 0 ? "claim" : i === 1 ? "verdict" : null;
  return null; // a v2 check without its note, or a method we do not know
}

function roundResult(label, seats, tx) {
  const l = String(label || "").toLowerCase();
  if (l === "accepted") return "accepted";
  if (l.includes("rotation")) return "rejected";
  if (l.includes("undetermined") || l.includes("timeout")) return "undetermined";
  if (tx && !label) {
    // The final round taken from consensus_data carries no label: use the transaction's outcome.
    if (statusOf(tx) === "UNDETERMINED") return "undetermined";
    const name = String(tx.result_name || "").toUpperCase();
    if (name === "MAJORITY_AGREE") return "accepted";
    if (name === "MAJORITY_DISAGREE") return "rejected";
    if (name === "NO_MAJORITY") return "undetermined";
  }
  // Unknown label (for example an appeal round): read the round's own votes.
  const a = seats.filter((s) => s.vote === "agreed").length;
  const d = seats.filter((s) => s.vote === "disagreed").length;
  return a * 2 > seats.length ? "accepted" : d * 2 > seats.length ? "rejected" : "undetermined";
}

// The called method and its argument count, read from the GenLayer calldata in tx.data.calldata
// (base64): a map {args: [...], method: "..."}. Each value starts with a ULEB128 head whose low
// 3 bits are the type (0 special, 1 +int, 2 -int, 3 bytes, 4 string, 5 array, 6 map).
function readCall(tx) {
  const b64 = tx?.data?.calldata;
  if (typeof b64 !== "string" || !b64) return {};
  try {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const text = new TextDecoder();
    let i = 0;
    const uleb = () => {
      let n = 0, mul = 1, b;
      do {
        if (i >= bytes.length || mul > 2 ** 49) throw new Error("calldata");
        b = bytes[i++];
        n += (b & 0x7f) * mul;
        mul *= 128;
      } while (b & 0x80);
      return n;
    };
    const take = (n) => {
      if (i + n > bytes.length) throw new Error("calldata");
      const s = bytes.subarray(i, i + n);
      i += n;
      return s;
    };
    const value = (depth) => {
      if (depth > 16) throw new Error("calldata");
      const head = uleb();
      const type = head % 8;
      const n = Math.floor(head / 8);
      if (type === 0) {
        if (n === 3) take(20); // an address
        return n === 2 ? true : n === 1 ? false : null;
      }
      if (type === 1) return n;
      if (type === 2) return -n - 1;
      if (type === 3) {
        take(n); // raw bytes: skipped
        return null;
      }
      if (type === 4) return text.decode(take(n));
      if (type === 5) return Array.from({ length: n }, () => value(depth + 1));
      if (type === 6) {
        const o = {};
        for (let k = 0; k < n; k++) {
          const key = text.decode(take(uleb()));
          o[key] = value(depth + 1);
        }
        return o;
      }
      throw new Error("calldata");
    };
    const top = value(0);
    return {
      // The method name sits under "method" (GenVM v0.2) or under "" (GenVM v0.3, a node network).
      method: typeof top?.method === "string" ? top.method : typeof top?.[""] === "string" ? top[""] : undefined,
      args: Array.isArray(top?.args) ? top.args.length : undefined,
    };
  } catch {
    return {};
  }
}
