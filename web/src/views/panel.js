// The panel on a result page (BN-11 (4)): the vote line, one row per seat of the final round,
// dissent in words, validators' notes (labelled as unverified), a round timeline and links to
// the transaction and the contract. Configured model setups only when show_model_setup is on.

import { esc, clip, safeUrl } from "../html.js";
import { label, voteLine } from "../copy.js";
import { sameGen } from "./common.js";

const VOTES = ["agreed", "disagreed", "not_needed", "timed_out", "error"];
const voteKey = (v) => {
  const k = String(v || "").toLowerCase().replace(/[\s-]+/g, "_");
  return VOTES.includes(k) ? k : "unknown";
};

export function roundResult(result) {
  const r = String(result || "").toLowerCase();
  if (/accept/.test(r)) return "accepted";
  if (/reject|rotation/.test(r)) return "rejected";
  if (/undetermined|no.?majority/.test(r)) return "undetermined";
  return "";
}

const CHECK_LABELS = ["TRUE", "FALSE", "MISLEADING", "UNVERIFIABLE"];
const PROMISE_LABELS = ["KEPT", "BROKEN", "UNCLEAR", "NOT_YET"];
// Other words the contract's validators print (contracts/outvoted.py, "VJ2:<word>:<0|1>"),
// including the known outcomes they agree on as data (not_checkable, forecast, not_english).
const NOTE_WORDS = {
  OK: "panel.note_ok", MISMATCH: "panel.note_mismatch", VERIFIED: "panel.note_verified", NOT_VERIFIED: "panel.note_not_verified",
  POST_UNAVAILABLE: "panel.note_post_unavailable", X_UNAVAILABLE: "panel.note_x_unavailable",
  NOT_CHECKABLE: "panel.note_not_checkable", FORECAST: "panel.note_forecast", NOT_ENGLISH: "panel.note_not_english",
};

// A validator's juror note in words: "VJ2:FALSE:1" -> "False, claim wording accepted",
// "VJ2:KEPT:1" -> "Kept", "VJ2:MISMATCH:0" -> "the proposal did not match its own reading",
// "VJ2:ERR" -> "the validator reported an error". The claim-wording bit only means something
// for checks.
export function noteText(note, L) {
  const s = String(note || "").trim();
  if (!s) return "";
  if (/^VJ2:ERR\b/i.test(s)) return L("panel.note_err");
  const m = s.match(/^VJ2:([A-Za-z_]{1,24})(?::([01]))?$/);
  if (!m) return clip(s, 60);
  const word = m[1].toUpperCase();
  if (CHECK_LABELS.includes(word)) {
    const parts = [label(word)];
    if (m[2] === "1") parts.push(L("panel.note_claim_ok"));
    if (m[2] === "0") parts.push(L("panel.note_claim_bad"));
    return parts.join(", ");
  }
  if (PROMISE_LABELS.includes(word)) return label(word);
  if (NOTE_WORDS[word]) return L(NOTE_WORDS[word]);
  return clip(s, 60);
}

// "Round 1: proposal rejected → new proposer → Round 2: accepted"
export function timelineText(rounds, L) {
  return (rounds || [])
    .map((r, i) => L("panel.round", { n: i + 1, result: L(`panel.res.${roundResult(r?.result) || "undetermined"}`) }))
    .reduce((acc, part, i) => (i ? `${acc} → ${L("panel.new_proposer")} → ${part}` : part), "");
}

function seatRow(seat, n, L, showSetup) {
  const vote = voteKey(seat?.vote);
  const who = seat?.role === "proposer" ? L("panel.proposer") : L("panel.validator", { n });
  const bits = [];
  if (vote === "disagreed" && (seat.disagreed_at === "claim" || seat.disagreed_at === "verdict")) {
    bits.push(`<span class="why">${esc(L(`panel.at_${seat.disagreed_at}`))}</span>`);
  }
  const note = noteText(seat?.note, L);
  if (note) {
    bits.push(`<span class="note">${esc(L("panel.note", { note }))} <small>(${esc(L("panel.note_tag"))})</small></span>`);
  }
  if (showSetup && seat?.setup) bits.push(`<span class="setup">${esc(L("panel.setup", { setup: seat.setup }))}</span>`);
  return `<li class="seat vote-${vote}"><span class="who">${esc(who)}</span><span class="vote">${esc(L(`vote.${vote}`))}</span>${bits.length ? `<span class="extra">${bits.join("")}</span>` : ""}</li>`;
}

export function renderPanel(item, ctx) {
  const { L, config } = ctx;
  const jury = item?.jury && typeof item.jury === "object" ? item.jury : null;
  const open = item?.kind === "p" && item?.status === "OPEN";
  // The transaction whose votes are shown: a promise's latest settle, else the creating one. The
  // Worker's explorer_url is the creating transaction, or the contract when that is not known
  // yet, so it is only a fallback, and only when it is a transaction link.
  // archived: the item's contract is no longer part of the network (GenLayer redeployed its test
  // network), so the GenLayer explorer does not know its transactions. The Worker then sends the
  // one link that still shows something, the contract's address on the chain explorer.
  const archived = item?.archived === true;
  const txHash = item?.kind === "p" ? item?.settle_tx_hash || item?.tx_hash : item?.tx_hash;
  const fallback = /\/tx\/0x[0-9a-f]{64}$/i.test(String(item?.explorer_url || "")) ? item.explorer_url : "";
  const txUrl = archived ? "" : txHash && config?.explorer ? `${config.explorer}/tx/${txHash}` : fallback;
  const links = [];
  if (txUrl) links.push(`<a href="${safeUrl(txUrl)}" target="_blank" rel="noopener">${esc(L("view_tx"))}</a>`);
  if (archived && /\/address\/0x[0-9a-f]{40}$/i.test(String(item?.explorer_url || ""))) {
    links.push(`<a href="${safeUrl(item.explorer_url)}" target="_blank" rel="noopener">${esc(L("panel.contract"))}</a>`);
  }
  // A promise lives on the promises contract where the product is two contracts.
  const contract = (item?.kind === "p" && config?.contracts?.promises) || config?.contract;
  if (!archived && contract && config?.explorer && sameGen(item, config)) {
    links.push(`<a href="${safeUrl(`${config.explorer}/address/${contract}`)}" target="_blank" rel="noopener">${esc(L("panel.contract"))}</a>`);
  }
  const linksHtml = links.length ? `<p class="panel-links">${links.join(" · ")}</p>` : "";

  if (!jury) {
    const line = open ? L("will_check") : L("checked_by");
    return `<section class="jury" aria-labelledby="jury-h"><h2 class="k" id="jury-h">${esc(L("panel.title"))}</h2><p class="vote-line">${esc(line)}</p><p class="hint">${esc(L("panel.models"))}</p>${linksHtml}</section>`;
  }

  const rounds = Array.isArray(jury.rounds) ? jury.rounds : [];
  const final = rounds.length ? rounds[rounds.length - 1] : null;
  const seats = Array.isArray(final?.seats) ? final.seats : [];
  const showSetup = !!config?.show_model_setup;
  const rows = seatRows(seats, L, showSetup);
  const anyIdle = seats.some((s) => voteKey(s?.vote) === "not_needed");
  const timeline = rounds.length > 1 ? `<p class="timeline">${esc(timelineText(rounds, L))}</p>` : "";
  // Re-votes stay visible: the seats of each earlier round, folded away.
  const earlier = rounds
    .slice(0, -1)
    .map((r, i) => {
      const list = seatRows(Array.isArray(r?.seats) ? r.seats : [], L, showSetup);
      return list ? `<details class="round"><summary>${esc(L("panel.earlier", { n: i + 1 }))}</summary><ol class="seats">${list}</ol></details>` : "";
    })
    .join("");

  return `<section class="jury" aria-labelledby="jury-h">
  <h2 class="k" id="jury-h">${esc(L("panel.title"))}</h2>
  <p class="vote-line">${esc(voteLine(jury))}</p>
  ${timeline}
  ${rows ? `<h3 class="k2">${esc(L("panel.final_round"))}</h3><ol class="seats">${rows}</ol>` : ""}
  ${earlier}
  ${anyIdle ? `<p class="hint">${esc(L("panel.not_needed"))}</p>` : ""}
  <p class="hint">${esc(L("panel.models"))}</p>
  ${linksHtml}
</section>`;
}

function seatRows(seats, L, showSetup) {
  let n = 0;
  return seats.map((s) => seatRow(s, s?.role === "proposer" ? 0 : ++n, L, showSetup)).join("");
}
