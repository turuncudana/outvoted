// Entry point: config, the header and footer, and the router. The site is English only: there is
// no language to choose, and <html lang="en"> never changes.
//
// Pages are real paths (/v/5, /p/3, /promises, /how, /stats, /removed, /t/<hash>); links are
// intercepted and handled with history.pushState, and an old #/v/5 link is converted on load
// (BN-07 (1)). When the Worker served this page with a #boot JSON script, the item renders from
// it at once, without a second request (BN-18 (3)).

import { parseRoute, safeLegacyTarget, isAppPath, stripParams } from "./router.js";
import { L, PRODUCT_NAME } from "./copy.js";
import { api, normalizeConfig, beacon, arrivalEvent } from "./api.js";
import { probeNetwork } from "./chain.js";
import { bannerKey, blockedByConfig } from "./relay.js";
import { esc } from "./html.js";
import { footerLinks, contractLine } from "./views/chrome.js";
import { showPrivacy, showTerms } from "./views/legal.js";
import { showHome } from "./views/home.js";
import { showCheck } from "./views/check.js";
import { showPromise } from "./views/promise.js";
import { showPromises } from "./views/promises.js";
import { showHow } from "./views/how.js";
import { showStats } from "./views/stats.js";
import { showRemoved, showNotFound } from "./views/removed.js";
import { showTx } from "./views/tx.js";

const VIEWS = {
  home: showHome, check: showCheck, promise: showPromise, promises: showPromises, how: showHow,
  stats: showStats, removed: showRemoved, tx: showTx, notfound: showNotFound, privacy: showPrivacy, terms: showTerms,
};
const SECTION = { home: "home", check: "home", tx: "home", promises: "promises", promise: "promises", how: "how" };
const NAV_PATH = { home: "/", promises: "/promises", how: "/how" };

const $app = document.getElementById("app");
const state = { config: null, configReady: null, boot: null, blocked: "", token: 0, leave: [], shown: "" };

function readBoot() {
  const el = document.getElementById("boot");
  if (!el) return null;
  try {
    const b = JSON.parse(el.textContent || "null");
    return b && typeof b === "object" ? b : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- header, footer, banner

// The header and footer words come from copy.js (index.html carries the same words for readers
// without JavaScript), and the brand is PRODUCT_NAME from web/shared/copy.js.
function renderChrome() {
  document.querySelectorAll("[data-product]").forEach((el) => {
    el.textContent = PRODUCT_NAME;
  });
  document.querySelectorAll("[data-nav]").forEach((a) => {
    const k = a.dataset.nav;
    a.textContent = k === "home" ? L("mode") : L(`nav.${k}`);
  });
  document.querySelector("nav[data-main]")?.setAttribute("aria-label", L("nav.label"));
  const skip = document.querySelector(".skip");
  if (skip) skip.textContent = L("skip");
  const line = document.querySelector("[data-foot-line]");
  if (line) line.textContent = L("foot.line");
  const links = document.querySelector("[data-foot-links]");
  if (links) links.innerHTML = footerLinks(L);
  const contract = document.querySelector("[data-foot-contract]");
  const contractHtml = contractLine(state.config, L);
  if (contract && contractHtml) contract.innerHTML = contractHtml;
  renderBanner();
}

function renderBanner() {
  const el = document.getElementById("banner");
  if (!el) return;
  if (!state.blocked) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.textContent = L(bannerKey(state.blocked));
  el.hidden = false;
}

function applyBlocked(root = document) {
  if (!state.blocked) return;
  root.querySelectorAll("[data-write]").forEach((b) => {
    b.disabled = true;
    b.setAttribute("aria-disabled", "true");
  });
}

function setBlocked(code) {
  if (!code || state.blocked === "maintenance") return;
  state.blocked = code;
  renderBanner();
  applyBlocked(document);
}

// BN-13: before the first write (and when someone starts typing), check that GenLayer's test
// network is the one this build can write to. Not on a network with fees: there the browser never
// talks to the network (the Worker's relay sends the request), and /api/config says whether the
// relay is open.
function checkNetwork() {
  const run = () =>
    state.config.fees
      ? null
      : probeNetwork(state.config)
      .then((r) => {
        if (!r.ok) setBlocked("maintenance");
      })
      .catch(() => {});
  (state.configReady || Promise.resolve()).then(run);
}

// sticky: stays until the next toast("") (the relay can take a while to answer a request).
let toastTimer = null;
function toast(text, { sticky = false } = {}) {
  const el = document.getElementById("toast");
  if (!el) return;
  clearTimeout(toastTimer);
  const hide = () => {
    el.classList.remove("show");
    el.textContent = "";
  };
  if (!text) return hide();
  el.textContent = text;
  el.classList.add("show");
  if (!sticky) toastTimer = setTimeout(hide, 2600);
}

// ---------------------------------------------------------------- routing

function setNav(route) {
  const section = SECTION[route.name] || "";
  document.querySelectorAll("[data-nav]").forEach((a) => {
    const k = a.dataset.nav;
    a.classList.toggle("on", k === section);
    if (NAV_PATH[k] === route.path) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
}

function focusHeading() {
  const h = $app.querySelector("h1");
  if (!h) return;
  if (!h.hasAttribute("tabindex")) h.setAttribute("tabindex", "-1");
  h.focus({ preventScroll: true });
}

function makeCtx(token) {
  return {
    L,
    config: state.config,
    ready: state.configReady,
    boot: state.boot,
    now: Date.now(),
    alive: () => token === state.token,
    onLeave: (f) => state.leave.push(f),
    navigate,
    toast,
    setTitle: (t) => {
      document.title = t ? `${t} · ${PRODUCT_NAME}` : PRODUCT_NAME;
    },
    blocked: () => !!state.blocked,
    loadConfig,
    setBlocked,
    applyBlocked,
    checkNetwork,
  };
}

async function render({ focus = false, scroll = false } = {}) {
  for (const f of state.leave.splice(0)) {
    try {
      f();
    } catch {
      /* a cleanup must not stop navigation */
    }
  }
  const token = ++state.token;
  state.shown = location.pathname + location.search;
  const route = parseRoute(location.pathname);
  setNav(route);
  if (scroll) window.scrollTo(0, 0);
  const ctx = makeCtx(token);
  try {
    await (VIEWS[route.name] || showNotFound)($app, route, ctx);
  } catch (err) {
    console.error(err);
    if (ctx.alive()) $app.innerHTML = `<p class="empty" role="alert">${esc(L("err.unknown.title"))}</p>`;
  }
  if (focus && ctx.alive()) focusHeading();
}

function navigate(path, { replace = false } = {}) {
  if (replace) history.replaceState({}, "", path);
  else history.pushState({}, "", path);
  render({ focus: true, scroll: true });
}

function onClick(e) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest?.("a[href]");
  if (!a) return;
  if (a.classList.contains("skip")) {
    e.preventDefault();
    focusHeading();
    return;
  }
  if ((a.target && a.target !== "_self") || a.hasAttribute("download")) return;
  const href = a.getAttribute("href") || "";
  if (!href || href.startsWith("#")) return;
  let url;
  try {
    url = new URL(href, location.href);
  } catch {
    return;
  }
  if (url.origin !== location.origin || !isAppPath(url.pathname)) return;
  e.preventDefault();
  navigate(url.pathname + url.search + url.hash);
}

// ---------------------------------------------------------------- start

// Back and forward. A citation link (#src-N1) also fires popstate: only the fragment changed, so
// the page stays as it is. A hand-typed old #/v/5 link is converted like on load.
function onPopState() {
  const legacy = safeLegacyTarget(location.hash);
  if (legacy) replaceUrl(legacy);
  else if (location.pathname + location.search === state.shown) return;
  render({ focus: true });
}

// Tidying the address bar must never stop the app from starting: replaceState throws for a URL
// the browser will not accept, and the page then simply keeps the address it has.
function replaceUrl(url) {
  try {
    history.replaceState(null, "", url);
  } catch {
    /* keep the current address */
  }
}

// /api/config, asked at start and again before a write when the first answer never came (one
// dropped request must not leave the page believing the relay is switched off). Never rejects;
// two callers at once share one request.
let configLoad = null;
function loadConfig() {
  configLoad ||= api
    .config()
    .then((r) => {
      if (r.ok && r.data) Object.assign(state.config, normalizeConfig(r.data, location.origin));
      renderChrome();
      const why = blockedByConfig(state.config);
      if (why) setBlocked(why);
      return state.config;
    })
    .catch(() => state.config)
    .finally(() => {
      configLoad = null;
    });
  return configLoad;
}

function start() {
  // An old #/v/5 link: show /v/5 (the hash is what the sharer meant), as a real path. Only for a
  // page the app has (router.js safeLegacyTarget).
  const legacy = safeLegacyTarget(location.hash);
  if (legacy) replaceUrl(legacy);
  // The share channel (?r=) only matters on arrival: count it, then keep it out of copied URLs.
  const arrival = { search: location.search, referrer: document.referrer, origin: location.origin, route: parseRoute(location.pathname) };
  const stripped = stripParams(location.search, ["r"]);
  if (stripped.changed) replaceUrl(location.pathname + stripped.search + location.hash);

  state.boot = readBoot();
  beacon(arrivalEvent({ ...arrival, gen: state.boot?.config?.gen }));
  state.config = normalizeConfig(state.boot?.config || {}, location.origin);
  if (state.boot?.config) {
    state.configReady = Promise.resolve(state.config);
  } else {
    state.configReady = loadConfig();
  }
  // Paused by the owner, or (on a network with fees) the relay takes no requests right now.
  state.blocked = blockedByConfig(state.config);
  state.configReady.then(() => {
    const why = blockedByConfig(state.config);
    if (why) setBlocked(why);
  });

  document.addEventListener("click", onClick);
  window.addEventListener("popstate", onPopState);
  renderChrome();
  render({ focus: false });
}

start();
