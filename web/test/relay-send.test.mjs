// web/worker/relay-send.js with an SDK double: the only module that holds the relay key can read
// a balance and call one of the five write methods with a value of zero, and nothing else. Also
// the wiring: who imports the SDK and who reads the key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { inspect } from "node:util";
import { RelaySendError, openRelay, sendErrorKind } from "../worker/relay-send.js";
import { CHECKS, CLAIM_ARGS, PROMISES, PROMISE_ARGS, RELAY_ADDRESS, RELAY_KEY, hashOf } from "./fixtures/relay-helpers.mjs";

// The parts of genlayer-js 2.x the relay uses, recorded.
function fakeSdk({ write, estimate } = {}) {
  const sdk = { made: [], estimates: [], writes: [] };
  sdk.chains = { testnetBradbury: { id: 4221, name: "bradbury double" }, studionet: { id: 61999 } };
  sdk.createAccount = (key) => {
    sdk.key = key;
    return { address: RELAY_ADDRESS, signMessage: () => "never called", signTransaction: () => "never called" };
  };
  sdk.createClient = (options) => {
    sdk.made.push(options);
    return {
      async estimateTransactionFees(want) {
        sdk.estimates.push(want);
        return estimate ? estimate(want) : { distribution: { leader: 1n, validators: 2n }, feeValue: 100000000000000000n, extra: "ignored" };
      },
      async writeContract(call) {
        sdk.writes.push(call);
        return write ? write(call) : hashOf(0xc1).toUpperCase().replace("0X", "0x");
      },
      deployContract: () => assert.fail("the relay never deploys"),
      sendTransaction: () => assert.fail("the relay never sends a raw transaction"),
    };
  };
  return sdk;
}
const balanceFetch = (result, seen = []) => async (url, init) => {
  seen.push([url, JSON.parse(init.body)]);
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, ...(typeof result === "string" ? { result } : result) }));
};

test("openRelay: the address comes from the key, the client is built for the network's chain and RPC, and only three things come out", async () => {
  const sdk = fakeSdk();
  const relay = await openRelay({ key: RELAY_KEY, network: "bradbury", rpcUrl: "https://rpc.test", sdk });
  assert.equal(relay.address, RELAY_ADDRESS);
  assert.deepEqual(Object.keys(relay).sort(), ["address", "balance", "send"]);
  assert.ok(Object.isFrozen(relay));
  assert.equal(sdk.key, RELAY_KEY);
  assert.equal(sdk.made[0].chain, sdk.chains.testnetBradbury);
  assert.equal(sdk.made[0].endpoint, "https://rpc.test");
  // Without rpcUrl: the network table's send RPC. On Bradbury that is the chain RPC, not the
  // GenLayer node the Worker reads from (the node refuses eth_sendRawTransaction).
  const plain = fakeSdk();
  await openRelay({ key: RELAY_KEY, network: "bradbury", sdk: plain });
  assert.equal(plain.made[0].endpoint, "https://rpc.testnet-chain.genlayer.com");
  // The Worker hands on the endpoint it reads from; when that is the table's own, sends still go
  // to the send RPC. Only a real override (local testing) takes the sends too.
  const read = fakeSdk();
  await openRelay({ key: RELAY_KEY, network: "bradbury", rpcUrl: "https://rpc.bradbury.genlayer.com", sdk: read });
  assert.equal(read.made[0].endpoint, "https://rpc.testnet-chain.genlayer.com");
  const named = fakeSdk();
  await openRelay({ key: RELAY_KEY, network: "bradbury", rpcUrl: "https://rpc.test", sendUrl: "https://send.test", sdk: named });
  assert.equal(named.made[0].endpoint, "https://send.test");
  // The balance is read where the transaction will be paid from.
  const asked = [];
  const paid = await openRelay({ key: RELAY_KEY, network: "bradbury", sdk: fakeSdk(), fetchFn: balanceFetch("0x10", asked) });
  assert.equal(await paid.balance(), 16n);
  assert.equal(asked[0][0], "https://rpc.testnet-chain.genlayer.com");
  // The key and the account cannot be reached from what is returned.
  const seen = `${inspect(relay, { depth: 5, showHidden: true })} ${JSON.stringify(relay)} ${relay.send} ${relay.balance}`;
  assert.ok(!seen.includes(RELAY_KEY.slice(2)));
  assert.equal(relay.account, undefined);
  assert.equal(relay.client, undefined);
});

test("openRelay refuses a string that is not a key, a network without fees and an unknown network, before any SDK call", async () => {
  for (const key of [undefined, "", "0x12", RELAY_KEY.slice(2), `${RELAY_KEY}00`]) {
    const sdk = fakeSdk();
    await assert.rejects(openRelay({ key, network: "bradbury", sdk }), (e) => e instanceof RelaySendError && e.kind === "rejected");
    assert.equal(sdk.key, undefined);
  }
  for (const network of ["studionet", "mars", "", undefined]) {
    const sdk = fakeSdk();
    await assert.rejects(openRelay({ key: RELAY_KEY, network, sdk }), (e) => e instanceof RelaySendError && e.kind === "rejected", String(network));
    assert.equal(sdk.made.length, 0);
  }
});

test("send: one of the five methods, value 0, the estimated fee deposit attached; the id comes back lowercase with the deposit in wei", async () => {
  const sdk = fakeSdk();
  const relay = await openRelay({ key: RELAY_KEY, network: "bradbury", sdk });
  const out = await relay.send({ contract: CHECKS, method: "check_claim", args: CLAIM_ARGS });
  assert.deepEqual(out, { hash: hashOf(0xc1), fee_wei: "100000000000000000" });
  assert.deepEqual(sdk.estimates, [{}]);
  assert.deepEqual(sdk.writes, [{
    address: CHECKS, functionName: "check_claim", args: CLAIM_ARGS, value: 0n,
    fees: { distribution: { leader: 1n, validators: 2n }, feeValue: 100000000000000000n },
  }]);
  for (const method of ["check_post", "make_promise", "verify_handle", "settle_promise"]) {
    await relay.send({ contract: PROMISES, method, args: [...PROMISE_ARGS, ""] });
    assert.equal(sdk.writes.at(-1).functionName, method);
    assert.equal(sdk.writes.at(-1).value, 0n);
  }
  // A value, a gas setting or any other field in the call is not passed on.
  await relay.send({ contract: CHECKS, method: "check_claim", args: CLAIM_ARGS, value: 5n * 10n ** 18n, gas: 1n, leaderOnly: true, account: "0xabc" });
  assert.deepEqual(Object.keys(sdk.writes.at(-1)).sort(), ["address", "args", "fees", "functionName", "value"]);
  assert.equal(sdk.writes.at(-1).value, 0n);
});

test("send: the fee budget overrides (RELAY_LEADER_UNITS, RELAY_VALIDATOR_UNITS) reach the estimate as the scripts' CALL_*_UNITS do", async () => {
  const sdk = fakeSdk();
  const relay = await openRelay({ key: RELAY_KEY, network: "bradbury", units: { leader: "150", validator: " 300 " }, sdk });
  await relay.send({ contract: CHECKS, method: "check_claim", args: CLAIM_ARGS });
  assert.deepEqual(sdk.estimates, [{ leaderTimeunitsAllocation: 150n, validatorTimeunitsAllocation: 300n }]);
  const junk = fakeSdk();
  const other = await openRelay({ key: RELAY_KEY, network: "bradbury", units: { leader: "lots", validator: undefined }, sdk: junk });
  await other.send({ contract: CHECKS, method: "check_claim", args: CLAIM_ARGS });
  assert.deepEqual(junk.estimates, [{}]);
});

test("send refuses anything that is not one of the five write methods on a contract address, and the SDK is not touched", async () => {
  const sdk = fakeSdk();
  const relay = await openRelay({ key: RELAY_KEY, network: "bradbury", sdk });
  const refused = [
    { contract: CHECKS, method: "transfer", args: [] },
    { contract: CHECKS, method: "get_check", args: [1] },
    { contract: CHECKS, method: "__proto__", args: [] },
    { contract: CHECKS, method: "constructor", args: [] },
    { contract: CHECKS, method: undefined, args: [] },
    { contract: CHECKS, method: ["check_claim"], args: [] },
    { contract: "", method: "check_claim", args: CLAIM_ARGS },
    { contract: "0x1234", method: "check_claim", args: CLAIM_ARGS },
    { contract: CHECKS, method: "check_claim", args: "not a list" },
    { method: "check_claim", args: CLAIM_ARGS },
    undefined,
  ];
  for (const call of refused) {
    await assert.rejects(relay.send(call), (e) => e instanceof RelaySendError && e.kind === "rejected", JSON.stringify(call));
  }
  assert.equal(sdk.estimates.length, 0);
  assert.equal(sdk.writes.length, 0);
});

test("send errors carry a kind and a short text without long hex", async () => {
  const raw = `0x${"f8".repeat(150)}`;
  const kinds = [
    ["insufficient funds for gas * price + value", "funds"],
    ["Nonce provided for the transaction is lower than the current nonce", "nonce"],
    ["replacement transaction underpriced", "nonce"],
    ["fetch failed", "network"],
    ["The request took too long to respond. timeout", "network"],
    ["HTTP request failed.", "network"],
    ["execution reverted: FeeValueMustBeNonZero", "rejected"],
    ["something nobody expected", "rejected"],
  ];
  for (const [message, kind] of kinds) {
    assert.equal(sendErrorKind(new Error(message)), kind, message);
    const sdk = fakeSdk({
      write: () => {
        throw new Error(`${message} (raw transaction ${raw}, key ${RELAY_KEY})`);
      },
    });
    const relay = await openRelay({ key: RELAY_KEY, network: "bradbury", sdk });
    await assert.rejects(relay.send({ contract: CHECKS, method: "check_claim", args: CLAIM_ARGS }), (e) => {
      assert.ok(e instanceof RelaySendError);
      assert.equal(e.kind, kind, message);
      assert.ok(e.message.length <= 200 && !e.message.includes("f8f8f8") && !e.message.includes(RELAY_KEY.slice(2)), e.message);
      return true;
    });
  }
  // viem puts the short text in shortMessage; an estimate that fails is classified the same way.
  assert.equal(sendErrorKind({ name: "InsufficientFundsError", shortMessage: "The total cost exceeds the balance of the account." }), "funds");
  const noFees = fakeSdk({
    estimate: () => {
      throw new Error("fetch failed");
    },
  });
  const relay = await openRelay({ key: RELAY_KEY, network: "bradbury", sdk: noFees });
  await assert.rejects(relay.send({ contract: CHECKS, method: "check_claim", args: CLAIM_ARGS }), (e) => e.kind === "network");
  assert.equal(noFees.writes.length, 0, "no deposit, no write");
  // An answer that is not a transaction id.
  const odd = await openRelay({ key: RELAY_KEY, network: "bradbury", sdk: fakeSdk({ write: () => "0x12" }) });
  await assert.rejects(odd.send({ contract: CHECKS, method: "check_claim", args: CLAIM_ARGS }), (e) => e.kind === "rejected");
});

test("balance: eth_getBalance of the relay's own address at the configured RPC, as wei", async () => {
  const seen = [];
  const relay = await openRelay({ key: RELAY_KEY, network: "bradbury", rpcUrl: "https://rpc.test", sdk: fakeSdk(), fetchFn: balanceFetch("0x2a5a058fc295ed000000", seen) });
  assert.equal(await relay.balance(), 200000000000000000000000n);
  assert.equal(seen[0][0], "https://rpc.test");
  assert.equal(seen[0][1].method, "eth_getBalance");
  assert.deepEqual(seen[0][1].params, [RELAY_ADDRESS, "latest"]);
  const zero = await openRelay({ key: RELAY_KEY, network: "bradbury", sdk: fakeSdk(), fetchFn: balanceFetch("0x0") });
  assert.equal(await zero.balance(), 0n);
  for (const bad of [{ error: { code: -32000, message: "busy" } }, { result: null }, { result: "12" }]) {
    const r = await openRelay({ key: RELAY_KEY, network: "bradbury", sdk: fakeSdk(), fetchFn: balanceFetch(bad) });
    await assert.rejects(r.balance(), (e) => e instanceof RelaySendError && e.kind === "network");
  }
  const down = await openRelay({
    key: RELAY_KEY, network: "bradbury", sdk: fakeSdk(),
    fetchFn: async () => {
      throw new TypeError("fetch failed");
    },
  });
  await assert.rejects(down.balance(), (e) => e.kind === "network");
});

// ------------------------------------------------------------------ wiring

const workerDir = new URL("../worker/", import.meta.url);
const sources = Object.fromEntries(readdirSync(workerDir).filter((f) => f.endsWith(".js")).map((f) => [f, readFileSync(new URL(f, workerDir), "utf8")]));
// Code without its comments (good enough for these files: no "//" inside the strings looked for).
const code = (text) => text.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");

test("only relay-send.js imports the SDK that can write to a fee network, and only on first use", () => {
  for (const [file, text] of Object.entries(sources)) {
    const uses = /genlayer-js-v2/.test(code(text));
    assert.equal(uses, file === "relay-send.js", file);
    assert.ok(!/from\s+["']genlayer-js(-v2)?["']/.test(text), `${file} has no static SDK import`);
  }
  // relay-send.js is reached only through index.js's import(), so no test and no studionet request loads it.
  for (const [file, text] of Object.entries(sources)) {
    if (file === "relay-send.js") continue;
    const mentions = code(text).match(/relay-send\.js/g) || [];
    assert.equal(mentions.length, file === "index.js" ? 1 : 0, file);
  }
  assert.match(sources["index.js"], /openRelay: \(options\) => import\("\.\/relay-send\.js"\)/);
  assert.match(sources["relay-send.js"], /import\("genlayer-js-v2"\)/);
});

test("the key is read in one place and relay-send.js exports nothing that signs anything else", () => {
  const reads = Object.entries(sources).flatMap(([file, text]) => (code(text).match(/RELAY_KEY/g) || []).map(() => file));
  assert.deepEqual(reads, ["relay.js"], "env.RELAY_KEY appears once, in relay.js");
  const exported = [...sources["relay-send.js"].matchAll(/^export\s+(?:async\s+)?(?:function|class|const)\s+(\w+)/gm)].map((m) => m[1]).sort();
  assert.deepEqual(exported, ["RelaySendError", "openRelay", "sendErrorKind"]);
  const send = code(sources["relay-send.js"]);
  for (const never of ["signMessage", "signTransaction", "sendTransaction", "sendRawTransaction", "deployContract", "signTypedData"]) {
    assert.ok(!send.includes(never), never);
  }
  assert.equal((send.match(/writeContract\(/g) || []).length, 1);
  assert.match(send, /value: 0n/);
  // Nothing in the Worker logs the environment or the key.
  for (const [file, text] of Object.entries(sources)) assert.ok(!/log\([^)]*\benv\b[^.]/.test(code(text)), file);
});
