// Track B1: web/worker/ssr.js (meta tags, server-rendered article, boot JSON, shell filling).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  absolutizeMeta, article, clip, errorParts, fillShell, itemMeta, itemParts, itemTitle, jsonForScript, noEmDash, noindexShell, removedParts, removedText, safeUrl, sitemapXml,
} from "../worker/ssr.js";
import { SHELL } from "./worker-shim.test.mjs";
import { PRODUCT_NAME } from "../shared/copy.js";

const EVIL = `</script><script>alert(1)</script><!-- "quoted" & 'single' $& $' ${String.fromCharCode(0x2028)}`;
const config = { site_origin: "https://outvoted.test", product: PRODUCT_NAME };

const check = (over = {}) => ({
  kind: "v", id: 7, gen: "s1", post_id: "123", lang: "en", claim: EVIL, verdict: "UNVERIFIABLE",
  summary: "Unverifiable: nothing found <b>yet</b>", reasoning: "No source [N1].", created_at: "2026-11-09T13:31:29.402880+00:00",
  sources: [
    { id: "N1", title: "Good <source>", outlet: "Outlet", url: "https://example.org/a?b=1&c=2" },
    { id: "N2", title: "Bad", outlet: "x", url: "javascript:alert(1)" },
  ],
  jury: { agreed: 3, disagreed: 0, not_needed: 2, voted: 3, rounds_count: 1 }, provisional: true, reviewed: false, requests: 1,
  tx_hash: "0xabc", explorer_url: "https://explorer-studio.genlayer.com/tx/0xabc", ...over,
});

test("boot JSON cannot break out of its script tag", () => {
  const html = fillShell(SHELL, itemParts({ item: check(), config, site: "https://outvoted.test" }));
  const m = html.match(/<script id="boot" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(m, "boot script present");
  assert.ok(!m[1].includes("<"), "no raw < inside the boot JSON");
  assert.equal(JSON.parse(m[1]).item.claim, EVIL, "round-trips exactly");
  assert.equal(html.match(/<script/g).length, 2, "only the boot and app scripts");
  assert.ok(!html.includes("<script>alert"), "no injected script");
  assert.equal(jsonForScript({ a: "</script>&" }), '{"a":"\\u003c/script\\u003e\\u0026"}');
});

test("meta and article escape every field; $& stays literal", () => {
  const item = check();
  const meta = itemMeta(item, { site: "https://outvoted.test" });
  assert.ok(!/<script>/.test(meta));
  assert.match(meta, /&lt;\/script&gt;/);
  assert.match(meta, /&quot;quoted&quot; &amp; &#39;single&#39; \$&amp; \$&#39;/);
  assert.match(meta, /<meta property="og:image:alt" content="Not enough evidence: /);
  assert.match(meta, /og\/v\/7\.png\?s=UNVERIFIABLE/);
  const html = fillShell(SHELL, itemParts({ item, config, site: "https://outvoted.test" }));
  assert.ok(html.includes("$&amp; $&#39;"), "replacement patterns are not expanded");
  const a = article(item);
  assert.match(a, /<h1 class="ssr-claim">“&lt;\/script&gt;/);
  assert.match(a, /<p class="ssr-label ssr-unverifiable">Not enough evidence<\/p>/);
  assert.match(a, /nothing found &lt;b&gt;yet&lt;\/b&gt;/);
  assert.match(a, /href="https:\/\/example\.org\/a\?b=1&amp;c=2"/);
  assert.ok(!a.includes("javascript:"), "unsafe links dropped");
  assert.match(a, /<span class="ssr-chip">Provisional<\/span>/);
  assert.match(a, /3 of 3 GenLayer validators agreed · 2 not needed/);
  assert.equal(safeUrl("javascript:alert(1)"), "");
  assert.equal(safeUrl("data:text/html,x"), "");
});

// Live check 2 (10 November 2026) stored the summary "True: Gabriel García Márquez won the Nobel Prize
// in Literature in 1982", without a full stop: the link preview must not run it into the panel line.
test("the description ends the summary as a sentence before the panel line", () => {
  const panel = "3 of 3 GenLayer validators agreed · 2 not needed.";
  const desc = (over) => itemMeta(check({ claim: "Gabriel García Márquez won the Nobel Prize in Literature in 1982", ...over }), { site: "https://outvoted.test" })
    .match(/<meta name="description" content="([^"]*)">/)[1];
  assert.equal(desc({ verdict: "TRUE", summary: "True: Gabriel García Márquez won the Nobel Prize in Literature in 1982" }),
    `Gabriel García Márquez won the Nobel Prize in Literature in 1982. ${panel}`);
  assert.equal(desc({ verdict: "FALSE", summary: "False: It is not visible from the Moon." }), `It is not visible from the Moon. ${panel}`);
  assert.equal(desc({ verdict: "FALSE", summary: "False: Is it? No!" }), `Is it? No! ${panel}`);
  assert.equal(desc({ verdict: "TRUE", summary: "True: " + "word ".repeat(80) }).split(" 3 of 3")[0].slice(-1), "…", "a clipped summary ends with its ellipsis");
  const settled = { kind: "p", id: 3, status: "KEPT", text: "I will ship v2", reasoning: "The release page shows v2", jury: null, deadline: "2026-12-31" };
  assert.match(itemMeta(settled, { site: "https://outvoted.test" }), /content="The release page shows v2\. Checked by GenLayer validators \(test network\)\."/);
});

test("shell markers: meta replaced between the markers, lang en, ssr and boot filled once", () => {
  // English only: a check an earlier contract stored with lang "es", in a shell that says "es",
  // still gets an English page.
  const shell = SHELL.replace('<html lang="en">', '<html lang="es">');
  const html = fillShell(shell, itemParts({ item: check({ lang: "es", claim: "A Bitcoin ETF was approved" }), config, site: "https://v.test" }));
  assert.match(html, /<html lang="en">/);
  assert.ok(!html.includes(`<title>${PRODUCT_NAME}</title>`));
  assert.match(html, new RegExp(`<title>Not enough evidence: A Bitcoin ETF was approved · ${PRODUCT_NAME}</title>`));
  assert.equal((html.match(/<!--meta-->/g) || []).length, 1);
  assert.equal((html.match(/<!--\/meta-->/g) || []).length, 1);
  assert.ok(!html.includes("<!--ssr-->") && !html.includes("<!--boot-->"));
  assert.match(html, /<meta property="og:locale" content="en_US">/);
  assert.match(html, /<article class="ssr" lang="en">/);
  assert.match(html, /<p class="ssr-label ssr-unverifiable">Not enough evidence<\/p>/);
  assert.match(html, /AI generated assessment, can be wrong · as of 9 Nov 2026 · independent app built on GenLayer/);
});

test("shells without markers still get the item (old index.html)", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const old = `<!doctype html>\n<html lang="en">\n<head>\n<title>Old</title>\n<meta name="description" content="old">\n<meta property="og:title" content="old">\n</head>\n<body>\n<main id="app"></main>\n<script type="module" src="/app.js"></script>\n</body>\n</html>`;
  const html = fillShell(old, itemParts({ item: check(), config, site: "https://outvoted.test" }));
  assert.ok(!html.includes("<title>Old</title>") && !html.includes('content="old"'));
  assert.match(html, /<main id="app"><article class="ssr"/);
  assert.ok(html.indexOf('id="boot"') < html.indexOf('src="/app.js"'));
  assert.ok(here.length > 0);
});

test("promise titles: a handle appears only once verified", () => {
  const p = {
    kind: "p", id: 3, maker: "0xFBFeA7Eeeb4C2c9F63c6bd7A92CEC21d08B83f34", handle: "someone", handle_verified: false,
    text: "I will ship v2", status: "OPEN", deadline: "2026-12-31", proof_url: "https://example.org/proof", reasoning: "",
    created_at: "2026-11-09T10:00:00Z", provisional: false, jury: null, explorer_url: "https://explorer-studio.genlayer.com/tx/0x1",
  };
  assert.equal(itemTitle(p), "Promise: I will ship v2");
  assert.equal(itemTitle({ ...p, handle_verified: true }), "@someone promised: I will ship v2");
  assert.equal(itemTitle({ ...p, status: "KEPT" }), "Promise kept: I will ship v2");
  assert.equal(itemTitle({ ...p, status: "BROKEN", lang: "fr" }), "Promise broken: I will ship v2", "English whatever the item says");
  const meta = itemMeta(p, { site: "https://outvoted.test" });
  assert.match(meta, /content="Due 31 Dec 2026\. Will be checked by GenLayer validators \(test network\)\."/);
  const a = article(p);
  // Never an unverified handle (BN-17): the maker's short address, as on the card and the page.
  assert.match(a, /Unverified · 0xFBFe…3f34 · Due 31 Dec 2026/);
  assert.ok(!a.includes("someone"));
  assert.match(article({ ...p, handle_verified: true }), /@someone · Due 31 Dec 2026/);
  assert.equal(article({ ...p, lang: "fr" }), a, "English whatever the item says");
  assert.match(a, /Proof: <a href="https:\/\/example\.org\/proof"/);
  // Not looked at yet: when it was made, as on the app's page; no AI disclaimer, no Final chip.
  assert.match(a, /<p class="ssr-meta">Made on 9 Nov 2026 · independent app built on GenLayer<\/p>/);
  assert.ok(!a.includes("ssr-chip") && !a.includes("AI generated"));
  // Once the validators have reasoned about it the line appears; still open (NOT_YET), no chip.
  assert.match(
    article({ ...p, reasoning: "No release yet.", last_try_at: "2026-11-20T10:00:00Z" }),
    /<p class="ssr-meta">AI generated assessment, can be wrong · as of 20 Nov 2026 · independent app built on GenLayer<\/p>/
  );
  assert.match(
    article({ ...p, status: "KEPT", reasoning: "Released.", settled_at: "2026-11-20T10:00:00Z" }),
    /AI generated assessment, can be wrong · as of 20 Nov 2026 · independent app built on GenLayer <span class="ssr-chip">Final<\/span>/
  );
});

test("removed, not found and unavailable pages; noindex shell", () => {
  assert.equal(
    removedText({ reason: "copyright", date: "2026-11-09" }),
    "Removed from this site: copyright, 9 Nov 2026. The record on GenLayer's network is not controlled by this site."
  );
  const r = fillShell(SHELL, removedParts({ kind: "v", id: 1, removed: { reason: "legal", date: "2026-11-09" }, config }));
  assert.match(r, /<meta name="robots" content="noindex">/);
  assert.match(r, /"removed":\{"reason":"legal","date":"2026-11-09"\}/);
  assert.match(r, /<html lang="en">/);
  assert.match(r, new RegExp(`<title>Removed from this site · ${PRODUCT_NAME}</title>`));
  // an old caller that still passes a language gets the same English page
  assert.equal(fillShell(SHELL, removedParts({ kind: "v", id: 1, removed: { reason: "legal", date: "2026-11-09" }, config, lang: "de" })), r);
  assert.match(r, /<article class="ssr ssr-notice" lang="en">\n<h1>Removed from this site<\/h1>\n<p>Removed from this site: legal request, 9 Nov 2026\./);
  assert.equal(removedText({ reason: "__proto__", date: "" }), "Removed from this site: other. The record on GenLayer's network is not controlled by this site.");
  const nf = fillShell(SHELL, errorParts({ kind: "p", id: 9, error: "not_found", config }));
  assert.match(nf, /"error":"not_found"/);
  assert.match(nf, /<h1>Not found<\/h1>/);
  assert.match(fillShell(SHELL, errorParts({ kind: "v", id: 9, error: "unavailable", config })), /<h1>Temporarily unavailable<\/h1>/);
  assert.match(noindexShell(SHELL), /<meta name="robots" content="noindex">\n  <!--\/meta-->/);
});

test("generated text has no em dashes", () => {
  const all = [
    fillShell(SHELL, itemParts({ item: check(), config, site: "https://v.test" })),
    fillShell(SHELL, removedParts({ kind: "v", id: 1, removed: { reason: "other", date: "2026-11-09" }, config })),
    fillShell(SHELL, errorParts({ kind: "v", id: 1, error: "unavailable", config })),
  ].join("\n");
  assert.ok(!all.includes(String.fromCharCode(0x2014)));
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "worker", "ssr.js"), "utf8");
  assert.ok(!src.includes(String.fromCharCode(0x2014)));
});

test("a source headline with an em dash shows a comma in the article; the boot JSON keeps the stored title", () => {
  // Live check 1 on studionet cites a CNBC headline with an em dash.
  const D = String.fromCharCode(0x2014);
  const title = `Twitter is now owned by Elon Musk ${D} here's a brief history`;
  const item = check({ claim: "Twitter launched in 2006", sources: [{ id: "N8", title, outlet: "CNBC", url: "https://www.cnbc.com/x" }] });
  const parts = itemParts({ item, config, site: "https://v.test" });
  assert.ok(!parts.ssr.includes(D) && !parts.meta.includes(D), "no em dash in the article or the tags");
  assert.match(parts.ssr, />Twitter is now owned by Elon Musk, here&#39;s a brief history<\/a> · CNBC/);
  assert.equal(JSON.parse(parts.boot.match(/>([\s\S]*)<\/script>$/)[1]).item.sources[0].title, title, "the data is unchanged");
  assert.equal(noEmDash(`${D} Lead ${D} and${D}tail ${D}`), "Lead, and, tail");
  assert.equal(noEmDash(`Title ${String.fromCharCode(0x2013)} Outlet`), `Title ${String.fromCharCode(0x2013)} Outlet`, "en dashes stay");
});

test("clipped titles never split an emoji (no lone surrogate, which would print as a replacement box)", () => {
  const emoji = String.fromCodePoint(0x1f600);
  for (const n of [110, 111, 200]) assert.ok(clip(emoji.repeat(300), n).isWellFormed(), `clip at ${n}`);
  const item = check({ claim: emoji.repeat(150), summary: `False: ${emoji.repeat(150)}`, verdict: "FALSE" });
  const meta = itemMeta(item, { site: "https://outvoted.test" });
  assert.ok(meta.isWellFormed());
  assert.ok(itemTitle(item).isWellFormed());
});

test("sitemap escapes and dates entries", () => {
  const xml = sitemapXml("https://v.test", [{ kind: "v", id: 5, updated_at: "2026-11-09T10:00:00Z" }], ["/"]);
  assert.match(xml, /<url><loc>https:\/\/v\.test\/v\/5<\/loc><lastmod>2026-11-09<\/lastmod><\/url>/);
  assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
});

test("absolutizeMeta: relative og and twitter links gain the site, everything else stays", () => {
  const shell = `<html lang="en"><head>
  <!--meta--><title>Home</title>
  <meta property="og:url" content="/"><meta property="og:image" content='/og-home.png?v=1&amp;x=2'>
  <meta name="twitter:image" content="https://cdn.example/a.png"><meta property="og:image:secure_url" content="//cdn.example/b.png">
  <meta name="description" content="/not-a-link"><!--/meta-->
  <meta property="og:image" content="/outside-the-markers.png">
</head><body></body></html>`;
  const out = absolutizeMeta(shell, "https://v.test/", { canonical: "https://v.test/" });
  assert.match(out, /<meta property="og:url" content="https:\/\/v\.test\/">/);
  assert.match(out, /<meta property="og:image" content='https:\/\/v\.test\/og-home\.png\?v=1&amp;x=2'>/);
  assert.match(out, /content="https:\/\/cdn\.example\/a\.png"/);
  assert.match(out, /content="\/\/cdn\.example\/b\.png"/);
  assert.match(out, /<meta name="description" content="\/not-a-link">/);
  assert.match(out, /content="\/outside-the-markers\.png"/, "only the meta block is touched");
  assert.equal((out.match(/rel="canonical"/g) || []).length, 1);
  assert.equal(absolutizeMeta(out, "https://v.test", { canonical: "https://v.test/" }), out, "idempotent");
  // No usable origin: unchanged. A site with a path or a quote is not an origin.
  assert.equal(absolutizeMeta(shell, ""), shell);
  assert.equal(absolutizeMeta(shell, 'https://v.test/"><script>'), shell);
  // A shell without markers: the head is used.
  const plain = `<html><head><meta property="og:image" content="/x.png"></head><body></body></html>`;
  assert.match(absolutizeMeta(plain, "https://v.test", { canonical: "https://v.test/" }), /content="https:\/\/v\.test\/x\.png"><link|content="https:\/\/v\.test\/x\.png">\s*<link rel="canonical"/);
});
