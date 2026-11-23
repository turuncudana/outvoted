// Launch audit, website and configuration side: one test per confirmed finding (S-02, S-07,
// S-08, S-09, L-04, L-07, L-10, L-14, L-17, T-10, the npm audit note, the deploy scripts and the
// ignore file). Pages render as strings, so no browser is needed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { L, UI, PRODUCT_NAME } from "../src/copy.js";
import { CONTACT_EMAIL, PAGE_META, RETENTION } from "../shared/copy.js";
import { parseRoute, legacyTarget, safeLegacyTarget } from "../src/router.js";
import { normalizeConfig } from "../src/api.js";
import { renderReport } from "../src/views/report.js";
import { renderFailure } from "../src/views/tx.js";
import { renderHow, EXAMPLE_TX } from "../src/views/how.js";
import { renderPromises } from "../src/views/promises.js";
import { renderLegal } from "../src/views/legal.js";
import { footerLinks, contractLine } from "../src/views/chrome.js";
import { describe as describeError, AppError } from "../src/errors.js";
import { EVENT_RETENTION_DAYS, REPORT_RETENTION_DAYS } from "../worker/metrics.js";
import * as cards from "../worker/card.js";

const WEB = new URL("..", import.meta.url);
const ROOT = new URL("../..", import.meta.url);
const read = (rel, base = WEB) => readFileSync(new URL(rel, base), "utf8");
const config = normalizeConfig({ site_origin: "https://outvoted.example", explorer: "https://explorer.example", contract: "0xC5d807ee4dbdA3678EB1a1082203550Fc1449262", gen: "s2", network: "testnet-example" }, "https://outvoted.example");
const ctx = (extra = {}) => ({ L, config: { ...config, ...extra }, now: Date.parse("2026-11-11T12:00:00Z") });
const EM_DASH = String.fromCharCode(0x2014);

// ------------------------------------------------------------------ S-07, L-10

test("L-10: no page load asks another site for anything: fonts are served from /fonts", () => {
  const html = read("public/index.html");
  const css = read("public/styles.css");
  assert.ok(!/fonts\.googleapis\.com|fonts\.gstatic\.com/.test(html + css), "no Google Fonts");
  const external = [...html.matchAll(/<(?:link|script|img)\b[^>]*\b(?:href|src)="(https?:)?\/\/[^"]+"/g)].map((m) => m[0]);
  assert.deepEqual(external, [], "no stylesheet, script, preconnect or image from another origin");
  const faces = [...css.matchAll(/@font-face\s*\{[^}]*\}/g)].map((m) => m[0]);
  assert.ok(faces.length >= 5, `${faces.length} @font-face rules`);
  const weights = new Set();
  for (const f of faces) {
    assert.match(f, /font-family:\s*"?Inter"?/);
    assert.match(f, /font-display:\s*swap/);
    const file = f.match(/url\("?(\/fonts\/[^")]+)"?\)/)?.[1];
    assert.ok(file && existsSync(new URL(`public${file}`, WEB)), `${file} exists`);
    weights.add(f.match(/font-weight:\s*(\d+)/)?.[1]);
  }
  for (const w of ["400", "500", "600", "700", "800"]) assert.ok(weights.has(w), `weight ${w}`);
  assert.ok(!/JetBrains Mono/.test(css), "code uses the system monospace font; no font file is missing");
  assert.match(html, /<link rel="preload" href="\/fonts\/[^"]+\.woff2" as="font" type="font\/woff2" crossorigin>/);
});

test("L-08: real icon files for browsers and unfurlers that ignore the inline SVG icon", () => {
  const html = read("public/index.html");
  assert.match(html, /<link rel="icon" href="\/favicon\.ico" sizes="32x32">/);
  assert.match(html, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png">/);
  const ico = readFileSync(new URL("public/favicon.ico", WEB));
  assert.deepEqual([...ico.subarray(0, 4)], [0, 0, 1, 0]);
  const png = readFileSync(new URL("public/apple-touch-icon.png", WEB));
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 180);
});

// ------------------------------------------------------------------ L-14

test("L-14: text fields keep a visible focus ring", () => {
  const css = read("public/styles.css");
  const rule = css.split("\n").find((l) => l.includes(".ask textarea:focus-visible"));
  assert.ok(rule, "the focus rule for the fields");
  assert.match(rule, /:focus-visible/);
  // The ring is the accent colour since the design refresh (docs/design-refresh.md section 3.3).
  assert.match(rule, /outline:\s*3px solid var\(--accent\)/);
  const fields = css.split("\n").filter((l) => /^\.ask textarea[:,]/.test(l) || /^\s+display: block; width: 100%; background: var\(--field\)/.test(l));
  assert.ok(fields.length >= 3, "the field rules");
  assert.ok(!/outline:\s*none/.test(fields.join("\n")), "the fields never remove their outline");
  assert.match(css, /(?:^|\n):focus-visible \{ outline: 3px solid var\(--accent\); outline-offset: 3px; \}/, "everything else that takes focus shows the same ring");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\*, \*::before, \*::after \{ animation: none !important; transition: none !important;/, "motion stops for readers who ask for less");
});

// ------------------------------------------------------------------ S-08

test("S-08: a crafted legacy hash never becomes a path the app cannot show", () => {
  const evil = legacyTarget("#/%5Cevil.example");
  assert.ok(!evil.includes("\\"), `no backslash: ${evil}`);
  assert.equal(new URL(evil, "https://site.example").origin, "https://site.example", "stays on this site");
  for (const h of ["#/%5Cevil.example", "#/\\evil.example", "#//evil.example", "#/%5C%5Cevil.example/x", "#/nope"]) {
    assert.equal(safeLegacyTarget(h), null, h);
  }
  assert.equal(safeLegacyTarget("#/v/5?tx=0xabc"), "/v/5");
  assert.equal(safeLegacyTarget("#/promises"), "/promises");
  assert.equal(safeLegacyTarget("#/"), "/");
  assert.equal(safeLegacyTarget("#src-N1"), null);
  assert.equal(parseRoute("/\\evil.example").name, "notfound");
  const app = read("src/app.js");
  assert.ok(!/legacyTarget\(location\.hash\)/.test(app.replace(/safeLegacyTarget\(location\.hash\)/g, "")), "app.js only uses the checked target");
  assert.match(app, /function replaceUrl\(/);
  assert.match(app, /try \{\s*history\.replaceState/);
});

// ------------------------------------------------------------------ S-09

test("S-09: the report form's id and the failure screen's Back link cannot carry markup or another site", () => {
  const html = renderReport("v", 'x"><img src=x onerror=alert(8)>', ctx());
  assert.ok(!html.includes("<img"), "the id is escaped");
  assert.match(renderReport("v", 7, ctx()), /for="report-note-v7"/);
  const d = describeError(new AppError("already_settled"));
  const fail = (back) => renderFailure(d, { hash: "", explorer: "", canRetry: false, back }, ctx());
  assert.match(fail("/p/3"), /<a class="btn" href="\/p\/3">/);
  assert.match(fail("/promises"), /href="\/promises"/);
  for (const back of ["javascript:alert(1)", "https://evil.example/", "//evil.example", "/p/3\"><script>", "/api/admin/pause"]) {
    const out = fail(back);
    assert.ok(!out.includes("evil.example") && !out.includes("javascript:") && !out.includes("/api/"), back);
    assert.match(out, /href="\/"/, "falls back to the home page");
  }
});

// ------------------------------------------------------------------ S-02 (the browser key)

test("S-02: a promise is refused when the browser cannot keep its key, and the form says what the key is", async () => {
  const { writeRequest } = await import("../src/chain.js");
  const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => null, setItem: () => { throw new Error("storage is blocked"); }, removeItem: () => {} },
  });
  try {
    await assert.rejects(() => writeRequest("make_promise", ["", "text", "https://example.org", "2027-01-01"], { ...config, rpc: "http://127.0.0.1:9/never" }), (e) => e.code === "no_storage");
  } finally {
    if (real) Object.defineProperty(globalThis, "localStorage", real);
    else delete globalThis.localStorage;
  }
  const d = describeError(new AppError("no_storage"));
  assert.equal(d.code, "no_storage");
  assert.match(d.body, /storage/i);
  assert.ok(!d.actions.includes("retry"), "trying again would not help");
  const form = renderPromises(ctx(), {});
  assert.ok(form.includes("Your promise belongs to this browser"), "the promise form explains the browser key");
  assert.match(L("pf.identity"), /this browser/i);
  assert.match(L("pf.identity"), /clear/i);
});

// ------------------------------------------------------------------ L-04

test("L-04: privacy and terms pages exist, are linked from every page and say what is stored", () => {
  assert.equal(parseRoute("/privacy").name, "privacy");
  assert.equal(parseRoute("/terms").name, "terms");
  for (const p of ["/privacy", "/terms"]) assert.ok(PAGE_META[p]?.title && PAGE_META[p]?.description, p);
  const plain = (html) => html.replace(/&#39;/g, "'");
  const privacy = plain(renderLegal("privacy", ctx()));
  const terms = plain(renderLegal("terms", ctx()));
  for (const html of [privacy, terms]) {
    assert.match(html, /<h1 tabindex="-1">/);
    assert.ok((html.match(/<h2>/g) || []).length >= 5);
    assert.ok(!html.includes(EM_DASH), "no em dash");
    assert.ok(!/\{[a-z_]+\}/.test(html), "no unfilled placeholder");
    assert.match(html, /Report/);
  }
  for (const word of ["public", "localStorage", "IP address", "user agent", "country", "Cloudflare", "cookies", "X's official embed", "removals log"]) {
    assert.ok(privacy.includes(word), `privacy mentions ${word}`);
  }
  // The retention the page states is the retention the cron enforces.
  assert.deepEqual(RETENTION, { events_days: EVENT_RETENTION_DAYS, reports_days: REPORT_RETENTION_DAYS });
  assert.ok(privacy.includes(`${EVENT_RETENTION_DAYS} days`) && privacy.includes(`${REPORT_RETENTION_DAYS} days`));
  for (const word of ["AI", "can be wrong", "not legal, medical, financial or investment advice", "test network", "removals log", "warranty"]) {
    assert.ok(terms.includes(word), `terms mention ${word}`);
  }
  assert.ok(!/\b(bet|stake[sd]?|wager|odds)\b/i.test(terms.replace(/no payments, stakes, tokens or rewards/i, "")), "nothing about betting");
  // A contact address shows once the owner sets one; until then the Report link is the channel.
  assert.equal(typeof CONTACT_EMAIL, "string");
  assert.ok(renderLegal("privacy", ctx(), { contact: "takedown@outvoted.example" }).includes('href="mailto:takedown@outvoted.example"'));
  assert.ok(!privacy.includes("mailto:") || CONTACT_EMAIL);
  // Footer: in the app and in the static shell (for readers without JavaScript).
  const links = footerLinks(L);
  const shell = read("public/index.html");
  for (const href of ["/how", "/stats", "/removed", "/privacy", "/terms"]) {
    assert.ok(links.includes(`href="${href}"`), `app footer links ${href}`);
    assert.ok(new RegExp(`data-foot-links>.*href="${href}"`).test(shell), `shell footer links ${href}`);
  }
});

test("every app page the router knows has head tags of its own, with the words the page uses", () => {
  const router = read("src/router.js");
  const pages = [...router.match(/const PAGES = \{([^}]*)\}/)[1].matchAll(/"(\/[a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(pages.sort(), Object.keys(PAGE_META).sort());
  assert.equal(PAGE_META["/promises"].title, L("nav.promises"));
  assert.equal(PAGE_META["/how"].title, L("nav.how"));
  assert.equal(PAGE_META["/stats"].title, L("stats.title"));
  assert.equal(PAGE_META["/removed"].title, L("removed.title"));
  assert.equal(PAGE_META["/privacy"].title, L("privacy.title"));
  assert.equal(PAGE_META["/terms"].title, L("terms.title"));
  for (const m of Object.values(PAGE_META)) {
    assert.ok(m.description.length >= 40 && m.description.length <= 200, m.description);
    assert.ok(!m.description.includes(EM_DASH));
  }
});

// ------------------------------------------------------------------ L-07, L-17, T-10

test("L-07: the worked example links the explorer of the network that transaction is on", () => {
  const html = renderHow(ctx({ explorer: "https://explorer.another-network.example" }));
  assert.ok(html.includes(`https://explorer-studio.genlayer.com/tx/${EXAMPLE_TX}`), "the example's own explorer");
  assert.ok(!html.includes(`another-network.example/tx/${EXAMPLE_TX}`), "not the live network's explorer, which never saw this hash");
  assert.ok(html.includes("https://explorer.another-network.example/address/"), "the contract link still follows the live network");
});

test("L-17: the trust copy promises only what the site shows", () => {
  const s = L("how.s4.short");
  assert.ok(renderHow(ctx()).replace(/&#39;/g, "'").includes(s), "the page prints it");
  assert.ok(s.startsWith("Every verdict, and every change to the contract's code, is public on GenLayer's test network."));
  assert.ok(!/corrections are added openly/.test(s), "there is no corrections page");
  assert.match(s, /second panel/);
  assert.match(s, /removals log/);
});

test("T-10: the footer names the network the Worker reports, not a fixed one", () => {
  assert.ok(!/studionet/i.test(UI["foot.contract"]), UI["foot.contract"]);
  const line = contractLine(ctx().config, L);
  assert.match(line, /on GenLayer testnet-example/);
  assert.match(line, /href="https:\/\/explorer\.example\/address\/0xC5d8/);
  assert.equal(contractLine({ ...config, contract: "" }, L), "");
});

// ------------------------------------------------------------------ npm audit (satori)

test("card HTML: text from an item never lands in a style or src attribute", () => {
  const nasty = `x" onload="alert(1)"><b style="color:red">`;
  const item = { kind: "v", id: 7, verdict: "FALSE", claim: `Claim ${nasty}`, summary: `False: ${nasty}`, created_at: "2026-11-10T10:00:00Z", jury: null };
  const promise = { kind: "p", id: 9, status: "KEPT", text: `Promise ${nasty}`, reasoning: nasty, deadline: "2026-12-31", handle: "some_one", handle_verified: true, maker: `0x${"ab".repeat(20)}`, jury: null };
  for (const html of [cards.checkCard(item, { domain: "outvoted.example" }), cards.promiseCard(promise, { domain: "outvoted.example" })]) {
    // Every real tag on the card: none carries the item's words, in any attribute.
    const tags = html.match(/<[a-zA-Z][^<>]*>/g) || [];
    assert.ok(tags.length > 5);
    for (const tag of tags) assert.ok(!/alert|onload|color:red|Claim|Promise/.test(tag), `item text inside a tag: ${tag.slice(0, 100)}`);
    assert.ok(!html.includes("<b style"), "markup from the item is not markup on the card");
  }
});

// ------------------------------------------------------------------ scripts and configuration

test("deploy scripts: the site and the contract have separate, clearly named commands", () => {
  const pkg = JSON.parse(read("package.json"));
  assert.equal(pkg.scripts.deploy, undefined, "no bare 'deploy' that could be taken for the site");
  assert.match(pkg.scripts["deploy:contract"], /scripts\/deploy\.mjs/);
  assert.match(pkg.scripts["deploy:site"], /scripts\/deploy-site\.mjs/);
  assert.ok(pkg.description.length > 20);
  const site = read("scripts/deploy-site.mjs");
  for (const s of ["SITE_ORIGIN", "00000000-0000-0000-0000-000000000000", "ADMIN_TOKEN", "npm run build", "migrations apply", "--env", "production"]) {
    assert.ok(site.includes(s), `deploy-site.mjs handles ${s}`);
  }
  assert.ok(existsSync(new URL("DEPLOY.md", WEB)), "the runbook");
  const runbook = read("DEPLOY.md");
  for (const s of ["wrangler secret put ADMIN_TOKEN", "/api/health", "/api/admin/pause", "rollback", "/api/admin/reports"]) assert.ok(runbook.includes(s), s);
  assert.ok(!runbook.includes(EM_DASH));
});

test("preflight: deploy:site refuses placeholders and passes a filled configuration", async () => {
  const { preflight } = await import("../scripts/deploy-site.mjs");
  // Start from the placeholder state whatever the file on disk holds (it is filled once the site has an address).
  const toml = read("wrangler.toml")
    .replace(/(\[env\.production\.vars\]\nSITE_ORIGIN = )"[^"]*"/, '$1""')
    .replace(/\nroutes = \[\{ pattern = "[^"]+"/, '\n# routes = [{ pattern = "outvoted.example"')
    .replace(/(\[\[env\.production\.d1_databases\]\][\s\S]*?database_id = )"[^"]+"/, '$1"00000000-0000-0000-0000-000000000000"');
  const now = preflight(toml);
  assert.ok(now.some((p) => /SITE_ORIGIN/.test(p)) && now.some((p) => /database_id/.test(p)) && now.some((p) => /routes/.test(p)), now.join("; "));
  const filled = toml
    .replace(/(\[env\.production\.vars\]\nSITE_ORIGIN = )""/, '$1"https://outvoted.example"')
    .replace(/# routes = \[/, "routes = [")
    .replace(/(\[\[env\.production\.d1_databases\]\][\s\S]*?database_id = )"[^"]+"/, '$1"3f2a1b4c-0000-4000-8000-123456789abc"');
  assert.deepEqual(preflight(filled), []);
  assert.ok(preflight(filled.replace('"https://outvoted.example"', '"http://outvoted.example/"')).some((p) => /https/.test(p)));
  assert.ok(preflight(filled.replace('ENFORCE_SITE_ORIGIN = "true"', 'ALLOW_DEV_OVERRIDES = "true"')).some((p) => /ALLOW_DEV_OVERRIDES/.test(p)));
});

test("L-05: the admin script builds the right request and never takes the token as an argument", async () => {
  const { plan } = await import("../scripts/admin.mjs");
  assert.deepEqual(plan(["https://outvoted.example/", "reports", "20"]), { url: "https://outvoted.example/api/admin/reports?limit=20", method: "GET", auth: true });
  assert.deepEqual(plan(["https://outvoted.example", "queue"]), { url: "https://outvoted.example/api/admin/queue", method: "GET", auth: true });
  assert.deepEqual(plan(["http://localhost:8791", "hide", "v", "12", "private_person"]).body, { kind: "v", id: 12, reason: "private_person" });
  assert.deepEqual(plan(["https://outvoted.example", "pause", "on"]).body, { paused: true });
  assert.deepEqual(plan(["https://outvoted.example", "pause", "off"]).body, { paused: false });
  assert.equal(plan(["https://outvoted.example", "health"]).auth, false);
  for (const bad of [["reports"], ["https://outvoted.example", "pause"], ["https://outvoted.example", "hide", "x", "1", "other"], ["https://outvoted.example", "review", "v", "0"], ["https://outvoted.example", "nothing"]]) {
    assert.ok(plan(bad).error, bad.join(" "));
  }
  assert.ok(!/process\.argv[^\n]*token/i.test(read("scripts/admin.mjs")), "the token is read from the environment only");
});

test("the proposed .gitignore covers secrets, local state and build output; examples name the variables", () => {
  const ignore = read(".gitignore", ROOT).split(/\r?\n/);
  for (const line of [".env", ".env.*", "!.env.example", "web/.dev.vars", "web/.dev.vars.*", "!web/.dev.vars.example", "node_modules/", ".wrangler/", ".claude/", "research/", "*.map", "web/public/js/", "*.log", "*.pem", ".DS_Store"]) {
    assert.ok(ignore.includes(line), `.gitignore lacks ${line}`);
  }
  const example = read(".dev.vars.example");
  assert.match(example, /^ADMIN_TOKEN=$/m, "the name, never a value");
  assert.ok(!/^[A-Z_]+=.+$/m.test(example), "no values in the example file");
});

test("no file the site ships carries a local path or a secret-looking value", () => {
  const hits = [];
  const walk = (dir) => {
    for (const name of readdirSync(new URL(dir, WEB), { withFileTypes: true })) {
      if (name.isDirectory()) {
        if (!["node_modules", "fonts", "js", ".wrangler"].includes(name.name)) walk(`${dir}${name.name}/`);
      } else if (/\.(js|mjs|html|css|toml|md|txt|json|example)$|^_headers$/.test(name.name) && name.name !== "package-lock.json") {
        const text = read(`${dir}${name.name}`);
        if (/[A-Za-z]:[\\/]Users[\\/]|AppData[\\/]/.test(text) && !/audit-site\.test\.mjs$/.test(name.name)) hits.push(`${dir}${name.name}: local path`);
        if (!dir.startsWith("test/") && /(?:ADMIN_TOKEN|DEPLOYER_KEY)\s*[=:]\s*["']?[A-Za-z0-9+/_-]{16,}/.test(text)) hits.push(`${dir}${name.name}: secret`);
      }
    }
  };
  for (const d of ["src/", "worker/", "shared/", "public/", "scripts/", "migrations/", "test/"]) walk(d);
  for (const f of ["wrangler.toml", "package.json", "DEPLOY.md", ".dev.vars.example"]) {
    if (/[A-Za-z]:[\\/]Users[\\/]/.test(read(f))) hits.push(`${f}: local path`);
  }
  assert.deepEqual(hits, []);
  assert.equal(PRODUCT_NAME.length > 0, true);
});
