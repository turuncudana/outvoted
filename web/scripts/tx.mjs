// Inspect a transaction: node scripts/tx.mjs <hash> [--network NAME]
// The network defaults to the one in web/config.js (web/shared/networks.js lists them).
import { sdkClient, takeNetwork } from "./net.mjs";
const { profile, rest } = takeNetwork(process.argv.slice(2));
const client = await sdkClient(profile);
const tx = await client.getTransaction({ hash: rest[0] });
const pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o[k]]));
console.log(pick(tx, ["status_name", "result_name", "recipient", "sender", "txExecutionResultName", "statusName"]));
const lr = tx.consensus_data?.leader_receipt;
const r = Array.isArray(lr) ? lr[0] : lr;
if (r) console.log("leader:", pick(r, ["execution_result", "error", "result"]), String(r.genvm_result ? JSON.stringify(r.genvm_result) : "").slice(0, 800));
