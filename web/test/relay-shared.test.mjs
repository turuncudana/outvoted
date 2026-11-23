// web/shared/relay.js against the test vectors of docs/relay-design.md section 1.4: the maker
// proof's text, its signature (viem signs, viem verifies) and the method to contract routing for
// both shapes of web/config.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyMessage } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  PROOF_PREFIX, PROOF_RE, SIGNED_METHODS, VIEW_METHODS, WRITE_METHODS, contractFor, contractsOf, encodeProof, parseProof, proofArgs, proofMessage,
  sha256Hex,
} from "../shared/relay.js";

const KEY = "0x1111111111111111111111111111111111111111111111111111111111111111";
const ADDRESS = "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A";
const CONTRACT = "0x8DA927F27DB06371C078b4ABa32DCB33cA3e437a";

const V1 = {
  method: "make_promise",
  at: 1794480000000,
  args: ["jack", "I will publish the source code under an open licence", "https://example.org/proof", "2026-12-31"],
  message:
    "Outvoted maker proof 1\nchain 4221\ncontract 0x8da927f27db06371c078b4aba32dcb33ca3e437a\nmethod make_promise\nargs c16a075d740f15c7e9652a082454ec8a101baf82e3587f38cb221191995cca0e\nat 1794480000000",
  signature:
    "0x92e3bc1c5acd902c47238536952d42195c8501dd3e962b47808fb505ff7300500c71880dcdfdf16f3e4b3179f449b420936f7965fb14e9e5f521e3966b4e1eb01c",
};
const V2 = {
  method: "settle_promise",
  at: 1794480000001,
  args: [100001, ["https://example.org/more"]],
  message:
    "Outvoted maker proof 1\nchain 4221\ncontract 0x8da927f27db06371c078b4aba32dcb33ca3e437a\nmethod settle_promise\nargs 2959014ac2ace9a8afed9589a297c7b8ab4947ea3c824cbb66bacd7dcdfd733c\nat 1794480000001",
  signature:
    "0xbcc2f59207d84bdf370fe6f0aa804a2b90b10184147d85482697adc3bb55707b15ff70f53ae83177adc9f60b6db4af47440f6b4ffdc6adfd985355463b2c3c8e1c",
};

test("vectors 1 and 2: the message is the design's text, viem signs it to the design's bytes and verifies it", async () => {
  const account = privateKeyToAccount(KEY);
  assert.equal(account.address, ADDRESS);
  for (const v of [V1, V2]) {
    const message = await proofMessage({ chainId: 4221, contract: CONTRACT, method: v.method, args: v.args, at: v.at });
    assert.equal(message, v.message);
    assert.equal(message.split("\n").length, 6);
    assert.equal(await account.signMessage({ message }), v.signature);
    assert.equal(await verifyMessage({ address: ADDRESS, message, signature: v.signature }), true);
    // Another address, or one changed character of the text, does not verify.
    assert.equal(await verifyMessage({ address: "0x" + "12".repeat(20), message, signature: v.signature }), false);
    assert.equal(await verifyMessage({ address: ADDRESS, message: message.replace("4221", "4222"), signature: v.signature }), false);
  }
});

test("the proof argument: lowercase maker, at and signature; parseProof reads it back", () => {
  const proof = encodeProof({ maker: ADDRESS, at: V1.at, signature: V1.signature.toUpperCase().replace("0X", "0x") });
  assert.equal(proof, `0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a:1794480000000:${V1.signature}`);
  assert.match(proof, PROOF_RE);
  assert.deepEqual(parseProof(proof), { maker: ADDRESS.toLowerCase(), at: V1.at, signature: V1.signature });
  // Uppercase hex and spaces around it are accepted; anything else is not a proof.
  assert.deepEqual(parseProof(`  ${proof.toUpperCase().replaceAll("0X", "0x")} `), parseProof(proof));
  for (const bad of ["", null, undefined, "0x", proof.slice(0, -1), proof + "0", proof.replace(":1794480000000:", ":0794480000000:"), proof.replace(":1794480000000:", ":17944:"), `${proof}:${proof}`, 7]) {
    assert.equal(parseProof(bad), null, String(bad).slice(0, 30));
  }
});

test("what a proof binds: each argument is hashed on its own, so no two lists share a digest", async () => {
  assert.equal(PROOF_PREFIX, "Outvoted maker proof 1");
  assert.deepEqual(proofArgs("make_promise", [...V1.args, "ignored proof"]), V1.args);
  assert.deepEqual(proofArgs("settle_promise", [100001, ["a", "b"]]), ["100001", "a", "b"]);
  assert.deepEqual(proofArgs("settle_promise", [100001, []]), ["100001"]);
  assert.throws(() => proofArgs("check_claim", ["x", [], false]), /takes no maker proof/);
  const text = (args, extra = {}) => proofMessage({ chainId: 4221, contract: CONTRACT, method: "make_promise", args, at: 1794480000000, ...extra });
  const base = await text(["ab", "c", "https://e.org", "2026-12-31"]);
  assert.notEqual(base, await text(["a", "bc", "https://e.org", "2026-12-31"]), "moving a character between arguments changes the digest");
  assert.notEqual(base, await text(["ab", "c", "https://e.org", "2026-12-30"]));
  assert.notEqual(base, await text(["ab", "c", "https://e.org", "2026-12-31"], { contract: "0x" + "12".repeat(20) }));
  assert.notEqual(base, await text(["ab", "c", "https://e.org", "2026-12-31"], { chainId: 61999 }));
  assert.notEqual(base, await text(["ab", "c", "https://e.org", "2026-12-31"], { at: 1794480000001 }));
  assert.equal(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("contractsOf and contractFor: one contract on studionet, a pair on Bradbury", () => {
  const studio = { NETWORK: "studionet", GEN: "s3", CONTRACT: "0x1A330297EC96B6C836D3326bB098eFd9A9E6b4d3", FIRST_ID: 1 };
  assert.deepEqual(contractsOf(studio), { checks: studio.CONTRACT, promises: studio.CONTRACT, split: false });
  const pair = { NETWORK: "bradbury", GEN: "b1", CONTRACT: "0x51F09F54aCc40Be4776Eeb2c93b5001757459ad2", CONTRACT_PROMISES: ` ${CONTRACT} `, FIRST_ID: 100001 };
  assert.deepEqual(contractsOf(pair), { checks: pair.CONTRACT, promises: CONTRACT, split: true });
  // The same address twice (in any case), an empty second address or no config at all: no pair.
  assert.equal(contractsOf({ CONTRACT: CONTRACT, CONTRACT_PROMISES: CONTRACT.toLowerCase() }).split, false);
  assert.deepEqual(contractsOf({ CONTRACT: CONTRACT, CONTRACT_PROMISES: "" }), { checks: CONTRACT, promises: CONTRACT, split: false });
  assert.deepEqual(contractsOf(), { checks: "", promises: "", split: false });

  assert.deepEqual(Object.keys(WRITE_METHODS).sort(), ["check_claim", "check_post", "make_promise", "settle_promise", "verify_handle"]);
  assert.deepEqual(SIGNED_METHODS, { make_promise: "required", settle_promise: "optional" });
  for (const m of ["check_post", "check_claim", "get_check", "get_checks", "find_post", "find_claim"]) {
    assert.equal(contractFor(pair, m), pair.CONTRACT, m);
    assert.equal(contractFor(studio, m), studio.CONTRACT, m);
  }
  for (const m of ["make_promise", "verify_handle", "settle_promise", "get_promise", "get_promises", "verify_code", "proof_domain"]) {
    assert.equal(contractFor(pair, m), CONTRACT, m);
    assert.equal(contractFor(studio, m), studio.CONTRACT, m);
  }
  // stats lives on both contracts and is merged by the caller; anything else is not ours.
  assert.equal(VIEW_METHODS.stats, undefined);
  for (const m of ["stats", "transfer", "", undefined]) assert.throws(() => contractFor(pair, m), /no contract for method/);
});
