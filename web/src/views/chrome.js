// The footer's links and its contract line, as HTML strings (src/app.js writes them into the
// shell; public/index.html carries the same links for readers without JavaScript).

import { esc, safeUrl, shortAddr } from "../html.js";

const FOOT_LINKS = [
  ["/how", "nav.how"],
  ["/stats", "foot.stats"],
  ["/removed", "foot.removed"],
  ["/privacy", "foot.privacy"],
  ["/terms", "foot.terms"],
];

export const footerLinks = (L) => FOOT_LINKS.map(([href, key]) => `<a href="${href}">${esc(L(key))}</a>`).join(" · ");

// "Contract 0xC5d8…9262 on GenLayer <network>", the address linking to the explorer. The network
// is the one the Worker reports in /api/config, so the line is right on whichever network the
// contract lives. "" without a contract.
// Also "" while the chain does not know the contract (config.contract_missing): the line would
// name, and link, a contract that is not there.
export function contractLine(config, L) {
  if (!config?.contract || config.contract_missing) return "";
  const [before, after = ""] = L("foot.contract", { addr: "\u0000", network: config.network_label || config.network || "" }).split("\u0000");
  const link = `<a href="${safeUrl(`${config.explorer}/address/${config.contract}`)}" target="_blank" rel="noopener"><code>${esc(shortAddr(config.contract))}</code></a>`;
  return `${esc(before)}${link}${esc(after.trimEnd())}`;
}
