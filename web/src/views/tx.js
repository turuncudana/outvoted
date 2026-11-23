// /t/<hash>: the wait screen (BN-14) and, when nothing was recorded, the failure screens
// (BN-02 (3)). The link keeps working after the tab is closed: the Worker redirects it to the
// item once it is mirrored, and until then this page picks the transaction up again.

import { esc } from "../html.js";
import { watchTx, stageOf, STAGES, SLOW_AFTER_MS, NOT_FOUND_LIMIT } from "../wait.js";
import { rpc } from "../chain.js";
import { api } from "../api.js";
import { isSuccess, isDone, noMajority, returnedValue, callOf, itemRefFromTx, createdMs, SUCCESS_STATUSES } from "../tx.js";
import { AppError, errorFromTx, errorFromIngest, describe, stalledError } from "../errors.js";
import { getPending, updatePending, draft, flash, hint, addMyPromise } from "../store.js";
import { resubmit, draftIsFor } from "../submit.js";
import { markStale, configSettled, loadingHtml } from "./common.js";
import { isFailedStatus, isTimeoutStatus } from "../../shared/status.js";

const METHODS = ["check_post", "check_claim", "make_promise", "settle_promise", "verify_handle"];
const titleKey = (fn) => `wait.title.${METHODS.includes(fn) ? fn : "other"}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Where "Edit and try again" goes: the form the request came from. Checks are edited on the home
// page and promises on /promises; a settle's extra proof links and a handle check's post link are
// on the promise page itself.
export function editPath(job) {
  const fn = job?.fn;
  if (fn === "check_post" || fn === "check_claim") return "/";
  if (fn === "make_promise") return "/promises";
  return job?.back || "/";
}

// POST /api/ingest {hash} until the Worker can tell: {ref: {kind, id}} once the item is mirrored,
// {error} when nothing was recorded (422) or the transaction went to another contract (403), and
// {} when the API cannot tell (no Worker, 400, still busy after a while). 202 (Studio still
// settling), 404 (not listed yet), 503 and dropped connections are retried, within about 90 s.
export async function ingestOutcome(hash, alive = () => true, { ingest = api.ingest, wait = sleep, tries = 8, budgetMs = 90000 } = {}) {
  const until = Date.now() + budgetMs;
  for (let i = 0; i < tries && alive() && Date.now() < until; i++) {
    const r = await ingest(hash);
    const d = r?.data;
    if (r?.ok && d && (d.kind === "v" || d.kind === "p") && Number(d.id) > 0) return { ref: { kind: d.kind, id: Number(d.id) } };
    if (r?.status === 422) return { error: errorFromIngest(d) };
    if (r?.status === 403) return { error: new AppError("not_ours") };
    if (r?.status === 202 || r?.status === 404) await wait(3000);
    else if (r?.status === 503 || r?.status === 0) await wait(Math.min(10, Math.max(2, r.retryAfter || 5)) * 1000);
    else return {};
  }
  return {};
}

// On a network that is not a Studio the browser never talks to the RPC: the status comes from the
// Worker (GET /api/tx) and there is no transaction object to fetch. This is watchTx's `rpc` for
// such a network: gen_getTransactionStatus answers the status name, a 404 becomes the "not found"
// error watchTx waits through, and eth_getTransactionByHash answers null. While the status is a
// timeout the Worker also says how long the network has left the transaction untouched: then the
// answer is {status, stalled_ms} (web/shared/status.js statusAnswer reads both shapes).
export function apiRpc(fetchTx = api.tx) {
  return async (url, method, params = []) => {
    if (method !== "gen_getTransactionStatus") return null;
    const r = await fetchTx(params[0]);
    if (r?.ok && r.data?.status) {
      const stalled = Number(r.data.stalled_ms);
      if (r.data.stalled_ms !== undefined && r.data.stalled_ms !== null && Number.isFinite(stalled)) return { status: String(r.data.status), stalled_ms: stalled };
      return String(r.data.status);
    }
    if (r?.status === 404) throw new AppError("rpc", "Transaction not found", { rpcCode: -32001 });
    throw new AppError("network", `HTTP ${r?.status || 0}`, { retryable: true, httpStatus: r?.status || 0 });
  };
}

// What the wait screen says once the status is final, while /api/ingest is asked: a copy key, or
// "" to leave the line alone. Without a transaction object (a node network) ACCEPTED or FINALIZED
// says only that the network has finished: a refused request and one no proposer delivered end
// there too. So no acceptance is claimed until the Worker has answered.
export function finishKey(status, tx = null) {
  if (tx) return isSuccess(tx) ? "wait.opening" : "";
  return SUCCESS_STATUSES.includes(String(status || "").toUpperCase()) ? "wait.finished" : "";
}

// How long /api/ingest is asked for the item. On a node network the Worker has to find the new
// item's id after acceptance (a receipt there carries no return value), which can take longer.
export const ingestBudget = (config) => (config?.studio === false ? { tries: 20, budgetMs: 180000 } : {});

// What a final status leads to, once /api/ingest has answered (out, see ingestOutcome):
//   {error}                 nothing was recorded: the failure screen
//   {late: true}            the network finished, but the Worker has not said how (node networks,
//                           where there is no transaction object to read the outcome or the id
//                           from: ACCEPTED and FINALIZED are also how a refused or timed out
//                           request ends there, so the status alone is no acceptance)
//   {ref, method, flash}    open the item; flash is what the promise page shows once
// tx is null on a network without eth_getTransactionByHash: then only the Worker can name the item,
// and a settle's result is read from the item itself (no flash). node: a node network, where a
// timeout status that ended the wait (the backstop) is not a final failure.
export function outcomeOf({ status, tx = null, out = {}, fn = "", node = false }) {
  const ok = !!tx && isSuccess(tx);
  const method = callOf(tx).method || fn;
  if (out.error) return { error: out.error };
  if (!out.ref && !ok) {
    if (!tx && SUCCESS_STATUSES.includes(String(status || "").toUpperCase())) return { late: true };
    if (node && isTimeoutStatus(status)) return { error: stalledError(status) };
    return { error: errorFromTx(tx, status) };
  }
  const ref = out.ref || itemRefFromTx(tx, method);
  if (!ref) return { error: new AppError("failed") };
  let note = null;
  if (method === "settle_promise" && tx) note = { result: String(returnedValue(tx) ?? "") };
  if (method === "verify_handle") note = { verified: true };
  return { ref, method, flash: note };
}

// The line for a timeout the network has not closed. Every timeout seen on Bradbury was a proposer
// that never delivered; VALIDATORS_TIMEOUT has its own neutral sentence.
export const retryingKey = (status) => (String(status || "").toUpperCase() === "VALIDATORS_TIMEOUT" ? "wait.retrying_validators" : "wait.retrying");

export const clock = (seconds) => {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// node: the request runs on a node network (Testnet Bradbury), where a panel of validators checks it (its size varies) and
// it usually takes one to three minutes.
export function renderWait({ hash, fn, explorer, node = false }, ctx) {
  const { L } = ctx;
  const steps = STAGES.map(
    (s, i) => `<li data-step="${i}"><span class="dot" aria-hidden="true"></span><span><span class="st">${esc(L(`stage.${s}`))}</span><small>${esc(L(`stage.${s}.sub`))}</small></span></li>`
  ).join("");
  return `<section class="progress panel" aria-labelledby="wait-h">
  <h1 id="wait-h" tabindex="-1">${esc(L(titleKey(fn)))}</h1>
  <p class="hint">${esc(L(node ? "wait.lead.node" : "wait.lead"))}</p>
  <p class="live-line" role="status" aria-live="polite" data-live>${esc(L("stage.line"))}</p>
  <p class="rotated" data-rotated hidden>${esc(L("wait.rotated"))}</p>
  <p class="rotated" data-retrying hidden>${esc(L("wait.retrying"))}</p>
  <ol class="steps">${steps}</ol>
  <p class="elapsed">${esc(L("wait.elapsed"))} <span data-elapsed>0:00</span></p>
  <div class="slow" data-slow hidden>
    <p><b>${esc(L("wait.slow_title"))}</b> ${esc(L("wait.slow_body"))}</p>
    <button type="button" class="btn ghost small" data-act="keep">${esc(L("wait.keep_waiting"))}</button>
  </div>
  <p class="hint" data-note></p>
  <p class="hint">${esc(L("wait.keep"))}</p>
  <p class="tx-link"><a href="${esc(`${explorer}/tx/${hash}`)}" target="_blank" rel="noopener">${esc(L("view_tx"))}</a></p>
</section>`;
}

// Where a failure screen's Back link may go: a page of this app (an item, or the promises page),
// never anything else that ended up in this browser's storage.
const BACK_PATH = /^\/(?:promises|[vp]\/\d{1,15})$/;

export function renderFailure(d, { hash, explorer, canRetry, back: wanted }, ctx) {
  const { L } = ctx;
  const back = BACK_PATH.test(String(wanted || "")) ? wanted : "";
  const buttons = [];
  for (const a of d.actions) {
    if ((a === "retry" || a === "retry_panel") && canRetry) buttons.push(`<button type="button" data-act="retry" data-write>${esc(L(`act.${a}`))}</button>`);
    else if (a === "edit" && canRetry) buttons.push(`<button type="button" data-act="edit">${esc(L("act.edit"))}</button>`);
    else if (a === "paste_text") buttons.push(`<button type="button" data-act="paste">${esc(L("act.paste_text"))}</button>`);
    else if (a === "back" && back && back !== "/") buttons.push(`<a href="${esc(back)}">${esc(L("act.back"))}</a>`);
    else if (a === "home") buttons.push(`<a href="/">${esc(L("act.home"))}</a>`);
  }
  if (!buttons.length) buttons.push(`<a href="/">${esc(L("act.home"))}</a>`);
  const styled = buttons.map((b, i) => b.replace(/^<(a|button)/, `<$1 class="${i === 0 ? "btn" : "btn ghost"}"`));
  return `<section class="failure panel" aria-labelledby="fail-h">
  <h1 id="fail-h" tabindex="-1">${esc(d.title)}</h1>
  <p>${esc(d.body)}</p>
  <div class="actions">${styled.join("")}</div>
  <p class="err" role="alert" data-retry-err></p>
  ${hash ? `<p class="tx-link"><a href="${esc(`${explorer}/tx/${hash}`)}" target="_blank" rel="noopener">${esc(L("view_tx"))}</a></p>` : ""}
</section>`;
}

export async function showTx(el, route, ctx) {
  const { L, config } = ctx;
  const hash = route.hash;
  const entry = getPending(hash);
  let fn = entry?.fn || "";
  // The Worker serves /t/<hash> without boot JSON: wait briefly for /api/config, so the status is
  // read from the network the site writes to.
  el.innerHTML = loadingHtml(L);
  await configSettled(ctx);
  if (!ctx.alive()) return;
  const node = config.studio === false;
  el.innerHTML = renderWait({ hash, fn, explorer: config.explorer, node }, ctx);
  ctx.setTitle(L(titleKey(fn)));

  const heading = el.querySelector("#wait-h");
  const live = el.querySelector("[data-live]");
  const rotated = el.querySelector("[data-rotated]");
  const retryNote = el.querySelector("[data-retrying]");
  const elapsed = el.querySelector("[data-elapsed]");
  const slow = el.querySelector("[data-slow]");
  const note = el.querySelector("[data-note]");
  const steps = [...el.querySelectorAll(".steps li")];
  const opened = Date.now();
  let created = entry?.created || null;
  let lastMsg = "";
  let keepWaiting = false;
  let finished = false;
  let sawTimeout = false;
  let retryKey = "wait.retrying";

  slow.querySelector("[data-act=keep]").addEventListener("click", () => {
    keepWaiting = true;
    slow.hidden = true;
  });

  function paint(st) {
    for (const li of steps) {
      const i = Number(li.dataset.step);
      li.className = i < st.index ? "done" : i === st.index ? "active" : "";
      const text = i === st.index ? L(`stage.${st.key}`, st.vars) : L(`stage.${STAGES[i]}`);
      li.querySelector(".st").textContent = text;
      if (i === st.index) li.setAttribute("aria-current", "step");
      else li.removeAttribute("aria-current");
    }
    // A proposer (or, for VALIDATORS_TIMEOUT, the validators) ran out of time and the network has
    // not closed the request: say so where the stage is read out, and keep the note while a new
    // proposer works. The line promises nothing: the last timeout looks the same as a passing one.
    if (st.retrying) {
      sawTimeout = true;
      retryKey = retryingKey(st.status);
      retryNote.textContent = L(retryKey);
    } else if (st.index !== 1) sawTimeout = false;
    retryNote.hidden = !sawTimeout || st.retrying; // while it lasts, the live line says it
    const m = st.retrying ? L(retryKey) : L(`stage.${st.key}`, st.vars);
    if (m !== lastMsg) {
      live.textContent = m;
      lastMsg = m;
    }
    rotated.hidden = !st.rotated;
  }

  // The Worker records how a check ended when it ingests the transaction (check_accepted,
  // check_no_majority, check_error: web/worker/mirror.js ingest()), so this screen sends no
  // beacon of its own.
  function fail(err) {
    if (!ctx.alive()) return;
    finished = true;
    w.stop();
    // The draft counts only when it is this request (submit.js draftIsFor): "Try again" must never
    // send, and "Edit" never open, another request that happens to be the newest draft.
    const saved = draft.get();
    const dr = draftIsFor(saved, hash) ? saved : null;
    const d = describe(err, { method: fn || dr?.fn });
    if (d.detail) console.warn("[request failed]", d.code, d.detail);
    updatePending(hash, { failed: true, code: d.code });
    const canRetry = !!dr;
    const back = entry?.back || dr?.back || "/";
    el.innerHTML = renderFailure(d, { hash, explorer: config.explorer, canRetry, back }, ctx);
    ctx.applyBlocked(el);
    ctx.setTitle(d.title);
    el.querySelector("#fail-h")?.focus();
    const errBox = el.querySelector("[data-retry-err]");
    el.querySelector("[data-act=retry]")?.addEventListener("click", (e) => {
      const btn = e.currentTarget;
      resubmit(ctx, { onBusy: (b) => (btn.disabled = b), onError: (x) => (errBox.textContent = `${x.title}. ${x.body}`) }, hash);
    });
    el.querySelector("[data-act=edit]")?.addEventListener("click", () => {
      if (!draftIsFor(draft.get(), hash)) return;
      draft.update({ edit: true, hash: null, retryOf: hash });
      ctx.navigate(editPath(dr?.fn ? dr : { fn, back }));
    });
    el.querySelector("[data-act=paste]")?.addEventListener("click", () => {
      hint.set("paste_text");
      ctx.navigate("/");
    });
  }

  // A final status: the Worker mirrors the transaction (and records how it ended) and answers with
  // the item, or with why nothing was recorded. Without the API, the transaction itself decides.
  async function finish(status, tx) {
    if (finished || !ctx.alive()) return;
    finished = true;
    const line = finishKey(status, tx);
    if (line) live.textContent = L(line);
    const out = await ingestOutcome(hash, ctx.alive, ingestBudget(config));
    if (!ctx.alive()) return;
    const end = outcomeOf({ status, tx, out, fn, node });
    if (end.error) return fail(end.error);
    if (end.late) {
      // The network finished, but the Worker has not answered. Say only that and keep the link.
      live.textContent = L("wait.late");
      return;
    }
    const { ref, method } = end;
    if (end.flash) flash.set(`p${ref.id}`, end.flash);
    if (method === "make_promise") addMyPromise(ref.id);
    updatePending(hash, { done: true, kind: ref.kind, id: ref.id, status });
    if (draft.get()?.hash === hash) draft.clear();
    markStale(ref.kind, ref.id);
    ctx.navigate(`/${ref.kind}/${ref.id}`, { replace: true });
  }

  const w = watchTx(hash, {
    rpcUrl: config.rpc,
    // A Studio network is asked directly; elsewhere the Worker answers (and there is no queue).
    rpc: node ? apiRpc() : rpc,
    node,
    queue: node
      ? undefined
      : async (h) => {
          const r = await api.queue(h);
          return r.ok ? r.data : null;
        },
    isHidden: () => document.hidden,
    onTick: () => {
      const start = created || opened;
      elapsed.textContent = clock((Date.now() - start) / 1000);
      if (!keepWaiting && !finished && Date.now() - start > SLOW_AFTER_MS) slow.hidden = false;
    },
    onUpdate: ({ status, tx, queue, notFound, retrying }) => {
      if (!ctx.alive() || finished) return;
      if (tx) {
        created ||= createdMs(tx);
        if (!fn) {
          fn = callOf(tx).method;
          if (fn) {
            heading.textContent = L(titleKey(fn));
            ctx.setTitle(L(titleKey(fn)));
          }
        }
      }
      if (notFound) {
        note.textContent = notFound > NOT_FOUND_LIMIT ? L("wait.lost") : L("wait.not_found");
        if (notFound > NOT_FOUND_LIMIT * 3) w.stop();
        return;
      }
      note.textContent = "";
      // A final status that recorded nothing is not painted as a stage: the failure screen follows.
      // A timeout the network is still working on (retrying) is a stage, not an end.
      if (!retrying && (isFailedStatus(status) || (isDone(status) && tx && noMajority(tx)))) return;
      // On a node network a finished status is not painted either ("Accepted" ticked): only the
      // Worker knows whether anything was accepted (see finish).
      if (node && !tx && (SUCCESS_STATUSES.includes(status) || /^APPEAL_/.test(status))) return;
      paint(stageOf({ status, tx, queue, retrying }));
    },
    onDone: ({ status, tx }) => finish(status, tx),
    onError: () => {
      if (ctx.alive() && !finished) note.textContent = L("wait.trouble");
    },
  });
  ctx.onLeave(() => w.stop());
}
