// web/scripts/deploy.mjs argument handling, through --dry-run only: nothing is sent and web/config.js
// must stay as it is. --no-config deploys a benchmark contract (bench/README.md) without touching the
// production address.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const script = fileURLToPath(new URL("../scripts/deploy.mjs", import.meta.url));
const configFile = new URL("../config.js", import.meta.url);
// The script reads the current generation from its config file. Every run here gets a temporary
// config through DEPLOY_CONFIG_FILE (studionet, one contract, unless a test names another), so the
// tests prove the same thing whatever web/config.js holds, and the real file is never the target.
const STUDIONET_CONFIG =
  "// Public settings. Written by scripts/deploy.mjs.\n" +
  'export const NETWORK = "studionet";\n' +
  'export const GEN = "s3";\n' +
  'export const CONTRACT = "0x1A330297EC96B6C836D3326bB098eFd9A9E6b4d3";\n' +
  "export const FIRST_ID = 1;\n";
const BRADBURY_CONFIG =
  "// Public settings. Written by scripts/deploy.mjs.\n" +
  'export const NETWORK = "bradbury";\n' +
  'export const GEN = "b2";\n' +
  'export const CONTRACT = "0x108C061f40d7EF9237F0e4A55d3f549472A0A830";          // checks\n' +
  'export const CONTRACT_PROMISES = "0x27f83Bb6384Ae4399e980D9E2d6AB991a3daEd79"; // promises\n' +
  "export const FIRST_ID = 100001;\n" +
  'export const DEPLOYER = "0xFBFeA7Eeeb4C2c9F63c6bd7A92CEC21d08B83f34";\n';
const tempDir = mkdtempSync(join(tmpdir(), "outvoted-deploy-"));
after(() => rmSync(tempDir, { recursive: true, force: true }));
const tempConfig = (name, text) => {
  const file = join(tempDir, name);
  writeFileSync(file, text);
  return file;
};
const studioConfig = tempConfig("studionet.config.js", STUDIONET_CONFIG);
const bradburyConfig = tempConfig("bradbury.config.js", BRADBURY_CONFIG);
const runWith = (config, ...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8", timeout: 30000, env: { ...process.env, DEPLOY_CONFIG_FILE: config } });
const run = (...args) => runWith(studioConfig, ...args);
// Neither the real config nor the temporary ones may change: every run is a dry run or a refusal.
const snapshot = () => [configFile, studioConfig, bradburyConfig].map((f) => readFileSync(f, "utf8"));
const unchanged = (before) => assert.deepEqual(snapshot(), before, "a config file changed");

// ------------------------------------------------------------------ the pair (docs/relay-design.md 4.4)
// On a network that is not a Studio one run deploys two contracts built from the one source. Every
// run here is a --dry-run or a refusal while the arguments are read: no network call, nothing sent.

const A_CHECKS = "0x51F09F54aCc40Be4776Eeb2c93b5001757459ad2";
const A_PROMISES = "0x8DA927F27DB06371C078b4ABa32DCB33cA3e437a";
const V04 = '# v0.4.0\n# { "Depends": "py-genlayer:test" }\n';

test("deploy --dry-run --network bradbury: the pair from contracts/build, one start id, both addresses and the deployer in config.js", () => {
  const before = snapshot();
  const r = run("--dry-run", "--network", "bradbury", "--gen", "b9");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Contracts: contracts\/build\/checks\.py \(\d+ bytes\), contracts\/build\/promises\.py \(\d+ bytes\), built from contracts\/outvoted\.py$/m);
  assert.match(r.stdout, /^Network: bradbury · constructor args: \[100001\] · gen: b9$/m);
  assert.match(r.stdout, /Dry run: nothing sent\./);
  assert.match(r.stdout, /A real deploy also runs contracts\/build_split\.py --check before it sends anything\./);
  assert.ok(
    r.stdout.includes(
      [
        "// Public settings. Written by scripts/deploy.mjs.",
        'export const NETWORK = "bradbury";',
        'export const GEN = "b9";',
        'export const CONTRACT = "0x<address after deploy>";          // checks',
        'export const CONTRACT_PROMISES = "0x<promises address after deploy>"; // promises',
        "export const FIRST_ID = 100001;",
        'export const DEPLOYER = "0x<deployer address>";',
      ].join("\n") + "\n",
    ),
    r.stdout,
  );
  // The single source is not what goes to Bradbury: it is far above the size limit.
  assert.doesNotMatch(r.stdout, /^Contract: contracts\/outvoted\.py/m);
  assert.doesNotMatch(r.stdout, /Deploying|Tx:|Deployer:|Preflight/, "a dry run sends nothing and reads no key");
  // No SDK problem is reported: the 2.x SDK is picked for this network without a package swap.
  assert.doesNotMatch(r.stdout, /cannot write to Testnet Bradbury/);

  const start = run("--dry-run", "--network=bradbury", "--gen=b9", "--start-id=200001");
  assert.match(start.stdout, /constructor args: \[200001\]/);
  assert.match(start.stdout, /export const FIRST_ID = 200001;/);
  const bench = run("--dry-run", "--network", "bradbury", "--no-config", "--start-id", "900001");
  assert.equal(bench.status, 0, bench.stderr);
  assert.match(bench.stdout, /--no-config: web\/config\.js would stay as it is; the addresses are only printed\./);
  unchanged(before);
});

test("deploy --checks / --promises: finish a pair with a half that is already deployed", () => {
  const before = snapshot();
  const half = run("--dry-run", "--network", "bradbury", "--gen", "b9", "--checks", A_CHECKS);
  assert.equal(half.status, 0, half.stderr);
  assert.ok(half.stdout.includes(`checks: ${A_CHECKS} (given, not deployed)`), half.stdout);
  assert.match(half.stdout, /contracts\/build\/promises\.py \(\d+ bytes\)/);
  assert.ok(half.stdout.includes(`export const CONTRACT = "${A_CHECKS}";          // checks`));
  assert.ok(half.stdout.includes('export const CONTRACT_PROMISES = "0x<promises address after deploy>"; // promises'));

  const other = run("--dry-run", "--network", "bradbury", "--gen", "b9", `--promises=${A_PROMISES}`);
  assert.ok(other.stdout.includes('export const CONTRACT = "0x<address after deploy>";          // checks'));
  assert.ok(other.stdout.includes(`export const CONTRACT_PROMISES = "${A_PROMISES}"; // promises`));

  const both = run("--dry-run", "--network", "bradbury", "--gen", "b9", "--checks", A_CHECKS, "--promises", A_PROMISES);
  assert.equal(both.status, 0, both.stderr);
  assert.doesNotMatch(both.stdout, /build_split\.py --check/, "nothing is deployed, so no build is checked");

  for (const bad of [
    ["--network", "bradbury", "--gen", "b9", "--checks", "0x1234"],
    ["--network", "bradbury", "--gen", "b9", "--promises", "not-an-address"],
    ["--network", "bradbury", "--gen", "b9", "--checks", A_CHECKS, "--promises", A_CHECKS.toLowerCase()],
    ["--network", "bradbury", "--gen", "b9", "--checks", A_CHECKS, "--contract", "contracts/build/promises.py"],
    ["--network", "studionet", "--gen", "s9", "--checks", A_CHECKS],
    ["--network", "bradbury", "--gen", "b9", "--checks"],
  ]) {
    const r = run("--dry-run", ...bad);
    assert.equal(r.status, 2, bad.join(" "));
    assert.doesNotMatch(r.stdout, /export const/);
  }
  unchanged(before);
});

test("one source file still deploys alone: studionet prints today's four lines, --contract on Bradbury names no second contract", () => {
  const before = snapshot();
  const studio = run("--dry-run", "--network", "studionet", "--gen", "s9", "--start-id", "101");
  assert.equal(studio.status, 0, studio.stderr);
  assert.match(studio.stdout, /^Contract: contracts\/outvoted\.py \(\d+ chars, first line "# v0\.\d+\.\d+"\)$/m);
  const config = studio.stdout.slice(studio.stdout.indexOf("// Public settings."));
  assert.equal(config.trim(), ["// Public settings. Written by scripts/deploy.mjs.", 'export const NETWORK = "studionet";', 'export const GEN = "s9";', 'export const CONTRACT = "0x<address after deploy>";', "export const FIRST_ID = 101;"].join("\n"));
  assert.doesNotMatch(studio.stdout, /CONTRACT_PROMISES|DEPLOYER|contracts\/build\//);

  const single = run("--dry-run", "--network", "bradbury", "--gen", "b9", "--contract", "contracts/build/promises.py");
  assert.equal(single.status, 0, single.stderr);
  assert.match(single.stdout, /^Contract: contracts\/build\/promises\.py /m);
  assert.doesNotMatch(single.stdout, /CONTRACT_PROMISES/);
  assert.match(single.stdout, /export const DEPLOYER = "0x<deployer address>";/, "the Worker needs the deployer's address on a network with fees");
  unchanged(before);
});

test("config.js text: the shapes of docs/relay-design.md 1.1, and the file loads as the Worker and the scripts read it", async () => {
  const { configText } = await import("../scripts/net.mjs");
  const { contractsOf, contractFor } = await import("../shared/relay.js");
  const DEPLOYER = "0xFBFeA7Eeeb4C2c9F63c6bd7A92CEC21d08B83f34";
  const pair = configText({ network: "bradbury", gen: "b1", contract: A_CHECKS, promises: A_PROMISES, startId: 100001, deployer: DEPLOYER });
  assert.equal(
    pair,
    "// Public settings. Written by scripts/deploy.mjs.\n" +
      'export const NETWORK = "bradbury";\n' +
      'export const GEN = "b1";\n' +
      `export const CONTRACT = "${A_CHECKS}";          // checks\n` +
      `export const CONTRACT_PROMISES = "${A_PROMISES}"; // promises\n` +
      "export const FIRST_ID = 100001;\n" +
      `export const DEPLOYER = "${DEPLOYER}";\n`,
  );
  const studio = configText({ network: "studionet", gen: "s3", contract: "0x1A330297EC96B6C836D3326bB098eFd9A9E6b4d3", startId: 1 });
  assert.equal(studio, STUDIONET_CONFIG, "the studionet shape is byte for byte the one-contract file");
  assert.equal(configText({ network: "bradbury", gen: "b2", contract: "0x108C061f40d7EF9237F0e4A55d3f549472A0A830", promises: "0x27f83Bb6384Ae4399e980D9E2d6AB991a3daEd79", startId: 100001, deployer: DEPLOYER }), BRADBURY_CONFIG);
  // Whichever shape web/config.js holds today, it is byte for byte what the deploy writes from its own values.
  const disk = await import("../config.js");
  assert.equal(
    configText({ network: disk.NETWORK, gen: disk.GEN, contract: disk.CONTRACT, promises: disk.CONTRACT_PROMISES, startId: disk.FIRST_ID, deployer: disk.DEPLOYER }),
    readFileSync(configFile, "utf8").replace(/\r\n/g, "\n"),
    "web/config.js is byte for byte a file the deploy writes",
  );

  const dir = mkdtempSync(join(tmpdir(), "outvoted-config-"));
  try {
    writeFileSync(join(dir, "pair.mjs"), pair);
    writeFileSync(join(dir, "one.mjs"), studio);
    const p = await import(pathToFileURL(join(dir, "pair.mjs")).href);
    assert.deepEqual(contractsOf(p), { checks: A_CHECKS, promises: A_PROMISES, split: true });
    assert.equal(contractFor(p, "check_claim"), A_CHECKS);
    assert.equal(contractFor(p, "make_promise"), A_PROMISES);
    assert.deepEqual([p.NETWORK, p.GEN, p.FIRST_ID, p.DEPLOYER], ["bradbury", "b1", 100001, DEPLOYER]);
    const o = await import(pathToFileURL(join(dir, "one.mjs")).href);
    assert.equal(contractsOf(o).split, false);
    assert.equal(o.DEPLOYER, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pair is refused when a built file is missing, too big for the network, older than the source or for another GenVM", async () => {
  const { pairChecks, SOURCE_LIMIT, PAIR_FILES, BUILD_COMMAND } = await import("../scripts/net.mjs");
  const { NETWORKS } = await import("../shared/networks.js");
  const profile = NETWORKS.bradbury;
  const part = (name, over = {}) => ({ part: name, file: PAIR_FILES[name], code: V04 + "x = 1\n", mtimeMs: 2000, ...over });
  const check = (parts, sourceMtimeMs = 1000) => pairChecks({ profile, parts, sourceMtimeMs, sdk: "2.2.0" });
  assert.equal(SOURCE_LIMIT, 38875);
  assert.match(BUILD_COMMAND, /contracts\/build_split\.py$/);

  assert.deepEqual(check([part("checks"), part("promises")]).problems, []);
  // Built exactly at the limit passes; one byte more does not.
  const fill = (n) => V04 + "#".repeat(n - Buffer.byteLength(V04));
  assert.deepEqual(check([part("checks", { code: fill(SOURCE_LIMIT) })]).problems, []);
  const big = check([part("checks", { code: fill(SOURCE_LIMIT + 1) }), part("promises")]).problems;
  assert.equal(big.length, 1);
  assert.match(big[0], /^contracts\/build\/checks\.py is 38876 bytes; Testnet Bradbury refuses a contract above 38875 bytes of source$/);
  // Bytes, not characters.
  assert.match(check([part("promises", { code: V04 + "é".repeat(SOURCE_LIMIT / 2) })]).problems[0], /promises\.py is \d+ bytes/);

  const stale = check([part("checks"), part("promises", { mtimeMs: 500 })]).problems;
  assert.equal(stale.length, 1);
  assert.ok(stale[0].startsWith("contracts/build/promises.py is older than contracts/outvoted.py: rebuild"), stale[0]);
  assert.ok(stale[0].includes(BUILD_COMMAND));

  const missing = check([part("checks", { code: null }), part("promises")]).problems;
  assert.match(missing[0], /^contracts\/build\/checks\.py is missing: build it/);
  assert.equal(missing.length, 1);

  const twin = check([part("checks", { code: '# v0.2.16\n# { "Depends": "py-genlayer:test" }\n' }), part("promises")]).problems;
  assert.match(twin[0], /^contracts\/build\/checks\.py: the contract asks for GenVM v0\.2 but bradbury runs GenVM v0\.4/);
  // A finding about the network itself is said once, not once per file.
  const asimov = pairChecks({ profile: NETWORKS.asimov, parts: [part("checks"), part("promises")], sourceMtimeMs: 1000, sdk: "2.2.0" });
  assert.equal(asimov.problems.filter((p) => /not usable/.test(p)).length, 1);
  assert.equal(check([part("checks"), part("promises")]).warnings.filter((w) => /charges fees/.test(w)).length, 1);
});

test("build_split.py --check gates a pair deploy: stale or too big is a refusal with the build command", async () => {
  const { buildCheck, BUILD_COMMAND } = await import("../scripts/net.mjs");
  const runs = [];
  const runner = (answer) => (cmd, args, opts) => (runs.push({ cmd, args, opts }), answer);

  const fine = buildCheck({ root: "/project", python: "py", run: runner({ status: 0, stdout: "checks     37404 bytes,   1471 under the limit of 38875\npromises   22164 bytes,  16711 under the limit of 38875\n", stderr: "" }) });
  assert.deepEqual([fine.ok, fine.problem], [true, ""]);
  assert.match(fine.output, /checks +37404 bytes/);
  assert.equal(runs[0].cmd, "py");
  assert.deepEqual(runs[0].args.slice(0, 2), ["-W", "ignore"]);
  assert.match(runs[0].args[2], /^contracts[\\/]build_split\.py$/);
  assert.equal(runs[0].args[3], "--check", "the read-only mode: it never rewrites the built files");
  assert.equal(runs[0].args.length, 4);
  assert.equal(runs[0].opts.cwd, "/project");
  assert.equal(runs[0].opts.env.PYTHONUTF8, "1");

  const stale = buildCheck({ root: "/project", python: "py", run: runner({ status: 1, stdout: "promises   22164 bytes,  16711 under the limit of 38875\n  stale: run python contracts/build_split.py to rewrite promises.py\n", stderr: "" }) });
  assert.equal(stale.ok, false);
  assert.match(stale.problem, /build_split\.py --check failed \(stale: run python contracts\/build_split\.py to rewrite promises\.py\)/);
  assert.ok(stale.problem.includes(BUILD_COMMAND));

  const big = buildCheck({ root: "/project", python: "py", run: runner({ status: 1, stdout: "checks     38500 bytes,    375 under the limit of 38875\n  too big: keep at least 500 bytes of room\n", stderr: "" }) });
  assert.match(big.problem, /too big: keep at least 500 bytes of room/);

  const broken = buildCheck({ root: "/project", python: "py", run: runner({ status: null, error: new Error("spawn py ENOENT"), stdout: "", stderr: "" }) });
  assert.deepEqual([broken.ok, /could not run contracts\/build_split\.py --check: spawn py ENOENT/.test(broken.problem)], [false, true]);
  const none = buildCheck({ root: "/project", python: "", run: () => assert.fail("nothing to run") });
  assert.deepEqual([none.ok, /no Python found/.test(none.problem)], [false, true]);

  // The deploy script runs it before the first transaction, and only sends after the refusal point.
  const src = readFileSync(script, "utf8");
  const at = (needle) => {
    const i = src.indexOf(needle);
    assert.ok(i > 0, needle);
    return i;
  };
  assert.ok(at("buildCheck({ root })") < at("deploy: refused, nothing was sent."));
  assert.ok(at("deploy: refused, nothing was sent.") < at('console.log("Preflight passed. Nothing was sent.")'));
  // The record of earlier runs is read before the refusal point too (test/deploy-failure.test.mjs).
  assert.ok(at("const why = recordVerdict(") < at("deploy: refused, nothing was sent."));
  assert.ok(at('console.log("Preflight passed. Nothing was sent.")') < at("const result = await deployParts("));
  assert.ok(at("const result = await deployParts(") < at("return await deployOne(client,"));
  assert.ok(at("if (opts.dryRun) {") < at("await sdk(profile)"), "a dry run ends before the SDK or the key is loaded");
  assert.equal(src.split("deployContract(").length - 1, 1, "one place sends a deploy");
});

test("the built pair on disk is what a Bradbury deploy would send: two GenVM v0.4 files under the size limit", async () => {
  const { readPart, SOURCE_LIMIT, headerFamily, PAIR_PARTS } = await import("../scripts/net.mjs");
  assert.deepEqual(PAIR_PARTS, ["checks", "promises"], "checks first, then promises");
  for (const name of PAIR_PARTS) {
    const p = readPart(name);
    assert.ok(p.code, `${p.file} exists`);
    assert.equal(headerFamily(p.code), "v0.4", p.file);
    assert.ok(p.bytes <= SOURCE_LIMIT, `${p.file} is ${p.bytes} bytes`);
  }
});

test("deploy --dry-run: reads contracts/outvoted.py, --no-config leaves config.js alone, bad flags exit 2", () => {
  const before = snapshot();

  const bench = run("--dry-run", "--no-config", "--start-id", "900001");
  assert.equal(bench.status, 0, bench.stderr);
  assert.match(bench.stdout, /^Contract: contracts\/outvoted\.py \(\d+ chars, first line "# v0\.\d+\.\d+"\)$/m);
  assert.match(bench.stdout, /^Network: studionet · constructor args: \[900001\]$/m);
  assert.match(bench.stdout, /constructor args: \[900001\]/);
  assert.match(bench.stdout, /--no-config: web\/config\.js would stay as it is/);
  assert.doesNotMatch(bench.stdout, /export const CONTRACT/);

  const prod = run("--dry-run", "--start-id=101", "--gen=s2");
  assert.equal(prod.status, 0, prod.stderr);
  assert.match(prod.stdout, /export const GEN = "s2";/);
  assert.match(prod.stdout, /export const FIRST_ID = 101;/);

  for (const bad of [["--dry-run", "--no-config=yes"], ["--dry-run", "--start-id", "0"], ["--dry-run", "--gen", "S1"], ["--dry-run", "--nope"]]) {
    assert.equal(run(...bad).status, 2, bad.join(" "));
  }
  unchanged(before);
});

// R-07: the Worker drops the mirrored items of a generation whose name moves to another contract,
// so a deploy that writes config.js must name a new generation. Every run here stops before any
// network call: --dry-run, or a refusal while the arguments are read (and the one run without
// --dry-run names a network that cannot be used and asks for the read-only preflight).
test("deploy refuses a missing, current or earlier --gen when it would write config.js", () => {
  const before = snapshot();
  const current = /export const GEN = "([^"]*)"/.exec(STUDIONET_CONFIG)[1];
  assert.equal(current, "s3");
  assert.match(current, /^[a-z]+\d+$/, "config.js names a numbered generation");
  const series = current.replace(/\d+$/, "");
  const n = Number(current.slice(series.length));

  for (const args of [["--dry-run"], ["--dry-run", "--network", "bradbury"], ["--dry-run", "--start-id", "101"]]) {
    const r = run(...args);
    assert.equal(r.status, 2, args.join(" "));
    assert.match(r.stderr, /pass a new --gen/);
    assert.ok(r.stderr.includes(`the current generation is ${current}`), r.stderr);
  }
  assert.match(run("--dry-run", "--network", "bradbury").stderr, /for example b1/);
  assert.ok(run("--dry-run").stderr.includes(`for example ${series}${n + 1}`));

  const same = run("--dry-run", "--gen", current);
  assert.equal(same.status, 0, same.stderr);
  assert.match(same.stdout, /Would be refused by a real deploy:/);
  assert.ok(same.stdout.includes(`--gen ${current} is the current generation`), same.stdout);

  const real = run("--preflight", "--network", "asimov", "--gen", current);
  assert.equal(real.status, 2, real.stdout + real.stderr);
  assert.ok(real.stderr.includes(`--gen ${current} is the current generation`), real.stderr);
  assert.doesNotMatch(real.stdout, /Preflight|Deploying|Tx:/);
  if (n > 1) {
    const older = run("--preflight", "--network", "asimov", "--gen", `${series}${n - 1}`);
    assert.equal(older.status, 2);
    assert.match(older.stderr, /is an earlier generation than the current/);
  }

  const fresh = run("--dry-run", "--gen", `${series}${n + 1}`);
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.doesNotMatch(fresh.stdout, /is the current generation|earlier generation/);
  // --no-config writes no generation name, so it needs none.
  assert.equal(run("--dry-run", "--no-config", "--start-id", "900001").status, 0);
  unchanged(before);
});

// The same rules when the config on disk is the Bradbury pair (generation b2, first id 100001).
test("with a Bradbury config: the next generation is b3, and a redeploy must start above the current first id", () => {
  const before = snapshot();
  const none = runWith(bradburyConfig, "--dry-run", "--network", "bradbury");
  assert.equal(none.status, 2);
  assert.ok(none.stderr.includes("the current generation is b2"), none.stderr);
  assert.match(none.stderr, /for example b3/);
  assert.match(runWith(bradburyConfig, "--dry-run").stderr, /for example s1/);

  const same = runWith(bradburyConfig, "--dry-run", "--network", "bradbury", "--gen", "b3");
  assert.equal(same.status, 2, same.stdout);
  assert.match(same.stderr, /--start-id 100001 is not above the current bradbury generation's first id \(100001\)/);
  assert.doesNotMatch(same.stdout, /export const/);

  const above = runWith(bradburyConfig, "--dry-run", "--network", "bradbury", "--gen", "b3", "--start-id", "200001");
  assert.equal(above.status, 0, above.stderr);
  assert.match(above.stdout, /export const GEN = "b3";/);
  assert.match(above.stdout, /export const FIRST_ID = 200001;/);

  const reused = runWith(bradburyConfig, "--dry-run", "--network", "bradbury", "--gen", "b2", "--start-id", "200001");
  assert.ok(reused.stdout.includes("--gen b2 is the current generation"), reused.stdout);
  const older = runWith(bradburyConfig, "--preflight", "--network", "asimov", "--gen", "b1");
  assert.equal(older.status, 2);
  assert.match(older.stderr, /is an earlier generation than the current b2/);
  // Another network than the one on disk has no generation to start above.
  assert.equal(runWith(bradburyConfig, "--dry-run", "--network", "studionet", "--gen", "s9", "--start-id", "101").status, 0);
  unchanged(before);
});

test("the studionet hint builds the twin of the current source, not the frozen 1.3 copy (R-06)", () => {
  const r = run("--dry-run", "--gen", "s3x");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /the contract asks for GenVM v0\.4 but studionet runs GenVM v0\.2/);
  assert.match(r.stdout, /tests\/direct\/twin\.py research\/outvoted-2\.0\/outvoted\.py/);
  assert.match(r.stdout, /--contract research\/outvoted-2\.0\/outvoted\.py/);
  assert.doesNotMatch(r.stdout, /for example research\/outvoted-1\.3/);
});

// R-05: the commands a reader is told to run are the ones that work for the GenVM v0.4 source.
test("README, spec and testnet guide describe the v0.4 source, the twin and the deploy commands", () => {
  const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
  const readme = read("README.md");
  assert.doesNotMatch(readme, /genvm-lint check contracts\/outvoted\.py/, "check cannot load the v0.4 SDK: run it on the twin");
  for (const said of [
    "genvm-lint lint contracts/outvoted.py", "tests/direct/twin.py", "npm run deploy:contract", "npm run deploy:site", "--network", "--preflight",
    "docs/testnet.md", "web/DEPLOY.md", "Nothing has been deployed", "# v0.4.0", ".env.example",
  ]) assert.ok(readme.includes(said), `README says ${said}`);
  assert.doesNotMatch(readme, /line 1 may be `# v0\.2\.16`/);
  const spec = read("docs/v2-spec.md");
  assert.doesNotMatch(spec, /Header: line 1 `# v0\.2\.16`/);
  assert.doesNotMatch(spec, /stored verbatim \(whitespace collapsed/);
  for (const said of ["`promise_limit`", "`maker_only`", "# v0.4.0", "_typed", "One check an hour"]) assert.ok(spec.includes(said), `spec says ${said}`);
  const testnet = read("docs/testnet.md");
  assert.doesNotMatch(testnet, /--contract research\/outvoted-1\.3/);
  assert.match(testnet, /tests\/direct\/twin\.py research\/outvoted-2\.0\/outvoted\.py/);
  // .env.example names the variable and holds no value.
  const example = read(".env.example").split(/\r?\n/).filter((l) => l && !l.startsWith("#"));
  assert.deepEqual(example, ["DEPLOYER_KEY="]);
  for (const f of [readme, spec, testnet, read(".env.example")]) assert.ok(!f.includes(String.fromCharCode(0x2014)), "no em dash");
});
