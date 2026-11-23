// A promise page (/p/<id>). The handle shows only once verified (BN-17 (2)); the maker's
// browser gets the verify code, a prefilled X post and an "I posted it" field (BN-17 (3)), and
// before the deadline only the maker sees "I did it: check now" (BN-17 (4)).

import { esc, clip, safeUrl, shortAddr, xStatusId, xPostUrl } from "../html.js";
import { label, promiseReasoning, fmtDate, fmtTime, countdown, deadlinePassed, verifyCode } from "../copy.js";
import { verifyPostUrl } from "../share.js";
import { browserAddress, prefetchWriter } from "../chain.js";
import { myAddress, myPromises, hasBrowserKey, flash } from "../store.js";
import { renderPanel } from "./panel.js";
import { renderShare, mountShare } from "./share-ui.js";
import { renderReport, mountReport } from "./report.js";
import { liveHtml, mountLive, showNonItem } from "./check.js";
import { submitWrite } from "../submit.js";
import { linkError, cleanLinks, MAX_LINK } from "./promises.js";
import { statusChip, chipNote, tallyHtml, disclaimerLine, resolveItem } from "./common.js";

const HOUR = 3600e3;

// The contract's wait between two checks asked by anyone but the maker (settle_promise): one hour
// once the deadline has passed, 24 hours before it (SETTLE_COOLDOWN, SETTLE_COOLDOWN_OPEN).
export const cooldownMs = (passed) => (passed ? HOUR : 24 * HOUR);

// Milliseconds a visitor who is not the maker still has to wait, or 0.
export function cooldownLeft(p, { passed, now = Date.now() }) {
  const lastTry = Date.parse(p?.last_try_at || "");
  if (!Number.isFinite(lastTry)) return 0;
  return Math.max(0, lastTry + cooldownMs(passed) - now);
}

export function isMakerOf(p, { address = "", mine = [] } = {}) {
  const maker = String(p?.maker || "").toLowerCase();
  return (!!address && !!maker && address.toLowerCase() === maker) || mine.includes(Number(p?.id));
}

function verifyBox(p, ctx) {
  const { L, config } = ctx;
  const code = p.verify_code || verifyCode(p);
  const intent = verifyPostUrl(p, code, { origin: config.site_origin });
  return `<section class="verify panel" aria-labelledby="verify-h">
  <h2 id="verify-h">${esc(L("verify.title"))}</h2>
  <p>${esc(L("verify.body", { handle: p.handle }))}</p>
  <p class="code-line"><span class="k">${esc(L("verify.code"))}</span> <code>${esc(code)}</code></p>
  <p><a class="btn" href="${esc(intent)}" target="_blank" rel="noopener" data-share="xp">${esc(L("verify.post"))}</a></p>
  <form data-verify novalidate>
    <label for="vurl">${esc(L("verify.posted"))}</label>
    <div class="inline">
      <input id="vurl" type="url" inputmode="url" enterkeyhint="go" autocomplete="off" spellcheck="false" placeholder="https://x.com/${esc(p.handle)}/status/…">
      <button class="btn ghost" type="submit" data-write>${esc(L("verify.submit"))}</button>
    </div>
    <p class="err" role="alert" data-verify-err></p>
  </form>
</section>`;
}

function settleHtml(p, ctx, { maker, passed, now }) {
  const { L } = ctx;
  if (!passed && !maker) return `<p class="hint">${esc(L("promise.maker_only"))}</p>`;
  const left = maker ? 0 : cooldownLeft(p, { passed, now });
  // Reached only after the deadline (before it, the lines above already answered a visitor).
  if (left > 0) return `<p class="hint">${esc(L("promise.cooldown", { time: fmtTime(now + left) }))}</p>`;
  const extra = [1, 2]
    .map(
      (n) => `<label class="vh" for="extra${n}">${esc(L("promise.extra_label", { n }))}</label>
      <input id="extra${n}" type="url" inputmode="url" maxlength="${MAX_LINK}" placeholder="https://" autocomplete="off" spellcheck="false" data-extra>`
    )
    .join("");
  const button = maker && !passed ? L("promise.settle_maker") : L("promise.settle_all");
  return `<section class="settle" aria-labelledby="settle-h">
  <h2 class="k" id="settle-h">${esc(L("promise.settle_title"))}</h2>
  <form data-settle novalidate>
    <details class="extra"><summary>${esc(L("promise.extra"))}</summary>${extra}</details>
    <div class="row"><button class="btn" type="submit" data-write>${esc(button)}</button></div>
    <p class="hint">${esc(passed ? L("promise.settle_hint_after") : L("promise.settle_hint_before"))}</p>
    <p class="err" role="alert" data-settle-err></p>
  </form>
</section>`;
}

function flashHtml(note, L) {
  if (!note) return "";
  if (note.verified) return `<p class="flash" role="status">${esc(L("promise.verified_now"))}</p>`;
  const r = String(note.result || "").toUpperCase();
  if (["KEPT", "BROKEN", "UNCLEAR", "NOT_YET"].includes(r)) return `<p class="flash" role="status">${esc(L(`promise.result.${r}`))}</p>`;
  return "";
}

export function renderPromise(p, ctx, { maker = false, note = null, now = Date.now() } = {}) {
  const { L } = ctx;
  const status = String(p.status || "OPEN");
  const open = status === "OPEN";
  const passed = deadlinePassed(p.deadline, now);
  const verified = !!(p.handle_verified && p.handle);
  const by = verified ? L("promise.by", { handle: p.handle }) : L("promise.unverified", { addr: shortAddr(p.maker) });
  const badge = verified ? ` <span class="chip chip-final">✓ ${esc(L("promise.verified"))}</span>` : "";
  const chips = open ? `<span class="chip">${esc(countdown(p.deadline, now))}</span>` : statusChip(p, L);
  let lastTry = "";
  if (open && (p.last_result === "NOT_YET" || p.last_result === "UNCLEAR")) {
    const key = p.last_result === "NOT_YET" ? "promise.last_not_yet" : "promise.last_unclear";
    lastTry = `<p class="hint">${esc(L(key, { date: fmtDate(p.last_try_at) }))}</p>`;
  }
  const evidence = Array.isArray(p.evidence_urls) ? p.evidence_urls.filter(Boolean) : [];
  // Once validators have looked at it, the page shows their (AI generated) reasoning, so it
  // carries the disclaimer like every result page (BN-05 (4)).
  const meta = open && !p.reasoning
    ? [L("promise.made", { date: fmtDate(p.created_at) }), L("built_on")].join(" · ")
    : disclaimerLine(p, L);
  return `<article class="result p-${esc(status)}">
  <header class="band">
    <p class="kicker">${esc(L("promise_kicker"))}</p>
    <span class="stamp band-stamp" aria-hidden="true">${esc(label(status))}</span>
    <p class="by">${esc(by)}${badge}</p>
    <p class="claim">“${esc(p.text)}”</p>
    <h1 class="label" tabindex="-1">${esc(label(status))}</h1>
    ${open ? "" : tallyHtml(p.jury)}
    <p class="chips">${chips}</p>
    ${open ? "" : chipNote(p, L)}
  </header>
  <div class="body">
    ${flashHtml(note, L)}
    ${maker && p.handle && !verified ? verifyBox(p, ctx) : ""}
    ${maker && !p.handle ? `<p class="hint">${esc(L("verify.no_handle"))}</p>` : ""}
    <section><h2 class="k">${esc(L(open ? "promise.proof" : "promise.proof_done"))}</h2><p><a href="${safeUrl(p.proof_url)}" target="_blank" rel="noopener nofollow ugc">${esc(clip(p.proof_url, 90))}</a></p></section>
    <section><h2 class="k">${esc(L("promise.deadline"))}</h2><p>${esc(L("promise.deadline_val", { date: fmtDate(p.deadline) }))} · ${esc(countdown(p.deadline, now))}</p></section>
    ${lastTry}
    ${p.reasoning ? `<section><h2 class="k">${esc(L("promise.found"))}</h2><p>${esc(promiseReasoning(p.reasoning))}</p></section>` : ""}
    ${evidence.length ? `<section><h2 class="k">${esc(L("promise.evidence"))}</h2><ul class="src">${evidence.map((u) => `<li><a href="${safeUrl(u)}" target="_blank" rel="noopener nofollow ugc">${esc(clip(u, 90))}</a></li>`).join("")}</ul></section>` : ""}
    ${renderPanel(p, ctx)}
    ${open ? settleHtml(p, ctx, { maker, passed, now }) : ""}
  </div>
  <footer class="meta">
    <p>${esc(meta)}</p>
    <p>${esc(L("promise.number", { id: p.id }))}${open ? ` · ${esc(L("will_check"))}` : ""}</p>
  </footer>
</article>
${renderShare(p, ctx)}
<section class="more">
  <div class="more-links">
    ${liveHtml(p, ctx)}
    ${renderReport("p", p.id, ctx)}
    <p class="back"><a href="/promises">${esc(L("promise.all"))}</a></p>
  </div>
</section>`;
}

function mountVerify(el, p, ctx) {
  const form = el.querySelector("[data-verify]");
  if (!form) return;
  const err = form.querySelector("[data-verify-err]");
  const button = form.querySelector("button[type=submit]");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (ctx.blocked()) {
      err.textContent = ctx.L("home.blocked");
      return;
    }
    const id = xStatusId(form.querySelector("#vurl").value);
    if (!id) {
      err.textContent = ctx.L("verify.err_link");
      return;
    }
    submitWrite(
      { fn: "verify_handle", args: [Number(p.id), xPostUrl(id)], preview: p.text, back: `/p/${p.id}` },
      ctx,
      { onBusy: (b) => (button.disabled = b), onError: (d) => (err.textContent = `${d.title}. ${d.body}`) }
    );
  });
}

// maker: this browser made the promise. Through the relay its key then signs a maker proof, which
// lets the maker add links before the deadline and skip the wait between checks.
function mountSettle(el, p, ctx, maker = false) {
  const form = el.querySelector("[data-settle]");
  if (!form) return;
  const err = form.querySelector("[data-settle-err]");
  const button = form.querySelector("button[type=submit]");
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (ctx.blocked()) {
      err.textContent = ctx.L("home.blocked");
      return;
    }
    const extra = cleanLinks([...form.querySelectorAll("[data-extra]")].map((i) => i.value));
    const badLink = linkError(extra);
    if (badLink) {
      err.textContent = ctx.L(badLink);
      return;
    }
    submitWrite(
      { fn: "settle_promise", args: [Number(p.id), extra], preview: p.text, back: `/p/${p.id}`, sign: !!maker },
      ctx,
      { onBusy: (b) => (button.disabled = b), onError: (d) => (err.textContent = `${d.title}. ${d.body}`) }
    );
  });
}

function draw(el, p, ctx, state) {
  el.innerHTML = renderPromise(p, ctx, state);
  ctx.applyBlocked(el);
  mountShare(el, p, ctx);
  mountReport(el, "p", p.id, ctx);
  mountLive(el, p, "p", ctx);
  mountVerify(el, p, ctx);
  mountSettle(el, p, ctx, state?.maker);
  // The SDK is only needed to write: fetch it (and check the network) once someone starts.
  el.querySelectorAll("[data-verify], [data-settle]").forEach((f) =>
    f.addEventListener(
      "focusin",
      () => {
        prefetchWriter(ctx.config);
        ctx.checkNetwork();
      },
      { once: true }
    )
  );
}

// Right after this browser's own transaction succeeded, show what it did even if the mirror has
// not caught up yet (BN-02 (5)): KEPT and BROKEN from settle_promise are final, and a successful
// verify_handle has set handle_verified.
export function withResult(p, note) {
  if (!p) return p;
  const r = String(note?.result || "").toUpperCase();
  if (p.status === "OPEN" && (r === "KEPT" || r === "BROKEN")) return { ...p, status: r, provisional: true };
  if (note?.verified && p.handle && !p.handle_verified) return { ...p, handle_verified: true };
  return p;
}

export async function showPromise(el, route, ctx) {
  const id = route.id;
  const res = await resolveItem("p", id, ctx, el);
  if (!ctx.alive() || showNonItem(el, "p", id, res, ctx)) return;
  const note = flash.take(`p${id}`);
  const p = withResult(res.item, note);
  const state = { maker: isMakerOf(p, { address: myAddress(), mine: myPromises() }), note, now: Date.now() };
  draw(el, p, ctx, state);
  const verified = !!(p.handle_verified && p.handle);
  ctx.setTitle(`${verified ? `@${p.handle}: ` : ""}${clip(p.text, 70)}`);

  // An older browser key without a saved address: derive it (this loads the SDK) only when the
  // answer changes what the page shows.
  const needs = p.status === "OPEN" && !state.maker && !myAddress() && hasBrowserKey() && (!deadlinePassed(p.deadline) || (p.handle && !verified));
  if (needs) {
    const addr = await browserAddress({ derive: true });
    if (ctx.alive() && isMakerOf(p, { address: addr })) draw(el, p, ctx, { ...state, maker: true, note: null });
  }
}
