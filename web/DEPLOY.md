# Deploying the website

The website is one Cloudflare Worker with its static files and a D1 database (the mirror of the
contract). The contract is deployed separately (`npm run deploy:contract`, which rewrites
`config.js`); this page is about the site only. All commands run from `web/`.

Local development uses the top of `wrangler.toml`. The public site uses `[env.production]`.

## Once, before the first deploy

1. Log in: `npx wrangler login` (your Cloudflare account). Put the account on Workers Paid before
   announcing the site: share cards need it, see "Share cards and the CPU limit" under "Limits".
2. Create the database: `npx wrangler d1 create outvoted`. Paste the id it prints into
   `database_id` under `[[env.production.d1_databases]]` in `wrangler.toml`.
3. Set the address. In `[env.production.vars]` set `SITE_ORIGIN` to the public origin
   (`https://your-domain`, no trailing slash). In `[env.production]` uncomment `routes` and put the
   same host there as a custom domain. The domain must be on your Cloudflare account.
4. Set the admin secret: `npx wrangler secret put ADMIN_TOKEN --env production`. Use at least
   32 random bytes, for example the output of `openssl rand -base64 32`. Keep it in a password
   manager. It is never written to a file in this folder.
5. Optional: put a contact address in `CONTACT_EMAIL` in `shared/copy.js`. The privacy and terms
   pages show it next to the Report link.
6. In the Cloudflare dashboard, add rate limiting rules for the zone (Security, WAF, Rate limiting
   rules). Suggested, per IP: 20 requests a minute on `/api/ingest` and `/api/queue`, 10 a minute on
   `/api/admin/*`, 10 a minute on `/api/report`, 120 a minute on `/og/*`, and 300 a minute on
   everything else. The Worker has its own budgets (per isolate), these rules are the per-visitor
   layer in front of them. On a network with fees add the rule for `/api/relay` too (6 a minute
   per IP, method POST; see "The limits" under "Testnet Bradbury").
7. In the Cloudflare dashboard, turn on **Always Use HTTPS** for the zone (SSL/TLS, Edge
   Certificates). The Worker redirects plain http itself (301 for GET and HEAD, and it refuses a
   POST over http), but the static files that skip the Worker (`/js/*`, `/fonts/*`,
   `/styles.css`, the images) are served by Cloudflare directly, and only this switch covers
   them. Check: `curl -sI http://your-domain/styles.css` must answer 301 with an https location.

`npm run deploy:check` tells you which of steps 2 and 3 are still open. It changes nothing.

## Every deploy

```bash
npm ci                 # exact versions from package-lock.json
npm run deploy:site    # preflight, tests, build, D1 migrations, wrangler deploy --env production
```

`deploy:site` stops before uploading anything when `wrangler.toml` still holds a placeholder, when
a test fails, or when the `ADMIN_TOKEN` secret is missing. `node scripts/deploy-site.mjs --dry-run`
does everything except the migrations and the upload.

**Never deploy with a bare `npx wrangler deploy --env production`.** The check that the private
word list is the one being bundled lives only in `scripts/deploy-site.mjs`. Wrangler on its own
bundles whatever `web/shared/blocklist.js` the last `npm test` or `npm run build` generated, and on
a machine without `web/shared/blocklist.private.js` (a second computer, a fresh clone) that is the
made-up example list: the public feed would then filter nothing real. On a new machine, first copy
your private list into place, then run `npm run deploy:check`.

## After the first deploy: fill the mirror

The cron runs every 2 minutes. It reads the contract's counts, mirrors missing items 20 at a time
and finds each item's transaction (for the panel's votes) 3 at a time. On a contract that already
has items, wait until the mirror is complete before announcing the site:

```bash
node scripts/admin.mjs https://your-domain health
```

`ok` must be `true`, and `missing_checks` and `missing_promises` must be 0. Cards fetched before an
item's votes are mirrored show "Checked by GenLayer validators" instead of the vote line; they
refresh by themselves once the votes are known.

## Smoke checklist

Open or fetch each of these on the public address:

| What | Expect |
|---|---|
| `/` | The home page, with the footer's contract line naming the right network |
| `/v/1` (or the newest check) | The result page; view source has `og:image` and `canonical` on your domain |
| `/og/v/1.png` | A 1200x630 card whose footer shows your domain |
| `/promises`, `/how`, `/stats`, `/privacy`, `/terms` | Each has its own title |
| `/nope` | Status 404 |
| `curl -sI http://your-domain/` and `curl -sI http://your-domain/styles.css` | 301 to the https address (the second one needs "Always Use HTTPS") |
| `curl -s -X POST http://your-domain/api/report` | 403 `https_required` (or Cloudflare's own redirect) |
| `/sitemap.xml`, `/robots.txt` | Links on your domain |
| `/api/health` | `{"ok": true, ...}` |
| `curl -sI https://your-domain/ \| grep -i content-security-policy` | A policy with `frame-ancestors 'none'` |
| The workers.dev address, if you know it | Not reachable (`workers_dev = false`) |
| Paste `/v/1` into X's post box and into WhatsApp | The card shows as a large image |
| One real check from a phone | The wait page, then the result |

Also run Lighthouse (mobile) and an accessibility check (axe) on `/`, a check page, a promise page
and `/promises`, and look at one page in dark mode on a real phone. These were not done from code.

## Operating

All of these need `ADMIN_TOKEN` in the environment (never as an argument):

```bash
node scripts/admin.mjs https://your-domain reports        # what visitors reported, newest first
node scripts/admin.mjs https://your-domain queue          # checks and promises the automatic rule does not list, not decided yet
node scripts/admin.mjs https://your-domain approve v 12   # list it in the feed and sitemap, whatever the rule says
node scripts/admin.mjs https://your-domain unlist v 12    # keep it off the feed and sitemap; its page and link stay
node scripts/admin.mjs https://your-domain auto v 12      # forget the decision: the automatic rule decides again
node scripts/admin.mjs https://your-domain hide v 12 private_person
node scripts/admin.mjs https://your-domain unhide v 12
node scripts/admin.mjs https://your-domain pause on       # stop new checks and promises, show the banner
node scripts/admin.mjs https://your-domain pause off
```

The same routes over HTTP: `GET /api/admin/reports`, `GET /api/admin/queue`,
`POST /api/admin/review {kind, id, state: "approve"|"unlist"|"auto"}`, `POST /api/admin/hide|unhide {kind, id, reason}` and `POST /api/admin/pause {paused: true|false}`,
each with `Authorization: Bearer <ADMIN_TOKEN>`. `review` answers 400 and changes nothing when
`state` is sent empty or misspelled; only a request with neither `state` nor `reviewed` approves
(the older `review v 12` command).

What the public lists show (the "Latest checks" feed and the sitemap) is decided automatically
(`web/shared/listing.js`). A check is listed when its answer is final and is True, False or
Misleading, it cites at least three sources, its claim holds no slur or abusive word, and fewer
than two different visitors have reported it. A promise is listed unless its text is abusive or
two different visitors reported it. An
item that is not listed keeps its page and its link; the page only asks search engines not to
index it. Your decision always wins over the rule: `approve` lists an item, `unlist` keeps it
off the lists, `auto` gives the decision back to the rule, and `hide` removes the item
everywhere, approved or not. `queue` shows the final checks and the promises the rule left out
and you have not decided yet, each with the reason (`verdict`, `sources`, `language` or
`reported`; for a promise only the last two); visitors never see the reason. Only items the site
serves are shown, so the path in each line is the item the next command acts on. Reports are deleted after their retention period, and a reported item that
you neither approved nor unlisted may be listed again then.

Details of the rule that matter when you read the queue:

- Sources are counted as distinct pages (http or https, www, a trailing slash, a fragment and
  tracking parameters make no difference), and only one of the three may be a link the requester
  supplied. The others have to be sources the check found itself.
- The word list is private. `web/shared/listing.js` holds only the matching logic; the words are
  in `web/shared/blocklist.private.js`, which is git-ignored and exists only on your machine (keep
  a backup: it is not in the repository). `npm run build` and `npm test` copy it to the generated
  `web/shared/blocklist.js` that the Worker bundles; a clone without it gets the harmless
  `web/shared/blocklist.example.js` instead. `npm run deploy:site` (and `deploy:check`) refuses to
  go on when the private list is missing or the example would be bundled, so always deploy with
  that script, never with a bare `wrangler deploy`. Before a push, `npm run blocklist:audit`
  proves that no listed word is in a file that would be published.
- The word list leans towards blocking. A neutral claim that quotes a listed word, or uses one in
  another sense (a title, a surname, a dish), shows in the queue with `language`; `approve` lists
  it. A word that mixes English letters with look-alike letters of another alphabet counts as abuse.
- It takes reports from two different reporters (`LIST_REPORTS_TO_UNLIST` in
  `web/shared/listing.js`) to take an item off the lists until you decide. One report alone
  changes nothing a visitor sees and does not put the item in `queue`, so read `reports` as
  well: it shows every report, with how many reports and how many different reporters the item
  has. For `reported` rows in `queue`, `approve` puts a wrongly reported item back and later
  reports no longer move it.
- A reporter is one line: an IPv4 address or an IPv6 /64, stored only as a hash that changes
  every day. Changing the browser, or the address inside a /64, does not make a second reporter.
  Because the hash changes every day, reporters are counted inside one UTC day and the highest
  single day is what counts: the same line reporting the same item day after day stays one
  reporter and never takes it off the lists alone. The limits of this: two different people who
  report the same item on two different days count as one (read `reports`, it shows every
  report); everyone behind one shared address (an office, a mobile carrier) counts as one; and
  one person with two networks (home and phone) on the same day counts as two. One line can send
  10 reports a day, so two lines together can take at most 10 items off the lists a day. If someone abuses this from many addresses, approve the items and
  add a rate limit rule for `/api/report` (step 6 above).

After the deploy that adds migration `0006_listing.sql`, the rows already in D1 have no answer
from the rule yet, so the feed and the sitemap show only items approved earlier until the next
cron run (every 2 minutes) computes them, 500 rows per run. Nothing needs to be done by hand.
When the rule or the word list (`web/shared/blocklist.private.js`) changes, raise `LISTING_RULE` in `web/shared/listing.js`: the
cron then recomputes every row the same way. Migration `0007_listing_index.sql` adds the index
that keeps this check from reading the whole table on every run.

A check stays off the lists while it is provisional. The cron settles that: it asks the network
about the transaction, and when the network does not know the transaction at all (after a reset
of the test network, for example) the check counts as final one hour after it was made.

Takedown routine: read the reports once a day. A report about a private person, harassment or
illegal content: hide first, then look closer. Hiding answers 410 on the page, swaps the card for
a grey one and lists the removal on `/removed`. The record on GenLayer's network cannot be changed.

Monitoring: point an uptime monitor at `/api/health` (it answers 503 when the cron has not run
for 10 minutes or the contract's counts are older than 15). Logs are kept by Workers Logs
(`[observability]` in `wrangler.toml`): search for `"errors":[` with a non-empty list in the cron
lines, for `card_error`, `gen_call_refused` and `lookup_refused`.

Retention: visit counts are deleted after 90 days and reports after 365 (the cron does it; the
privacy page states both numbers, from `RETENTION` in `shared/copy.js`).

## Rollback

`npx wrangler rollback --env production` returns to the previous Worker version at once (static
files included). The database is not rolled back; migrations only add things, so an older Worker
keeps working. A Worker from before the listing rule does not keep the listing flag up to date
for the items it stores; after you deploy the current version again, the cron goes round the
table (100 rows per run, so about 3,000 an hour) and corrects those flags by itself. The cron
line in the logs shows the count as `relist_fixed`. If something is wrong with new requests rather than with the site, pause them
first (`pause on`): pages and cards keep working from the mirror.

## A new contract

`npm run deploy:contract` deploys the contract and rewrites `config.js`. Give every redeploy a new
generation name and a start id above the old latest id (see the README, "Generations and old
links"), then deploy the site again. The cron notices the new generation and mirrors it.

## Testnet Bradbury: two contracts and the relay

On studionet nothing in this section applies: one contract, free writes, the visitor's browser
signs. On Testnet Bradbury every write locks a fee deposit in GEN and visitors have none, so the
Worker sends their requests and pays (the relay). The design is `docs/relay-design.md`.

### The SDKs

Two versions are installed side by side and nothing has to be swapped: `genlayer-js` (1.1.8) for
studionet and the browser, and `genlayer-js-v2` (the npm alias of `genlayer-js@2.2.0`) for
everything that writes to Bradbury: the Worker's relay, `scripts/deploy.mjs` and `scripts/call.mjs`.
The scripts pick by network. The browser bundle never holds the 2.x SDK (`npm test` checks it).

The 2.x version is pinned exactly, and it matters which one: the SDK carries the addresses of the
testnet's consensus contracts, and GenLayer redeploys those on the same chain (2.0.0-rc.3 wrote to
"Phase 2", which the network left on 24 November 2026; 2.1.0 and later write to "Phase 3"). A
write sent with the wrong version is accepted by the chain and never processed. The preflight
below compares the SDK's address with what the network's AddressManager names and refuses on a
mismatch. To move to a newer SDK: `npm install --save-exact genlayer-js-v2@npm:genlayer-js@<version>`
in `web/`, then `npm test` and the preflight.

### Two endpoints

Since Phase 3 Bradbury has two: the GenLayer node (`rpc` in `web/shared/networks.js`, every read,
`gen_*` methods) and the chain RPC (`rpc_send`, where a signed transaction goes; the node refuses
`eth_sendRawTransaction`). The scripts and the relay pick the right one by themselves. The page's
`connect-src` names only the node: a browser never sends on Bradbury.

### Deploy the pair

On Bradbury the product is two contracts built from the one source, because one contract is above
the network's size limit. From the project root, build them and check them:

```bash
PYTHONUTF8=1 .venv/Scripts/python -W ignore contracts/build_split.py
PYTHONUTF8=1 .venv/Scripts/python -W ignore contracts/build_split.py --check
```

Then, from `web/` (replace `b5` with the next free generation name, and give a first id above the
one of the generation it replaces: b4 started at 300001, so b5 starts at 400001):

```bash
node scripts/deploy.mjs --network bradbury --gen b5 --start-id 400001 --dry-run     # prints the plan, sends nothing
node scripts/deploy.mjs --network bradbury --gen b5 --start-id 400001 --preflight   # read-only checks, sends nothing
node scripts/deploy.mjs --network bradbury --gen b5 --start-id 400001               # deploys both, writes config.js
```

The preflight signs nothing and sends nothing. It checks the chain id and block 0 of both
endpoints, that the SDK writes to the consensus contract the network's AddressManager names, that
the network's GenVM loads each built file, a simulated deploy of each file in the network's GenVM,
the fee deposit and gas the real deploy needs, and the deployer's balance. A real deploy runs the
same checks first and sends only when all of them pass.

The run deploys `contracts/build/checks.py`, then `contracts/build/promises.py`, both with the same
first id, and writes `config.js` with `CONTRACT` (checks), `CONTRACT_PROMISES` (promises) and
`DEPLOYER` (the deployer's public address). It refuses to send when a built file is missing, above
38,875 bytes, older than `contracts/outvoted.py`, or when `build_split.py --check` fails. On Phase 3
each deploy carries a deposit of 0.004 GEN (nearly all refunded) and under 0.001 GEN of gas.

When a deploy does not succeed, for whatever reason (decided without success, the SDK's "would
revert" refusal, an RPC error, a wait that timed out), the script ends with the same closing lines:
whether a transaction was sent, what is known about it, whether it is safe to run again, and the
full command that finishes the pair without deploying the first half again (`--checks 0x...` or
`--promises 0x...` with the same `--gen` and `--start-id`). `config.js` is written only when both
contracts exist. Read those lines before running anything again:

- "Nothing was sent" or "It is safe to run again": run the command it prints.
- "Do NOT run the deploy again yet": a transaction left and its outcome is not known. Look at it
  with the command it prints (`node scripts/tx.mjs 0x<GenLayer id>`, or `node scripts/tx.mjs --evm
  0x<EVM hash>` when only the chain's hash is known). `FINISHED_WITH_RETURN` means the contract
  exists and its `recipient` is the address to pass with `--checks` or `--promises`.

Every real run also appends what it does, as it does it, to
`research/deploys/<network>-<gen>.jsonl` (git-ignored, no key in it): the deployer's nonce before
each deploy, the EVM hash at the moment of the broadcast, the GenLayer transaction id, each new
address and how a failure ended. The next run reads it and refuses to deploy a half that is already
deployed, or whose last attempt may still land; `--ignore-record` overrides that once you know.

Afterwards: `node scripts/call.mjs proof_domain` must print `4221:<the promises address in lower
case>`. If the chain id differs, set the Worker variable `PROOF_CHAIN_ID` to the number it prints.
`node scripts/call.mjs stats` reads both contracts and prints one merged object.

Then `npm test` and `npm run deploy:site`. Switching the site to the new generation is that config
change and nothing else: the Worker closes the old generation at its last id, keeps serving its
items from the mirror, and lists, looks up and writes only on the new one.

### When the network is redeployed under the site

GenLayer can replace Bradbury's contracts on the same chain (it did on 24 November 2026;
`docs/testnet.md` has the record). The node then answers `contract not found` for our contracts.
What the site does by itself, within one cron run (2 minutes):

- `/api/health` answers 503 with `"reason": "contract_missing"` (a network that only fails to
  answer is `"stats_stale"`), and `/api/config` carries `"contract_missing": true`;
- the pages show "GenLayer's test network is being upgraded, so new requests are paused" and the
  forms are disabled; `POST /api/relay` answers 503 `maintenance` and pays nothing;
- every mirrored item keeps its page, card and vote tally; the cron asks the chain once per run
  and logs `{"contract_missing":[...]}` once.

What the owner does: read the newest section of `docs/testnet.md`, check GenLayer's networks page
(`https://docs.genlayer.com/developers/networks`) for new endpoints, addresses and the contract
header, update `web/shared/networks.js` and the SDK pin if they moved, run the preflight for the
next generation name, deploy the site as it is (`npm test`, `npm run deploy:site`: this puts the
honest banner up and closes the relay with whatever Worker was live before), deploy the pair, then
deploy the site again with the new `config.js`.

Items of the retired generation stay readable from the mirror for good. Once the generation is
marked gone they are served with `archived: true` and link the chain explorer's page of their
contract instead of a transaction page the GenLayer explorer no longer has. Three things mark it:

- the cron, when the current generation's contract is not found (it then marks every generation of
  that network);
- the cron's look at closed generations of the current network: at most two `stats` reads a run,
  newest generation first, each generation once a day. This is what marks the old generations when
  the pair was deployed before any Worker that knows `contract not found` ran with the old config
  (with only the first rule they would never be marked: every old id is mirrored, so no visitor
  read reaches the chain). With four old generations it takes two cron runs, about four minutes;
- a visitor's read of an old id that is not in the mirror.

So either order of "site" and "pair" ends in the same state. After the last site deploy, check an
old item (`/api/v/<an old id>` must carry `"archived": true` within a few minutes).

### The relay key

1. Make a fresh key for the relay. Never the deployer's key: the Worker refuses to relay when the
   key's address equals `DEPLOYER` in `config.js`. Never a key that holds anything of value.
2. Fund its address from the faucet (`https://testnet-faucet.genlayer.foundation`). Only the owner
   can do this. On Phase 2 each request locked about 0.1 GEN while it ran and cost about 0.02 GEN;
   on Phase 3 the SDK's default deposit is 0.004 GEN (the real cost of a check there is not
   measured yet).
3. Store it as a Worker secret: `npx wrangler secret put RELAY_KEY --env production`. It is never
   written to a file in this folder. For local development the owner fills the `RELAY_KEY=` line in
   `.dev.vars` (see `.dev.vars.example`).

Without the secret the site still deploys, read only, with the banner "New requests are switched
off on this site for now." `deploy:site` prints a warning in that case.

### The limits

Variables in `wrangler.toml` (`[vars]` and `[env.production.vars]`):

| Variable | Default | Meaning |
|---|---|---|
| `RELAY_DAILY_CAP` | `200` | relayed requests per UTC day, all visitors together |
| `RELAY_PER_VISITOR_DAY` | `10` | per visitor (a salted daily hash) and day |
| `RELAY_PER_ADDRESS_DAY` | `30` | per network address (hashed) and day; an IPv6 /64 counts as one address |
| `RELAY_MIN_BALANCE_GEN` | `2` | below this balance the relay refuses new requests |
| `PROOF_CHAIN_ID` | unset | only when `proof_domain` reports another chain id than 4221 |
| `RELAY_LEADER_UNITS`, `RELAY_VALIDATOR_UNITS` | unset | a larger fee budget per request |

Add one more rate limiting rule in the Cloudflare dashboard (Security, WAF, Rate limiting rules):
URI path equals `/api/relay` and method equals POST, 6 requests a minute per IP, action Block.
The daily cap bounds the cost; this rule keeps one address from using it up in a burst. It was
missing on the live site on 20 November 2026 (nine POSTs in ten seconds from one address all
reached the Worker). Check it after adding: seven empty POSTs within a minute, the seventh must be
answered by Cloudflare (429), not by the Worker (400):
`for i in 1 2 3 4 5 6 7; do curl -s -o /dev/null -w "%{http_code}\n" -X POST https://your-domain/api/relay; done`.
What the rule does not stop: someone with seven or more addresses (or several IPv6 /64 lines)
sending 30 requests a day from each still uses up the day's 200. New checks and promises are then
off for everyone until midnight UTC; reading and sharing are not affected. If that happens, the
next steps are a challenge (Turnstile) on `/api/relay` and counting an IPv6 /48 as one line.

What visitors see when the relay takes no requests:

| State | Banner |
|---|---|
| the chain no longer knows the contract (`contract_missing`) | GenLayer's test network is being upgraded, so new requests are paused |
| `pause on`, or `RELAY_KEY` missing | New requests are paused, or switched off |
| balance under `RELAY_MIN_BALANCE_GEN` | New requests are paused until the balance is topped up |
| `RELAY_DAILY_CAP` reached | Today's free requests are used up, open again after midnight UTC |

A visitor at the personal limit gets a message on the form, not a banner.

### Watching the relay

```bash
node scripts/admin.mjs https://your-domain health               # relay: open, balance, used today
node scripts/admin.mjs https://your-domain relay                # balance, today, last 30 days, today's requests
node scripts/admin.mjs https://your-domain relay 2026-11-12 50  # one day, at most 50 requests
```

`relay` needs `ADMIN_TOKEN` in the environment and only reads. Top up the relay's address when
`balance_gen` comes close to `min_balance_gen`. In the logs, watch `send_failed` and
`relay_key_is_deployer`.

Every relayed request writes one JSON log line that starts with `{"relay":"<method>"`. Its
`state` is `sent`, `failed` or `unknown`, and a line that is not `sent` carries the answer the
visitor got in `code`:

| Search for | Meaning |
|---|---|
| `"code":"send_failed"` | the network refused the transaction; nothing was paid, the slot is free again |
| `"code":"relay_low_balance"` | the send failed for lack of funds: top up |
| `"state":"unknown"` | the send did not answer within 50 s, or the connection dropped after the broadcast. Nobody knows whether the transaction went out, so the request keeps its slot in the daily cap and is not sent a second time |
| `relay_key_is_deployer` | `RELAY_KEY` is the deployer's key: the relay stays off until it is replaced |

`admin.mjs relay` shows the same three counts per day (`sent`, `failed`, `unknown`). Many
`unknown` rows mean the network is slow: they use up the day's cap although some of them may
never have been paid for. That is on purpose, so the cap always bounds the cost.

### Smoke list on Bradbury

After the pair deploy and `npm run deploy:site`, with a funded deployer and a separate funded
relay key. Use non-political English samples.

1. `node scripts/call.mjs proof_domain`, then `node scripts/call.mjs stats`.
2. From the site: one typed claim and one X post through the relay. Expect the wait page (one to
   three minutes), then the result. If a proposer runs out of time, the page says "The proposer
   ran out of time. The network may pick a new one." and keeps waiting. "Timed out" may appear
   only when the network gave the request up (it then reads Finalized, or Canceled, with no
   result). A timeout status that did not move for 6 minutes shows "Not finished" instead, and
   the link opens the result if the network accepts the request after all. On Bradbury a timeout status is never final by
   itself; the rule is in `web/shared/status.js` (details: `docs/testnet.md`, "Statuses on
   Bradbury").
3. From the site: make a promise. Then `node scripts/call.mjs verify_code <id>` must name the
   browser's address, not the relay's.
4. As the maker, before the deadline: "I did it: check now" with one proof link.
5. The same from another browser: expect "Only the maker can add links yet".
6. `/api/health` and `admin.mjs relay`: the requests above are listed and the balance moved.
7. On a preview, set `RELAY_DAILY_CAP` to `1`: after one request the banner says today's free
   requests are used up.

Preview without a network: `npm run dev:mock -- --relay` serves the site as it is on a network with
fees, with a mock relay. `RELAY_REASON=daily_cap` shows a closed relay's banner. Open
`/t/0xccc...c` (64 times `c`) to watch a proposer time out and a new one finish the request, and
`/t/0x777...7` for a timeout the network never recovers from.

After deploying the fix of 18 November 2026: requests the old Worker stored as timed out are
looked at again by the cron for a day after they were sent, and whenever their `/t/<hash>` link is
opened. No manual step is needed.

### Not verified until a live run

Everything in this section was built and tested against doubles on 12 November 2026. No
transaction was sent and nothing was deployed. The first live run has to show:

- that a relayed send works at all: no real send was made through the relay;
- that genlayer-js 2.x runs inside a Cloudflare Worker (2.0.0-rc.3 did, from 18 to 24 November
  2026; 2.2.0 bundles for a Worker but has not sent from one yet); a send is many subrequests, so
  use Workers Paid;
- that a relayed check fits the Phase 3 default fee budget (100 leader and 200 validator time
  units). If checks fail as out of budget, set `RELAY_LEADER_UNITS` and `RELAY_VALIDATOR_UNITS`;
- the chain id GenVM reports (`proof_domain`). If it is not 4221, set `PROOF_CHAIN_ID`;
- how fast the contract's own signature check is in the real GenVM (15 ms natively);
- that a new item is found after acceptance (`find_claim`, `find_post`, `get_promises`);
- how long a send takes. Sends slower than 50 s show up as `"state":"unknown"` (see above);
- the real cost per request, which the default cap of 200 a day assumes to be about 0.02 GEN.

The full list with the reasons is section 6 of `docs/relay-design.md`.

## Limits

- Share cards need Workers Paid: see "Share cards and the CPU limit" below. A card also draws each
  emoji in a claim with one outbound request (the Free plan allows 50 subrequests per request); a
  card that fails with emoji is drawn again without them.
- Old generations: after a redeploy of the contract, the feed, the sitemap and the owner's queue
  show items of the current generation first, then the listed items of the generation before it, marked "Archive" (never in the sitemap; an old check or promise that was made again on the current contracts is left out). Items of the generation before keep their pages for
  whoever holds a link, served noindex. `/api/stats` still counts them.
- Anonymous callers get 30 contract reads a minute per IP from GenLayer's hosted Studio. The
  Worker stays under that with three budgets per isolate (cache misses 10, ingests 8, the cron 10).
  Ask GenLayer for an API key before real traffic.
- The relay on Testnet Bradbury has not run live: see "Not verified until a live run" above.
- The relay's limits are per salted daily hash of the address and the user agent, and per address
  (an IPv6 /64 counts as one). Someone with many addresses can still use up the day's cap; the
  cost stays bounded by the cap and the balance floor.
- `ALLOW_DEV_OVERRIDES`, `DEV_GEN`, `DEV_CONTRACT`, `RPC_URL` and `EXPLORER_API` are for local
  testing. `deploy:site` refuses a production section that sets any of them.

### Share cards and the CPU limit

On 20 November 2026 a burst of about ten first-time card fetches, one a second, ended in
Cloudflare's own error page ("Worker exceeded resource limits", error 1102) for five cards in a
row and for an API request in the same seconds. Drawing a card (satori, then a PNG encoder) costs
far more CPU than the 10 ms the Workers Free plan allows per request. Cloudflare tolerates a few
overruns and then stops the Worker, and that hits every route, not only the cards. Code in the
Worker cannot catch it.

What the Worker does to keep the damage small (`web/worker/api.js`):

- Each isolate draws at most 10 new cards in any 60 seconds (`CARD_RENDERS_PER_MINUTE`). Two
  fifths of that (4 of 10) are kept for link-preview crawlers; browsers stop at the rest. Past
  that, and whenever a render fails, the answer is the static home card (`/og-home.png`) with
  status 200, `cache-control: no-store` and an `x-card: fallback` header, so a link preview shows
  the site's own image instead of nothing and the next request tries again. The log line is
  `card_deferred` (or `card_error`).
- A HEAD request never draws a card.
- A card that was drawn is stored at the edge (up to a year for a final one) and never drawn
  again in that Cloudflare location.

What this does not fix: the ration is per isolate and Cloudflare runs many, every Cloudflare
location draws each card once for itself, and on the Free plan even one render is over the limit.
So on the Free plan error 1102 can still happen on announcement day, when link-preview crawlers
fetch many cards for the first time. Only the plan removes it.

What you must do before announcing the site:

1. Move the Cloudflare account to **Workers Paid** (dashboard, Workers and Pages, Plans).
2. Give the Worker an explicit CPU limit. In `web/wrangler.toml`, in the production section (after
   the `[env.production.vars]` block is fine), add exactly:

   ```toml
   [env.production.limits]
   cpu_ms = 2000
   ```

   Add it only once the account is on Workers Paid: the Free plan does not take a CPU limit and
   the deploy would be refused. 2000 ms leaves a render plenty of room and stops a runaway one.
3. Optional, on Paid: allow more new cards per minute by adding
   `CARD_RENDERS_PER_MINUTE = "30"` under `[env.production.vars]`. `"0"` switches card drawing
   off (every new card is the static one), which is the emergency switch if 1102 shows up again.
4. `npm run deploy:site`, then verify: raise `CARD_VERSION` in `web/worker/card.js` by one in that
   deploy so every card misses the cache, fetch every live card back to back
   (`/og/v/<id>.png`, `/og/p/<id>.png`), and confirm each answers 200 `image/png` without an
   `x-card` header, with no `card_error`, `card_deferred` or "exceeded" lines in Workers Logs.
5. If 1102 still appears on Paid, the cause is memory (128 MB per isolate), not CPU. The next step
   is then to store drawn cards in R2 or KV under the cache key the Worker already builds, so a
   card is drawn once for the whole world instead of once per location. That is not built.
