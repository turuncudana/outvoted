// Server-side HTML for /v/:id and /p/:id: link-preview meta tags, a plain server-rendered
// article (for crawlers, unfurlers and no-JS readers) and the boot JSON the app renders from.
// Pure string functions over the page shell's markers (docs/v2-spec.md section 5). Every page is
// English (<html lang="en">), whatever language the item's source post was written in.

import { PRODUCT_NAME, label, promiseReasoning, t, unlabel, voteLine } from "../shared/copy.js";

export const LANG = "en";

// Words used only here.
const W = {
  evidence: "What the evidence shows",
  sources: "Sources",
  as_of: (d) => `as of ${d}`,
  made: (d) => `Made on ${d}`,
  provisional: "Provisional",
  final: "Final",
  explorer: "See the transaction on GenLayer's explorer",
  explorer_contract: "See the contract on GenLayer's explorer",
  newer: (id) => `Newer check of the same post or claim: #${id}`,
  proof: "Proof",
  promise: "Promise",
  promised: (h) => `@${h} promised`,
  settled: (l) => `Promise ${l.toLowerCase()}`,
  removed: "Removed from this site",
  removed_note: "The record on GenLayer's network is not controlled by this site.",
  not_found: "Not found",
  not_found_note: "There is nothing at this address yet.",
  unavailable: "Temporarily unavailable",
  unavailable_note: "GenLayer's test network is busy. Try again in a minute.",
};

// Takedown and report categories, shown as "<reason category>" on the removal notice.
export const REASONS = {
  wrong_author: "wrong author", private_person: "private person", harassment: "harassment or hate",
  illegal: "illegal content", copyright: "copyright", legal: "legal request", other: "other",
};
export const reasonText = (code) => (Object.hasOwn(REASONS, code) ? REASONS[code] : REASONS.other);

// ------------------------------------------------------------------ escaping

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

// Only http(s) links ever reach an href.
export function safeUrl(u) {
  try {
    const x = new URL(String(u || ""));
    return x.protocol === "https:" || x.protocol === "http:" ? x.href : "";
  } catch {
    return "";
  }
}

// JSON inside <script type="application/json">: nothing can close the tag or open a comment.
const LINE_SEP = new RegExp(String.fromCharCode(0x2028), "g");
const PARA_SEP = new RegExp(String.fromCharCode(0x2029), "g");
export const jsonForScript = (obj) =>
  JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(LINE_SEP, "\\u2028")
    .replace(PARA_SEP, "\\u2029");

// At most n characters, counted by code point, so an emoji is never cut in half (a lone
// surrogate prints as a replacement box in titles and previews).
export function clip(s, n) {
  s = String(s ?? "").replace(/\s+/g, " ").trim();
  const chars = Array.from(s);
  if (chars.length <= n) return s;
  const cut = chars.slice(0, n - 1).join("");
  const sp = cut.lastIndexOf(" ");
  return (sp > n * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.]+$/, "") + "…";
}

// "9 Nov 2026"
export function fmtDate(value) {
  const s = String(value || "");
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : s);
  if (Number.isNaN(d.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

const statusOf = (item) => (item.kind === "v" ? item.verdict : item.status);
// "0xFBFe…3f34"
const shortAddress = (a) => (/^0x[0-9a-fA-F]{40}$/.test(String(a ?? "")) ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const host = (u) => {
  try {
    return new URL(u).host.replace(/^www\./, "");
  } catch {
    return "";
  }
};

// ------------------------------------------------------------------ titles and descriptions

export function itemTitle(item) {
  const L = label(statusOf(item));
  if (item.kind === "v") return `${L}: ${clip(item.claim, 110)}`;
  if (item.status === "OPEN") {
    const who = item.handle && item.handle_verified ? W.promised(item.handle) : W.promise;
    return `${who}: ${clip(item.text, 110)}`;
  }
  return `${W.settled(L)}: ${clip(item.text, 110)}`;
}

// "<Label>: <claim>" for og:image:alt and twitter:image:alt (BN-07).
export const imageAlt = (item) => `${label(statusOf(item))}: ${clip(item.kind === "v" ? item.claim : item.text, 200)}`;

export function panelLine(item) {
  const line = voteLine(item.jury);
  if (line) return line;
  return t(item.kind === "p" && item.status === "OPEN" ? "will_check" : "checked_by");
}

// The model's summary may end without a full stop (live: "True: Gabriel García Márquez won the Nobel
// Prize in Literature in 1982"); the panel line follows it, so it gets one.
const ENDED = /[.!?…]["'”’)\]]*$/;
const sentence = (s) => (!s || ENDED.test(s) ? s : `${s}.`);

// A summary the contract cut short: it keeps at most 120 characters, cuts at a whole word and
// leaves no mark (contracts/outvoted.py _cut_words), so a cut summary is a long text that ends
// without a full stop (live: "... barely visible from low Earth orbit under ideal"). It gets an
// ellipsis, on the page and in the description tags, so it never reads as a finished sentence.
// A short summary without a full stop is complete and stays as it is. The same rule as markCut in
// web/src/html.js (the app's page and the share text), so the server page and the app agree.
export const CUT_FROM = 100;
export function cutMark(s) {
  const text = String(s ?? "").trim();
  if (!text || ENDED.test(text)) return text;
  return Array.from(text).length > CUT_FROM ? `${text.replace(/[\s,;:·-]+$/u, "")}…` : text;
}
// A check's summary as shown: without its label, marked when it was cut.
export const summaryText = (item) => cutMark(unlabel(item?.summary));

export function itemDescription(item) {
  const panel = panelLine(item);
  if (item.kind === "v") return `${sentence(clip(summaryText(item) || item.claim, 200))} ${panel}.`;
  if (item.status === "OPEN") return `${t("due")} ${fmtDate(item.deadline)}. ${panel}.`;
  return `${sentence(clip(promiseReasoning(item.reasoning) || item.text, 200))} ${panel}.`;
}

// ------------------------------------------------------------------ head tags

export function itemMeta(item, { site, product = PRODUCT_NAME, noindex = false }) {
  const url = `${site}/${item.kind}/${item.id}`;
  const title = `${itemTitle(item)} · ${product}`;
  const description = itemDescription(item);
  const image = `${site}/og/${item.kind}/${item.id}.png?s=${encodeURIComponent(statusOf(item) || "")}`;
  const alt = imageAlt(item);
  return [
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(description)}">`,
    noindex ? `<meta name="robots" content="noindex">` : "",
    `<link rel="canonical" href="${esc(url)}">`,
    `<meta property="og:type" content="article">`,
    `<meta property="og:site_name" content="${esc(product)}">`,
    `<meta property="og:locale" content="en_US">`,
    `<meta property="og:url" content="${esc(url)}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(description)}">`,
    `<meta property="og:image" content="${esc(image)}">`,
    `<meta property="og:image:width" content="1200">`,
    `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="${esc(alt)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(title)}">`,
    `<meta name="twitter:description" content="${esc(description)}">`,
    `<meta name="twitter:image" content="${esc(image)}">`,
    `<meta name="twitter:image:alt" content="${esc(alt)}">`,
  ]
    .filter(Boolean)
    .join("\n  ");
}

// Tags for pages without an item (removed, not found, unavailable): never indexed.
export function plainMeta({ title, description = "", product = PRODUCT_NAME, canonical = "" }) {
  return [
    `<title>${esc(title)} · ${esc(product)}</title>`,
    description ? `<meta name="description" content="${esc(description)}">` : "",
    `<meta name="robots" content="noindex">`,
    canonical ? `<link rel="canonical" href="${esc(canonical)}">` : "",
    `<meta property="og:site_name" content="${esc(product)}">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta name="twitter:card" content="summary">`,
  ]
    .filter(Boolean)
    .join("\n  ");
}

// ------------------------------------------------------------------ article

// Source headlines are stored as the outlet published them, but pages show no em dash: an em
// dash and the spaces around it become ", " (the contract's rule for model text; the same helper
// as noEmDash in web/src/html.js). The boot JSON keeps the stored title. Built from its code
// point, so this file holds no em dash.
const EM_DASH = String.fromCharCode(0x2014);
export function noEmDash(s) {
  const text = String(s ?? "");
  if (!text.includes(EM_DASH)) return text;
  return text.split(EM_DASH).map((part) => part.trim()).filter(Boolean).join(", ");
}

function sourcesList(sources) {
  const rows = (Array.isArray(sources) ? sources : [])
    .map((s) => {
      const href = safeUrl(s?.url);
      if (!href) return "";
      const name = noEmDash(s.title) || host(href);
      const outlet = s.outlet || host(href);
      const tag = s.id ? `<span class="ssr-src-id">[${esc(s.id)}]</span> ` : "";
      return `<li>${tag}<a href="${esc(href)}" rel="nofollow noopener ugc" target="_blank">${esc(name)}</a>${outlet ? ` · ${esc(outlet)}` : ""}</li>`;
    })
    .filter(Boolean);
  return rows.length ? `<ol class="ssr-sources">${rows.join("")}</ol>` : "";
}

// explorer_url is the creating transaction, or the contract's address while that transaction is
// not known (web/worker/mirror.js toItem): the link says which, by the shape of the address, the
// same test as the app's panel (web/src/views/panel.js).
export const isTxUrl = (u) => /\/tx\/0x[0-9a-f]{64}$/i.test(String(u || ""));

function footer(item) {
  const ex = safeUrl(item.explorer_url);
  const explorer = ex
    ? `<p class="ssr-explorer"><a href="${esc(ex)}" rel="noopener" target="_blank">${esc(isTxUrl(ex) ? W.explorer : W.explorer_contract)}</a></p>`
    : "";
  // As on the app's page: an open promise has no Provisional or Final chip (it is not decided),
  // and until the validators have looked at it there is no assessment, so no AI disclaimer either,
  // only when it was made.
  const open = item.kind === "p" && item.status === "OPEN";
  if (open && !item.reasoning) {
    const made = fmtDate(item.created_at);
    const parts = [made ? W.made(made) : "", t("built_on")].filter(Boolean);
    return `<p class="ssr-meta">${parts.map(esc).join(" · ")}</p>` + explorer;
  }
  const when = item.kind === "v" ? item.created_at : item.settled_at || item.last_try_at || item.created_at;
  const parts = [t("disclaimer")];
  const d = fmtDate(when);
  if (d) parts.push(W.as_of(d));
  parts.push(t("built_on"));
  const chip = open ? "" : ` <span class="ssr-chip">${esc(item.provisional ? W.provisional : W.final)}</span>`;
  return `<p class="ssr-meta">${parts.map(esc).join(" · ")}${chip}</p>` + explorer;
}

// newer: the id of a newer check of the same post or claim (a second panel), when there is one.
export function article(item, { newer = 0 } = {}) {
  const status = statusOf(item);
  const cls = `ssr-label ssr-${String(status || "").toLowerCase()}`;
  const out = [`<article class="ssr" lang="${LANG}">`];
  if (item.kind === "v") {
    out.push(`<p class="ssr-kicker">${esc(t("kicker"))}</p>`);
    out.push(`<h1 class="ssr-claim">“${esc(item.claim)}”</h1>`);
    out.push(`<p class="${esc(cls)}">${esc(label(status))}</p>`);
    out.push(`<h2>${esc(W.evidence)}</h2>`);
    if (item.summary) out.push(`<p class="ssr-summary">${esc(summaryText(item))}</p>`);
    if (item.reasoning) out.push(`<p class="ssr-reasoning">${esc(item.reasoning)}</p>`);
    const src = sourcesList(item.sources);
    if (src) out.push(`<h2>${esc(W.sources)}</h2>${src}`);
  } else {
    out.push(`<p class="ssr-kicker">${esc(t("promise_kicker"))}</p>`);
    out.push(`<h1 class="ssr-claim">“${esc(item.text)}”</h1>`);
    out.push(`<p class="${esc(cls)}">${esc(label(status))}</p>`);
    // A handle only once verified (BN-17); before that, the maker's short address (the share card shows neither).
    const unverified = t("unverified");
    const who =
      item.handle && item.handle_verified === true
        ? `@${item.handle}`
        : shortAddress(item.maker)
          ? `${unverified.charAt(0).toUpperCase()}${unverified.slice(1)} · ${shortAddress(item.maker)}`
          : "";
    const due = item.deadline ? `${t("due")} ${fmtDate(item.deadline)}` : "";
    const line = [who, due].filter(Boolean).map(esc).join(" · ");
    if (line) out.push(`<p class="ssr-byline">${line}</p>`);
    if (item.reasoning) {
      out.push(`<h2>${esc(W.evidence)}</h2>`);
      out.push(`<p class="ssr-reasoning">${esc(promiseReasoning(item.reasoning))}</p>`);
    }
    const proof = safeUrl(item.proof_url);
    if (proof) {
      out.push(`<p class="ssr-proof">${esc(W.proof)}: <a href="${esc(proof)}" rel="nofollow noopener ugc" target="_blank">${esc(host(proof) || proof)}</a></p>`);
    }
  }
  out.push(`<p class="ssr-panel">${esc(panelLine(item))}</p>`);
  if (item.kind === "v" && Number.isSafeInteger(Number(newer)) && Number(newer) > 0) {
    out.push(`<p class="ssr-newer"><a href="/v/${esc(Number(newer))}">${esc(W.newer(Number(newer)))}</a></p>`);
  }
  out.push(footer(item));
  out.push(`</article>`);
  return out.join("\n");
}

export function noticeArticle({ title, note }) {
  return `<article class="ssr ssr-notice" lang="${LANG}">\n<h1>${esc(title)}</h1>\n<p>${esc(note)}</p>\n</article>`;
}

// "Removed from this site: <reason category>, <date>. The record on GenLayer's network is not
// controlled by this site."
export function removedText(removed) {
  const d = fmtDate(removed?.date);
  return `${W.removed}: ${reasonText(removed?.reason)}${d ? `, ${d}` : ""}. ${W.removed_note}`;
}

export function removedParts({ kind, id, removed, config, product = PRODUCT_NAME }) {
  return {
    lang: LANG,
    meta: plainMeta({ title: W.removed, product }),
    ssr: noticeArticle({ title: W.removed, note: removedText(removed) }),
    boot: bootScript({ kind, id, removed: { reason: removed.reason, date: removed.date }, config }),
  };
}

export function errorParts({ kind, id, error, config, product = PRODUCT_NAME }) {
  const nf = error === "not_found";
  const title = nf ? W.not_found : W.unavailable;
  return {
    lang: LANG,
    meta: plainMeta({ title, product }),
    ssr: noticeArticle({ title, note: nf ? W.not_found_note : W.unavailable_note }),
    boot: bootScript({ kind, id, error, config }),
  };
}

export function itemParts({ item, config, site, product = PRODUCT_NAME, noindex = false, newer = 0 }) {
  return {
    lang: LANG,
    meta: itemMeta(item, { site, product, noindex }),
    ssr: article(item, { newer }),
    boot: bootScript({ kind: item.kind, item, config }),
  };
}

export const bootScript = (payload) => `<script id="boot" type="application/json">${jsonForScript(payload)}</script>`;

// ------------------------------------------------------------------ the shell

const META_RE = /<!--meta-->[\s\S]*?<!--\/meta-->/;

// Fill web/public/index.html: replace what sits between <!--meta--> and <!--/meta-->, the
// <!--ssr--> and <!--boot--> markers, and <html lang>. Falls back to sensible spots when a
// marker is missing. Replacements use functions, so "$&" in item text stays literal.
export function fillShell(shell, { lang, meta, ssr, boot }) {
  let html = String(shell || "");
  if (lang) {
    html = html.replace(/<html\b([^>]*)>/i, (m, attrs) =>
      /\blang\s*=/.test(attrs)
        ? `<html${attrs.replace(/\blang\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, () => `lang="${esc(lang)}"`)}>`
        : `<html lang="${esc(lang)}"${attrs}>`
    );
  }
  if (meta !== undefined) {
    if (META_RE.test(html)) html = html.replace(META_RE, () => `<!--meta-->\n  ${meta}\n  <!--/meta-->`);
    else {
      html = html
        .replace(/<title>[\s\S]*?<\/title>\s*/i, "")
        .replace(/<meta\s+(?:name|property)=["'](?:description|og:[^"']*|twitter:[^"']*)["'][^>]*>\s*/gi, "");
      html = /<\/head>/i.test(html) ? html.replace(/<\/head>/i, () => `  ${meta}\n</head>`) : `${meta}\n${html}`;
    }
  }
  if (ssr !== undefined) {
    if (html.includes("<!--ssr-->")) html = html.replace("<!--ssr-->", () => ssr);
    else if (/<main\b[^>]*id=["']app["'][^>]*>/i.test(html)) html = html.replace(/<main\b[^>]*id=["']app["'][^>]*>/i, (m) => m + ssr);
  }
  if (boot !== undefined) {
    if (html.includes("<!--boot-->")) html = html.replace("<!--boot-->", () => boot);
    else if (/<script\b[^>]*type=["']module["']/i.test(html)) html = html.replace(/<script\b[^>]*type=["']module["']/i, (m) => `${boot}\n  ${m}`);
    else if (/<\/body>/i.test(html)) html = html.replace(/<\/body>/i, () => `${boot}\n</body>`);
    else html += boot;
  }
  return html;
}

// The shell's own tags (home page and app paths): link previews need absolute og:url, og:image
// and twitter:image links, and only the Worker knows the site's origin. Relative links inside
// the meta block (or the whole head of a shell without markers) gain `site`; an optional
// canonical link is added when the shell has none.
const URL_META = new Set(["og:url", "og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:url"]);
const metaKey = (tag) => /\b(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase() || "";
export function absolutizeMeta(shell, site, { canonical = "" } = {}) {
  let html = String(shell || "");
  const base = String(site || "").replace(/\/+$/, "");
  if (!/^https?:\/\/[^/]+$/i.test(base)) return html;
  const fix = (block) =>
    block.replace(/<meta\b[^>]*>/gi, (tag) =>
      URL_META.has(metaKey(tag)) ? tag.replace(/\bcontent\s*=\s*(["'])(\/(?!\/)[^"']*)\1/i, (m, q, p) => `content=${q}${esc(base)}${p}${q}`) : tag
    );
  if (META_RE.test(html)) html = html.replace(META_RE, (block) => fix(block));
  else html = html.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, (head) => fix(head));
  if (canonical && !/<link\b[^>]*\brel\s*=\s*["']canonical["']/i.test(html)) {
    const tag = `<link rel="canonical" href="${esc(canonical)}">`;
    if (html.includes("<!--/meta-->")) html = html.replace("<!--/meta-->", () => `${tag}\n  <!--/meta-->`);
    else if (/<\/head>/i.test(html)) html = html.replace(/<\/head>/i, () => `  ${tag}\n</head>`);
  }
  return html;
}

// The shell with one of the app's own pages in its head (/promises, /how, ...): that page's
// title and description in the title, description, og: and twitter: tags, its address in og:url,
// and a canonical link. Without this every page would preview as the home page.
export const NOT_FOUND_META = { title: W.not_found, description: W.not_found_note };
export function pageMeta(shell, { title, description = "", url = "", product = PRODUCT_NAME }) {
  let html = String(shell || "");
  const full = `${title} · ${product}`;
  const set = { "og:title": full, "twitter:title": full };
  if (description) Object.assign(set, { description, "og:description": description, "twitter:description": description });
  if (url) set["og:url"] = url;
  const fix = (block) =>
    block
      .replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${esc(full)}</title>`)
      .replace(/<meta\b[^>]*>/gi, (tag) => {
        const k = metaKey(tag);
        return Object.hasOwn(set, k) ? tag.replace(/\bcontent\s*=\s*(["'])[\s\S]*?\1/i, () => `content="${esc(set[k])}"`) : tag;
      });
  if (META_RE.test(html)) html = html.replace(META_RE, (block) => fix(block));
  else html = html.replace(/<head\b[^>]*>[\s\S]*?<\/head>/i, (head) => fix(head));
  if (url && !/<link\b[^>]*\brel\s*=\s*["']canonical["']/i.test(html)) {
    const tag = `<link rel="canonical" href="${esc(url)}">`;
    if (html.includes("<!--/meta-->")) html = html.replace("<!--/meta-->", () => `${tag}\n  <!--/meta-->`);
    else if (/<\/head>/i.test(html)) html = html.replace(/<\/head>/i, () => `  ${tag}\n</head>`);
  }
  return html;
}

// Adds a noindex tag to the shell's default head (for /t/<hash> pages and error shells).
export function noindexShell(shell) {
  const tag = `<meta name="robots" content="noindex">`;
  if (META_RE.test(shell)) return shell.replace("<!--/meta-->", () => `${tag}\n  <!--/meta-->`);
  return /<\/head>/i.test(shell) ? shell.replace(/<\/head>/i, () => `  ${tag}\n</head>`) : shell;
}

// ------------------------------------------------------------------ sitemap

const xmlEsc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]);

export function sitemapXml(site, rows, staticPaths = ["/", "/promises", "/how", "/stats", "/privacy", "/terms"]) {
  const urls = staticPaths.map((p) => `<url><loc>${xmlEsc(site + p)}</loc></url>`);
  for (const r of rows) {
    const lastmod = String(r.updated_at || r.created_at || "").slice(0, 10);
    urls.push(`<url><loc>${xmlEsc(`${site}/${r.kind}/${r.id}`)}</loc>${/^\d{4}-\d{2}-\d{2}$/.test(lastmod) ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`);
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`;
}
