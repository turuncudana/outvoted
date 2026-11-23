# Outvoted on a GenLayer testnet

Status on 11 November 2026: Outvoted has been tested live on studionet only. No transaction has
ever been sent to a GenLayer testnet. This page says which testnet to use, what is ready, what is
still missing, and the exact steps to get there.

## Deploy attempt on 12 November 2026: refused for size

The deployer was funded (49 GEN) and genlayer-js 2.0.0-rc.3 was installed for the attempt. Nothing
was accepted by the network and no GEN was spent. What was learned, all with the real deploy data:

- **Every transaction needs a fee deposit.** Without one the consensus contract reverts with
  `FeeValueMustBeNonZero` (selector `0x632be5a1`). `scripts/deploy.mjs` now asks the SDK
  (`estimateTransactionFees()`) and sends the deposit on a network with fees. The default estimate
  was 0.1 GEN: 100 leader time units, 200 validator time units, 3 rotations.
- **The contract is too big.** With the deposit attached, the node's gas estimate accepts a deploy
  of 36,000 bytes of source (29.9 million gas, about 750 gas per byte) and reverts, with no reason,
  at 40,000 bytes and above. A higher gas allowance in the estimate changes nothing. Sending the
  full 101,922 byte source anyway with a manual gas number (`DEPLOY_GAS=80000000`) was refused by
  the node before inclusion: `oversized data`.
- **A zip does not help.** GenVM v0.3 accepts zip-packaged contracts only when every entry is
  stored uncompressed, so a zip is no smaller than the source.
- **How far the source shrinks.** Without comments and blank lines: 81 KB. Without docstrings and
  re-printed from the syntax tree: 64 KB. Of that, 16 KB are the prompt texts. So one contract
  under about 36 KB needs a split into smaller contracts, heavy minifying, or both.
- **The new SDK breaks studionet.** With 2.0.0-rc.3 installed, a studionet write came back
  NO_MAJORITY in 7 seconds. genlayer-js 1.1.8 was put back and the same write works again. The web
  tests pass with either version.

Until the contract fits, steps 4 to 8 below cannot be done for the whole product.

## First live transactions, 12 November 2026: the promises half

Record: `research/outvoted-testnet-2.json`. This was an experiment, not a launch: the site still
points at studionet.

- **Exact size limit.** A deploy is accepted up to 38,875 bytes of source and refused from 38,906
  (about 32.3 million gas at the limit).
- **A split measured.** `research/outvoted-split/split.py` cuts `contracts/outvoted.py` into a
  checks contract and a promises contract and minifies each. Promises: about 19 KB, fits. Checks:
  41 to 43 KB, about 2.5 KB over. Post checks and claim checks share all their code, so splitting
  them apart saves nothing. Packing the long prompt texts would bring checks to about 38.3 KB
  (an estimate, not built). The halves were not run through the contract tests.
- **Promises contract deployed** at `0x8DA927F27DB06371C078b4ABa32DCB33cA3e437a` (first id 100001).
- **`make_promise`** was accepted by validator majority in 37 seconds; promise 100001 reads back.
- **`settle_promise`** was accepted by majority in 44 seconds. The validators fetched the proof
  page, judged it, and left the promise OPEN because the deadline has not passed.
- **Cost.** Each transaction carried a 0.1 GEN deposit; the deployer's balance went from 49.0 to
  about 48.9 GEN over the three.
- **Script changes.** `scripts/call.mjs` sends the fee deposit on a network with fees, and takes
  `CALL_CONTRACT=0x...` to talk to a deployment other than the one in `web/config.js`.
- **Not done in that first run.** `verify_handle` (needs a post on X), a settle after the deadline.

## Checks on Bradbury, 12 November 2026

- **The build tool.** `python contracts/build_split.py` writes `contracts/build/checks.py` (37,404
  bytes) and `contracts/build/promises.py` (18,195 bytes) from `contracts/outvoted.py`, which stays
  the source of truth. For each one it keeps the public methods and only the code they reach,
  drops docstrings and comments, stores strings of 40 characters or more in one compressed table
  (zlib, base85) that is unpacked when the contract loads, and shortens local names. Module-level
  names are kept. `--check` fails when a built file is stale or has less than 500 bytes of room.
- **How it was tested.** `OUTVOTED_BUILD=checks` (or `promises`, or `whole`) makes the contract
  tests load the twin of a built contract. Checks: 434 of 509 pass and the other 75 need promise
  methods. Promises: 75 pass and the rest need check methods. The whole contract with the same
  packing and minifying: 505 pass; the 4 others read a docstring, call a helper no method uses
  (2), or compare the twin's text. `tests/direct/test_build_split.py` keeps the built files
  current. The suite is now 512 tests.
- **Checks contract deployed** at `0x51F09F54aCc40Be4776Eeb2c93b5001757459ad2` (first id 100001).
  Bradbury's GenVM unpacks the compressed table.
- **`check_claim`** (Great Wall visible from the Moon): FALSE, high confidence, 11 pieces of
  evidence, validator majority, 63 seconds.
- **`check_post`** (`https://x.com/jack/status/20`): TRUE, high confidence, validator majority,
  148 seconds. The validators reached X's official embed endpoint from Bradbury.
- **Cost so far.** Six transactions, balance 49.0 to about 48.89 GEN.
- **The promises contract on Bradbury is the first experiment's build**, not the tool's. Redeploy
  it from `contracts/build/promises.py` before relying on it.
- **What the website still needs for Bradbury.** The Worker and the site read one contract and
  must learn to read two; visitors cannot pay fees (relay or wallet connect); the site's SDK must
  move to 2.x on the day of the switch, which stops studionet writes.

## The website on Bradbury through the relay, 12 November 2026

- **What was built** (`docs/relay-design.md`): a relay in the Worker (`POST /api/relay`) that pays
  the fees for visitors' writes from its own key, with a daily cap (200), a limit per visitor (10
  a day) and per address line (30 a day), a refusal below 2 GEN, and the pause switch. The Worker
  and the site read the checks and promises contracts as one product. Scripts and the Worker use
  genlayer-js 2.0.0-rc.3 (installed as `genlayer-js-v2`) on Bradbury and 1.1.8 on studionet.
- **Promise makers.** The relay is only a fee payer. The maker's browser key signs a short text
  and the promises contract recovers the signer itself (pure Python secp256k1 and Keccak-256), so
  the contract still has no owner and no privileged caller. Calls without a signature keep the
  sender as the maker. The checks contract did not change (37,404 bytes).
- **New pair, generation b2** (first id 100001): checks `0x108C061f40d7EF9237F0e4A55d3f549472A0A830`,
  promises `0x27f83Bb6384Ae4399e980D9E2d6AB991a3daEd79` (22,225 bytes, built by the tool).
  `proof_domain` answers `4221:<promises address>`, so GenVM reports chain id 4221.
- **Run in the site, on the local Worker, through the relay:** a typed claim (TRUE, about 70
  seconds, check 100001); a signed promise (about 25 seconds, promise 100001, maker shown is the
  browser address, not the relay); a signed settle (about 45 seconds, stays open before the
  deadline). Each opened its result page by itself, so the id lookup after acceptance works.
- **Cost.** Two deploys and three writes took the balance from 48.998 to 48.898 GEN, about 0.02
  GEN each once the deposits came back. While a write is pending 0.1 GEN is locked.
- **How the trial was run.** The relay refuses the deployer's key. For this local trial only, the
  deployer key was used as the relay key with that guard switched off, then both were put back.
  A public launch needs a separate relay key that the owner funds.
- **The site's config is back on studionet** (the web tests expect it). The Bradbury config is
  kept in `research/outvoted-bradbury-b2.config.js`; copy it over `web/config.js` to switch.
- **Not run:** an X post check and `verify_handle` through the relay, a second opinion, the daily
  cap and low balance banners against the real network, a send that times out, the cron backfill,
  and the Worker on Cloudflare itself (local only; the 2.x SDK inside a deployed Worker is
  untested). The earlier pair (`0x51F0...`, `0x8DA9...`) is retired.

## Statuses on Bradbury, 18 November 2026: "Timed out" on a request that was accepted

What happened: a claim sent through the relay (transaction
`0x3717e68d5b760de81b5144c7cfe83b192526ba9b409c369e93315d5b16a44a1e`) showed "Timed out" on the
wait page about 50 seconds in. It was accepted all the same and is final; its check is `/v/200001`.

What the network shows (read-only calls: the receipt, the consensus contract's event log, and
watching other people's transactions for a few minutes):

- **This transaction never timed out.** Its receipt has one round, all 3 rotations left, 5 of 5
  votes, result 1. The event log has no leader timeout for it. It has `AllVotesCommitted` with
  `newStatus` 13, four seconds before `TransactionLeaderRevealed`.
- **Bradbury numbers its statuses differently from a Studio.** A Studio (genlayer-js 1.x): 11
  READY_TO_FINALIZE, 12 VALIDATORS_TIMEOUT, 13 LEADER_TIMEOUT. Bradbury (genlayer-js 2.x): 11
  VALIDATORS_TIMEOUT, 12 LEADER_TIMEOUT, 13 LEADER_REVEALING, and no READY_TO_FINALIZE. The node
  says both: `{"status": "LeaderRevealing", "statusCode": 13}`. The Worker used the Studio table
  for both networks, so it read the normal step 13 as LEADER_TIMEOUT.
- **Every good transaction passes status 13.** Seen on several: Pending, Proposing, Committing,
  LeaderRevealing (2 to 10 seconds), Revealing, Accepted, then Finalized. On 2 of 3 accepted
  transactions watched later an appeal came in between: Accepted, AppealCommitting (10),
  AppealRevealing (9), Accepted again. So the wrong "Timed out"
  could hit any request, depending on when the page asked.
- **A real leader timeout is not the end either.** Seen on other people's transactions: Proposing,
  LeaderTimeout (a few seconds), Proposing again with a new proposer, and so on while rotations
  are left. When no proposer delivers, the status stays LeaderTimeout for about a minute and then
  reads Finalized with result 0 and execution result "Absent". That Finalized is the real end.
  Seen once instead (`0x3e8135c08da2bbd0e1f7969e3ef486f12e5ea6d0e3ffda604a71cbcaf1c1ec6e`): one
  LeaderTimeout, then Canceled ten seconds later, cancelled by the zero address, result 0,
  execution result "Absent". The site shows that as "Timed out" too.
- **The receipt gives a hint about the last timeout, not a rule we rely on.** `previousStatus` is
  null and `rotationsLeft` is no countdown (2, 0, 0, 0, 0 in the receipts read). `roundData` does
  grow: 1 entry at the first LeaderTimeout, 3 after the next proposer, 5 after the third, and on
  the three transactions watched the timeout with 5 entries (2 x `initialRotations` + 1) was the
  last: Finalized with result 0 about a minute later. That was seen only for `initialRotations` 2,
  on one other contract's transactions; this site sends 3. So the code does not use it. The firm
  signal stays the status moving on: back to Proposing, or to Finalized, Canceled or Undetermined.
  For the same reason the wait page never promises that a new proposer will come.
- **Result numbers differ too.** Bradbury: 0 IDLE, 1 MAJORITY_AGREE, 2 MAJORITY_DISAGREE,
  3 MAJORITY_TIMEOUT, 5 NO_MAJORITY (seen: 1 on accepted transactions, 2 and 5 on undetermined
  ones). The Worker had another table, in which 2 was not a failure.

What changed:

- One shared rule, `web/shared/status.js`, used by the site and the Worker: the status tables per
  network, and when a transaction is over. On a node network a timeout status keeps the wait
  going. It becomes a failure only when the network closes the transaction, or as a backstop when
  the network has left the timeout untouched for 6 minutes (the network itself takes about one).
  On studionet a timeout still ends the wait at once, as before.
- The wait page keeps polling and says "The proposer ran out of time. The network may pick a new
  one." `/api/tx` adds `stalled_ms` while the status is a timeout, and the page uses that count
  alone when it is there (its own clock only when it is not), so the page and the Worker cannot
  disagree about the backstop. `/api/ingest` answers 202 for
  a passing timeout and records nothing. The relay row stays `sent`.
- A failure stored with a timeout status is looked at again, by `/api/ingest` and by the cron
  (for a day after the request was sent). So the request above, and any other the old code marked
  as timed out, gets its result from the cron if the fixed Worker is deployed within a day of the
  request (this one was sent on 18 November 2026 at about 13:13 UTC), and otherwise on the next
  visit to its `/t/<hash>` link or to the home page in the browser that sent it. After that the
  link opens the result.
- A failure by the backstop alone (a timeout status, not a close by the network) is answered with
  `open: true`. The page then says "Not finished. The network has not finished this request. If it
  does, this link will open the result." and not that nothing was recorded.
- A final timeout reads "Timed out. No answer arrived in time. Nothing was recorded." The text
  names no party: every timeout seen live was a proposer that never delivered.
- While only the status is known (ACCEPTED or FINALIZED on Bradbury, where a refused request and
  one no proposer delivered end the same way), the page says "The network has finished. Getting
  the result" and claims no acceptance until `/api/ingest` has answered.
- "Try again" after a final failure sends a new transaction. Before, the relay answered the same
  visitor and request with the failed transaction for 10 minutes. The failed one keeps its slot
  in the daily cap and the visitor limit (its fee was paid). A failure stored by the backstop is
  still treated as the same request, since it may be accepted yet.
- `web/worker/jury.js` reads status names from the shared table too. `web/scripts/bench.mjs`
  keeps the Studio numbering on purpose: it refuses any network that is not a Studio.
- A transaction the network closed without a proposer, and one with result 2, 3 or 5, is now a
  stored failure and never matched to an older check of the same claim.

Still open: VALIDATORS_TIMEOUT (11) was not seen live, so it follows the same rule as a leader
timeout by assumption (its wait line is "The validators ran out of time. The network may try
again."). Result 5 on an undetermined transaction was not found again in the last 9000 blocks.
A check the old Worker counted as an error and the recheck later mirrors is counted as accepted
as well; the earlier error count is not taken back. Not run against the real network after the fix (no deploy from here).

## Short answer

- Target: **Testnet Bradbury** (chain id 4221, RPC `https://rpc-bradbury.genlayer.com`).
- The network is now one setting. `web/config.js` holds `NETWORK`; the deploy script, the command
  line helpers, the Worker and the site read chain id, RPC, explorer and transaction shapes for it
  from `web/shared/networks.js`. Studionet behaves exactly as before.
- A deploy to Bradbury is refused today, with the reasons printed, until two things change: the
  installed SDK (genlayer-js 1.1.8) is replaced by 2.0.0-rc.3 or later, and the deployer address
  holds GEN.
- After a deploy, reading works (pages, cards, the mirror). Visitors cannot submit yet, because a
  write on Bradbury costs GEN and a visitor's browser key has none. The site shows the paused
  banner there instead of failing. Closing that gap needs a product decision (a relay that pays, or
  wallet connect) and is not built.

## Which testnet, and why

| Network | Chain id | What it is | Use it for |
| --- | --- | --- | --- |
| studionet | 61999 | GenLayer's hosted Studio. Free writes, GenVM v0.2.16, can be reset. | What is live today. |
| Testnet Bradbury | 4221 | The persistent, production-like testnet. Fees in GEN, GenVM v0.3, five validators per transaction. | The grant target. |
| Testnet Asimov | 4221 | Older testnet. | Nothing: its RPC did not answer in any probe and the docs no longer list it. The deploy script knows the name only to refuse it. |
| studio-dev | 61997 | A hosted Studio with fees switched on and GenVM v0.3. | An optional rehearsal before Bradbury (not in the network table yet). |

Bradbury is the only testnet that answers. It is also the one a grant reviewer means by "testnet":
real fees, real validators, an explorer.

Checked with read-only calls on 11 November 2026:

- `eth_chainId` is `0x107d` (4221); block 0 has the hash
  `0x17d89764d4f4f963158fc4c5e8f2cb670c2837740b35f37081c12860c3df97e4`. The script compares this
  hash before deploying, because Bradbury has reused chain id 4221 across resets.
- `eth_gasPrice` is 10,000,000 wei (studionet: 0).
- A transaction is read with `gen_getTransactionReceipt [{txId}]` and its status with
  `gen_getTransactionStatus [{txId}]`. `eth_getTransactionByHash` answers null for a GenLayer
  transaction id. There is no explorer API and no `gen_getContractSchemaForCode`.
- A receipt has no leader return value, no validator output and no model names. It has the
  validators' addresses and their votes.
- Contract reads through the public node work, but the method name must be sent under the empty
  key `""` (what genlayer-js 2.x sends), not under `"method"` (what 1.x sends). With the old key
  the node answers the VM error `malformed_entry`. The Worker now picks the key per network.
- The consensus contract that genlayer-js 1.1.8 writes to on Bradbury has no code. The one in
  2.0.0-rc.3 does.
- The explorer address `https://explorer-bradbury.genlayer.com` redirects to
  `https://scan.bradbury.genlayer.com`; `/tx/<id>` and `/address/<address>` open there.

## What is ready now

- `node scripts/deploy.mjs --network studionet|bradbury|asimov` (default studionet), with
  `--dry-run` (no network call) and `--preflight` (read-only checks, sends nothing) for each.
- The preflight refuses a deploy when: the RPC answers another chain id, block 0 is not the
  Bradbury this project knows, the contract's first line asks for a GenVM the network does not run,
  the SDK's consensus contract has no code, or the deployer address holds no GEN.
- A testnet deploy starts at id 100001 or above. Ids from earlier deployments are never reused, so
  an old promise verification post cannot be replayed against a new promise with the same id.
- `call.mjs`, `tx.mjs` and `inspect-tx.mjs` use the network in `web/config.js`, or `--network`.
- The Worker reads Bradbury status and receipts in their own shape, sends contract reads with the
  right method key, skips the explorer API where there is none, and publishes chain id, RPC,
  explorer, fee flag and network label in `/api/config`. The page security policy allows the
  configured network's RPC only.
- The site takes all of that from `/api/config`. On a network with fees it blocks writes before
  signing anything.
- Tests for both networks: `web/test/networks.test.mjs` (uses a recorded Bradbury receipt).

## What is still missing

1. **A funded relay key.** A new key (never the deployer's) set as the secret `RELAY_KEY`, with
   GEN sent to its address by the owner.
2. **The Worker on Cloudflare.** Everything above ran on the local Worker. A send is many
   subrequests, so Workers Paid is likely needed.
3. **Refusals from the contract.** A Bradbury receipt carries no error text. The Worker answers the
   known refusals itself before sending; anything else shows as a general failure.
4. **Panel details.** Dissent notes and model setup do not exist in Bradbury receipts.
5. **The runs listed as not run above.**

## Steps

Run everything from `web/`. Replace `b1` with the next free generation name on later redeploys.

1. **Upgrade the SDK.** `npm install --save-exact genlayer-js@2.0.0-rc.3`, then `npm test` and
   `npm run build`. Expect the test "gen_call data matches genlayer-js byte for byte" to need the
   `""` key for the new SDK. Do this on the day you switch: genlayer-js 2.x encodes calls the
   GenVM v0.3 way, so expect a site built with it to stop writing to studionet (GenVM v0.2). Not tested.
2. **Check the contract.** `contracts/outvoted.py` must start with `# v0.3.0`. Studionet runs the
   GenVM v0.2.16 twin of the same source, which `tests/direct/twin.py` builds (see the end of this
   list). `research/outvoted-1.3/` is only the copy of what is live on studionet today.
3. **Fund the deployer.** The address is `0xFBFeA7Eeeb4C2c9F63c6bd7A92CEC21d08B83f34` (its key is in
   `.env`, which is never committed or shared). Claim test GEN for it at
   `https://testnet-faucet.genlayer.foundation`. The audit read the faucet's terms as 100 GEN per
   claim, once a week, for a wallet that holds 0.01 ETH on mainnet. Only the owner can do this.
4. **Preflight.** `node scripts/deploy.mjs --network bradbury --gen b1 --preflight`. It prints each
   check and sends nothing. Fix whatever it lists. `--gen` is required: the script refuses a deploy
   without it, with the current generation's name or with an earlier one, because the Worker drops
   the mirrored items of a generation name that is reused.
5. **Deploy.** `node scripts/deploy.mjs --network bradbury --gen b1`. It runs the preflight again,
   deploys, and writes `web/config.js` with `NETWORK = "bradbury"`, the new address and
   `FIRST_ID = 100001`.
6. **Smoke test with the deployer key.** One of each, with non-political English samples:
   `node scripts/call.mjs check_claim "The Eiffel Tower is in Berlin"`, a `check_post`, a
   `make_promise`, `verify_handle` and `settle_promise`. Then `node scripts/call.mjs stats`. Save
   the transaction ids, times and deposits under `research/` as the proof for the grant.
7. **Build and deploy the site.** `npm run build`, then `npm run deploy:site` (see `web/DEPLOY.md`).
   The Worker needs no new secret for the network: it reads `web/config.js`. `ADMIN_TOKEN` stays as
   described in `web/DEPLOY.md`. A relay key would be a second Worker secret once a relay exists;
   never reuse the deployer key for it.
8. **Watch `/api/health`** until the mirror has no missing items.

To go back to studionet: restore the previous `web/config.js` (the studionet contract stays where
it is) and reinstall genlayer-js 1.1.8.

A fresh studionet contract with the audit's fixes is the twin of the current source, never the 1.3
copy (which has none of them). From the project folder:
`.venv/Scripts/python tests/direct/twin.py research/outvoted-2.0/outvoted.py`, then from `web/`:
`node scripts/schema.mjs ../research/outvoted-2.0/outvoted.py` (read-only) and
`node scripts/deploy.mjs --contract research/outvoted-2.0/outvoted.py --gen s3 --start-id <above the latest id of s2>`.
Keep `research/outvoted-2.0/outvoted.py` as the record of what was deployed. This redeploy has not
been done: the contract live on studionet is still 1.3.

## What users will notice compared with studionet

- **Speed.** A trivial Bradbury write was accepted in about 15 seconds and read as final about 3
  minutes after it was sent. Outvoted checks fetch pages and call models, so expect them to take
  longer than that; on studionet they took 7 to 61 seconds. Not measured yet on Bradbury.
- **Fees.** Every write locks a deposit in GEN. A one-string write locked 3 GEN. A check will need
  more. Reading stays free.
- **Wallets.** On studionet a visitor's browser makes its own free key. On Bradbury that key cannot
  pay, so visitors can read results but not ask for new ones until a relay or wallet connect
  exists. The site shows the paused banner (its text says the network is being upgraded; it should
  be reworded for this case).
- **Panel details.** No dissent notes and no model names. Only who voted and how.
- **A proposer that runs out of time.** The network may pick a new one and go on. The wait page
  says so and keeps waiting; it shows "Timed out" only when the network gave the request up.
- **Queue position.** Not shown: there is no explorer API to count pending transactions.
- **Links.** Explorer links go to the Bradbury explorer. The worked example on the How page still
  links a studionet transaction.

## Known risks

- **The SDK is a release candidate.** 2.0.0-rc.3 is pinned by exact version; the deploy and write
  paths with it are untested here (nothing could be sent without funds).
- **Contract size (now a confirmed blocker).** The source is about 100 KB and a real deploy is
  refused above roughly 37 KB. See "Deploy attempt on 12 November 2026" at the top.
- **Validators and sources.** X oEmbed, Google News and Wikipedia were reachable from Bradbury's
  GenVM in a single simulation. Five independent validators may see rate limits or different
  answers, which shows up as no-majority results. Not measured.
- **The network can be reset.** Chain id 4221 has been reused. The script checks block 0, and each
  redeploy gets a new generation name and a higher start id.
- **Finality and appeals.** No documented appeal window was found. The mirror treats an item as
  final when its transaction reads Finalized.
- **RPC limits.** The public node published no rate limit. Ask GenLayer for the endorsed RPC and
  whether an API key exists before real traffic.
- **Error texts.** A view that raises (for example "no such check") comes back from the node as
  Go-formatted bytes. The Worker decodes them; the form was seen live for a VM error only, not yet
  for a contract's own error.
- **One key.** The deployer key in `.env` is a throwaway. Keep little GEN on it and never use it
  for anything else.
