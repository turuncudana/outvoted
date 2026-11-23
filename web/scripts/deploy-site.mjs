// Publishes the website (the Cloudflare Worker and its static files) from [env.production] in
// wrangler.toml. Not the contract: that is `npm run deploy:contract` (scripts/deploy.mjs).
//
//   node scripts/deploy-site.mjs            preflight, tests, build, D1 migrations, deploy
//   node scripts/deploy-site.mjs --check    preflight only (changes nothing, needs no login)
//   node scripts/deploy-site.mjs --dry-run  preflight, tests, build, then `wrangler deploy --dry-run`
//
// The preflight refuses to go on while wrangler.toml still holds a placeholder: an empty
// SITE_ORIGIN (links would follow whatever host was asked for), the all-zero D1 id, or no route.
// Before the upload it also checks that the ADMIN_TOKEN secret exists (its name only, never its
// value). On a network with fees (web/config.js NETWORK, Testnet Bradbury) it warns when the
// RELAY_KEY secret is missing: the site then deploys read only, behind the "switched off" banner.
// It also refuses to go on without the private word list (web/shared/blocklist.private.js), and
// checks again right before the upload that the generated web/shared/blocklist.js the Worker
// bundle takes is a copy of it: production never runs with the example list.
// The runbook is web/DEPLOY.md.

import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NETWORK } from "../config.js";
import { networkOrDefault } from "../shared/networks.js";
import { blocklistProblems } from "./blocklist.mjs";

const WEB = fileURLToPath(new URL("..", import.meta.url));
const ENV = "production";
const ZERO_ID = "00000000-0000-0000-0000-000000000000";

// The lines of one TOML table, e.g. section(toml, "[env.production.vars]"), without comments.
function section(toml, header) {
  const lines = String(toml).split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === header);
  if (start < 0) return null;
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\s*\[/.test(l)) break;
    if (!/^\s*#/.test(l)) out.push(l);
  }
  return out.join("\n");
}
const value = (text, key) => text?.match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`, "m"))?.[1];

// What still stops a public deploy, as sentences. [] when the configuration is ready.
export function preflight(toml) {
  const problems = [];
  const top = section(toml, `[env.${ENV}]`);
  const vars = section(toml, `[env.${ENV}.vars]`);
  const d1 = section(toml, `[[env.${ENV}.d1_databases]]`);
  if (top === null || vars === null || d1 === null) return [`wrangler.toml has no complete [env.${ENV}] section (vars and d1_databases included).`];
  const origin = value(vars, "SITE_ORIGIN");
  if (!origin) problems.push("SITE_ORIGIN is empty in [env.production.vars]: set the public origin, for example https://outvoted.example.");
  else if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin)) problems.push(`SITE_ORIGIN must be an https origin without a path or a trailing slash (found "${origin}").`);
  if (value(vars, "ENFORCE_SITE_ORIGIN") !== "true") problems.push('ENFORCE_SITE_ORIGIN must be "true" in [env.production.vars], so every other host redirects to SITE_ORIGIN.');
  if (/^\s*(ALLOW_DEV_OVERRIDES|DEV_GEN|DEV_CONTRACT|RPC_URL|EXPLORER_API)\s*=/m.test(vars)) {
    problems.push("ALLOW_DEV_OVERRIDES, DEV_GEN, DEV_CONTRACT, RPC_URL and EXPLORER_API are for local testing: remove them from [env.production.vars].");
  }
  const id = value(d1, "database_id");
  if (!id || id === ZERO_ID) problems.push("database_id in [[env.production.d1_databases]] is still the placeholder: run `npx wrangler d1 create outvoted` and paste the id.");
  if (!/^\s*routes?\s*=/m.test(top)) problems.push("No routes in [env.production]: add the site's host as a custom domain (uncomment the routes line).");
  else if (origin) {
    let host = "";
    try {
      host = new URL(origin).host;
    } catch {
      host = "";
    }
    if (host && !top.includes(`"${host}"`)) problems.push(`The routes in [env.production] do not name SITE_ORIGIN's host (${host}).`);
  }
  if (!/^\s*workers_dev\s*=\s*false/m.test(top)) problems.push("workers_dev must be false in [env.production].");
  if (!/^\s*preview_urls\s*=\s*false/m.test(top)) problems.push("preview_urls must be false in [env.production].");
  return problems;
}

// What to say about the relay before an upload, from the names in `wrangler secret list` (never a
// value): "" when nothing needs saying. On a network with fees visitors cannot pay, so without
// RELAY_KEY nobody can send a request.
export function relayWarning(network, secretList) {
  const net = networkOrDefault(network);
  if (!net.fees || /"name"\s*:\s*"RELAY_KEY"/.test(String(secretList))) return "";
  return (
    `Warning: ${net.label} charges a fee for every request and the RELAY_KEY secret is not set. The site will deploy read only, ` +
    "with the banner that new requests are switched off. To let visitors send requests, create a fresh key (never the deployer's), " +
    "fund its address, and run: npx wrangler secret put RELAY_KEY --env production (see web/DEPLOY.md)."
  );
}

function run(cmd, args, { capture = false } = {}) {
  const r = spawnSync(cmd, args, { cwd: WEB, stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit", shell: process.platform === "win32", encoding: "utf8" });
  if (r.status !== 0) {
    console.error(`\nStopped: \`${cmd} ${args.join(" ")}\` failed.`);
    process.exit(r.status || 1);
  }
  return r.stdout || "";
}

// Stops unless the real word list is the one a build takes. generated: also that the generated
// file is a copy of it (after the build).
async function requireBlocklist(generated) {
  const problems = await blocklistProblems(undefined, { generated });
  if (!problems.length) return;
  console.error("Not deploying: the word list is not the private one.\n" + problems.map((p) => `  - ${p}`).join("\n") + "\nSee web/DEPLOY.md.");
  process.exit(1);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const problems = [
    ...preflight(readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8")),
    ...(await blocklistProblems(undefined, { generated: false })),
    ...(process.env.BLOCKLIST_SOURCE === "example" ? ["BLOCKLIST_SOURCE=example is set: the build would bundle the example word list. Unset it."] : []),
  ];
  if (problems.length) {
    console.error("Not ready to deploy the site:\n" + problems.map((p) => `  - ${p}`).join("\n") + "\nSee web/DEPLOY.md.");
    process.exit(1);
  }
  console.log("Configuration ready.");
  if (args.has("--check")) return;

  run("npm", ["test"]);
  run("npm", ["run", "build"]); // npm run build
  await requireBlocklist(true);
  if (args.has("--dry-run")) {
    run("npx", ["wrangler", "deploy", "--env", ENV, "--dry-run"]);
    return;
  }
  // The secret's name only: wrangler never prints a secret's value.
  const secrets = run("npx", ["wrangler", "secret", "list", "--env", ENV], { capture: true });
  if (!/"name"\s*:\s*"ADMIN_TOKEN"/.test(secrets)) {
    console.error("The ADMIN_TOKEN secret is not set. Run: npx wrangler secret put ADMIN_TOKEN --env production\n(use at least 32 random bytes, for example the output of `openssl rand -base64 32`).");
    process.exit(1);
  }
  const warning = relayWarning(NETWORK, secrets);
  if (warning) console.warn(warning);
  run("npx", ["wrangler", "d1", "migrations", "apply", "DB", "--remote", "--env", ENV]); // migrations apply
  await requireBlocklist(true); // again, right before the bundle is built and uploaded
  run("npx", ["wrangler", "deploy", "--env", ENV]);
  console.log("\nDeployed. Now run the smoke checklist in web/DEPLOY.md.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
