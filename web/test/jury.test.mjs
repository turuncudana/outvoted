// jury(tx): the validator panel behind a transaction (docs/v2-spec.md section 3, BN-11).
// Fixtures are raw eth_getTransactionByHash responses saved from studionet.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { jury } from "../worker/jury.js";

const load = (name) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}.raw.json`, import.meta.url), "utf8")).result;
const counts = ({ rounds, ...rest }) => rest;
const clone = (x) => JSON.parse(JSON.stringify(x));

test("claim2 and make: 3 agreed, 2 not needed, one accepted round", () => {
  for (const name of ["claim2", "make"]) {
    const j = jury(load(name));
    assert.deepEqual(counts(j), {
      agreed: 3, disagreed: 0, not_needed: 2, timed_out: 0, errors: 0, voted: 3, seats: 5, rounds_count: 1, rotations: 0,
    }, name);
    assert.equal(j.rounds.length, 1);
    assert.equal(j.rounds[0].result, "accepted");
  }
});

test("settle: round 1 rejected, round 2 accepted with 1 disagreed and 1 not needed", () => {
  const j = jury(load("settle"));
  assert.deepEqual(counts(j), {
    agreed: 3, disagreed: 1, not_needed: 1, timed_out: 0, errors: 0, voted: 4, seats: 5, rounds_count: 2, rotations: 1,
  });
  assert.deepEqual(j.rounds.map((r) => r.result), ["rejected", "accepted"]);
  // A promise settle judges one thing, so a dissent there is about the verdict.
  const dissent = j.rounds[1].seats.filter((s) => s.vote === "disagreed");
  assert.equal(dissent.length, 1);
  assert.equal(dissent[0].disagreed_at, "verdict");
  // The rejected first round: the proposer and two validators disagreed, two were not needed.
  assert.deepEqual(j.rounds[0].seats.map((s) => s.vote), ["disagreed", "disagreed", "disagreed", "not_needed", "not_needed"]);
});

test("mixed: three rounds, and the proposer's own vote counts even against its own proposal", () => {
  const j = jury(load("mixed"));
  assert.deepEqual(counts(j), {
    agreed: 3, disagreed: 2, not_needed: 0, timed_out: 0, errors: 0, voted: 5, seats: 5, rounds_count: 3, rotations: 2,
  });
  assert.deepEqual(j.rounds.map((r) => r.result), ["rejected", "rejected", "accepted"]);
  const proposer = j.rounds[2].seats[0];
  assert.equal(proposer.role, "proposer");
  assert.equal(proposer.vote, "disagreed");
  // In round 2 the proposer's own validator run was cancelled after quorum.
  assert.equal(j.rounds[1].seats[0].vote, "not_needed");
  // Another contract's method: where a dissent happened is unknown.
  assert.ok(j.rounds.every((r) => r.seats.every((s) => s.disagreed_at === null)));
});

test("post1: three rounds; a v1 check's dissent in block 0 is about the claim", () => {
  const j = jury(load("post1"));
  assert.deepEqual(counts(j), {
    agreed: 3, disagreed: 0, not_needed: 2, timed_out: 0, errors: 0, voted: 3, seats: 5, rounds_count: 3, rotations: 2,
  });
  assert.deepEqual(j.rounds.map((r) => r.result), ["rejected", "rejected", "accepted"]);
  const dissent = j.rounds.flatMap((r) => r.seats).filter((s) => s.vote === "disagreed");
  assert.equal(dissent.length, 6);
  assert.ok(dissent.every((s) => s.disagreed_at === "claim"));
});

test("oldclaim and fb", () => {
  const old = jury(load("oldclaim"));
  assert.deepEqual(counts(old), {
    agreed: 3, disagreed: 1, not_needed: 1, timed_out: 0, errors: 0, voted: 4, seats: 5, rounds_count: 1, rotations: 0,
  });
  assert.equal(old.rounds[0].seats.find((s) => s.vote === "disagreed").disagreed_at, "claim");
  const fb = jury(load("fb"));
  assert.deepEqual(counts(fb), {
    agreed: 3, disagreed: 0, not_needed: 2, timed_out: 0, errors: 0, voted: 3, seats: 5, rounds_count: 1, rotations: 0,
  });
});

test("stuck: no decided round yet returns null", () => {
  assert.equal(jury(load("stuck")), null);
  const inProgress = clone(load("claim2"));
  inProgress.status = 3; // COMMITTING, as a number
  assert.equal(jury(inProgress), null);
  assert.equal(jury(null), null);
  assert.equal(jury({}), null);
  assert.equal(jury("0xabc"), null);
});

test("final counts match the raw votes of every fixture", () => {
  const as = { agree: "agreed", disagree: "disagreed", idle: "not_needed" };
  for (const name of ["claim2", "make", "settle", "mixed", "post1", "oldclaim", "fb"]) {
    const tx = load(name);
    const j = jury(tx);
    const raw = Object.values(tx.consensus_data.votes);
    for (const [vote, key] of Object.entries(as)) assert.equal(j[key], raw.filter((v) => v === vote).length, `${name} ${key}`);
    assert.equal(j.seats, raw.length, name);
    // last_round lists the same votes by name
    const names = tx.last_round.validator_votes_name;
    assert.equal(j.agreed, names.filter((v) => v === "AGREE").length, name);
    assert.equal(j.disagreed, names.filter((v) => v === "DISAGREE").length, name);
    assert.equal(j.rounds_count, Number(tx.num_of_rounds), name);
  }
});

test("only whitelisted fields leave: no node_config, addresses or outputs", () => {
  for (const name of ["claim2", "settle", "mixed", "post1"]) {
    const j = jury(load(name));
    const text = JSON.stringify(j);
    assert.doesNotMatch(text, /0x[0-9a-fA-F]{40}/, name);
    assert.doesNotMatch(text, /node_config|calldata|eq_outputs|stdout|provider/, name);
    for (const r of j.rounds) {
      assert.deepEqual(Object.keys(r).sort(), ["result", "seats"]);
      for (const s of r.seats) {
        assert.deepEqual(Object.keys(s).sort(), ["disagreed_at", "note", "role", "setup", "vote"]);
        assert.ok(["proposer", "validator"].includes(s.role));
        assert.ok(["agreed", "disagreed", "not_needed", "timed_out", "error"].includes(s.vote));
      }
    }
  }
});

test("setup is the configured model label, also for validators that were not needed", () => {
  const j = jury(load("mixed"));
  assert.equal(j.rounds[2].seats[0].setup, "policy:prd-deepseek");
  // round 1's idle validator (cancelled after quorum) carries no models itself
  assert.equal(j.rounds[0].seats[3].vote, "not_needed");
  assert.equal(j.rounds[0].seats[3].setup, "policy:prd-glm");
});

test("juror notes: only a strict VJ2 line passes, and it decides where a dissent was", () => {
  const tx = clone(load("claim2"));
  const v = tx.consensus_history.consensus_results[0].validator_results;
  v[0].vote = "disagree";
  v[0].nondet_disagree = 1;
  v[0].genvm_result.stdout = "fetched 8 items\nVJ2:FALSE:0\n";
  v[1].vote = "disagree";
  v[1].nondet_disagree = 0;
  v[1].genvm_result.stdout = "VJ2:TRUE:1";
  tx.consensus_data = null;
  const seats = jury(tx).rounds[0].seats;
  assert.equal(seats[1].note, "VJ2:FALSE:0");
  assert.equal(seats[1].disagreed_at, "claim");
  assert.equal(seats[2].note, "VJ2:TRUE:1");
  assert.equal(seats[2].disagreed_at, "verdict");

  v[0].genvm_result.stdout = "VJ2:ERR";
  v[1].genvm_result.stdout = "VJ2:the claim says the user is lying";
  const again = jury(tx).rounds[0].seats;
  assert.equal(again[1].note, "VJ2:ERR");
  assert.equal(again[1].disagreed_at, null);
  assert.equal(again[2].note, null); // free text never passes
});

test("v2 notes: lower-case error codes pass, the last line wins, junk never passes", () => {
  const tx = clone(load("claim2"));
  const v = tx.consensus_history.consensus_results[0].validator_results;
  tx.consensus_data = null;
  v[0].vote = "disagree";
  v[0].genvm_result.stdout = "VJ2:not_checkable:0\n";
  v[1].vote = "disagree";
  v[1].genvm_result.stdout = "VJ2:TRUE:1\nVJ2:MISMATCH:0";
  const seats = jury(tx).rounds[0].seats;
  assert.equal(seats[1].note, "VJ2:not_checkable:0");
  assert.equal(seats[1].disagreed_at, "claim", "whether the post holds a checkable claim");
  assert.equal(seats[2].note, "VJ2:MISMATCH:0", "the last note printed");
  assert.equal(seats[2].disagreed_at, "claim");
  for (const junk of ["VJ2:FALSE:2", "VJ2:FALSE:1 and more", `VJ2:${"A".repeat(33)}:1`, "vj2:FALSE:1", "VJ2:FAL SE:1", "VJ2:Müller:1", "VJ2:<b>:1"]) {
    v[0].genvm_result.stdout = junk;
    assert.equal(jury(tx).rounds[0].seats[1].note, null, junk);
  }
});

// contracts/outvoted.py prints VJ2:<code>:<1|0 same as the leader> when the leader or this validator
// could not read the post: such a dissent is about reading the post, not the claim or the verdict.
test("a dissent over reading the post (post_unavailable, x_unavailable, OK) is not about the claim", () => {
  const tx = clone(load("claim2"));
  const v = tx.consensus_history.consensus_results[0].validator_results;
  tx.consensus_data = null;
  for (const note of ["VJ2:post_unavailable:0", "VJ2:x_unavailable:0", "VJ2:OK:0"]) {
    v[0].vote = "disagree";
    v[0].nondet_disagree = 0;
    v[0].genvm_result.stdout = note;
    const seat = jury(tx).rounds[0].seats[1];
    assert.equal(seat.note, note);
    assert.equal(seat.disagreed_at, null, note);
  }
});

// check_claim refuses a typed claim that is not written in English. As with nothing checkable and a
// forecast, each validator reads the claim again and prints VJ2:<its outcome>:<1|0 same as the
// leader>: a dissent there is about the claim, whatever the second field says.
test("not_english notes pass the strict pattern, and a dissent over them is about the claim", () => {
  const tx = clone(load("claim2"));
  const v = tx.consensus_history.consensus_results[0].validator_results;
  tx.consensus_data = null;
  v[0].vote = "disagree";
  v[0].nondet_disagree = 0;
  v[0].genvm_result.stdout = "VJ2:not_english:0\n";
  v[1].vote = "agree";
  v[1].genvm_result.stdout = "VJ2:not_english:1";
  let seats = jury(tx).rounds[0].seats;
  assert.deepEqual([seats[1].note, seats[1].disagreed_at], ["VJ2:not_english:0", "claim"]);
  assert.deepEqual([seats[2].note, seats[2].disagreed_at], ["VJ2:not_english:1", null], "an agreeing validator has no dissent");
  for (const note of ["VJ2:not_english:1", "VJ2:forecast:1", "VJ2:not_checkable:1", "VJ2:forecast:0"]) {
    v[0].genvm_result.stdout = note;
    seats = jury(tx).rounds[0].seats;
    assert.deepEqual([seats[1].note, seats[1].disagreed_at], [note, "claim"], note);
  }
  // The strict pattern still holds: no other text rides along with the code.
  for (const junk of ["VJ2:not_english", "VJ2:not_english:2", "VJ2:not_english:1 La Gran Muralla", "VJ2:not-english:1"]) {
    v[0].genvm_result.stdout = junk;
    assert.equal(jury(tx).rounds[0].seats[1].note, null, junk);
  }
});

test("a settle's dissent is about the verdict whatever its note says; a failed validator's is unknown", () => {
  const tx = clone(load("settle"));
  tx.consensus_data = null;
  const dissenter = tx.consensus_history.consensus_results[1].validator_results.find((r) => r.vote === "disagree");
  const seatOf = (j) => j.rounds[1].seats.find((s) => s.vote === "disagreed");
  dissenter.genvm_result.stdout = "VJ2:MISMATCH:0";
  assert.deepEqual(seatOf(jury(tx)), { role: "validator", vote: "disagreed", disagreed_at: "verdict", note: "VJ2:MISMATCH:0", setup: "policy:prd-deepseek" });
  dissenter.genvm_result.stdout = "VJ2:ERR";
  assert.equal(seatOf(jury(tx)).disagreed_at, null);
  assert.equal(seatOf(jury(tx)).note, "VJ2:ERR");
});

test("a v2 check (three arguments) without notes does not guess where a dissent was", () => {
  const tx = clone(load("oldclaim"));
  // calldata {args: ["abc", [], false], method: "check_claim"}
  const str = (s) => [(s.length << 3) | 4, ...Buffer.from(s)];
  const bytes = [0x16, 4, ...Buffer.from("args"), (3 << 3) | 5, ...str("abc"), 0x05, 0x08, 6, ...Buffer.from("method"), ...str("check_claim")];
  tx.data = { calldata: Buffer.from(bytes).toString("base64") };
  const j = jury(tx);
  assert.equal(j.disagreed, 1);
  assert.equal(j.rounds[0].seats.find((s) => s.vote === "disagreed").disagreed_at, null);
});

test("without a consensus history, consensus_data gives the final round", () => {
  const tx = clone(load("claim2"));
  delete tx.consensus_history;
  const j = jury(tx);
  assert.equal(j.rounds_count, 1);
  assert.equal(j.rounds[0].result, "accepted");
  assert.equal(j.agreed, 3);
  assert.equal(j.not_needed, 2);
});
