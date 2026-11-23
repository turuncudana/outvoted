// Share buttons (BN-07 (5)): Reply on X (X-post checks), Share card (phones), Post the card,
// Facebook, Threads, WhatsApp, Telegram, Copy image, Save image, Copy link. Every link carries its
// channel (?r=), and each click sends a share_click beacon (BN-12 (4)).
//
// X's post intent cannot attach an image, so the two X buttons first put the card PNG on the
// clipboard and say so; the visitor pastes it into X's own composer. The composer always opens
// through the link itself (never window.open), so nothing can block it, delay it or open it twice.

import { esc } from "../html.js";
import { shareLinks, shareOrder, primaryShare, kindOf } from "../share.js";
import { beacon } from "../api.js";
import { PRODUCT_NAME } from "../copy.js";
import { cardSource, armCard, canCopyImage, canShareFiles, copyCard, shareableFile, repeatGuard, pasteHintKey } from "../card-image.js";

const CHANNEL = { reply: "xr", post: "xp", facebook: "fb", threads: "th", whatsapp: "wa", telegram: "tg", copy: "cp", save: "img", copyimg: "ci", share: "sh" };

const cardName = (item) => `${PRODUCT_NAME.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${kindOf(item)}-${item.id}.png`;

export function renderShare(item, ctx) {
  const { L, config } = ctx;
  const links = shareLinks(item, { origin: config.site_origin, mention: config.mention_genlayer });
  const order = shareOrder(!!links.reply, item.verdict);
  const main = primaryShare(!!links.reply, item.verdict);
  const kind = kindOf(item);
  const ext = 'target="_blank" rel="noopener"';
  const cls = (k) => (k === main ? "btn" : "btn ghost");
  const button = {
    reply: (c) => `<a class="${c}" data-share="xr" data-card href="${esc(links.reply)}" ${ext}>${esc(L("share.reply"))}</a>`,
    // Shown by mountShare only where the browser can share files (phones).
    share: (c) => `<button type="button" class="${c}" data-share="sh" hidden>${esc(L("share.native"))}</button>`,
    post: (c) => `<a class="${c}" data-share="xp" data-card href="${esc(links.post)}" ${ext}>${esc(kind === "p" ? L("share.post_promise") : L("share.post_card"))}</a>`,
    facebook: (c) => `<a class="${c}" data-share="fb" href="${esc(links.facebook)}" ${ext}>${esc(L("share.facebook"))}</a>`,
    threads: (c) => `<a class="${c}" data-share="th" href="${esc(links.threads)}" ${ext}>${esc(L("share.threads"))}</a>`,
    whatsapp: (c) => `<a class="${c}" data-share="wa" href="${esc(links.whatsapp)}" ${ext}>${esc(L("share.whatsapp"))}</a>`,
    telegram: (c) => `<a class="${c}" data-share="tg" href="${esc(links.telegram)}" ${ext}>${esc(L("share.telegram"))}</a>`,
    copyimg: (c) => `<button type="button" class="${c}" data-share="ci">${esc(L("share.copy_image"))}</button>`,
    save: (c) => `<a class="${c}" data-share="img" href="${esc(links.image)}" download="${esc(cardName(item))}">${esc(L("share.save"))}</a>`,
    copy: (c) => `<button type="button" class="${c}" data-share="cp" data-url="${esc(links.copy)}">${esc(L("share.copy"))}</button>`,
  };
  const heading = kind === "p" ? L("share.title") : L("check.share");
  return `<section class="share" aria-labelledby="share-h">
  <h2 class="section" id="share-h">${esc(heading)}</h2>
  <div class="actions">${order.map((k) => button[k](cls(k))).join("")}</div>
  <p class="hint" data-share-tip hidden>${esc(L("share.tip"))}</p>
  <p class="hint strong" role="status" aria-live="polite" data-share-hint></p>
</section>`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

// One click on a share button. Returns what the click did, for the tests:
//   "repeat"  a double click: stopped, nothing shared twice
//   "link"    the link opens by itself (the X buttons also copy the card on the way)
//   "copy-image", "native", "copy-link"  handled here, the click goes nowhere else
// `s` holds everything from the page: {item, links, source, env, L, hint, toast, beacon,
// repeated, name}. s.done (when set) is called with the outcome once the hint is final.
export function shareClick(s, { channel, card = false, event }) {
  const { L, env } = s;
  if (s.repeated(channel, s.now ? s.now() : Date.now())) {
    event.preventDefault();
    return "repeat";
  }
  s.beacon({ type: "share_click", kind: kindOf(s.item), id: s.item.id, channel });
  const say = (outcome, text) => {
    s.hint(text);
    s.done?.(outcome);
  };
  if (channel === "cp") {
    event.preventDefault();
    const url = s.links.copy;
    copyText(url).then((ok) => (ok ? s.toast(L("copied")) : env.prompt?.(L("copy_manual"), url)));
    return "copy-link";
  }
  if (channel === "ci") {
    event.preventDefault();
    copyCard(s.source, env).then((r) => say(r, L(r === "copied" ? "share.image_copied" : "share.copy_failed")));
    return "copy-image";
  }
  if (channel === "sh") {
    event.preventDefault();
    // The sheet must open inside the tap. With the card here it does; a card still on its way
    // is waited for, and if the browser then says the tap is too old, a second tap opens it.
    const sheet = (blob, waited) => {
      const file = shareableFile(blob, s.name, env);
      if (!file) return say("failed", L("share.native_failed"));
      let sharing;
      try {
        sharing = Promise.resolve(env.navigator.share({ files: [file], text: `${s.links.text}\n${s.links.native_url}` }));
      } catch (e) {
        sharing = Promise.reject(e);
      }
      return sharing.then(
        () => say("shared", ""),
        (err) =>
          err?.name === "AbortError" ? say("aborted", "")
          : waited && err?.name === "NotAllowedError" ? say("retry", L("share.native_retry"))
          : say("failed", L("share.native_failed"))
      );
    };
    const image = s.source.read();
    if (image && typeof image.then !== "function") sheet(image, false);
    else Promise.resolve(image).then((b) => sheet(b, true), () => say("failed", L("share.native_failed")));
    return "native";
  }
  if (card) {
    // The write starts here, inside the click; the link then opens X's composer by itself.
    copyCard(s.source, env).then((r) => say(r, L(r === "copied" ? pasteHintKey(env) : "share.copy_failed")));
  }
  return "link";
}

export function mountShare(root, item, ctx) {
  const box = root.querySelector(".share");
  if (!box) return;
  const { L, config } = ctx;
  const env = globalThis;
  const links = shareLinks(item, { origin: config.site_origin, mention: config.mention_genlayer });
  const hintEl = box.querySelector("[data-share-hint]");
  const state = {
    item, links, env, L, name: cardName(item),
    // Fetched when the visitor reaches for a share button, not on every page view.
    source: cardSource(links.image, (u) => fetch(u), { eager: false }),
    hint: (text) => hintEl && (hintEl.textContent = text),
    toast: ctx.toast,
    beacon,
    repeated: repeatGuard(1000),
  };
  if (canCopyImage(env)) {
    const tip = box.querySelector("[data-share-tip]");
    if (tip) tip.hidden = false;
  } else {
    const ci = box.querySelector('[data-share="ci"]');
    if (ci) ci.hidden = true;
  }
  // Phones that can share files get "Share card": the real image goes to any app. It becomes
  // the filled button unless Reply on X leads.
  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const btn = box.querySelector('[data-share="sh"]');
  if (btn && coarse && canShareFiles(env)) {
    btn.hidden = false;
    if (primaryShare(!!links.reply, item.verdict) === "post") {
      btn.classList.remove("ghost");
      box.querySelector('[data-share="xp"]')?.classList.add("ghost");
    }
  }
  armCard(box, state.source);
  box.addEventListener("click", (e) => {
    const el = e.target.closest("[data-share]");
    if (!el) return;
    shareClick(state, { channel: el.dataset.share, card: el.hasAttribute("data-card"), event: e });
  });
}

export { CHANNEL };
