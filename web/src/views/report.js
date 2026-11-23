// The Report link on every item (BN-10 (4)): a small form that posts to /api/report.

import { esc } from "../html.js";
import { api } from "../api.js";

export const REPORT_CATEGORIES = ["wrong_author", "private_person", "harassment", "illegal", "copyright", "other"];

export function renderReport(kind, id, ctx) {
  const { L } = ctx;
  // The element id is built from the item's kind and id: letters and digits only, whatever arrives.
  const field = `report-note-${String(kind).replace(/[^a-z]/gi, "")}${String(id).replace(/\D/g, "")}`;
  const radios = REPORT_CATEGORIES.map(
    (c) => `<label class="radio"><input type="radio" name="category" value="${c}"> <span>${esc(L(`report.cat.${c}`))}</span></label>`
  ).join("");
  return `<details class="report">
  <summary>${esc(L("report.link"))}</summary>
  <form class="report-form" data-report novalidate>
    <h3 class="k2">${esc(L("report.title"))}</h3>
    <fieldset><legend>${esc(L("report.why"))}</legend>${radios}</fieldset>
    <label for="${esc(field)}">${esc(L("report.note"))}</label>
    <textarea id="${esc(field)}" name="note" rows="3" maxlength="500"></textarea>
    <div class="row"><button class="btn small" type="submit">${esc(L("report.send"))}</button></div>
    <p class="note" role="status" data-report-status></p>
  </form>
</details>`;
}

export function mountReport(root, kind, id, ctx) {
  const form = root.querySelector("[data-report]");
  if (!form) return;
  const { L } = ctx;
  const status = form.querySelector("[data-report-status]");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const category = form.querySelector("input[name=category]:checked")?.value;
    if (!category) {
      status.textContent = L("report.pick");
      return;
    }
    const note = String(form.querySelector("textarea")?.value || "").trim().slice(0, 500);
    const button = form.querySelector("button[type=submit]");
    button.disabled = true;
    const r = await api.report({ kind, id: Number(id), category, note });
    if (r.ok) {
      status.textContent = L("report.thanks");
      form.querySelectorAll("input, textarea, button").forEach((x) => (x.disabled = true));
      return;
    }
    button.disabled = false;
    status.textContent = r.status === 429 ? L("report.limit") : L("report.failed");
  });
}
