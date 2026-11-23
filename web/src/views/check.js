// A check's result page (/v/<id>): the quoted claim first, then the label, then the summary
// under "What the evidence shows" (BN-07 (4)), the reasoning with its sources, the panel, the
// share buttons, a second panel, a live read from GenLayer and the Report link.

import { esc, clip, safeUrl, hostOf, xPostUrl, noEmDash, markCut } from "../html.js";
import { label, unlabel } from "../copy.js";
import { api } from "../api.js";
import { readLive } from "../chain.js";
import { renderPanel } from "./panel.js";
import { renderShare, mountShare } from "./share-ui.js";
import { renderReport, mountReport } from "./report.js";
import { submitWrite } from "../submit.js";
import { statusChip, chipNote, tallyHtml, disclaimerLine, recheckOption, sameGen, resolveItem, remember, removedHtml, missingHtml } from "./common.js";

// A bracket group that holds only evidence ids: [N1], [N1, N2, W3], [N1; W2], [N1 and N2], [n1].
const CITE_GROUP = /\[([^[\]]{1,80})\]/g;
const ONLY_IDS = /^\s*[NWU]\d{1,2}(?:\s*(?:,|;|and|&amp;)?\s*[NWU]\d{1,2})*\s*$/i;
const CITE_ID = /[NWU]\d{1,2}/gi;

// Evidence ids in the reasoning become links to the matching source. The contract stores every id
// the reasoning cites (grouped or lowercase too), so every known id in a group gets its own link.
export function linkCites(text, ids) {
  return esc(text).replace(CITE_GROUP, (m, inner) => {
    if (!ONLY_IDS.test(inner)) return m;
    const found = inner.match(CITE_ID) || [];
    if (found.length === 1) {
      const id = found[0].toUpperCase();
      return ids.has(id) ? `<a class="cite" href="#src-${id}">[${id}]</a>` : m;
    }
    return `[${inner.replace(CITE_ID, (raw) => {
      const id = raw.toUpperCase();
      return ids.has(id) ? `<a class="cite" href="#src-${id}">${id}</a>` : raw;
    })}]`;
  });
}

function sourcesHtml(item, L) {
  const sources = Array.isArray(item.sources) ? item.sources.filter((s) => s && s.url) : [];
  if (!sources.length) {
    return Number(item.evidence_count) === 0 ? `<section><h2 class="k">${esc(L("check.sources"))}</h2><p class="hint">${esc(L("check.no_evidence"))}</p></section>` : "";
  }
  const rows = sources
    .map((s) => {
      const id = /^[NWU]\d{1,2}$/.test(String(s.id || "")) ? s.id : "";
      const title = noEmDash(s.title) || hostOf(s.url) || s.url;
      const outlet = s.outlet || hostOf(s.url);
      return `<li${id ? ` id="src-${id}"` : ""}>${id ? `<span class="sid">${esc(id)}</span> ` : ""}<a href="${safeUrl(s.url)}" target="_blank" rel="noopener nofollow ugc">${esc(clip(title, 140))}</a>${outlet ? ` <span class="outlet">${esc(outlet)}</span>` : ""}</li>`;
    })
    .join("");
  return `<section><h2 class="k">${esc(L("check.sources"))}</h2><ol class="src">${rows}</ol></section>`;
}

function postHtml(item, L) {
  if (!/^\d+$/.test(String(item.post_id || ""))) return "";
  const flags = item.flags || {};
  const notes = [flags.has_media ? L("check.media") : "", flags.truncated ? L("check.truncated") : ""].filter(Boolean);
  return `<section class="post">
  <h2 class="k">${esc(L("check.post"))}</h2>
  ${notes.map((n) => `<p class="hint">${esc(n)}</p>`).join("")}
  <div class="embed" data-embed></div>
  <p class="inline-actions"><button type="button" class="btn ghost small" data-act="embed">${esc(L("check.show_post"))}</button>
  <a class="btn ghost small" href="${safeUrl(item.post_url || xPostUrl(item.post_id))}" target="_blank" rel="noopener">${esc(L("check.open_x"))}</a></p>
</section>`;
}

function relatedHtml(item, L) {
  const bits = [];
  const n = Number(item.requests) || 1;
  if (n > 1) bits.push(`<p class="hint">${esc(L.plural("found.people", n))}</p>`);
  if (Number(item.prev_id) > 0) bits.push(`<p><a href="/v/${esc(item.prev_id)}">${esc(L("second.earlier", { id: item.prev_id }))}</a></p>`);
  bits.push(`<p data-newer hidden></p>`);
  return `<div class="related">${bits.join("")}</div>`;
}

export function secondPanelHtml(item, ctx) {
  const { L } = ctx;
  if (!sameGen(item, ctx.config)) return "";
  const opt = recheckOption(item, ctx.now ?? Date.now());
  if (opt.mode === "wait") return `<p class="hint">${esc(L("second.wait", { m: opt.minutes }))}</p>`;
  const key = opt.mode === "fresh" ? "found.fresh" : "second.ask";
  return `<div class="second">
  <button type="button" class="btn ghost" data-act="second" data-mode="${opt.mode}" data-write>${esc(L(key))}</button>
  <p class="hint">${esc(L("second.note"))}</p>
  <p class="err" role="alert" data-second-err></p>
</div>`;
}

export function liveHtml(item, ctx) {
  // Only where the browser can read the contract itself (a Studio network, see chain.js readLive).
  if (!sameGen(item, ctx.config) || !ctx.config.contract || ctx.config.studio === false) return "";
  return `<p class="live"><button type="button" class="linkbtn" data-act="live">${esc(ctx.L("live.button"))}</button> <span class="hint" role="status" data-live></span></p>`;
}

export function renderCheck(item, ctx) {
  const { L } = ctx;
  const v = String(item.verdict || "UNVERIFIABLE");
  // A summary the contract cut at a word ends in an ellipsis, not as if the sentence were finished.
  const summary = markCut(unlabel(item.summary));
  const ids = new Set((item.sources || []).map((s) => s?.id).filter(Boolean));
  const conf = ["high", "medium", "low"].includes(item.confidence)
    ? `<span class="chip">${esc(L("check.confidence", { c: L(`conf.${item.confidence}`) }))}</span>`
    : "";
  return `<article class="result v-${esc(v)}">
  <header class="band">
    <p class="kicker">${esc(L("kicker"))}</p>
    <span class="stamp band-stamp" aria-hidden="true">${esc(label(v))}</span>
    <p class="claim">“${esc(item.claim)}”</p>
    <h1 class="label" tabindex="-1"><span class="vh">${esc(L("check.answer"))} </span>${esc(label(v))}</h1>
    ${tallyHtml(item.jury)}
    <p class="chips">${statusChip(item, L)}${conf}</p>
    ${chipNote(item, L)}
  </header>
  <div class="body">
    ${summary ? `<section><h2 class="k">${esc(L("check.evidence"))}</h2><p class="summary">${esc(summary)}</p></section>` : ""}
    ${item.reasoning ? `<section><h2 class="k">${esc(L("check.reasoning"))}</h2><p>${linkCites(item.reasoning, ids)}</p></section>` : ""}
    ${sourcesHtml(item, L)}
    ${postHtml(item, L)}
    ${renderPanel(item, ctx)}
    ${relatedHtml(item, L)}
  </div>
  <footer class="meta">
    <p>${esc(disclaimerLine(item, L))}</p>
    <p>${esc(L("check.number", { id: item.id }))} · ${esc(L("not_advice"))}</p>
  </footer>
</article>
${renderShare(item, ctx)}
<section class="more" aria-labelledby="more-h">
  <h2 class="section" id="more-h">${esc(L("check.more"))}</h2>
  ${secondPanelHtml(item, ctx)}
  <div class="more-links">
    ${liveHtml(item, ctx)}
    ${renderReport("v", item.id, ctx)}
    <p class="back"><a href="/">${esc(L("act.home"))}</a></p>
  </div>
</section>`;
}

// Compare the page with a fresh read of the contract.
export function liveDiff(item, live, kind) {
  const fields = kind === "p" ? ["status", "text", "deadline", "proof_url"] : ["verdict", "claim", "summary"];
  return fields.filter((f) => live && f in live && String(live[f] ?? "") !== String(item[f] ?? ""));
}

export function mountLive(el, item, kind, ctx) {
  const btn = el.querySelector("[data-act=live]");
  const out = el.querySelector("[data-live]");
  if (!btn || !out) return;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    out.textContent = ctx.L("live.reading");
    try {
      const live = await readLive(ctx.config, kind, item.id);
      if (!ctx.alive()) return;
      if (!live) throw new Error("no live read on this network");
      const diff = liveDiff(item, live, kind);
      out.textContent = diff.length ? ctx.L("live.mismatch", { fields: diff.join(", ") }) : ctx.L("live.match");
    } catch {
      if (ctx.alive()) out.textContent = ctx.L("live.failed");
    } finally {
      btn.disabled = false;
    }
  });
}

let widgets = null;
function loadXWidgets() {
  if (!widgets) {
    widgets = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://platform.twitter.com/widgets.js";
      s.async = true;
      s.charset = "utf-8";
      s.onload = () => resolve(window.twttr);
      s.onerror = () => {
        widgets = null;
        reject(new Error("widgets"));
      };
      document.head.appendChild(s);
    });
  }
  return widgets;
}

// X's official embed, only after a click (no third-party request before that).
function mountEmbed(el, item) {
  const btn = el.querySelector("[data-act=embed]");
  const box = el.querySelector("[data-embed]");
  if (!btn || !box) return;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    box.innerHTML = `<blockquote class="twitter-tweet" data-dnt="true" data-lang="en"><a href="${safeUrl(`https://twitter.com/i/status/${item.post_id}`)}"></a></blockquote>`;
    try {
      const tw = await loadXWidgets();
      await tw?.widgets?.load(box);
      btn.hidden = true;
    } catch {
      btn.disabled = false;
    }
  });
}

function mountSecond(el, item, ctx) {
  const btn = el.querySelector("[data-act=second]");
  if (!btn) return;
  const err = el.querySelector("[data-second-err]");
  btn.addEventListener("click", () => {
    if (ctx.blocked()) {
      err.textContent = ctx.L("home.blocked");
      return;
    }
    const isPost = /^\d+$/.test(String(item.post_id || ""));
    const subject = isPost ? xPostUrl(item.post_id) : item.claim;
    const second = btn.dataset.mode === "second";
    submitWrite(
      { fn: isPost ? "check_post" : "check_claim", args: [subject, [], second], preview: isPost ? subject : item.claim, back: `/v/${item.id}` },
      ctx,
      {
        onBusy: (b) => (btn.disabled = b),
        onError: (d) => (err.textContent = `${d.title}. ${d.body}`),
      }
    );
  });
}

// A newer check of the same post or claim links back to this one (BN-11 (5)).
async function findNewer(el, item, ctx) {
  const isPost = /^\d+$/.test(String(item.post_id || ""));
  const r = await api.find(isPost ? { post: item.post_id } : { claim: item.claim });
  if (!ctx.alive()) return;
  const newest = r.ok ? r.data?.item : null;
  const box = el.querySelector("[data-newer]");
  if (box && newest && Number(newest.id) > Number(item.id)) {
    box.innerHTML = `<a href="/v/${esc(newest.id)}">${esc(ctx.L("second.newer", { id: newest.id }))}</a>`;
    box.hidden = false;
  }
}

// While ACCEPTED, look again now and then so the chip turns Final.
function refreshWhileProvisional(el, item, kind, ctx) {
  if (item.provisional === false) return;
  let tries = 0;
  const t = setInterval(async () => {
    if (!ctx.alive() || ++tries > 5) return clearInterval(t);
    if (document.hidden) return;
    const r = await api.item(kind, item.id);
    if (!ctx.alive()) return clearInterval(t);
    if (r.ok && r.data && r.data.provisional === false) {
      clearInterval(t);
      remember({ ...item, ...r.data, kind });
      const chip = el.querySelector("[data-chip]");
      if (chip) chip.outerHTML = statusChip({ provisional: false }, ctx.L);
      el.querySelector("[data-chip-note]")?.remove();
    }
  }, 60000);
  ctx.onLeave(() => clearInterval(t));
}

export function mountCheck(el, item, ctx) {
  mountShare(el, item, ctx);
  mountReport(el, "v", item.id, ctx);
  mountEmbed(el, item);
  mountSecond(el, item, ctx);
  mountLive(el, item, "v", ctx);
  findNewer(el, item, ctx);
  refreshWhileProvisional(el, item, "v", ctx);
}

// The answers that are not an item: removed (410), not found (404) or still unavailable.
// Returns true when one of them was shown.
export function showNonItem(el, kind, id, res, ctx) {
  const { L } = ctx;
  if (res.removed) {
    el.innerHTML = removedHtml(kind, id, res.removed, L);
    ctx.setTitle(L(kind === "p" ? "promise.number" : "check.number", { id }));
    return true;
  }
  if (res.notFound) {
    el.innerHTML = missingHtml(kind, id, L);
    ctx.setTitle(L("nf.title"));
    return true;
  }
  if (!res.item) {
    el.innerHTML = `<p class="empty" role="status">${esc(L("item.unavailable_final"))}</p>`;
    return true;
  }
  return false;
}

export async function showCheck(el, route, ctx) {
  const id = route.id;
  const res = await resolveItem("v", id, ctx, el);
  if (!ctx.alive() || showNonItem(el, "v", id, res, ctx)) return;
  const item = res.item;
  el.innerHTML = renderCheck(item, ctx);
  ctx.setTitle(`${label(item.verdict)}: ${clip(item.claim, 70)}`);
  ctx.applyBlocked(el);
  mountCheck(el, item, ctx);
}
