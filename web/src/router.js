// Path parsing for the single-page app. Pure: no DOM access, so it is unit-tested in node.
// Every internal link is a real path (/v/5, /p/3, /promises, /how). Old links used #/v/5;
// legacyTarget() turns those into real paths, and the hash wins over the path because it is
// what the person who shared the link meant (BN-07).

const PAGES = { "/promises": "promises", "/how": "how", "/stats": "stats", "/removed": "removed", "/privacy": "privacy", "/terms": "terms" };

// Browsers read a backslash in a path as a slash, so "/\evil.example" would name another site:
// backslashes become slashes before repeated slashes are collapsed.
function cleanPath(pathname) {
  let p = String(pathname || "/");
  try {
    p = decodeURI(p);
  } catch {
    /* keep the raw path */
  }
  p = p.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  if (!p.startsWith("/")) p = "/" + p;
  if (p.length > 1) p = p.replace(/\/+$/, "");
  return p;
}

export function parseRoute(pathname) {
  const p = cleanPath(pathname);
  if (p === "/" || p === "/index.html") return { name: "home", path: "/" };
  let m;
  if ((m = p.match(/^\/v\/(\d{1,15})$/))) return { name: "check", id: Number(m[1]), path: p };
  if ((m = p.match(/^\/p\/(\d{1,15})$/))) return { name: "promise", id: Number(m[1]), path: p };
  if ((m = p.match(/^\/t\/(0x[0-9a-fA-F]{64})$/))) return { name: "tx", hash: m[1].toLowerCase(), path: p.toLowerCase() };
  if (PAGES[p]) return { name: PAGES[p], path: p };
  return { name: "notfound", path: p };
}

// "#/v/5?tx=0x.." -> "/v/5", "#/" -> "/", "#/promises" -> "/promises". Other hashes -> null.
export function legacyTarget(hash) {
  const h = String(hash || "");
  if (!h.startsWith("#/")) return null;
  const path = h.slice(1).split("?")[0].split("#")[0];
  return cleanPath(path || "/");
}

// The legacy target, but only when it is a page the app has: a crafted hash (#/%5Cevil.example)
// is ignored instead of being written into the address bar.
export function safeLegacyTarget(hash) {
  const target = legacyTarget(hash);
  return target && parseRoute(target).name !== "notfound" ? target : null;
}

// The path the app should show for a location: a legacy #/ hash wins over the pathname.
export function resolvePath(loc) {
  return legacyTarget(loc?.hash) || cleanPath(loc?.pathname || "/");
}

// Should a click on this same-origin path be handled by the app (pushState) rather than the
// browser? Files (images, xml, txt), the API and card images are left to the browser.
export function isAppPath(pathname) {
  const p = String(pathname || "");
  if (/^\/(api|og|js|fonts)\//.test(p)) return false;
  if (/\.[a-z0-9]{2,5}$/i.test(p) && p !== "/index.html") return false;
  return true;
}

// Query parameters that only matter on arrival and should not stay in the address bar
// (so a copied URL does not carry someone else's share channel).
export function stripParams(search, names = ["r"]) {
  const q = new URLSearchParams(String(search || ""));
  let changed = false;
  for (const n of names) {
    if (q.has(n)) {
      q.delete(n);
      changed = true;
    }
  }
  const s = q.toString();
  return { changed, search: s ? `?${s}` : "" };
}
