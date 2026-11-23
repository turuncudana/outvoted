// The Worker entry: wires the real dependencies into the routes in api.js.
//
//   /api/*              JSON API (docs/v2-spec.md section 4), read from the D1 mirror
//   /v/<id>, /p/<id>    the page shell with this item's meta tags, a server-rendered article and
//                       boot JSON; 410 for removed items
//   /t/<hash>           302 to the item once it is mirrored, else the page shell
//   /og/v|p/<id>.png    share cards (cached by generation, id, status and moderation rev)
//   /sitemap.xml        from the mirror, hidden items excluded
//   cron, every 2 min   mirror sync: stats, missing ids, provisional rows, transaction backfill
//   POST /api/relay     on a network with fees: sends a visitor's write with the Worker's own key
//                       (worker/relay.js; the key and the SDK live in worker/relay-send.js)
//
// Every other path is a static asset; unknown paths get the page shell (single-page app).
// Card previews for design work live in a separate dev entry (worker/dev-cards.js).

import * as CONFIG from "../config.js";
import * as cards from "./card.js";
import * as juryModule from "./jury.js";
import { handle, scheduled as runScheduled } from "./api.js";

const deps = {
  config: CONFIG,
  cards,
  jury: juryModule.jury,
  cache: () => caches.default,
  // Loaded on first use: the only module that imports genlayer-js-v2 and touches RELAY_KEY.
  openRelay: (options) => import("./relay-send.js").then((m) => m.openRelay(options)),
};

export default {
  fetch(request, env, ctx) {
    return handle(request, env, ctx, deps);
  },
  scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduled(env, deps, ctx));
  },
};
