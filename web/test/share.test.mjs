// BN-07 (4) to (6): share text within 280 characters as X counts them, and the share links.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  shareText, shareBody, tweetLength, replyText, shareLinks, itemUrl, imageUrl, verifyPostText, verifyPostUrl, clipWeighted,
  shareOrder, MAX_TWEET, LINK_LENGTH,
} from "../src/share.js";
import { verifyCode, CODE_PREFIX } from "../src/copy.js";

const ORIGIN = "https://outvoted.example";
const JURY = { agreed: 3, disagreed: 1, not_needed: 1, voted: 4, rounds_count: 2 };
const check = (o = {}) => ({
  kind: "v", id: 5, post_id: "1851234567890123456", lang: "en", verdict: "FALSE",
  claim: "The SEC approved a spot Solana ETF on 3 November 2026",
  summary: "False: The SEC has not approved a spot Solana ETF; its decision deadline was extended to January.",
  jury: JURY, ...o,
});
const params = (url) => new URL(url).searchParams;

test("tweetLength counts links as 23 and wide characters as 2", () => {
  assert.equal(tweetLength("abc"), 3);
  assert.equal(tweetLength("→"), 2);
  assert.equal(tweetLength("“é”"), 3);
  assert.equal(tweetLength("😀"), 2);
  assert.equal(tweetLength("https://example.com/a/very/long/path/that/goes/on/and/on?x=1"), LINK_LENGTH);
  assert.equal(tweetLength("see x.co now"), 4 + LINK_LENGTH + 4);
});

test("the share text is: quoted claim, label line, summary without its label, then the link", () => {
  const url = itemUrl(check(), ORIGIN, "xp");
  const lines = shareText(check(), { url }).split("\n");
  assert.equal(lines[0], "“The SEC approved a spot Solana ETF on 3 November 2026”");
  assert.equal(lines[1], "→ False · 3 of 4 validators agreed on GenLayer");
  assert.equal(lines[2], "The SEC has not approved a spot Solana ETF; its decision deadline was extended to January.");
  assert.equal(lines[3], `${ORIGIN}/v/5?r=xp`);
  const plain = shareText(check({ jury: null }));
  assert.match(plain, /→ False · checked on GenLayer/);
});

test("shareText never exceeds 280 characters including the link", () => {
  const long = "word ".repeat(140).trim();
  const wide = "漢字のテキスト".repeat(40);
  const emoji = "Bitcoin 🚀🚀🚀 to the moon ".repeat(25);
  const accented = "Café owners in Zürich say the new crypto levy doubles their fees, according to a report ".repeat(6);
  const longSummary = "False: " + "The evidence shows something rather different, at some length. ".repeat(8);
  const url = `${ORIGIN}/v/123456?r=wa`;
  const cases = [
    check(), check({ claim: long }), check({ claim: wide }), check({ claim: emoji }), check({ claim: accented }),
    check({ summary: longSummary }), check({ claim: long, summary: longSummary }), check({ jury: null, claim: long }),
    check({ claim: "see x.com/a/status/1 and bbc.co.uk/news/123 and more ".repeat(12) }),
    { kind: "p", id: 9, status: "OPEN", text: long, deadline: "2026-12-31" },
    { kind: "p", id: 9, status: "KEPT", text: long, reasoning: longSummary, jury: JURY },
  ];
  for (const item of cases) {
    for (const mention of [false, true]) {
      const text = shareText(item, { url, mention });
      assert.ok(tweetLength(text) <= MAX_TWEET, `${tweetLength(text)} > 280 for ${item.claim || item.text}`.slice(0, 120));
      const body = shareBody(item, { mention });
      assert.ok(tweetLength(body) + 1 + LINK_LENGTH <= MAX_TWEET);
      assert.ok(body.startsWith("“"), "the quote comes first");
    }
  }
});

test("@GenLayer appears only when mention_genlayer is true", () => {
  const off = shareText(check(), { mention: false });
  assert.ok(!off.includes("@GenLayer"));
  assert.ok(off.includes("on GenLayer"));
  const on = shareText(check(), { mention: true });
  assert.ok(on.includes("@GenLayer"));
  assert.ok(!replyText(check()).includes("@"));
  assert.ok(replyText(check(), { mention: true }).includes("@GenLayer"));
  const links = shareLinks(check(), { origin: ORIGIN, mention: false });
  for (const k of ["post", "whatsapp", "telegram", "reply"]) assert.ok(!decodeURIComponent(links[k]).includes("@GenLayer"), k);
});

test("share text is English even for an item recorded with another language", () => {
  // Items mirrored from before the site went English only may still carry another language code.
  const item = check({ lang: "es" });
  const lines = shareText(item).split("\n");
  assert.equal(lines[1], "→ False · 3 of 4 validators agreed on GenLayer");
  assert.equal(replyText(item), "Second opinion on this post: False (3 of 4 validators agreed on GenLayer).");
  assert.equal(shareText(item), shareText(check()));
  const open = { kind: "p", id: 3, status: "OPEN", lang: "fr", text: "I will ship v1", deadline: "2026-12-31" };
  assert.match(shareText(open), /→ Promised · due 31 Dec 2026, to be checked on GenLayer/);
});

test("Reply on X uses the documented intent with in_reply_to, one line and the item URL with ?r=xr", () => {
  const links = shareLinks(check(), { origin: ORIGIN });
  assert.ok(links.reply.startsWith("https://x.com/intent/tweet?"));
  const q = params(links.reply);
  assert.equal(q.get("in_reply_to"), "1851234567890123456");
  assert.equal(q.get("url"), `${ORIGIN}/v/5?r=xr`);
  assert.equal(q.get("text"), "Second opinion on this post: False (3 of 4 validators agreed on GenLayer).");
  assert.ok(!q.get("text").includes("\n"));
});

test("typed claims have no reply button; every other link carries its channel", () => {
  const item = check({ post_id: "" });
  const links = shareLinks(item, { origin: ORIGIN });
  assert.equal(links.reply, undefined);
  assert.equal(params(links.post).get("url"), `${ORIGIN}/v/5?r=xp`);
  assert.ok(links.whatsapp.startsWith("https://wa.me/?text="));
  assert.ok(params(links.whatsapp).get("text").endsWith(`${ORIGIN}/v/5?r=wa`));
  assert.ok(links.telegram.startsWith("https://t.me/share/url?"));
  assert.equal(params(links.telegram).get("url"), `${ORIGIN}/v/5?r=tg`);
  assert.equal(links.copy, `${ORIGIN}/v/5?r=cp`);
  assert.equal(links.image, "/og/v/5.png?s=FALSE");
  assert.ok(tweetLength(params(links.post).get("text")) + 1 + LINK_LENGTH <= MAX_TWEET);
});

test("settled promises are shared with ?s=<status> so X fetches a fresh card", () => {
  assert.equal(itemUrl({ kind: "p", id: 3, status: "KEPT" }, ORIGIN, "xp"), `${ORIGIN}/p/3?s=KEPT&r=xp`);
  assert.equal(itemUrl({ kind: "p", id: 3, status: "OPEN" }, ORIGIN, "cp"), `${ORIGIN}/p/3?r=cp`);
  assert.equal(imageUrl({ kind: "p", id: 3, status: "BROKEN" }), "/og/p/3.png?s=BROKEN");
  const open = shareText({ kind: "p", id: 3, status: "OPEN", text: "I will ship v1", deadline: "2026-12-31" });
  assert.match(open, /→ Promised · due 31 Dec 2026, to be checked on GenLayer/);
});

test("the verify post puts the code first, keeps it whole and fits with its link", () => {
  const p = { id: 7, maker: "0xab12cd34ef56ab12cd34ef56ab12cd34ef56ab12", text: "I will ".padEnd(280, "x"), lang: "en" };
  const code = verifyCode(p);
  assert.equal(code, `${CODE_PREFIX}-7-ab12cd`);
  const text = verifyPostText(p, code);
  // X's oEmbed can cut a long post, so the code must come before the promise text.
  assert.ok(text.startsWith(`${code} · My public promise: I will`), text.slice(0, 60));
  assert.ok(text.endsWith("…"), "the promise text is shortened, not the code");
  assert.ok(tweetLength(text) + 1 + LINK_LENGTH <= MAX_TWEET);
  assert.ok(tweetLength(text) <= MAX_TWEET - LINK_LENGTH - 1);
  const short = verifyPostText({ ...p, text: "I will ship v1" }, code);
  assert.equal(short, `${code} · My public promise: I will ship v1`);
  const url = verifyPostUrl(p, code, { origin: ORIGIN });
  assert.equal(params(url).get("url"), `${ORIGIN}/p/7?r=xp`);
  assert.ok(params(url).get("text").startsWith(code));
  assert.equal(verifyPostText({ ...p, lang: "de", text: "I will ship v1" }, code), short, "always the English frame");
  const wide = verifyPostText({ ...p, text: "漢字".repeat(200) }, code);
  assert.ok(wide.startsWith(code) && tweetLength(wide) + 1 + LINK_LENGTH <= MAX_TWEET);
});

test("clipWeighted shortens with an ellipsis and never goes over", () => {
  const s = "one two three four five six seven eight nine ten";
  const c = clipWeighted(s, 20);
  assert.ok(c.endsWith("…"));
  assert.ok(tweetLength(c) <= 20);
  assert.equal(clipWeighted("short", 20), "short");
});

test("the share buttons keep one order for everyone: Reply on X first when there is a post", () => {
  const rest = ["facebook", "threads", "whatsapp", "telegram", "copyimg", "save", "copy"];
  assert.deepEqual(shareOrder(true, "FALSE"), ["reply", "share", "post", ...rest]);
  assert.deepEqual(shareOrder(true, "MISLEADING"), ["reply", "share", "post", ...rest]);
  assert.deepEqual(shareOrder(true, "TRUE"), ["share", "post", "reply", ...rest]);
  assert.deepEqual(shareOrder(false, "FALSE"), ["share", "post", ...rest]);
});
