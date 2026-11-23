// The only module that imports genlayer-js. It is loaded with import() (see src/chain.js), so
// esbuild puts it and the SDK in their own chunk and pages that only read never download it.
//
// Visitors sign with a throwaway key kept in localStorage ("verdict.key"). That works where writes
// are free (studionet): nobody needs a wallet or funds. On a network that charges fees (Testnet
// Bradbury) such a key holds nothing, so this module never sends there: the Worker's relay does
// (src/relay.js), and the key only signs maker proofs (signProof), which cost nothing. The same
// key is the maker on both networks. It never leaves the browser and is never shown.
//
// Only "genlayer-js" (1.1.8) is imported here. The 2.x SDK ("genlayer-js-v2") is for the Worker
// and the scripts and must never reach the browser bundle.

import { createClient, createAccount, generatePrivateKey } from "genlayer-js";
import { studionet, testnetAsimov, testnetBradbury } from "genlayer-js/chains";
import { NETWORK } from "../config.js";
import { networkOrDefault } from "../shared/networks.js";

// genlayer-js chain objects by the sdk_chain name in web/shared/networks.js.
const SDK_CHAINS = { studionet, testnetAsimov, testnetBradbury };

// The chain to sign and read with: the network /api/config names, else the build's own.
export function sdkChain(config) {
  const chain = SDK_CHAINS[networkOrDefault(config?.network || NETWORK).sdk_chain];
  if (!chain) throw new Error(`No genlayer-js chain for network ${config?.network}`);
  return chain;
}

// Internal names from the product's old working name, kept so visitors keep the key (and with it
// their promises) their browser already holds. They are never shown (see src/store.js).
const KEY = "verdict.key";
const ADDR = "verdict.addr";

function browserKey() {
  try {
    let k = localStorage.getItem(KEY);
    if (!k) {
      k = generatePrivateKey();
      localStorage.setItem(KEY, k);
    }
    return k;
  } catch {
    return generatePrivateKey();
  }
}

let account = null;
function getAccount() {
  if (!account) {
    account = createAccount(browserKey());
    try {
      localStorage.setItem(ADDR, String(account.address).toLowerCase());
    } catch {
      /* storage unavailable */
    }
  }
  return account;
}

export const address = () => getAccount().address;

// The browser key's personal_sign (EIP-191) signature of a maker proof text (docs/relay-design.md
// 1.3). Signing sends nothing and needs no funds.
export const signProof = (message) => getAccount().signMessage({ message });

const plain = (v) =>
  JSON.parse(JSON.stringify(v, (k, x) => (typeof x === "bigint" ? Number(x) : x instanceof Map ? Object.fromEntries(x) : x)));

let writer = null;
let reader = null;

const options = (config) => (config?.rpc ? { chain: sdkChain(config), endpoint: config.rpc } : { chain: sdkChain(config) });

export async function send(config, fn, args) {
  if (!config?.contract) throw new Error("No contract address configured");
  writer ||= createClient({ ...options(config), account: getAccount() });
  const hash = await writer.writeContract({ address: config.contract, functionName: fn, args, value: 0n });
  return String(hash);
}

export async function readItem(config, kind, id) {
  reader ||= createClient(options(config));
  const fn = kind === "p" ? "get_promise" : "get_check";
  return plain(await reader.readContract({ address: config.contract, functionName: fn, args: [Number(id)] }));
}
