# Outvoted accuracy benchmark

How often does the panel reach the same label as a professional fact-checker? This folder holds the
claims, and `web/scripts/bench.mjs` and `web/scripts/score.mjs` run and score them (BN-16). The full
run and the published number are BL-09.

The benchmark sends each claim as a typed claim, `check_claim(claim, [], false)`, to a benchmark
contract that nobody else uses, waits for the panel, reads the stored check with `get_check`, and
compares its label with the fact-checker's label mapped to TRUE, FALSE, MISLEADING or UNVERIFIABLE
(shown to users as "Not enough evidence").

Outvoted is English only, and so is the benchmark: every row is an English claim from a fact-check
published in English.

## Files

| File | What it is |
|---|---|
| `claims.schema.json` | The row format (JSON Schema). `bench.mjs` checks the same rules before every run. |
| `claims.sample.json` | 10 sample rows covering all four labels. Every link answered on 10 November 2026, and each row's claim, rating and date were checked against its article (en-001 to en-006 on 9 November, en-007 to en-010 on 10 November). For trying the harness. |
| `claims.json` | The full set of 150 to 200 rows (BL-09, not curated yet). `bench.mjs` uses it when it exists. |
| `results/` | One JSONL file per benchmark contract, written by `bench.mjs`. Created on the first run. `dry-run.jsonl` holds fake results: never publish or commit it. |

## Row format

```json
{ "id": "en-009", "lang": "en",
  "claim": "Coca-Cola's initial transliteration of its name into Chinese produced a rendering whose meaning was 'bite the wax tadpole'.",
  "label": "MISLEADING", "rating": "Mixture", "checker": "Snopes",
  "url": "https://www.snopes.com/fact-check/bite-the-wax-tadpole/",
  "date": "1999-04-05", "topic": "history", "note": "Snopes Mixture maps to MISLEADING." }
```

| Field | Meaning |
|---|---|
| `id` | Stable id such as `en-001`. Never reuse an id for another claim. |
| `lang` | Always `en`. |
| `claim` | One English sentence, 12 to 400 characters, sent exactly as written. Two claims that differ only in case, spacing, a link or the punctuation at the end (`.`, `!`, `?`, `;`, `:`, `,`) are one claim to the contract (it would answer the second from the first), so `bench.mjs` refuses them as duplicates. |
| `label` | The fact-checker's verdict mapped with the table below. |
| `rating` | The fact-checker's own rating word or short phrase, as the article shows it (at most 80 characters). For checkers that rate with a sentence, such as Full Fact, only its first word or phrase. |
| `checker` | The organisation. It must be a verified IFCN signatory on the day the row is added. |
| `url` | The fact-check article (https, final URL after redirects). |
| `date` | When the fact-check was published, `YYYY-MM-DD`. |
| `topic`, `note` | Optional. A topic for balancing the set; a short curator note when the mapping needed judgement. |

Store only the claim, the label and the link. Never copy text from the fact-check article.

## Curating the full set (BL-09)

1. **Size and mix.** 150 to 200 rows. Fact-check archives are mostly FALSE, so add TRUE and
   MISLEADING rows on purpose (aim for roughly 45% FALSE, 20% TRUE, 25% MISLEADING and 10%
   UNVERIFIABLE). Otherwise a panel that always says FALSE looks accurate; `score.mjs` prints that
   baseline next to the result.
2. **Sources.** Fact-checks published in English. Search Google Fact Check Explorer
   (https://toolbox.google.com/factcheck/explorer) and keep verified IFCN signatories, for example
   PolitiFact, Full Fact, Lead Stories, Snopes, AFP, Reuters, AP and AAP FactCheck. Check the status of
   each organisation at https://ifcncodeofprinciples.poynter.org/signatories when you add the row:
   statuses change (on 10 November 2026 Science Feedback and USA TODAY were listed as expired, and every
   organisation named here as verified).
3. **Which claims.**
   - Evergreen: the answer does not change over time. Health myths, science myths, nature facts,
     misattributed quotes, company and film legends, and recurring viral hoaxes work well.
   - No domestic politics, elections, wars or religion. Extra care with health, security and disaster
     claims.
   - No private individuals by name. Rewrite around them if the claim still makes sense.
   - Text only. Skip "this photo shows" or "this video shows" claims: the panel reads no images.
   - Past events or general facts only, never predictions. The contract refuses forecasts, and a past
     quote phrased as "X predicted that ..." can be mistaken for one, so write "X said that ...".
   - Skip fact-checks less than a week old, satire, and anything the checker marks outdated.
4. **Wording.** Start from the checker's own wording of the claim (the "claim" line of the article, or
   `claimReviewed` in its ClaimReview markup). Rewrite only to make one self-contained English
   sentence; any detail you add (a place, a year) must come from the fact-check. When the markup is
   empty or disagrees with the article (the AAP FactCheck row in the sample has an empty claim and
   rating and a later date in its markup), take the claim, rating and date from the article and say so
   in `note`.
5. **Label.** Map the rating with the table below, copy the rating, and add a `note` when you had to
   judge. A second person checks every label against the article before the set is frozen.
6. **Link.** Open every URL and keep the final address (AAP FactCheck links, for example, redirect to
   an address under `/factcheck/`). Some sites refuse scripted requests, so check those in a browser.
7. **Freeze.** Do not edit rows during a run. If a row must change, `bench.mjs` runs it again (it notices
   the changed text) and `score.mjs` leaves its old result out.

## Label mapping

| Label | Use when the fact-checker says | Typical ratings |
|---|---|---|
| TRUE | The claim is accurate, nothing important is missing | True, Correct, Accurate, Mostly True, Correct Attribution |
| FALSE | The claim is wrong, invented or a hoax | False, Pants on Fire!, Incorrect, Fake, Fabricated, Altered, Scam, Misattributed, Lead Stories wording such as "No Cure" |
| MISLEADING | Partly true, or true but leaves a false impression | Half True and Mostly False (PolitiFact), Mixture (Snopes), Missing Context, Misleading, Partly False |
| UNVERIFIABLE | The evidence is not enough to say either way | Unproven, Unsupported, Unverified, Unclear |
| (leave out) | No verdict on a checkable fact | Satire, Opinion, Outdated, explainers without a rating, image or video only |

Rules for the hard cases:

- PolitiFact "Mostly False" maps to MISLEADING: PolitiFact defines it as a statement with an element of
  truth that ignores critical facts. "Mostly True" maps to TRUE. Its "Good Enough to Be True" stories
  show a True meter: copy True.
- Snopes shows some older ratings as retired, for example "Unproven (retired)": copy the rating as the
  article shows it and map it by meaning.
- "No evidence" verdicts: FALSE when the article shows the claim is wrong (the event did not happen, the
  cure does not work); UNVERIFIABLE only when it says the question cannot be settled.
- Quotes: FALSE when the checker shows someone else said it or it was invented; UNVERIFIABLE when the
  checker cannot trace it either way (Snopes "Unproven").
- If a rating fits no row of the table, leave the claim out instead of forcing it.

## Running

Commands run from `web/`. Node is `"/c/Program Files/nodejs/node.exe"` in bash on this machine.

**1. Try the harness without the network.** `--dry-run` mocks the chain (no keys, no network, no writes)
and labels the output as fake:

```
node scripts/bench.mjs --dry-run
node scripts/score.mjs ../bench/results/dry-run.jsonl --claims ../bench/claims.sample.json
```

**2. Deploy a separate benchmark contract.** Same `contracts/outvoted.py` as production, deployed once
per contract version, with a constructor `start_id` far from production ids (for example 900001). Never
use the production contract: `bench.mjs` refuses every address in `web/config.js` and earlier
production addresses, because 200 benchmark checks would flood the public feed and the production
queue. `web/scripts/deploy.mjs` normally writes the address it deploys into `web/config.js`; for the
benchmark pass `--no-config`, so it only prints the address and production stays as it is:

```
node scripts/deploy.mjs --no-config --start-id 900001 --dry-run   # check first, sends nothing
node scripts/deploy.mjs --no-config --start-id 900001
```

**3. Run.**

```
node scripts/bench.mjs --contract 0xBENCH... --limit 40
```

- One transaction at a time: the next claim is sent only after the previous one is decided. A check
  takes about 1 to 5 minutes, so 200 rows take roughly 4 to 16 hours; spread them over several days
  with `--limit`.
- The results go to `../bench/results/<contract>.jsonl`, one file per contract. The next run first
  finishes a transaction that was still pending (it never sends a second one), then continues with the
  rows that have no result.
- Every send is recorded before it is made. If a send fails, or the run is killed during one, the
  transaction may exist without a recorded hash, so the next run sends nothing for `--timeout` minutes
  after it; then it sends that row again (if the first send went through, the contract answers from the
  stored check and the row is marked `reused`).
- Ctrl+C while waiting stops at once. During a send it first waits for the transaction hash and records
  it; press Ctrl+C twice to quit at once.
- A run that waits longer than `--timeout` minutes (default 20) for one transaction stops with exit
  code 2 instead of sending more. Run the same command later. Exit codes: 0 finished, 1 error, 2 a
  transaction may still be pending, 130 interrupted.
- `--retry no_majority,error` sends rows again whose last result had no label. `--only en-001,en-002`
  picks rows (they run in dataset order).
- `BENCH_KEY=0x...` signs with a fixed throwaway key; without it every run makes a new one. Never use
  the deployer key in `.env`.
- Keep the contract to yourself. The contract answers a claim it checked in the last 24 hours (the last
  hour, if the stored answer was "Not enough evidence") from the stored check, without a new panel;
  such rows are marked `reused` and left out of the timing.
- Load on Studio: one cheap status poll every 5 seconds, one full transaction read once it is decided,
  and one contract read per row, far below the 30 contract reads a minute an anonymous caller gets.
- `bench.mjs` writes with genlayer-js 1.1.8, as `web/scripts/call.mjs` does. If studionet moves to the
  Studio release that charges fees (BN-13), it needs the same change as the other write paths.

**4. Score.**

```
node scripts/score.mjs ../bench/results/0xbench....jsonl --claims ../bench/claims.json
node scripts/score.mjs ../bench/results/0xbench....jsonl --claims ../bench/claims.json --json
```

With `--claims`, the dataset decides the expected label (fixes made after the run count), rows edited
since the run are left out, and rows without a result are listed.

## The results file

One JSON object per line; the newest line for a row id counts. A `sending` line is written just before
a transaction is sent, a `pending` line as soon as its hash is known, and a final line when it is
decided.

| Field | Meaning |
|---|---|
| `id`, `expected`, `claim_sha` | The row, its professional label and a hash of the claim text when it ran |
| `contract`, `network`, `mode` | Where it ran; `mode` is `live` or `dry-run` |
| `status` | `sending`, `pending`, `done` (the panel gave a label), `no_majority` (UNDETERMINED), `declined` (the panel agreed the claim is not checkable, is a forecast, or is not written in English: `error` names which), `error` (timeouts, cancellations, other contract errors, or `tx_not_found` for a hash the chain never knew) |
| `tx_hash`, `tx_status`, `check_id` | The transaction, its final status, and the check it created or reused |
| `label`, `confidence`, `evidence_count` | From `get_check`: the stored verdict, the leader's confidence and how many evidence items the validators fetched |
| `rounds`, `rotations` | Consensus rounds, and how many times a new leader had to be picked |
| `duration_s`, `duration_from` | Seconds from creation to acceptance on the chain (`chain`), or as seen by the harness (`wall`) |
| `reused` | The contract answered from a check made earlier (judged from chain times) |
| `error`, `message` | The contract's error code and text, when there is one |
| `submitted_at`, `decided_at` | When the harness sent the transaction and saw it decided |

## What the score means

- **Accuracy**: among rows where the panel gave a label, the share whose label equals the
  fact-checker's. Printed again with rows without a label counted as wrong.
- **Baseline**: what always answering the most common professional label would score on the same rows.
- **Agreement when the panel commits to a label**: among rows where the panel said TRUE, FALSE or
  MISLEADING, the share that matches the professional label. This is the number closest to the
  published reference points below. It is printed again with FALSE and MISLEADING counted as one side,
  the rule the contract's own validators use when they compare answers.
- **"Not enough evidence" rate**: the share of panel labels that are UNVERIFIABLE. The week 1 launch
  target is at most 35% on curated claims.
- **No label**: no majority, declined, or error, as a share of rows with a final result.
- **Confusion matrix**: rows are the fact-checker's label, columns the panel's.
- **Panel runs**: median and 90th percentile time per check, the share that needed more than one round,
  and leader rotations per check.
- Intervals are Wilson 95% score intervals.

## Caveats to publish with the number

- **Published reference points use other datasets.** In version 1 of the Renault, Mosleh and Rand
  preprint ("@Grok Is This True? LLM-Powered Fact-Checking on Social Media", December 2025,
  https://osf.io/preprints/psyarxiv/85quw_v1), on 100 fact-checked posts the Grok bot agreed with
  professional fact-checkers 54.5% of the time and the Perplexity bot 57.7%, against 64.0% agreement
  between fact-checkers; API-access versions of Grok agreed more often, at a rate not significantly
  different from the agreement between fact-checkers.
  Later versions are retitled "Fact-Checking Using AI", so cite version 1 for these figures. Different
  claims, label scales, time periods and matching rules: these numbers are context, not a head-to-head
  comparison.
- **Typed English claims only.** The set does not measure checks of X posts, including posts written
  in other languages, which the panel answers in English.
- **Selection.** Fact-checkers choose what they check, and the set leans towards evergreen myths. It
  says little about fresh rumors, where "Not enough evidence yet" is the expected answer.
- **Leakage.** The fact-check article itself is often in the evidence the validators find, so the number
  partly measures whether the panel finds and follows professional fact-checks.
- **Mapping.** Mapping each checker's scale to four labels is a judgement. The line between FALSE and
  MISLEADING, and UNVERIFIABLE, are the least stable; report the one-side figure next to exact agreement.
- **Sample size.** With 170 rows the interval is about plus or minus 7 points.
- **Time.** The models behind studionet validators change. A result holds for one contract version and
  the run dates. Re-run on a new benchmark contract after any prompt or contract change.
- Dry-run results are fake. Never publish per-claim results about named people.
