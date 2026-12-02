# Outvoted

A free second opinion on viral posts. Paste an X post or type a claim: a panel of GenLayer
validators gathers the evidence and has to reach a majority, and every vote is public.
English only.

- **Check a post.** Validators read the post through X's official oEmbed, agree on the one
  checkable claim it makes, search news coverage (Google News RSS) and Wikipedia,
  read any links you add, and must reach a majority on True, False, Misleading or Not enough
  evidence. Sources can only be evidence the validators actually fetched. A post that was already
  checked is answered at once; anyone can ask a second panel after an hour.
- **Type a claim.** A typed claim must be written in English, and it is checked as typed (as a reader
  sees it: links and invisible characters are dropped, at most 400 characters). Names,
  places, products, quoted titles and short quotations of a few words in quotation marks from other
  languages are fine inside an English sentence ("Gabriel García Márquez won the Nobel Prize in
  Literature in 1982", "Descartes wrote 'Je pense, donc je suis' in 1637"). The validators refuse a
  claim in another language with `not_english`. A post can be in any language: its claim is
  restated in English.
- **Promises.** Promise something about yourself, name where the proof will be and pick a deadline.
  Validators read the proof page. Before the deadline only Kept can settle a promise, and only when
  it is a promise to do something. A promise that something stays true until the deadline (keep a
  page online, not raise prices) stays open until the deadline has passed. An X handle
  shows only after its owner verifies it with a post carrying a one-time code. The website asks for
  promises in English; the contract does not check their language. One address can make a promise
  every 10 minutes and keep 5 open at a time (`promise_limit`). Before the deadline only the maker
  can add proof links (`maker_only`), and anyone else waits 24 hours between checks (1 hour after
  the deadline). Links to X, to its mirrors and to pages that wrap an X address are refused as
  sources and as proof (`bad_url`): X is read only through its official oEmbed endpoint.

No money, no stakes, no markets, no token and no bot. Nobody owns the contract: it has no admin,
pause or upgrade method. The build spec and interfaces are in `docs/v2-spec.md`; what is done, what
still needs the owner and the limits accepted for launch are in `docs/launch-checklist.md`.

## Live

| | |
|---|---|
| Site | https://outvoted.xyz |
| Network | GenLayer Testnet Bradbury |
| Contracts | checks `0xE7F523Bd69D8262CC701B85aF509D6Cc963B1d15`, promises `0xEDdDb0e8941262A9e49E682409b97fF184022122` (generation b5, first id 400001) |
| Explorer | https://scan.testnet-chain.genlayer.com/address/0xE7F523Bd69D8262CC701B85aF509D6Cc963B1d15 |

Nothing has been deployed to a GenLayer mainnet: the only live deployment is the one above, on a
testnet whose storage can be reset.

**2 December 2026.** GenLayer redeployed Bradbury's contracts on 24 November ("Phase 3") and the
network no longer knows generations b1 to b4. Generation b5 was deployed on 2 December; older items
stay readable from the site's mirror as an archive. The record is the first section of
`docs/testnet.md`.

**Which source runs where.** `contracts/outvoted.py` is the source of truth, written for GenVM v0.4
(Bradbury Phase 3; the same API as v0.3, another header). Bradbury refuses a contract above 38,875 bytes, so `contracts/build_split.py` cuts it
into the two contracts that are deployed, `contracts/build/checks.py` and
`contracts/build/promises.py` (committed, never edited by hand). The installed test tool runs
GenVM v0.2.16, so `tests/direct/twin.py` builds the v0.2.16 twin of the same source for the tests:
only the two header lines, the import lines, the base class and the name of the consensus call
differ. Bradbury charges GEN for every write, so the Worker sends visitors' writes from a funded
relay key (`docs/relay-design.md`). The history of the move from studionet (GenLayer's hosted
Studio network) to Bradbury is in `docs/testnet.md`.

## Quick start

You need Node.js (developed and tested on Node 26; a current LTS should work) and, for the contract
tests, Python 3 (developed and tested on 3.13). No account, key or secret is needed to build and test.

```bash
git clone <this repository> outvoted
cd outvoted/web
npm install
npm test          # web and Worker tests, no network
npm run dev:mock  # the site with fixture answers, no chain: http://localhost:8794
```

`npm test` and every `npm run build` or `npm run dev*` command first write
`web/shared/blocklist.js` from the example word list (see "The word list" below). One test file,
`web/test/relay-unknown.test.mjs`, depends on timing and can fail on a slow machine; run it again.

To run the real Worker locally with its D1 mirror, reading the live contracts named in
`web/config.js`:

```bash
cp .dev.vars.example .dev.vars    # from web/; leave the values empty or set your own
npx wrangler d1 migrations apply DB --local
npm run dev                       # builds, then wrangler dev on http://localhost:8790
```

`ADMIN_TOKEN` is only needed for the admin routes, and `RELAY_KEY` only to send checks: without it
the local site reads but cannot write. On Windows, wrangler can fail with "internal error" when its
state folder sits in a deep path; see "Commands" for the `--persist-to` form.

Contract tests (from the project folder; the third line downloads the GenVM runner once):

```bash
python -m venv .venv
.venv/bin/python -m pip install -r requirements.txt     # Windows: .venv/Scripts/python
.venv/bin/python -c "from gltest.direct.sdk_loader import download_artifacts; download_artifacts('v0.2.16')"
.venv/bin/python -m pytest tests/direct -q
```

The scripts that deploy or send transactions read `DEPLOYER_KEY` from `.env` (copy `.env.example`);
nothing above needs it. Forks that deploy their own site must replace the routes and the
`database_id` in `web/wrangler.toml` and the addresses in `web/config.js` (`web/DEPLOY.md`).

## The word list

The feed leaves out checks that hold an abusive word. The matching logic is public
(`web/shared/listing.js`), but the real word list is private and not in this repository: a clone
builds and tests with the made-up words of `web/shared/blocklist.example.js`. To run your own
instance, copy the example to `web/shared/blocklist.private.js` (git-ignored) and fill in your
list; `npm run deploy:site` refuses to publish without it. Deploy only with that script: a bare
`wrangler deploy` skips the check and would publish with the example list (see `web/DEPLOY.md`).

## How a check flows

1. The browser signs `check_post` or `check_claim` with a throwaway key kept in localStorage and
   sends it to the network named in `web/config.js` (Testnet Bradbury today). It first asks the Worker
   (`/api/find`) whether the post or claim was already checked. On a network that charges fees
   (Bradbury) that key holds no GEN, so the request goes to the Worker's relay (`/api/relay`),
   which sends it from a funded key within daily and per visitor limits (`docs/relay-design.md`).
2. The page moves to `/t/<hash>` and shows the real stages: place in line, the proposer reading
   sources, validators voting, accepted, final.
3. Inside the transaction, the proposer (leader) reads the post through oEmbed (for a post), states
   the claim and a news search query, searches, then judges. For a claim from a post it sees what
   every validator sees: the post itself, its author's handle as X reports it (never from the pasted
   link) and its publish day. Each validator reads the post again, checks the leader's answer field by
   field and votes with the same post block, handle and day. A typed claim gets no post, no handle and
   no day. The claim, the summary and the reasoning call the post's author "the author" and never name
   or tag them unless the post's own text names that person (pages and cards never show a post's
   author), and the summary never says who or what the author is. "The author" means whoever runs the
   account, which may be an organization or a team writing as a person, mascot, rover or product: the
   extraction, the judge and every vote read this (`POST_AUTHOR`), so a claim about what the Curiosity
   rover's account reports is not called misleading because a team writes it. It never says who runs
   any account. When the claim is about the author, the query may name them (check 3's query is "Jack
   Dorsey March 21 2006 twttr"): it is stored on chain, but the Worker never serves it. The author's
   handle, the query and the post's text hash are removed from every API answer and from the page
   data, and the post link is always the handle-free `https://x.com/i/status/<id>`.
4. A claim from a post must be a fact about the world that the post states, never a description of
   the post itself: that the author posted, shared or wrote the post, what its picture or video shows
   or who took it, its caption or its hashtags (`POST_CLAIM`, in the extraction and in every vote's
   `claim_ok`). What the post's own words say the author did counts ("just setting up my twttr" stays
   checkable). A post that states no such fact (an opinion, a caption that only reacts to a picture) is
   `not_checkable`. The claim must also not repeat the post's words (the claim check, `_claim_copies`):
   it may share names, numbers, dates, titles and a few ordinary words with the post, but not 5
   content words in one run, nor nearly the whole of a short post, nor, inside quotation marks, a run
   of 2 content words or of 3 words with one. When the leader's claim copies, the leader asks the
   extraction once more, before the search, to restate it in its own words; if the second claim still
   copies, the leader ends as `not_checkable` and nothing is stored. Every validator runs the same
   check on the post it read and refuses a claim that copies (`VJ2:MISMATCH:0`). Typed claims are never
   claim-checked: they are stored as typed (as a reader sees them, without links).
5. A copy guard keeps the post's words out of the receipt, because post text never leaves the
   consensus block. For a claim from a post, the query, the summary, the reasoning and every news or
   Wikipedia source title may not repeat a run of the post's words (about 60% of the post, 4 to 8
   words, compared case-folded and as a reader sees them). Ordinary overlap is fine: a run counts only
   when it holds a word the claim does not use (two such words for a post of more than 5 words), so
   names, numbers and the claim's own words pass. The leader repairs its answer before returning it
   (a copying query loses the post's words, or is rebuilt from the claim's words, before the search;
   a copying summary keeps only the label word; a copied stretch of reasoning or of a title becomes
   "..."; "@handle" becomes "the author"). Every validator checks the same rule on the post it read
   and refuses an answer that breaks it (`VJ2:MISMATCH:0`). This closes the old
   limit that a short post's own words could end up in the search query. The claim is the one field
   this guard does not cover (the other fields may share its words); the claim check in step 4 covers
   it. Details: `docs/v2-spec.md` section 2.
6. When the transaction is accepted, the browser posts its hash to `/api/ingest`. The Worker checks
   it is ours, reads the item once and stores it, with the panel's votes, in D1 (the mirror).
   The panel can instead agree on a known outcome: the post is gone (`post_unavailable`), X did not
   answer (`x_unavailable`), a typed claim is not in English (`not_english`), there is nothing to
   check (`not_checkable`, which also covers a post that states no fact about the world and a claim
   that still copies the post after one re-ask) or the claim is a prediction (`forecast`). The
   contract then raises
   `<code>: <sentence>` after consensus and stores nothing, as when no majority forms. The Worker
   answers 422 and the wait page says what happened. On a node network such as Bradbury the receipt
   does not carry the new item's id, so `/api/ingest` answers 501 for a newly created item and the
   cron is expected to mirror it by id instead (not yet run against a Bradbury contract).
7. Pages (`/v/<id>`, `/p/<id>`), link previews and share cards (`/og/v/<id>.png`) are served from the
   mirror, so a viral page does not spend Studio's scarce contract reads. A cron every 2 minutes
   backfills anything missed and refreshes provisional items.

## Layout

| Path | What |
|---|---|
| `contracts/outvoted.py` | The intelligent contract (v2, class `Outvoted`), GenVM v0.4 source |
| `contracts/build_split.py`, `contracts/build/` | Cuts the source into the two deployable contracts, `checks.py` and `promises.py` (generated, committed) |
| `tests/direct/` | Contract tests with the web and the models mocked; `twin.py` builds the GenVM v0.2.16 twin they run |
| `web/src/` | The website: router, API client, transaction wait, share, copy, views |
| `web/worker/` | Cloudflare Worker: API, mirror and cron, moderation, metrics, server-rendered pages, cards (`card.js`), the panel's votes (`jury.js`) |
| `web/shared/` | Shared by the site, the Worker and the scripts: `copy.js` (product name, labels, lines; rename here), `networks.js` (the GenLayer networks), `claim.js` (the contract's claim key), `errors.js`, `status.js` (transaction statuses), `relay.js` (relay limits and shapes), `listing.js` (the automatic listing rule) with `blocklist.example.js` |
| `web/migrations/` | D1 schema for the mirror, moderation and metrics |
| `web/public/` | Page shell, styles, fonts (Inter, see "Licence"), `og-home.png`; the build writes `public/js/` |
| `web/scripts/` | `deploy.mjs` (contract), `deploy-site.mjs` (Worker and site), `call.mjs`, `schema.mjs`, `mock-api.mjs`, `bench.mjs`, `score.mjs` |
| `web/test/` | Web and Worker tests (`fixtures/` holds real studionet transactions) |
| `bench/` | Accuracy benchmark: sample claims, schema and how to run it |
| `docs/v2-spec.md` | Interfaces between the contract, the Worker and the website |
| `docs/testnet.md` | Testnet Bradbury: status, what is missing, the steps |
| `docs/relay-design.md` | The relay that pays for visitors' writes on Bradbury |
| `docs/design-refresh.md` | The build spec of the current look |
| `docs/launch-checklist.md` | Done and verified, what needs the owner, limits accepted for launch |
| `web/DEPLOY.md` | Hosting the Worker and the site on Cloudflare |

## Commands

Contract (from the project folder; the paths are the Windows ones, elsewhere write `.venv/bin/`
for `.venv/Scripts/`):

```bash
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements.txt
.venv/Scripts/python -c "from gltest.direct.sdk_loader import download_artifacts; download_artifacts('v0.2.16')"
.venv/Scripts/python -m pytest tests/direct -q
PYTHONUTF8=1 .venv/Scripts/genvm-lint lint contracts/outvoted.py
.venv/Scripts/python tests/direct/twin.py twin/outvoted.py
PYTHONUTF8=1 .venv/Scripts/genvm-lint check twin/outvoted.py
```

The tests build and run the GenVM v0.2.16 twin by themselves. `genvm-lint lint` checks the v0.4 source.
`genvm-lint check` also loads the SDK, and the installed tool (genvm-linter 0.11.0) can only load the
v0.2.16 one, so run it on the twin (the third line writes it; `twin/` is any folder you like, the
default is the system temp folder). On `contracts/outvoted.py` itself that tool's `check` prints
"Lint passed" and then "Validation failed: Failed to load SDK", which says nothing about the
contract. The pre-release genvm-linter 0.11.1rc2 can do it: it downloads the GenVM the header names
(about 310 MB) and validates `contracts/outvoted.py` and both built files directly. Tried in a
separate environment on 2 December 2026: all three passed.

Website and Worker (from `web/`):

```bash
npm install
npm test
npm run build
```

Run the Worker locally with its D1 mirror. On Windows, keep the state folder path short (outside a
deep project folder) or wrangler fails with "internal error"; use the same folder for both commands:

```bash
npx wrangler d1 migrations apply DB --local --persist-to C:/wr-state
npx wrangler dev --port 8791 --test-scheduled --persist-to C:/wr-state
```

Then open http://localhost:8791. `curl http://localhost:8791/__scheduled` runs the mirror cron once.
For website work without the chain, `npm run dev:mock` serves the site with fixture answers on port 8794.

Contract scripts (from `web/`):

```bash
node scripts/schema.mjs ../twin/outvoted.py
node scripts/deploy.mjs --dry-run --gen s3 --start-id 101
node scripts/call.mjs check_claim "The Great Wall of China is visible from the Moon"
node scripts/call.mjs check_post https://x.com/name/status/123 --second-opinion
node scripts/call.mjs stats
```

`schema.mjs` asks studionet for the contract's schema without deploying (read-only), so give it the
twin. `deploy.mjs` is also `npm run deploy:contract`:

- `--network studionet|bradbury` (default studionet) picks the network; chain id, RPC and explorer
  come from `web/shared/networks.js`, and the name is written to `web/config.js`.
- `--gen` is required and must be new (after `s2` comes `s3`; the first Bradbury generation is `b1`).
  The script refuses the current name and earlier ones, because the Worker drops the mirrored items
  of a generation whose name moves to another contract.
- `--start-id` should be above the previous generation's latest ids, so old links keep working.
- `--dry-run` makes no network call; `--preflight` runs the read-only checks of a real deploy (chain
  id, the contract's GenVM line, the SDK, the deployer's balance) and sends nothing.
- `--contract FILE` deploys another source. Studionet runs GenVM v0.2.16, so a studionet deploy
  takes the twin: `.venv/Scripts/python tests/direct/twin.py twin/outvoted.py` from the project
  folder, then `--contract ../twin/outvoted.py` (keep that file as the record of what was
  deployed; `twin/` is git-ignored).
- `--no-config` leaves `config.js` alone (for example a benchmark contract).

`npm run deploy:site` publishes the Worker and the site to Cloudflare, and `npm run deploy:check`
checks the settings first without publishing; both are described in `web/DEPLOY.md`. The steps for
Testnet Bradbury are in `docs/testnet.md`.

## Share cards

Shared links are real paths (`/v/2`), because X ignores everything after `#`. The Worker fills each
item page with Open Graph and X card tags and draws a 1200x630 PNG with satori (`workers-og`): the
label, the claim, the vote line ("3 of 3 GenLayer validators agreed · 2 not needed") and the link.
Cards print dates the way pages do, as the UTC day: "Second opinion · 10 Nov 2026" on a check,
"Due 31 Dec 2026" on an open promise.
Card previews for every status: `web/worker/dev-cards.js` with
`web/wrangler.cards.toml`.

Card gotchas: satori does not decode HTML entities (card text swaps `<` for a look-alike instead),
treats `justify-content: space-between` like `space-around` (use a flex-grow spacer), and needs the
extended-Latin font under its own family name (`InterExt`) for accented letters in names: the basic
Inter file covers García Márquez and Müller, the extended one letters such as those in Łódź. On
Windows, curl garbles non-ASCII text in card preview URLs (`?text=`), so build those URLs in node
(`URLSearchParams`).

## Moderation and admin

Hiding lives in the Worker. `POST /api/admin/hide {kind, id, reason}` (with
`Authorization: Bearer <ADMIN_TOKEN>`) makes the page answer 410, swaps the card for a grey one and
removes the item from the feed and the sitemap; `/removed` lists removals. Visitors report items
from every page. The public feed and the sitemap list an item automatically (`web/shared/listing.js`):
a final check that is True, False or Misleading, has at least three sources, holds no abusive word
and was not reported by two different visitors; `POST /api/admin/review {kind, id, state: "approve"|"unlist"|"auto"}` overrides that.
The word list is private (see "The word list" above).
`POST /api/admin/pause {paused: true}` stops new checks and shows a maintenance banner; it needs an
explicit `true` or `false`. `GET /api/admin/reports` and `GET /api/admin/queue` list what visitors
reported and the checks the automatic rule left out, waiting for a decision. `node scripts/admin.mjs <site> <action>` (from
`web/`) wraps all of these and takes the token from the `ADMIN_TOKEN` environment variable only.
`GET /api/health` needs no token: it answers 503 when the cron or the contract counts are stale.

## Security (audit of 11 November 2026)

What the code enforces after the audit; each rule has a test (`tests/direct/test_audit.py`,
`web/test/audit-worker.test.mjs`, `web/test/audit-site.test.mjs`, `web/test/networks.test.mjs`).
The contract rules are in `contracts/outvoted.py`.

- **Contract.** One check an hour per post or claim, whatever links come with the request. True,
  False or Misleading needs at least one source the requester did not give. Stored news and Wikipedia
  links must be plain links on `news.google.com` and `en.wikipedia.org/wiki/`, and at least half of
  them must be evidence the validator fetched itself. Links must be public `https://` pages on port
  443 with an ordinary ASCII host name; X, its known mirrors, wrappers of an X address and
  address-echoing names such as `nip.io` are refused. Promises: 5 open per maker, one every 10
  minutes, a deadline at most 2 years away, a proof link of at most 500 characters, text stored
  without links or invisible characters. Before the deadline only the maker can add links. A leader's
  Unclear or Not yet does not pass over validators who are sure of Kept or Broken.
- **Worker.** Separate per-minute budgets for contract reads (cache misses 10, ingests 8, the cron 10),
  transaction lookups (90) and explorer calls (40); unknown hashes and missing ids are remembered
  briefly. POSTs from another site's pages answer 403 `cross_origin`. Metrics events and reports are
  capped per visitor, per address and per day, and deleted after 90 and 365 days. Every response
  carries a Content-Security-Policy, `X-Frame-Options: DENY`, `nosniff`, a referrer policy and, over
  https, HSTS. Unknown paths answer 404. With `SITE_ORIGIN` set, no link follows the request's host,
  and `ENFORCE_SITE_ORIGIN` redirects other hosts. `DEV_*`, `RPC_URL` and `EXPLORER_API` apply only
  with `ALLOW_DEV_OVERRIDES=true`, which `deploy:site` refuses in production.
- **Site.** Fonts are served from the site (no request to another site on page load; the X embed loads
  only after a click on "Show the post"). `/privacy` and `/terms` say what is stored and for how long.
  A promise is refused when the browser cannot keep its key.
- **Deploy.** `deploy.mjs` checks the chain id, block 0 on Bradbury, the contract's GenVM line, the
  SDK (against the network's AddressManager) and the deployer's balance before sending anything,
  simulates the deploy in the network's GenVM, and refuses a reused generation name.

Known limits (the full list is in `docs/launch-checklist.md`): a visitor's signing key is a raw key
in localStorage; validators check a leader's summary and reasoning for shape, links and the copy
guard, not for meaning; the X mirror list is best effort; blocking names that resolve to private
addresses is left to each node's web module.

## Rules that must hold after launch

- Never add, remove, rename or reorder fields of the `Check` or `Promise` records: stored records
  would become unreadable after an in-place upgrade. Put new per-item data in `extra`, or in a new
  `TreeMap` keyed by id. `tests/direct/test_layout_compat.py` enforces this.
- Contract errors read `<code>: <sentence>`; the website maps the code.
- No automated replies on X. The "Reply on X" button opens X's own reply box for the user to send.

## Gotchas

- **Contract header:** line 1 of `contracts/outvoted.py` is `# v0.4.0` (the twin's is `# v0.2.16`), then
  the `# { "Depends": ... }` line; the line after Depends must not be a comment, or studionet rejects
  the contract as `invalid_contract`. A network accepts only the GenVM line it runs: studionet v0.2,
  Bradbury v0.4 (`deploy.mjs` checks this before sending anything). The runner hash on line 2 must be
  one the network has: Bradbury Phase 3 refuses the v0.3 hash with `invalid_contract runner malformed`
  (`docs/testnet.md`).
- **Test tool:** `genlayer-test` 0.29.2 can't download GenVM v0.3.x or v0.4.x, so the tests pin v0.2.16 (above)
  and run the twin; `tests/direct/test_storage.py` pins the four places where the twin differs. Its
  pytest plugin deletes `./artifacts/` at the project root on every run: keep nothing there.
- **Linter:** run it with `PYTHONUTF8=1`, `check` on the twin and `lint` on the source (Commands). It only follows one level of calls from a leader or
  validator function, so helpers that call `gl.nondet.*` must be called directly from those functions.
- **X posts** are read through X's official oEmbed endpoint at `publish.x.com` (GenVM may not follow
  the redirect from `publish.twitter.com`). oEmbed finds a post by its number alone, so the author
  always comes from X's answer, never from the pasted link.
- **Generations and old links:** when a generation's name points at another contract, the Worker's cron
  logs `generation_moved`, drops the items it mirrored from the old contract and mirrors the new one
  (takedowns stay). A new generation that starts at id 1, as `s2` did on 10 November 2026, hides every
  item of the old one: an old generation is served only for ids below the live first id, and there are
  none. So old links such as `/v/4` now open s2's check 4. On a real launch, give each redeploy a new
  generation and a start id above the old latest id, so old links keep working.
- **Joke and opinion posts (F7, accepted by the owner on 10 Nov 2026):** a post that is mainly a joke
  or an opinion is checked on the fact it implies, not always refused. The 2014 Oscars selfie is
  production check 1 on s2, stored TRUE as "At the 2014 Oscars, Bradley Cooper's arm length was a
  limiting factor in the famous selfie photo taken at the ceremony.", and Oreo's "Power out? No problem."
  became a TRUE check of the 2013 Super Bowl power cut. The claim check still keeps the post's own words
  out of every claim. See `docs/v2-spec.md` section 2, "Live results (F4)".
- **Unicode in the contract:** the copy guard imports `unicodedata` (NFKC folding, invisible characters
  dropped); the GenVM v0.2.16 runner accepts it (schema check OK). Keep the source plain ASCII and build
  special characters from code points.
- **Studionet timing:** on an idle contract, writes took 7 to 61 seconds to be accepted and about 30
  more to be final. Each contract runs one write at a time, so a queue adds minutes.
- **No majority:** an UNDETERMINED transaction later reads FINALIZED with result `MAJORITY_DISAGREE`,
  and its last leader receipt can still say SUCCESS and return an id. Nothing was stored: the
  Worker (`web/worker/chain.js`) and the site (`web/src/tx.js`) treat `MAJORITY_DISAGREE` and
  `NO_MAJORITY` as no majority.
- **Studio limits:** anonymous callers get 30 contract reads a minute per IP; that is why pages read
  the mirror. Ask GenLayer for an API key before launch.
- **Visitors** sign with a throwaway key kept in their browser's localStorage. Studionet charges
  nothing; Testnet Bradbury charges GEN, which that key does not have, so on Bradbury the Worker's
  relay sends their writes (`docs/relay-design.md`). Without `RELAY_KEY` the site is read-only.

## Status and operations

`docs/launch-checklist.md` records what was done and how it was verified, and the limits accepted
for launch. Hosting steps are in `web/DEPLOY.md`, the testnet steps in `docs/testnet.md`. The docs
are working documents: some cite files under `research/` (working notes and raw network dumps),
which is not part of this repository.

## Licence

MIT, see `LICENSE`. The Inter font files in `web/public/fonts/` are not covered by it: they are
Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter), taken unchanged from
`@fontsource/inter` and licensed under the SIL Open Font License 1.1 (`web/public/fonts/OFL.txt`).
The private word list is not part of this repository and is not licensed.
