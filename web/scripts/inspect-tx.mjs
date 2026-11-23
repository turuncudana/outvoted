// Dump the structure of a transaction (keys, consensus data, validator votes):
//   node scripts/inspect-tx.mjs <hash> [--network NAME]
// The network defaults to the one in web/config.js (web/shared/networks.js lists them).
import { sdkClient, takeNetwork } from "./net.mjs";
const { profile, rest } = takeNetwork(process.argv.slice(2));
const client = await sdkClient(profile);
const tx = await client.getTransaction({ hash: rest[0] });
const trim = (v, d = 0) => {
  if (v === null || typeof v !== "object") return typeof v === "string" && v.length > 160 ? v.slice(0, 160) + "…" : typeof v === "bigint" ? v.toString() : v;
  if (d > 5) return "[deep]";
  if (Array.isArray(v)) return v.slice(0, 6).map((x) => trim(x, d + 1));
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, trim(x, d + 1)]));
};
console.log(JSON.stringify(trim(tx), null, 1));
