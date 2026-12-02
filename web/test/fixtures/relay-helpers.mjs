// Shared helpers for the relay tests (test/relay-*.test.mjs): a pair of contracts on a fake
// Bradbury node, a relay double with the shape of worker/relay-send.js, and maker proofs signed
// with viem. Nothing here talks to a network. Not a test file.

import { privateKeyToAccount } from "viem/accounts";
import { decodeCalldata, encodeCalldata, fromHex, genCallData, rlpFirstItem, toHex } from "../../worker/chain.js";
import { handle } from "../../worker/api.js";
import { encodeProof, proofMessage } from "../../shared/relay.js";
import { fixture, makeCtx, world } from "../worker-shim.test.mjs";

// The key of the design's test vectors (docs/relay-design.md 1.4): a visitor's browser key.
export const MAKER_KEY = "0x" + "11".repeat(32);
export const MAKER = "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A";
export const OTHER_KEY = "0x" + "22".repeat(32);
// Throwaway keys for the relay and the deployer (no funds, never used on a network).
export const RELAY_KEY = "0x" + "33".repeat(32);
export const RELAY_ADDRESS = privateKeyToAccount(RELAY_KEY).address;
export const DEPLOYER_KEY = "0x" + "44".repeat(32);
export const DEPLOYER = privateKeyToAccount(DEPLOYER_KEY).address;

export const CHECKS = "0x51F09F54aCc40Be4776Eeb2c93b5001757459ad2";
export const PROMISES = "0x8DA927F27DB06371C078b4ABa32DCB33cA3e437a";
export const FIRST = 100001;
export const PAIR_CONFIG = { NETWORK: "bradbury", GEN: "b1", CONTRACT: CHECKS, CONTRACT_PROMISES: PROMISES, FIRST_ID: FIRST, DEPLOYER };
export const GEN_PER = 10n ** 18n;
// A deadline the contract and the Worker accept: about ten months from now.
export const DEADLINE = new Date(Date.now() + 300 * 86400e3).toISOString().slice(0, 10);

export const receipt = () => structuredClone(fixture("bradbury-receipt"));
// The recorded receipt's "Created" time (seconds): 2026-11-11T14:58:54Z.
export const RECEIPT_AT = Date.parse("2026-11-11T14:58:54.000Z");
export const hashOf = (n) => "0x" + Number(n).toString(16).padStart(2, "0").repeat(32).slice(0, 64);

// A receipt of one of our contracts for a method call, built from the recorded Bradbury receipt.
export function ourReceipt(to, method, args, patch = {}) {
  const r = receipt();
  r.id = hashOf(0xab);
  r.recipient = to;
  r.sender = RELAY_ADDRESS.toLowerCase();
  r.txCallData = genCallData(method, args, "").slice(2);
  return Object.assign(r, patch);
}

export const checkDict = (id, extra = {}) => ({
  id, post_url: "", claim: "The Great Wall of China is visible from the Moon with the naked eye", verdict: "FALSE",
  summary: "False: it cannot be seen from the Moon.", reasoning: "Space agencies say so.", sources: [],
  requested_by: RELAY_ADDRESS, created_at: new Date(RECEIPT_AT + 1000).toISOString(), ...extra,
});
export const promiseDict = (id, extra = {}) => ({
  id, maker: MAKER, handle: "", handle_verified: false, text: "I will publish the source code under an open licence",
  proof_url: "https://example.org/proof", deadline: DEADLINE, status: "OPEN", reasoning: "", evidence_urls: [],
  created_at: new Date(RECEIPT_AT + 1000).toISOString(), settled_at: "", last_try_at: "", ...extra,
});

// The state of one contract: { checks: {id: dict}, promises: {id: dict}, claims: {text: id},
// posts: {url: id}, down: true to make every read fail }.
export const contractState = (s = {}) => ({ checks: {}, promises: {}, claims: {}, posts: {}, down: false, ...s });

function view(state, method, args) {
  const ids = (map) => Object.keys(map).map(Number);
  const page = (map, start, limit) => {
    const last = Math.max(0, ...ids(map));
    let i = start <= 0 ? last : Math.min(start, last);
    const out = [];
    for (let n = Math.min(Math.max(limit, 1), 50); n > 0 && i >= FIRST; n--, i--) if (map[i]) out.push(map[i]);
    return out;
  };
  const count = (map) => ids(map).length;
  const tally = (map, key, labels) => Object.fromEntries(labels.map((l) => [l, Object.values(map).filter((d) => d[key] === l).length]));
  switch (method) {
    case "stats":
      return {
        first_id: FIRST, checks: count(state.checks), promises: count(state.promises),
        latest_check_id: Math.max(0, ...ids(state.checks)), latest_promise_id: Math.max(0, ...ids(state.promises)),
        verdicts: tally(state.checks, "verdict", ["TRUE", "FALSE", "MISLEADING", "UNVERIFIABLE"]),
        promise_status: tally(state.promises, "status", ["OPEN", "KEPT", "BROKEN", "UNCLEAR"]),
      };
    case "get_check": return state.checks[args[0]] ?? { error: "no_such_check: There is no check with that id." };
    case "get_promise": return state.promises[args[0]] ?? { error: "no_such_promise: There is no promise with that id." };
    case "get_checks": return page(state.checks, args[0], args[1]);
    case "get_promises": return page(state.promises, args[0], args[1]);
    case "find_claim": return state.checks[state.claims[args[0]]] ?? {};
    case "find_post": return state.checks[state.posts[args[0]]] ?? {};
    default: return { error: `unknown method ${method}` };
  }
}

// A node RPC with Bradbury's method names and shapes: receipts by id, and gen_call views of the
// given contracts (matched by exact address, the method name under the "" key).
export function fakeNode({ receipts = [], contracts = {} } = {}) {
  const byId = new Map(receipts.map((r) => [r.id.toLowerCase(), r]));
  const calls = [];
  const reads = [];
  const answer = (method, params) => {
    const txId = params?.[0]?.txId;
    if (method === "gen_getTransactionStatus") {
      const r = byId.get(String(txId).toLowerCase());
      return { result: r ? { status: r.statusName, statusCode: r.status } : { status: "Uninitialized", statusCode: 0 } };
    }
    if (method === "gen_getTransactionReceipt") {
      const r = byId.get(String(txId).toLowerCase());
      return { result: r || { ...receipt(), id: "0x" + "00".repeat(32), status: 0, statusName: "Uninitialized", txCallData: "" } };
    }
    if (method === "gen_call") {
      const p = params[0];
      const call = decodeCalldata(rlpFirstItem(fromHex(p.data)));
      const fn = call[""];
      reads.push({ to: p.to, method: fn, args: call.args || [] });
      const state = contracts[p.to];
      // The node's words for an address it knows no contract at (recorded on Bradbury, 2 December 2026).
      if (!state) return { error: { code: -32001, message: `contract not found at address ${p.to}`, data: "" } };
      if (state.down) return { error: { code: -32000, message: "node is busy" } };
      const out = view(state, fn, call.args || []);
      if (out && !Array.isArray(out) && out.error) {
        const bytes = Array.from(Buffer.from(out.error, "utf8"), (c) => "0x" + c.toString(16)).join(", ");
        return { error: { code: -32000, message: `execution failed: &genvm.VMResult{Kind:0x1, ReturnData:[]uint8{${bytes}}}` } };
      }
      return { result: { data: toHex(encodeCalldata(out)), status: { code: 0, message: "success" } } };
    }
    return { error: { code: -32601, message: `method not found: ${method}` } };
  };
  const fetchFn = async (url, init) => {
    if (!init?.body) {
      calls.push(`GET ${url}`);
      return new Response("404 page not found", { status: 404 });
    }
    const body = JSON.parse(init.body);
    calls.push(body.method);
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: body.id, ...answer(body.method, body.params) }), { headers: { "content-type": "application/json" } });
  };
  return { fetch: fetchFn, calls, reads, byId, contracts };
}

// A relay with the shape worker/relay-send.js returns. `send` may be replaced per test; by default
// each send answers a new transaction id and a deposit of 0.1 GEN.
export function stubRelay({ address = RELAY_ADDRESS, balance = 49n * GEN_PER } = {}) {
  const relay = {
    address, wei: balance, opened: [], sends: [], balanceReads: 0, n: 0,
    async balance() {
      relay.balanceReads++;
      if (relay.wei === null) throw Object.assign(new Error("balance read failed"), { kind: "network" });
      return relay.wei;
    },
    async send(call) {
      relay.sends.push(structuredClone(call));
      return relay.onSend ? relay.onSend(call) : { hash: hashOf(++relay.n), fee_wei: "100000000000000000" };
    },
  };
  relay.open = async (options) => {
    relay.opened.push(options);
    return { address: relay.address, balance: relay.balance, send: relay.send };
  };
  return relay;
}

// A whole Worker world on Bradbury with a pair of contracts and a relay double.
export function relayWorld({ config = PAIR_CONFIG, env = {}, receipts = [], contracts, relay = stubRelay(), timing = { pollMs: 2 } } = {}) {
  const w = world({ env: { RPC_URL: "", ALLOW_DEV_OVERRIDES: "false", RELAY_KEY, ...env } });
  const node = fakeNode({ receipts, contracts: contracts || { [CHECKS]: contractState(), [PROMISES]: contractState() } });
  w.deps.config = config;
  w.deps.fetch = node.fetch;
  w.deps.openRelay = relay.open;
  w.deps.relayTiming = timing;
  return { ...w, node, relay };
}

// One request through handle(). ip and ua make the visitor.
export async function call(w, path, { method = "GET", body, headers = {}, ip = "198.51.100.7", ua = "Mozilla/5.0 test" } = {}) {
  const ctx = makeCtx();
  const req = new Request(`https://worker.test${path}`, {
    method,
    headers: { "user-agent": ua, "cf-connecting-ip": ip, ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const res = await handle(req, w.env, ctx, w.deps);
  await ctx.flush();
  return res;
}
export async function post(w, body, opts = {}) {
  const res = await call(w, "/api/relay", { method: "POST", body, ...opts });
  return { res, status: res.status, body: await res.json() };
}

// A maker proof for a request, signed like the browser does (personal_sign over proofMessage).
export async function signProof(method, args, { key = MAKER_KEY, at = Date.now(), chainId = 4221, contract = PROMISES } = {}) {
  const account = privateKeyToAccount(key);
  const message = await proofMessage({ chainId, contract, method, args, at });
  return encodeProof({ maker: account.address, at, signature: await account.signMessage({ message }) });
}

export const CLAIM_ARGS = ["The Great Wall of China is visible from the Moon with the naked eye", [], false];
export const POST_ARGS = ["https://x.com/jack/status/20", ["https://example.org/a"], true];
export const PROMISE_ARGS = ["jack", "I will publish the source code under an open licence", "https://example.org/proof", DEADLINE];
// A request body that passes every check (a claim; each call may vary the text to avoid duplicates).
export const claimBody = (n = "") => ({ method: "check_claim", args: [`${CLAIM_ARGS[0]}${n === "" ? "" : ` ${n}`}`, [], false] });
