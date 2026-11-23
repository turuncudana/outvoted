// How it works: a diagram of one check (docs/design-refresh.md section 7), then a real transaction (BN-05 (6)): settle tx 0x217cc90d…, where the
// validators rejected the first proposal and a new proposer's answer was accepted.

import { esc, safeUrl } from "../html.js";
import { voteLine } from "../copy.js";
import { timelineText } from "./panel.js";

export const EXAMPLE_TX = "0x217cc90d1bfcb30149158b33ac8930e16250faeae08eb108674cfb7618b3fd5d";
// The explorer of the network that transaction is on (GenLayer's hosted Studio network). The
// example is a fixed, recorded transaction, so its link does not follow the live contract's
// network: another network's explorer has never seen this hash.
export const EXAMPLE_EXPLORER = "https://explorer-studio.genlayer.com";

// The votes of that transaction, round by round, as web/worker/jury.js reads them from
// web/test/fixtures/settle.raw.json (test/views.test.mjs checks they still match). The proposer's
// own re-check counts as a vote.
export const EXAMPLE_ROUNDS = [
  { result: "rejected", votes: ["disagreed", "disagreed", "disagreed", "not_needed", "not_needed"] },
  { result: "accepted", votes: ["agreed", "agreed", "agreed", "not_needed", "disagreed"] },
];
export const EXAMPLE_JURY = { agreed: 3, disagreed: 1, not_needed: 1, voted: 4, rounds_count: 2 };

const ORDER = ["agreed", "disagreed", "not_needed", "timed_out", "error"];

// "Agreed 3 · Disagreed 1 · Not needed 1"
export function voteCounts(votes, L) {
  return ORDER.map((v) => [v, votes.filter((x) => x === v).length])
    .filter(([, n]) => n > 0)
    .map(([v, n]) => `${L(`vote.${v}`)} ${n}`)
    .join(" · ");
}

// The seat marks of one round, in recorded order: the same three shapes as the tally and the panel.
const PIP = { agreed: "pip-yes", disagreed: "pip-no" };
const pips = (votes) => `<span class="pips" aria-hidden="true">${votes.map((v) => `<i class="${PIP[v] || "pip-idle"}"></i>`).join("")}</span>`;

// The drawing, twice: a wide one (from 1000px) and a tall one (phones). Only one is displayed, so a
// screen reader meets one; each is an image whose name and description are its own <title> and
// <desc>. Inline SVG styled by the stylesheet (.d-*): no script, no image file, no data: URL.
// Coordinates are from the design mock and final. The four marker ids are unique on the page.
function diagram(L) {
  const t = (k) => esc(L(k));
  const alt = (p) => `<title id="${p}-t">${t("how.d.title")}</title><desc id="${p}-d">${t("how.d.desc")}</desc>`;
  const head = (id, cls) => `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" orient="auto-start-reverse"><path class="${cls}" d="M0 0 10 5 0 10z"/></marker>`;
  const wideCap = (n, x) => `<text class="d-num" x="${x}" y="222">0${n}</text><text class="d-title" x="${x}" y="248">${t(`how.d${n}.t`)}</text><text class="d-desc" x="${x}" y="272">${t(`how.d${n}.a`)}</text><text class="d-desc" x="${x}" y="292">${t(`how.d${n}.b`)}</text>`;
  const tallCap = (n, y) => `<text class="d-num" x="106" y="${y}">0${n}</text><text class="d-title" x="106" y="${y + 22}">${t(`how.d${n}.t`)}</text><text class="d-desc" x="106" y="${y + 44}">${t(`how.d${n}.a`)}</text><text class="d-desc" x="106" y="${y + 63}">${t(`how.d${n}.b`)}</text>`;
  const wide = `<svg class="wide" viewBox="0 0 1120 320" role="img" aria-labelledby="fw-t fw-d">
      ${alt("fw")}
      <defs>${head("ah", "d-head")}${head("ahl", "d-head-loop")}</defs>
      <path class="d-loop" d="M705 114 C705 46 415 46 415 110" marker-end="url(#ahl)"/>
      <text class="d-looplabel" x="560" y="40" text-anchor="middle">${t("how.d.loop")}</text>
      <path class="d-line" d="M163 150H377" marker-end="url(#ah)"/>
      <path class="d-line" d="M453 150H653" marker-end="url(#ah)"/>
      <path class="d-line" d="M757 150H957" marker-end="url(#ah)"/>
      <circle class="d-node" cx="125" cy="150" r="34"/>
      <path class="d-glyph" d="M110 140h30M110 150h30M110 160h18"/>
      <circle class="d-node" cx="415" cy="150" r="34"/>
      <circle class="d-glyph" cx="411" cy="146" r="10"/><path class="d-glyph" d="M419 154l9 9"/>
      <rect class="d-node" x="657" y="116" width="96" height="68" rx="34"/>
      <circle class="d-yes" cx="677" cy="150" r="5.5"/><circle class="d-yes" cx="691" cy="150" r="5.5"/><circle class="d-yes" cx="705" cy="150" r="5.5"/><circle class="d-no" cx="719" cy="150" r="4.5"/><circle class="d-skip" cx="733" cy="150" r="4.5"/>
      <circle class="d-yes" cx="995" cy="150" r="34"/>
      <path class="d-check" d="M981 151l10 10 18-21"/>
      <g text-anchor="middle">${wideCap(1, 125)}${wideCap(2, 415)}${wideCap(3, 705)}${wideCap(4, 995)}</g>
    </svg>`;
  const tall = `<svg class="tall" viewBox="0 0 360 590" role="img" aria-labelledby="ft-t ft-d">
      ${alt("ft")}
      <defs>${head("av", "d-head")}${head("avl", "d-head-loop")}</defs>
      <path class="d-line" d="M60 78V168" marker-end="url(#av)"/>
      <path class="d-line" d="M60 228V338" marker-end="url(#av)"/>
      <path class="d-line" d="M60 398V488" marker-end="url(#av)"/>
      <path class="d-loop" d="M33 370C2 370 2 200 30 200" marker-end="url(#avl)"/>
      <text class="d-looplabel" x="106" y="284">${t("how.d.loop.a")}</text>
      <text class="d-looplabel" x="106" y="302">${t("how.d.loop.b")}</text>
      <circle class="d-node" cx="60" cy="50" r="27"/><path class="d-glyph" d="M48 42h24M48 50h24M48 58h14"/>
      <circle class="d-node" cx="60" cy="200" r="27"/><circle class="d-glyph" cx="57" cy="197" r="8"/><path class="d-glyph" d="M63.5 203.5l7 7"/>
      <circle class="d-node" cx="60" cy="370" r="27"/>
      <circle class="d-yes" cx="43" cy="370" r="3.6"/><circle class="d-yes" cx="51.5" cy="370" r="3.6"/><circle class="d-yes" cx="60" cy="370" r="3.6"/><circle class="d-no" cx="68.5" cy="370" r="2.8"/><circle class="d-skip" cx="77" cy="370" r="2.8"/>
      <circle class="d-yes" cx="60" cy="520" r="27"/><path class="d-check" d="M49 521l8 8 14-17"/>
      ${tallCap(1, 34)}${tallCap(2, 184)}${tallCap(3, 354)}${tallCap(4, 504)}
    </svg>`;
  const mark = (cls) => `<span class="pips" aria-hidden="true"><i class="${cls}"></i></span>`;
  return `<figure class="flow">
    ${wide}
    ${tall}
    <figcaption class="legend">
      <span>${mark("pip-yes")}${t("vote.agreed")}</span>
      <span>${mark("pip-no")}${t("vote.disagreed")}</span>
      <span>${mark("pip-idle")}${t("how.legend.not_needed")}</span>
      <span>${t("how.legend.none")}</span>
    </figcaption>
  </figure>`;
}

export function renderHow(ctx) {
  const { L, config } = ctx;
  const txUrl = `${EXAMPLE_EXPLORER}/tx/${EXAMPLE_TX}`;
  const rounds = EXAMPLE_ROUNDS.map(
    (r, i) => `<li><span class="round-name">${esc(L("panel.round", { n: i + 1, result: L(`panel.res.${r.result}`) }))}</span>${pips(r.votes)}<span class="round-votes">${esc(L("how.s3.votes"))}: ${esc(voteCounts(r.votes, L))}</span></li>`
  ).join("");
  const example = `<section class="example" aria-labelledby="ex-h">
    <h2 id="ex-h">${esc(L("how.s3.t"))}</h2>
    <div class="ex-cols">
      <div>
        <p>${esc(L("how.s3.short"))}</p>
        <p class="timeline">${esc(timelineText(EXAMPLE_ROUNDS, L))}</p>
        <p class="vote-line">${esc(voteLine(EXAMPLE_JURY))}</p>
      </div>
      <div>
        <ol class="rounds-list">${rounds}</ol>
        <p><a href="${safeUrl(txUrl)}" target="_blank" rel="noopener">${esc(L("how.s3.link"))}</a> <code class="hash">${esc(EXAMPLE_TX.slice(0, 10))}…${esc(EXAMPLE_TX.slice(-4))}</code></p>
      </div>
    </div>
  </section>`;
  // Free, and no token: the two existing texts, which differ where the site pays a network fee
  // for the visitor (config.fees); the relay sentence follows only there.
  const free = config.fees
    ? `<p>${esc(L("how.s6.b.fees"))}</p><p>${esc(L("how.s6.relay"))}</p>`
    : `<p>${esc(L("how.s6.b"))}</p>`;
  const contract = config.contract
    ? `<a href="${safeUrl(`${config.explorer}/address/${config.contract}`)}" target="_blank" rel="noopener">${esc(L("how.contract"))}</a>`
    : "";
  return `<div class="how">
  <h1 tabindex="-1">${esc(L("nav.how"))}</h1>
  <p class="lead">${esc(L("how.lead"))}</p>
  ${diagram(L)}
  ${example}
  <div class="facts3">
    <section><h2>${esc(L("how.s4.t"))}</h2><p>${esc(L("how.s4.short"))}</p><p><a href="/removed">${esc(L("removed.see_log"))}</a></p></section>
    <section><h2>${esc(L("how.s5.t"))}</h2><p>${esc(L("how.s5.short"))}</p></section>
    <section><h2>${esc(L("how.s6.t"))}</h2>${free}</section>
  </div>
  <p class="how-links">${contract}<a href="/stats">${esc(L("foot.stats"))}</a></p>
</div>`;
}

export function showHow(el, route, ctx) {
  el.innerHTML = renderHow(ctx);
  ctx.setTitle(ctx.L("nav.how"));
}
