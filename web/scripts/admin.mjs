// The owner's command line for the Worker's admin routes (web/worker/api.js adminRoute).
// The token comes from the ADMIN_TOKEN environment variable only: it is never an argument (so it
// stays out of the shell history) and never printed.
//
//   ADMIN_TOKEN=... node scripts/admin.mjs <site> reports [limit]      reports, newest first
//   ADMIN_TOKEN=... node scripts/admin.mjs <site> queue [limit]        checks and promises the automatic rule does not list, not decided yet
//   ADMIN_TOKEN=... node scripts/admin.mjs <site> approve v 12         list it (feed and sitemap) whatever the automatic rule says
//   ADMIN_TOKEN=... node scripts/admin.mjs <site> review v 12          the same as approve (the older name)
//   ADMIN_TOKEN=... node scripts/admin.mjs <site> unlist v 12          keep it off the feed and the sitemap; its page stays
//   ADMIN_TOKEN=... node scripts/admin.mjs <site> auto v 12            forget the decision: the automatic rule decides again
//   ADMIN_TOKEN=... node scripts/admin.mjs <site> hide v 12 private_person
//   ADMIN_TOKEN=... node scripts/admin.mjs <site> unhide v 12
//   ADMIN_TOKEN=... node scripts/admin.mjs <site> pause on|off         stop or resume new requests
//   ADMIN_TOKEN=... node scripts/admin.mjs <site> relay [YYYY-MM-DD] [limit]
//                                         the relay's balance, today's use against the daily cap,
//                                         the last 30 days and that day's requests (read only)
//   node scripts/admin.mjs <site> health                               no token needed
//
// <site> is the origin, for example https://outvoted.example or http://localhost:8791.
// Hide reasons: wrong_author, private_person, harassment, illegal, copyright, legal, other.

import { pathToFileURL } from "node:url";

export function plan(argv) {
  const [site, action, ...rest] = argv;
  if (!site || !/^https?:\/\/[^/]+$/.test(site.replace(/\/+$/, ""))) return { error: "Give the site's origin first, for example https://outvoted.example" };
  const base = site.replace(/\/+$/, "");
  const item = () => ({ kind: rest[0], id: Number(rest[1]) });
  const validItem = () => (rest[0] === "v" || rest[0] === "p") && Number.isSafeInteger(Number(rest[1])) && Number(rest[1]) > 0;
  switch (action) {
    case "health": return { url: `${base}/api/health`, method: "GET", auth: false };
    case "reports":
    case "queue": {
      const limit = Number(rest[0]) > 0 ? `?limit=${Math.min(500, Math.floor(Number(rest[0])))}` : "";
      return { url: `${base}/api/admin/${action}${limit}`, method: "GET", auth: true };
    }
    case "review":
    case "unhide":
      if (!validItem()) return { error: `Usage: ${action} v|p <id>` };
      return { url: `${base}/api/admin/${action}`, method: "POST", auth: true, body: item() };
    // The owner's decision about the public lists, all through POST /api/admin/review.
    case "approve":
    case "unlist":
    case "auto":
      if (!validItem()) return { error: `Usage: ${action} v|p <id>` };
      return { url: `${base}/api/admin/review`, method: "POST", auth: true, body: { ...item(), state: action } };
    case "hide":
      if (!validItem() || !rest[2]) return { error: "Usage: hide v|p <id> <reason>" };
      return { url: `${base}/api/admin/hide`, method: "POST", auth: true, body: { ...item(), reason: rest[2] } };
    case "relay": {
      // GET /api/admin/relay?day=YYYY-MM-DD&limit=100: the day and the limit in either order.
      const day = rest.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a));
      const limit = rest.find((a) => /^\d+$/.test(a) && Number(a) > 0);
      if (rest.some((a) => a !== day && a !== limit)) return { error: "Usage: relay [YYYY-MM-DD] [limit]" };
      const q = new URLSearchParams();
      if (day) q.set("day", day);
      if (limit) q.set("limit", String(Math.min(500, Number(limit))));
      return { url: `${base}/api/admin/relay${q.size ? `?${q}` : ""}`, method: "GET", auth: true };
    }
    case "pause":
      if (rest[0] !== "on" && rest[0] !== "off") return { error: "Usage: pause on|off" };
      return { url: `${base}/api/admin/pause`, method: "POST", auth: true, body: { paused: rest[0] === "on" } };
    default:
      return { error: "Actions: health, reports, queue, approve, unlist, auto, review, hide, unhide, pause, relay" };
  }
}

function print(action, body) {
  if (action === "reports" || action === "queue") {
    const items = body.items || [];
    if (!items.length) return console.log(action === "reports" ? "No reports." : "Nothing waits for a decision.");
    for (const r of items) {
      if (action === "reports") {
        console.log(`${String(r.created_at).slice(0, 16)}  ${r.path}  ${r.category}${r.hidden ? "  (hidden)" : ""}  reports on this item: ${r.reports_for_item} from ${r.reporters_for_item ?? "?"} reporter(s)${r.note ? `\n    note: ${r.note}` : ""}`);
      } else {
        const sources = r.kind === "p" ? "" : ` (${r.sources ?? 0} sources)`;
        console.log(`${String(r.created_at).slice(0, 16)}  ${r.path}  ${r.verdict}  not listed: ${r.reason || "?"}${sources}\n    ${r.claim}`);
      }
    }
    return;
  }
  if (action === "relay") {
    const t = body.today || {};
    console.log(`Relay ${body.address || "(no key set)"}  balance ${body.balance_gen ?? "?"} GEN`);
    console.log(`Today ${t.day || ""}: ${t.sent ?? 0} sent, ${t.failed ?? 0} failed, ${t.unknown ?? 0} unknown (counted), ${t.reserved ?? 0} being sent, cap ${t.cap ?? "?"}`);
    for (const d of body.days || []) console.log(`  ${d.day}  sent ${d.sent}  failed ${d.failed}  unknown ${d.unknown ?? 0}  deposits ${d.deposit_gen} GEN`);
    for (const r of body.items || []) {
      console.log(`${String(r.created_at).slice(0, 19)}  ${r.method}  ${r.state}${r.hash ? `  ${r.hash}` : ""}${r.maker ? `  maker ${r.maker}` : ""}${r.error ? `  error: ${r.error}` : ""}`);
    }
    return;
  }
  console.log(JSON.stringify(body, null, 2));
}

async function main() {
  const p = plan(process.argv.slice(2));
  if (p.error) {
    console.error(p.error);
    process.exit(2);
  }
  const token = process.env.ADMIN_TOKEN;
  if (p.auth && !token) {
    console.error("Set the ADMIN_TOKEN environment variable (the same value as the Worker's secret).");
    process.exit(2);
  }
  const res = await fetch(p.url, {
    method: p.method,
    headers: { ...(p.auth ? { authorization: `Bearer ${token}` } : {}), ...(p.body ? { "content-type": "application/json" } : {}) },
    body: p.body ? JSON.stringify(p.body) : undefined,
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { status: res.status, answer: text.slice(0, 200) };
  }
  if (!res.ok && process.argv[3] !== "health") {
    console.error(`HTTP ${res.status}: ${body.message || body.error || "failed"}`);
    process.exit(1);
  }
  print(process.argv[3], body);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
