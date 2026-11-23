// /promises: make a public promise (with templates that suggest third-party proof, BN-17 (5))
// and the latest promises.

import { esc, isXLink, normalizeLink } from "../html.js";
import { TEMPLATES } from "../copy.js";
import { api } from "../api.js";
import { prefetchWriter } from "../chain.js";
import { draft } from "../store.js";
import { feedItem, loadingHtml, emptyHtml, moreHtml, moreFailed } from "./common.js";
import { submitWrite } from "../submit.js";

const MIN_TEXT = 12;
// make_promise keeps the first 280 characters of the text (contracts/outvoted.py).
export const MAX_PROMISE = 280;
// The Worker's relay takes links of at most 2000 characters and a proof link of at most 500
// (web/worker/relay.js validateArgs); the forms refuse longer ones with a sentence of their own.
export const MAX_LINK = 2000;
export const MAX_PROOF_LINK = 500;
// A deadline is at most 2 years away (the contract's MAX_DEADLINE_DAYS is 731; the form stops a
// day earlier, so a browser clock that is a little off does not get a date refused).
export const MAX_DEADLINE_DAYS = 730;
const LINK = /^https:\/\/[^\s/]+\.[^\s]+/;
const chars = (s) => [...s].length; // the contract and the relay count characters (code points)

export function isoDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

// The last day a deadline may name, and whether a YYYY-MM-DD text is a day of the calendar.
export const lastDay = (now = Date.now()) => isoDay(now + MAX_DEADLINE_DAYS * 864e5);
const realDay = (day) => {
  const d = new Date(`${day}T00:00:00.000Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === day;
};

export function normalizeHandle(h) {
  const s = String(h || "").trim().replace(/^@+/, "").replace(/^https?:\/\/(www\.)?(x|twitter)\.com\//i, "").split(/[/?#]/)[0];
  return s;
}

const squash = (s) => String(s || "").replace(/\s+/g, " ").trim();

// What make_promise receives. The form starts with "I promise to…", so a promise typed as
// "ship ..." is stored as "I will ship ...".
export function promiseText(raw) {
  const t = squash(raw);
  if (t && !/^i\b/i.test(t)) return `I will ${t}`;
  return t;
}

// The form's values as make_promise arguments, or the first problem as {error, vars} (a copy
// key). The added "I will " counts towards the contract's 280 characters, so a long promise
// is refused here instead of losing its end on the chain.
// The links of a form as they are sent: trimmed, with a lowercase scheme, empty fields left out.
export const cleanLinks = (urls) => (urls || []).map(normalizeLink).filter(Boolean);

// What is wrong with a list of extra links (sources of a check, extra proof of a promise): the key
// of the message to show, or "". The contract applies the first and third rule (_https_list) and
// the Worker's relay the length (validateArgs); send the links as cleanLinks() returns them.
export function linkError(urls) {
  const list = cleanLinks(urls);
  if (list.some((u) => !LINK.test(u))) return "home.err_source";
  if (list.some((u) => chars(u) > MAX_LINK)) return "home.err_source_long";
  if (list.some(isXLink)) return "home.err_x_link";
  return "";
}

export function checkPromise({ raw, proofUrl, deadline, handle: rawHandle }, now = Date.now()) {
  const text = String(raw || "").trim();
  const proof = normalizeLink(proofUrl);
  const handle = normalizeHandle(rawHandle);
  if (text.length < MIN_TEXT) return { error: "pf.err_text" };
  const promise = promiseText(text);
  const added = chars(promise) - chars(squash(text));
  if (chars(promise) > MAX_PROMISE) return { error: "home.err_long", vars: { n: MAX_PROMISE - added } };
  if (!LINK.test(proof)) return { error: "pf.err_proof" };
  if (chars(proof) > MAX_PROOF_LINK) return { error: "pf.err_proof_long", vars: { n: MAX_PROOF_LINK } };
  if (isXLink(proof)) return { error: "home.err_x_link" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(deadline || "")) || !realDay(deadline) || deadline < isoDay(now)) return { error: "pf.err_deadline" };
  if (deadline > lastDay(now)) return { error: "pf.err_deadline_far" };
  if (handle && !/^[A-Za-z0-9_]{1,15}$/.test(handle)) return { error: "pf.err_handle" };
  return { args: [handle.toLowerCase(), promise, proof, deadline] };
}

export function renderPromises(ctx, values = {}, now = Date.now()) {
  const { L } = ctx;
  const today = isoDay(now);
  const deadline = values.deadline || isoDay(now + 30 * 864e5);
  const templates = TEMPLATES.map((t) => `<button type="button" class="chip" data-tpl="${t.id}">${esc(L(`tpl.${t.id}`))}</button>`).join("");
  return `<section class="hero">
  <h1 tabindex="-1">${esc(L("nav.promises"))}</h1>
  <p class="lead">${esc(L("promises.lead"))}</p>
</section>
<form class="panel form" id="pf" novalidate>
  <div class="templates" role="group" aria-labelledby="tpl-h">
    <span class="hint" id="tpl-h">${esc(L("pf.templates"))}</span>
    ${templates}
  </div>
  <label for="ptext">${esc(L("pf.text"))}</label>
  <textarea id="ptext" rows="2" maxlength="280" placeholder="${esc(L("pf.text_placeholder"))}" aria-describedby="ptext-hint" required>${esc(values.text || "")}</textarea>
  <p class="hint" id="ptext-hint">${esc(L("pf.text_hint"))}</p>
  <label for="pproof">${esc(L("pf.proof"))}</label>
  <input id="pproof" type="url" inputmode="url" maxlength="${MAX_PROOF_LINK}" placeholder="https://github.com/you/project/releases" aria-describedby="pproof-hint pproof-tpl" autocomplete="off" spellcheck="false" required value="${esc(values.proof || "")}">
  <p class="hint" id="pproof-hint">${esc(L("pf.proof_hint"))}</p>
  <p class="hint" id="pproof-tpl" data-tpl-proof hidden></p>
  <div class="grid2">
    <div class="field">
      <label for="pdate">${esc(L("pf.deadline"))}</label>
      <input id="pdate" type="date" min="${today}" max="${lastDay(now)}" value="${esc(deadline)}" aria-describedby="pdate-hint" required>
      <p class="hint" id="pdate-hint">${esc(L("pf.deadline_hint"))} ${esc(L("pf.deadline_limit"))}</p>
    </div>
    <div class="field">
      <label for="phandle">${esc(L("pf.handle"))}</label>
      <input id="phandle" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="@you" aria-describedby="phandle-hint" value="${esc(values.handle || "")}">
      <p class="hint" id="phandle-hint">${esc(L("pf.handle_hint"))}</p>
    </div>
  </div>
  <p class="hint">${esc(L("pf.rules"))}</p>
  <p class="hint">${esc(L("pf.identity"))}</p>
  <div class="row"><span></span><button class="btn" type="submit" data-write>${esc(L("pf.submit"))}</button></div>
  <p class="err" id="pf-err" role="alert"></p>
</form>
<section aria-labelledby="recent-h">
  <h2 class="section" id="recent-h">${esc(L("promises.recent"))}</h2>
  <div class="feed" data-feed>${loadingHtml(L)}</div>
  <div class="more-row" data-more></div>
</section>`;
}

async function loadFeed(el, ctx, before) {
  const { L } = ctx;
  const feed = el.querySelector("[data-feed]");
  const more = el.querySelector("[data-more]");
  const r = await api.feed("p", { before, limit: 10 });
  if (!ctx.alive() || !feed) return;
  if (!r.ok || !Array.isArray(r.data?.items)) {
    // The first page says so in the list; a later page gets its button back, with a line under it.
    if (!before) feed.innerHTML = emptyHtml(L("promises.feed_error"));
    else moreFailed(more, before, L);
    return;
  }
  const html = r.data.items.map((it) => feedItem({ ...it, kind: "p" }, L)).join("");
  if (before) feed.insertAdjacentHTML("beforeend", html);
  else feed.innerHTML = html || emptyHtml(L("promises.empty"));
  more.innerHTML = moreHtml(r.data.next, L);
}

export async function showPromises(el, route, ctx) {
  const { L } = ctx;
  const d = draft.get();
  const refill = d?.fn === "make_promise" && d.form && (!d.hash || d.edit) ? d.form : {};
  if (d?.edit) draft.update({ edit: false });
  el.innerHTML = renderPromises(ctx, refill);
  ctx.setTitle(L("nav.promises"));
  ctx.applyBlocked(el);

  const form = el.querySelector("#pf");
  const err = el.querySelector("#pf-err");
  const text = el.querySelector("#ptext");
  const proof = el.querySelector("#pproof");
  const proofNote = el.querySelector("[data-tpl-proof]");
  text.addEventListener(
    "focus",
    () => {
      prefetchWriter(ctx.config);
      ctx.checkNetwork();
    },
    { once: true }
  );
  el.querySelectorAll("[data-tpl]").forEach((b) =>
    b.addEventListener("click", () => {
      const t = TEMPLATES.find((x) => x.id === b.dataset.tpl);
      text.value = L(`tpl.${t.id}.text`);
      proof.placeholder = t.proof;
      proofNote.textContent = `${L("tpl.proof_label", { proof: L(`tpl.${t.id}.proof`) })} ${L("promises.weaker")}`;
      proofNote.hidden = false;
      text.focus();
    })
  );

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    err.textContent = "";
    if (ctx.blocked()) {
      err.textContent = L("home.blocked");
      return;
    }
    const raw = text.value.trim();
    const proofUrl = normalizeLink(proof.value);
    const deadline = el.querySelector("#pdate").value;
    const handle = normalizeHandle(el.querySelector("#phandle").value);
    const checked = checkPromise({ raw, proofUrl, deadline, handle });
    if (checked.error) return void (err.textContent = L(checked.error, checked.vars));
    const button = form.querySelector("button[type=submit]");
    submitWrite(
      {
        fn: "make_promise",
        args: checked.args,
        // Through the relay the browser key signs a maker proof, so the promise is this browser's.
        sign: true,
        preview: checked.args[1],
        back: "/promises",
        form: { text: raw, proof: proofUrl, deadline, handle },
      },
      ctx,
      { onBusy: (b) => (button.disabled = b), onError: (dsc) => (err.textContent = `${dsc.title}. ${dsc.body}`) }
    );
  });

  el.querySelector("[data-more]")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-next]");
    if (!b) return;
    b.disabled = true;
    loadFeed(el, ctx, b.dataset.next);
  });
  loadFeed(el, ctx);
}
