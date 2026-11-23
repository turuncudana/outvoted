// Home: "Check a claim". The form, an instant answer when the post or claim was checked before,
// "Your checks" with live status, and the latest checks.

import { esc, clip, xStatusId, xPostUrl, hasXPostLink } from "../html.js";
import { EXAMPLES, label } from "../copy.js";
import { api } from "../api.js";
import { rpc, prefetchWriter } from "../chain.js";
import { listPending, updatePending, addMyPromise, draft, hint } from "../store.js";
import { isDone, isSuccess, SUCCESS_STATUSES } from "../tx.js";
import { statusAnswer } from "../../shared/status.js";
import { errorFromTx } from "../errors.js";
import { feedItem, loadingHtml, emptyHtml, recheckOption, moreHtml, moreFailed } from "./common.js";
import { submitWrite } from "../submit.js";
import { linkError, cleanLinks, MAX_LINK } from "./promises.js";
import { ingestOutcome, apiRpc } from "./tx.js";

// The contract keeps the first 400 characters of a typed claim and refuses under 12.
export const MAX_CLAIM = 400;
export const MIN_CLAIM = 12;

// What the home form sends for what was typed: {fn, subject, postId, text, sources}, or the first
// problem as {error, vars} (a copy key). The rules are the contract's and the relay's, so a request
// the form lets through is not refused for its shape after the wait:
//   a link to an X post alone is checked as that post;
//   a post link with other words around it is refused here (as a typed claim the contract would
//   drop the link and check only the words left over);
//   any other lone link is not a claim; a typed claim has 12 to 400 characters;
//   source links are https, at most 2000 characters long and never X (linkError).
export function checkAsk({ text: rawText, sources: rawSources } = {}) {
  const text = String(rawText || "").trim();
  const sources = cleanLinks(rawSources);
  const postId = xStatusId(text);
  if (!postId) {
    if (hasXPostLink(text)) return { error: "home.err_post_only" };
    if (/^(https?:\/\/|www\.)\S+$/i.test(text)) return { error: "home.err_link" };
    if ([...text].length < MIN_CLAIM) return { error: "home.err_short" };
    if (text.length > MAX_CLAIM) return { error: "home.err_long", vars: { n: MAX_CLAIM } };
  }
  const badLink = linkError(sources);
  if (badLink) return { error: badLink };
  return { fn: postId ? "check_post" : "check_claim", subject: postId ? xPostUrl(postId) : text, postId, text, sources };
}

// Decoration beside the headline on a wide screen (hidden from assistive technology, and not
// shown on a phone): three of the answers, drawn as stamps.
const HERO_STAMPS = ["TRUE", "FALSE", "MISLEADING"];

export function renderHome(ctx, { text = "", sources = [], pasteHint = false } = {}) {
  const { L } = ctx;
  const open = sources.length > 0;
  const described = pasteHint ? "q-paste q-hint" : "q-hint";
  const inputs = [0, 1, 2]
    .map(
      (i) => `<label class="vh" for="src${i + 1}">${esc(L("home.source_label", { n: i + 1 }))}</label>
      <input id="src${i + 1}" type="url" inputmode="url" maxlength="${MAX_LINK}" placeholder="https://" aria-describedby="src-hint" autocomplete="off" spellcheck="false" value="${esc(sources[i] || "")}" data-src>`
    )
    .join("");
  const examples = EXAMPLES.map((e) => `<button type="button" class="chip" data-ex="${esc(e)}">${esc(clip(e, 56))}</button>`).join("");
  return `<section class="hero">
  <h1 tabindex="-1">${esc(L("mode"))}</h1>
  <p class="lead">${esc(L("home.lead"))}</p>
  <p class="counter" data-counter hidden></p>
  <div class="hero-stamps" aria-hidden="true">${HERO_STAMPS.map((v) => `<span class="stamp v-${v}">${esc(label(v))}</span>`).join("")}</div>
</section>
<form class="ask panel" id="ask" novalidate>
  <label class="vh" for="q">${esc(L("home.input_label"))}</label>
  <textarea id="q" name="q" rows="3" maxlength="${MAX_CLAIM}" placeholder="${esc(L("home.placeholder"))}" aria-describedby="${described}" enterkeyhint="go" autocomplete="off">${esc(text)}</textarea>
  ${pasteHint ? `<p class="hint strong" id="q-paste">${esc(L("home.paste_hint"))}</p>` : ""}
  <p class="hint" id="q-hint">${esc(L("home.input_hint"))}</p>
  <p class="hint also" id="q-social">${esc(L("home.social_hint"))}</p>
  <div class="sources" id="srcbox"${open ? "" : " hidden"}>
    <p class="hint" id="src-hint">${esc(L("home.sources_hint"))}</p>
    ${inputs}
  </div>
  <div class="row">
    <button type="button" class="linkbtn" id="addsrc" aria-expanded="${open}" aria-controls="srcbox">${esc(open ? L("home.hide_sources") : L("home.add_sources"))}</button>
    <button class="btn" id="go" type="submit" data-write>${esc(L("cta"))}</button>
  </div>
  <p class="err" id="err" role="alert"></p>
</form>
<div id="found"></div>
<div class="examples" role="group" aria-label="${esc(L("home.examples"))}">${examples}</div>
<section class="mine" data-mine hidden aria-labelledby="mine-h">
  <h2 class="section" id="mine-h">${esc(L("home.yours"))}</h2>
  <ul class="mine-list" data-mine-list></ul>
</section>
<section aria-labelledby="latest-h">
  <h2 class="section" id="latest-h">${esc(L("home.latest"))}</h2>
  <div class="feed" data-feed>${loadingHtml(L)}</div>
  <div class="more-row" data-more></div>
</section>`;
}

export function renderFound(item, ctx, now = Date.now()) {
  const { L } = ctx;
  const opt = recheckOption(item, now);
  const n = Math.max(1, Number(item.requests) || 1);
  const again =
    opt.mode === "wait"
      ? ""
      : `<button type="button" class="btn ghost" data-act="again" data-mode="${opt.mode}" data-write>${esc(L(opt.mode === "fresh" ? "found.fresh" : "second.ask"))}</button>`;
  const note = opt.mode === "wait" ? L("second.wait", { m: opt.minutes }) : L("second.note");
  return `<section class="found panel" aria-labelledby="found-h">
  <h2 id="found-h" tabindex="-1">${esc(L("found.title"))}</h2>
  <p class="hint">${esc(L.plural("found.people", n))}</p>
  <div class="feed">${feedItem(item, L)}</div>
  <div class="actions">
    <a class="btn" href="/v/${esc(item.id)}">${esc(L("found.open"))}</a>
    ${again}
    <button type="button" class="linkbtn" data-act="dismiss">${esc(L("found.edit"))}</button>
  </div>
  <p class="hint">${esc(note)}</p>
  <p class="err" role="alert" data-found-err></p>
</section>`;
}

const METHODS = ["check_post", "check_claim", "make_promise", "settle_promise", "verify_handle"];

// node: on a node network a timeout status is a passing state (web/shared/status.js), so it reads
// "running"; the request is marked failed only when refreshPending() says the network gave it up.
const LIVE_STATE = (status, node) => {
  if (!status) return "waiting";
  if (status === "PENDING") return "waiting";
  if (SUCCESS_STATUSES.includes(status)) return "ready";
  if (isDone(status, { node })) return "failed";
  return "running";
};

export function renderMine(entries, live, L, { node = false } = {}) {
  return entries
    .map((e) => {
      const state = e.done ? "ready" : e.failed ? "failed" : LIVE_STATE(live[e.hash], node);
      const href = e.done && e.kind && e.id ? `/${e.kind}/${e.id}` : `/t/${e.hash}`;
      const what = METHODS.includes(e.fn) ? L(`mine.${e.fn}`) : "";
      const text = e.preview ? ` · ${clip(e.preview, 70)}` : "";
      return `<li><a href="${esc(href)}"><span class="what">${esc(what)}</span><span class="pv">${esc(text)}</span></a> <span class="state state-${state}">${esc(L(`mine.${state}`))}</span></li>`;
    })
    .join("");
}

function setBusy(button, text) {
  if (!button) return;
  if (text) {
    button.dataset.label ||= button.textContent;
    button.textContent = text;
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
  } else {
    if (button.dataset.label) button.textContent = button.dataset.label;
    button.disabled = false;
    button.removeAttribute("aria-busy");
  }
}

async function loadCounter(el, ctx) {
  const r = await api.stats();
  if (!ctx.alive() || !r.ok || !r.data) return;
  if (r.data.writes_paused === true || r.data.writes_paused === "true") ctx.setBlocked("paused");
  const n = Number(r.data.checks);
  const box = el.querySelector("[data-counter]");
  if (box && Number.isFinite(n) && n > 0) {
    box.textContent = ctx.L.plural("home.counter", n);
    box.hidden = false;
  }
}

// Rows of "Latest checks" per page: the first page and every "load more".
export const FEED_PAGE = 20;

async function loadFeed(el, ctx, before) {
  const { L } = ctx;
  const feed = el.querySelector("[data-feed]");
  const more = el.querySelector("[data-more]");
  const r = await api.feed("v", { before, limit: FEED_PAGE });
  if (!ctx.alive() || !feed) return;
  if (!r.ok || !Array.isArray(r.data?.items)) {
    // The first page says so in the list; a later page gets its button back, with a line under it.
    if (!before) feed.innerHTML = emptyHtml(L("home.feed_error"));
    else moreFailed(more, before, L);
    return;
  }
  const html = r.data.items.map((it) => feedItem({ ...it, kind: "v" }, L)).join("");
  if (before) feed.insertAdjacentHTML("beforeend", html);
  else feed.innerHTML = html || emptyHtml(L("home.feed_empty"));
  more.innerHTML = moreHtml(r.data.next, L);
}

// One look at a request sent from this browser. A finished one goes to /api/ingest, as the wait
// screen would have done had it stayed open (the tab may be closed while the panel works): the
// Worker mirrors it and records how it ended (web/worker/mirror.js ingest()), and its answer says
// whether anything was recorded. A contract error (post_unavailable, a forecast...) also ends
// ACCEPTED, so without that answer the transaction decides. Returns the status to show, or "" to
// look again next round.
// node: the request runs on a node network, where a timeout status is not the end unless the
// network has left it untouched for the backstop (the Worker's stalled_ms).
export async function refreshPending(entry, { rpc: call, rpcUrl, ingest = api.ingest, node = false }) {
  const { status: s, stalledMs } = statusAnswer(await call(rpcUrl, "gen_getTransactionStatus", [entry.hash]));
  if (!isDone(s, { node, stalledMs })) return s;
  const out = await ingestOutcome(entry.hash, () => true, { ingest, tries: 1, wait: async () => {} });
  if (out.ref) {
    updatePending(entry.hash, { done: true, failed: false, kind: out.ref.kind, id: out.ref.id, status: s });
    if (entry.fn === "make_promise") addMyPromise(out.ref.id);
    return s;
  }
  let code = out.error?.code || "";
  // A timeout that ended the wait on a node network (the backstop) is not a final failure.
  if (!code && node && isTimeoutStatus(s)) code = "stalled";
  if (!code && !SUCCESS_STATUSES.includes(s)) code = errorFromTx(null, s).code;
  if (!code) {
    const tx = await call(rpcUrl, "eth_getTransactionByHash", [entry.hash]);
    if (!tx) return "";
    if (!isSuccess(tx)) code = errorFromTx(tx, s).code;
  }
  if (code) updatePending(entry.hash, { failed: true, code, status: s });
  return s;
}

// "Your checks": requests sent from this browser, with their status polled every 6 s.
function watchMine(el, ctx) {
  const box = el.querySelector("[data-mine]");
  const list = el.querySelector("[data-mine-list]");
  const entries = listPending().slice(0, 5);
  if (!box || !entries.length) return;
  const live = {};
  const node = ctx.config.studio === false;
  const draw = () => {
    list.innerHTML = renderMine(listPending().slice(0, 5), live, ctx.L, { node });
  };
  box.hidden = false;
  draw();
  // On a node network a request this browser marked "timed out" or "not finished" gets one more
  // look per visit: an earlier version of the site took a passing status for the end, a backstop
  // failure is not final, and the network may have accepted the request since.
  const looked = new Set();
  const again = (e) => node && e.failed && (e.code === "timeout" || e.code === "stalled") && !looked.has(e.hash);
  const open = () => listPending().slice(0, 5).filter((e) => !e.done && (!e.failed || again(e)) && !isDone(live[e.hash], { node }));
  let busy = false;
  const poll = async () => {
    if (busy || !ctx.alive()) return;
    busy = true;
    try {
      for (const e of open().slice(0, 3)) {
        try {
          // A Studio network is asked directly; elsewhere the Worker answers (GET /api/tx).
          const s = await refreshPending(e, { rpc: node ? apiRpc() : rpc, rpcUrl: ctx.config.rpc, node });
          if (e.failed) looked.add(e.hash);
          if (s) live[e.hash] = s;
        } catch {
          /* try again next round */
        }
      }
      if (ctx.alive()) draw();
    } finally {
      busy = false;
    }
  };
  if (open().length) {
    poll();
    const t = setInterval(() => (open().length ? poll() : clearInterval(t)), 6000);
    ctx.onLeave(() => clearInterval(t));
  }
}

export async function showHome(el, route, ctx) {
  const { L } = ctx;
  const d = draft.get();
  const pasteHint = hint.take() === "paste_text";
  const isCheck = d?.fn === "check_post" || d?.fn === "check_claim";
  const refill = !pasteHint && isCheck && d.form && (!d.hash || d.edit) ? d.form : null;
  if (d?.edit) draft.update({ edit: false });
  el.innerHTML = renderHome(ctx, { text: refill?.text || "", sources: refill?.sources || [], pasteHint });
  ctx.setTitle(L("title.home"));
  ctx.applyBlocked(el);

  const form = el.querySelector("#ask");
  const q = el.querySelector("#q");
  const err = el.querySelector("#err");
  const go = el.querySelector("#go");
  const found = el.querySelector("#found");
  const srcbox = el.querySelector("#srcbox");
  const addsrc = el.querySelector("#addsrc");

  q.addEventListener(
    "focus",
    () => {
      prefetchWriter(ctx.config);
      ctx.checkNetwork();
    },
    { once: true }
  );
  q.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    if (e.shiftKey && !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event("submit", { cancelable: true }));
  });
  addsrc.addEventListener("click", () => {
    const show = srcbox.hidden;
    srcbox.hidden = !show;
    addsrc.setAttribute("aria-expanded", String(show));
    addsrc.textContent = show ? L("home.hide_sources") : L("home.add_sources");
    if (show) srcbox.querySelector("input")?.focus();
  });
  el.querySelectorAll("[data-ex]").forEach((b) =>
    b.addEventListener("click", () => {
      q.value = b.dataset.ex;
      q.focus();
    })
  );

  const send = (job, errBox = err, button = go) =>
    submitWrite(job, ctx, {
      onBusy: (busy) => setBusy(button, busy ? L("home.sending") : null),
      onError: (dsc) => {
        errBox.textContent = `${dsc.title}. ${dsc.body}`;
      },
    });

  // Enter submits through requestSubmit(), which a disabled button does not stop: while one
  // request is being looked up or sent, a second Enter must not send it again.
  let inFlight = false;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (inFlight) return;
    err.textContent = "";
    found.innerHTML = "";
    if (ctx.blocked()) {
      err.textContent = L("home.blocked");
      return;
    }
    inFlight = true;
    try {
      await ask();
    } finally {
      inFlight = false;
    }
  });

  async function ask() {
    const asked = checkAsk({ text: q.value, sources: [...el.querySelectorAll("[data-src]")].map((i) => i.value) });
    if (asked.error) return void (err.textContent = L(asked.error, asked.vars));
    const { fn, subject, postId, text, sources } = asked;
    const job = { fn, args: [subject, sources, false], preview: postId ? subject : text, back: "/", form: { text, sources } };

    if (!sources.length) {
      setBusy(go, L("home.looking"));
      const r = await api.find(postId ? { post: postId } : { claim: text });
      if (!ctx.alive()) return;
      setBusy(go, null);
      const item = r.ok ? r.data?.item : null;
      if (item && item.id) {
        found.innerHTML = renderFound({ ...item, kind: "v" }, ctx);
        ctx.applyBlocked(found);
        found.querySelector("#found-h")?.focus();
        found.querySelector("[data-act=dismiss]")?.addEventListener("click", () => {
          found.innerHTML = "";
          q.focus();
        });
        const again = found.querySelector("[data-act=again]");
        again?.addEventListener("click", () => {
          const second = again.dataset.mode === "second";
          send({ ...job, args: [subject, [], second] }, found.querySelector("[data-found-err]"), again);
        });
        return;
      }
    }
    await send(job);
  }

  el.querySelector("[data-more]")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-next]");
    if (!b) return;
    b.disabled = true;
    loadFeed(el, ctx, b.dataset.next);
  });

  loadCounter(el, ctx);
  loadFeed(el, ctx);
  watchMine(el, ctx);
}
