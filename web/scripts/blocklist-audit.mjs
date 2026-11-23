// Proves that the private word list has not leaked into anything that could be published.
//
//   node scripts/blocklist-audit.mjs          every entry, as the matcher would read a word
//   node scripts/blocklist-audit.mjs --raw    whole-word entries counted inside longer words too
//
// Takes every entry of web/shared/blocklist.private.js and counts its occurrences in every file
// of the project tree, except node_modules, .venv, .wrangler and the three git-ignored files that
// are meant to hold the words (the private list, the generated copy and the private test file).
// Prints counts per file only, never a word, and exits 1 when anything is found. Run it before
// every push. Without a private list there is nothing to leak and it exits 0.
//
// What counts as an occurrence, case-insensitively:
//   - ANYWHERE and MASK_STEMS entries and RESPELLINGS patterns: anywhere, also inside a longer word;
//   - WORDS and INNOCENT_WORDS entries: as a word of their own or its plural (with --raw: anywhere);
//   - PHRASES: their words in a row, separated by spaces, dashes or underscores;
//   - the plain alternatives of INNOCENT (innocent words that contain a listed one): anywhere.
// Two kinds of bytes cannot hold a readable word and would only produce chance matches of the
// three-letter entries: binary files (images, fonts; counted and reported, not read) and long
// unbroken base64 runs (hashes, encoded payloads). A base64 run is not read as it stands; it is
// decoded, and when the result is text, that text is read instead.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const PRIVATE = join(ROOT, "web/shared/blocklist.private.js");
const SKIP_DIRS = new Set(["node_modules", ".venv", ".wrangler", ".git"]);
const SKIP_FILES = new Set(["web/shared/blocklist.private.js", "web/shared/blocklist.js", "web/test/listing.private.test.mjs"]);

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function patterns(d, { raw = false } = {}) {
  const res = [];
  for (const w of new Set([...(d.ANYWHERE ?? []), ...(d.MASK_STEMS ?? [])])) res.push(new RegExp(esc(w), "gi"));
  for (const p of d.RESPELLINGS ?? []) res.push(new RegExp(p, "gi"));
  for (const w of new Set([...(d.WORDS ?? []), ...(d.INNOCENT_WORDS ?? [])])) {
    res.push(raw ? new RegExp(esc(w), "gi") : new RegExp(`(?<![A-Za-z])${esc(w)}(?:e?s)?(?![A-Za-z])`, "gi"));
  }
  for (const p of d.PHRASES ?? []) res.push(new RegExp(p.split(" ").map(esc).join("[\\s_-]+"), "gi"));
  for (const a of (d.INNOCENT?.source ?? "").split("|")) if (/^[a-z]+$/.test(a)) res.push(new RegExp(a, "gi"));
  return res;
}

// The text with every long base64 run replaced by what it decodes to (when that is text).
const BASE64_RUN = /[A-Za-z0-9+/_-]{64,}={0,2}/g;
export function readable(text, depth = 0) {
  return text.replace(BASE64_RUN, (run) => {
    if (!/[0-9+/_-]/.test(run) && !/[a-z][A-Z]|[A-Z]{2}[a-z]/.test(run)) return run; // one long word, not base64
    const decoded = Buffer.from(run, "base64").toString("latin1");
    const printable = decoded.replace(/[^\x20-\x7e\s]/g, "").length;
    return printable < decoded.length * 0.95 ? " " : ` ${depth < 2 ? readable(decoded, depth + 1) : decoded} `;
  });
}

export function audit(root, res) {
  const hits = [];
  let files = 0;
  let binary = 0;
  (function walk(dir) {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      const rel = relative(root, p).split(sep).join("/");
      if (statSync(p).isDirectory()) {
        if (!SKIP_DIRS.has(name)) walk(p);
        continue;
      }
      if (SKIP_FILES.has(rel)) continue;
      const bytes = readFileSync(p);
      if (bytes.subarray(0, 4096).includes(0)) {
        binary++;
        continue;
      }
      files++;
      const text = readable(bytes.toString("latin1"));
      let n = 0;
      for (const re of res) n += (text.match(re) || []).length;
      if (n) hits.push([rel, n]);
    }
  })(root);
  return { files, binary, hits: hits.sort((a, b) => (a[0] < b[0] ? -1 : 1)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!existsSync(PRIVATE)) {
    console.log("No private word list on this machine: nothing to check.");
    process.exit(0);
  }
  const res = patterns(await import(pathToFileURL(PRIVATE).href), { raw: process.argv.includes("--raw") });
  const { files, binary, hits } = audit(ROOT, res);
  for (const [f, n] of hits) console.log(`${String(n).padStart(6)}  ${f}`);
  const total = hits.reduce((s, h) => s + h[1], 0);
  console.log(`patterns: ${res.length}; text files read: ${files}; binary files not read: ${binary}; files with occurrences: ${hits.length}; total occurrences: ${total}`);
  process.exit(total ? 1 : 0);
}
