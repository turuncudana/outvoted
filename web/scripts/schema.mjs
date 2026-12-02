// Check a contract against a Studio network without deploying (read-only gen_getContractSchemaForCode).
//   node scripts/schema.mjs <file> [depends-hash] [--rpc https://studio-dev.genlayer.com/api]
// Prints the constructor and every method with its parameters, or FAIL with the network's reason.
// The optional depends-hash swaps the py-genlayer hash in the Depends line before checking.
// Without --rpc it asks studionet through genlayer-js. Only Studio networks have this method:
// a testnet node (Bradbury) answers "method not found". For the testnet itself use
// "deploy.mjs --network bradbury --gen <new> --preflight": it asks the node's GenVM to load each
// built file (gen_getContractSchema with the code) and simulates the deploy, without sending.
import { readFileSync } from "node:fs";
import { NETWORKS } from "../shared/networks.js";
import { sdk } from "./net.mjs";

const args = process.argv.slice(2);
const rpcAt = args.indexOf("--rpc");
const rpc = rpcAt >= 0 ? args.splice(rpcAt, 2)[1] : null;
const [file, hash] = args;
let code = readFileSync(file, "utf8");
if (hash) code = code.replace(/^# \{ "Depends".*$/m, `# { "Depends": "${hash}" }`);

async function schemaFor(source) {
  if (!rpc) {
    // The Studio SDK (net.mjs picks the package by network).
    const { createClient, chains } = await sdk(NETWORKS.studionet);
    return createClient({ chain: chains.studionet }).getContractSchemaForCode(source);
  }
  const res = await fetch(rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "gen_getContractSchemaForCode",
      params: ["0x" + Buffer.from(source, "utf8").toString("hex")],
    }),
  });
  const body = await res.json().catch(() => ({ error: { message: `HTTP ${res.status}, not JSON` } }));
  if (body.error) throw new Error(JSON.stringify(body.error));
  return body.result;
}

const params = (m) => (m?.params || []).map((p) => (Array.isArray(p) ? `${p[0]}: ${JSON.stringify(p[1])}` : JSON.stringify(p))).join(", ");
try {
  const s = await schemaFor(code);
  console.log(`OK on ${rpc || "studionet"} · header:`, JSON.stringify(code.split("\n")[0]));
  if (s.ctor) console.log(`  __init__(${params(s.ctor)})`);
  for (const [name, m] of Object.entries(s.methods || {})) {
    console.log(`  ${m.readonly ? "view " : "write"} ${name}(${params(m)}) -> ${JSON.stringify(m.ret)}`);
  }
} catch (e) {
  console.log(`FAIL on ${rpc || "studionet"}:`, String(e.message || e).slice(0, 600));
  process.exitCode = 1;
}
