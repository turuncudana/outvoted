// The card as a real image (web/src/card-image.js, web/src/views/share-ui.js): the X buttons
// copy the card PNG to the clipboard and let their own link open X's composer, phones get the
// share sheet, Facebook gets a link with its own channel. The browser is a fake `env`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { L } from "../src/copy.js";
import { normalizeConfig, SHARE_CHANNELS, arrivalEvent } from "../src/api.js";
import { shareLinks, shareOrder, primaryShare, replyLeads, replyText, shareBody, threadsUrl, tweetLength, MAX_TWEET, MAX_THREADS, LINK_LENGTH } from "../src/share.js";
import { cardSource, armCard, canShareFiles, CARD_INTENT_EVENTS, canCopyImage, copyCard, shareableFile, repeatGuard, pasteHintKey } from "../src/card-image.js";
import { renderShare, shareClick, CHANNEL } from "../src/views/share-ui.js";
import { renderCheck } from "../src/views/check.js";
import { SHARE_CODES, channelOf } from "../worker/metrics.js";
import { itemMeta } from "../worker/ssr.js";
import { pageCsp, withSecurityHeaders } from "../worker/api.js";

const ORIGIN = "https://outvoted.example";
const config = normalizeConfig({ site_origin: ORIGIN, gen: "s1" }, ORIGIN);
const ctx = { L, config };
const JURY = { agreed: 3, disagreed: 1, not_needed: 1, voted: 4, rounds_count: 2 };
const check = (o = {}) => ({
  kind: "v", id: 5, post_id: "1851234567890123456", lang: "en", verdict: "FALSE",
  claim: "The SEC approved a spot Solana ETF on 3 November 2026",
  summary: "False: The SEC has not approved a spot Solana ETF; its decision deadline was extended to January.",
  jury: JURY, ...o,
});
const promise = (o = {}) => ({ kind: "p", id: 3, text: "I will ship v2", status: "KEPT", deadline: "2026-12-31", reasoning: "The release page shows v2.", jury: JURY, ...o });
const png = (n = 8) => new Blob([new Uint8Array(n)], { type: "image/png" });
const okFetch = (blob = png()) => async () => ({ ok: true, blob: async () => blob });
const tick = () => new Promise((r) => setTimeout(r, 0));

// A browser with a clipboard. `write` decides how clipboard.write answers.
function fakeEnv({ write, coarse = false, platform = "Win32", share, canShare } = {}) {
  const writes = [];
  const opened = [];
  class ClipboardItem {
    constructor(data) {
      this.data = data;
    }
  }
  const env = {
    writes, opened,
    ClipboardItem,
    Blob,
    File: class {
      constructor(parts, name, opts) {
        Object.assign(this, { parts, name, type: opts?.type });
      }
    },
    navigator: {
      platform,
      clipboard: {
        write: (items) => {
          writes.push(items);
          return write ? write(items) : Promise.resolve();
        },
      },
    },
    matchMedia: (q) => ({ matches: coarse && q === "(pointer: coarse)" }),
    open: (...a) => opened.push(a),
  };
  if (share) env.navigator.share = share;
  if (canShare) env.navigator.canShare = canShare;
  return env;
}

function page(item, env, { fetchFn = okFetch(), eager = true } = {}) {
  const hints = [];
  const beacons = [];
  const outcomes = [];
  const links = shareLinks(item, { origin: ORIGIN });
  let now = 1000;
  const s = {
    item, links, env, L, name: "outvoted-v-5.png",
    source: cardSource(links.image, fetchFn, { eager }),
    hint: (t) => hints.push(t),
    toast: (t) => hints.push(`toast:${t}`),
    beacon: (b) => beacons.push(b),
    repeated: repeatGuard(1000),
    now: () => now,
    done: (o) => outcomes.push(o),
  };
  const click = (channel, card = false) => {
    const event = { prevented: 0, preventDefault() { this.prevented++; } };
    return { did: shareClick(s, { channel, card, event }), event };
  };
  return { s, hints, beacons, outcomes, click, later: (ms) => (now += ms) };
}

// ------------------------------------------------------------------ links and order

test("Facebook: a sharer link that carries the page with channel fb, on checks and promises", () => {
  for (const item of [check(), promise()]) {
    const u = new URL(shareLinks(item, { origin: ORIGIN }).facebook);
    assert.equal(u.origin + u.pathname, "https://www.facebook.com/sharer/sharer.php");
    assert.deepEqual([...u.searchParams.keys()], ["u"]);
    const shared = new URL(u.searchParams.get("u"));
    assert.equal(shared.origin, ORIGIN);
    assert.equal(shared.searchParams.get("r"), "fb");
  }
  assert.equal(new URL(new URL(shareLinks(promise(), { origin: ORIGIN }).facebook).searchParams.get("u")).pathname, "/p/3");
  // The share sheet's link has its own channel too.
  assert.equal(new URL(shareLinks(check(), { origin: ORIGIN }).native_url).searchParams.get("r"), "sh");
});

test("Threads: the official post intent with the X share text and the page link with channel th", () => {
  const long = "word ".repeat(200);
  const items = [
    check(), check({ verdict: "TRUE", post_id: "" }), check({ claim: long, summary: `False: ${long}` }), check({ claim: "漢字".repeat(300) }),
    promise(), promise({ status: "BROKEN", text: long, reasoning: long }), promise({ status: "OPEN", reasoning: "" }),
  ];
  for (const item of items) {
    for (const mention of [false, true]) {
      const links = shareLinks(item, { origin: ORIGIN, mention });
      const u = new URL(links.threads);
      assert.equal(u.origin + u.pathname, "https://www.threads.com/intent/post");
      assert.deepEqual([...u.searchParams.keys()], ["text", "url"]);
      // The same words the X button posts.
      const text = u.searchParams.get("text");
      assert.equal(text, shareBody(item, { mention }));
      assert.equal(text, new URL(links.post).searchParams.get("text"));
      const shared = new URL(u.searchParams.get("url"));
      assert.equal(shared.origin + shared.pathname, `${ORIGIN}/${item.kind}/${item.id}`);
      assert.equal(shared.searchParams.get("r"), "th");
      // Threads holds 500 characters: the text, a line break and the whole link fit.
      assert.ok(text.length + 1 + shared.href.length <= MAX_THREADS, `${text.length} + ${shared.href.length}`);
      assert.ok(!text.includes("—"));
    }
  }
  assert.equal(MAX_THREADS, 500);
  // Values are percent-encoded, empty ones left out.
  assert.equal(threadsUrl({ text: "a b&c", url: "" }), "https://www.threads.com/intent/post?text=a+b%26c");
  // A settled promise keeps its status in the link, as on X.
  assert.equal(new URL(shareLinks(promise(), { origin: ORIGIN }).threads).searchParams.get("url"), `${ORIGIN}/p/3?s=KEPT&r=th`);
  // A real site origin leaves room to spare.
  const live = new URL(shareLinks(promise({ id: 123456, status: "BROKEN", text: long, reasoning: long }), { origin: "https://outvoted.xyz" }).threads);
  assert.ok(live.searchParams.get("text").length + 1 + live.searchParams.get("url").length <= 320);
});

test("Reply on X leads only for an X post found False or Misleading; Facebook comes after the X buttons, Threads after Facebook", () => {
  for (const v of ["FALSE", "MISLEADING"]) {
    assert.equal(replyLeads(true, v), true);
    assert.equal(shareOrder(true, v)[0], "reply");
    assert.equal(primaryShare(true, v), "reply");
  }
  for (const v of ["TRUE", "UNVERIFIABLE", "", undefined]) {
    const order = shareOrder(true, v);
    assert.ok(order.includes("reply"), "still offered");
    assert.ok(order.indexOf("post") < order.indexOf("reply"));
    assert.equal(primaryShare(true, v), "post");
  }
  assert.equal(replyLeads(false, "FALSE"), false);
  assert.equal(primaryShare(false, "FALSE"), "post");
  for (const order of [shareOrder(true, "FALSE"), shareOrder(true, "TRUE"), shareOrder(false)]) {
    const x = Math.max(order.indexOf("post"), order.indexOf("reply"));
    assert.equal(order.indexOf("facebook"), x + 1);
    assert.equal(order.indexOf("threads"), x + 2);
    assert.equal(order.indexOf("whatsapp"), x + 3);
    assert.ok(order.includes("copyimg") && order.includes("save") && order.includes("copy"));
    assert.equal(new Set(order).size, order.length);
  }
});

test("the reply goes under the checked post by its numeric id and fits X's limit with the link", () => {
  const links = shareLinks(check(), { origin: ORIGIN, mention: true });
  const u = new URL(links.reply);
  assert.equal(u.origin + u.pathname, "https://x.com/intent/tweet");
  assert.equal(u.searchParams.get("in_reply_to"), "1851234567890123456");
  assert.equal(new URL(u.searchParams.get("url")).searchParams.get("r"), "xr");
  for (const verdict of ["TRUE", "FALSE", "MISLEADING", "UNVERIFIABLE"]) {
    for (const jury of [JURY, null, { agreed: 999, disagreed: 999, not_needed: 0, voted: 1998 }]) {
      const text = replyText(check({ verdict, jury }), { mention: true });
      assert.ok(tweetLength(text) + 1 + LINK_LENGTH <= MAX_TWEET, text);
      assert.ok(!text.includes("—"));
    }
  }
  // Not a number: no reply link at all (nothing of the visitor's choosing reaches in_reply_to).
  for (const post_id of ["", "12a", "1 OR 1", undefined]) assert.equal(shareLinks(check({ post_id }), { origin: ORIGIN }).reply, undefined);
});

test("the share row: one filled button, the X buttons copy the card, links only to the five share sites", () => {
  const withReply = ["xr", "sh", "xp", "fb", "th", "wa", "tg", "ci", "img", "cp"];
  const plain = ["sh", "xp", "fb", "th", "wa", "tg", "ci", "img", "cp"];
  const views = [
    [renderShare(check(), ctx), withReply, "xr"],
    [renderShare(check({ verdict: "MISLEADING" }), ctx), withReply, "xr"],
    [renderShare(check({ verdict: "TRUE" }), ctx), ["sh", "xp", "xr", "fb", "th", "wa", "tg", "ci", "img", "cp"], "xp"],
    [renderShare(check({ post_id: "" }), ctx), plain, "xp"],
    [renderShare(promise(), ctx), plain, "xp"],
  ];
  const allowed = new Set(["x.com", "www.facebook.com", "www.threads.com", "wa.me", "t.me"]);
  for (const [html, order, main] of views) {
    assert.deepEqual([...html.matchAll(/data-share="(\w+)"/g)].map((m) => m[1]), order);
    const filled = [...html.matchAll(/class="btn" data-share="(\w+)"/g)].map((m) => m[1]);
    assert.deepEqual(filled, [main], "one filled button");
    const cards = [...html.matchAll(/data-share="(\w+)" data-card/g)].map((m) => m[1]).sort();
    assert.deepEqual(cards, order.filter((c) => c === "xr" || c === "xp").sort());
    for (const m of html.matchAll(/href="(https:[^"]+)"/g)) assert.ok(allowed.has(new URL(m[1].replace(/&amp;/g, "&")).hostname), m[1]);
    // The share sheet button waits, hidden, until the browser proves it can share files.
    assert.match(html, /<button type="button" class="btn ghost" data-share="sh" hidden>Share card<\/button>/);
    assert.match(html, /<p class="hint strong" role="status" aria-live="polite" data-share-hint><\/p>/);
    assert.match(html, /<p class="hint" data-share-tip hidden>/);
    assert.ok(html.includes(">Copy image<") && html.includes(">Save image<") && html.includes(">Facebook<") && html.includes(">Threads<"));
    assert.ok(!html.includes("—"));
  }
  assert.ok(renderCheck(check({ sources: [] }), { ...ctx, now: Date.now() }).includes('data-share="fb"'));
  assert.ok(renderCheck(check({ sources: [] }), { ...ctx, now: Date.now() }).includes('data-share="th"'));
  assert.deepEqual(Object.values(CHANNEL).sort(), ["ci", "cp", "fb", "img", "sh", "tg", "th", "wa", "xp", "xr"]);
});

test("no window.open in the share code: every composer opens through its own link", () => {
  for (const f of ["../src/views/share-ui.js", "../src/card-image.js", "../src/share.js"]) {
    const code = readFileSync(new URL(f, import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
    assert.ok(!/\bopen\s*\(/.test(code), f);
  }
});

// ------------------------------------------------------------------ the card image

test("cardSource fetches the card once, from the page's own card address, and keeps the blob", async () => {
  const calls = [];
  const blob = png();
  const links = shareLinks(check(), { origin: ORIGIN });
  const src = cardSource(links.image, async (u) => (calls.push(u), { ok: true, blob: async () => blob }));
  assert.ok(src.read() instanceof Promise, "still loading: a promise of the image");
  assert.equal(await src.promise, blob);
  assert.equal(src.read(), blob, "ready: the blob itself");
  src.read();
  assert.deepEqual(calls, ["/og/v/5.png?s=FALSE"]);
  // The same address as the og:image and twitter:image tags, so the edge cache answers it.
  const meta = itemMeta(check({ gen: "s1" }), { site: ORIGIN });
  assert.ok(meta.includes(`<meta property="og:image" content="${ORIGIN}${links.image}">`), meta);
  // Anything that is not the card PNG (an error page, the Worker's stand-in image) is no card.
  const html = cardSource("/og/v/5.png", okFetch(new Blob(["<p>"], { type: "text/html" })));
  await assert.rejects(html.promise);
  assert.equal(html.failed, true);
  const standIn = cardSource("/og/v/5.png", async () => ({ ok: true, headers: new Headers({ "x-card": "fallback; busy" }), blob: async () => png() }));
  await assert.rejects(standIn.promise);
});

test("the result page fetches no card until the visitor reaches for a share button, then exactly one", async () => {
  const src = readFileSync(new URL("../src/views/share-ui.js", import.meta.url), "utf8");
  assert.match(src, /cardSource\(links\.image, \(u\) => fetch\(u\), \{ eager: false \}\)/);
  assert.match(src, /armCard\(box, state\.source\)/);
  assert.ok(!/source\.(promise|start\(\)|read\(\))/.test(src.slice(src.indexOf("export function mountShare"))), "mountShare itself starts no fetch");
  let n = 0;
  const lazy = cardSource("/og/v/5.png", async () => (n++, { ok: true, blob: async () => png() }), { eager: false });
  const handlers = new Map();
  const box = {
    addEventListener: (t, fn) => handlers.set(t, fn),
    removeEventListener: (t) => handlers.delete(t),
  };
  armCard(box, lazy);
  await tick();
  assert.equal(n, 0, "a page view alone costs no card request");
  assert.equal(lazy.promise, null);
  assert.deepEqual([...handlers.keys()], CARD_INTENT_EVENTS);
  const all = [...handlers.values()];
  all[0]();
  assert.equal(n, 1, "pointer, finger or focus on the share row starts it");
  assert.equal(handlers.size, 0);
  for (const fn of all) fn();
  lazy.start();
  assert.equal((await lazy.read()).type, "image/png");
  lazy.read();
  assert.equal(n, 1);
  // A click with no warning (a synthetic click, a screen reader) starts the fetch itself and the
  // card still goes to the clipboard as a promise, inside the click.
  let m = 0;
  const env = fakeEnv();
  const p = page(check(), env, { eager: false, fetchFn: async () => (m++, { ok: true, blob: async () => png() }) });
  assert.equal(m, 0);
  assert.equal(p.click("xr", true).did, "link");
  assert.equal(m, 1);
  assert.equal(env.writes.length, 1);
  assert.ok(env.writes[0][0].data["image/png"] instanceof Promise);
  await tick();
  await tick();
  assert.deepEqual(p.outcomes, ["copied"]);
});

test("a failed card fetch is tried once more on the next read, never in a loop", async () => {
  let n = 0;
  const src = cardSource("/og/v/5.png", async () => (++n === 1 ? { ok: false } : { ok: true, blob: async () => png() }));
  await src.promise.catch(() => {});
  assert.equal(src.failed, true);
  assert.equal(n, 1);
  const again = src.read();
  assert.equal(n, 2);
  assert.equal((await again).type, "image/png");
  const thrown = cardSource("/x.png", () => {
    throw new Error("offline");
  });
  await assert.rejects(thrown.promise);
});

test("copyCard: the write starts before the call returns and resolves to copied", async () => {
  const env = fakeEnv();
  const src = cardSource("/og/v/5.png", okFetch());
  await src.promise;
  const p = copyCard(src, env);
  assert.equal(env.writes.length, 1, "clipboard.write ran inside the click");
  assert.ok(env.writes[0][0].data["image/png"] instanceof Blob);
  assert.equal(await p, "copied");
  // Still loading at click time: the image goes in as a promise, the write still starts at once.
  const env2 = fakeEnv({ write: async (items) => void (await items[0].data["image/png"]) });
  const p2 = copyCard(cardSource("/og/v/5.png", okFetch()), env2);
  assert.equal(env2.writes.length, 1);
  assert.ok(env2.writes[0][0].data["image/png"] instanceof Promise);
  assert.equal(await p2, "copied");
});

test("copyCard: unsupported, rejected and failed fetches end as honest outcomes, never a throw", async () => {
  const src = cardSource("/og/v/5.png", okFetch());
  await src.promise;
  const none = [{}, { navigator: {} }, { navigator: { clipboard: { writeText() {} } }, ClipboardItem: class {} }, { navigator: { clipboard: { write() {} } } }];
  for (const env of none) {
    assert.equal(canCopyImage(env), false);
    assert.equal(await copyCard(src, env), "unsupported");
  }
  assert.equal(await copyCard(src, fakeEnv({ write: () => Promise.reject(new DOMException("no", "NotAllowedError")) })), "failed");
  const sync = fakeEnv({
    write: () => {
      throw new TypeError("sync");
    },
  });
  assert.equal(await copyCard(src, sync), "failed");
  const noPromise = fakeEnv();
  noPromise.ClipboardItem = class {
    constructor() {
      throw new TypeError("no promises here");
    }
  };
  assert.equal(await copyCard(src, noPromise), "failed");
  // The card never arrived: the browser's write rejects with the image's promise.
  const env = fakeEnv({ write: async (items) => void (await items[0].data["image/png"]) });
  assert.equal(await copyCard(cardSource("/og/v/5.png", async () => ({ ok: false })), env), "failed");
});

test("copyCard: a second call while one write is under way joins it", async () => {
  let release;
  const env = fakeEnv({ write: () => new Promise((r) => (release = r)) });
  const src = cardSource("/og/v/5.png", okFetch());
  await src.promise;
  const a = copyCard(src, env);
  const b = copyCard(src, env);
  assert.equal(a, b);
  assert.equal(env.writes.length, 1);
  release();
  assert.equal(await a, "copied");
  await tick();
  release = null;
  copyCard(src, env);
  assert.equal(env.writes.length, 2, "a later click copies again");
  release();
});

test("the paste hint fits the device", () => {
  assert.equal(pasteHintKey(fakeEnv()), "share.copied");
  assert.equal(pasteHintKey(fakeEnv({ platform: "MacIntel" })), "share.copied_mac");
  assert.equal(pasteHintKey(fakeEnv({ coarse: true, platform: "iPhone" })), "share.copied_touch");
  assert.equal(pasteHintKey({}), "share.copied");
  for (const k of ["share.copied", "share.copied_mac", "share.copied_touch", "share.copy_failed", "share.image_copied", "share.native_failed", "share.native_retry", "share.tip"]) {
    const text = L(k);
    assert.ok(text && text !== k && text.length <= 80 && !text.includes("—"), k);
  }
  assert.match(L("share.copy_failed"), /Save image/);
});

// ------------------------------------------------------------------ the click

test("Post the card and Reply on X: the card is copied, the link opens by itself, the hint says to paste", async () => {
  for (const channel of ["xp", "xr"]) {
    const env = fakeEnv();
    const p = page(check(), env);
    await p.s.source.promise;
    const { did, event } = p.click(channel, true);
    assert.equal(did, "link");
    assert.equal(event.prevented, 0, "the link's own navigation opens X's composer");
    assert.equal(env.writes.length, 1, "the write began inside the click");
    assert.equal(env.opened.length, 0);
    await tick();
    assert.deepEqual(p.outcomes, ["copied"]);
    assert.deepEqual(p.hints, ["Card copied. Paste it into your post (Ctrl+V)."]);
    assert.deepEqual(p.beacons, [{ type: "share_click", kind: "v", id: 5, channel }]);
  }
});

test("no clipboard, a refused write or a failed fetch: the composer still opens and the hint points at Save image", async () => {
  const offline = async () => {
    throw new Error("offline");
  };
  const cases = [
    [{ navigator: {}, matchMedia: () => ({ matches: false }) }, okFetch(), "unsupported"],
    [fakeEnv({ write: () => Promise.reject(new Error("denied")) }), okFetch(), "failed"],
    [fakeEnv({ write: async (items) => void (await items[0].data["image/png"]) }), offline, "failed"],
  ];
  for (const [env, fetchFn, outcome] of cases) {
    const p = page(check(), env, { fetchFn });
    await p.s.source.promise.catch(() => {});
    const { did, event } = p.click("xr", true);
    assert.equal(did, "link");
    assert.equal(event.prevented, 0);
    await tick();
    await tick();
    assert.deepEqual(p.outcomes, [outcome]);
    assert.deepEqual(p.hints, ["Could not copy the card here. Use Save image, then add it to your post."]);
  }
});

test("a double click opens the composer once and copies once", async () => {
  const env = fakeEnv();
  const p = page(check(), env);
  await p.s.source.promise;
  const first = p.click("xr", true);
  p.later(250);
  const second = p.click("xr", true);
  assert.equal(first.event.prevented, 0);
  assert.equal(second.did, "repeat");
  assert.equal(second.event.prevented, 1, "the second click goes nowhere");
  assert.equal(env.writes.length, 1);
  assert.equal(p.beacons.length, 1);
  // Another button, or the same one later, is a new click.
  assert.equal(p.click("xp", true).did, "link");
  p.later(1500);
  assert.equal(p.click("xr", true).did, "link");
  const g = repeatGuard(1000);
  assert.deepEqual([g("a", 0), g("a", 999), g("b", 999), g("a", 1000)], [false, true, false, false]);
});

test("links without a card (Facebook, Threads, WhatsApp, Telegram, Save image) copy nothing", async () => {
  const env = fakeEnv();
  const p = page(check(), env);
  await p.s.source.promise;
  for (const channel of ["fb", "th", "wa", "tg", "img"]) {
    const { did, event } = p.click(channel, false);
    assert.equal(did, "link");
    assert.equal(event.prevented, 0);
  }
  await tick();
  assert.equal(env.writes.length, 0);
  assert.deepEqual(p.hints, []);
  assert.deepEqual(p.beacons.map((b) => b.channel), ["fb", "th", "wa", "tg", "img"]);
});

test("Copy image copies the card and stays on the page", async () => {
  const env = fakeEnv();
  const p = page(promise(), env);
  await p.s.source.promise;
  const { did, event } = p.click("ci");
  assert.equal(did, "copy-image");
  assert.equal(event.prevented, 1);
  await tick();
  assert.deepEqual(p.hints, ["Card image copied."]);
  const bad = page(promise(), fakeEnv({ write: () => Promise.reject(new Error("x")) }));
  await bad.s.source.promise;
  bad.click("ci");
  await tick();
  assert.match(bad.hints[0], /Save image/);
});

test("Share card: the PNG file, the share text and the link go to the phone's share sheet", async () => {
  const shared = [];
  const env = fakeEnv({ coarse: true, share: async (d) => void shared.push(d), canShare: (d) => d.files?.length === 1 });
  const blob = png();
  const file = shareableFile(blob, "outvoted-v-5.png", env);
  assert.equal(file.type, "image/png");
  assert.equal(file.name, "outvoted-v-5.png");
  assert.equal(canShareFiles(env), true);
  assert.equal(canShareFiles(fakeEnv()), false);
  const p = page(check(), env, { fetchFn: okFetch(blob) });
  await p.s.source.promise;
  const { did, event } = p.click("sh");
  assert.equal(shared.length, 1, "with the card ready the sheet opens inside the tap");
  assert.equal(did, "native");
  assert.equal(event.prevented, 1);
  await tick();
  assert.equal(shared.length, 1);
  assert.deepEqual(shared[0].files, [file]);
  assert.deepEqual(shared[0].files[0].parts, [blob]);
  assert.ok(shared[0].text.startsWith("“The SEC approved"));
  assert.ok(shared[0].text.endsWith(`${ORIGIN}/v/5?r=sh`));
  assert.deepEqual(p.outcomes, ["shared"]);
  assert.equal(env.opened.length, 0);
  // Closing the sheet is not an error; a real failure says so and opens nothing by itself.
  const ends = [["AbortError", "aborted", ""], ["NotAllowedError", "failed", "Could not open sharing here. Use Save image instead."]];
  for (const [name, outcome, hint] of ends) {
    const e2 = fakeEnv({ coarse: true, share: () => Promise.reject(new DOMException("x", name)), canShare: () => true });
    const q = page(check(), e2);
    await q.s.source.promise;
    q.click("sh");
    await tick();
    await tick();
    assert.deepEqual([q.outcomes, q.hints], [[outcome], [hint]]);
    assert.equal(e2.opened.length, 0);
  }
  // A card still on its way is waited for; if the tap is too old by then, a second tap works.
  let calls = 0;
  const e3 = fakeEnv({ coarse: true, share: () => (++calls === 1 ? Promise.reject(new DOMException("x", "NotAllowedError")) : Promise.resolve()), canShare: () => true });
  const slow = page(check(), e3, { eager: false });
  slow.click("sh");
  assert.equal(calls, 0);
  await tick();
  await tick();
  assert.deepEqual([slow.outcomes, slow.hints], [["retry"], ["The card is ready now. Tap Share card again."]]);
  slow.later(2000);
  slow.click("sh");
  assert.equal(calls, 2);
  await tick();
  assert.deepEqual(slow.outcomes, ["retry", "shared"]);
  // No card (fetch failed): an honest hint, no sheet.
  const none = page(check(), fakeEnv({ coarse: true, share: async () => assert.fail("no share"), canShare: () => true }), { fetchFn: async () => ({ ok: false }) });
  await none.s.source.promise.catch(() => {});
  none.click("sh");
  await tick();
  await tick();
  assert.match(none.hints[0], /Save image/);
  // Browsers that cannot share files never get the button's file.
  assert.equal(shareableFile(blob, "a.png", fakeEnv()), null);
  assert.equal(shareableFile(blob, "a.png", fakeEnv({ share: async () => {}, canShare: () => false })), null);
  const throws = () => {
    throw new Error("x");
  };
  assert.equal(shareableFile(blob, "a.png", fakeEnv({ share: async () => {}, canShare: throws })), null);
});

// ------------------------------------------------------------------ channels, tags, headers

test("channels fb and th are share codes everywhere channels are listed", () => {
  for (const list of [SHARE_CODES, SHARE_CHANNELS]) assert.deepEqual(list, ["xr", "xp", "fb", "th", "wa", "tg", "sh", "cp"]);
  assert.equal(channelOf("fb"), "fb");
  assert.equal(channelOf("sh"), "sh");
  assert.equal(channelOf("https://l.facebook.com/l.php"), "fb", "a visit that Facebook refers is the same channel");
  assert.equal(arrivalEvent({ search: "?r=fb", origin: ORIGIN }).channel, "fb");
  assert.equal(channelOf("th"), "th");
  for (const ref of ["https://www.threads.com/", "https://l.threads.com/", "https://www.threads.net/@a/post/b"]) assert.equal(channelOf(ref), "th", ref);
  assert.equal(channelOf("https://notthreads.com/"), "other");
  assert.equal(arrivalEvent({ search: "?r=th", origin: ORIGIN }).channel, "th");
  assert.equal(L("stats.channel.th"), "Threads");
  for (const c of SHARE_CODES) assert.notEqual(L(`stats.channel.${c}`), `stats.channel.${c}`, c);
});

test("Facebook reads the og: tags: type, url, title, description and image on checks and promises", () => {
  for (const item of [check({ gen: "s1" }), promise({ gen: "s1" }), promise({ gen: "s1", status: "OPEN", reasoning: "" })]) {
    const meta = itemMeta(item, { site: ORIGIN });
    for (const p of ["og:type", "og:url", "og:title", "og:description", "og:image", "og:image:width", "og:image:height", "og:site_name"]) {
      const m = meta.match(new RegExp(`<meta property="${p}" content="([^"]+)">`));
      assert.ok(m && m[1].trim(), `${item.kind} ${p}`);
    }
    assert.ok(meta.includes(`<meta property="og:url" content="${ORIGIN}/${item.kind}/${item.id}">`));
    assert.match(meta, new RegExp(`<meta property="og:image" content="${ORIGIN}/og/${item.kind}/${item.id}\\.png\\?s=[A-Z]+">`));
  }
});

test("headers: the page may fetch and show its own card and write to the clipboard, nothing wider", () => {
  const csp = pageCsp();
  assert.match(csp, /(^|; )img-src 'self' /);
  assert.match(csp, /(^|; )connect-src 'self'( https:\/\/[a-z0-9.-]+)?(;|$)/);
  assert.ok(!/facebook|fbcdn|threads|wa\.me|t\.me/.test(csp), "share sites are opened, never loaded");
  const res = withSecurityHeaders(new Response("<p>", { headers: { "content-type": "text/html" } }), new URL(`${ORIGIN}/v/5`));
  const pp = res.headers.get("permissions-policy");
  assert.match(pp, /clipboard-write=\(self\)/);
  assert.match(pp, /web-share=\(self\)/);
  assert.ok(!/clipboard-read/.test(pp));
  assert.match(pp, /camera=\(\)/);
});
