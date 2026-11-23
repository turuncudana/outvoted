// Where the three groups of the pre-launch fixes meet: the refusal codes the Worker sends and
// the screens the site has for them, the vote tally of a node receipt and the lines the page,
// the share text and the server page make of it, the cron pass that gives older rows their
// tally, and the cut mark on both sides.
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NODE_REFUSALS, REFUSED_MESSAGE, classifyTx, fromNodeReceipt, makeChain } from "../worker/chain.js";
import { jury } from "../worker/jury.js";
import { makeApp, resetState } from "../worker/api.js";
import { ingest, runCron } from "../worker/mirror.js";
import { cutMark, panelLine } from "../worker/ssr.js";
import { KNOWN_CODES, describe, errorFromIngest, AppError } from "../src/errors.js";
import { markCut } from "../src/html.js";
import { voteLine, voteShort } from "../shared/copy.js";
import { HASH, fixture, makeCtx, world } from "./worker-shim.test.mjs";

beforeEach(() => resetState());

function appFor(w, ctx = makeCtx()) {
  const chain = makeChain({ rpcUrl: w.studio.rpcUrl, fetchFn: w.studio.fetch, limiter: null, log: (l) => w.logs.push(l) });
  const request = new Request("https://worker.test/api/ingest", { method: "POST", headers: { "user-agent": "test", "cf-connecting-ip": "203.0.113.9" } });
  return { app: makeApp(w.env, { ...w.deps, chain }, { request, ctx }), ctx };
}

test("every refusal the Worker can name on a node network has its own screen on the site", () => {
  const src = readFileSync(new URL("../worker/chain.js", import.meta.url), "utf8");
  const other = /const OTHER_REFUSALS = new Set\(\[([\s\S]*?)\]\)/.exec(src)[1].match(/[a-z_0-9]+/g);
  assert.ok(other.length > 10);
  for (const code of [...Object.keys(NODE_REFUSALS), ...other]) {
    const sentence = NODE_REFUSALS[code] || "The request could not be completed.";
    const e = errorFromIngest({ status: "FINALIZED", message: `${code}: ${sentence}` });
    // model_error and bad_start_id are not a visitor's doing: they share the "could not finish" screen.
    const want = ["model_error", "bad_start_id"].includes(code) ? "contract" : code;
    assert.equal(e.code, want, code);
    assert.ok(KNOWN_CODES.has(e.code), code);
    const d = describe(e, { method: "check_claim" });
    assert.equal(d.code, want);
    assert.ok(d.title && !d.title.startsWith("err.") && d.body && !d.body.startsWith("err."), code);
  }
  const d = describe(errorFromIngest({ status: "FINALIZED", message: REFUSED_MESSAGE }), { method: "check_claim" });
  assert.equal(d.code, "refused");
  assert.ok(!d.actions.includes("retry"));
});

test("a relay refusal for an argument (bad_args) asks to edit, never to send the same thing again", () => {
  const d = describe(new AppError("bad_args", "The argument claim is not valid."), { method: "check_claim" });
  assert.equal(d.code, "bad_args");
  assert.deepEqual(d.actions, ["edit", "home"]);
  assert.ok(!/—/.test(d.body) && !d.title.startsWith("err."));
  assert.deepEqual(describe(new AppError("bad_args"), { method: "settle_promise" }).actions, ["back", "home"]);
});

test("the tally of a node receipt reads the same on the page, in the share text and on the server page", () => {
  const tx = fromNodeReceipt(structuredClone(fixture("bradbury-check")));
  const j = jury(tx);
  assert.deepEqual([j.agreed, j.disagreed, j.timed_out, j.voted, j.seats], [4, 0, 1, 4, 5]);
  for (const s of j.rounds.flatMap((r) => r.seats)) {
    assert.deepEqual(Object.keys(s).sort(), ["disagreed_at", "note", "role", "setup", "vote"]);
    assert.equal(s.setup, null);
    assert.equal(s.note, null);
  }
  assert.ok(!/0x[0-9a-f]{8}/i.test(JSON.stringify(j)), "no address or hash leaves the module");
  // The seat that timed out counts: four of the five validators agreed, never "4 of 4".
  assert.match(voteShort(j), /4 of 5/);
  assert.ok(voteLine(j));
  assert.ok(panelLine({ kind: "v", jury: j }).includes("4 of 5"));
  assert.ok(panelLine({ kind: "v", jury: j }).includes("1 timed out"));
});

test("cron: a final row that has its transaction but no tally gets one, and is asked once in six hours", async () => {
  const w = world();
  const { app } = appFor(w);
  await ingest(app, HASH.post1);
  const before = w.db.all("SELECT id, jury, provisional, tx_hash FROM items WHERE kind = 'v' AND tx_hash = ?", HASH.post1)[0];
  assert.ok(before.jury);
  w.db.db.prepare("UPDATE items SET jury = NULL, provisional = 0, tx_lookup_at = NULL WHERE kind = 'v' AND id = ?").run(before.id);

  let report = await runCron(app);
  assert.equal(report.tallied, 1, JSON.stringify(report.errors));
  const row = w.db.all("SELECT jury, provisional, tx_lookup_at FROM items WHERE kind = 'v' AND id = ?", before.id)[0];
  assert.equal(JSON.parse(row.jury).seats, 5);
  assert.equal(row.provisional, 0);
  assert.ok(row.tx_lookup_at);

  // A transaction that yields no tally is not read again on the next run.
  w.db.db.prepare("UPDATE items SET jury = NULL WHERE kind = 'v' AND id = ?").run(before.id);
  report = await runCron(app);
  assert.equal(report.tallied, 0);
  const again = w.db.all("SELECT jury, tx_lookup_at FROM items WHERE kind = 'v' AND id = ?", before.id)[0];
  assert.deepEqual([again.jury, again.tx_lookup_at], [null, row.tx_lookup_at]);
});

test("a creating transaction on a node network is a state the tally pass accepts", () => {
  const c = classifyTx(fromNodeReceipt(structuredClone(fixture("bradbury-check"))), [{ gen: "b4", address: "0xba911a9dd1a9da120dcc3e2d4308de636d08b8a0" }]);
  assert.ok(["done", "unresolved"].includes(c.state), c.state);
  assert.equal(c.kind, "v");
});

test("a cut summary keeps a word's last letter s, on the server page as in the app", () => {
  const cut = `${"The Great Wall is not visible to the naked eye from the Moon, though parts of it can be".padEnd(101, "x")} under ideals`;
  assert.ok(cutMark(cut).endsWith("ideals…"));
  assert.equal(cutMark(cut), markCut(cut));
  assert.equal(cutMark(`${cut} , `), markCut(`${cut} , `));
});
