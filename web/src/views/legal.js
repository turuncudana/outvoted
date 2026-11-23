// /privacy and /terms: what the site stores, what is public, and the rules for using it. The
// words are in src/copy.js; the retention periods are the ones the Worker's cron enforces
// (RETENTION in web/shared/copy.js), and the contact address is CONTACT_EMAIL there.

import { esc } from "../html.js";
import { CONTACT_EMAIL, RETENTION } from "../../shared/copy.js";

const SECTIONS = { privacy: 6, terms: 6 };
// Sections with other words where this site sends requests for its visitors and pays their fee (a
// network with fees): "<name>.s<n>.b.fees" in src/copy.js replaces "<name>.s<n>.b" there.
const FEES_TEXT = new Set(["privacy.s2", "privacy.s5", "terms.s5"]);
const EMAIL = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;

// name: "privacy" or "terms". opts.contact overrides CONTACT_EMAIL (for tests).
export function renderLegal(name, ctx, opts = {}) {
  const { L } = ctx;
  const contact = String(opts.contact ?? CONTACT_EMAIL ?? "").trim();
  const vars = { events: RETENTION.events_days, reports: RETENTION.reports_days };
  const sections = [];
  for (let n = 1; n <= SECTIONS[name]; n++) {
    // Where this site sends requests for its visitors (a network with fees), the privacy page says
    // what the relay keeps.
    const extra = name === "privacy" && n === 2 && ctx.config?.fees ? `<p>${esc(L("privacy.s2.relay", vars))}</p>` : "";
    const body = ctx.config?.fees && FEES_TEXT.has(`${name}.s${n}`) ? `${name}.s${n}.b.fees` : `${name}.s${n}.b`;
    sections.push(`<section class="panel"><h2>${esc(L(`${name}.s${n}.t`))}</h2><p>${esc(L(body, vars))}</p>${extra}</section>`);
  }
  const how = EMAIL.test(contact)
    ? `${esc(L("legal.contact_mail"))} <a href="mailto:${esc(contact)}">${esc(contact)}</a>.`
    : esc(L("legal.contact_report"));
  const other = name === "privacy" ? `<a href="/terms">${esc(L("terms.title"))}</a>` : `<a href="/privacy">${esc(L("privacy.title"))}</a>`;
  return `<div class="how legal">
  <h1 tabindex="-1">${esc(L(`${name}.title`))}</h1>
  <p class="lead">${esc(L(`${name}.lead`))}</p>
  ${sections.join("\n  ")}
  <section class="panel"><h2>${esc(L("legal.contact.t"))}</h2><p>${how}</p><p><a href="/removed">${esc(L("removed.see_log"))}</a></p></section>
  <p>${other}</p>
</div>`;
}

const show = (name) => (el, route, ctx) => {
  el.innerHTML = renderLegal(name, ctx);
  ctx.setTitle(ctx.L(`${name}.title`));
};

export const showPrivacy = show("privacy");
export const showTerms = show("terms");
