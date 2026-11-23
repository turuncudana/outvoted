// /removed: the public removals log (BN-10 (5)), and the 404 view (BN-18 (5)).

import { esc } from "../html.js";
import { api } from "../api.js";
import { removedLine, loadingHtml, emptyHtml, feedItem } from "./common.js";

export function renderRemovedList(items, L) {
  const list = (Array.isArray(items) ? items : []).filter((x) => x && x.id !== undefined);
  if (!list.length) return emptyHtml(L("removed.empty"));
  const rows = list
    .map((x) => {
      const what = x.kind === "p" ? L("promise.number", { id: x.id }) : L("check.number", { id: x.id });
      return `<li><b>${esc(what)}</b> ${esc(removedLine(x, L))}</li>`;
    })
    .join("");
  return `<ul class="removed-list">${rows}</ul>`;
}

export async function showRemoved(el, route, ctx) {
  const { L } = ctx;
  ctx.setTitle(L("removed.title"));
  el.innerHTML = `<div class="page">
  <h1 tabindex="-1">${esc(L("removed.title"))}</h1>
  <p class="lead">${esc(L("removed.lead"))} ${esc(L("removed.network"))}</p>
  <div data-removed>${loadingHtml(L)}</div>
</div>`;
  const box = el.querySelector("[data-removed]");
  const r = await api.removed();
  if (!ctx.alive()) return;
  box.innerHTML = r.ok && r.data ? renderRemovedList(r.data.items, L) : emptyHtml(L("removed.failed"));
}

export function renderNotFound(L) {
  return `<section class="notice">
  <h1 tabindex="-1">${esc(L("nf.title"))}</h1>
  <p>${esc(L("nf.body"))}</p>
  <p><a class="btn" href="/">${esc(L("cta"))}</a></p>
</section>
<section aria-labelledby="nf-latest-h">
  <h2 class="section" id="nf-latest-h">${esc(L("home.latest"))}</h2>
  <div class="feed" data-feed>${loadingHtml(L)}</div>
</section>`;
}

export async function showNotFound(el, route, ctx) {
  const { L } = ctx;
  ctx.setTitle(L("nf.title"));
  el.innerHTML = renderNotFound(L);
  const feed = el.querySelector("[data-feed]");
  const r = await api.feed("v", { limit: 5 });
  if (!ctx.alive()) return;
  const items = r.ok && Array.isArray(r.data?.items) ? r.data.items : [];
  feed.innerHTML = items.length ? items.map((it) => feedItem({ ...it, kind: "v" }, L)).join("") : emptyHtml(L("home.feed_empty"));
}
