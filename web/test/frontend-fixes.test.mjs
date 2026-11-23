// Regression tests for the pre-launch bug hunt, frontend group: what the forms let through is what
// the Worker's relay accepts, a config that never loaded is not "switched off", a retry repeats
// the request its screen is about, a cut summary says so, and the stylesheet and page shell keep
// the small-phone and no-script fixes. Nothing here touches a network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};
Object.defineProperty(globalThis, "localStorage", { value: memoryStorage(), configurable: true, writable: true });
Object.defineProperty(globalThis, "sessionStorage", { value: memoryStorage(), configurable: true, writable: true });
Object.defineProperty(globalThis, "navigator", { value: { language: "en-GB", sendBeacon: () => true }, configurable: true, writable: true });

const { L, UI } = await import("../src/copy.js");
const { normalizeConfig } = await import("../src/api.js");
const { xStatusId, hasXPostLink, markCut, normalizeLink, CUT_MIN } = await import("../src/html.js");
const { checkAsk, renderHome, MIN_CLAIM } = await import("../src/views/home.js");
const { checkPromise, linkError, cleanLinks, renderPromises, lastDay, isoDay, MAX_LINK, MAX_PROOF_LINK, MAX_DEADLINE_DAYS } = await import("../src/views/promises.js");
const { renderPromise } = await import("../src/views/promise.js");
const { renderCheck } = await import("../src/views/check.js");
const { moreHtml, moreFailed, chipNote } = await import("../src/views/common.js");
const { shareBody, tweetLength, MAX_TWEET, LINK_LENGTH } = await import("../src/share.js");
const { writeRequest } = await import("../src/chain.js");
const { blockFor, blockedByConfig } = await import("../src/relay.js");
const { describe } = await import("../src/errors.js");
const { submitWrite, resubmit, draftIsFor } = await import("../src/submit.js");
const { draft } = await import("../src/store.js");
const { validateArgs } = await import("../worker/relay.js");

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const NOW = Date.parse("2026-11-20T12:00:00Z");
const DAY = 864e5;
const config = normalizeConfig({ site_origin: "https://outvoted.example", network: "studionet", contract: "0xC5d807ee4dbdA3678EB1a1082203550Fc1449262", gen: "s1" }, "https://outvoted.example");
const ctx = (extra = {}) => ({ L, config: { ...config, ...extra }, now: NOW });
const HASH_A = "0x" + "a1".repeat(32);
const HASH_B = "0x" + "b2".repeat(32);
const EM_DASH = String.fromCharCode(0x2014);

// ---------------------------------------------------------------- the deadline

test("a deadline more than 2 years away is refused by the form, with a sentence that says so", () => {
  const base = { raw: "ship version 1.0 of my project", proofUrl: "https://github.com/a/b/releases" };
  assert.equal(checkPromise({ ...base, deadline: "2031-01-01" }, NOW).error, "pf.err_deadline_far");
  assert.equal(checkPromise({ ...base, deadline: isoDay(NOW + (MAX_DEADLINE_DAYS + 1) * DAY) }, NOW).error, "pf.err_deadline_far");
  assert.ok(checkPromise({ ...base, deadline: lastDay(NOW) }, NOW).args, "the last day itself is fine");
  assert.ok(checkPromise({ ...base, deadline: isoDay(NOW) }, NOW).args, "today is fine");
  assert.equal(checkPromise({ ...base, deadline: isoDay(NOW - DAY) }, NOW).error, "pf.err_deadline");
  assert.equal(checkPromise({ ...base, deadline: "2027-02-30" }, NOW).error, "pf.err_deadline", "not a day of the calendar");
  // The contract and the Worker allow 731 days; the form stays inside that.
  assert.ok(MAX_DEADLINE_DAYS <= 731);
  assert.match(L("pf.err_deadline_far"), /2 years/);
  const html = renderPromises(ctx(), {}, NOW);
  assert.match(html, new RegExp(`<input id="pdate" type="date" min="${isoDay(NOW)}" max="${lastDay(NOW)}"`), "the date picker stops at the last day");
  assert.match(html, /id="pdate-hint">[^<]*2 years/, "and the hint under it names the limit");
});

// ---------------------------------------------------------------- links, as the relay takes them

test("links are sent with a lowercase scheme and refused when longer than the relay takes", () => {
  assert.equal(normalizeLink("  HTTPS://Example.com/x "), "https://Example.com/x");
  assert.deepEqual(cleanLinks(["Https://a.com/x", "", "  ", "https://b.org/y"]), ["https://a.com/x", "https://b.org/y"]);
  assert.equal(linkError(["Https://a.com/x"]), "", "accepted, and sent as https://");
  assert.equal(linkError(["http://a.com/x"]), "home.err_source");
  const long = `https://example.org/${"a".repeat(MAX_LINK)}`;
  assert.equal(linkError([long]), "home.err_source_long");
  assert.equal(linkError([long.slice(0, MAX_LINK)]), "");

  const base = { raw: "ship version 1.0 of my project", deadline: isoDay(NOW + 30 * DAY) };
  const upper = checkPromise({ ...base, proofUrl: "HTTPS://Example.com/x" }, NOW);
  assert.equal(upper.args[2], "https://Example.com/x");
  const longProof = checkPromise({ ...base, proofUrl: `https://example.org/${"a".repeat(600)}` }, NOW);
  assert.equal(longProof.error, "pf.err_proof_long");
  assert.match(L(longProof.error, longProof.vars), /500 characters/);

  // The fields carry the same limits.
  assert.match(renderPromises(ctx(), {}, NOW), new RegExp(`<input id="pproof" type="url" inputmode="url" maxlength="${MAX_PROOF_LINK}"`));
  assert.equal((renderHome(ctx()).match(new RegExp(`maxlength="${MAX_LINK}"[^>]*data-src`, "g")) || []).length, 3);
  const open = { kind: "p", id: 1, maker: "0xab12cd34ef56ab12cd34ef56ab12cd34ef56ab12", text: "I will ship version 1.0 of my app", proof_url: "https://github.com/a/b/releases", deadline: "2026-10-01", status: "OPEN", created_at: "2026-09-01T10:00:00Z" };
  assert.equal((renderPromise(open, ctx(), { now: NOW }).match(new RegExp(`maxlength="${MAX_LINK}"[^>]*data-extra`, "g")) || []).length, 2);
});

test("whatever the forms let through, the Worker's relay accepts (validateArgs)", () => {
  const promises = [
    { raw: "ship version 1.0 of my project", proofUrl: "HTTPS://GitHub.com/a/b/releases", deadline: lastDay(NOW), handle: "@Jack" },
    { raw: "I will publish the source code under an open licence", proofUrl: `https://example.org/${"a".repeat(MAX_PROOF_LINK - 20)}`, deadline: isoDay(NOW) },
  ];
  for (const p of promises) {
    const checked = checkPromise(p, NOW);
    assert.ok(checked.args, JSON.stringify(checked));
    assert.deepEqual(validateArgs("make_promise", checked.args), { ok: true, args: checked.args });
  }
  const asks = [
    { text: "The Great Wall is visible from the Moon", sources: ["Https://example.org/a", " https://example.org/b "] },
    { text: "https://x.com/jack/status/20", sources: [] },
    { text: "x.com/jack/status/20.", sources: [`https://example.org/${"a".repeat(MAX_LINK - 20)}`] },
  ];
  for (const a of asks) {
    const asked = checkAsk(a);
    assert.ok(asked.fn, JSON.stringify(asked));
    const args = [asked.subject, asked.sources, false];
    assert.deepEqual(validateArgs(asked.fn, args), { ok: true, args });
  }
  // What the form refuses is what the relay would have refused as bad_args.
  assert.equal(validateArgs("check_claim", ["The Great Wall is visible from the Moon", ["Https://example.org/a"], false]).ok, false);
  assert.equal(validateArgs("make_promise", ["", "I will ship version 1.0", `https://example.org/${"a".repeat(600)}`, "2027-01-01"]).ok, false);
  const extra = cleanLinks(["HTTPS://example.org/more"]);
  assert.equal(linkError(extra), "");
  assert.equal(validateArgs("settle_promise", [300001, extra], 300001).ok, true);
});

// ---------------------------------------------------------------- an X post link with other words

test("an X post link with other words around it is refused in the form, never sent as a typed claim", () => {
  for (const text of [
    "https://x.com/jack/status/20 look at this",
    "look https://x.com/jack/status/20",
    "is this true? twitter.com/jack/status/20",
    "https://x.com/jack/status/20\nhttps://x.com/jack/status/21",
    "see (https://mobile.x.com/i/web/status/20) please",
  ]) {
    assert.equal(xStatusId(text), "", text);
    assert.ok(hasXPostLink(text), text);
    assert.equal(checkAsk({ text }).error, "home.err_post_only", text);
  }
  assert.match(L("home.err_post_only"), /only its link/);
  // A link that kept the punctuation of the sentence it was copied from is still the post.
  for (const text of ["https://x.com/jack/status/20.", "(https://x.com/jack/status/20)".slice(1), "x.com/jack/status/20?s=20,", " https://twitter.com/jack/status/20 "]) {
    const asked = checkAsk({ text });
    assert.equal(asked.fn, "check_post", text);
    assert.equal(asked.subject, "https://x.com/i/status/20");
  }
  // Words that only mention the site are a claim like any other.
  for (const text of ["x.com/jack said the launch is on Friday", "netflix.com/status/20 shows the service is down today", "The CEO of X said the status of the deal is final"]) {
    assert.ok(!hasXPostLink(text), text);
    assert.equal(checkAsk({ text }).fn, "check_claim", text);
  }
  // The other rules of the form, unchanged.
  assert.equal(checkAsk({ text: "https://example.org/article" }).error, "home.err_link");
  assert.equal(checkAsk({ text: "too short" }).error, "home.err_short");
  assert.equal(checkAsk({ text: "The Great Wall is visible from the Moon", sources: ["https://x.com/a/status/1"] }).error, "home.err_x_link");
  // The relay counts characters, not UTF-16 units: six emoji are six characters.
  const emoji = String.fromCodePoint(0x1f600).repeat(6);
  assert.equal(emoji.length, 12);
  assert.ok(MIN_CLAIM === 12 && checkAsk({ text: emoji }).error === "home.err_short");
});

// ---------------------------------------------------------------- /api/config that never answered

test("a config that never loaded is 'no answer', not 'switched off': no banner, and the next submit asks again", async () => {
  const unloaded = () => ({ ...normalizeConfig({}), network: "bradbury", fees: true, studio: false });
  assert.equal(unloaded().loaded, false);
  assert.equal(blockedByConfig(unloaded()), "", "nothing is blocked before the config is known");
  await assert.rejects(writeRequest("check_claim", ["The Eiffel Tower is in Berlin", [], false], unloaded(), { relay: async () => assert.fail("nothing is sent") }), (e) => {
    const d = describe(e);
    assert.equal(d.code, "network");
    assert.equal(blockFor(d.code), "", "a failure of this request alone: the banner stays down");
    assert.ok(d.actions.includes("retry"));
    return true;
  });
  // A loaded config with a closed relay is still what it says.
  const closed = { ...unloaded(), loaded: true, relay: { enabled: true, open: false, reason: "daily_cap" } };
  await assert.rejects(writeRequest("check_claim", ["x".repeat(12), [], false], closed), (e) => e.code === "daily_cap");

  // submitWrite asks for the config once more before it decides anything from it.
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ hash: HASH_A }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const cfg = unloaded();
    let asked = 0;
    const blocked = [];
    const went = [];
    const c = {
      L, config: cfg, ready: Promise.resolve(cfg), toast: () => {}, navigate: (p) => went.push(p), setBlocked: (b) => blocked.push(b),
      loadConfig: async () => {
        asked++;
        Object.assign(cfg, { loaded: true, relay: { enabled: true, open: true, reason: "" } });
        return cfg;
      },
    };
    const errors = [];
    const hash = await submitWrite({ fn: "check_claim", args: ["The Eiffel Tower is in Berlin", [], false], preview: "x", back: "/" }, c, { onError: (d) => errors.push(d.code) });
    assert.equal(asked, 1);
    assert.equal(hash, HASH_A);
    assert.deepEqual(calls, ["/api/relay"]);
    assert.deepEqual([errors, blocked, went], [[], [], [`/t/${HASH_A}`]]);

    // The config still does not answer: a retryable error on the form, no banner, nothing sent.
    calls.length = 0;
    const cfg2 = unloaded();
    const c2 = { ...c, config: cfg2, ready: Promise.resolve(cfg2), loadConfig: async () => cfg2 };
    assert.equal(await submitWrite({ fn: "check_claim", args: ["The Eiffel Tower is in Berlin", [], false], preview: "x", back: "/" }, c2, { onError: (d) => errors.push(d.code) }), null);
    assert.deepEqual([errors, blocked, calls], [["network"], [], []]);
  } finally {
    globalThis.fetch = realFetch;
    draft.clear();
  }
  // The app wires it: one repeatable loader, handed to every page.
  const app = read("src/app.js");
  assert.match(app, /function loadConfig\(\)/);
  assert.match(app, /\n    loadConfig,\n/, "in the page context");
  assert.match(app, /state\.configReady = loadConfig\(\);/);
});

// ---------------------------------------------------------------- Load more

test("a next page that fails gives the Load more button back, enabled, with a line that says so", () => {
  assert.equal(moreHtml("", L), "");
  assert.equal(moreHtml(null, L, { failed: true }), "");
  const ok = moreHtml("300007", L);
  assert.match(ok, /^<button type="button" class="btn ghost small" data-next="300007">Load more<\/button>$/);
  const failed = moreHtml("300007", L, { failed: true });
  assert.ok(failed.startsWith(ok), "the same button, with the same cursor");
  assert.ok(!/disabled/.test(failed));
  assert.match(failed, /<p class="hint" role="status" data-more-note>Could not load more\. Try again\.<\/p>$/);
  // moreFailed() puts that row back (no document here, so no focus to keep).
  const row = { innerHTML: "<button disabled>", contains: () => false, querySelector: () => null };
  moreFailed(row, "300007", L);
  assert.equal(row.innerHTML, failed);
  moreFailed(null, "1", L);
  for (const f of ["home.js", "promises.js"]) {
    const src = read(`src/views/${f}`);
    assert.match(src, /else moreFailed\(more, before, L\);/, `${f} restores the button`);
    assert.match(src, /more\.innerHTML = moreHtml\(r\.data\.next, L\);/, f);
  }
});

// ---------------------------------------------------------------- Try again

test("a failure screen offers the draft only when it is that screen's request", async () => {
  const job = (text, over = {}) => ({ fn: "check_claim", args: [text, [], false], preview: text, back: "/", form: { text, sources: [] }, ...over });
  assert.equal(draftIsFor(null, HASH_A), false);
  assert.equal(draftIsFor(job("A"), ""), false);
  assert.equal(draftIsFor({ ...job("A"), hash: HASH_A }, HASH_A), true, "sent as this transaction");
  assert.equal(draftIsFor({ ...job("A"), hash: HASH_A.toUpperCase().replace("0X", "0x") }, HASH_A), true);
  assert.equal(draftIsFor({ ...job("B"), hash: HASH_B }, HASH_A), false, "another transaction");
  assert.equal(draftIsFor({ ...job("B"), hash: null }, HASH_A), false, "another request, refused before it was sent");
  assert.equal(draftIsFor({ ...job("A"), hash: null, retryOf: HASH_A }, HASH_A), true, "a refused retry of this one");
  assert.equal(draftIsFor({ ...job("A"), hash: null, retryOf: HASH_A }, HASH_B), false);

  // The sequence of the report: A was sent, then B was typed and refused; A's screen must not send B.
  const cfg = { ...normalizeConfig({}), network: "bradbury", fees: true, studio: false, loaded: true, relay: { enabled: true, open: true, reason: "" } };
  const realFetch = globalThis.fetch;
  const sent = [];
  let answer = () => ({ status: 429, body: { error: "visitor_limit" } });
  globalThis.fetch = async (url, init = {}) => {
    sent.push(JSON.parse(init.body).args[0]);
    const a = answer();
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  };
  const c = { L, config: cfg, ready: Promise.resolve(cfg), toast: () => {}, navigate: () => {}, setBlocked: () => {} };
  try {
    draft.set({ ...job("claim A is twelve chars"), kind: "v", hash: HASH_A });
    assert.equal(await submitWrite(job("claim B is another one"), c), null, "B is refused");
    assert.equal(draft.get().hash, null);
    assert.equal(draft.get().retryOf, null);
    assert.equal(draftIsFor(draft.get(), HASH_A), false, "A's failure screen has no Try again for B");
    sent.length = 0;
    assert.equal(resubmit(c, {}, HASH_A), null, "and a click that got through sends nothing");
    assert.deepEqual(sent, []);

    // A retry from A's own screen keeps belonging to it when it is refused too.
    draft.set({ ...job("claim A is twelve chars"), kind: "v", hash: HASH_A });
    assert.equal(await resubmit(c, {}, HASH_A), null);
    assert.deepEqual(sent, ["claim A is twelve chars"]);
    assert.deepEqual([draft.get().hash, draft.get().retryOf], [null, HASH_A]);
    assert.equal(draftIsFor(draft.get(), HASH_A), true, "Try again is still offered there (after a reload too)");
    assert.equal(draftIsFor(draft.get(), HASH_B), false);
    // And once it goes through, the draft is the new transaction's.
    answer = () => ({ status: 200, body: { hash: HASH_B } });
    assert.equal(await resubmit(c, {}, HASH_A), HASH_B);
    assert.equal(draftIsFor(draft.get(), HASH_B), true);
    assert.equal(draftIsFor(draft.get(), HASH_A), false);
  } finally {
    globalThis.fetch = realFetch;
    draft.clear();
    localStorage.removeItem("verdict.pending");
  }
  const tx = read("src/views/tx.js");
  assert.match(tx, /const dr = draftIsFor\(saved, hash\) \? saved : null;/);
  assert.match(tx, /const canRetry = !!dr;/);
  assert.match(tx, /\}, hash\);/, "the retry names the transaction it repeats");
});

// ---------------------------------------------------------------- a cut summary

test("a summary the contract cut at a word ends in an ellipsis on the page and in the share text", () => {
  const cut = "The Great Wall is not visible from the Moon with the naked eye; it is barely visible from low Earth orbit under ideal";
  assert.ok([...cut].length > CUT_MIN);
  assert.equal(markCut(cut), `${cut}…`);
  assert.equal(markCut(`${cut},`), `${cut}…`);
  for (const whole of [`${cut} conditions.`, `${cut} conditions!`, `${cut} conditions?"`, `${cut}…`, "Gabriel García Márquez won the Nobel Prize in Literature in 1982", "", "Short."]) {
    assert.equal(markCut(whole), whole, whole);
  }
  const item = { kind: "v", id: 300001, claim: "The Great Wall of China is visible from the Moon", verdict: "FALSE", summary: `False: ${cut}`, reasoning: "", sources: [], created_at: "2026-11-07T10:00:00Z", provisional: false };
  const page = renderCheck(item, ctx());
  assert.ok(page.includes(`<p class="summary">${cut}…</p>`));
  const body = shareBody(item);
  assert.ok(body.endsWith("under ideal…"), body);
  assert.ok(tweetLength(body) <= MAX_TWEET - LINK_LENGTH - 1);
  const whole = renderCheck({ ...item, summary: "False: The SEC has not approved a spot Solana ETF." }, ctx());
  assert.ok(whole.includes('<p class="summary">The SEC has not approved a spot Solana ETF.</p>'));
});

// ---------------------------------------------------------------- Provisional, in words; the proof label

test("what Provisional means is a visible line, not only a tooltip; a settled promise says Proof", () => {
  const tip = L("chip.provisional_tip");
  assert.equal(chipNote({ provisional: true }, L), `<p class="hint chip-note" data-chip-note>${tip}</p>`);
  assert.equal(chipNote({ provisional: false }, L), "");
  const check = { kind: "v", id: 7, claim: "A claim of some length", verdict: "TRUE", summary: "True: yes.", sources: [], created_at: "2026-11-20T10:00:00Z" };
  const prov = renderCheck({ ...check, provisional: true }, ctx());
  assert.ok(prov.indexOf("data-chip-note") > prov.indexOf('class="chips"'), "under the chips");
  assert.ok(prov.includes(`data-chip-note>${tip}</p>`));
  assert.ok(!renderCheck({ ...check, provisional: false }, ctx()).includes("data-chip-note"));
  assert.match(read("src/views/check.js"), /querySelector\("\[data-chip-note\]"\)\?\.remove\(\)/, "gone when the chip turns Final");

  const p = { kind: "p", id: 2, maker: "0xab12cd34ef56ab12cd34ef56ab12cd34ef56ab12", text: "I will ship version 1.0 of my app", proof_url: "https://github.com/a/b/releases", deadline: "2026-12-31", status: "OPEN", created_at: "2026-11-08T10:00:00Z" };
  const open = renderPromise(p, ctx(), { now: NOW });
  assert.ok(open.includes('<h2 class="k">Proof will be at</h2>'));
  assert.ok(!open.includes("data-chip-note"), "an open promise has no Provisional chip");
  for (const status of ["KEPT", "BROKEN", "UNCLEAR"]) {
    const done = renderPromise({ ...p, status, provisional: true, reasoning: "Kept: The release page shows version 1.0.", settled_at: "2026-11-19T10:00:00Z" }, ctx(), { now: NOW });
    assert.ok(done.includes('<h2 class="k">Proof</h2>'), status);
    assert.ok(!done.includes("Proof will be at"), status);
    assert.ok(done.includes(`data-chip-note>${tip}</p>`), status);
  }
});

// ---------------------------------------------------------------- the stylesheet and the page shell

test("small phones: long verdict words fit, row stamps are 12px, server-rendered text wraps", () => {
  const css = read("public/styles.css");
  const rule = (sel) => {
    const i = css.indexOf(`\n${sel} {`);
    assert.ok(i >= 0, `rule ${sel}`);
    return css.slice(i, css.indexOf("}", i));
  };
  // "Unclear" at the 84px floor is 297px wide and a 320px phone has 280px: it gets the smaller size.
  assert.match(rule(".v-MISLEADING .label, .p-OPEN .label, .p-UNCLEAR .label"), /font-size: clamp\(52px, 15vw, 160px\)/);
  for (const sel of [".ssr-misleading", ".ssr-open", ".ssr-unclear"]) assert.match(rule(sel), /font-size: clamp\(52px, 15vw, 160px\)/, sel);
  assert.match(rule(".tag, .state"), /font: 800 12px\/1 var\(--sans\)/);
  assert.match(rule("article.ssr p, article.ssr ul, article.ssr ol"), /overflow-wrap: anywhere/);
  assert.match(css, /@media \(max-width: 400px\) \{ \.flow \.tall \.d-num, \.flow \.tall \.d-desc, \.flow \.tall \.d-looplabel \{ font-size: 15\.5px; \} \}/);
  assert.match(rule(".result .chip-note"), /margin/);
});

test("the shell says so when its script never starts, without any inline script", () => {
  const html = read("public/index.html");
  const css = read("public/styles.css");
  const line = '<p class="noscript boot-fail" id="boot-fail">This page has not loaded yet. If it stays empty, reload it or try another browser.</p>';
  assert.equal(html.split(line).length - 1, 1);
  assert.ok(html.indexOf(line) > html.indexOf('<main id="app"><!--ssr--></main>'), "after <main>, so the sibling rule reaches it");
  assert.ok(html.indexOf(line) < html.indexOf('<footer class="foot">'));
  // Shown only while <main> is empty, and only after a wait; hidden where <noscript> already speaks.
  assert.match(css, /\n\.boot-fail \{ display: none; \}/);
  assert.match(css, /\n#app:empty ~ \.boot-fail \{ display: block; animation: boot-wait 6s step-end; \}/);
  assert.match(css, /@keyframes boot-wait \{ from, to \{ visibility: hidden; \} \}/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ #app:empty ~ \.boot-fail \{ animation: boot-wait 6s step-end !important; \} \}/, "the wait survives the reduced-motion reset");
  assert.ok(html.includes("<noscript><style>.boot-fail { display: none !important; }</style></noscript>"));
  // The page's Content-Security-Policy (script-src 'self') runs no inline handler or inline script.
  assert.ok(!/\son[a-z]+\s*=/i.test(html), "no inline event handler");
  assert.equal((html.match(/<script\b/g) || []).length, 1);
  assert.ok(!line.includes(EM_DASH));
});

test("the new strings: plain English, no em dash", () => {
  for (const k of ["load_more_failed", "home.err_post_only", "home.err_source_long", "pf.deadline_limit", "pf.err_deadline_far", "pf.err_proof_long", "promise.proof_done"]) {
    assert.ok(typeof UI[k] === "string" && UI[k].trim(), k);
    assert.ok(!UI[k].includes(EM_DASH), k);
  }
});
