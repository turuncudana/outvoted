// Deploy the Outvoted contract to a GenLayer network and write web/config.js.
// Usage (from web/):
//   node scripts/deploy.mjs [--network NAME] [--start-id N] [--gen ID] [--contract FILE]
//                           [--checks 0x...] [--promises 0x...] [--no-config] [--dry-run] [--preflight]
//                           [--ignore-record]
//     --network NAME  studionet (default), bradbury or asimov (web/shared/networks.js). The name is
//                     written to config.js as NETWORK; the Worker, the site and the other scripts
//                     read chain id, RPC and explorer from it.
//     --start-id N    the first id this contract hands out. Default 1 on studionet and 100001 on a
//                     testnet. For a new contract generation pass a number above the previous
//                     generation's latest ids, so old links never collide. A testnet refuses ids
//                     below 100001: a promise's verification code names only the id and a few
//                     characters of the maker, so reusing ids would let an old code be replayed.
//     --gen ID        the contract generation id written to config.js. Required unless --no-config is
//                     given, and it must be new: the Worker keys its mirror by it and drops the items
//                     of a generation whose name moves to another contract, so a name is never used
//                     twice (after s2 comes s3; the first Bradbury generation is b1). The script
//                     refuses the current name and any earlier one of the same series.
//     --contract FILE one source to deploy, relative to the project root. On studionet the default is
//                     contracts/outvoted.py. A network accepts only the GenVM line it runs (studionet
//                     v0.2, Bradbury v0.4). For studionet, build the v0.2.16 twin of the current source
//                     first (from the project root):
//                     .venv/Scripts/python tests/direct/twin.py research/outvoted-2.0/outvoted.py
//                     and pass --contract research/outvoted-2.0/outvoted.py.
//     --checks 0x...  (pair only) use this checks contract instead of deploying that half.
//     --promises 0x... (pair only) use this promises contract instead of deploying that half. Both
//                     flags finish a run whose second deploy failed, with the same --start-id.
//     --ignore-record deploy although the record of this generation (see "The record" below) says a
//                     half is already deployed, or that an earlier attempt's outcome is not known.
//     --no-config     deploy and print the address, but leave web/config.js (the production contract)
//                     untouched: for a benchmark contract (bench/README.md), e.g.
//                     node scripts/deploy.mjs --no-config --start-id 900001
//     --dry-run       check the arguments and the files, and print what would be deployed and
//                     written; no network call, no build tool, nothing sent.
//     --preflight     run the read-only checks a real deploy runs first and stop. Sends nothing and
//                     signs nothing. The checks: chain id and block 0 (of the read RPC and of the
//                     send RPC), the contract's GenVM line, that the SDK's consensus contract is the
//                     one the network's AddressManager names (Bradbury redeploys its consensus
//                     contracts on the same chain: docs/testnet.md), that the network's GenVM loads
//                     each source, a simulated deploy of each source in the network's GenVM, the fee
//                     deposit and the gas the real deploy would need, the deployer's balance, and
//                     for a pair "contracts/build_split.py --check".
//
// The pair. On a network that is not a Studio (Testnet Bradbury) and without --contract, one run
// deploys two contracts built from the one source: contracts/build/checks.py, then
// contracts/build/promises.py, both with the same --start-id, and writes both addresses to
// config.js (CONTRACT and CONTRACT_PROMISES) with the deployer's public address (DEPLOYER). The
// built files must be current and under the network's size limit: the script refuses a file that
// is missing, above 38,875 bytes or older than contracts/outvoted.py, and before it sends anything
// it runs "contracts/build_split.py --check". Rebuild from the project root with:
//   PYTHONUTF8=1 .venv/Scripts/python -W ignore contracts/build_split.py
//
// The record. A real run appends what it does, as it does it, to
// research/deploys/<network>-<gen>.jsonl (research/ is git-ignored; no key is ever written): the
// deployer's nonce before each deploy, the EVM hash the moment a transaction is broadcast, the
// GenLayer transaction id, the new contract's address, how a failure ended, and that config.js was
// written. config.js is written only when every contract is deployed, so after a run that stopped
// half way the record and the console are what hold the first address.
// When a deploy does not succeed, for whatever reason (decided without success, a refusal before
// sending, an RPC error, a wait that timed out), the script says whether a transaction was sent,
// what is known about it, whether it is safe to run again, and prints the full command that
// finishes the pair. A later run reads the record first and refuses to deploy a half that is
// already deployed or whose last attempt may still land (pass the address with --checks or
// --promises, or --ignore-record to deploy anyway).
//
// The SDK follows the network: genlayer-js 1.1.8 on studionet, genlayer-js 2.2.0 (installed as
// "genlayer-js-v2") elsewhere. Nothing has to be installed or swapped between the two.
// On Bradbury the transaction is sent through the chain RPC (rpc_send in web/shared/networks.js)
// and everything is read from the GenLayer node (rpc): the node refuses eth_sendRawTransaction.
// A real deploy runs the preflight and refuses to send while any check fails, for example when the
// deployer address holds no GEN on a network that charges fees.
// Uses a throwaway deployer key stored in ../.env (gitignored). Never reuse it for anything of value.
// DEPLOY_CONFIG_FILE=<path>: read and write this file in place of web/config.js. For the tests,
// which give the script a temporary config so they never depend on, or touch, the real one.
// DEPLOY_RECORD_FILE=<path>: the record file, in place of research/deploys/<network>-<gen>.jsonl.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join, isAbsolute } from "node:path";
import { DEFAULT_NETWORK, NETWORK_NAMES, TESTNET_MIN_START_ID, networkOf, sendRpc } from "../shared/networks.js";
import {
  PAIR_FILES, PAIR_PARTS, PAIR_SOURCE, buildCheck, configText, formatGenFine, pairChecks, preflight, rawRpc, readPart, receiptOutcome,
  estimateDeploy, evmOutcome, sdk, sdkChain, sdkClient, sdkPackage, sdkVersion, simulateDeploy, sourceMtime, staticChecks,
} from "./net.mjs";

const DEFAULT_CONTRACT = "contracts/outvoted.py";
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const envPath = join(root, ".env");
const configPath = process.env.DEPLOY_CONFIG_FILE || join(here, "..", "config.js");
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function fail(message) {
  console.error(`deploy: ${message}`);
  process.exit(2);
}

function parseArgs(argv) {
  const out = { network: DEFAULT_NETWORK, startId: "", gen: "", file: "", checks: "", promises: "", dryRun: false, preflight: false, writeConfig: true, ignoreRecord: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf("=");
    const flag = eq > 0 ? arg.slice(0, eq) : arg;
    const value = () => {
      const v = eq > 0 ? arg.slice(eq + 1) : argv[++i];
      if (v === undefined) fail(`${flag} needs a value`);
      return v;
    };
    if (eq > 0 && (flag === "--dry-run" || flag === "--no-config" || flag === "--preflight" || flag === "--ignore-record")) fail(`${flag} takes no value`);
    if (flag === "--start-id") out.startId = value();
    else if (flag === "--gen") out.gen = value();
    else if (flag === "--network") out.network = value();
    else if (flag === "--contract") out.file = value() || "?";
    else if (flag === "--checks") out.checks = value();
    else if (flag === "--promises") out.promises = value();
    else if (flag === "--dry-run") out.dryRun = true;
    else if (flag === "--preflight") out.preflight = true;
    else if (flag === "--no-config") out.writeConfig = false;
    else if (flag === "--ignore-record") out.ignoreRecord = true;
    else fail(`unknown argument ${arg}`);
  }
  const profile = networkOf(out.network);
  if (!profile) fail(`--network must be one of ${NETWORK_NAMES.join(", ")}`);
  // Two contracts where the network is not a Studio, unless one source file is named.
  const pair = profile.studio === false && !out.file;
  if (!out.file) out.file = DEFAULT_CONTRACT;
  if (!out.startId) out.startId = String(profile.testnet ? TESTNET_MIN_START_ID : 1);
  if (!/^[1-9]\d{0,14}$/.test(out.startId)) fail("--start-id must be a whole number from 1 up");
  // The generation name is written to config.js, so a deploy that writes it must name a new one
  // (R-07). With --no-config nothing is written and the name is not used.
  const cur = currentConfig();
  if (!out.gen && out.writeConfig) {
    fail(`pass a new --gen${cur.gen ? ` (the current generation is ${cur.gen})` : ""}, for example ${nextGenExample(cur.gen, profile)}; the Worker drops the mirrored items of a generation name that is reused`);
  }
  if (!out.gen) out.gen = cur.gen || "s1";
  if (!/^[a-z0-9-]{1,16}$/.test(out.gen)) fail("--gen must be a short id such as s1 (a-z, 0-9, -)");
  const reused = out.writeConfig ? genReused(out.gen, cur.gen) : "";
  if (reused && !out.dryRun) fail(`${reused}; pass a new --gen, for example ${nextGenExample(cur.gen, profile)}`);
  if (isAbsolute(out.file) || out.file.split(/[\\/]/).includes("..") || out.file === "?") fail("--contract must be a path inside the project, such as contracts/outvoted.py");
  for (const part of PAIR_PARTS) {
    if (!out[part]) continue;
    if (!pair) fail(`--${part} is for a pair deploy (a network that is not a Studio, without --contract)`);
    if (!ADDRESS.test(out[part])) fail(`--${part} must be a contract address (0x and 40 hex characters)`);
  }
  if (out.checks && out.promises && out.checks.toLowerCase() === out.promises.toLowerCase()) fail("--checks and --promises name the same address");
  const startId = Number(out.startId);
  if (profile.testnet && startId < TESTNET_MIN_START_ID) {
    fail(`--start-id on ${profile.name} must be ${TESTNET_MIN_START_ID} or above, so ids never overlap an earlier deployment (old verification codes could be replayed)`);
  }
  return { ...out, startId, profile, pair, network: profile.name, file: out.file.replace(/\\/g, "/"), reused, cur };
}

// "s2" is the series "s" at number 2. A name without a number at its end is its own series.
const genParts = (gen) => {
  const m = /^(.*?)(\d+)$/.exec(String(gen || ""));
  return m ? { series: m[1], n: Number(m[2]) } : { series: String(gen || ""), n: null };
};

// Why a generation name must not be written to config.js again, or "". The Worker (mirror.js
// ensureGeneration) deletes every mirrored item of a generation whose name points at another
// contract, so the current name and the ones before it in the same series are taken.
export function genReused(gen, current) {
  if (!current) return "";
  if (gen === current) return `--gen ${gen} is the current generation`;
  const a = genParts(gen);
  const b = genParts(current);
  if (a.n !== null && b.n !== null && a.series === b.series && a.n < b.n) return `--gen ${gen} is an earlier generation than the current ${current}`;
  return "";
}

function nextGenExample(current, profile) {
  const letter = profile.testnet ? profile.name[0] : "s";
  const { series, n } = genParts(current);
  return n !== null && series === letter ? `${series}${n + 1}` : `${letter}1`;
}

// NETWORK, GEN and FIRST_ID of the config.js on disk, or {} when it cannot be read.
function currentConfig() {
  try {
    const text = readFileSync(configPath, "utf8");
    return {
      gen: (/export const GEN = "([^"]*)"/.exec(text) || [])[1] || "",
      network: (/export const NETWORK = "([^"]*)"/.exec(text) || [])[1] || "",
      firstId: Number((/export const FIRST_ID = (\d+)/.exec(text) || [])[1]) || 0,
    };
  } catch {
    return {};
  }
}

function loadEnv() {
  if (!existsSync(envPath)) return {};
  return Object.fromEntries(
    readFileSync(envPath, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()])
  );
}

// Poll until the deploy is decided. It never sends again: studionet sometimes answers a read with an
// HTML error page, so a failed read is retried (up to 10 times) instead of ending the script.
// genlayer-js 2.x on a node network: "decided" also ends on a timeout status, which there is a
// passing state (the network picks a new proposer: web/shared/status.js), so such a receipt is
// asked for again, for up to six more minutes.
async function waitDecided(client, hash, { status, node = false }) {
  const how = node ? { waitUntil: "decided" } : { status };
  for (let failures = 0, timeouts = 0; ; ) {
    try {
      const receipt = await client.waitForTransactionReceipt({ hash, ...how, interval: 5000, retries: 120 });
      const name = String(receipt?.statusName || receipt?.status_name || "").toUpperCase();
      if (node && /^(LEADER|VALIDATORS)_TIMEOUT$/.test(name) && timeouts++ < 72) {
        if (timeouts === 1) console.log(`Status ${name}: the network may pick a new proposer; waiting on`);
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }
      return receipt;
    } catch (e) {
      const message = String(e?.message || e);
      if (message.startsWith("Timed out") || ++failures > 10) throw e;
      console.log(`Read failed (${message.slice(0, 80)}); polling again in 5 s`);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

const printList = (title, list) => {
  if (list.length) console.log(`${title}\n` + list.map((x) => `  - ${x}`).join("\n"));
};
const merge = (into, list) => {
  for (const x of list) if (!into.includes(x)) into.push(x);
};
const field = (v, k) => (v instanceof Map ? v.get(k) : v?.[k]);

// One deploy: the fee deposit where the network asks for one, the transaction, the wait.
// Returns the new contract's address, or "" when the deploy did not succeed.
async function deployOne(client, { profile, code, args, label, TransactionStatus, gas, onTx = () => {} }) {
  console.log(`Deploying ${label} to ${profile.name} (this can take a few minutes)...`);
  // A network with fees refuses a transaction that carries no fee deposit (FeeValueMustBeNonZero),
  // so ask the SDK for the deposit the network's current fee policy asks for and send it along.
  let fees;
  if (profile.fees) {
    const estimate = await client.estimateTransactionFees();
    fees = { distribution: estimate.distribution, feeValue: estimate.feeValue };
    console.log(`Fee deposit: ${formatGenFine(estimate.feeValue)} (the unused part is refunded when the transaction is final)`);
  }
  const hash = await client.deployContract({ code, args, ...(fees ? { fees } : {}), ...(gas ? { gas } : {}) });
  console.log("Tx:", hash);
  onTx(hash);
  const receipt = await waitDecided(client, hash, { status: TransactionStatus.ACCEPTED, node: profile.studio === false });
  const { ok, result, address, leader } = receiptOutcome(receipt);
  console.log("Execution result:", result);
  if (!address || !ok) {
    console.error("Deploy did not succeed:", JSON.stringify(leader?.result || {}).slice(0, 300));
    return "";
  }
  return address;
}

// ------------------------------------------------------------------ the record, and a deploy that stops

// The record of one generation's deploys: one JSON line per event, appended as it happens.
// A record that cannot be written never stops a deploy: it is said once and the run goes on.
export function makeRecord(file, { warn = console.error } = {}) {
  let told = false;
  return {
    file,
    add(event) {
      try {
        mkdirSync(dirname(file), { recursive: true });
        appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...event }) + "\n");
      } catch (e) {
        if (!told) warn(`deploy: could not write the record ${file} (${String(e?.message || e).slice(0, 120)}); keep this console output`);
        told = true;
      }
    },
    read() {
      try {
        return readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).flatMap((line) => {
          try { return [JSON.parse(line)]; } catch { return []; }
        });
      } catch {
        return [];
      }
    },
  };
}

// While a deploy runs: notice a transaction on its way to the chain. `sent.attempted` is set
// before the request leaves (its answer can be lost on the way back) and `onBroadcast` gets the
// EVM hash the RPC answered with. Returns the function that removes the watch.
export function watchBroadcast(sent, onBroadcast = () => {}) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    let method = "";
    try {
      const body = JSON.parse(init?.body ?? "null");
      method = body && !Array.isArray(body) ? String(body.method || "") : "";
    } catch { method = ""; }
    if (method !== "eth_sendRawTransaction") return realFetch(url, init);
    sent.attempted = true;
    const res = await realFetch(url, init);
    try {
      const answer = await res.clone().json();
      if (typeof answer?.result === "string" && /^0x[0-9a-fA-F]{64}$/.test(answer.result)) {
        sent.evm = answer.result;
        onBroadcast(answer.result);
      }
    } catch { /* the SDK reports an answer it cannot read */ }
    return res;
  };
  return () => {
    globalThis.fetch = realFetch;
  };
}

// What the record says about deploying `part` now: "" (go on) or the reason to refuse.
// events: the record's lines; startId: this run's --start-id; nonce: the deployer's nonce now
// (null when it could not be read); finish(known): the command that finishes the pair.
export function recordVerdict(events, part, { startId, nonce = null, finish = () => "" } = {}) {
  const mine = events.filter((e) => e.part === part);
  const from = mine.map((e) => e.event).lastIndexOf("start");
  if (from < 0) return "";
  const last = mine.slice(from);
  const start = last[0];
  if (start.start_id !== undefined && Number(start.start_id) !== Number(startId)) return "";
  const done = last.find((e) => e.event === "deployed" && e.address);
  if (done) {
    return `the record says the ${part} contract of this generation is already deployed at ${done.address} (${done.at}). To use it: ${finish({ [part]: done.address })}`;
  }
  const failed = last.find((e) => e.event === "failed");
  if (failed && failed.sent === "no") return "";
  if (failed && failed.sent === "decided") return "";
  const tx = last.find((e) => e.event === "tx")?.tx || "";
  const evm = last.find((e) => e.event === "broadcast")?.evm || "";
  const moved = nonce !== null && start.nonce !== null && start.nonce !== undefined && nonce > start.nonce;
  if (!failed && !tx && !evm && !moved) return ""; // stopped before anything left the process
  const what = tx ? `transaction ${tx}` : evm ? `EVM transaction ${evm}` : "a transaction whose hash was not recorded";
  return `the record says an earlier attempt to deploy the ${part} contract sent ${what}, and its outcome was not known when that run stopped. Deploying again now could leave two ${part} contracts. Look at it first (${tx ? `node scripts/tx.mjs ${tx}` : evm ? `node scripts/tx.mjs --evm ${evm}` : "the deployer's address on the chain explorer"}); if it made a contract, pass its address with --${part}`;
}

// The command that finishes (or repeats) this run, with the halves that are known.
export function finishCommand(opts, known = {}) {
  const halves = PAIR_PARTS.filter((part) => known[part]).map((part) => ` --${part} ${known[part]}`).join("");
  return `node scripts/deploy.mjs --network ${opts.network}${opts.writeConfig === false ? " --no-config" : ` --gen ${opts.gen}`} --start-id ${opts.startId}${halves}`;
}

// Deploys the parts in order and never throws. Every way a deploy can stop ends in the same
// place: what was sent, what is known about it, whether it is safe to run again, and the command
// that finishes the pair.
//   deploy(part, sent, hooks) -> the new address, "" when the transaction was decided without
//     success, or it throws (a refusal before sending, an RPC error, a wait that timed out).
//     It sets sent.attempted / sent.evm / sent.tx as it learns them (watchBroadcast, hooks.onTx).
//   nonce() -> the deployer's nonce on the chain, or null.
//   look(evmHash) -> evmOutcome(...) for a transaction whose GenLayer id is not known.
// Returns { ok } and leaves each deployed address in part.address.
export async function deployParts({ parts, toDeploy, pair, opts, deploy, record, nonce = async () => null, look = async () => null, out = console.log, err = console.error }) {
  const safeNonce = async () => {
    try { return await nonce(); } catch { return null; }
  };
  for (const p of toDeploy) {
    const sent = { attempted: false, evm: "", tx: "" };
    const before = await safeNonce();
    if (before !== null) out(`Deployer nonce: ${before}`);
    record.add({ event: "start", part: p.part, file: p.file, bytes: p.bytes ?? p.code?.length ?? null, start_id: opts.startId, nonce: before });
    let address = "";
    let thrown = null;
    try {
      address = await deploy(p, sent, {
        onBroadcast: (evm) => {
          out(`Broadcast: EVM transaction ${evm}`);
          record.add({ event: "broadcast", part: p.part, evm });
        },
        onTx: (tx) => {
          sent.tx = tx;
          record.add({ event: "tx", part: p.part, tx });
        },
      });
    } catch (e) {
      thrown = e;
    }
    if (address) {
      p.address = address;
      record.add({ event: "deployed", part: p.part, address, tx: sent.tx || null });
      out(pair ? `Contract (${p.part}):` : "Contract:", address);
      continue;
    }

    // It did not succeed. Work out what left the process.
    const reason = thrown ? String(thrown?.message || thrown).replace(/\s+/g, " ").slice(0, 400) : "the transaction was decided without success";
    const name = pair ? `the ${p.part} contract` : "the contract";
    const lines = [];
    if (thrown) lines.push(`Deploy of ${name} stopped: ${reason}`);
    let state; // "no" nothing was sent, "decided" sent and over, "open" sent and the outcome is not known
    let more = "";
    if (!thrown) {
      state = "decided";
      lines.push(`Its transaction ${sent.tx} is decided and made no contract. Its fee deposit is refunded at finality.`);
    } else if (sent.tx) {
      state = "open";
      lines.push(`Its transaction WAS sent: ${sent.tx}. This run does not know how it ended.`);
      more = `node scripts/tx.mjs ${sent.tx} --network ${opts.network}`;
    } else if (sent.evm) {
      let seen = null;
      try { seen = await look(sent.evm); } catch { seen = null; }
      if (seen?.state === "reverted") {
        state = "no";
        lines.push(`Its EVM transaction ${sent.evm} was mined and reverted: nothing was deployed.`);
      } else if (seen?.state === "mined" && !seen.txId) {
        state = "no";
        lines.push(`Its EVM transaction ${sent.evm} was mined, but the consensus contract started no GenLayer transaction for it: nothing was deployed.`);
      } else if (seen?.state === "mined") {
        state = "open";
        sent.tx = seen.txId;
        record.add({ event: "tx", part: p.part, tx: seen.txId });
        lines.push(`A transaction WAS sent (EVM ${sent.evm}); its GenLayer transaction is ${seen.txId}. This run does not know how it ended.`);
        more = `node scripts/tx.mjs ${seen.txId} --network ${opts.network}`;
      } else {
        state = "open";
        lines.push(`A transaction WAS broadcast (EVM ${sent.evm}) and the chain has not shown its receipt yet.`);
        more = `node scripts/tx.mjs --evm ${sent.evm} --network ${opts.network}`;
      }
    } else {
      const after = await safeNonce();
      if (sent.attempted || (before !== null && after !== null && after > before)) {
        state = "open";
        lines.push(
          `A transaction MAY have been broadcast: ${sent.attempted ? "it was handed to the RPC and no hash came back" : "the deployer's nonce moved"} (nonce before ${before ?? "unknown"}, now ${after ?? "unknown"}).`,
        );
        more = `the deployer's latest transaction on ${opts.profile?.chain_explorer || opts.profile?.explorer || "the chain explorer"}, then node scripts/tx.mjs --evm <its hash> --network ${opts.network}`;
      } else if (before === null || after === null) {
        state = "no";
        lines.push("No transaction was handed to the RPC by this run (the deployer's nonce could not be read to confirm it).");
      } else {
        state = "no";
        lines.push(`Nothing was sent: the deployer's nonce is still ${after}.`);
      }
    }
    record.add({ event: "failed", part: p.part, sent: state, reason, tx: sent.tx || null, evm: sent.evm || null });

    const known = Object.fromEntries(parts.filter((x) => x.address).map((x) => [x.part, x.address]));
    if (opts.writeConfig !== false) lines.push("web/config.js was not written.");
    if (state === "open") {
      lines.push(`Do NOT run the deploy again yet: a second run could deploy ${name} twice. First look: ${more}`);
      lines.push(
        pair
          ? `If that shows FINISHED_WITH_RETURN, its "recipient" is the new ${p.part} contract. Finish with: ${finishCommand(opts, known)} --${p.part} <that address>`
          : `If that shows FINISHED_WITH_RETURN, its "recipient" is the new contract: nothing is left to deploy (put the address in web/config.js by hand, with this --gen and --start-id).`,
      );
      lines.push(`If it shows a failure, or the chain never shows it, it is safe to run: ${finishCommand(opts, known)}${opts.writeConfig === false ? "" : " --ignore-record"}`);
    } else if (pair && Object.keys(known).length) {
      lines.push(`${state === "no" ? "It is safe to run again. " : ""}To finish this pair without deploying the first half again: ${finishCommand(opts, known)}`);
    } else {
      lines.push(`${state === "no" ? "It is safe to run again: " : "To try again: "}${finishCommand(opts, known)}`);
    }
    if (record.file) lines.push(`Record of this run: ${record.file}`);
    err(lines.join("\n"));
    return { ok: false, state };
  }
  return { ok: true };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { profile, pair } = opts;
  const args = [opts.startId];

  // What will be deployed: one file, or the two built halves (minus a half given by address).
  let parts;
  if (pair) {
    parts = PAIR_PARTS.map((part) => ({ ...readPart(part, root), address: opts[part] }));
    const line = parts.map((p) => (p.address ? `${p.part}: ${p.address} (given, not deployed)` : `${p.file} (${p.code === null ? "missing" : `${p.bytes} bytes`})`)).join(", ");
    console.log(`Contracts: ${line}, built from ${PAIR_SOURCE}`);
  } else {
    let code;
    try {
      code = readFileSync(join(root, opts.file), "utf8");
    } catch {
      fail(`cannot read ${opts.file}`);
    }
    parts = [{ part: "contract", file: opts.file, code, address: "" }];
    console.log(`Contract: ${opts.file} (${code.length} chars, first line ${JSON.stringify(code.split(/\r?\n/)[0])})`);
  }
  const toDeploy = parts.filter((p) => !p.address);
  console.log(`Network: ${opts.network} · constructor args: ${JSON.stringify(args)}${opts.writeConfig ? ` · gen: ${opts.gen}` : ""}`);
  console.log(`  chain id ${profile.chain_id} · RPC ${profile.rpc} · ${profile.fees ? "fees: the deployer needs GEN" : "no fees"} · GenVM ${profile.genvm}`);
  if (sendRpc(profile) !== profile.rpc) console.log(`  transactions are sent through ${sendRpc(profile)}`);

  // A redeploy on the same testnet must start above the generation it replaces.
  const cur = opts.cur;
  if (opts.writeConfig && profile.testnet && cur.network === opts.network && cur.firstId && opts.startId <= cur.firstId) {
    fail(`--start-id ${opts.startId} is not above the current ${opts.network} generation's first id (${cur.firstId}); pass a number above its latest ids`);
  }

  // What the files alone say (no network, no build tool).
  const files = pair
    ? pairChecks({ profile, parts: toDeploy, sourceMtimeMs: sourceMtime(root) })
    : staticChecks({ profile, code: parts[0].code });

  if (opts.dryRun) {
    const problems = [...files.problems];
    if (opts.reused) problems.push(`${opts.reused}: the Worker would drop the items it mirrored under that name. Pass a new --gen.`);
    printList("Would be refused by a real deploy:", problems);
    printList("Notes:", files.warnings);
    if (pair && toDeploy.length) console.log("A real deploy also runs contracts/build_split.py --check before it sends anything.");
    if (!opts.writeConfig) {
      console.log(`Dry run: nothing sent. --no-config: web/config.js would stay as it is; the ${pair ? "addresses are" : "address is"} only printed.`);
      return;
    }
    console.log("Dry run: nothing sent. web/config.js would become:\n");
    console.log(
      configText({
        ...opts,
        contract: (pair && opts.checks) || "0x<address after deploy>",
        promises: pair ? opts.promises || "0x<promises address after deploy>" : "",
        deployer: profile.fees ? "0x<deployer address>" : "",
      }),
    );
    return;
  }

  const { createAccount, generatePrivateKey, TransactionStatus } = await sdk(profile);

  const env = loadEnv();
  let key = env.DEPLOYER_KEY;
  if (!key && opts.preflight) console.log("No DEPLOYER_KEY in .env yet (a real deploy creates one).");
  if (!key && !opts.preflight) {
    key = generatePrivateKey();
    writeFileSync(envPath, `DEPLOYER_KEY=${key}\n`, { flag: "a" });
    console.log("Created a throwaway deployer key in .env");
  }
  const account = key ? createAccount(key) : null;
  if (account) console.log("Deployer:", account.address);

  // Read-only checks first; nothing is sent while one of them fails.
  let consensus = "";
  if (!profile.studio) {
    try {
      consensus = (await sdkChain(profile)).consensusMainContract?.address || "";
    } catch {
      consensus = "";
    }
  }
  const node = profile.studio === false && profile.available;
  const readRpc = (method, params) => rawRpc(profile.rpc, method, params, { timeoutMs: 60000 });
  const pre = await preflight({
    profile, code: (toDeploy[0] || parts[0]).code ?? "", deployer: account?.address || "", consensus,
    rpc: readRpc,
    send: sendRpc(profile) !== profile.rpc ? (method, params) => rawRpc(sendRpc(profile), method, params) : readRpc,
    // On a node network: what the network itself says about each deploy, without sending it.
    ...(node && toDeploy.every((p) => typeof p.code === "string")
      ? {
          sources: toDeploy.map((p) => ({ file: p.file, code: p.code })),
          simulate: (s) => simulateDeploy(profile, { code: s.code, args, from: account?.address || "0x0000000000000000000000000000000000000000" }, { rpc: readRpc }),
          ...(account ? { estimate: (s) => estimateDeploy(profile, { code: s.code, args, from: account.address }) } : {}),
        }
      : {}),
  });
  if (pair) {
    // The file checks name each file; drop the same findings preflight made without a name.
    pre.problems = pre.problems.filter((x) => !files.problems.some((f) => f.endsWith(x)));
    merge(pre.problems, files.problems);
    merge(pre.warnings, files.warnings);
    if (toDeploy.length) {
      const built = buildCheck({ root });
      if (built.ok) pre.notes.push("contracts/build_split.py --check passed: the built contracts are current and fit");
      else pre.problems.push(built.problem);
      if (built.output) console.log(built.output);
    }
    // A half given by address must be a contract of this generation: same first id, and for the
    // promises half the proof_domain view only the current build has.
    const reader = parts.some((p) => p.address) && profile.available ? await sdkClient(profile) : null; // no account: reads from the node
    for (const p of parts.filter((x) => x.address && reader)) {
      try {
        const first = Number(field(await reader.readContract({ address: p.address, functionName: "stats", args: [] }), "first_id"));
        if (first !== opts.startId) pre.problems.push(`--${p.part} ${p.address} starts at id ${first}, not at --start-id ${opts.startId}: both halves of a pair share one first id`);
        else pre.notes.push(`--${p.part} ${p.address} answers stats() with first id ${first}`);
        if (p.part === "promises") pre.notes.push(`--promises proof_domain: ${await reader.readContract({ address: p.address, functionName: "proof_domain", args: [] })}`);
      } catch (e) {
        pre.problems.push(`--${p.part} ${p.address} could not be read as the ${p.part} contract (${String(e?.message || e).slice(0, 120)})`);
      }
    }
  }
  // The record of this generation: a half that is already deployed, or whose last attempt may
  // still land, is not deployed again.
  const recordFile = process.env.DEPLOY_RECORD_FILE || join(root, "research", "deploys", `${opts.network}-${opts.writeConfig ? opts.gen : "no-config"}.jsonl`);
  const record = makeRecord(recordFile);
  const deployerNonce = async () => (account ? Number(BigInt(await rawRpc(sendRpc(profile), "eth_getTransactionCount", [account.address, "pending"]))) : null);
  if (opts.writeConfig && toDeploy.length) {
    const events = record.read();
    if (events.length) {
      let nonceNow = null;
      try { nonceNow = await deployerNonce(); } catch { nonceNow = null; }
      const known = Object.fromEntries(parts.filter((x) => x.address).map((x) => [x.part, x.address]));
      for (const p of toDeploy) {
        const why = recordVerdict(events, p.part, { startId: opts.startId, nonce: nonceNow, finish: (more) => finishCommand(opts, { ...known, ...more }) });
        if (!why) continue;
        if (opts.ignoreRecord) pre.warnings.push(`--ignore-record: ${why}`);
        else pre.problems.push(`${why} (or --ignore-record to deploy another; record: ${recordFile})`);
      }
    }
  }
  printList(`Preflight on ${opts.network} (${sdkPackage(profile)} ${sdkVersion(profile)}):`, pre.notes);
  printList("Notes:", pre.warnings);
  if (pre.problems.length) {
    console.error(`deploy: refused, nothing was sent. ${pre.problems.length === 1 ? "Reason" : "Reasons"}:\n` + pre.problems.map((p) => `  - ${p}`).join("\n"));
    process.exit(1);
  }
  if (opts.preflight) {
    console.log("Preflight passed. Nothing was sent.");
    return;
  }

  // DEPLOY_GAS=<units>: send with this gas limit instead of the network's estimate. For experiments
  // only (a source the estimator refuses). genlayer-js 2.x takes the number itself and then skips
  // its own estimate and its "would revert" check; on studionet (genlayer-js 1.x) the estimate's
  // answer is replaced.
  let gas;
  if (process.env.DEPLOY_GAS) {
    const units = BigInt(process.env.DEPLOY_GAS);
    if (profile.studio === false) gas = units;
    else {
      const realFetch = globalThis.fetch;
      globalThis.fetch = async (url, init) => {
        let body = null;
        try { body = JSON.parse(init?.body ?? "null"); } catch { body = null; }
        if (body && !Array.isArray(body) && body.method === "eth_estimateGas") {
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: "0x" + units.toString(16) }), { headers: { "content-type": "application/json" } });
        }
        return realFetch(url, init);
      };
    }
    console.log(`Gas estimate overridden: ${units} units`);
  }
  // The sender (with the account) talks to the send RPC; reads go through a reader on the node.
  const client = await sdkClient(profile, account);
  const reader = await sdkClient(profile);
  // Nothing is written for half a pair. However a deploy stops, deployParts says what was sent and
  // how to finish without deploying the first half again.
  const result = await deployParts({
    parts, toDeploy, pair, opts, record,
    nonce: deployerNonce,
    look: (evm) => evmOutcome(profile, evm),
    deploy: async (p, sent, hooks) => {
      const unwatch = watchBroadcast(sent, hooks.onBroadcast);
      try {
        return await deployOne(client, { profile, code: p.code, args, label: pair ? `the ${p.part} contract (${p.file})` : opts.file, TransactionStatus, gas, onTx: hooks.onTx });
      } finally {
        unwatch();
      }
    },
  });
  if (!result.ok) process.exit(1);

  const [first, second] = parts;
  if (opts.writeConfig) {
    writeFileSync(configPath, configText({ ...opts, contract: first.address, promises: pair ? second.address : "", deployer: profile.fees ? account.address : "" }));
    console.log("Wrote web/config.js");
    record.add({ event: "config_written", gen: opts.gen, contract: first.address, promises: pair ? second.address : null, start_id: opts.startId });
  } else {
    console.log("--no-config: web/config.js left unchanged. For the benchmark: node scripts/bench.mjs --contract", first.address);
  }

  for (const p of parts) {
    try {
      const stats = await reader.readContract({ address: p.address, functionName: "stats", args: [] });
      const firstId = field(stats, "first_id");
      console.log(`${pair ? `${p.part} ` : ""}stats(): first_id ${firstId}${Number(firstId) === opts.startId ? " (as asked)" : " (UNEXPECTED)"}`);
    } catch (e) {
      console.log(`Could not read ${pair ? `${p.part} ` : ""}stats() yet:`, String(e?.message || e).slice(0, 200));
    }
  }
  if (pair) {
    console.log(`Record of this deploy: ${recordFile}`);
    console.log(`Both contracts are in web/config.js (${Object.values(PAIR_FILES).join(", ")}).`);
    console.log("Next (web/DEPLOY.md): node scripts/call.mjs proof_domain, then npm test, then npm run deploy:site");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
