// Network handling shared by the command line scripts (deploy.mjs, call.mjs, tx.mjs, inspect-tx.mjs,
// schema.mjs). The network's facts live in web/shared/networks.js; this module adds what only
// scripts need: reading --network, building a genlayer-js client, and the read-only checks a
// deploy runs before it sends anything (preflight).
//
// Nothing here sends a transaction, uses a faucet or prints a key.
import { existsSync, readFileSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { NETWORK as CONFIG_NETWORK } from "../config.js";
import { DEFAULT_NETWORK, NETWORK_NAMES, networkName, networkOf, sendRpc } from "../shared/networks.js";
import { SIGNED_METHODS, VIEW_METHODS, WRITE_METHODS, contractFor, contractsOf } from "../shared/relay.js";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(here, "..", "..");

// The network web/config.js names (the live contract's), else studionet.
export const configuredNetwork = () => networkName(CONFIG_NETWORK) || DEFAULT_NETWORK;

// Takes "--network NAME" or "--network=NAME" out of an argument list. Returns the network's row
// (default: the one in web/config.js) and the remaining arguments; throws on an unknown name.
export function takeNetwork(argv, fallback = configuredNetwork()) {
  const rest = [];
  let name = fallback;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--network") {
      name = argv[++i];
      if (name === undefined) throw new Error("--network needs a value");
    } else if (a.startsWith("--network=")) name = a.slice("--network=".length);
    else rest.push(a);
  }
  const profile = networkOf(name);
  if (!profile) throw new Error(`unknown network ${JSON.stringify(name)}: use one of ${NETWORK_NAMES.join(", ")}`);
  return { profile, rest };
}

// Two SDK versions are installed side by side (web/package.json): "genlayer-js" is 1.1.8, the one
// that writes to studionet (GenVM v0.2), and "genlayer-js-v2" is the npm alias of
// genlayer-js@2.2.0, the one that writes to a node network such as Testnet Bradbury (GenVM v0.4,
// fee deposits). Each script picks by network, so nobody swaps packages by hand.
// The alias is pinned to an exact version on purpose: the SDK carries the addresses of the
// testnet's consensus contracts, and GenLayer redeploys those (2.0.0-rc.3 wrote to "Phase 2",
// which the network left on 24 November 2026; 2.1.0 and later write to "Phase 3"). The preflight
// below asks the network's AddressManager whether the installed SDK still matches.
// The SDK package for a network: "genlayer-js-v2" where the network is not a Studio, else "genlayer-js".
export const sdkPackage = (profile) => (profile?.studio === false ? "genlayer-js-v2" : "genlayer-js");

// The installed version of the SDK a network uses ("1.1.8", "2.2.0"), or "" when it cannot
// be read. Without a network: the Studio SDK.
export function sdkVersion(profile) {
  try {
    return String(JSON.parse(readFileSync(join(here, "..", "node_modules", sdkPackage(profile), "package.json"), "utf8")).version || "");
  } catch {
    return "";
  }
}

// The SDK for a network row, loaded on first use:
// { createClient, createAccount, generatePrivateKey, abi, chains, TransactionStatus, version }.
export async function sdk(profile) {
  const pkg = sdkPackage(profile);
  const [main, chains, types] = await Promise.all([import(pkg), import(`${pkg}/chains`), import(`${pkg}/types`)]);
  return {
    createClient: main.createClient,
    createAccount: main.createAccount,
    generatePrivateKey: main.generatePrivateKey,
    abi: main.abi,
    chains,
    TransactionStatus: types.TransactionStatus,
    version: sdkVersion(profile),
  };
}

// The SDK's chain object for a network row.
export async function sdkChain(profile) {
  const { chains, version } = await sdk(profile);
  const chain = chains[profile.sdk_chain];
  if (!chain) throw new Error(`${sdkPackage(profile)} ${version} has no chain "${profile.sdk_chain}" for ${profile.name}`);
  return chain;
}

// An SDK client for a network row. One client talks to one endpoint, and on Bradbury reading and
// sending are two endpoints (web/shared/networks.js rpc and rpc_send):
//   without an account  a reader, on the table's RPC (the GenLayer node: readContract, schemas);
//   with an account     a sender, on the send RPC (the chain RPC: fee estimate, gas estimate,
//                       deployContract, writeContract, and waiting for the receipt, which the SDK
//                       reads from the consensus contracts with eth_call).
// A sender cannot readContract on Bradbury (the chain RPC has no gen_call): open a reader for that.
// Where a network has one endpoint (studionet) both are the same.
export async function sdkClient(profile, account) {
  const { createClient } = await sdk(profile);
  const chain = await sdkChain(profile);
  return createClient({ chain, endpoint: account ? sendRpc(profile) : profile.rpc, ...(account ? { account } : {}) });
}

// One read-only JSON-RPC call. Throws Error with the RPC's message.
export async function rawRpc(url, method, params = [], { fetchFn = fetch, timeoutMs = 20000 } = {}) {
  const res = await fetchFn(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status} without JSON`);
  }
  if (body.error) throw new Error(String(body.error.message || JSON.stringify(body.error)).slice(0, 300));
  return body.result;
}

// "# v0.4.0" -> "v0.4" (the GenVM line a contract's first line asks for), or "".
export function headerFamily(code) {
  const m = /^#\s*v(\d+)\.(\d+)\./.exec(String(code || ""));
  return m ? `v${m[1]}.${m[2]}` : "";
}

// The real deploy path up to, and not including, the signature: the SDK estimates the fee deposit
// and the gas of the consensus contract's addTransaction with the deploy's own bytes, and then
// asks the account to sign. This account cannot sign (it has only an address), and while this
// runs any eth_send* request is refused before it leaves the process, so nothing can be sent.
// Returns { gas, gasPrice, feeValue } (wei and gas units); throws with the network's reason when
// the estimate reverts (for example a source above the size limit, or a deposit below the floor).
const NOT_SIGNED = "preflight: nothing is signed";
export async function estimateDeploy(profile, { code, args, from }) {
  const { createClient } = await sdk(profile);
  const chain = await sdkChain(profile);
  const account = { address: from, type: "local", signTransaction: async () => { throw new Error(NOT_SIGNED); } };
  let gas = null;
  let gasPrice = 0n;
  const realFetch = globalThis.fetch;
  const realError = console.error;
  globalThis.fetch = async (url, init) => {
    let body = null;
    try { body = JSON.parse(init?.body ?? "null"); } catch { body = null; }
    const method = body && !Array.isArray(body) ? String(body.method || "") : "";
    if (/^eth_send/i.test(method)) throw new Error("preflight: refused to send a transaction");
    const res = await realFetch(url, init);
    if (method === "eth_estimateGas" || method === "eth_gasPrice") {
      try {
        const answer = await res.clone().json();
        if (typeof answer?.result === "string") {
          if (method === "eth_estimateGas") gas = BigInt(answer.result);
          else gasPrice = BigInt(answer.result);
        }
      } catch { /* the SDK reports what it could not read */ }
    }
    return res;
  };
  console.error = () => {}; // the SDK prints every RPC error it also throws
  try {
    const client = createClient({ chain, endpoint: sendRpc(profile), account });
    const estimate = await client.estimateTransactionFees();
    try {
      await client.deployContract({ code, args, fees: { distribution: estimate.distribution, feeValue: estimate.feeValue } });
      throw new Error("the SDK did not stop at the signature");
    } catch (e) {
      if (!String(e?.message || e).includes(NOT_SIGNED)) throw e;
    }
    if (gas === null) throw new Error("the network gave no gas estimate for this deploy");
    return { gas, gasPrice, feeValue: BigInt(estimate.feeValue) };
  } finally {
    globalThis.fetch = realFetch;
    console.error = realError;
  }
}

const GEN = 10n ** 18n;
export const formatGen = (wei) => {
  const w = BigInt(wei);
  const whole = w / GEN;
  const frac = ((w % GEN) * 1000n) / GEN;
  return `${whole}.${String(frac).padStart(3, "0")} GEN`;
};
// Six decimals, for fee deposits and gas costs far below one GEN.
export const formatGenFine = (wei) => {
  const w = BigInt(wei);
  return `${w / GEN}.${String(((w % GEN) * 1000000n) / GEN).padStart(6, "0")} GEN`;
};

// The public Bradbury RPC refused a deploy simulation whose calldata was above this many hex
// characters (about 64 KiB of source). Whether a real deploy has the same cap is not known.
export const SIMULATION_HEX_LIMIT = 131072;
// Below this balance the deploy still runs, with a warning. On Bradbury Phase 3 the SDK's default
// deposit for a deploy is 0.004 GEN (most of it comes back) and the gas costs less than 0.001 GEN,
// so this is far more than a deploy needs; it is the level at which to visit the faucet again.
export const LOW_BALANCE_WEI = 10n * GEN;

// getAddress(string) of the consensus deployment's AddressManager, called with eth_call.
const GET_ADDRESS_SELECTOR = "0xbf40fac1";
const word = (hex) => hex.padStart(64, "0");
export function getAddressCall(name) {
  const text = Buffer.from(String(name), "utf8").toString("hex");
  return GET_ADDRESS_SELECTOR + word("20") + word((text.length / 2).toString(16)) + text.padEnd(Math.ceil(text.length / 64) * 64, "0");
}
const addressOfWord = (hex) => (/^0x[0-9a-f]{64}$/i.test(String(hex)) ? "0x" + String(hex).slice(26) : "");
const sameAddress = (a, b) => !!a && String(a).toLowerCase() === String(b).toLowerCase();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One deploy, simulated by the network's own GenVM: gen_call with type "deploy" runs the source
// and its constructor on the node and stores nothing. No transaction, no fee, no key. Throws when
// the node refuses the source or the constructor fails. Node networks only.
export async function simulateDeploy(profile, { code, args = [], from }, { rpc = (m, p) => rawRpc(profile.rpc, m, p, { timeoutMs: 60000 }) } = {}) {
  const { abi } = await sdk(profile);
  const { toHex, toRlp } = await import("viem");
  const call = args.length ? { args } : {};
  // The same bytes the SDK's deployContract sends: RLP [source, constructor calldata, leader_only].
  const data = toRlp([toHex(new TextEncoder().encode(String(code))), toHex(abi.calldata.encode(call)), "0x00"]);
  const r = await rpc("gen_call", [{ type: "deploy", from, data, transaction_hash_variant: "latest-nonfinal" }]);
  const status = r && typeof r === "object" ? r.status : null;
  if (status && Number(status.code) !== 0) throw new Error(`the constructor did not finish: ${String(status.message || status.code).slice(0, 200)}`);
  return r;
}

// What can be said about a deploy without any network call: used by --dry-run and by preflight.
// Returns { problems, warnings }: a problem stops a real deploy, a warning is only printed.
export function staticChecks({ profile, code, sdk = sdkVersion(profile) }) {
  const problems = [];
  const warnings = [];
  if (!profile.available) {
    problems.push(`${profile.label} is not usable: its RPC (${profile.rpc}) does not answer and GenLayer's docs no longer list it. Use --network bradbury.`);
  }
  const family = headerFamily(code);
  if (!family) problems.push(`the contract's first line is not a GenVM version header such as "# v0.3.0"`);
  else if (family !== profile.genvm) {
    problems.push(
      `the contract asks for GenVM ${family} but ${profile.name} runs GenVM ${profile.genvm}: it would be rejected as an invalid contract. ` +
        (profile.genvm === "v0.2"
          ? "Build the GenVM v0.2.16 twin of the current source (from the project root: .venv/Scripts/python tests/direct/twin.py research/outvoted-2.0/outvoted.py) " +
            "and deploy it with --contract research/outvoted-2.0/outvoted.py, or pick a GenVM v0.4 network (Bradbury). research/outvoted-1.3 is only the copy of what is live today, without the audit's fixes."
          : `Deploy the GenVM ${profile.genvm} source (contracts/outvoted.py and the pair built from it): its first two lines name the GenVM line and the runner.`),
    );
  }
  if (!profile.studio) {
    const major = Number(String(sdk).split(".")[0]);
    if (!(major >= 2)) {
      problems.push(
        `genlayer-js ${sdk || "(unknown)"} cannot write to ${profile.label}: it targets consensus contracts that no longer exist there and encodes calls for GenVM v0.2. ` +
          'The scripts use the "genlayer-js-v2" package there (genlayer-js 2.2.0): run npm install in web/ and try again.',
      );
    }
    if (Buffer.byteLength(String(code), "utf8") * 2 > SIMULATION_HEX_LIMIT) {
      warnings.push(
        `the contract is ${Buffer.byteLength(String(code), "utf8")} bytes; the public ${profile.name} RPC refuses deploy simulations above about 64 KiB of source. ` +
          "Whether a real deploy has the same limit is not known: ask GenLayer, or shorten the source.",
      );
    }
  }
  if (profile.fees) warnings.push(`${profile.label} charges fees: the deployer address must hold GEN (faucet: ${profile.faucet || "none known"}).`);
  return { problems, warnings };
}

// Every read-only check a deploy runs before it sends anything. `rpc(method, params)` is the
// network's JSON-RPC (the node, for reads); `send(method, params)` is the endpoint the transaction
// will be sent to (default: the same); `deployer` is the address that will sign (or "" when no key
// exists yet); `consensus` is the address of the SDK chain's consensus contract (node networks).
// Node networks, all optional:
//   sources   [{ file, code }] of everything that will be deployed (default: the one `code`);
//   simulate  async (source) => run the deploy in the network's GenVM without sending (simulateDeploy);
//   estimate  async (source) => { gas, feeValue, gasPrice } of the real deploy path, without signing.
// Returns { problems, warnings, notes }.
export async function preflight({
  profile, code, sdk = sdkVersion(profile), deployer = "", consensus = "", rpc, send = rpc, sources = null, simulate = null, estimate = null, pauseMs = 6000,
}) {
  const { problems, warnings } = staticChecks({ profile, code, sdk });
  const notes = [];
  if (!profile.available) return { problems, warnings, notes };
  const list = sources && sources.length ? sources : [{ file: "the contract", code }];
  const brief = (e) => String(e?.message || e).slice(0, 160);

  let chainId;
  try {
    chainId = parseInt(String(await rpc("eth_chainId")), 16);
  } catch (e) {
    problems.push(`the ${profile.name} RPC (${profile.rpc}) did not answer: ${String(e?.message || e).slice(0, 120)}`);
    return { problems, warnings, notes };
  }
  if (chainId !== profile.chain_id) problems.push(`${profile.rpc} answers chain id ${chainId}, expected ${profile.chain_id} for ${profile.name}`);
  else notes.push(`chain id ${chainId}`);

  if (profile.genesis_hash) {
    try {
      const block = await rpc("eth_getBlockByNumber", ["0x0", false]);
      if (String(block?.hash || "").toLowerCase() !== profile.genesis_hash) {
        problems.push(`block 0 of ${profile.rpc} is ${block?.hash}, not the ${profile.label} this project knows (${profile.genesis_hash}): the network was reset or this is another deployment`);
      } else notes.push("block 0 matches");
    } catch (e) {
      problems.push(`could not read block 0: ${String(e?.message || e).slice(0, 120)}`);
    }
  }

  if (profile.studio) {
    // Studio can say whether its GenVM accepts the source, without deploying.
    try {
      await rpc("gen_getContractSchemaForCode", ["0x" + Buffer.from(String(code), "utf8").toString("hex")]);
      notes.push("the network's GenVM accepts the contract");
    } catch (e) {
      const text = String(e?.message || e);
      if (/invalid_contract|execution failed|VM_ERROR/i.test(text)) {
        if (!problems.some((p) => p.includes("asks for GenVM"))) problems.push(`${profile.name} rejects the contract (${text.slice(0, 160)})`);
      } else warnings.push(`could not check the contract against ${profile.name}: ${text.slice(0, 120)}`);
    }
  } else {
    // The endpoint the transaction goes to must be the same chain as the one that is read.
    if (send !== rpc) {
      try {
        const id = parseInt(String(await send("eth_chainId")), 16);
        const block = profile.genesis_hash ? await send("eth_getBlockByNumber", ["0x0", false]) : null;
        if (id !== profile.chain_id) problems.push(`the send RPC (${sendRpc(profile)}) answers chain id ${id}, expected ${profile.chain_id}`);
        else if (block && String(block?.hash || "").toLowerCase() !== profile.genesis_hash) problems.push(`block 0 of the send RPC (${sendRpc(profile)}) is not the one of ${profile.label}`);
        else notes.push(`the send RPC (${sendRpc(profile)}) is the same chain`);
      } catch (e) {
        problems.push(`the send RPC (${sendRpc(profile)}) did not answer: ${brief(e)}`);
      }
    }
    if (consensus) {
      try {
        const bytecode = String(await send("eth_getCode", [consensus, "latest"]));
        if (bytecode.length <= 2) {
          problems.push(`the consensus contract genlayer-js ${sdk} writes to (${consensus}) has no code on ${profile.name}: this SDK version is for an earlier deployment of the testnet`);
        } else notes.push("the SDK's consensus contract exists");
      } catch (e) {
        problems.push(`could not check the consensus contract: ${brief(e)}`);
      }
      // Code alone proves nothing on Bradbury: the contracts of every earlier phase keep their
      // code on the same chain. The deployment's AddressManager names the consensus contract
      // the network follows now.
      if (profile.address_manager) {
        try {
          const named = addressOfWord(await send("eth_call", [{ to: profile.address_manager, data: getAddressCall("ConsensusMain") }, "latest"]));
          if (!named || /^0x0{40}$/.test(named)) problems.push(`the AddressManager of ${profile.label} (${profile.address_manager}) names no consensus contract: the network was redeployed, see docs/testnet.md`);
          else if (!sameAddress(named, consensus)) {
            problems.push(
              `genlayer-js ${sdk} writes to the consensus contract ${consensus}, but ${profile.label} now follows ${named} (its AddressManager ${profile.address_manager}): ` +
                "this SDK version is for another phase of the testnet and a transaction sent with it would never be processed. Install the genlayer-js version whose testnetBradbury preset names that address (web/package.json, genlayer-js-v2).",
            );
          } else notes.push("the SDK's consensus contract is the one the network's AddressManager names");
        } catch (e) {
          problems.push(`could not ask the AddressManager (${profile.address_manager}) for the consensus contract: ${brief(e)}`);
        }
      }
    }
    // Does the node's GenVM load each source (header, runner hash, imports)? gen_getContractSchema
    // answers from the code alone. The node limits this method: one retry after a pause.
    for (const s of list) {
      const ask = () => rpc("gen_getContractSchema", [{ code: Buffer.from(String(s.code ?? ""), "utf8").toString("base64") }]);
      try {
        let schema;
        try {
          schema = await ask();
        } catch (e) {
          if (!/rate limit/i.test(String(e?.message || e))) throw e;
          await sleep(pauseMs);
          schema = await ask();
        }
        const methods = schema && typeof schema === "object" && schema.methods && typeof schema.methods === "object" ? Object.keys(schema.methods).length : 0;
        notes.push(`the network's GenVM loads ${s.file}${methods ? ` (${methods} public methods)` : ""}`);
      } catch (e) {
        const text = String(e?.message || e);
        if (/invalid_contract|VMError|execution failed/i.test(text)) {
          problems.push(
            `${profile.name} rejects ${s.file}: ${text.slice(0, 160)}.` +
              (/runner/i.test(text) ? " The runner its second line names (py-genlayer:...) is not one this network's GenVM has: see docs/testnet.md for the current header." : ""),
          );
        } else warnings.push(`could not check ${s.file} against the GenVM of ${profile.name}: ${text.slice(0, 120)}`);
      }
    }
    if (typeof simulate === "function" && !problems.length) {
      for (const s of list) {
        try {
          await simulate(s);
          notes.push(`simulated deploy of ${s.file}: the constructor ran in the network's GenVM`);
        } catch (e) {
          const text = String(e?.message || e);
          if (/rate limit|fetch failed|timed? ?out|HTTP \d+/i.test(text)) warnings.push(`could not simulate the deploy of ${s.file}: ${text.slice(0, 120)}`);
          else problems.push(`the simulated deploy of ${s.file} failed: ${text.slice(0, 200)}`);
        }
      }
    }
  }

  if (profile.fees) {
    if (!deployer) problems.push("no deployer key yet, so no address to fund");
    else {
      try {
        const balance = BigInt(await rpc("eth_getBalance", [deployer, "latest"]));
        if (balance === 0n) {
          problems.push(
            `the deployer address ${deployer} holds no GEN on ${profile.label}, so the deploy cannot pay its fees. ` +
              `Fund this address at ${profile.faucet || "the network's faucet"} and run again.`,
          );
        } else {
          notes.push(`deployer balance ${formatGen(balance)}`);
          if (balance < LOW_BALANCE_WEI) warnings.push(`the deployer holds ${formatGen(balance)}; a deploy may need more than that as its deposit`);
          // The real deploy path up to, not including, the signature: the fee deposit the network's
          // policy asks for and the gas the consensus contract's addTransaction needs.
          if (typeof estimate === "function" && !problems.length) {
            let needed = 0n;
            for (const s of list) {
              try {
                const q = await estimate(s);
                const gasCost = BigInt(q.gas) * BigInt(q.gasPrice || 0);
                needed += BigInt(q.feeValue) + gasCost;
                notes.push(`${s.file}: fee deposit ${formatGenFine(q.feeValue)} (the unused part is refunded), gas ${q.gas} units (about ${formatGenFine(gasCost)})`);
              } catch (e) {
                problems.push(`the network would refuse the deploy of ${s.file}: ${String(e?.message || e).slice(0, 240)}`);
              }
            }
            if (needed > balance) problems.push(`the deploy needs about ${formatGenFine(needed)} and the deployer holds ${formatGen(balance)}`);
          }
        }
      } catch (e) {
        problems.push(`could not read the deployer's balance: ${String(e?.message || e).slice(0, 120)}`);
      }
    }
  }
  return { problems, warnings, notes };
}

// What became of a transaction that was broadcast to the chain, by its EVM hash (read-only). A
// GenLayer transaction has two names: the hash of the EVM transaction that carried it to the
// consensus contract, and the GenLayer id that contract gave it (its NewTransaction event). The
// SDK returns only the id, and only after the EVM transaction is mined, so a script that stops in
// between knows the EVM hash alone. Returns
//   { state: "pending" }             the chain has no receipt for it (yet)
//   { state: "reverted" }            mined and reverted: nothing was created, any deposit came back
//   { state: "mined", txId }         mined; txId is the GenLayer id, or "" when the receipt holds
//                                    no NewTransaction event (the consensus did not take it)
// The event is read the way genlayer-js reads it (viem parseEventLogs with the SDK chain's ABI).
export async function evmOutcome(profile, evmHash, { rpc = (m, p) => rawRpc(sendRpc(profile), m, p) } = {}) {
  const receipt = await rpc("eth_getTransactionReceipt", [evmHash]);
  if (!receipt) return { state: "pending" };
  if (receipt.status === "0x0") return { state: "reverted" };
  const [{ parseEventLogs }, chain] = await Promise.all([import("viem"), sdkChain(profile)]);
  let txId = "";
  for (const eventName of ["NewTransaction", "CreatedTransaction"]) {
    try {
      const found = parseEventLogs({ abi: chain.consensusMainContract?.abi || [], eventName, logs: receipt.logs || [] });
      if (found.length) {
        txId = String(found[0].args?.txId || "");
        break;
      }
    } catch { /* an SDK without that event */ }
  }
  return { state: "mined", txId };
}

// How a decided deploy or write ended, from a receipt of either shape (Studio or node).
// Returns { ok, result, address }.
export function receiptOutcome(receipt) {
  const lr = receipt?.consensus_data?.leader_receipt;
  const leader = Array.isArray(lr) ? lr[0] : lr;
  const studioResult = leader?.execution_result;
  const nodeResult = receipt?.txExecutionResultName ?? receipt?.tx_execution_result_name;
  const result = studioResult || nodeResult || "";
  const ok = studioResult === "SUCCESS" || /^finished[_ ]?with[_ ]?return$/i.test(String(nodeResult || ""));
  const address = receipt?.data?.contract_address || receipt?.recipient || receipt?.to_address || "";
  return { ok, result: String(result), address: /^0x0{40}$/i.test(String(address)) ? "" : String(address), leader };
}

// ---------------------------------------------------------------- the pair (checks and promises)

// On a node network the product is two contracts built from one source (docs/relay-design.md).
// contracts/build_split.py writes both files; they are never edited by hand.
export const PAIR_SOURCE = "contracts/outvoted.py";
export const PAIR_FILES = { checks: "contracts/build/checks.py", promises: "contracts/build/promises.py" };
export const PAIR_PARTS = Object.keys(PAIR_FILES);
// Bytes of source Bradbury accepted on 12 November 2026 (38,906 was refused). Same number as LIMIT
// in contracts/build_split.py. Bradbury Phase 3 takes more (a 42,196 byte contract was deployed
// there on 27 November 2026 with the SDK's default deposit), but its exact limit was not measured,
// so the build keeps the proven number.
export const SOURCE_LIMIT = 38875;
export const BUILD_COMMAND = "PYTHONUTF8=1 .venv/Scripts/python -W ignore contracts/build_split.py";

// One built file as the checks below want it: { part, file, code, bytes, mtimeMs }, with code
// null when it cannot be read.
export function readPart(part, root = projectRoot) {
  const file = PAIR_FILES[part];
  try {
    const code = readFileSync(join(root, file), "utf8");
    return { part, file, code, bytes: Buffer.byteLength(code, "utf8"), mtimeMs: statSync(join(root, file)).mtimeMs };
  } catch {
    return { part, file, code: null, bytes: 0, mtimeMs: 0 };
  }
}

// Modification time of the single source, or 0 when it is missing.
export function sourceMtime(root = projectRoot) {
  try {
    return statSync(join(root, PAIR_SOURCE)).mtimeMs;
  } catch {
    return 0;
  }
}

// What stops a pair deploy, from the files alone (no network, no build tool): a missing built
// file, one above the network's size limit, one older than the source, or one the network would
// reject (staticChecks). Returns { problems, warnings }.
export function pairChecks({ profile, parts, sourceMtimeMs = 0, sdk = sdkVersion(profile), limit = SOURCE_LIMIT }) {
  const problems = [];
  const warnings = [];
  const add = (list, text) => {
    if (!list.includes(text)) list.push(text);
  };
  for (const p of parts) {
    if (p.code === null || p.code === undefined) {
      add(problems, `${p.file} is missing: build it from the project root with ${BUILD_COMMAND}`);
      continue;
    }
    const bytes = p.bytes ?? Buffer.byteLength(String(p.code), "utf8");
    if (bytes > limit) add(problems, `${p.file} is ${bytes} bytes; ${profile.label} refuses a contract above ${limit} bytes of source`);
    if (sourceMtimeMs && p.mtimeMs && p.mtimeMs < sourceMtimeMs) {
      add(problems, `${p.file} is older than ${PAIR_SOURCE}: rebuild from the project root with ${BUILD_COMMAND}`);
    }
    const s = staticChecks({ profile, code: p.code, sdk });
    for (const x of s.problems) add(problems, /first line is not|asks for GenVM/.test(x) ? `${p.file}: ${x}` : x);
    for (const x of s.warnings) add(warnings, x);
  }
  return { problems, warnings };
}

// The Python that runs the build tool: PYTHON, else the project's virtual environment.
export function buildPython(root = projectRoot, env = process.env) {
  if (env.PYTHON) return env.PYTHON;
  for (const p of [join(root, ".venv", "Scripts", "python.exe"), join(root, ".venv", "bin", "python")]) if (existsSync(p)) return p;
  return "";
}

// Runs "contracts/build_split.py --check": the tool rebuilds both files in memory and fails when
// a file on disk is stale or has less than 500 bytes of room under the size limit. Read-only.
// Returns { ok, output, problem }. `run` has spawnSync's shape (tests pass their own).
export function buildCheck({ root = projectRoot, python = buildPython(root), run = spawnSync } = {}) {
  if (!python) {
    return { ok: false, output: "", problem: "no Python found to run contracts/build_split.py --check (set PYTHON, or create .venv in the project root)" };
  }
  const r = run(python, ["-W", "ignore", join("contracts", "build_split.py"), "--check"], {
    cwd: root, encoding: "utf8", timeout: 120000, env: { ...process.env, PYTHONUTF8: "1" },
  });
  const output = `${r.stdout || ""}${r.stderr || ""}`.trim();
  if (r.error) return { ok: false, output, problem: `could not run contracts/build_split.py --check: ${String(r.error.message || r.error).slice(0, 160)}` };
  if (r.status !== 0) {
    const why = output.split(/\r?\n/).map((l) => l.trim()).filter((l) => /^(stale|too big)\b/.test(l)).join("; ");
    return {
      ok: false, output,
      problem: `contracts/build_split.py --check failed${why ? ` (${why})` : ""}: the built contracts are stale or too big. Rebuild from the project root with ${BUILD_COMMAND}`,
    };
  }
  return { ok: true, output, problem: "" };
}

// web/config.js as the deploy writes it (docs/relay-design.md 1.1). The four lines of a single
// contract; CONTRACT_PROMISES for a pair; DEPLOYER (a public address) on a network with fees, so
// the Worker can refuse a relay key that is the deployer's.
export function configText({ network, gen, contract, promises = "", startId, deployer = "" }) {
  return (
    "// Public settings. Written by scripts/deploy.mjs.\n" +
    `export const NETWORK = "${network}";\n` +
    `export const GEN = "${gen}";\n` +
    (promises
      ? `export const CONTRACT = "${contract}";          // checks\n` + `export const CONTRACT_PROMISES = "${promises}"; // promises\n`
      : `export const CONTRACT = "${contract}";\n`) +
    `export const FIRST_ID = ${startId};\n` +
    (deployer ? `export const DEPLOYER = "${deployer}";\n` : "")
  );
}

// ---------------------------------------------------------------- calls (call.mjs)

const dict = (v) => (v instanceof Map ? Object.fromEntries(v) : v && typeof v === "object" ? v : {});
const num = (v) => Number(v ?? 0) || 0;

// One stats object for a pair: the check keys from the checks contract, the promise keys from the
// promises contract (each contract reports zeros for the half it does not hold). The same keys as
// one contract's stats().
export function mergeStats(checks, promises) {
  const c = dict(checks);
  const p = dict(promises);
  return {
    first_id: num(c.first_id ?? p.first_id),
    checks: num(c.checks), latest_check_id: num(c.latest_check_id), verdicts: dict(c.verdicts),
    promises: num(p.promises), latest_promise_id: num(p.latest_promise_id), promise_status: dict(p.promise_status),
  };
}

// Where a command line call goes: CALL_CONTRACT when set (experiments), else the contract that
// holds the method. Throws for a method this product does not have.
export function callTarget(config, method, env = process.env) {
  if (env.CALL_CONTRACT) return env.CALL_CONTRACT;
  const address = contractFor(config, method);
  if (!address) throw new Error("web/config.js names no contract");
  return address;
}

// The addresses stats() is read from: both contracts of a pair, else the one contract.
export function statsTargets(config, env = process.env) {
  if (env.CALL_CONTRACT) return [env.CALL_CONTRACT];
  const { checks, promises, split } = contractsOf(config);
  return split ? [checks, promises] : [checks];
}

// The argument list a write is sent with (docs/relay-design.md 1.5). On a node network
// make_promise and settle_promise always carry the maker proof argument, "" from the command line:
// the sender is then the maker. On studionet the lists stay as they are: the contract live there
// has no such parameter.
export function writeArgs(profile, method, args) {
  if (!Object.hasOwn(WRITE_METHODS, method)) throw new Error(`${method} is not a write method`);
  return profile?.studio === false && Object.hasOwn(SIGNED_METHODS, method) ? [...args, ""] : [...args];
}

// How to find the item a write made when the receipt carries no return value (node networks):
// { view, args, pick } or null, where pick(result) is the item or null. sender is the address
// that signed the write (the maker of an unsigned promise).
export function lookupAfter(method, args, sender = "") {
  const hasId = (d) => (num(dict(d).id) > 0 ? dict(d) : null);
  if (method === "check_claim") return { view: "find_claim", args: [args[0]], pick: hasId };
  if (method === "check_post") return { view: "find_post", args: [args[0]], pick: hasId };
  if (method === "make_promise") {
    const me = String(sender).toLowerCase();
    const mine = (list) => (Array.isArray(list) ? list : []).map(dict).filter((p) => String(p.maker || "").toLowerCase() === me);
    return { view: "get_promises", args: [0, 5], pick: (list) => mine(list).sort((a, b) => num(b.id) - num(a.id))[0] || null };
  }
  return null;
}

export { SIGNED_METHODS, VIEW_METHODS, WRITE_METHODS, contractFor, contractsOf };
