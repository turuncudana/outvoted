# Outvoted launch checklist

Written on 11 November 2026, after the security audit and the fix rounds. Three parts: what is done
and how it was checked, what only the owner can do, and the limits accepted for launch.

## Where things stand

- **Live at https://outvoted.xyz since 18 November 2026**, on Testnet Bradbury, generation b4
  (first id 300001): checks `0xbA911A9dd1A9da120Dcc3e2D4308DE636d08b8a0`, promises
  `0xCBdaB78044ecE7E86ae3C7929Ac29cd994b61508`. The Worker runs on the owner's Cloudflare account
  with a D1 database, the secrets `ADMIN_TOKEN` and `RELAY_KEY`, and a relay address
  (`0x68AF241059cA7971ca8FCb91d5263FeF42b2d3BD`) funded by the owner. A typed claim (check
  200001, False) and an X post (check 200002, True) were sent from the live site through the
  relay (`research/outvoted-launch-1.json`). The first one showed a false "Timed out" screen:
  Bradbury numbers its statuses differently from a Studio and the site read the normal step 13
  (leader revealing) as a leader timeout. Fixed in `web/shared/status.js` and redeployed the same
  day. Not yet run on the live site: a promise, a settle, a handle verification, the cap and low
  balance banners. Tests: 573 contract, 497 web. The studionet contract (generation s3,
  `0x1A330297EC96B6C836D3326bB098eFd9A9E6b4d3`) is no longer what the site uses.
- **Redeployed as generation b4 on 18 November 2026.** A promise to keep a page online through
  31 December was marked Kept 43 days early on b3. The promises contract now asks the validators
  whether a promise is done once or must stay true until its deadline; the second kind can never
  be Kept early. The same promise on b4 (promise 300001) stayed open with that explanation. The
  b3 items (checks 200001 and 200002, promise 200001) were test items. On 20 November 2026 they
  were still in the feed, on the Promises page and in the sitemap, next to their b4 copies
  (promise 200001 as "Kept"). The Worker now lists only the current generation; older items keep
  their pages, served noindex. That takes effect with the next deploy (step 14). To take the wrong
  "Kept" page down as well: `node scripts/admin.mjs https://outvoted.xyz hide p 200001 other`.
- **The live contract has the audit's fixes.** The owner approved the redeploy on 11 November 2026.
  The smoke run (`research/outvoted-smoke-5.json`) passed all eight live steps in one round each:
  a TRUE post check, two FALSE claim checks, a Spanish claim refused, a re-check with a new link
  inside the hour answered from the stored check, and an X link, a non-default port and a
  three-year deadline all refused. The earlier s2 contract `0x27014E51b1A7bE7BC00E99e4896Ee586BEAaEedc`
  is retired.
- **The website is not public.** It has only run locally. The production section of
  `web/wrangler.toml` still holds placeholders.
- **The fixes have met real validators only in the smoke run.** Eight live transactions on
  studionet exercised the main fixes. The promise flow (make, verify handle, settle) and the
  independent-source rule have not run live on s3; they are covered by tests with the web and the
  models mocked.

## 1. Done and verified

Each line says how it was checked. "Tests" means the two suites, run again at the end of this round:
512 contract tests (`.venv/Scripts/python -m pytest tests/direct -q`) and 320 web tests (`npm test`
in `web/`), all passing.

### Contract (`contracts/outvoted.py`)

| Done | How it was verified |
|---|---|
| Ported to GenVM v0.3 (Bradbury): header `# v0.3.0`, new runner, `import genlayer as gl` | Read-only deploy simulation on Bradbury succeeded (comment-stripped build); studio-dev accepts the source's schema; `genvm-lint lint` passes. Nothing was sent on chain |
| A GenVM v0.2.16 twin of the same source for studionet and the test tool (`tests/direct/twin.py`, four exact swaps) | A test pins the four swaps; all 509 tests run the twin; `genvm-lint check` on the twin passes (13 methods); studionet accepts the twin's schema (read-only) |
| One check an hour per post or claim, whatever links are added (C-01) | Tests `test_c01_*` |
| True, False or Misleading needs a source the requester did not give (C-02) | Tests `test_c02_*` |
| Links to X, its known mirrors and pages that wrap an X address are refused as sources and proof (C-03, R-03) | Tests `test_c03_*`, `test_r03_*` |
| Stored source links must be plain links on Google News or English Wikipedia, and at least half must be evidence the validator fetched (C-05) | Tests `test_c05_*` |
| Promise limits: 5 open per maker, one per 10 minutes, deadline at most 2 years away, proof link at most 500 characters, text stored without links or invisible characters (C-06) | Tests `test_c06_*` |
| Before the deadline only the maker adds links; others wait 24 hours between attempts, 1 hour after the deadline (C-07) | Tests `test_c07_*` |
| Typed claims stored as a reader sees them, without links or invisible characters; the dedupe key ignores case and end punctuation (C-08) | Tests `test_c08_*`; the Worker's key is tested against a table the contract's own helpers write (`web/test/fixtures/claim-keys.json`) |
| Stricter link filter: port 443 only, plain ASCII hosts, no address-echoing names such as nip.io (C-09) | Tests `test_c09_*` |
| A leader's Unclear or Not yet no longer passes over validators who are sure (C-10) | Tests `test_c10_*` |
| Dates written one way ("6 August 2012"), no summary opening with Yes or No, long summaries end at a word (L-06, R-02, R-08) | Tests `test_l06_*`, `test_r02_*`, `test_r08_*` |
| Storage layout kept: one field appended (`makers`), no record field changed | `tests/direct/test_layout_compat.py` |

### Worker and website

| Done | How it was verified |
|---|---|
| Separate budgets for contract reads, transaction lookups and explorer calls; unknown hashes and missing ids remembered briefly (W-01, W-02) | `web/test/audit-worker.test.mjs` |
| Metrics events and reports capped per visitor, per address and per day; reports need an item that exists; old rows deleted after 90 and 365 days (W-03, W-08, L-15) | `audit-worker.test.mjs` |
| Security headers and a Content-Security-Policy on every response; no framing; HSTS over https (W-06, S-03) | `audit-worker.test.mjs`; headers also read from a local Worker on port 8793 during the fix round |
| The post author's handle, the search query and the text hash never leave the Worker (S-04) | `audit-worker.test.mjs` |
| POSTs from another site refused; pause needs an explicit true or false; visitor hashes use `CF-Connecting-IP` only (W-02, W-12, W-13) | `audit-worker.test.mjs` |
| With `SITE_ORIGIN` set no link follows the request's host; other hosts are redirected in production (W-07, L-03) | `audit-worker.test.mjs` |
| Dev overrides need `ALLOW_DEV_OVERRIDES=true`; `deploy:site` refuses placeholders and dev settings (W-11) | `audit-worker.test.mjs`; `wrangler deploy --dry-run --env production` bundles |
| Fonts served from the site, no request to another site on page load (L-10) | `web/test/audit-site.test.mjs` |
| `/privacy` and `/terms` pages; own title and canonical per page; unknown paths answer 404 (L-04, L-08) | `audit-site.test.mjs`, `audit-worker.test.mjs`; pages fetched from the local Worker |
| Owner tools: `GET /api/admin/reports`, `GET /api/admin/queue`, `scripts/admin.mjs`, `GET /api/health` (L-05, L-11) | `audit-worker.test.mjs` |
| New refusals (`promise_limit`, `maker_only`, X links) have their own screens; X links are refused in the forms (R-01) | `web/test/errors.test.mjs`, `views.test.mjs` |
| Hosting runbook and one deploy command (`npm run deploy:site`, `web/DEPLOY.md`) | Dry run only. Nothing was published |

### Network setting and deploy script

| Done | How it was verified |
|---|---|
| The network is one setting (`NETWORK` in `web/config.js`, table in `web/shared/networks.js`); studionet behaves as before | `web/test/networks.test.mjs` (21 tests, one uses a Bradbury receipt recorded read-only) |
| `deploy.mjs --network`, `--dry-run`, `--preflight`, `--contract`, a required new `--gen`; a testnet deploy starts at id 100001 or above (C-04) | `networks.test.mjs`, `deploy.test.mjs`; dry runs for studionet, bradbury and asimov |
| Deploy preflight refuses a wrong chain id, a reset Bradbury, the wrong GenVM line, an SDK that is too old and an empty deployer | Run live, read-only: Bradbury refused (SDK 1.1.8, its consensus contract has no code there, deployer balance 0); studionet with the twin passed |
| Worker reads Bradbury status and receipts and sends reads with the right method key | Read-only calls against Bradbury on 11 November 2026 (`research/outvoted-testnet-1.json`) and the recorded fixture |
| Site blocks writes on a fee network before signing | `networks.test.mjs` |

### Built, but not verified live

Do not present these as tested:

- No write of the fixed contract on any network. Multi-validator consensus, fees, appeals and the
  Worker's ingest path on GenVM v0.3 are untested.
- The new prompt wording (the source rule in `RULES`, the date rule, "Yes or No", the UTC sentence)
  has only run in one-node simulations.
- The tests run the v0.2.16 twin, not GenVM v0.3 itself (the installed test tool cannot load it).
- The `UserError('...')` error form of GenVM v0.3 is handled as described by a reviewer; it has not
  been seen in a live receipt.
- The X embed under the new Content-Security-Policy, phone layout, dark-mode contrast and
  screen-reader flow were not checked in a browser.
- Card rendering on Cloudflare: a burst of about ten first-time cards ended in Cloudflare error
  1102 for cards and the API on 20 November 2026. The Worker now rations new renders per isolate
  and answers with the static home card instead of failing, but only Workers Paid removes the
  cause (step 16). Not measured again since.
- `research/outvoted-smoke-5.mjs` (the s3 smoke run) has only had its read-only commands run.

## 2. Needs the owner

In order. Nothing here can be done by the assistant: it needs your approval, your accounts or your
wallet.

### Today

1. **Restart the local site.** The dev server on port 8791 stopped during the fix round and nothing
   is listening there now. Start the `outvoted-worker` launch configuration again, or from `web/`:
   `npx wrangler dev --port 8791 --test-scheduled --persist-to <the same state folder as before>`.
2. **Done on 11 November 2026: the studionet redeploy of the fixed contract (s3).** For the record, from `web/`:
   ```bash
   node scripts/deploy.mjs --contract research/outvoted-2.0/outvoted.py --start-id 1 --gen s3 --preflight
   node scripts/deploy.mjs --contract research/outvoted-2.0/outvoted.py --start-id 1 --gen s3
   ```
   Then from the project folder run the smoke steps: `node research/outvoted-smoke-5.mjs deploy prod <tx hash>`,
   then `write c`, `write d`, `write i`, `write p1` (within the hour after `i`), `write s`,
   `write p2`, `write p3`, `write p4`, then `reads` and `summary`. Start id 1 is what the smoke
   script expects; it means old local links such as `/v/4` will show s3's items. That is fine while
   the site is not public. After a public launch, always start above the old latest id.
   Afterwards: restart the local site, add the s2 address to `EARLIER_PRODUCTION` in
   `web/scripts/bench.mjs`, add `makers` to the deployed table in
   `tests/direct/test_layout_compat.py`, and put the s3 address in `README.md`.
3. **Licence: done.** MIT, chosen by the owner on 13 November 2026 (`LICENSE`).

### For the testnet (Bradbury)

4. **Get test GEN.** Claim it at `https://testnet-faucet.genlayer.foundation` for the deployer
   address. Today that is `0xFBFeA7Eeeb4C2c9F63c6bd7A92CEC21d08B83f34` (balance 0). Better: use a
   fresh key for testnet only. Remove the `DEPLOYER_KEY` line from `.env` and the next real deploy
   creates a new key and prints its address to fund. Never reuse or share the key. The audit read
   the faucet's terms as 100 GEN per claim, once a week, for a wallet holding 0.01 ETH on mainnet;
   nobody opened the faucet to confirm.
5. **Approve the SDK upgrade** on the day of the switch, from `web/`:
   ```bash
   npm install --save-exact genlayer-js@2.0.0-rc.3
   npm test
   npm run build
   ```
   It is a release candidate. One test ("gen_call data matches genlayer-js byte for byte") is
   expected to need a small update, and a site built with it is expected to stop writing to
   studionet.
6. **Ask GenLayer** (grant contact or Discord): which `py-genlayer` runner hash is supported on
   Bradbury (ours was read from live contracts there); whether a real deploy caps contract code at
   about 64 KiB (the source is 101,922 bytes; a comment-stripped build is under the cap); the
   endorsed RPC, its rate limits and whether an API key exists; the appeal and finality windows.
7. **Deploy and smoke test**, from `web/`:
   ```bash
   node scripts/deploy.mjs --network bradbury --gen b1 --preflight
   node scripts/deploy.mjs --network bradbury --gen b1
   ```
   then the smoke run in `docs/testnet.md` step 6. Save the transaction ids under `research/` as
   the proof for the grant.
8. **Decide how visitors pay on Bradbury:** a relay in the Worker with its own funded key (a second
   faucet claim, kept as a Wrangler secret, never the deployer key) or wallet connect. Until one is
   built, a Bradbury site is read-only for visitors. A relay also needs a contract change, because
   the sender would no longer be the promise maker.

### For the public website (Cloudflare)

All from `web/`; details in `web/DEPLOY.md`.

9. `npx wrangler login`, then `npx wrangler d1 create outvoted`; paste the id into `database_id`
   under `[[env.production.d1_databases]]` in `wrangler.toml`.
10. Pick the domain (it must be on your Cloudflare account). Set `SITE_ORIGIN` in
    `[env.production.vars]` and uncomment `routes` in `[env.production]` with the same host.
    `npm run deploy:check` lists what is still open.
11. Set a new admin secret (do not reuse the local one from `web/.dev.vars`):
    `npx wrangler secret put ADMIN_TOKEN --env production`, at least 32 random bytes
    (`openssl rand -base64 32`), kept in a password manager.
12. Add the Cloudflare rate limiting rules per IP (Security, WAF, Rate limiting rules):
    `/api/ingest` and `/api/queue` 20 a minute, `/api/admin/*` 10, `/api/report` 10, `/og/*` 120,
    and **POST `/api/relay` 6 a minute** (URI path equals `/api/relay`, method POST, action Block).
    The relay rule was missing live on 20 November 2026: nine POSTs in ten seconds from one address
    all reached the Worker. Without it one address can burn through its share of the relay's daily
    cap in seconds. With it, someone with seven or more addresses can still use up the day's 200
    requests (accepted limit, see section 3); the check for the rule is in `web/DEPLOY.md`,
    "The limits".
    Also turn on **Always Use HTTPS** for the zone (SSL/TLS, Edge Certificates). The Worker
    redirects plain http for pages and the API itself, but the static files that skip the Worker
    (`/js/*`, `/fonts/*`, `/styles.css`, the images) are only covered by this switch. Check:
    `curl -sI http://outvoted.xyz/styles.css` answers 301 with an https location.
13. Put a contact address in `CONTACT_EMAIL` in `web/shared/copy.js` (it is empty, so the privacy
    and terms pages name only the Report link), and read `/privacy` and `/terms` once. They describe
    what the code does; they are not legal advice.
14. Publish: `npm ci`, then `npm run deploy:site`. Wait until
    `node scripts/admin.mjs https://your-domain health` shows `ok: true` and no missing items.
15. Check in a real browser: "Show the post" on a check page (if the embed stays empty, the console
    names the host the security policy blocked, most likely `cdn.syndication.twimg.com`); one page
    in dark mode on a phone; Lighthouse and axe on `/`, a check page, a promise page and
    `/promises`; a `/v/<id>` link pasted into X and WhatsApp.
16. **Move the account to Workers Paid before the announcement, and set a CPU limit.** On the Free
    plan (10 ms of CPU per request) a burst of first-time share cards made Cloudflare stop the
    whole Worker with error 1102 on 20 November 2026, cards and API alike. Once on Paid, add to
    `web/wrangler.toml` in the production section:

    ```toml
    [env.production.limits]
    cpu_ms = 2000
    ```

    (not before: the Free plan refuses a CPU limit), deploy, and verify as described in
    `web/DEPLOY.md`, "Share cards and the CPU limit". Without Paid the Worker only softens this:
    it draws at most 10 new cards a minute per isolate and answers the rest with the static home
    card, so previews keep an image, but error 1102 can still happen under a burst.
17. Point an uptime monitor at `/api/health` (503 means the cron or the contract counts are stale).

### Before the project folder leaves this machine

18. `research/` (working notes and raw network answers) and `.claude/` (local absolute paths) are
    local working folders. `.gitignore` leaves both out of the repository; leave them out of a zip
    too.

### Decisions still open

- Should a promise whose proof page is unreadable 14 days after the deadline end as Broken instead
  of Unclear? Today a maker can avoid Broken by taking the page down.
- Retire studionet once the testnet is live, or keep both?
- Optional: a second Python environment with `genlayer-test` 0.30.0rc2 and `genvm-linter` 0.11.1rc2,
  so the tests can run on GenVM v0.3 itself.

## 3. Known limits accepted for launch

- **The signing key is a raw key in the browser's localStorage.** It holds no value on studionet. A
  script running in the site's origin could read it, which is why the page policy allows scripts
  from this site and X's embed loader only. Revisit before the key ever pays for anything.
- **The X embed loader runs in the site's origin**, after a click. Moving it into a sandboxed frame
  was left out because it could not be checked without a browser.
- **A leader's summary and reasoning are not judged for meaning.** Validators vote on the claim, the
  query and the label, and check the text for shape, links and copied post words. Changing this needs
  a dishonest leader to matter and is inherent to the one-call vote.
- **The X mirror list is best effort.** A mirror under a new name, or a short link that hides an X
  address, is an ordinary page to the contract.
- **Private addresses.** A host name that resolves to a private address passes the contract's link
  filter; blocking those ranges is each node's job.
- **Verification codes are not bound to the deployment.** They carry the promise id and 24 bits of
  the maker's address. The guard is in the deploy script: ids never overlap between deployments.
- **An unverified handle is returned by the views.** Show a handle only when `handle_verified` is true.
- **After the deadline, a non-maker attempt that ends Unclear still stores its model-written
  reasoning** (not its links).
- **Rate limits inside the Worker are per isolate**, and the per-address cap on metrics events lives
  in memory. The per-visitor layer is the Cloudflare rules in step 12.
- **The relay's daily cap can be used up on purpose.** Checks need no proof, the limits are 10 a
  day per visitor and 30 per line (an IPv4 address or an IPv6 /64), and the cap is 200, so seven
  addresses are enough to switch new checks and promises off for everyone until midnight UTC. The
  cost is bounded (testnet funds, the cap and the balance floor), reading and sharing keep
  working, and `admin.mjs relay` shows it. The rate rule in step 12 stops the fast version only.
  If it happens: a challenge (Turnstile) on `/api/relay`, and counting an IPv6 /48 as one line
  (`lineOf` in `web/worker/metrics.js`).
- **Reports are counted per day.** Two different lines on the same UTC day take an item off the
  lists until the owner decides; the same line on several days does not. One person with two
  networks on one day still counts as two; approving an item makes it immune.
- **Two moderate `npm audit` advisories** in satori 0.15.2 (through workers-og 0.0.27) have no fix
  upstream. A test pins that item text never lands inside a tag's attributes on a card.
- **`app.js` and `styles.css` revalidate on every visit** (no hashed file name). Hashed chunks and
  fonts are cached long.
- **No alerting.** Logs are kept by Workers Logs and `/api/health` exists, but nothing notifies you
  of a new report or a cron error unless you set up the uptime monitor and read the reports daily.
- **A fresh mirror shows checks without their panel votes** until the cron catches up (3 per run).
- **The Promises page is empty** on s2, and the worked example on `/how` links a transaction on a
  retired studionet contract (through the Studio explorer, where it still opens).
- **`requirements.txt` pins only `genlayer-test`**; `genvm-linter` and `pytest` are unpinned. Two
  test files use a made-up address at a real domain.
- **On Bradbury, even after a deploy:** visitors cannot submit (step 8); `/api/ingest` answers 501
  for a newly created item and the cron is expected to mirror it within 2 minutes (not run yet);
  panel details (dissent notes, model setup) and queue position are not shown; the wait page still
  polls with Studio calls (unreachable while writes are blocked); the paused banner says the network
  is being upgraded, which is the wrong reason there.
- **English only, by design.** A typed claim in another language is refused; a post in any language
  is checked and its claim restated in English.
