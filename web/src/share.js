// Share text and share links (BN-07 (4) to (6)). Pure, so the 280-character rule is unit-tested.
//
//   "<claim>"
//   → False · 3 of 4 validators agreed on GenLayer
//   <summary without its label>
//   https://<site>/v/5?r=xp
//
// X counts every link as 23 characters and some characters (→, …, emoji, CJK) as 2.

import { msg, label, unlabel, promiseReasoning, voteShort, fmtDate } from "./copy.js";
import { markCut } from "./html.js";

export const MAX_TWEET = 280;
export const LINK_LENGTH = 23;

// twitter-text v3 weights: these code point ranges count 1, everything else counts 2.
const LIGHT = [[0, 4351], [8192, 8205], [8208, 8223], [8242, 8247]];
const weightOf = (cp) => (LIGHT.some(([a, b]) => cp >= a && cp <= b) ? 1 : 2);
const weigh = (s) => {
  let n = 0;
  for (const ch of s) n += weightOf(ch.codePointAt(0));
  return n;
};

// Links with a scheme count 23. Bare domains X may also turn into links, so they count as at
// least 23 (an upper bound either way).
const URL_RE = /https?:\/\/\S+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?/gi;

export function tweetLength(text) {
  const s = String(text ?? "").normalize("NFC");
  let total = 0;
  let last = 0;
  for (const m of s.matchAll(URL_RE)) {
    total += weigh(s.slice(last, m.index));
    total += /^https?:\/\//i.test(m[0]) ? LINK_LENGTH : Math.max(LINK_LENGTH, weigh(m[0]));
    last = m.index + m[0].length;
  }
  return total + weigh(s.slice(last));
}

function finish(chars) {
  let t = chars.join("");
  const sp = t.lastIndexOf(" ");
  if (sp > t.length * 0.7) t = t.slice(0, sp);
  return t.replace(/[\s.,;:!?·-]+$/u, "") + "…";
}

// The longest prefix of s (plus "…") whose X length is at most max.
export function clipWeighted(s, max) {
  const text = String(s ?? "").replace(/\s+/g, " ").trim();
  if (tweetLength(text) <= max) return text;
  if (max < 3) return "";
  const chars = [...text];
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tweetLength(finish(chars.slice(0, mid))) <= max) lo = mid;
    else hi = mid - 1;
  }
  return lo ? finish(chars.slice(0, lo)) : "";
}

const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
export const kindOf = (item) => item?.kind || (item?.verdict ? "v" : "p");
export const statusOfItem = (item) => (kindOf(item) === "v" ? item?.verdict : item?.status);
const brand = (mention) => (mention ? "@GenLayer" : "GenLayer");

// The page URL with its share channel: ?r=xr, xp, fb, th, wa, tg, sh or cp. Settled promises also carry
// ?s=<status> so X fetches a fresh card.
export function itemUrl(item, origin, channel) {
  const kind = kindOf(item);
  const u = new URL(`/${kind}/${item.id}`, origin || "https://example.invalid");
  const st = statusOfItem(item);
  if (kind === "p" && st && st !== "OPEN") u.searchParams.set("s", st);
  if (channel) u.searchParams.set("r", channel);
  return origin ? u.toString() : u.pathname + u.search;
}

export function imageUrl(item) {
  const kind = kindOf(item);
  const st = statusOfItem(item);
  return `/og/${kind}/${item.id}.png${st ? `?s=${encodeURIComponent(st)}` : ""}`;
}
function voteText(item, mention) {
  const g = brand(mention);
  const vs = voteShort(item?.jury);
  return vs ? msg("st.vote", { vote: vs, g }) : msg("st.checked_on", { g });
}

// Fit a quoted text, a verdict line and a tail into `budget`, shortening the quote first.
function fit(quoteText, mid, tail, budget) {
  const join = (q, t) => [`“${q}”`, mid, t].filter(Boolean).join("\n");
  const full = join(quoteText, tail);
  if (tweetLength(full) <= budget) return full;
  const MIN_QUOTE = 60;
  let room = budget - tweetLength(join("", tail));
  if (room >= MIN_QUOTE) return join(clipWeighted(quoteText, room), tail);
  const tailRoom = budget - tweetLength(join("", "")) - MIN_QUOTE - 1;
  const t = tailRoom >= 20 ? clipWeighted(tail, tailRoom) : "";
  room = budget - tweetLength(join("", t));
  return join(clipWeighted(quoteText, room), t);
}

// The share text without the link (X intents add the link from their url parameter).
export function shareBody(item, { mention = false } = {}) {
  const budget = MAX_TWEET - LINK_LENGTH - 1;
  if (kindOf(item) === "v") {
    const mid = `→ ${label(item.verdict)} · ${voteText(item, mention)}`;
    // A summary the contract cut at a word says so with an ellipsis (html.js markCut).
    return fit(clean(item.claim), mid, markCut(clean(unlabel(item.summary))), budget);
  }
  if (item.status === "OPEN") {
    const due = msg("st.due", { date: fmtDate(item.deadline), g: brand(mention) });
    return fit(clean(item.text), `→ ${label("OPEN")} · ${due}`, "", budget);
  }
  const mid = `→ ${label(item.status)} · ${voteText(item, mention)}`;
  return fit(clean(item.text), mid, clean(promiseReasoning(item.reasoning)), budget);
}

// The full share text, link last. Within 280 characters as X counts them.
export function shareText(item, { url = "", mention = false } = {}) {
  const body = shareBody(item, { mention });
  return url ? `${body}\n${url}` : body;
}

// One line for a reply under the checked post.
export function replyText(item, { mention = false } = {}) {
  const g = brand(mention);
  const lab = label(item.verdict);
  const vs = voteShort(item?.jury);
  return vs
    ? msg("st.reply", { label: lab, vote: msg("st.vote", { vote: vs, g }) })
    : msg("st.reply_nojury", { label: lab, g });
}

const withParams = (base, params) => {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
  return u.toString();
};

export const intentUrl = (params) => withParams("https://x.com/intent/tweet", params);

// Threads' web intent (developers.facebook.com/docs/threads/threads-web-intents): `text` fills the
// post, `url` attaches the link. A Threads post holds 500 characters; the text is cut for X's 280.
export const MAX_THREADS = 500;
export const threadsUrl = (params) => withParams("https://www.threads.com/intent/post", params);

// Every share action for an item. `origin` is SITE_ORIGIN from /api/config.
export function shareLinks(item, { origin, mention = false } = {}) {
  const body = shareBody(item, { mention });
  const url = (ch) => itemUrl(item, origin, ch);
  const links = {
    post: intentUrl({ text: body, url: url("xp") }),
    // Facebook takes only the link and reads the page's og: tags for the card.
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url("fb"))}`,
    threads: threadsUrl({ text: body, url: url("th") }),
    whatsapp: `https://wa.me/?text=${encodeURIComponent(`${body}\n${url("wa")}`)}`,
    telegram: `https://t.me/share/url?url=${encodeURIComponent(url("tg"))}&text=${encodeURIComponent(body)}`,
    copy: url("cp"),
    image: imageUrl(item),
    text: body,
    // The link that goes into the phone's share sheet with the card image.
    native_url: url("sh"),
  };
  if (kindOf(item) === "v" && /^\d+$/.test(String(item.post_id || ""))) {
    links.reply = intentUrl({ in_reply_to: item.post_id, text: replyText(item, { mention }), url: url("xr") });
  }
  return links;
}

// BN-17 (3): the post that proves a handle. The code must survive any shortening.
export function verifyPostText(promise, code) {
  const budget = MAX_TWEET - LINK_LENGTH - 1;
  const frame = msg("st.verify_post", { text: "", code });
  const room = budget - tweetLength(frame);
  return msg("st.verify_post", { text: clipWeighted(clean(promise.text), Math.max(room, 10)), code });
}

export function verifyPostUrl(promise, code, { origin } = {}) {
  return intentUrl({ text: verifyPostText(promise, code), url: itemUrl({ ...promise, kind: "p", status: "OPEN" }, origin, "xp") });
}

// A reply under the checked post leads when the panel found the post False or Misleading.
export const REPLY_FIRST = ["FALSE", "MISLEADING"];
export const replyLeads = (hasReply, verdict) => !!hasReply && REPLY_FIRST.includes(String(verdict || ""));

// The order of the share buttons, the same for everyone. "share" is the phone's share sheet
// with the card image (shown only where the browser can share files). For a check of an X post
// that came out False or Misleading, Reply on X comes first; for any other label it stays
// available after Post the card.
export function shareOrder(hasReply, verdict) {
  const rest = ["facebook", "threads", "whatsapp", "telegram", "copyimg", "save", "copy"];
  if (replyLeads(hasReply, verdict)) return ["reply", "share", "post", ...rest];
  return hasReply ? ["share", "post", "reply", ...rest] : ["share", "post", ...rest];
}

// The one filled button: the reply when it leads, else the X post.
export const primaryShare = (hasReply, verdict) => (replyLeads(hasReply, verdict) ? "reply" : "post");
