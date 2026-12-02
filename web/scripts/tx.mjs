// Inspect a transaction: node scripts/tx.mjs <hash> [--network NAME]
// The network defaults to the one in web/config.js (web/shared/networks.js lists them).
//   node scripts/tx.mjs --evm <EVM hash> [--network NAME]: the same, for a transaction known only by
//   the hash of the EVM transaction that carried it to the chain (the chain explorer shows that
//   one; scripts/deploy.mjs prints it as "Broadcast: EVM transaction 0x..."). Read-only.
import { evmOutcome, sdkClient, takeNetwork } from "./net.mjs";
const { profile, rest } = takeNetwork(process.argv.slice(2));
let hash = rest[0];
if (hash === "--evm") {
  const seen = await evmOutcome(profile, rest[1]);
  if (seen.state === "pending") console.log("The chain has no receipt for this EVM transaction (not mined yet, or never broadcast).");
  else if (seen.state === "reverted") console.log("Mined and reverted: nothing was created.");
  else if (!seen.txId) console.log("Mined, but the consensus contract started no GenLayer transaction for it.");
  if (!seen.txId) process.exit(1);
  console.log("GenLayer transaction:", seen.txId);
  hash = seen.txId;
}
const client = await sdkClient(profile);
const tx = await client.getTransaction({ hash });
const pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o[k]]));
console.log(pick(tx, ["status_name", "result_name", "recipient", "sender", "txExecutionResultName", "statusName"]));
const lr = tx.consensus_data?.leader_receipt;
const r = Array.isArray(lr) ? lr[0] : lr;
if (r) console.log("leader:", pick(r, ["execution_result", "error", "result"]), String(r.genvm_result ? JSON.stringify(r.genvm_result) : "").slice(0, 800));
