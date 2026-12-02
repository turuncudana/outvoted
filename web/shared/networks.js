// The GenLayer networks this project knows, in one place. The deploy script, the command line
// helpers, the Worker and the browser app all read the network's name from web/config.js (NETWORK)
// and everything else about it from this table. No imports, so every runtime can load it.
//
// Facts checked with read-only RPC calls on 11 November 2026 (docs/testnet.md has the details):
//   studionet  chain id 61999 (0xf22f), gas price 0, no fee config, GenVM v0.2.16.
//   bradbury   chain id 4221 (0x107d), gas price 10,000,000 wei, block 0 hash as below, GenVM v0.3
//              (v0.4 since Phase 3, see below).
//              Transactions are read with gen_getTransactionReceipt [{txId}], not eth_getTransactionByHash.
//   asimov     the RPC did not answer (timeouts); GenLayer's docs no longer list it. Kept only so
//              that the name is understood and refused with a clear message.
//
// Bradbury since 24 November 2026 ("Phase 3", docs/testnet.md has the record, checked 2 December):
// GenLayer deployed new consensus contracts on the same chain (same chain id, same block 0, same
// GEN balances) and the public node follows only those. Contracts of the deployment before it are
// not found any more. Two endpoints now: the GenLayer node (gen_* methods, reads; it refuses
// eth_sendRawTransaction) and the chain RPC (eth_* only; where a signed transaction is sent).
// Contracts must name the GenVM v0.4 runner. The old hosts rpc-bradbury.genlayer.com (gone) and
// explorer-bradbury.genlayer.com (redirects to scan.bradbury.genlayer.com) are no longer used.
//
// Fields:
//   chain_id      what eth_chainId must answer.
//   rpc           the JSON-RPC endpoint the Worker, the scripts and the browser read from (gen_call,
//                 receipts, balances).
//   rpc_send      where a signed transaction is sent and its fee and gas are estimated, when that
//                 is another endpoint than rpc (Bradbury: the chain RPC). Absent: rpc does both.
//                 Use sendRpc(row). Only the scripts and the Worker's relay send; a browser never
//                 talks to it.
//   explorer      the explorer website; pages link <explorer>/tx/<id> and <explorer>/address/<address>.
//   chain_explorer  the explorer of the underlying chain, where it is another site. It still shows
//                 the address of a contract whose GenLayer deployment was retired (the GenLayer
//                 explorer no longer knows such a contract or its transactions).
//   address_manager  the address of the consensus deployment's AddressManager, where the chain id
//                 and block 0 do not identify the deployment (Bradbury). The deploy preflight asks
//                 it for "ConsensusMain" and compares with the SDK's: a mismatch means the SDK is
//                 for another phase of the testnet.
//   explorer_api  true when <rpc>/explorer/transactions exists (Studio only): queue position and the
//                 cron's search for transactions use it.
//   studio        true for a hosted Studio (Studio-shaped JSON-RPC and transactions); false for a
//                 node RPC (testnet-shaped receipts, no leader return value, no validator output).
//   fees          true when a write needs a funded sender (GEN). A browser's throwaway key has none.
//   sdk_chain     the export of genlayer-js/chains to sign with.
//   method_key    the calldata key that carries the method name: "method" on GenVM v0.2 (what
//                 genlayer-js 1.x sends), "" on GenVM v0.3 and v0.4 (what genlayer-js 2.x sends). A read
//                 sent with the wrong key fails with the VM error malformed_entry.
//   genvm         the contract header ("# v0.4.0" -> "v0.4") the network's GenVM accepts.
//   genesis_hash  hash of block 0 where the chain id alone does not identify the deployment
//                 (Bradbury reuses chain id 4221 across resets).
//   faucet        where the owner gets test GEN (never used by scripts).
export const NETWORKS = {
  studionet: {
    name: "studionet",
    label: "studionet",
    chain_id: 61999,
    rpc: "https://studio.genlayer.com/api",
    explorer: "https://explorer-studio.genlayer.com",
    explorer_api: true,
    studio: true,
    fees: false,
    testnet: false,
    sdk_chain: "studionet",
    genvm: "v0.2",
    method_key: "method",
    genesis_hash: null,
    faucet: null,
    available: true,
  },
  bradbury: {
    name: "bradbury",
    label: "Testnet Bradbury",
    chain_id: 4221,
    rpc: "https://rpc.bradbury.genlayer.com",
    rpc_send: "https://rpc.testnet-chain.genlayer.com",
    explorer: "https://scan.bradbury.genlayer.com",
    chain_explorer: "https://scan.testnet-chain.genlayer.com",
    address_manager: "0x0192C6C9482251790965B7136352B26234d81d79",
    explorer_api: false,
    studio: false,
    fees: true,
    testnet: true,
    sdk_chain: "testnetBradbury",
    genvm: "v0.4",
    method_key: "",
    genesis_hash: "0x17d89764d4f4f963158fc4c5e8f2cb670c2837740b35f37081c12860c3df97e4",
    faucet: "https://testnet-faucet.genlayer.foundation",
    available: true,
  },
  asimov: {
    name: "asimov",
    label: "Testnet Asimov",
    chain_id: 4221,
    rpc: "https://rpc-asimov.genlayer.com",
    explorer: "https://explorer-asimov.genlayer.com",
    explorer_api: false,
    studio: false,
    fees: true,
    testnet: true,
    sdk_chain: "testnetAsimov",
    genvm: "v0.3",
    method_key: "",
    genesis_hash: null,
    faucet: null,
    available: false,
  },
};

export const DEFAULT_NETWORK = "studionet";
export const NETWORK_NAMES = Object.keys(NETWORKS);

// Names people and genlayer-js use for the same networks.
const ALIASES = { testnetbradbury: "bradbury", "testnet-bradbury": "bradbury", testnetasimov: "asimov", "testnet-asimov": "asimov" };

// The canonical name ("bradbury") for a name or alias, or "" when it is not a network we know.
export function networkName(name) {
  const key = String(name || "").trim();
  if (Object.hasOwn(NETWORKS, key)) return key;
  const alias = ALIASES[key.toLowerCase()];
  return alias || "";
}

// The network's row, or null for a name we do not know.
export const networkOf = (name) => NETWORKS[networkName(name)] || null;

// Where a signed transaction goes (and where its fee and gas are estimated): the row's rpc_send,
// else its rpc.
export const sendRpc = (row) => (row && (row.rpc_send || row.rpc)) || "";

// The row for reading (RPC and explorer links): an unknown name reads like studionet, as it did
// before the table existed, but has no chain id, so the site refuses to write to it.
export function networkOrDefault(name) {
  const known = networkOf(name);
  if (known) return known;
  return { ...NETWORKS[DEFAULT_NETWORK], name: String(name || ""), label: String(name || ""), chain_id: null };
}

// A test deployment on a new network must not reuse ids an earlier generation handed out: a
// promise's verification code names only the id and a few characters of the maker, so a code
// posted for an old promise could be replayed on a new contract with the same id (audit C-04).
// Deploys to a testnet therefore start at or above this id.
export const TESTNET_MIN_START_ID = 100001;
