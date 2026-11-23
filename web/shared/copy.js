// Shared words for the website (web/src) and the Worker (web/worker).
// One place for the product name, the labels and the lines that appear on both the
// result page and the share card, so a rename or a wording fix is a one-line change.
//
// The product is English only: no function takes a language.

export const PRODUCT_NAME = "Outvoted";
export const CODE_PREFIX = "outvoted"; // must match CODE_PREFIX in contracts/outvoted.py

// Where takedown and legal requests can be sent, besides the Report link on every result page.
// Empty until the owner sets an address; the privacy and terms pages then name the Report link only.
export const CONTACT_EMAIL = "";

// How long the Worker keeps visit counts and reports, in days. The cron deletes older rows
// (web/worker/metrics.js pruneOld) and the privacy page states these numbers.
export const RETENTION = { events_days: 90, reports_days: 365 };

// The app's own pages (not items): the title and description of each, for the page's <head>
// (the Worker writes them, web/worker/api.js staticRoute) and the browser tab. The home page
// keeps the words in web/public/index.html.
export const PAGE_META = {
  "/promises": {
    title: "Promises",
    description: "Promise something about yourself in public, say where the proof will be and pick a deadline. GenLayer validators check the proof.",
  },
  "/how": {
    title: "How it works",
    description: "A second opinion from a panel, not from one AI: one GenLayer validator proposes an answer with its sources, the others re-check it, and a majority must agree.",
  },
  "/stats": {
    title: "Stats",
    description: "Live numbers from this site: claims checked, the time to an answer, and how often the validators disagreed.",
  },
  "/removed": {
    title: "Removals log",
    description: "Items hidden from this site, with the reason category and the date.",
  },
  "/privacy": {
    title: "Privacy",
    description: "What this site stores, for how long, and what is public on GenLayer's test network.",
  },
  "/terms": {
    title: "Terms",
    description: "The rules for using this site: answers are AI generated and can be wrong, what you may submit, and how removal works.",
  },
};

export const LABELS = {
  en: {
    TRUE: "True", FALSE: "False", MISLEADING: "Misleading", UNVERIFIABLE: "Not enough evidence",
    OPEN: "Promised", KEPT: "Kept", BROKEN: "Broken", UNCLEAR: "Unclear", NOT_YET: "Not yet",
  },
};

// Lines shared by pages, cards and link previews.
export const T = {
  en: {
    mode: "Check a claim",
    cta: "Ask the panel",
    kicker: "Second opinion",
    promise_kicker: "Public promise",
    checked_by: "Checked by GenLayer validators (test network)",
    will_check: "Will be checked by GenLayer validators (test network)",
    disclaimer: "AI generated assessment, can be wrong",
    built_on: "independent app built on GenLayer",
    not_advice: "Not investment advice.",
    unverified: "unverified",
    due: "Due",
    // Share cards only: the label-only layout (text in a script the card fonts lack) and the
    // home page's link preview.
    read_claim: "Read the claim at {url}",
    read_promise: "Read the promise at {url}",
    home_sub: "Paste an X post link, or type a claim you saw anywhere. GenLayer validators gather the evidence and must reach a majority.",
    // Share cards only: the credit, and the one short line above a promise ("@handle promised",
    // or "Promise" while the handle is not verified, then "due 9 Dec 2026" while it is open).
    powered_by: "Powered by GenLayer",
    card_promise: "Promise",
    card_promised: "{who} promised",
    card_due: "due {date}",
  },
};

export function label(status) {
  return LABELS.en[status] || String(status || "");
}

export const t = (key) => T.en[key] ?? key;

// Summaries are stored as "<Label>: <text>". Pages and cards show the label on its own,
// so strip a leading label word.
const LABEL_WORDS = [
  ...new Set(Object.values(LABELS.en)),
  "true", "false", "misleading", "unverifiable", "kept", "broken", "unclear", "pending",
]
  .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .sort((a, b) => b.length - a.length);
const DASHES = String.fromCharCode(0x2013, 0x2014); // en and em dash, built so the source holds neither
const LEADING_LABEL = new RegExp(`^\\s*(?:${LABEL_WORDS.join("|")})\\s*[:.\\-${DASHES}]\\s*`, "iu");
export const unlabel = (s) => String(s || "").replace(LEADING_LABEL, "");

// The contract's own names for a kind of promise (ONCE, ONGOING) and for "too early to tell"
// (NOT_YET) can slip into the text its validators write about a promise ("the ONGOING nature of
// this promise"). Wherever that text is shown (the promise page, the server-rendered article, the
// link preview, the share text) they read as plain words: lower case inside a sentence, with a
// capital at the start of one. Only for text the validators wrote, never a visitor's own words.
const KIND_WORDS = { ONGOING: "ongoing", ONCE: "once", NOT_YET: "not yet" };
const KIND_WORD = /(?<![A-Za-z0-9_])(?:ONGOING|ONCE|NOT_YET)(?![A-Za-z0-9_])/g;
export function plainKinds(s) {
  return String(s || "").replace(KIND_WORD, (word, at, all) => {
    const plain = KIND_WORDS[word];
    return at === 0 || /[.!?]["')\]]*\s+$/.test(all.slice(0, at)) ? plain.charAt(0).toUpperCase() + plain.slice(1) : plain;
  });
}
// A promise's reasoning as shown: without a leading label, the internal names in plain words.
export const promiseReasoning = (s) => plainKinds(unlabel(s));

// A whole count from a jury field: 0 for anything that is not a positive number.
const seatCount = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Math.floor(Number(n)) : 0);
// Validators whose turn did not end in a vote: they ran out of time, or their run failed.
export const votesLost = (jury) => ({ timed_out: seatCount(jury?.timed_out), failed: seatCount(jury?.errors) });
// The validators the vote is counted out of: those who voted (agreed + disagreed) and those who
// were asked but timed out or failed. A seat that was "not needed" (a majority was already
// reached) is not one of them; the long line names it on its own. So a panel of five where four
// agreed and one timed out reads "4 of 5", never "4 of 4".
export function votePanel(jury) {
  const lost = votesLost(jury);
  return seatCount(jury?.voted) + lost.timed_out + lost.failed;
}

// "3 of 4 GenLayer validators agreed · 1 disagreed · 1 not needed · 2 rounds", or with a seat that
// ran out of time "4 of 5 GenLayer validators agreed · 1 timed out".
// jury: the object from web/worker/jury.js (see docs/v2-spec.md). Returns "" without one.
export function voteLine(jury) {
  if (!jury || !Number.isFinite(jury.agreed)) return "";
  const lost = votesLost(jury);
  const parts = [`${jury.agreed} of ${votePanel(jury)} GenLayer validators agreed`];
  if (jury.disagreed) parts.push(`${jury.disagreed} disagreed`);
  if (lost.timed_out) parts.push(`${lost.timed_out} timed out`);
  if (lost.failed) parts.push(`${lost.failed} failed`);
  if (jury.not_needed) parts.push(`${jury.not_needed} not needed`);
  if (jury.rounds_count > 1) parts.push(`${jury.rounds_count} rounds`);
  return parts.join(" · ");
}

// Short form for tight spaces (share text): "3 of 5 validators agreed". The same count as
// voteLine, so every place that prints the vote agrees.
export function voteShort(jury) {
  if (!jury || !Number.isFinite(jury.agreed)) return "";
  return `${jury.agreed} of ${votePanel(jury)} validators agreed`;
}

// The most validators drawn as a row of seats, on a result page and on a share card. A larger
// panel keeps its vote sentence on the page and has no seats on the card.
export const SEATS_MAX = 7;

export function verifyCode(promise) {
  const maker = String(promise?.maker || "").toLowerCase();
  return `${CODE_PREFIX}-${promise?.id}-${maker.slice(2, 8)}`;
}
