// Dev only: a tiny Worker that renders sample share cards, for design checks.
// Not deployed; it answers only requests to localhost. Run from web/ (on Windows, give wrangler a
// short state folder outside a deep project folder, or it fails with "internal error"):
//   node node_modules/wrangler/bin/wrangler.js dev --config wrangler.cards.toml --port 8793 --persist-to <short folder>
//
//   /og/sample/<STATUS>.png   STATUS: TRUE FALSE MISLEADING UNVERIFIABLE (check) or OPEN KEPT BROKEN UNCLEAR (promise)
//       ?text=...            the claim or promise text (each status has its own sample). On Windows,
//                            curl passes non-ASCII arguments through the ANSI code page, so letters
//                            like ł or 日 arrive broken: build the URL in node (URLSearchParams) instead.
//       &jury=3,1,1,2        agreed, disagreed, not needed, rounds: drawn as seats in the band
//                            (no jury, or more than 7 seats: no seats, only the credit)
//       &note=...            summary (checks) or reasoning (promises): stored on the item, never drawn
//       &domain=...          the address in the header (default <product name>.example)
//       &id=7  &date=2026-11-09  &deadline=2026-12-31  &handle=...  &verified=1  &maker=0x...
//                            (a handle is drawn only with verified=1; the maker never is)
//       &format=html         the card's HTML instead of the PNG
//   /og/home.png             the homepage card (saved as public/og-home.png)
//   /og/removed.png          the grey card for hidden items
//   POST /og/debug.png       renders the HTML in the request body (layout experiments)
import { PRODUCT_NAME } from "../shared/copy.js";
import { checkCard, promiseCard, homeCard, removedCard, renderPng } from "./card.js";

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);
const DOMAIN = `${PRODUCT_NAME.toLowerCase().replace(/[^a-z0-9-]+/g, "")}.example`;

// One sample per status, so every preview reads like a real answer.
const CHECKS = {
  TRUE: {
    claim: "The Great Wall of China cannot be seen from the Moon with the naked eye",
    summary: "True: Apollo astronauts and NASA say the wall is far too narrow to see from that far.",
  },
  FALSE: {
    claim: "Humans use only 10 percent of their brains",
    summary: "False: Brain scans show that almost every region of the brain is active over a day.",
  },
  MISLEADING: {
    claim: "Coffee dehydrates you",
    summary: "Misleading: Caffeine is a mild diuretic, but a cup of coffee still adds to the water you take in.",
  },
  UNVERIFIABLE: {
    claim: "The SEC approved a spot Solana ETF on 3 November 2026",
    summary: "Unverifiable: No coverage of an SEC decision on that date was found.",
  },
};
const PROMISE_TEXT = "I will ship my first mobile app to the App Store";
const PROMISES = {
  OPEN: "",
  KEPT: "The App Store listing is live and shows version 1.0 released on 28 November.",
  BROKEN: "The deadline passed and the proof page still shows no App Store listing.",
  UNCLEAR: "The proof page names an app, but its App Store listing could not be opened.",
};

function juryFrom(param) {
  if (!param) return null;
  const [agreed = 0, disagreed = 0, notNeeded = 0, rounds = 1] = param.split(",").map((x) => Math.max(0, parseInt(x, 10) || 0));
  return {
    agreed, disagreed, not_needed: notNeeded, timed_out: 0, errors: 0,
    voted: agreed + disagreed, seats: agreed + disagreed + notNeeded,
    rounds_count: Math.max(1, rounds), rotations: Math.max(0, rounds - 1), rounds: [],
  };
}

async function reply(html, q, env, origin) {
  if (q.get("format") === "html") return new Response(html, { headers: { "content-type": "text/plain; charset=utf-8" } });
  const png = await renderPng(html, env, origin);
  return new Response(png, { headers: { "content-type": "image/png", "cache-control": "no-store" } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!LOCAL.has(url.hostname)) return new Response("dev only", { status: 404 });
    const q = url.searchParams;
    const domain = q.get("domain") ?? DOMAIN;
    const id = Number(q.get("id") || 7);
    let m;
    try {
      // POST any card HTML to see how it renders (layout experiments).
      if (url.pathname === "/og/debug.png" && request.method === "POST") return await reply(await request.text(), q, env, url.origin);
      if (url.pathname === "/og/home.png") return await reply(homeCard(), q, env, url.origin);
      if (url.pathname === "/og/removed.png") return await reply(removedCard(), q, env, url.origin);
      if ((m = url.pathname.match(/^\/og\/sample\/([A-Z_]+)\.png$/))) {
        const status = m[1];
        if (Object.hasOwn(CHECKS, status)) {
          const item = {
            id, verdict: status, claim: q.get("text") ?? CHECKS[status].claim, summary: q.get("note") ?? CHECKS[status].summary,
            created_at: `${q.get("date") || "2026-11-09"}T12:00:00+00:00`, author: "someone", jury: juryFrom(q.get("jury")),
          };
          return await reply(checkCard(item, { domain }), q, env, url.origin);
        }
        if (Object.hasOwn(PROMISES, status)) {
          const item = {
            id, status, text: q.get("text") ?? PROMISE_TEXT, reasoning: q.get("note") ?? PROMISES[status],
            deadline: q.get("deadline") || "2026-12-31", handle: q.get("handle") ?? "someone",
            handle_verified: q.get("verified") === "1",
            maker: q.get("maker") || "0x1A2b3C4d5E6f7A8b9C0d1E2f3A4b5C6d7E8f9a0B", jury: juryFrom(q.get("jury")),
          };
          return await reply(promiseCard(item, { domain }), q, env, url.origin);
        }
        return new Response("unknown status", { status: 404 });
      }
    } catch (e) {
      return new Response(`render failed: ${e && e.stack ? e.stack : e}`, { status: 500 });
    }
    return env.ASSETS.fetch(request);
  },
};
