// The pages render as plain HTML strings, so their content is checked here without a browser:
// the result page (BN-05 (4), BN-07 (4), BN-11 (4)), promise pages (BN-17), the form's
// accessibility attributes (BN-18 (6)), stats (BN-12 (5)) and How it works (BN-05 (6)).
// The site is English only and its name is PRODUCT_NAME (web/shared/copy.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { L, EXAMPLES, TEMPLATES, PRODUCT_NAME, CODE_PREFIX, SEATS_MAX, verifyCode } from "../src/copy.js";
import { normalizeConfig } from "../src/api.js";
import { renderCheck, linkCites, liveDiff } from "../src/views/check.js";
import { renderPromise, isMakerOf, withResult, cooldownMs, cooldownLeft } from "../src/views/promise.js";
import { renderHome, renderFound, renderMine, MAX_CLAIM } from "../src/views/home.js";
import { renderPromises, promiseText, normalizeHandle } from "../src/views/promises.js";
import { renderPanel, noteText, timelineText } from "../src/views/panel.js";
import { renderStats, perDayChart, normalizeMetrics } from "../src/views/stats.js";
import { renderHow, EXAMPLE_TX, EXAMPLE_ROUNDS, EXAMPLE_JURY } from "../src/views/how.js";
import { renderWait, renderFailure, clock, ingestOutcome } from "../src/views/tx.js";
import { renderRemovedList, renderNotFound } from "../src/views/removed.js";
import { feedItem, recheckOption, removedHtml, fromBoot } from "../src/views/common.js";
import { describe as describeError, AppError } from "../src/errors.js";
import { listPending } from "../src/store.js";
import * as homeView from "../src/views/home.js";
import * as promisesView from "../src/views/promises.js";
import * as txView from "../src/views/tx.js";
import { jury } from "../worker/jury.js";
import { noEmDash as dropEmDash, isXLink } from "../src/html.js";

// Browser storage and the beacon, in memory (node --test runs each file in its own process).
const memoryStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};
Object.defineProperty(globalThis, "localStorage", { value: memoryStorage(), configurable: true, writable: true });
const beacons = [];
// A browser set to another language: the pages must stay English all the same.
Object.defineProperty(globalThis, "navigator", {
  value: { language: "de-DE", languages: ["de-DE", "de"], sendBeacon: (url, blob) => (beacons.push(blob), true) },
  configurable: true,
  writable: true,
});
const sentBeacons = async () => Promise.all(beacons.splice(0).map(async (b) => JSON.parse(await b.text())));

const NOW = Date.parse("2026-11-09T12:00:00Z");
const config = normalizeConfig(
  { site_origin: "https://outvoted.example", explorer: "https://explorer-studio.genlayer.com", contract: "0xC5d807ee4dbdA3678EB1a1082203550Fc1449262", gen: "s1" },
  "https://outvoted.example"
);
const ctx = (extra = {}) => ({ L, config: { ...config, ...extra }, now: NOW });

const seat = (role, vote, o = {}) => ({ role, vote, disagreed_at: null, note: null, setup: null, ...o });
const JURY = {
  agreed: 3, disagreed: 1, not_needed: 1, timed_out: 0, errors: 0, voted: 4, seats: 5, rounds_count: 2, rotations: 1,
  rounds: [
    { result: "rejected", seats: [seat("proposer", "disagreed"), seat("validator", "disagreed"), seat("validator", "disagreed"), seat("validator", "not_needed"), seat("validator", "not_needed")] },
    {
      result: "accepted",
      seats: [
        seat("proposer", "agreed", { note: "VJ2:FALSE:1", setup: "policy:prd-minimax" }), seat("validator", "agreed"), seat("validator", "agreed"),
        seat("validator", "not_needed"), seat("validator", "disagreed", { disagreed_at: "verdict", note: "VJ2:UNVERIFIABLE:0" }),
      ],
    },
  ],
};
const CHECK = {
  kind: "v", id: 5, gen: "s1", post_id: "1851234567890123456", post_url: "https://x.com/i/status/1851234567890123456", author: "examplenews",
  lang: "en", claim: "The SEC approved a spot Solana ETF on 3 November 2026", verdict: "FALSE", confidence: "high",
  summary: "False: The SEC has not approved a spot Solana ETF.", reasoning: "Coverage reports a delay [N1], not an approval [N9].",
  sources: [{ id: "N1", title: "SEC delays decision", outlet: "Reuters", url: "https://www.reuters.com/x" }], evidence_count: 4,
  flags: { has_media: true, truncated: false }, prev_id: 2, requested_by: "0xab", created_at: "2026-11-07T10:00:00Z", extra: {},
  tx_hash: "0x" + "ab".repeat(32), jury: JURY, provisional: false, requests: 14, reviewed: true, explorer_url: "https://explorer-studio.genlayer.com/tx/0xabab",
};
const MAKER = "0xab12cd34ef56ab12cd34ef56ab12cd34ef56ab12";
const CODE = `${CODE_PREFIX}-1-ab12cd`; // the Worker's verify_code, as the contract makes it
const OPEN = {
  kind: "p", id: 1, gen: "s1", maker: MAKER, handle: "builderjane", handle_verified: false, text: "I will ship version 1.0 of my app",
  proof_url: "https://github.com/builderjane/app/releases", deadline: "2026-12-31", status: "OPEN", reasoning: "", evidence_urls: [],
  created_at: "2026-11-08T10:00:00Z", last_try_at: "", last_result: "", settled_at: "", extra: {}, verify_code: CODE,
  jury: null, provisional: false,
};
const noEmDash = (html) => assert.ok(!html.includes("—"), "em dash in rendered page");
// English only: no lang attribute switches part of a page to another language, and the old
// product name never shows.
const englishOnly = (html) => {
  assert.ok(!/\slang=/.test(html), "no lang attribute inside the page");
  assert.ok(!/\bVerdict\b/.test(html), "the product is called PRODUCT_NAME");
};

test("a result shows the quoted claim, then the label, then the summary without its label", () => {
  const html = renderCheck(CHECK, ctx());
  const iClaim = html.indexOf("“The SEC approved a spot Solana ETF on 3 November 2026”");
  const iLabel = html.indexOf(">False</h1>");
  const iSummary = html.indexOf("What the evidence shows");
  assert.ok(iClaim > 0 && iClaim < iLabel && iLabel < iSummary, "claim, label, summary order");
  assert.ok(html.includes(">The SEC has not approved a spot Solana ETF.<"));
  assert.ok(html.includes("Second opinion"));
  assert.ok(html.includes("AI generated assessment, can be wrong · as of 7 Nov 2026 · independent app built on GenLayer"));
  assert.ok(html.includes(">Final<"));
  assert.ok(renderCheck({ ...CHECK, provisional: true }, ctx()).includes(">Provisional<"));
  // The small stamp in the head repeats the answer for the eye only; the h1 stays the one verdict in text.
  assert.equal(html.split('class="stamp band-stamp"').length - 1, 1);
  assert.match(html, /<span class="stamp band-stamp" aria-hidden="true">[^<]+<\/span>/);
  assert.match(renderPromise(OPEN, ctx(), { now: NOW }), /<span class="stamp band-stamp" aria-hidden="true">[^<]+<\/span>/);
  assert.ok(html.includes("14 people asked"));
  assert.ok(html.includes('href="/v/2"'), "links to the earlier check");
  assert.ok(!html.includes("examplenews"), "no author handle on our own page text");
  assert.ok(html.includes('href="#src-N1"') && !html.includes('href="#src-N9"'), "only known evidence ids become links");
  noEmDash(html);
  englishOnly(html);
});

test("the panel: vote line, one row per seat, dissent in words, notes labelled, timeline and links", () => {
  const html = renderPanel(CHECK, ctx());
  assert.ok(html.includes("3 of 4 GenLayer validators agreed · 1 disagreed · 1 not needed · 2 rounds"));
  const finalRound = html.slice(html.indexOf("Votes in the final round"), html.indexOf("<details"));
  assert.equal((finalRound.match(/<li class="seat/g) || []).length, 5, "one row per seat of the final round");
  assert.ok(html.includes("<summary>Votes in round 1</summary>"), "the earlier round stays visible");
  assert.equal((html.match(/<li class="seat/g) || []).length, 10);
  assert.ok(html.includes("disagreed with the verdict"));
  assert.ok(html.includes("Validator&#39;s note: False, claim wording accepted"));
  assert.ok(html.includes("reported by the validator, not checked by consensus"));
  assert.ok(html.includes("Round 1: proposal rejected → new proposer → Round 2: accepted"));
  assert.ok(html.includes("https://explorer-studio.genlayer.com/tx/0xabab"));
  assert.ok(html.includes("/address/0xC5d807ee4dbdA3678EB1a1082203550Fc1449262"));
  assert.ok(html.includes("some may end up using the same one"));
  assert.ok(!html.includes("policy:prd-minimax"), "model setups stay hidden by default");
  assert.ok(renderPanel(CHECK, ctx({ show_model_setup: true })).includes("Configured setup: policy:prd-minimax"));
  const none = renderPanel({ ...CHECK, jury: null }, ctx());
  assert.ok(none.includes("Checked by GenLayer validators (test network)"));
});

test("validator notes and the round timeline read plainly", () => {
  assert.equal(noteText("VJ2:FALSE:1", L), "False, claim wording accepted");
  assert.equal(noteText("VJ2:UNVERIFIABLE:0", L), "Not enough evidence, claim wording questioned");
  assert.equal(noteText("VJ2:ERR", L), "the validator reported an error");
  assert.equal(noteText("VJ2:KEPT:1", L), "Kept", "settle notes carry no claim wording");
  assert.equal(noteText("VJ2:NOT_YET:1", L), "Not yet");
  assert.equal(noteText("VJ2:MISMATCH:0", L), "the proposal did not match its own reading");
  assert.equal(noteText("VJ2:VERIFIED:1", L), "the post matched");
  assert.equal(noteText("VJ2:OK:0", L), "found no problem with the request");
  assert.equal(noteText("VJ2:post_unavailable:1", L), "could not read the post");
  // The known outcomes about the claim itself, as contracts/outvoted.py prints them.
  assert.equal(noteText("VJ2:not_checkable:0", L), "found nothing checkable");
  assert.equal(noteText("VJ2:forecast:1", L), "found a prediction");
  assert.equal(noteText("VJ2:not_english:1", L), "found the claim was not in English");
  assert.equal(noteText("VJ2:not_english:0", L), "found the claim was not in English", "the second field only says whether it matched the leader");
  assert.equal(noteText(null, L), "");
  assert.equal(timelineText([{ result: "rejected" }, { result: "accepted" }], L), "Round 1: proposal rejected → new proposer → Round 2: accepted");
});

// An English claim that names a person from another language is English. Here the first proposer
// wrongly found it was not, the other validators disagreed, and a new proposer checked it.
test("the panel shows a validator's not-in-English note in the round it came from", () => {
  const ok = (role) => seat(role, "agreed", { note: "VJ2:TRUE:1" });
  const rounds = [
    {
      result: "rejected",
      seats: [
        seat("proposer", "agreed", { note: "VJ2:not_english:1" }), seat("validator", "disagreed", { note: "VJ2:OK:0" }),
        seat("validator", "disagreed", { note: "VJ2:OK:0" }), seat("validator", "disagreed", { note: "VJ2:OK:0" }), seat("validator", "not_needed"),
      ],
    },
    { result: "accepted", seats: [ok("proposer"), ok("validator"), ok("validator"), seat("validator", "not_needed"), seat("validator", "not_needed")] },
  ];
  const item = {
    ...CHECK, post_id: "", post_url: "", author: "", claim: "Gabriel García Márquez won the Nobel Prize in Literature in 1982", verdict: "TRUE",
    summary: "True: He was awarded the 1982 Nobel Prize in Literature.", prev_id: 0,
    jury: { agreed: 3, disagreed: 0, not_needed: 2, timed_out: 0, errors: 0, voted: 3, seats: 5, rounds_count: 2, rotations: 1, rounds },
  };
  const html = renderPanel(item, ctx());
  const earlier = html.slice(html.indexOf("<details"), html.indexOf("</details>"));
  assert.ok(earlier.includes("Validator&#39;s note: found the claim was not in English"), earlier);
  assert.ok(earlier.includes("Validator&#39;s note: found no problem with the request"));
  const final = html.slice(html.indexOf("Votes in the final round"), html.indexOf("<details"));
  assert.ok(final.includes("Validator&#39;s note: True, claim wording accepted") && !final.includes("not in English"));
  assert.ok(html.includes("Round 1: proposal rejected → new proposer → Round 2: accepted"));
  // The page quotes the typed claim as it was accepted, names with their letters.
  assert.ok(renderCheck(item, ctx()).includes("“Gabriel García Márquez won the Nobel Prize in Literature in 1982”"));
  noEmDash(html);
  englishOnly(html);
});

test("share buttons for an X-post check: Reply on X first, in one order for everyone", () => {
  const html = renderCheck(CHECK, ctx());
  const share = html.slice(html.indexOf('class="share"'));
  const order = [...share.matchAll(/data-share="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, CHECK.verdict === "FALSE" || CHECK.verdict === "MISLEADING"
    ? ["xr", "sh", "xp", "fb", "th", "wa", "tg", "ci", "img", "cp"]
    : ["sh", "xp", "xr", "fb", "th", "wa", "tg", "ci", "img", "cp"]);
  assert.ok(share.includes("in_reply_to=1851234567890123456"));
  // The saved card is named after the product (PRODUCT_NAME), never the old name.
  const slug = PRODUCT_NAME.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  assert.ok(share.includes(`download="${slug}-v-5.png"`), share);
  assert.ok(!/download="verdict-/.test(share));
  const typed = renderCheck({ ...CHECK, post_id: "", post_url: "" }, ctx());
  assert.ok(!typed.includes('data-share="xr"'));
});

test("an item recorded with another language reads exactly like an English one", () => {
  // Items mirrored from before the site went English only may still carry another lang.
  assert.equal(renderCheck({ ...CHECK, lang: "es" }, ctx()), renderCheck(CHECK, ctx()));
  assert.equal(renderPromise({ ...OPEN, lang: "fr" }, ctx(), { now: NOW }), renderPromise(OPEN, ctx(), { now: NOW }));
  assert.equal(feedItem({ ...CHECK, lang: "de" }, L), feedItem(CHECK, L));
  const html = renderCheck({ ...CHECK, lang: "es" }, ctx());
  assert.ok(html.includes(">False</h1>") && html.includes("What the evidence shows"));
  englishOnly(html);
});

test("a source headline with an em dash shows a comma instead; the stored title is unchanged", () => {
  // Live check 1 on studionet cites a CNBC headline with an em dash.
  const D = String.fromCharCode(0x2014);
  const title = `Twitter is now owned by Elon Musk ${D} here's a brief history`;
  const item = { ...CHECK, sources: [{ id: "N1", title, outlet: "CNBC", url: "https://www.cnbc.com/x" }] };
  const html = renderCheck(item, ctx());
  noEmDash(html);
  assert.ok(html.includes(">Twitter is now owned by Elon Musk, here&#39;s a brief history</a>"));
  assert.equal(item.sources[0].title, title, "the item is not changed");
  assert.equal(dropEmDash(`${D} Lead ${D} and${D}tail ${D}`), "Lead, and, tail");
  const en = String.fromCharCode(0x2013);
  assert.equal(dropEmDash(`Title ${en} Outlet`), `Title ${en} Outlet`, "en dashes stay");
  assert.equal(dropEmDash(undefined), "");
});

test("second panel: wait an hour, then a second panel, then after 24 hours a fresh check", () => {
  assert.deepEqual(recheckOption({ created_at: new Date(NOW - 10 * 60e3).toISOString() }, NOW), { mode: "wait", minutes: 50 });
  assert.equal(recheckOption({ created_at: new Date(NOW - 2 * 3600e3).toISOString() }, NOW).mode, "second");
  assert.equal(recheckOption({ created_at: new Date(NOW - 2 * 3600e3).toISOString(), verdict: "UNVERIFIABLE" }, NOW).mode, "fresh");
  assert.equal(recheckOption({ created_at: new Date(NOW - 25 * 3600e3).toISOString() }, NOW).mode, "fresh");
  const fresh = renderCheck({ ...CHECK, created_at: new Date(NOW - 2 * 3600e3).toISOString() }, ctx());
  assert.ok(fresh.includes("Disagree? Ask a second panel"));
  const soon = renderCheck({ ...CHECK, created_at: new Date(NOW - 10 * 60e3).toISOString() }, ctx());
  assert.ok(soon.includes("A second panel can be asked 1 hour after the last check (in 50 min)."));
  assert.ok(!renderCheck({ ...CHECK, gen: "s0" }, ctx()).includes('data-act="second"'), "no second panel on an older contract generation");
  const found = renderFound({ ...CHECK, created_at: new Date(NOW - 2 * 3600e3).toISOString() }, ctx(), NOW);
  assert.ok(found.includes("Already checked") && found.includes("14 people asked") && found.includes('data-mode="second"'));
});

test("unverified handles never show; the maker gets the code, a prefilled post and I posted it", () => {
  const visitor = renderPromise(OPEN, ctx(), { maker: false, now: NOW });
  assert.ok(visitor.includes("Unverified · 0xab12…ab12"));
  // The proof link is the maker's own choice (here a GitHub page under their name); the handle
  // itself must not appear anywhere else.
  const withoutProof = visitor.split(OPEN.proof_url).join("");
  assert.ok(!withoutProof.includes("builderjane"), "the unverified handle is hidden from visitors");
  assert.ok(visitor.includes("Due in 52 days"));
  assert.ok(visitor.includes("Before the deadline, only the person who made this promise can ask for a check."));
  assert.ok(!visitor.includes("I did it: check now"));
  const maker = renderPromise(OPEN, ctx(), { maker: true, now: NOW });
  assert.equal(verifyCode(OPEN), CODE);
  assert.ok(maker.includes("Verify your X handle") && maker.includes(CODE));
  assert.ok(maker.includes(`https://x.com/intent/tweet?text=${CODE}+%C2%B7+My+public+promise`), "the code comes first");
  assert.ok(!maker.includes("verdict-"), "the code carries CODE_PREFIX, not the old name");
  assert.ok(maker.includes("I posted it: paste the link to your post"));
  assert.ok(maker.includes("I did it: check now"));
  const late = renderPromise({ ...OPEN, deadline: "2026-11-01" }, ctx(), { maker: false, now: NOW });
  assert.ok(late.includes("Check it now") && late.includes("The deadline passed 8 days ago"));
  const cooling = renderPromise({ ...OPEN, deadline: "2026-11-01", last_try_at: new Date(NOW - 10 * 60e3).toISOString(), last_result: "UNCLEAR" }, ctx(), { maker: false, now: NOW });
  assert.ok(cooling.includes("Checked less than an hour ago"));
  assert.ok(cooling.includes("unclear. The promise stays open until 14 days after the deadline."));
  noEmDash(maker);
  englishOnly(maker);
});

test("a settled promise with a verified handle", () => {
  const kept = { ...OPEN, handle: "shipfast", handle_verified: true, status: "KEPT", reasoning: "Kept: the signup page is live.", settled_at: "2026-11-05T09:00:00Z", jury: JURY };
  const html = renderPromise(kept, ctx(), { maker: false, now: NOW, note: { result: "KEPT" } });
  assert.ok(html.includes("@shipfast promised") && html.includes(">Kept</h1>"));
  assert.ok(html.includes("Result of this check: Kept."));
  assert.ok(html.includes(">the signup page is live.<"), "the reasoning is shown without its label");
  assert.ok(html.includes("as of 5 Nov 2026"));
  assert.ok(html.includes("/p/1?s=KEPT"), "settled promises are shared with ?s=");
  assert.ok(!html.includes("I did it"));
  assert.equal(isMakerOf(OPEN, { address: MAKER.toUpperCase().replace("0X", "0x") }), true);
  assert.equal(isMakerOf(OPEN, { address: "0x1", mine: [1] }), true);
  assert.equal(isMakerOf(OPEN, { address: "0x1", mine: [2] }), false);
});

test("the home form is labelled and described, with URL keyboards for links (BN-18 (6))", () => {
  const html = renderHome(ctx());
  assert.equal(MAX_CLAIM, 400, "the contract keeps 400 characters of a typed claim");
  assert.ok(html.includes('maxlength="400"'));
  assert.ok(html.includes('<label class="vh" for="q">'));
  assert.ok(html.includes('aria-describedby="q-hint"'));
  assert.ok(html.includes('enterkeyhint="go"'));
  assert.equal((html.match(/inputmode="url"/g) || []).length, 3);
  assert.ok(html.includes('<label class="vh" for="src3">'));
  assert.ok(html.includes(">Check a claim</h1>") && html.includes(">Ask the panel</button>"));
  // The example chips: the English examples, the same for every visitor.
  assert.equal((html.match(/data-ex="/g) || []).length, EXAMPLES.length);
  assert.ok(html.includes('data-ex="The Great Wall of China is visible from the Moon with the naked eye"'));
  englishOnly(html);
  assert.ok(renderHome(ctx(), { pasteHint: true }).includes('aria-describedby="q-paste q-hint"'));
  const mine = renderMine([{ hash: "0x1", fn: "check_claim", preview: "Humans only use 10%" }, { hash: "0x2", fn: "make_promise", done: true, kind: "p", id: 4 }], { "0x1": "COMMITTING" }, L);
  assert.ok(mine.includes("Being checked") && mine.includes('href="/t/0x1"') && mine.includes('href="/p/4"'));
});

test("promise form helpers and templates", () => {
  assert.equal(promiseText("ship v1 of my app"), "I will ship v1 of my app");
  assert.equal(promiseText("I will ship"), "I will ship");
  assert.equal(promiseText("  launch   my app "), "I will launch my app");
  assert.equal(normalizeHandle("@Jane_Doe"), "Jane_Doe");
  assert.equal(normalizeHandle("https://x.com/jane?s=1"), "jane");
  const html = renderPromises(ctx(), {}, NOW);
  for (const t of ["ship", "launch", "publish"]) assert.ok(html.includes(`data-tpl="${t}"`));
  assert.ok(html.includes('min="2026-11-09"') && html.includes('value="2026-12-09"'));
  // The proof field says what counts as proof (docs/design-refresh.md section 8): the page where the
  // finished result will show, with an example link that is such a page.
  assert.ok(html.includes('placeholder="https://github.com/you/project/releases" aria-describedby="pproof-hint pproof-tpl"'));
  assert.ok(html.includes("The page where the finished result will show: a GitHub release, an app store listing, a changelog page, a published article."));
  assert.ok(html.includes("An encyclopedia article, or a home page that does not show the result, is not proof."));
  assert.ok(!/wikipedia/i.test(html), "the form names no encyclopedia as an example");
  // A template's note (third-party proof is stronger) sits right under that hint and describes the field too.
  assert.match(html, /<p class="hint" id="pproof-hint">[^<]+<\/p>\s*<p class="hint" id="pproof-tpl" data-tpl-proof hidden><\/p>/);
  assert.match(L("promises.weaker"), /weaker than third-party proof/);
  // the two sentences of a template's note are two sentences
  assert.equal(L("tpl.proof_label", { proof: L("tpl.ship.proof") }), "Good proof: A GitHub release page.");
  assert.equal(TEMPLATES.length, 3);
  for (const t of TEMPLATES) assert.match(t.proof, /^https:\/\/[a-z.-]+\/[a-z/-]+$/, "a template's example link is a page, not a bare site");
});

test("the vote is drawn in the band: one pip per validator beside the short vote line", () => {
  const pips = (html) => (html.match(/<p class="tally">.*?<\/p>/s) || [""])[0];
  const html = renderCheck(CHECK, ctx());
  assert.equal(pips(html), '<p class="tally"><span class="pips" aria-hidden="true"><i class="pip-yes"></i><i class="pip-yes"></i><i class="pip-yes"></i><i class="pip-no"></i><i class="pip-idle"></i></span><span class="tally-line">3 of 4 validators agreed</span></p>');
  assert.ok(html.indexOf('class="label"') < html.indexOf('class="tally"') && html.indexOf('class="tally"') < html.indexOf('class="chips"'), "between the label and the chips");
  // The classes are not "yes", "no" or "skip" (.skip is the skip link).
  assert.ok(!/class="(?:yes|no|skip)"/.test(html));
  // No jury recorded, no counted vote or an empty panel: no row.
  assert.equal(pips(renderCheck({ ...CHECK, jury: null }, ctx())), "");
  assert.equal(pips(renderCheck({ ...CHECK, jury: { ...JURY, agreed: undefined } }, ctx())), "");
  assert.equal(pips(renderCheck({ ...CHECK, jury: { ...JURY, agreed: 0, disagreed: 0, not_needed: 0, voted: 0 } }, ctx())), "");
  // A panel too large to draw in a row (the share card's limit, SEATS_MAX): the sentence without pips.
  assert.equal(pips(renderCheck({ ...CHECK, jury: { ...JURY, agreed: 7, disagreed: 2, not_needed: 1, voted: 9 } }, ctx())), '<p class="tally"><span class="tally-line">7 of 9 validators agreed</span></p>');
  assert.equal(SEATS_MAX, 7);
  assert.equal((pips(renderCheck({ ...CHECK, jury: { ...JURY, agreed: 4, disagreed: 2, not_needed: 1, voted: 6 } }, ctx())).match(/<i /g) || []).length, 7);
  assert.equal((pips(renderCheck({ ...CHECK, jury: { ...JURY, agreed: 5, disagreed: 2, not_needed: 1, voted: 7 } }, ctx())).match(/<i /g) || []).length, 0);
  // A settled promise shows it; an open one (not decided) never does.
  const kept = { ...OPEN, status: "KEPT", jury: JURY, settled_at: "2026-11-05T09:00:00Z" };
  assert.ok(pips(renderPromise(kept, ctx(), { now: NOW })).includes("3 of 4 validators agreed"));
  assert.equal(pips(renderPromise({ ...OPEN, jury: JURY }, ctx(), { now: NOW })), "");
  // The full vote line stays in the panel block.
  assert.ok(html.includes("3 of 4 GenLayer validators agreed · 1 disagreed · 1 not needed · 2 rounds"));
});

test("every page credits GenLayer in words, as a link, without its artwork", () => {
  const shell = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const credit = '<p class="powered" data-foot-powered><a href="https://www.genlayer.com" target="_blank" rel="noopener"><span>Powered by</span> GenLayer</a></p>';
  assert.equal(shell.split(credit).length - 1, 1, "once, in the shell every page is served in");
  const foot = shell.slice(shell.indexOf('<footer class="foot">'), shell.indexOf("</footer>"));
  assert.ok(foot.includes(credit), "in the footer");
  assert.ok(!/<(?:img|svg|picture)\b/.test(foot), "text only: no logo");
  assert.match(shell, /<meta name="theme-color" content="#f5f2ea" media="\(prefers-color-scheme: light\)">/);
  assert.match(shell, /<meta name="theme-color" content="#121110" media="\(prefers-color-scheme: dark\)">/);
});

// Typed claims must be in English (the contract refuses others); posts work in any language.
// Promises are asked for in English, though the contract does not check it.
test("the home placeholder names both inputs and its hint asks for English; the promise text asks for English", () => {
  const home = renderHome(ctx());
  assert.ok(home.includes('placeholder="Paste an X post link, or type any claim"'));
  assert.ok(home.includes("or a claim in one English sentence"), "the hint under the box carries the English ask");
  // The three stamps beside the headline repeat verdict words that belong to no claim: decoration only.
  assert.ok(home.includes('<div class="hero-stamps" aria-hidden="true"><span class="stamp v-TRUE">True</span><span class="stamp v-FALSE">False</span><span class="stamp v-MISLEADING">Misleading</span></div>'));
  const promises = renderPromises(ctx(), {}, NOW);
  assert.ok(promises.includes('aria-describedby="ptext-hint"'), "the hint describes the promise field");
  assert.ok(promises.includes('<p class="hint" id="ptext-hint">Something about yourself that a public page can prove. Please write it in English.</p>'));
  englishOnly(home + promises);
});

// The placeholder is gone once the box holds text ("Edit and try again" refills it with the refused
// claim), so the hint that describes the box asks for English as well. When X cannot show a post,
// "Paste the text instead" sends its words as a typed claim, which must be in English too.
test("the home box's own hint asks for English, also when refilled or when a post's words are pasted", () => {
  const hint = '<p class="hint" id="q-hint">A link like x.com/name/status/123, or a claim in one English sentence. Enter sends it; Shift+Enter starts a new line.</p>';
  const refilled = renderHome(ctx(), { text: "La Gran Muralla China se ve desde la Luna" });
  assert.ok(refilled.includes(">La Gran Muralla China se ve desde la Luna</textarea>"), "the refused claim is back in the box");
  assert.ok(refilled.includes('aria-describedby="q-hint"') && refilled.includes(hint));
  const paste = renderHome(ctx(), { pasteHint: true });
  assert.ok(paste.includes('aria-describedby="q-paste q-hint"'));
  assert.ok(paste.includes('<p class="hint strong" id="q-paste">Paste the words of the post here, in English. The panel will check them as a claim.</p>'));
  assert.ok(paste.includes(hint));
  // The way there: a post X could not show offers to paste its words.
  const gone = renderFailure(describeError(new AppError("post_unavailable"), { method: "check_post" }), { hash: "", explorer: "", canRetry: true, back: "/" }, ctx());
  assert.ok(gone.includes('data-act="paste"'));
  noEmDash(refilled + paste);
  englishOnly(refilled + paste);
});

test("feeds never show author handles or unverified promise handles", () => {
  assert.ok(!feedItem(CHECK, L).includes("examplenews"));
  assert.ok(!feedItem(OPEN, L).includes("builderjane"));
  assert.ok(feedItem({ ...OPEN, handle_verified: true }, L).includes("@builderjane"));
});

// The shape web/worker/metrics.js computeMetrics() returns, plus /api/stats.
const STATS = { checks: 114, promises: 9, verdicts: { TRUE: 21, FALSE: 39, MISLEADING: 19, UNVERIFIABLE: 35 }, writes_paused: false, updated_at: "2026-11-09T11:50:00Z" };
const METRICS = {
  updated_at: "2026-11-09T11:55:00Z", window_days: 30, checks: 114, promises: 9, verdicts: STATS.verdicts,
  unique_requesters: 61, unique_requesters_window: 40,
  checks_per_day: [{ day: "2026-11-08", checks: 4 }, { day: "2026-11-09", checks: 8 }],
  time_to_verdict: { samples: 20, median_s: 104, p90_s: 231, queue_median_s: 38, queue_p90_s: 90, exec_median_s: 66, exec_p90_s: 120 },
  share_rate: 0.27, share_action_rate: 0.12, conversion: 0.06,
  visits_per_share: { xr: 3.4, xp: null, wa: 5.6, tg: null, cp: null }, shares_by_channel: {}, visits_by_channel: {}, card_fetches_by_channel: {},
  not_enough_evidence_rate: 0.31, dissent_rate: 0.12, revote_rate: 0.22, instant_answer_rate: 0.18, removals: 1, reports: 3, events: {},
};
// The Worker's earlier draft of the same numbers (milliseconds, {day, n}).
const METRICS_V0 = {
  window_days: 30, generated_at: "2026-11-09T11:55:00Z", checks_per_day: [{ day: "2026-11-08", n: 4 }, { day: "2026-11-09", n: 8 }],
  unique_requesters: { all_time: 61, window: 40 }, time_to_verdict_ms: { median: 104000, p90: 231000, queue_median: 38000, exec_median: 66000 },
  share_action_rate: 0.12, requester_share_rate: 0.27, visitor_to_checker: 0.06, visits_per_share: { xr: 3.4, wa: 5.6 },
  not_enough_evidence_rate: 0.31, dissent_rate: 0.12, revote_rate: 0.22, instant_answer_rate: 0.18, removals: 1, reports: 3,
};

test("stats read the Worker's /api/metrics and /api/stats: tiles, a per-day chart with a table view, channels, labels", () => {
  const m = normalizeMetrics(METRICS, STATS);
  assert.equal(m.unique_requesters, 61);
  assert.equal(m.median_s, 104);
  assert.deepEqual(m.checks_per_day, [{ day: "2026-11-08", checks: 4 }, { day: "2026-11-09", checks: 8 }]);
  const old = normalizeMetrics(METRICS_V0, STATS);
  for (const k of ["unique_requesters", "median_s", "p90_s", "queue_median_s", "exec_median_s", "requester_share_rate", "conversion"]) assert.equal(old[k], m[k], k);
  assert.deepEqual(old.checks_per_day, m.checks_per_day);
  const html = renderStats(m, ctx());
  assert.ok(html.includes("Claims checked") && html.includes(">114<"));
  assert.ok(html.includes("Unique requesters (approx.)") && html.includes(">61<"));
  assert.ok(html.includes("1 min 44 s") && html.includes("3 min 51 s") && html.includes("27%"));
  assert.ok(html.includes("Visitors who ask the panel") && html.includes("6%"));
  assert.ok(html.includes("Checks that needed a new proposer") && html.includes("22%"));
  assert.equal((html.match(/<li class="col"/g) || []).length, 2);
  assert.ok(html.includes('aria-label="9 Nov 2026: 8"'));
  assert.ok(html.includes("<table") && html.includes("X reply") && html.includes("WhatsApp"));
  assert.ok(!html.includes("X post<"), "channels without a rate are left out");
  assert.ok(html.includes("Not enough evidence") && html.includes(">35<"), "answers by label from /api/stats");
  assert.ok(html.includes("Rates and times cover the last 30 days."));
  englishOnly(html);
  // The site is English only: a split by language from an older Worker is not shown.
  const split = { langs: { en: 82, other: 32 }, not_enough_evidence_by_lang: { en: 0.3, other: 0.41 }, languages: { en: { checks: 82 } } };
  assert.equal(renderStats(normalizeMetrics({ ...METRICS, ...split }, STATS), ctx()), html);
  assert.equal(perDayChart([], L), "");
  assert.ok(renderStats(normalizeMetrics({}, null), ctx()).includes("Stats are not available right now."));
  // Totals alone (no metrics yet) still render.
  assert.ok(renderStats(normalizeMetrics(null, STATS), ctx()).includes(">114<"));
});

test("How it works is told around the real settle transaction", () => {
  const html = renderHow(ctx());
  assert.ok(html.includes(`https://explorer-studio.genlayer.com/tx/${EXAMPLE_TX}`));
  assert.ok(html.includes("Round 1: proposal rejected → new proposer → Round 2: accepted"));
  assert.ok(html.includes("Votes: Disagreed 3 · Not needed 2") && html.includes("Votes: Agreed 3 · Disagreed 1 · Not needed 1"));
  assert.ok(html.includes("3 of 4 GenLayer validators agreed · 1 disagreed · 1 not needed · 2 rounds"));
  // each round's votes are drawn too, in recorded order
  assert.ok(html.includes('<span class="pips" aria-hidden="true"><i class="pip-no"></i><i class="pip-no"></i><i class="pip-no"></i><i class="pip-idle"></i><i class="pip-idle"></i></span>'));
  assert.ok(html.includes('<span class="pips" aria-hidden="true"><i class="pip-yes"></i><i class="pip-yes"></i><i class="pip-yes"></i><i class="pip-idle"></i><i class="pip-no"></i></span>'));
  noEmDash(html);
  englishOnly(html);
});

test("How it works is a diagram with a text alternative, and keeps its facts and links", () => {
  const html = renderHow(ctx());
  const plain = html.replace(/&#39;/g, "'");
  // two drawings (wide and tall), each an image named and described by its own title and desc
  for (const p of ["fw", "ft"]) {
    assert.ok(html.includes(`role="img" aria-labelledby="${p}-t ${p}-d"`), p);
    assert.ok(html.includes(`<title id="${p}-t">How a check works</title><desc id="${p}-d">Step 1: you paste a post or claim.`), p);
  }
  // the facts: a proposer, the re-check, a majority, a new proposer on rejection, nothing recorded without a majority
  const desc = plain.match(/<desc id="fw-d">([^<]*)<\/desc>/)[1];
  for (const fact of [
    "a proposer, one validator, gathers evidence and proposes an answer",
    "the other validators re-check it and vote",
    "If they reject the proposal, a new proposer starts over at step 2",
    "when a majority agrees, the verdict is recorded publicly on GenLayer's test network",
    "If no majority forms, nothing is recorded.",
  ]) assert.ok(desc.includes(fact), fact);
  assert.equal(plain.match(/<desc id="ft-d">([^<]*)<\/desc>/)[1], desc, "both drawings say the same");
  assert.ok(plain.includes("Proposal rejected? A new proposer starts over.") && plain.includes("No majority? Nothing is recorded."));
  // ids are unique on the page, and every marker a path points at exists
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, "unique ids");
  for (const m of html.matchAll(/url\(#([^)]+)\)/g)) assert.ok(ids.includes(m[1]), m[1]);
  // no script, no image, no inline style, no data: URL (the page's security policy)
  assert.ok(!/<script|<img|<image|style=|data:|\son[a-z]+=|href="http:/.test(html));
  // the legend's marks are decoration; its words are text
  assert.ok(html.includes('<span><span class="pips" aria-hidden="true"><i class="pip-idle"></i></span>Not needed: a majority was already reached</span>'));
  // the short blocks under the drawing, and the links
  assert.ok(plain.includes("A second panel's answer is added, never swapped in.") && html.includes('<a href="/removed">See the removals log</a>'));
  assert.ok(plain.includes("Every verdict, and every change to the contract's code, is public on GenLayer's test network."));
  assert.ok(plain.includes("Items can be hidden from this site, for example for legal reasons, and every removal is listed in the removals log."));
  assert.ok(html.includes("Before the deadline a promise to do something can be marked Kept once it is done. A promise that something stays true until the deadline is judged only after it has passed. After the deadline: Kept, Broken or Unclear."));
  assert.ok(html.includes("No money, no betting, no tokens.") && html.includes("they are not investment advice."));
  assert.ok(html.includes('<a href="/stats">Stats</a>'));
  const withContract = renderHow({ ...ctx(), config: { ...ctx().config, contract: "0x00000000000000000000000000000000000000c1", explorer: "https://explorer.example" } });
  assert.ok(withContract.includes('<a href="https://explorer.example/address/0x00000000000000000000000000000000000000c1" target="_blank" rel="noopener">View the contract on the explorer</a>'));
  assert.ok(!renderHow({ ...ctx(), config: { ...ctx().config, contract: "" } }).includes("View the contract on the explorer"));
  // the page no longer lists where the proposer searches
  assert.ok(!html.includes("Wikipedia"));
  noEmDash(html);
  englishOnly(html);
});

test("the How it works example matches the transaction, as web/worker/jury.js reads it", () => {
  const tx = JSON.parse(readFileSync(new URL("./fixtures/settle.raw.json", import.meta.url), "utf8")).result;
  assert.equal(tx.hash, EXAMPLE_TX);
  const j = jury(tx);
  assert.deepEqual(j.rounds.map((r) => r.result), EXAMPLE_ROUNDS.map((r) => r.result));
  assert.deepEqual(j.rounds.map((r) => r.seats.map((s) => s.vote)), EXAMPLE_ROUNDS.map((r) => r.votes));
  for (const k of ["agreed", "disagreed", "not_needed", "voted", "rounds_count"]) assert.equal(j[k], EXAMPLE_JURY[k], k);
});

test("the boot JSON answers item, removed and not-found pages without a request", () => {
  const boot = (b) => ({ ...ctx(), boot: b });
  const c1 = boot({ kind: "v", item: CHECK, config: {} });
  assert.equal(fromBoot(c1, "v", 5).item.claim, CHECK.claim);
  assert.equal(fromBoot(c1, "v", 5), null, "used once");
  assert.equal(fromBoot(boot({ kind: "v", item: CHECK }), "v", 6), null, "another id");
  assert.equal(fromBoot(boot({ kind: "v", item: CHECK }), "p", 5), null, "another kind");
  assert.deepEqual(fromBoot(boot({ kind: "p", id: 2, removed: { reason: "legal", date: "2026-11-08" } }), "p", 2), { removed: { reason: "legal", date: "2026-11-08" } });
  assert.deepEqual(fromBoot(boot({ kind: "v", id: 99, error: "not_found" }), "v", 99), { notFound: true });
  assert.equal(fromBoot(boot({ kind: "v", id: 7, error: "unavailable" }), "v", 7), null, "503: ask the API, which retries");
  assert.equal(fromBoot(boot({ kind: "v", id: null, error: "not_found" }), "v", 7), null);
});

test("right after this browser's settle, a final result shows even before the mirror catches up", () => {
  assert.equal(withResult(OPEN, { result: "KEPT" }).status, "KEPT");
  assert.equal(withResult(OPEN, { result: "BROKEN" }).provisional, true);
  assert.equal(withResult(OPEN, { result: "NOT_YET" }).status, "OPEN");
  assert.equal(withResult(OPEN, { result: "UNCLEAR" }).status, "OPEN", "UNCLEAR keeps the promise open until 14 days after the deadline");
  assert.equal(withResult({ ...OPEN, status: "KEPT" }, { result: "BROKEN" }).status, "KEPT");
  assert.equal(withResult(OPEN, null), OPEN);
  const verified = withResult(OPEN, { verified: true });
  assert.equal(verified.handle_verified, true, "a just-verified handle shows at once");
  const page = renderPromise(verified, ctx(), { maker: true, now: NOW, note: { verified: true } });
  assert.ok(page.includes("@builderjane promised") && page.includes("Your X handle is verified"));
  assert.ok(!page.includes("Verify your X handle"), "no verify box once verified");
  assert.equal(withResult({ ...OPEN, handle: "" }, { verified: true }).handle_verified, false);
});

test("wait and failure screens", () => {
  const wait = renderWait({ hash: "0xabc", fn: "check_post", explorer: config.explorer }, ctx());
  assert.ok(wait.includes('role="status"') && wait.includes('aria-live="polite"'));
  assert.ok(wait.includes("Checking this post") && wait.includes("Usually under 2 minutes, longer if others are in line."));
  assert.equal((wait.match(/data-step=/g) || []).length, 6);
  const d = describeError(new AppError("no_majority"));
  const fail = renderFailure(d, { hash: "0xabc", explorer: config.explorer, canRetry: true, back: "/" }, ctx());
  assert.ok(fail.includes("The validators could not agree, so nothing was recorded."));
  assert.ok(fail.includes('class="btn" type="button" data-act="retry"'));
  const noDraft = renderFailure(d, { hash: "0xabc", explorer: config.explorer, canRetry: false, back: "/" }, ctx());
  assert.ok(!noDraft.includes("data-act=\"retry\"") && noDraft.includes('href="/"'));
  const gone = renderFailure(describeError(new AppError("post_unavailable")), { hash: "", explorer: "", canRetry: true, back: "/" }, ctx());
  assert.ok(gone.includes('data-act="paste"'));
  const notOurs = renderFailure(describeError(new AppError("not_ours")), { hash: "0xabc", explorer: config.explorer, canRetry: false, back: "/" }, ctx());
  assert.ok(notOurs.includes(`Not a request to ${PRODUCT_NAME}`));
  englishOnly(wait + fail + notOurs);
  assert.equal(clock(125), "2:05");
});

test("after a final status the Worker's ingest decides, with retries; without an answer the transaction decides", async () => {
  const seq = (answers) => {
    let i = 0;
    const calls = [];
    return { calls, ingest: async (h) => (calls.push(h), answers[Math.min(i++, answers.length - 1)]) };
  };
  const wait = async () => {};
  const run = (s, o = {}) => ingestOutcome("0xabc", () => true, { ingest: s.ingest, wait, ...o });
  let s = seq([
    { ok: false, status: 202, data: { status: "COMMITTING" } },
    { ok: false, status: 503, data: { error: "unavailable" }, retryAfter: 30 },
    { ok: true, status: 200, data: { kind: "v", id: 7, status: "ACCEPTED", provisional: true } },
  ]);
  assert.deepEqual(await run(s), { ref: { kind: "v", id: 7 } });
  assert.equal(s.calls.length, 3);
  assert.equal((await run(seq([{ ok: false, status: 422, data: { error: "failed", status: "UNDETERMINED" } }]))).error.code, "no_majority");
  const gone = { ok: false, status: 422, data: { error: "failed", status: "ACCEPTED", message: "post_unavailable: That post is deleted, private or does not exist." } };
  assert.equal((await run(seq([gone]))).error.code, "post_unavailable");
  assert.equal((await run(seq([{ ok: false, status: 403, data: { error: "not_ours" } }]))).error.code, "not_ours");
  assert.deepEqual(await run(seq([{ ok: true, status: 200, data: null }])), {}, "a static server answering with the page");
  s = seq([{ ok: false, status: 503, data: null }]);
  assert.deepEqual(await run(s, { tries: 3 }), {});
  assert.equal(s.calls.length, 3);
  assert.deepEqual(await ingestOutcome("0xabc", () => false, { ingest: seq([]).ingest, wait }), {}, "a page left behind stops asking");
});

test("removed items and the removals log", () => {
  const html = removedHtml("v", 6, { reason: "private_person", date: "2026-11-08" }, L);
  assert.ok(html.includes("Removed from this site: private person, 8 Nov 2026."));
  assert.ok(removedHtml("p", 2, { reason: "legal", date: "2026-11-08" }, L).includes("Removed from this site: legal request, 8 Nov 2026."));
  assert.ok(removedHtml("v", 1, { reason: "something_new", date: "" }, L).includes("Removed from this site: other."), "an unknown reason reads as other");
  assert.ok(html.includes("The record on GenLayer&#39;s network is not controlled by this site."));
  assert.ok(renderRemovedList([{ kind: "p", id: 2, reason: "legal", date: "2026-11-08" }], L).includes("Promise #2"));
  assert.ok(renderRemovedList([], L).includes("Nothing has been removed."));
  assert.ok(renderNotFound(L).includes("Page not found"));
});

test("the page shell carries the markers the Worker fills, exactly once (docs/v2-spec.md section 5)", () => {
  const read = (p) => readFileSync(new URL(`../public/${p}`, import.meta.url), "utf8");
  const html = read("index.html");
  const once = (s) => assert.equal(html.split(s).length - 1, 1, s);
  for (const s of ['<html lang="en">', "<!--meta-->", "<!--/meta-->", '<main id="app"><!--ssr--></main>', "<!--boot-->", '<script type="module" src="/js/app.js"></script>']) once(s);
  const meta = html.slice(html.indexOf("<!--meta-->"), html.indexOf("<!--/meta-->"));
  for (const s of [`<title>Check a claim · ${PRODUCT_NAME}</title>`, 'property="og:image" content="/og-home.png?v=9"', 'name="twitter:image" content="/og-home.png?v=9"', 'property="og:image:width" content="1200"',
    'property="og:image:height" content="630"', 'name="twitter:card" content="summary_large_image"',
    `property="og:site_name" content="${PRODUCT_NAME}"`, `property="og:title" content="Check a claim · ${PRODUCT_NAME}"`,
    `name="twitter:title" content="Check a claim · ${PRODUCT_NAME}"`,
    `property="og:image:alt" content="${PRODUCT_NAME}: Check a claim. GenLayer validators gather the evidence and must reach a majority."`,
    `name="twitter:image:alt" content="${PRODUCT_NAME}: Check a claim. GenLayer validators gather the evidence and must reach a majority."`]) {
    assert.ok(meta.includes(s), s);
  }
  // The header brand is PRODUCT_NAME (the app writes it again from web/shared/copy.js).
  once(`<span data-product>${PRODUCT_NAME}</span>`);
  // The stamp wordmark is real text in the home link (its capitals come from the stylesheet).
  once(`<a href="/" class="brand"><span data-product>${PRODUCT_NAME}</span></a>`);
  // English only: one lang attribute (<html lang="en">, which the app never changes), no language
  // toggle, and no old product name.
  assert.equal((html.match(/\slang=/g) || []).length, 1, "only <html lang>");
  assert.ok(!html.includes("lang-toggle"), "no language toggle in the header");
  assert.ok(!/\bVerdict\b/.test(html), "the old product name is gone");
  assert.ok(!/(href|src)="(?!\/|https:|data:|#)/.test(html), "asset paths are absolute");
  assert.ok(html.includes("<noscript>"));
  assert.match(read(".assetsignore"), /^\*\.map$/m);
  assert.match(read("robots.txt"), /Disallow: \/api\//);
  assert.ok(!existsSync(new URL("../public/app.js", import.meta.url)) && !existsSync(new URL("../public/app.js.map", import.meta.url)), "the v1 bundle is gone");
});

// ---------------------------------------------------------------- review fixes (track C)

const HASH_A = "0x" + "a1".repeat(32);
const HASH_B = "0x" + "b2".repeat(32);
const rolledBack = (message) => ({
  status: "ACCEPTED",
  consensus_data: { leader_receipt: [{ mode: "leader", execution_result: "ERROR", result: Buffer.from([1, ...Buffer.from(message)]).toString("base64") }] },
});
const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.raw.json`, import.meta.url), "utf8")).result;

test("Your checks: a request that ended with a contract error shows as not recorded, not Ready", async () => {
  const { refreshPending } = homeView;
  assert.equal(typeof refreshPending, "function", "home.js refreshPending()");
  // "verdict.pending" is the internal storage key, kept from the old working name so visitors'
  // browsers keep their requests (src/store.js); it is never shown.
  const seed = () =>
    localStorage.setItem("verdict.pending", JSON.stringify([
      { hash: HASH_A, fn: "check_post", kind: "v", created: Date.now(), preview: "https://x.com/i/status/1" },
      { hash: HASH_B, fn: "check_claim", kind: "v", created: Date.now(), preview: "Humans only use 10% of their brains" },
    ]));
  const gone = "post_unavailable: That post is deleted, private or does not exist.";
  const txs = { [HASH_A]: rolledBack(gone), [HASH_B]: fixture("claim2") };
  const rpc = async (url, method, [hash]) => (method === "gen_getTransactionStatus" ? "ACCEPTED" : txs[hash]);

  // The Worker answers: it mirrors the request and records how it ended (web/worker/mirror.js).
  seed();
  const ingested = [];
  const ingest = async (hash) => {
    ingested.push(hash);
    return hash === HASH_A
      ? { ok: false, status: 422, data: { error: "failed", status: "ACCEPTED", message: gone } }
      : { ok: true, status: 200, data: { kind: "v", id: 2, status: "ACCEPTED", provisional: true } };
  };
  let live = {};
  for (const e of listPending()) live[e.hash] = await refreshPending(e, { rpc, rpcUrl: "https://rpc.test", ingest });
  assert.deepEqual(ingested, [HASH_A, HASH_B], "every finished request is ingested, as the wait screen would have");
  let rows = renderMine(listPending(), live, L).split("</li>");
  assert.ok(rows[0].includes("Not recorded"), rows[0]);
  assert.ok(rows[1].includes("Ready") && rows[1].includes('href="/v/2"'), rows[1]);

  // Without an answer from the API, the transaction decides.
  seed();
  const down = async () => ({ ok: false, status: 0, data: null });
  live = {};
  for (const e of listPending()) live[e.hash] = await refreshPending(e, { rpc, rpcUrl: "https://rpc.test", ingest: down });
  rows = renderMine(listPending(), live, L).split("</li>");
  assert.ok(rows[0].includes("Not recorded"), rows[0]);
  assert.ok(rows[1].includes("Ready") && rows[1].includes(`href="/t/${HASH_B}"`), rows[1]);

  // No majority shows in the status alone.
  localStorage.setItem("verdict.pending", JSON.stringify([{ hash: HASH_B, fn: "check_claim", kind: "v", created: Date.now() }]));
  const undetermined = async (url, method) => (method === "gen_getTransactionStatus" ? "UNDETERMINED" : null);
  const no = async () => ({ ok: false, status: 422, data: { error: "failed", status: "UNDETERMINED", message: "" } });
  assert.equal(await refreshPending(listPending()[0], { rpc: undetermined, rpcUrl: "u", ingest: no }), "UNDETERMINED");
  assert.equal(listPending()[0].failed, true);

  // The Worker counts how checks ended when it ingests them (web/worker/mirror.js): no beacon here.
  assert.deepEqual(await sentBeacons(), []);
  localStorage.removeItem("verdict.pending");
});

// Live on 10 November 2026, x.com/jack/status/20 ended UNDETERMINED, then read FINALIZED with result
// MAJORITY_DISAGREE while its last leader's receipt still returned 1: the id of an unrelated check.
test("a request no majority accepted is not recorded, even once its transaction reads FINALIZED", async () => {
  const lost = Object.assign(structuredClone(fixture("post1")), { status: "FINALIZED", result_name: "MAJORITY_DISAGREE", result: 7 });
  const rpc = async (url, method) => (method === "gen_getTransactionStatus" ? "FINALIZED" : lost);
  const seed = () => localStorage.setItem("verdict.pending", JSON.stringify([{ hash: HASH_A, fn: "check_post", kind: "v", created: Date.now(), preview: "https://x.com/jack/status/20" }]));
  // With the Worker (web/worker/chain.js classifyTx) and without it, the request reads as not recorded.
  const worker = async () => ({ ok: false, status: 422, data: { error: "failed", status: "UNDETERMINED", message: "The validators did not reach a majority." } });
  for (const ingest of [worker, async () => ({ ok: false, status: 0, data: null })]) {
    seed();
    assert.equal(await homeView.refreshPending(listPending()[0], { rpc, rpcUrl: "https://rpc.test", ingest }), "FINALIZED");
    assert.deepEqual([listPending()[0].failed, listPending()[0].code, listPending()[0].id], [true, "no_majority", undefined]);
    const row = renderMine(listPending(), { [HASH_A]: "FINALIZED" }, L);
    assert.ok(row.includes("Not recorded") && !row.includes('href="/v/1"'), row);
  }
  // The wait screen's answer: no majority, so ask a new panel or go home; never open check 1.
  const out = await ingestOutcome(HASH_A, () => true, { ingest: worker, wait: async () => {} });
  const d = describeError(out.error, { method: "check_post" });
  assert.equal(d.code, "no_majority");
  const html = renderFailure(d, { hash: HASH_A, explorer: config.explorer, canRetry: true, back: "/" }, ctx());
  assert.ok(html.includes('data-act="retry"') && html.includes('href="/"') && !html.includes("/v/1"));
  localStorage.removeItem("verdict.pending");
});

test("the panel links the transaction whose votes it shows", () => {
  const MAKE = "0x" + "11".repeat(32);
  const SETTLE = "0x" + "22".repeat(32);
  // web/worker/mirror.js toItem(): explorer_url is the creating transaction, or the contract when it is unknown.
  const kept = { ...OPEN, status: "KEPT", jury: JURY, tx_hash: MAKE, settle_tx_hash: SETTLE, explorer_url: `${config.explorer}/tx/${MAKE}` };
  const html = renderPanel(kept, ctx());
  assert.ok(html.includes(`/tx/${SETTLE}`), "the settle transaction, whose votes are shown");
  assert.ok(!html.includes(`/tx/${MAKE}`));
  const unknown = renderPanel({ ...CHECK, tx_hash: null, explorer_url: `${config.explorer}/address/${config.contract}` }, ctx());
  assert.ok(!unknown.includes("View the transaction"), "no transaction link that opens the contract instead");
  assert.ok(unknown.includes("Contract code"));
});

test("Edit and try again returns to the form the request came from", () => {
  const { editPath } = txView;
  assert.equal(typeof editPath, "function", "tx.js editPath()");
  assert.equal(editPath({ fn: "check_post", back: "/" }), "/");
  assert.equal(editPath({ fn: "check_claim", back: "/v/3" }), "/");
  assert.equal(editPath({ fn: "make_promise", back: "/promises" }), "/promises");
  assert.equal(editPath({ fn: "settle_promise", back: "/p/1" }), "/p/1", "the extra proof links are on the promise page");
  assert.equal(editPath({ fn: "verify_handle", back: "/p/1" }), "/p/1");
  assert.equal(editPath(null), "/");
});

test("a promise the contract would cut short is refused in the browser", () => {
  const { checkPromise } = promisesView;
  assert.equal(typeof checkPromise, "function", "promises.js checkPromise()");
  const base = { proofUrl: "https://github.com/me/app/releases", deadline: "2026-12-31", handle: "" };
  // make_promise keeps the first 280 characters; a promise typed as "ship ..." gains "I will " (7 characters).
  assert.deepEqual(checkPromise({ ...base, raw: "x".repeat(275) }, NOW), { error: "home.err_long", vars: { n: 273 } });
  assert.equal(checkPromise({ ...base, raw: `I will ${"x".repeat(273)}` }, NOW).error, undefined, "a promise that already starts with I gains nothing");
  assert.deepEqual(checkPromise({ ...base, raw: "ship v1 of my app", handle: "@Jane_Doe" }, NOW).args, [
    "jane_doe", "I will ship v1 of my app", base.proofUrl, "2026-12-31",
  ]);
  assert.equal(checkPromise({ ...base, raw: "too short" }, NOW).error, "pf.err_text");
  assert.equal(checkPromise({ ...base, raw: "ship v1 of my app", proofUrl: "http://x.y" }, NOW).error, "pf.err_proof");
  assert.equal(checkPromise({ ...base, raw: "ship v1 of my app", deadline: "2026-11-08" }, NOW).error, "pf.err_deadline");
  assert.equal(checkPromise({ ...base, raw: "ship v1 of my app", handle: "not a handle" }, NOW).error, "pf.err_handle");
});

test("an open promise that validators have looked at carries the AI disclaimer with that date (BN-05 (4))", () => {
  const tried = { ...OPEN, deadline: "2026-11-01", reasoning: "Not yet: the release page is empty.", last_try_at: "2026-11-08T09:00:00Z", last_result: "UNCLEAR" };
  const html = renderPromise(tried, ctx(), { maker: false, now: NOW });
  assert.ok(html.includes("AI generated assessment, can be wrong · as of 8 Nov 2026 · independent app built on GenLayer"));
  assert.ok(renderPromise(OPEN, ctx(), { now: NOW }).includes("Made on 8 Nov 2026 · independent app built on GenLayer"), "nobody has checked it yet");
});

test("checks per day show days without checks as zero", () => {
  const html = perDayChart([{ day: "2026-11-01", checks: 3 }, { day: "2026-11-04", checks: 1 }], L);
  assert.equal((html.match(/<li class="col"/g) || []).length, 4, "1, 2, 3 and 4 November");
  assert.ok(html.includes('aria-label="2 Nov 2026: 0"'));
  assert.ok(html.includes("<td>3 Nov 2026</td><td class=\"n\">0</td>"));
});

test("footer and source links are tap targets of at least 44px (BN-18 (6))", () => {
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  const rule = (selector) => {
    const m = css.match(new RegExp(`(?:^|\\n|,\\s*)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*(?:,[^{]*)?\\{([^}]*)\\}`));
    return m ? m[1] : "";
  };
  assert.match(rule(".foot a"), /min-height:\s*44px/, "the footer's links (How it works, Stats, Removals log, the contract)");
  assert.match(rule(".result .src li a"), /padding:\s*11px 0/, "each source the validators fetched");
});

test("small helpers", () => {
  assert.equal(linkCites("See [N1] and <b>[W2]</b>", new Set(["N1"])), 'See <a class="cite" href="#src-N1">[N1]</a> and &lt;b&gt;[W2]&lt;/b&gt;');
  // Grouped, adjacent and lowercase markers: every known id gets its own link, unknown ones stay text.
  const known = new Set(["N4", "N5", "W1"]);
  assert.equal(linkCites("Both [N4, N5] say so.", known),
    'Both [<a class="cite" href="#src-N4">N4</a>, <a class="cite" href="#src-N5">N5</a>] say so.');
  assert.equal(linkCites("[N4][n5]", known),
    '<a class="cite" href="#src-N4">[N4]</a><a class="cite" href="#src-N5">[N5]</a>');
  assert.equal(linkCites("[N4; N9 and W1]", known),
    '[<a class="cite" href="#src-N4">N4</a>; N9 and <a class="cite" href="#src-W1">W1</a>]');
  // Bracketed text that is not only ids is left alone, and so is an unknown single id.
  assert.equal(linkCites("[see N4 here] [N9]", known), "[see N4 here] [N9]");
  assert.equal(linkCites("a [<b>N4</b>]", known), "a [&lt;b&gt;N4&lt;/b&gt;]");
  assert.deepEqual(liveDiff(CHECK, { verdict: "FALSE", claim: CHECK.claim, summary: CHECK.summary }, "v"), []);
  assert.deepEqual(liveDiff(CHECK, { verdict: "TRUE", claim: CHECK.claim, summary: "x" }, "v"), ["verdict", "summary"]);
});

// check_claim refuses a typed claim that is not written in English: the panel agrees on it, nothing
// is recorded, and the contract raises "not_english: <sentence>".
test("wait screen: a claim refused as not in English ends on its own screen, with the way back to the form", async () => {
  // The contract's own message (contracts/outvoted.py OUTCOMES), as studionet raised it live.
  const message = "not_english: Claims are checked in English, so type the claim in English.";
  const refused = { ok: false, status: 422, data: { error: "failed", status: "ACCEPTED", message } };
  const out = await ingestOutcome(HASH_A, () => true, { ingest: async () => refused, wait: async () => {} });
  assert.equal(out.error.code, "not_english");
  const d = describeError(out.error, { method: "check_claim" });
  const html = renderFailure(d, { hash: HASH_A, explorer: config.explorer, canRetry: true, back: "/" }, ctx());
  assert.ok(html.includes('<h1 id="fail-h" tabindex="-1">Not in English</h1>'), html);
  assert.ok(html.includes("<p>Claims are checked in English, so please type yours in English. A link to an X post works in any language.</p>"));
  assert.ok(html.includes('<button class="btn" type="button" data-act="edit">Edit and try again</button>'), "editing the claim comes first");
  assert.ok(html.includes('<a class="btn ghost" href="/">Check something else</a>'));
  assert.ok(!html.includes('data-act="retry"'), "the same words would be refused again");
  assert.ok(!html.includes("so type the claim in English"), "the page uses its own words, not the contract's sentence");
  assert.equal(txView.editPath({ fn: "check_claim", back: "/" }), "/", "Edit and try again opens the home form");
  // Opened later, without the draft (another tab, a shared link): only the way home.
  const later = renderFailure(d, { hash: HASH_A, explorer: config.explorer, canRetry: false, back: "/" }, ctx());
  assert.ok(!later.includes('data-act="edit"') && later.includes('href="/"'));
  noEmDash(html);
  englishOnly(html);

  // Your checks on the home page: the same request reads as not recorded.
  localStorage.setItem("verdict.pending", JSON.stringify([{ hash: HASH_A, fn: "check_claim", kind: "v", created: Date.now(), preview: "La Gran Muralla China se ve desde la Luna" }]));
  const rpc = async (url, method) => (method === "gen_getTransactionStatus" ? "ACCEPTED" : rolledBack(message));
  assert.equal(await homeView.refreshPending(listPending()[0], { rpc, rpcUrl: "https://rpc.test", ingest: async () => refused }), "ACCEPTED");
  assert.deepEqual([listPending()[0].failed, listPending()[0].code], [true, "not_english"]);
  assert.ok(renderMine(listPending(), {}, L).includes("Not recorded"));
  // Without the Worker, the transaction itself says so.
  localStorage.setItem("verdict.pending", JSON.stringify([{ hash: HASH_A, fn: "check_claim", kind: "v", created: Date.now() }]));
  await homeView.refreshPending(listPending()[0], { rpc, rpcUrl: "https://rpc.test", ingest: async () => ({ ok: false, status: 0, data: null }) });
  assert.equal(listPending()[0].code, "not_english");
  localStorage.removeItem("verdict.pending");
});

// R-01: the contract refuses links to X, to its mirrors and to pages that wrap an X address
// (contracts/outvoted.py _x_link), so the forms say so before a transaction is sent. The lists are
// the ones tests/direct/test_audit.py uses (X_LINKS, X_WRAPPED and the pages that must pass).
test("links to X are refused in the proof and source fields with the contract's sentence", () => {
  const X = [
    "https://x.com/someone/status/1853000000000000001", "https://twitter.com/someone/status/1", "https://mobile.twitter.com/someone",
    "https://www.x.com/someone", "https://t.co/abc123", "https://publish.x.com/oembed?url=x", "https://X.com/someone", "https://x.com./someone",
    "https://nitter.net/someone/status/1", "https://fxtwitter.com/someone/status/1", "https://xcancel.com/someone/status/1",
    "https://web.archive.org/web/2024/https://x.com/jack/status/20", "https://r.jina.ai/https://x.com/jack/status/20",
    "https://translate.google.com/translate?sl=auto&tl=en&u=https://x.com/jack/status/20",
    "https://translate.google.com/translate?sl=auto&tl=en&u=https%3A%2F%2Ftwitter.com%2Fjack%2Fstatus%2F20",
    "https://example.org/read?u=https%253A%252F%252Fx.com%252Fjack%252Fstatus%252F20", "https://archive.ph/2024/mobile.twitter.com/jack/status/20",
    "https://example.org/go#https://t.co/abc123", "https://example.org/proxy/x.com", "https://threadreaderapp.com/thread/20.html",
    "https://nitter.poast.org/jack/status/20", "https://nitter-eu.example.org/jack/status/20",
  ];
  const FINE = [
    "https://netflix.com/a", "https://box.com/a", "https://x.company/a", "https://mytwitter.com.example/a",
    "https://web.archive.org/web/2024/https://example.org/a", "https://news.example/2023/twitter-becomes-x", "https://example.org/netflix.com/a",
    "https://example.org/why-x.com-matters", "https://example.org/box.com/", "https://example.org/tax.com/x", "https://example.org/a?q=fedex.com/track",
    "https://nitterati.example/a", "https://example.org/list.co/a", "https://en.wikipedia.org/wiki/Twitter", "https://example.org/x.computer",
    "https://github.com/me/app/releases", "https://example.org/100%-sure",
  ];
  for (const u of X) assert.equal(isXLink(u), true, u);
  for (const u of FINE) assert.equal(isXLink(u), false, u);
  const { checkPromise, linkError } = promisesView;
  const base = { raw: "ship v1 of my app", deadline: "2026-12-31", handle: "" };
  assert.equal(checkPromise({ ...base, proofUrl: "https://x.com/me/status/123" }, NOW).error, "home.err_x_link");
  assert.equal(checkPromise({ ...base, proofUrl: "https://github.com/me/app/releases" }, NOW).error, undefined);
  assert.equal(linkError(["https://example.org/a", "https://x.com/me/status/1"]), "home.err_x_link");
  assert.equal(linkError(["https://example.org/a", "http://example.org/b"]), "home.err_source");
  assert.equal(linkError(["https://example.org/a"]), "");
  assert.equal(L("home.err_x_link"), "Links to X cannot be added: give a public page instead.");
  for (const f of ["home.js", "promise.js"]) {
    assert.match(readFileSync(new URL(`../src/views/${f}`, import.meta.url), "utf8"), /linkError\(/, `${f} checks its links with linkError`);
  }
});

test("nothing on the site suggests a post as proof, and the proof hint says X links are not accepted", () => {
  assert.doesNotMatch(L("pf.proof_hint"), /public post/);
  assert.doesNotMatch(L("tpl.publish.proof"), /post/);
  assert.match(L("pf.proof_hint"), /Links to X/);
  assert.match(L("home.sources_hint"), /Links to X/);
  noEmDash(L("pf.proof_hint") + L("home.sources_hint") + L("err.bad_url_x.body") + L("err.promise_limit.body") + L("err.maker_only.body") + L("err.cooldown.body"));
});

test("the cooldown note waits 1 hour after the deadline and 24 hours before it", () => {
  const tenMinAgo = new Date(NOW - 10 * 60e3).toISOString();
  const after = renderPromise({ ...OPEN, deadline: "2026-11-01", last_try_at: tenMinAgo, last_result: "UNCLEAR" }, ctx(), { maker: false, now: NOW });
  assert.ok(after.includes("Checked less than an hour ago") && !after.includes("data-settle"));
  const twoHours = new Date(NOW - 2 * 3600e3).toISOString();
  const later = renderPromise({ ...OPEN, deadline: "2026-11-01", last_try_at: twoHours, last_result: "UNCLEAR" }, ctx(), { maker: false, now: NOW });
  assert.ok(later.includes("data-settle"), "after the deadline one hour is enough");
  assert.equal(cooldownMs(true), 3600e3);
  assert.equal(cooldownMs(false), 24 * 3600e3);
  assert.equal(cooldownLeft({ last_try_at: twoHours }, { passed: false, now: NOW }), 22 * 3600e3);
  assert.equal(cooldownLeft({ last_try_at: twoHours }, { passed: true, now: NOW }), 0);
  assert.equal(cooldownLeft({ last_try_at: "" }, { passed: false, now: NOW }), 0);
  // Before the deadline a visitor is not offered a check at all, so no wait is shown.
  const early = renderPromise({ ...OPEN, last_try_at: twoHours, last_result: "NOT_YET" }, ctx(), { maker: false, now: NOW });
  assert.ok(early.includes("only the person who made this promise can ask for a check") && !early.includes("data-settle"));
});

// Claims from other networks are typed or pasted: one line under the box's own hint says so.
test("home: one line under the box's hint invites claims seen on other networks", () => {
  const line = '<p class="hint also" id="q-social">Seen it on Facebook, Instagram, Threads or TikTok? Paste the claim.</p>';
  const hint = '<p class="hint" id="q-hint">A link like x.com/name/status/123, or a claim in one English sentence. Enter sends it; Shift+Enter starts a new line.</p>';
  for (const html of [renderHome(ctx()), renderHome(ctx(), { pasteHint: true }), renderHome(ctx(), { text: "A claim", sources: ["https://example.org/a"] })]) {
    assert.equal(html.split(line).length, 2, "once");
    // Right after the box's own hint, before the source links and the button.
    assert.ok(html.includes(`${hint}\n  ${line}\n  <div class="sources"`));
    assert.equal((html.match(/Paste the claim\./g) || []).length, 1);
    noEmDash(html);
    englishOnly(html);
  }
  const text = L("home.social_hint");
  assert.ok(text.length <= 70, "short");
  // It asks for the claim, never a link: only X post links are checked directly.
  assert.ok(!/link|https?:|\.com/i.test(text));
  // The same muted hint style as the line above it, set closer so the form stays compact.
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /\n\.hint \{ color: var\(--muted\); font-size: 14px;/);
  assert.match(css, /\n\.hint \+ \.hint\.also \{ margin-top: 2px; \}/);
  assert.ok(!/\.also[^{]*\{[^}]*(color|font-size)/.test(css), "no colour or size of its own");
});

test("stats: Threads has its own row in visits per share, after Facebook", () => {
  const m = normalizeMetrics({ ...METRICS, visits_per_share: { xp: 2, fb: 1.5, th: 2.5, wa: 3 } }, STATS);
  const html = renderStats(m, ctx());
  assert.ok(html.includes('<tr><th scope="row">Threads</th><td class="n">2.5</td></tr>'), html);
  assert.ok(html.indexOf(">Facebook<") < html.indexOf(">Threads<") && html.indexOf(">Threads<") < html.indexOf(">WhatsApp<"));
  assert.ok(!renderStats(normalizeMetrics(METRICS, STATS), ctx()).includes(">Threads<"), "no row without data");
});
