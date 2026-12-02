// The only Worker module that holds the relay key and the only one that loads genlayer-js-v2
// (genlayer-js 2.2.0, the SDK that can write to a network with fees). relay.js loads it with
// import() on first use and hands it the key; nothing else ever sees the key or the account.
//
// Where it sends. On Testnet Bradbury the GenLayer node (the table's rpc, where everything is
// read) refuses eth_sendRawTransaction, so the SDK client talks to the network's send RPC
// (rpc_send in web/shared/networks.js, the chain RPC): nonce, fee policy, gas estimate, the signed
// transaction and its EVM receipt are all eth_* calls there. The SDK's client carries the
// addresses of the consensus contracts it writes to; GenLayer redeploys those, so the SDK version
// is pinned (web/package.json) and the deploy preflight checks it against the network.
//
// What it can do is fixed here: read the relay's balance, and call one of the five Outvoted write
// methods with a value of zero. There is no export that signs a message, a raw transaction, a
// transfer or a deploy, and the account object never leaves this module.
//
// openRelay({ key, network, rpcUrl, sendUrl, units }) -> {
//   address,                                  // checksummed, derived from the key
//   balance(): Promise<bigint>,               // eth_getBalance(address, "latest"), wei
//   send({ contract, method, args }): Promise<{ hash, fee_wei }>
// }
// Errors: RelaySendError with kind "funds" | "nonce" | "rejected" | "network" and a short message.
// `before` is true when the error came before anything could have been broadcast (the fee
// estimate, or the SDK's own refusal to send a transaction whose gas estimate reverts). A
// "network" error without it leaves open whether the transaction went out.

import { NETWORKS, networkName, sendRpc } from "../shared/networks.js";
import { WRITE_METHODS } from "../shared/relay.js";

export class RelaySendError extends Error {
  constructor(kind, message, before = false) {
    super(message);
    this.name = "RelaySendError";
    this.kind = kind;
    this.before = before === true;
  }
}

const KEY_RE = /^0x[0-9a-f]{64}$/i;
const ADDRESS_RE = /^0x[0-9a-f]{40}$/i;
const HASH_RE = /^0x[0-9a-f]{64}$/i;

// Never repeat long hex (a key is 64 hex characters, a signed transaction far more) in an error.
const short = (e) => String(e?.shortMessage || e?.message || e || "error").replace(/(0x)?[0-9a-f]{48,}/gi, "[hex]").slice(0, 200);

// What went wrong, from the words of an SDK, viem or RPC error.
export function sendErrorKind(e) {
  const text = `${e?.name || ""} ${e?.shortMessage || ""} ${e?.message || ""} ${e?.details || ""}`.toLowerCase();
  if (/insufficient (funds|balance)|exceeds (the )?balance|not enough (funds|balance)/.test(text)) return "funds";
  if (/nonce/.test(text) || /replacement transaction underpriced|already known/.test(text)) return "nonce";
  if (/fetch failed|timed? ?out|timeout|network|econn|socket|http request failed/.test(text)) return "network";
  return "rejected";
}

async function loadSdk() {
  const [main, chains] = await Promise.all([import("genlayer-js-v2"), import("genlayer-js-v2/chains")]);
  return { createClient: main.createClient, createAccount: main.createAccount, chains };
}

const toUnits = (x) => (x !== undefined && x !== null && /^\d+$/.test(String(x).trim()) ? BigInt(String(x).trim()) : null);

// genlayer-js 2.1 and later estimate the gas first and throw "<operation> would revert: <reason>"
// instead of broadcasting a transaction the consensus contract would refuse (a fee deposit below
// the network's floor, too few validators...). Nothing was signed then. Its other refusal before
// signing: "fees are required on this chain".
const refusedBeforeSigning = (e) => /would revert|fees are required on this chain/i.test(String(e?.message || ""));

// sdk and fetchFn are for tests only (an SDK double and a fake RPC).
// rpcUrl: the endpoint the Worker reads from, when it is not the table's (local testing only);
// such an override then takes the sends as well. sendUrl names the send endpoint outright.
export async function openRelay({ key, network, rpcUrl, sendUrl, units = {}, sdk = null, fetchFn = null } = {}) {
  if (!KEY_RE.test(String(key || ""))) throw new RelaySendError("rejected", "the relay key is not a private key");
  const profile = NETWORKS[networkName(network)];
  if (!profile || !profile.fees) throw new RelaySendError("rejected", "this network needs no relay");
  const lib = sdk || (await loadSdk());
  const chain = lib.chains[profile.sdk_chain];
  if (!chain) throw new RelaySendError("rejected", `the SDK has no chain for ${profile.name}`);
  const endpoint = sendUrl || (rpcUrl && rpcUrl !== profile.rpc ? rpcUrl : sendRpc(profile));
  const account = lib.createAccount(key);
  const client = lib.createClient({ chain, endpoint, account });
  const address = account.address;
  const doFetch = fetchFn || ((...a) => fetch(...a));

  const want = {};
  if (toUnits(units.leader) !== null) want.leaderTimeunitsAllocation = toUnits(units.leader);
  if (toUnits(units.validator) !== null) want.validatorTimeunitsAllocation = toUnits(units.validator);

  async function balance() {
    let json;
    try {
      const res = await doFetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [address, "latest"] }),
        signal: AbortSignal.timeout(12000),
      });
      json = await res.json();
    } catch (e) {
      throw new RelaySendError("network", `balance read failed: ${short(e)}`);
    }
    if (!json || typeof json.result !== "string" || !/^0x[0-9a-f]+$/i.test(json.result)) {
      throw new RelaySendError("network", "balance read failed: no result");
    }
    return BigInt(json.result);
  }

  async function send({ contract, method, args } = {}) {
    if (typeof method !== "string" || !Object.hasOwn(WRITE_METHODS, method)) {
      throw new RelaySendError("rejected", "the relay does not send this method");
    }
    if (!ADDRESS_RE.test(String(contract || "")) || !Array.isArray(args)) {
      throw new RelaySendError("rejected", "the relay needs a contract address and a list of arguments");
    }
    let fees;
    try {
      fees = await client.estimateTransactionFees(want);
    } catch (e) {
      // Nothing was signed yet.
      throw new RelaySendError(sendErrorKind(e), short(e), true);
    }
    try {
      const hash = await client.writeContract({
        address: contract, functionName: method, args, value: 0n,
        fees: { distribution: fees.distribution, feeValue: fees.feeValue },
      });
      if (!HASH_RE.test(String(hash || ""))) throw new RelaySendError("rejected", "the network returned no transaction id");
      return { hash: String(hash).toLowerCase(), fee_wei: BigInt(fees.feeValue).toString() };
    } catch (e) {
      if (e instanceof RelaySendError) throw e;
      throw new RelaySendError(sendErrorKind(e), short(e), refusedBeforeSigning(e));
    }
  }

  return Object.freeze({ address, balance, send });
}
