// Small pure helpers for building HTML strings. No DOM access, so views can be tested in node.

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ENTITIES[c]);

// Only http(s) links are ever put in an href; anything else becomes "#".
export const isHttp = (u) => /^https?:\/\/[^\s]+$/i.test(String(u || ""));
export const safeUrl = (u) => (isHttp(u) ? esc(u) : "#");

// Clip to n characters (code points), preferring a word boundary, with an ellipsis.
export function clip(s, n) {
  const chars = [...String(s ?? "").replace(/\s+/g, " ").trim()];
  if (chars.length <= n) return chars.join("");
  const cut = chars.slice(0, Math.max(1, n - 1)).join("");
  const space = cut.lastIndexOf(" ");
  const base = space > n * 0.6 ? cut.slice(0, space) : cut;
  return base.replace(/[\s.,;:!?·-]+$/u, "") + "…";
}

// Headlines of the sources the validators fetched are stored as the outlet published them. The
// site shows no em dash (docs/v2-spec.md section 0), so on the page an em dash and the spaces
// around it become ", ", the contract's own rule for model text. The stored title is unchanged.
// (Built from its code point, so this file holds no em dash.)
const EM_DASH = String.fromCharCode(0x2014);
export function noEmDash(s) {
  const text = String(s ?? "");
  if (!text.includes(EM_DASH)) return text;
  return text.split(EM_DASH).map((part) => part.trim()).filter(Boolean).join(", ");
}

// The contract cuts a long summary at a word and adds no mark (contracts/outvoted.py _cut_words),
// so a cut one reads as a finished sentence. A cut leaves a long text without end punctuation:
// such a text gets an ellipsis. A short summary that simply has no full stop is left as it is.
export const CUT_MIN = 100;
export function markCut(s) {
  const text = String(s ?? "").trim();
  if (!text || /[.!?…]["'”’)\]]*$/.test(text) || [...text].length <= CUT_MIN) return text;
  return `${text.replace(/[\s,;:·-]+$/u, "")}…`;
}

// A link as the Worker's relay and the contract accept it: no spaces around it and a lowercase
// scheme ("HTTPS://example.org" is the same page, but the relay only takes "https://").
export const normalizeLink = (u) => String(u ?? "").trim().replace(/^https:\/\//i, "https://");

export const shortAddr = (a) => {
  const s = String(a || "");
  return s.length > 12 ? `${s.slice(0, 6)}…${s.slice(-4)}` : s;
};

export function hostOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

// X post links: x.com or twitter.com (www. or mobile.), a handle or i or i/web, then /status/<digits>.
// Hosts are matched case-insensitively. Returns the numeric status id or "". The contract takes
// ids of up to 20 digits, always as https://x.com/i/status/<id> (see xPostUrl).
const X_POST = /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:[A-Za-z0-9_]{1,15}|i|i\/web)\/status(?:es)?\/(\d{1,20})(?:[/?#].*)?$/i;
// A link pasted from a sentence often keeps its closing punctuation ("…/status/20." or "…/20)"):
// that is still the post.
export function xStatusId(input) {
  const m = String(input || "").trim().replace(/[.,;:!?)\]>"'\s]+$/, "").match(X_POST);
  return m ? m[1] : "";
}
// Does a text carry a link to an X post somewhere inside it? The home form uses this for a link
// with other words around it: sent as a typed claim, the contract would drop the link and check
// only the leftover words.
const X_POST_INSIDE = /(?:^|[\s/.@("'<[])(?:x|twitter)\.com\/(?:[A-Za-z0-9_]{1,15}|i\/web|i)\/status(?:es)?\/\d/i;
export const hasXPostLink = (text) => X_POST_INSIDE.test(String(text || ""));
export const xPostUrl = (id) => `https://x.com/i/status/${id}`;

// A link the contract refuses as a source or as proof because X is read only through oEmbed
// (contracts/outvoted.py X_HOSTS, X_INSIDE_RE and _x_link, kept in step by test/views.test.mjs): a link
// to X, to a known mirror of it (any nitter host too), or to a page that carries an X address after
// its own host, such as an archive, a reader or a translator of a post.
const X_HOSTS = ["x.com", "twitter.com", "t.co", "nitter.net", "xcancel.com", "fxtwitter.com", "vxtwitter.com", "fixupx.com", "fixvx.com", "threadreaderapp.com"];
const X_INSIDE = new RegExp(`(?<![a-z0-9-])(?:${X_HOSTS.map((h) => h.replace(/\./g, "\\.")).join("|")})(?!\\.?[a-z0-9-])`, "i");
export function isXLink(input) {
  const s = String(input || "").trim();
  const m = /^https?:\/\/([^/?#]*)(.*)$/is.exec(s);
  if (!m) return false;
  const host = m[1].replace(/^.*@/, "").replace(/:\d*$/, "").toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  if (X_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return true;
  if (host.split(".").some((label) => label === "nitter" || label.startsWith("nitter-"))) return true;
  let rest = m[2];
  for (let i = 0; i < 3; i++) {
    let next = rest;
    try {
      next = decodeURIComponent(rest);
    } catch {
      // A stray percent sign: decode what can be decoded, as Python's unquote does.
      next = rest.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
        try {
          return decodeURIComponent(run);
        } catch {
          return run;
        }
      });
    }
    if (next === rest) break;
    rest = next;
  }
  return X_INSIDE.test(rest);
}

// Attribute-safe JSON for data-* attributes.
export const dataJson = (v) => esc(JSON.stringify(v));
