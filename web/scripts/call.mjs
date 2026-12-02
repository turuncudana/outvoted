// Call the deployed contract (addresses and network from web/config.js) from the command line.
// Add --network NAME (studionet, bradbury) to talk to another network than the one in config.js.
// Where config.js names two contracts (a pair: CONTRACT for checks, CONTRACT_PROMISES for
// promises), each method goes to the contract that holds it and stats is read from both.
// The SDK follows the network: genlayer-js 1.1.8 on studionet, 2.2.0 ("genlayer-js-v2") on a
// node network such as Bradbury. There a write is sent through the chain RPC and reads go to the
// GenLayer node (rpc_send and rpc in web/shared/networks.js; net.mjs sdkClient picks).
// Writes (signed with DEPLOYER_KEY from ../.env; each one is a transaction on that network, and on
// a network that charges fees the key's address must hold GEN):
//   node scripts/call.mjs check_post https://x.com/name/status/123 [--second-opinion] [source urls...]
//   node scripts/call.mjs check_claim "The Eiffel Tower is in Berlin" [--second-opinion] [source urls...]
//   node scripts/call.mjs make_promise handle "I will ..." https://proof.example 2026-12-31
//   node scripts/call.mjs verify_handle <promise id> https://x.com/name/status/123
//   node scripts/call.mjs settle_promise <promise id> [extra urls...]
// Reads (free, no key needed):
//   node scripts/call.mjs find_post https://x.com/name/status/123
//   node scripts/call.mjs find_claim "The Eiffel Tower is in Berlin"
//   node scripts/call.mjs verify_code <promise id>
//   node scripts/call.mjs proof_domain                (what a maker proof must name: "<chain id>:<promises contract>")
//   node scripts/call.mjs stats                       (one object, merged from both contracts of a pair)
//   node scripts/call.mjs read get_checks 0 10        (any view; whole numbers are sent as ints)
// CALL_CONTRACT=0x...: talk to another deployment than the ones in config.js (experiments).
// On a node network make_promise and settle_promise are sent with an empty maker proof, so the
// deployer key is the maker (docs/relay-design.md 1.5).
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import * as CONFIG from "../config.js";
import { callTarget, lookupAfter, mergeStats, rawRpc, receiptOutcome, sdk, sdkClient, statsTargets, takeNetwork, writeArgs } from "./net.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const envPath = join(here, "..", "..", ".env");
let profile, argv;
try {
  ({ profile, rest: argv } = takeNetwork(process.argv.slice(2)));
} catch (e) {
  console.error(`call: ${e.message}`);
  process.exit(2);
}
const [cmd, ...rest] = argv;

const plain = (v) =>
  v instanceof Map ? Object.fromEntries([...v].map(([k, x]) => [k, plain(x)]))
  : Array.isArray(v) ? v.map(plain)
  : typeof v === "bigint" ? (Number.isSafeInteger(Number(v)) ? Number(v) : v.toString())
  : v;
const show = (x) => console.log(JSON.stringify(plain(x), null, 2));
const usage = () => {
  console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).join("\n"));
  process.exit(2);
};
const int = (s) => {
  if (!/^\d+$/.test(String(s))) usage();
  return Number(s);
};
// The contract a method lives on, or a clear refusal for a method this product does not have.
const target = (method) => {
  try {
    return callTarget(CONFIG, method);
  } catch (e) {
    console.error(`call: ${e.message}. Set CALL_CONTRACT=0x... to send it to one contract anyway.`);
    process.exit(2);
  }
};

let signer = "";
async function client(withKey) {
  if (!withKey) return sdkClient(profile);
  const key = existsSync(envPath) ? (readFileSync(envPath, "utf8").match(/DEPLOYER_KEY=(\S+)/) || [])[1] : undefined;
  if (!key) {
    console.error("No DEPLOYER_KEY in ../.env: writes need it (run scripts/deploy.mjs once).");
    process.exit(1);
  }
  const account = (await sdk(profile)).createAccount(key);
  signer = account.address;
  if (profile.fees) {
    // Read-only check before sending: without GEN the write cannot pay its fees.
    const balance = BigInt(await rawRpc(profile.rpc, "eth_getBalance", [account.address, "latest"]));
    if (balance === 0n) {
      console.error(`${account.address} holds no GEN on ${profile.label}: fund it at ${profile.faucet || "the faucet"} first. Nothing was sent.`);
      process.exit(1);
    }
  }
  return sdkClient(profile, account);
}

const readAt = async (address, functionName, args) => (await client(false)).readContract({ address, functionName, args });
const read = (functionName, args) => readAt(target(functionName), functionName, args);

// stats() of the product: one contract, or both halves of a pair merged into the same shape.
async function stats() {
  const targets = statsTargets(CONFIG);
  const answers = [];
  for (const address of targets) answers.push(await readAt(address, "stats", []));
  return targets.length === 2 ? mergeStats(answers[0], answers[1]) : answers[0];
}

// A leader receipt's result is base64: one result-code byte (0 return, 1 rollback, 2 contract error),
// then calldata for a return or UTF-8 text for an error. On Studio genlayer-js wraps it as {raw, status, payload}.
async function receiptResult(leader) {
  const res = leader?.result;
  const b64 = typeof res === "string" ? res : typeof res?.raw === "string" ? res.raw : "";
  try {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    if (bytes.length) {
      const body = bytes.slice(1);
      const { abi } = await sdk(profile);
      return bytes[0] === 0 ? { returned: plain(abi.calldata.decode(body)) } : { error: new TextDecoder().decode(body) };
    }
  } catch {
    // fall through to the decoded form
  }
  if (res && typeof res === "object" && "status" in res) {
    return res.status === "return" ? { returned_text: res.payload?.readable } : { error: res.payload };
  }
  return null;
}

// Sends one write and waits until it is accepted. Returns { ok, returned }: returned is the
// method's return value where the receipt carries one (Studio), else undefined.
async function write(functionName, methodArgs) {
  const address = target(functionName);
  const args = writeArgs(profile, functionName, methodArgs);
  const c = await client(true);
  const { TransactionStatus } = await sdk(profile);
  const t0 = Date.now();
  // A network with fees refuses a write that carries no fee deposit (FeeValueMustBeNonZero).
  // CALL_LEADER_UNITS / CALL_VALIDATOR_UNITS raise the time budget above the SDK's defaults.
  let fees;
  if (profile.fees) {
    const want = {};
    if (process.env.CALL_LEADER_UNITS) want.leaderTimeunitsAllocation = BigInt(process.env.CALL_LEADER_UNITS);
    if (process.env.CALL_VALIDATOR_UNITS) want.validatorTimeunitsAllocation = BigInt(process.env.CALL_VALIDATOR_UNITS);
    const estimate = await c.estimateTransactionFees(want);
    fees = { distribution: estimate.distribution, feeValue: estimate.feeValue };
    console.log(`fee deposit ${Number(estimate.feeValue) / 1e18} GEN`);
  }
  const hash = await c.writeContract({ address, functionName, args, value: 0n, ...(fees ? { fees } : {}) });
  console.log("tx", hash, "to", address);
  // genlayer-js 2.x names the wait "decided" (accepted, or ended without a result).
  const r = await c.waitForTransactionReceipt({
    hash, ...(profile.studio === false ? { waitUntil: "decided" } : { status: TransactionStatus.ACCEPTED }), interval: 5000, retries: 200, fullTransaction: true,
  });
  // Studio receipts carry the leader's return value; a node receipt (testnet) only says how the
  // execution ended, so a new item is looked up afterwards (lookupAfter).
  const { ok, result, leader } = receiptOutcome(r);
  console.log(`${functionName}: ${result} (${r.result_name ?? r.resultName ?? r.result ?? ""}) in ${Math.round((Date.now() - t0) / 1000)}s`);
  const out = await receiptResult(leader);
  if (out) show(out);
  return { ok, returned: ok ? out?.returned : undefined };
}

// The item a creating write made: read by the id the receipt returned, else found again through
// a view (a node receipt carries no return value). Prints it; returns its id or undefined.
async function showCreated(method, args, w) {
  if (!w.ok) return undefined;
  if (w.returned !== undefined) {
    show(await read(method === "make_promise" ? "get_promise" : "get_check", [w.returned]));
    return w.returned;
  }
  const look = lookupAfter(method, args, signer);
  const item = look ? look.pick(plain(await read(look.view, look.args))) : null;
  if (!item) {
    console.log(`This network's receipt carries no return value and ${look?.view || "a lookup"} did not find the item yet; try again in a moment.`);
    return undefined;
  }
  show(item);
  return item.id;
}

// check_post / check_claim: [text, --second-opinion anywhere, source urls...]
function checkArgs(args) {
  const secondOpinion = args.includes("--second-opinion");
  const [first, ...sources] = args.filter((a) => a !== "--second-opinion");
  if (!first) usage();
  return [first, sources, secondOpinion];
}

if (cmd === "check_post" || cmd === "check_claim") {
  const args = checkArgs(rest);
  await showCreated(cmd, args, await write(cmd, args));
} else if (cmd === "make_promise") {
  if (rest.length !== 4) usage();
  const id = await showCreated(cmd, rest, await write(cmd, rest));
  if (id !== undefined) console.log("verify code:", await read("verify_code", [id]));
} else if (cmd === "verify_handle") {
  if (rest.length !== 2) usage();
  if ((await write(cmd, [int(rest[0]), rest[1]])).ok) show(await read("get_promise", [int(rest[0])]));
} else if (cmd === "settle_promise") {
  if (!rest.length) usage();
  if ((await write(cmd, [int(rest[0]), rest.slice(1)])).ok) show(await read("get_promise", [int(rest[0])]));
} else if (cmd === "find_post" || cmd === "find_claim") {
  if (rest.length !== 1) usage();
  show(await read(cmd, [rest[0]]));
} else if (cmd === "verify_code") {
  if (rest.length !== 1) usage();
  show(await read(cmd, [int(rest[0])]));
} else if (cmd === "proof_domain") {
  if (rest.length) usage();
  show(await read(cmd, []));
} else if (cmd === "stats") {
  show(await stats());
} else if (cmd === "read") {
  const [fn, ...args] = rest;
  if (!fn) usage();
  if (fn === "stats" && !args.length) show(await stats());
  else show(await read(fn, args.map((a) => (/^\d+$/.test(a) ? Number(a) : a))));
} else {
  usage();
}
