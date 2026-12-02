# Outvoted v2: build spec and interfaces

Outvoted was called Verdict until 10 November 2026. The product is English only: every claim, summary
and reasoning is written in English, with English evidence. A post in any language is checked, and
its claim is restated in English. A typed claim must itself be written in English, or the contract
refuses it (`not_english`, section 2). The website asks for promises in English, but the contract
does not check them.

Working spec for the v2 build (9 November 2026, updated 11 November 2026 after the launch audit). It
is the source of truth for the interfaces between the contract, the Worker and the website. What is
done, what needs the owner and the limits accepted for launch: `docs/launch-checklist.md`. Testnet:
`docs/testnet.md`. Detailed task specs:
`research/study/build_now.json` (ids BN-01 to BN-18). Strategy and reasons: `research/study/report.md`.
Paths below are relative to the project root (the folder that holds `docs/`, `contracts/` and `web/`).

## 0. Ground rules for every track

- The project is **not** a git repository. Do not run `git init` and do not commit.
- Edit only the files your track owns (section 1). If you need a change in someone else's file,
  write it under "Requests" in your final report instead. `web/shared/copy.js` and
  `web/test/fixtures/` are read-only for every track.
- Never print, copy or log the contents of `.env` (it holds `DEPLOYER_KEY`) or secrets in `web/.dev.vars`.
- Do not run `npm install` or `pip install`. If a package is missing, report it.
- Do not use the browser tools. Check HTTP with `curl` or node scripts.
- No write transactions to any GenLayer network, except in track A's deploy stage. Read-only RPC
  calls are fine; stay under 30 contract reads (`gen_call`) a minute.
- X: official endpoints only (`publish.x.com` oEmbed, `x.com/intent/*` web intents). No scraping.
- User-facing text: no em dashes. Use commas, colons, parentheses or a middle dot.
- When a test, a fixture or a live check needs text in another language, use Spanish, French or German.
- Windows paths: node is `"/c/Program Files/nodejs/node.exe"` in bash (not on PATH); for npm use
  `PATH="/c/Program Files/nodejs:$PATH" npm ...`. Python: `.venv/Scripts/python`. Run the linter with
  `PYTHONUTF8=1` (it crashes on non-ASCII text otherwise).
- Local ports: track B1 wrangler dev 8792, track B2 card preview 8793, track C dev server 8794,
  integration 8790 and 8791. Stop any server you start before you finish.

## 1. Who owns what

| Track | Owns |
|---|---|
| **A** contract | `contracts/**`, `tests/**`, `requirements.txt`, `web/scripts/{deploy,call,schema,tx,inspect-tx}.mjs`, `web/config.js` (written by the deploy script) |
| **B1** Worker backend | `web/worker/index.js`, new `web/worker/{mirror,chain,api,moderation,metrics,ssr}.js`, `web/migrations/**`, `web/wrangler.toml`, `web/.dev.vars`, `web/test/worker-*.test.mjs` |
| **B2** cards and panel | `web/worker/{card,jury,fonts}.js`, `web/worker/dev-cards.js`, `web/wrangler.cards.toml`, `web/public/og-home.png`, `web/test/{card,jury}.test.mjs` |
| **C** website | `web/src/**`, `web/public/**` (except `og-home.png` and `fonts/`), `web/package.json`, `web/scripts/{serve,mock-api}.mjs`, `web/test/` files not listed for another track |
| **D** benchmark | `bench/**`, `web/scripts/{bench,score}.mjs`, `web/test/bench.test.mjs` |
| lead | `docs/**`, `web/shared/copy.js`, `web/test/fixtures/**`, `README.md`, `.gitignore`, `research/**` |

## 2. Contract v2 (track A)

`contracts/outvoted.py` (formerly `contracts/verdict.py`, class `Outvoted`) replaces v1. Start from `research/exp/contracts/verdict_v2.py` and its tests in
`research/exp/tests/direct/` (34 tests), then apply BN-03, BN-04, BN-08, BN-09 and the contract half of
BN-17, including the four known bugs listed in `research/study/report.md` section 5.

Header: `contracts/outvoted.py` is written for GenVM v0.4 (Testnet Bradbury since its Phase 3; until
2 December 2026 the header was the v0.3 one, same API): line 1 `# v0.4.0`, line 2
its `# { "Depends": ... }` line, and the line after it must not be a comment. Studionet and the test
tool run GenVM v0.2.16, so `tests/direct/twin.py` builds the v0.2.16 twin of the same source (header
lines, import lines, base class and the name of the consensus call swapped, nothing else;
`tests/direct/test_storage.py` pins the swap). Confirm studionet accepts the twin with
`web/scripts/schema.mjs <twin>` (a read-only call).

Constructor: `__init__(self, start_id: int)`. Both counters start at `start_id - 1`; ids never reuse
numbers below `start_id`.

Nobody owns the contract: there is no admin, pause or upgrade method, and the only sender checks are
the requester of a check and the maker of a promise. Hiding and pausing live in the Worker.

Storage: the audit appended one field after the existing ones, `makers` (`TreeMap[str, str]`, maker
address in lowercase to JSON `{"open": <open promises>, "last": <newest created_at>}`), for the
promise limits. No `Check` or `Promise` field changed. Once this version is deployed, add `makers` to
the deployed table in `tests/direct/test_layout_compat.py`.

Where each version is (11 November 2026): the contract live on studionet (generation s2) is version
1.3, frozen in `research/outvoted-1.3/`, without any of the audit's rules below. The fixed source has
not been deployed to any network. Its studionet twin is `research/outvoted-2.0/outvoted.py`.

### Writes

| Method | Returns |
|---|---|
| `check_post(post_url: str, source_urls: list[str], second_opinion: bool)` | check id (an existing id when deduplicated, no consensus round) |
| `check_claim(claim: str, source_urls: list[str], second_opinion: bool)` | check id; the claim must be written in English (see "English only" below) |
| `make_promise(handle: str, text: str, proof_url: str, deadline: str)` | promise id (no model call, so the text's language is not checked). One sender can make a promise every 10 minutes and keep 5 open (`promise_limit`); the text is stored as a reader sees it, without links; the proof link is at most 500 characters and the deadline at most 2 years away |
| `verify_handle(promise_id: int, post_url: str)` | `True` (else a UserError) |
| `settle_promise(promise_id: int, extra_urls: list[str], sig: str = "")` | this attempt's result: `KEPT`, `BROKEN`, `UNCLEAR` or `NOT_YET` (the promise stays `OPEN` for `NOT_YET`, and for `UNCLEAR` until 14 days after the deadline). Anyone but the maker waits between attempts: 24 hours before the deadline, 1 hour after it (`cooldown`). Before the deadline only the maker can add links (`maker_only`). Before the deadline the validators also agree on the kind of the promise: `ONCE` (something to do by the deadline) can be `KEPT` as soon as it is done, `ONGOING` (something that must stay true until or through the deadline, also when only a part of it must) is always `NOT_YET`, and its stored reasoning starts with a sentence saying it can only be judged once the deadline has passed |

Limits every write keeps (the launch audit of 11 November 2026, `tests/direct/test_audit.py`):

- One check an hour per post or claim, whatever links come with the request: a request inside the
  hour gets the existing id, and a second opinion asked inside it is refused
  (`second_opinion_too_soon`).
- Links (sources, proof, extra proof) must be public `https://` pages on port 443 with an ordinary
  host name. Links to X, to a known mirror of it, or to a page that carries an X address in its path,
  query or fragment (an archive, a reader, a translator) are refused with
  `bad_url: Links to X cannot be added: give a public page instead.` X is read only through oEmbed.
  The list is best effort: a mirror under a new name is an ordinary page to it.
- A label that rests only on pages the requester gave is stored as UNVERIFIABLE (`_independent`: the
  leader, every validator's own vote and `_lead_ok` apply it, and `RULES` says it).
- Stored sources: every source link must pass the link rules above; a news link must start with
  `https://news.google.com/` and a Wikipedia link with `https://en.wikipedia.org/wiki/`. A validator
  accepts a leader's answer only when at least half of its news and Wikipedia sources (per kind its
  own search answered for) are items the validator fetched itself.
- Hosts that answer with whatever address is written in them (`nip.io`, `sslip.io`, `xip.io`,
  `localtest.me`, `lvh.me`, `traefik.me`) are refused, and a host must be ASCII letters, digits, dots
  and hyphens (an international name comes as `xn--`). A name that resolves to a private address
  still passes: blocking private ranges is each node's job.
- Promises: text is stored as a reader sees it, without links; a non-maker attempt that settles
  nothing stores no links beyond the proof link; a leader's `NOT_YET` or `UNCLEAR` is accepted only
  by validators that are not high-confidence on `KEPT` or `BROKEN`. Before the deadline a validator
  agrees only if it reads the same kind (`ONCE` or `ONGOING`) as the leader; an answer without a
  valid kind is a model error, and a proposal without one, or with `KEPT` for `ONGOING`, is refused.
- Prompts: `DATE_STYLE` (write dates like "6 August 2012") is in the post extraction prompt and the
  judge prompt, the judge prompt asks that the summary not open with a label word or with Yes or No,
  and `POST_UTC` follows `POST_DAY` (the post's day is a UTC date). These three wordings have not
  been through a live multi-validator run yet.
- Dates a model wrote as numbers or the US way are stored as "6 August 2012". A day followed by a
  count ("On March 3, 1000 people marched") is left as written. A summary longer than 120 characters
  ends at a whole word.

### Views

| Method | Returns |
|---|---|
| `get_check(check_id: int)` | Check dict |
| `get_checks(start_id: int, limit: int)` | Check dicts, newest first; `start_id` 0 means newest; at most 50; stops at the first id |
| `find_post(post_url: str)` / `find_claim(claim: str)` | newest Check dict for that post or claim, or `{}` |
| `get_promise(promise_id: int)` | Promise dict |
| `get_promises(start_id: int, limit: int)` | Promise dicts, same paging |
| `verify_code(promise_id: int)` | `"<CODE_PREFIX>-<id>-<maker hex chars 2..7, lowercase>"`, `CODE_PREFIX = "outvoted"`. The code is not bound to the deployment, so a testnet deploy starts at id 100001 and a redeploy should start above the ids already used (`deploy.mjs` refuses a testnet start id below 100001, and on the same testnet one that is not above the current generation's first id) |
| `stats()` | `{"first_id", "checks", "promises", "latest_check_id", "latest_promise_id", "verdicts": {label: n}, "promise_status": {status: n}}` |

### Check dict (exact keys)

`id` (int), `post_id` (str, "" for typed claims), `post_url` (`https://x.com/i/status/<id>` or ""),
`author` (lowercase handle reported by X, never from the pasted link), `lang` (always "en"), `claim`
(the post's main claim about the world restated in English, which passed the claim check, see "The claim
check"; or the typed English claim as a reader sees it, see `_typed` under "English only"),
`query` (stored, never printed on pages or cards; for a post's claim about its author it may name them),
`verdict` (TRUE, FALSE, MISLEADING, UNVERIFIABLE), `confidence` (high, medium, low), `summary`
(`"<label word>: <short text>"`, or the label word alone; consumers strip the label with `unlabel()`),
`reasoning` (cites evidence ids like [N1]), `sources` (list of `{id, title, outlet, url}` drawn only from
fetched evidence; for a post's claim a news or Wikipedia title is stored as a reader sees it, with any
stretch that repeats the post cut to "...", see "The copy guard"), `evidence_count` (int), `flags` (`{has_media, truncated}`), `prev_id` (int, 0 if none),
`requested_by` (hex address), `created_at` (ISO 8601 UTC), `extra` (dict).

Never store or return X post text (only its hash inside the consensus block). For a post's claim, the
claim, the summary and the reasoning call the post's author "the author": pages and cards never show a
post's author.

### Promise dict (exact keys)

`id`, `maker`, `handle` (lowercase, "" if none), `handle_verified` (bool), `text`, `proof_url`,
`deadline` (YYYY-MM-DD), `status` (OPEN, KEPT, BROKEN, UNCLEAR), `reasoning`, `evidence_urls` (list),
`created_at`, `last_try_at`, `last_result` ("", NOT_YET or UNCLEAR), `settled_at`, `extra` (dict; `kind`:
`ONCE` or `ONGOING`, once the promise was checked before its deadline).

`handle` is what the maker typed until `handle_verified` is true: show a handle as the maker's only
when it is verified (the view docstrings say so).

### English only

- A typed claim must be written in English. The extraction prompt for a typed claim first asks
  `"english"`, with this allowance (`ENGLISH_ALLOWANCE`, repeated in the vote prompt): "Names of
  people, places and products, quoted titles, and short quotations of a few words in quotation marks,
  from other languages are fine inside an English sentence. A claim with no words in another language,
  such as one made only of names and numbers, counts as English." Only an explicit no (`false` or `"false"`) refuses the claim with
  `not_english`. A missing or malformed answer counts as English. `not_english` is decided before
  `forecast` and `not_checkable`.
- Each validator's vote on a typed claim asks `claim_ok`: is it written in English, with the same
  allowance? A validator that finds it is not disagrees (`VJ2:<label>:0`).
- The query may hold names and titles from other languages. Both extraction prompts say it where they
  ask for the query, and every vote says it in `query_ok` (`QUERY_NAMES`): "Names and titles from other
  languages are fine in it." So a query the extraction asked for is never refused for it.
- An accepted typed claim is stored as a reader sees it (`_typed`): compatibility forms folded
  (NFKC), invisible and direction characters dropped, links removed, whitespace collapsed, at most 400
  characters. Its words are otherwise kept as typed. `find_claim` and the Worker's claim key
  (`claimKey()` in `web/worker/mirror.js`, built on `web/shared/claim.js`) deduplicate on that text
  with case folded and the punctuation at its end (`. ! ? ; : ,` and an ellipsis) removed.
  `web/test/fixtures/claim-keys.json` is written by the contract's helpers and read by both test
  suites, so the two sides cannot drift.
- A post can be in any language and is never refused with `not_english`: the extraction step
  restates its main claim in English as one neutral sentence.
- `make_promise` makes no model call, so a promise's language is not checked. The website asks for
  English.

### What each prompt reads

For a claim from a post, the leader's judge prompt and every validator's vote prompt read the same post
(finding F3: before, the leader judged without the post and without its author, and the same node
voted differently as a validator). The handle is `post["author"]` from X's oEmbed answer, never from
the pasted link. Typed claims get no post, no handle, no publish day and no `POST_DAY`. (Until the
audit a typed claim's judge prompt was byte for byte the one deployed on studionet; `RULES` and the
judge prompt's date and Yes or No wording have changed since.)

| Prompt | Typed claim | Claim from a post |
|---|---|---|
| Extraction (`_extract_prompt`; a validator re-running it for a known outcome passes the same author) | today, the claim in `<claim>`, `ENGLISH_ALLOWANCE`, `QUERY_NAMES` | today, "The post is by the X account @handle (the author)" and the publish day, `POST_AUTHOR` on the next line, the post in `<post>`, `POST_CLAIM`, `QUERY_NAMES`; on the leader's second ask also `CLAIM_AGAIN` |
| Judge, leader (`_judge_prompt`) | today, claim, evidence | today, `_post_line` (handle, day, `POST_DAY`, then `POST_AUTHOR` on its own line), `_post_block`, claim, evidence, `POST_ROLE`, `POST_WRITING` |
| Vote, each validator (`_vote_prompt`) | today, claim, query, evidence, `claim_ok` (English), `query_ok` | today, `_post_line` (with `POST_AUTHOR`), `_post_block`, claim, query, evidence, `claim_ok` (central claim, as a fact, then `POST_CLAIM`), `query_ok` (may name the author), `POST_ROLE` |

The judge does not see the query (decision 1 does not ask for it, and it would change the typed prompt),
and it does not get `POST_CLAIM` (the judge cannot refuse a claim). `_post_block` is the post escaped and
cut to `MAX_POST_CHARS` (1500), the same block in all three prompts. The three typed prompts (extraction,
judge and vote) are byte for byte those of v1.2. The exact sentences:

- Opener of the judge and the vote prompt (`_post_line`): "The claim comes from a post by the X account
  @handle (the author), published <day>." followed by `POST_DAY`; for an undated post it ends after
  "(the author)." Then, on its own line, `POST_AUTHOR`.
- `POST_AUTHOR` (finding F5), line 2 of the extraction, judge and vote prompts of a post: ""The author"
  means whoever runs the account, which may be an organization or a team writing as a person, a mascot, a
  rover or a product of its own: a team writing in that voice is no reason to call a claim about what the
  account reports misleading. This does not tell you who runs any account." It holds neither "true" nor
  "evidence" (a test pins this), so it takes away one reason for MISLEADING and never vouches for who runs
  an account: a claim that the author is someone still rests on the evidence.
- `POST_CLAIM` (finding F4), in the post extraction and in every post vote's `claim_ok`, never in the
  judge: "The claim must be a fact about the world that the post states, never a description of the post
  itself: that the author posted, shared or wrote the post or what is in it, what the post's picture or
  video shows or who took it, and which caption or hashtags it carries are not claims. What the post's own
  words say the author did or is doing is a fact about the world and counts."
- `CLAIM_AGAIN`, appended to the end of the extraction task on the leader's second ask (see "The claim
  check"): "An earlier answer to this request repeated the post's own words in the claim. Write the claim
  again in your own words: keep names, numbers and dates, put no words of the post in quotation marks, not
  even a title, and say the rest differently. If the post states no fact about the world, it is not
  checkable." The re-ask never shows the first claim back to the model.
- `POST_ROLE`, before the instruction to judge, in both: "The post is shown so you know where the claim
  comes from, who posted it and when. Apart from showing that the author's account existed and posted
  it then, it is not evidence: it never shows that what it says is true." The judge then reads "Judge the
  claim, not the rest of the post." and the vote "Then judge the claim yourself, not the rest of the post."
- `POST_WRITING`, judge only, after the instructions for "short" and "reasoning": "Do not quote the post:
  describe it in your own words. In "short", call the post's author "the author", and never name or tag
  them or say who or what they are, unless the post's own text names them. In "reasoning", name a person
  only as the cited evidence does, and never write an X handle." ("or say who or what they are" is new for
  F5: the stored short of the Curiosity check had read "The author, NASA's Curiosity rover, ...".)
- Extraction of a post, sentences: "Find the single most important checkable factual claim in the post:
  something that already happened or is the case now, and that can be true or false (not an opinion, a
  joke or a question)." then `POST_CLAIM`, then "When the post states a fact next to a plan or an opinion,
  the fact is the claim; when it states no fact about the world (only an opinion, or a caption that only
  reacts to a picture), it is not checkable." (this replaces v1.2's "What the author says they are doing
  or did counts, ..."), and later "Say only what the post says, as a fact rather than as something its
  author said or posted, and name a product or service the way the post does, adding its better-known
  name when that helps (for example "twttr, the early name of Twitter"). Call the post's author "the
  author" and never name or tag them, even when the claim is about them, unless the post's own text names
  that person. When who wrote the post is not the point of the claim, state the event itself, naming what
  the post names, rather than what the author did. Do not quote the post word for word: use your own
  words, with quotation marks only around a title." Its query:
  "in English, whatever language the post is in. Build it from the claim's names, numbers and key words,
  not from the post's own wording. Names and titles from other languages are fine in it. When the claim
  is about the author, name them in it: by their name if they are well known, else by their handle."
- Vote `claim_ok` for a post: "is the claim written in English and the post's central factual claim, not
  a side detail, stated as a fact rather than as what the author said or posted? The claim may be true or
  false: do not judge its truth here. Different wording, or a post in another language, is fine." then
  `POST_CLAIM`. A validator that answers no prints `VJ2:<label>:0`. `query_ok` adds `QUERY_NAMES` and, for
  a post, "When the claim is about the author, the query may name them."

`RULES`, `POST_DAY`, `POST_ROLE`, `_labels_agree` (MISLEADING never passes over TRUE), `LEAD_KEYS`, the
record fields, every view's keys, the `VJ2` note formats, the outcome codes and the method signatures are
unchanged. The design records, with the scores of the candidate designs, the tests and the changes after
review, are [`research/f3-design.md`](../research/f3-design.md) (the post in every prompt, the copy guard)
and [`research/f4-design.md`](../research/f4-design.md) (the claim check, `POST_CLAIM`, `POST_AUTHOR`; its
section 13 lists the changes after review, which this spec follows).

### The post's day

For a claim from a post with a known publish day (the Snowflake time of its id, else the day on X's
date link; ids from before November 2010 carry no time), the judge and vote prompts end the opener with
one sentence, `POST_DAY`: "The post itself, published on X (called Twitter until 2023) that day, shows
that X and the author's account existed then, even if that was before X's public launch, so a claim that
the author was posting or setting up their account that day is not misleading just because X was not yet
public; the post's date alone does not show when that launch happened." Typed claims, and posts without
a known day, do not get it. The middle clause (new for F3) takes away one reason for MISLEADING, and only
for the author's own posting or account that day: it never makes a claim true, and a claim about a launch
itself still rests on the evidence. The post is never evidence that what it says is true (`POST_ROLE`).

History: in finding F2, x.com/jack/status/20 ("just setting up my twttr", 21 March 2006) came out FALSE,
because the panel reasoned that Twitter did not exist before its July 2006 public launch. With the first
`POST_DAY`, on 10 November 2026, the same post drew no FALSE vote but reached no majority in 4 rounds
(finding F3 in `research/outvoted-smoke-2.json`): the leader judged without the post or its author, and
vague restatements drew MISLEADING votes.

### The copy guard

Post text never leaves the consensus block, and now that the leader reads the post, its query, summary or
reasoning could repeat it. So for a claim from a post a deterministic guard runs on the leader and on
every validator, on the post text each node read itself (compared by `text_hash`).

- Text is read as a reader sees it (`_visible`): NFKC folding, then format characters and other
  default-ignorable code points dropped (the `IGNORABLE` ranges, built from code points so the source
  stays ASCII). `_model_text` applies it to every text a model writes, for typed claims and promises too (a typed claim
  itself stays verbatim).
- Words are `\w+` runs, case folded, with links left out. A post of n words gives runs of
  k = ceil(0.6 n) consecutive words, at least 4 (`COPY_MIN`) and at most 8 (`COPY_MAX`); a post of fewer
  than 4 words has none.
- A field repeats the post when it holds one of those runs with at least one word outside the allowed
  set for a post of at most 5 words (`COPY_SHORT_POST`), or at least two for a longer post. So names,
  numbers and a few shared words are ordinary overlap.
- The allowed set (`_guard_allowed`) is the claim's words outside any run of the post the claim itself
  repeats (a claim that quotes the post does not open the other fields to the quote), plus the author's
  handle for the query. This guard leaves the claim alone, since it is the one field that restates the
  post; the claim has its own, stricter check (next section).
- Guarded fields: the query, the short text of the summary, the reasoning, and every news (N) or
  Wikipedia (W) source title. A requester's page (U) keeps its fixed title.
- The leader repairs and never fails: a copying query first loses every post word outside the allowed
  set, and if nothing is left or it still copies, it is rebuilt from the claim's allowed words with the
  handle first when the claim says "the author" (`_guard_query`, before the search, so validators search
  with the repaired query). A copying short is dropped (the summary is the label word alone). Each copied
  stretch of the reasoning and of a title becomes "..." by whole space-separated words (`_uncopy`,
  `_guard_title`). "@handle" becomes "the author" in the claim, the short and the reasoning (`_untag`).
  Sources are taken from the reasoning before any change, so the guard never changes a label or a source.
- Each validator checks the same predicate in `_lead_ok`, after the text hash (`_post_guard_ok`): no
  "@handle" in the claim, the summary or the reasoning, a claim that passes the claim check (next section),
  no counted run in the query, the short or the
  reasoning, and every N or W title equal to what `_guard_title` makes of it (also for titles the
  validator did not fetch; a title it did fetch must equal its own headline passed through the same
  function). A failure is `VJ2:MISMATCH:0`. What the leader's repairs produce always passes, so an honest
  leader is never rotated for it (20,000 randomized trials and a 1,500-case Unicode test refused none).

This closes known limit F1 (a short post's own words could end up in the search query): for jack/20 a
query that repeats the post is now repaired to words such as "setting up twttr March 2006". Remaining
risks (`research/f3-design.md` section 9 and its changes after review): letters from other scripts that
look like Latin ones are not folded, and a plain name in the summary (not a handle) is stopped only by
the prompt (`POST_WRITING`).

### The claim check

The claim was the one field the copy guard did not cover, and live a claim quoted a photo caption word for
word (finding F4). `_claim_copies(claim, post_text)` is a pure, deterministic check for a claim from a
post. It reads both texts as the copy guard does: `_tokens` of `_visible` text, case folded, links left
out.

- **Free words of the post** (`_post_scan`): a small word (`CLAIM_SMALL`, the query's skip words plus a
  short list such as "about", "just", "my", "up"), a word that holds a digit, a word one character long,
  or a name in the post. A name is a capital then a small letter (Bradley, McLaren) or 2 to 5
  capitals (NASA), but a capitalized first word of a sentence is not a name ("Best" in "Best photo ever.",
  "Funding" in "Funding secured."), and in a post with no small letter at all, capitals are never names.
  Every other word of the post is a **content word**.
- A **run** is a maximal stretch of the claim's words equal to consecutive words of the post.
- The claim **copies** the post when any of these holds:
  1. one run holds `CLAIM_PLAIN` (5) content words;
  2. one run covers all of the post's n words but at most one, with n - 1 at least `CLAIM_WHOLE` (4), and
     holds 2 content words besides a capitalized content word that starts a sentence (a short post
     repeated whole, such as "just setting up my twttr"; "Argentina won the World Cup" restated whole is
     names plus one verb and passes);
  3. text in quotation marks in the claim holds a run with `CLAIM_QUOTE_CONTENT` (2) content words, or a
     run of `CLAIM_QUOTE_RUN` (3) words with at least one content word. The one exception is a quote
     written as a title (every word that is not small or a number is name-like) when the post holds a
     small letter and also capitalizes every content word of that run.
- Quotation marks are double quotes of every style (straight, curly, low, high reversed), guillemets
  single and double, corner brackets, ornament quotes, ``...'' and pairs of double primes, and single
  quotes (straight, curly, low) that do not touch a letter on the outside, so the apostrophes in
  "Bradley's" and "players'" never open a quote. Fullwidth and halfwidth forms fold to these under NFKC.
- The thresholds are fixed numbers, not shares of the post's length: every ratio rule tried fired on
  honest restatements of short headlines.

What happens when it fires (`_extract_claim`, one helper for the leader and the validators):

- **Leader.** The extraction runs before `_guard_query` and before any search. If its claim from a post
  copies, the leader asks the extraction once more with `CLAIM_AGAIN` appended. If the second claim still
  copies, the leader returns `{"error": "not_checkable"}` (an existing outcome, agreed as data), so a
  copying claim is never stored and nothing is fetched for it. A second answer that is itself an outcome
  (for example `forecast`) is returned as it is.
- **Validator, stored path.** `_post_guard_ok` runs `_claim_copies` on the leader's claim and the post
  text the validator read (after the text hash and the "@handle" check). A claim that copies gives
  `VJ2:MISMATCH:0`, with no search and no model call. Validators never re-extract on this path, and an
  honest leader only returns claims that passed the same predicate, so it adds no disagreement.
- **Validator, outcome path.** A validator re-deciding the leader's `forecast` re-runs the extraction
  exactly as the leader did, re-ask included. When the leader's answer is `not_checkable`, the validator
  does not ask again: its own first claim that copies counts as `not_checkable` after one model call. That
  asymmetry only makes agreement on `not_checkable` more likely, and `not_checkable` stores nothing.
- **Typed claims** are never claim-checked or re-asked (a typed claim is checked as typed and stored
  verbatim).

Results on saved data: of the 10 claims the leaders proposed for posts in smoke-2 and smoke-3, only the
stored Oscars-selfie claim copies, and it is the only smoke-3 leader answer the new `_lead_ok` refuses.
In the design's harness, none of 35 honest restatements of short posts (5 to 12 words, headline-style
news posts, French, German and Spanish posts) copied, and all 24 quotes and pastes of a post's phrase
did; the review then narrowed the whole-post rule and widened the set of quotation marks.
`tests/direct/test_f4_claim.py` pins the 10 saved claims, 38 table rows and 13 review rows. Known costs: a headline restated with 5 or more of its content words in order
fires (the leader then asks again); a title the post writes in lowercase or in sentence case fires when
quoted (the re-ask drops the quotation marks); lowercase posts with long names ("nasa's james webb space
telescope launched today") fire when restated; and a paraphrase that keeps up to 4 content words in order
without quotation marks passes, so `POST_CLAIM` is the only guard there. Details:
`research/f4-design.md` sections 2, 3, 6, 11 and 13.

### Live results (F3)

`research/outvoted-smoke-3.json`, 10 November 2026, on studionet: production
`0x593870c8286067f4bcBd18bD01A523F08A9468a0` (generation s1, first id 1) and two sampling contracts
(first ids 910001 and 920001), 15 transactions.

- **F3 is resolved in this sample.** x.com/jack/status/20 came out TRUE (high) in 1 round on all 3
  contracts, with 9 TRUE votes, 1 MISLEADING and no FALSE. Where the proposer's own validator voted, it
  agreed (2 of 3; in the third it was not needed). The stored claims read like "On 21 March 2006, the
  author was setting up their twttr account, the early name of Twitter.", and the queries named jack or
  Jack Dorsey. On one contract `_guard_title` cut headlines that quote the post to "...".
- The contract's own guard is clean on every round's answer and every stored check of all post writes,
  and no post text appears in any raw transaction.
- Other cases: Elon Musk's "funding secured" post was FALSE in 1 round (never TRUE). A Spanish post on the
  Perseverance landing was TRUE with an English claim. The Curiosity landing post was TRUE in round 3. The
  typed claims "Volkswagen used the German slogan "Das Auto" in its advertising" and Descartes with "Je
  pense, donc je suis" were TRUE (not refused), a names-only claim about Mbappe was TRUE in round 3 and
  never `not_english`, a typed Spanish sentence was refused with `not_english` in round 1 and nothing was
  stored, and the Great Wall claim in English was FALSE.
- **F4 (high):** an opinion post (the 2014 Oscars selfie) was stored TRUE as production check 4
  instead of being refused as `not_checkable`, and its claim quotes the caption word for word. The claim
  is the one field the copy guard does not cover. Status after the next round: below.
- **F5 (medium):** for the Curiosity rover's account, two leaders judged MISLEADING because "the
  author" is a human-run account, not the rover, and the stored summary names the account ("NASA's
  Curiosity rover"). Status: below.
- **F6 (low):** a typed claim had a TRUE leader refused with `VJ2:MISMATCH:0` by 3 seats. Not the copy
  guard. Status: below.

### Live results (F4)

`research/outvoted-smoke-4.json`, 10 November 2026, on studionet: production
`0x27014E51b1A7bE7BC00E99e4896Ee586BEAaEedc` (generation s2, first id 1; the s1 contract
`0x593870c8286067f4bcBd18bD01A523F08A9468a0` was added to `EARLIER_PRODUCTION` in `web/scripts/bench.mjs`)
and one sampling contract `0x79444854E1F086dca232a6577CD78B8f1E07ca58` (first id 930001), 13
transactions (2 deploys, 11 checks). The deployed files are frozen in `research/outvoted-1.3/`.

- **The claim check held.** On every round of every post write, `_claim_copies` was false and
  `_post_guard_ok` true (`research/outvoted-smoke-4-guard.py`), no seat printed `VJ2:MISMATCH:0`, and no
  post text appears in any raw transaction. No stored claim quotes a post. A 12-word SpaceX post on the
  first Falcon 9 first-stage landing was stored TRUE ("On 22 December 2015, the Falcon 9 first stage
  landing was confirmed."), not refused. Whether a leader re-asked cannot be seen in the transaction
  data.
- **F7, accepted by the owner (10 Nov 2026).** Joke and opinion posts are checked on the fact they imply rather than always refused. The Oscars selfie is production check 1 on s2, stored TRUE
  after 4 rounds with "At the 2014 Oscars, Bradley Cooper's arm length was a limiting factor in the famous
  selfie photo taken at the ceremony.", a claim about what the picture shows and who took it. Rounds 1 and
  3 had `not_checkable` leaders, each refused by 3 validators with `VJ2:OK:0` (their own first claim was
  checkable and did not copy); round 2's TRUE claim "On 3 March 2014, Bradley Cooper took a group selfie at
  the 86th Academy Awards." was refused (2 MISLEADING, 1 FALSE, with `claim_ok` yes); round 4 was accepted
  3 to 0. On the sampling contract the same post was agreed `not_checkable` in round 1. So the copying half
  of F4 is fixed (the caption is no longer quoted), but the meta-claim half rests on `POST_CLAIM` in the
  prompts and does not always hold. The owner chose to keep this behaviour: nothing quotes the post, and the
  implied fact is a real check. Check 1 stays listed.
- **F8 (accepted with F7):** OREO's "Power out? No problem." post, meant as an opinion sample, was stored
  TRUE in round 1 as "On 4 February 2013, there was a power outage during a major event." The post implies
  the outage, so this is an inference from its words rather than a description of the post; the sample
  was weaker than intended.
- **F5 is resolved in this sample.** The Curiosity landing post was TRUE in round 1 on both contracts,
  with no MISLEADING proposal. The stored claim reads "On 2012-08-06, the author was safely on the surface
  of Mars in Gale Crater." and the short does not say who or what the author is. The claim's ISO date is a
  style residue (a low request to the contract owner: ask for "6 August 2012" style dates).
- **F6: cause found, no change, not reproduced.** By elimination (`research/f4-design.md` section 8): for
  a typed claim everything before the search is the same on every node and two seats passed it, so the 3
  MISMATCH seats failed the one node-dependent check, that a source the validator also fetched shows the
  same headline and outlet. Round 3 passed without N2 and N4, so Google News returned one of them with a
  different headline or outlet on a re-fetch. Relaxing that check would let a leader forge a headline
  shown on cards, so it stays. No typed claim drew `VJ2:MISMATCH:0` in smoke-4.
- **Regressions held:** jack/20 TRUE in 1 round ("On 21 March 2006, the author was setting up twttr, the
  early name of Twitter."), "funding secured" FALSE in 1 round, the Spanish T13 post TRUE with an English
  claim, the typed Descartes claim TRUE and stored verbatim, the typed Great Wall claim FALSE.

### Errors

Every `UserError` message is `"<code>: <plain English sentence>"` so the website can map it. Codes:
`post_unavailable`, `x_unavailable`, `not_checkable`, `forecast`, `not_english`, `too_short`, `bad_url`,
`bad_deadline`, `second_opinion_too_soon`, `no_such_check`, `no_such_promise`, `already_settled`,
`cooldown`, `no_handle`, `handle_not_verified`, `promise_limit`, `maker_only`. On GenVM v0.3 the text
can arrive wrapped as `UserError('<code>: <sentence>')`; the site and the Worker take the wrapper off
(`web/shared/errors.js`). Known outcomes (`OUTCOMES` in the contract) are agreed
as data inside the consensus block and raised only after it (BN-09):

| Code | Sentence |
|---|---|
| `post_unavailable` | That post is deleted, private or does not exist. |
| `x_unavailable` | X did not answer, so try again in a minute. |
| `not_english` | Claims are checked in English, so type the claim in English. |
| `not_checkable` | There is nothing checkable here: it reads as an opinion, a joke or a question. |
| `forecast` | We check what already happened. |

Validators compare `post_unavailable` and `x_unavailable` by reading the post again, and
`not_english`, `forecast` and `not_checkable` (`EXTRACT_OUTCOMES`) by running the extraction step
again (see "The claim check" for the re-ask on that path). `not_checkable` is also the answer when a post
states no fact about the world (an opinion, a caption that only reacts to a picture) and when a leader's
claim from a post still repeats the post's words after one re-ask. `not_english` applies to typed claims
only. It was confirmed live on 10 November 2026: a typed
claim in Spanish was refused in one round, with three `VJ2:not_english:1` notes, and nothing was stored.

Juror notes: each validator function prints `VJ2:<label>:<1|0 claim ok>` before returning, or
`VJ2:ERR` on an exception. Claim ok needs a yes to both `claim_ok` and `query_ok`; for a typed claim,
`claim_ok` means it is written in English. For a known outcome the note is
`VJ2:<this validator's own outcome, or OK>:<1|0 same as the leader>`, for example
`VJ2:not_english:1`. A leader answer that fails the validator's checks gives `VJ2:MISMATCH:0`.
Never print user text.

## 3. Shapes shared by the Worker and the website

### Item

What `/api/v/:id`, `/api/p/:id`, feed entries and the page's boot JSON carry: the fields of the
contract dict except `author`, `query`, the post's text hash and any post text, which the Worker
never serves (`NEVER_SERVED` in `web/worker/mirror.js`); `post_url` is always the handle-free
`https://x.com/i/status/<id>`. Plus

| Field | Meaning |
|---|---|
| `kind` | "v" (check) or "p" (promise) |
| `gen` | contract generation id from `web/config.js` (for example "s1") |
| `tx_hash` | the transaction that created the item, or null if unknown yet |
| `settle_tx_hash` | promises: the latest settle or verify transaction, or null |
| `jury` | Jury object (below) for the creating transaction (checks) or the settling one (promises), or null |
| `provisional` | true until that transaction is FINALIZED |
| `requests` | how many accepted requests resolved to this item (at least 1) |
| `reviewed` | bool; true when the owner approved the item for the public lists (it is then listed whatever the automatic rule in `web/shared/listing.js` says) |
| `verify_code` | promises only, same formula as the contract (`verifyCode()` in `web/shared/copy.js`) |
| `explorer_url` | link to the transaction on the explorer, or to the contract when `tx_hash` is null |

### Jury (built by `web/worker/jury.js`, track B2)

`jury(tx)` takes the `result` object of the raw JSON-RPC call `eth_getTransactionByHash` (the shape in
`web/test/fixtures/*.raw.json`, which wraps it as `{jsonrpc, id, result}`) and returns:

```json
{
  "agreed": 3, "disagreed": 1, "not_needed": 1, "timed_out": 0, "errors": 0,
  "voted": 4, "seats": 5, "rounds_count": 2, "rotations": 1,
  "rounds": [
    { "result": "rejected", "seats": [ { "role": "proposer", "vote": "agreed", "disagreed_at": null, "note": null, "setup": "policy:prd-minimax" } ] },
    { "result": "accepted", "seats": [ ... ] }
  ]
}
```

Counts describe the final round. `voted = agreed + disagreed`. `vote` is one of agreed, disagreed,
not_needed, timed_out, error. `disagreed_at` is "claim", "verdict" or null. A dissent whose note
names an outcome about the claim (`VJ2:not_checkable`, `VJ2:forecast` or `VJ2:not_english`) is
"claim"; one about reading the post (`VJ2:post_unavailable`, `VJ2:x_unavailable` or `VJ2:OK`), or
`VJ2:ERR`, is null. `note` is the validator's `VJ2` line or null. `setup` is the configured model
label; the API removes it unless `SHOW_MODEL_SETUP` is "true". It returns null for a transaction
without consensus data.

### Shared words

`web/shared/copy.js` (read-only for tracks) exports `PRODUCT_NAME`, `CODE_PREFIX`, `LABELS` and `T`
(each holds only `en`), `label(status)`, `t(key)`, `unlabel(s)`, `voteLine(jury)`, `voteShort(jury)`
and `verifyCode(promise)`. No function takes a language. Import it from both the website and the Worker so the final rename stays a
one-line change.

## 4. Worker HTTP API (track B1)

JSON responses use `content-type: application/json`; errors are `{ "error": "<code>", "message"?: "..." }`.

| Route | Answer |
|---|---|
| `GET /api/config` | `{site_origin, product, network, network_label, chain_id, rpc, explorer, fees, contract, gen, mention_genlayer, show_model_setup, writes_paused}`; `network` is `NETWORK` from `web/config.js`, the rest of the network's facts come from `web/shared/networks.js`; `fees` true means a write needs a funded sender, and the site then blocks writes before signing |
| `GET /api/stats` | `{checks, promises, verdicts, writes_paused, updated_at}` |
| `GET /api/feed?kind=v\|p&before=<id>&limit=<n<=50>` | `{items: [Item], next: <id or null>}`; excludes hidden items and everything the listing rule leaves out (`web/shared/listing.js`: checks that are not final, not True/False/Misleading, have fewer than 3 sources, of which one at most may be a link the requester supplied, or abusive text; items that at least 2 different reporters reported (`LIST_REPORTS_TO_UNLIST`; a reporter is one address line as its daily hash, so the same line on another day counts again); items the owner unlisted), and includes whatever the owner approved |
| `GET /api/v/:id`, `GET /api/p/:id` | Item; 404 `not_found` (only when the id is above the known count); 410 `removed` with `{reason, date}`; 503 `unavailable` with `Retry-After` |
| `GET /api/find?post=<status id>` or `?claim=<text>` | `{item: Item or null}` |
| `POST /api/ingest {hash}` | `{kind, id, status, provisional}`; 202 `{status}` while pending; 422 `{error: "failed", status, message}` for UNDETERMINED, timeouts, cancellations or a contract error (message is the contract's error text, such as `not_english: ...`); a transaction no majority accepted (result `MAJORITY_DISAGREE` or `NO_MAJORITY`) gets 422 with status UNDETERMINED even once it reads FINALIZED, whatever its last leader returned; 400 `bad_hash`; 403 `not_ours`; 404 `not_found` for a hash nobody knows (remembered for a few seconds); 501 `unsupported_network` on a node network (Bradbury) for a transaction that created an item, because its receipt carries no id (the cron mirrors the item by id) |
| `GET /api/queue?hash=<hash>` | `{position, pending}` (cached 5 s) |
| `POST /api/report {kind, id, category, note}` | 201 `{ok: true}`; 404 `not_found` when the item does not exist; 429 when over the daily limit (5 per visitor, 10 per address line, where an IPv6 /64 counts as one, 2000 in all, though the first report of the day on an item is still taken). One report changes nothing public; from 2 different reporters on, the item leaves the feed and the sitemap and its page is noindex until the owner decides |
| `POST /api/e {type, kind?, id?, channel?, gen?}` | 204 (metrics beacon); a `lang` field is ignored; a `share_click` channel must be a share code; events are capped at 500 a day per visitor, 1000 per address and 200000 in all |
| `GET /api/metrics` | aggregates for the public /stats page; a referrer host that is not on the known list is counted as `other` |
| `GET /api/health` | `{ok, gen, network, writes_paused, cron_at, stats_at, stats_age_s, mirror: {checks, promises, missing_checks, missing_promises}}`; 503 when the cron has not run for 10 minutes or the contract's counts are older than 15 |
| `GET /api/removed` | `{items: [{kind, id, reason, date}]}` |
| `POST /api/admin/{hide,unhide,review,pause}` | needs `Authorization: Bearer <ADMIN_TOKEN>`; `pause` needs `{paused: true}` or `{paused: false}` (400 otherwise); `review` takes `{kind, id, state: "approve"\|"unlist"\|"auto"}` (or the older `{reviewed: true\|false}`; neither field means approve) and answers 400 without changing anything when `state` or `reviewed` is sent empty, null or mistyped; 503 `admin_disabled` while the secret is not set |
| `GET /api/admin/reports?limit=`, `GET /api/admin/queue?limit=` | same token; `{items: [...]}`: visitors' reports newest first (each with `reports_for_item` and `reporters_for_item`), and the final checks and the promises the listing rule left out (or that count as reported) that the owner has not decided (at most 500; only rows of generations the site serves), each with `kind`, `path` and a `reason` |
| `GET /v/:id`, `/p/:id` | the page shell with this item's meta tags, a server-rendered article and boot JSON |
| `GET /t/:hash` | 302 to the item once known, else the page shell |
| `GET /og/v/:id.png`, `/og/p/:id.png` | share cards |
| `GET /sitemap.xml` | from the mirror, hidden items excluded |

Cron runs every 2 minutes (see BN-06); it also deletes metrics events older than 90 days and reports
older than 365 (`RETENTION` in `web/shared/copy.js`). The app's own pages (`/`, `/promises`, `/how`,
`/stats`, `/removed`, `/privacy`, `/terms`) get the page shell with their own title, description,
canonical and `og:url` (`PAGE_META` in `web/shared/copy.js`); any other unknown path answers 404 with
the shell and `noindex`.

Rules for every route:

- A POST whose `Origin` header names another site answers 403 `cross_origin`.
- Every response carries security headers (`withSecurityHeaders` in `web/worker/api.js`): pages get a
  Content-Security-Policy that allows scripts from this site and X's embed loader only, connections
  to this site and the configured network's RPC only, and no framing; JSON, images and XML get
  `default-src 'none'`. Also `X-Frame-Options: DENY`, `nosniff`, a referrer policy, a permissions
  policy and, over https, `Strict-Transport-Security`. Files served without the Worker (`/js/*`,
  `/fonts/*`, the stylesheet, the images) take theirs from `web/public/_headers`.
- Visitor and address hashes are built from `CF-Connecting-IP` only.
- Contract reads, transaction lookups and explorer calls each have a per-minute budget per isolate
  (`web/worker/chain.js`: cache misses 10, ingests 8, cron 10, transactions 90, explorer 40).

## 5. Page shell (track C writes `web/public/index.html`, track B1 fills it)

`index.html` must contain these markers exactly once:

```html
<html lang="en">
...
<!--meta--> ...default title, description, og:*, twitter:* tags... <!--/meta-->
...
<main id="app"><!--ssr--></main>
<!--boot-->
<script type="module" src="/js/app.js"></script>
```

For `/v/:id` and `/p/:id` the Worker replaces everything between `<!--meta-->` and `<!--/meta-->`
with that item's tags, replaces `<!--ssr-->` with a plain server-rendered article (class `ssr`), and
replaces `<!--boot-->` with
`<script id="boot" type="application/json">{"kind":"v","item":{...},"config":{...}}</script>`
(with `<`, `>` and `&` written as `\u003c`, `\u003e` and `\u0026`). `<html lang>` is always
"en": the Worker sets it on every page it fills, and the server-rendered article carries
`lang="en"` too. The app reads `#boot` and renders the item without a second request. Asset paths
in `index.html` are absolute.

## 6. Config and environment

`web/config.js`, written by `web/scripts/deploy.mjs`:

```js
export const NETWORK = "studionet"; // or "bradbury"; a name from web/shared/networks.js
export const GEN = "s2";
export const CONTRACT = "0x...";
export const FIRST_ID = 1;
```

`NETWORK` is the one network setting. `web/shared/networks.js` holds each network's chain id, RPC,
explorer, whether it is a hosted Studio or a node RPC, whether writes cost GEN, the genlayer-js chain
to sign with, the GenVM line it accepts and the calldata key that carries the method name (`"method"`
on GenVM v0.2, `""` on v0.3 and v0.4). The deploy script, the helper scripts, the Worker and the site read it.
`deploy.mjs` takes `--network`, a required new `--gen`, `--dry-run`, `--preflight` and `--contract`
(README, Commands).

`web/wrangler.toml` `[vars]`: `SITE_ORIGIN` ("" means use the request's origin, for local work only),
`MENTION_GENLAYER` ("false"), `SHOW_MODEL_SETUP` ("false"), `WRITES_PAUSED` ("false"). Secret
`ADMIN_TOKEN` (locally in `web/.dev.vars`; `web/.dev.vars.example` names it). D1 binding `DB`,
migrations in `web/migrations/`.

The public site is `[env.production]`: `workers_dev = false`, `preview_urls = false`,
`ENFORCE_SITE_ORIGIN = "true"` (any other host is redirected to `SITE_ORIGIN` with 301) and its own
D1 binding. `npm run deploy:site` refuses to publish while the database id, `SITE_ORIGIN` or the
route is still a placeholder (`web/DEPLOY.md`). `DEV_GEN`, `DEV_CONTRACT`, `RPC_URL` and
`EXPLORER_API` apply only together with `ALLOW_DEV_OVERRIDES=true`, which is never set in production.

## 7. Tests every track keeps green

- Contract: `.venv/Scripts/python -m pytest tests/direct -q`,
  `PYTHONUTF8=1 .venv/Scripts/genvm-lint lint contracts/outvoted.py`, and `genvm-lint check` on the
  twin (`.venv/Scripts/python tests/direct/twin.py <out.py>` writes it; the installed linter can only
  load the v0.2.16 SDK)
- Web: from `web/`, `"/c/Program Files/nodejs/node.exe" --test test/` (`npm test`)
- Build: from `web/`, `npm run build` (output in `web/public/js/`)

## 8. Copy decisions (all tracks)

- The main mode is "Check a claim"; the call to action is "Ask the panel". Never use "Is this true?".
- Card kicker: "Second opinion".
- Say "GenLayer validators", never "independent AI validators". When models come up: "set up with
  different AI models (some may end up using the same one)".
- UNVERIFIABLE is shown as "Not enough evidence"; the stored label stays UNVERIFIABLE.
- Result pages carry "AI generated assessment, can be wrong · as of <date> · independent app built on
  GenLayer" and a Provisional or Final chip.
- Without a jury: "Checked by GenLayer validators (test network)". With one: `voteLine()`.
- No "@GenLayer" mention unless `MENTION_GENLAYER` is "true". No model names on cards.
- English only: no other language in the interface, on cards or in the contract's output, apart from
  names, quoted titles (people, places, products, outlets) and, in a typed claim, short quotations of a
  few words in quotation marks. The website asks for typed claims and promises in English; the contract
  refuses typed claims in another language (`not_english`).
- A post's author is never shown on pages or cards. The claim and the summary call them "the author" and
  never name or tag them, unless the post's own text names that person, and the summary never says who or
  what the author is; the reasoning names a person only as the cited evidence does. "The author" means
  whoever runs the account, an organization or a team writing as a person, mascot, rover or product
  included. None of them quotes the post word for word: the claim passes the claim check, the other fields
  the copy guard (section 2).
- A claim from a post is a fact about the world that the post states, never a description of the post
  (that it was posted, what its picture shows, who took it, its caption or hashtags). A post with no such
  fact is answered "nothing checkable here" (`not_checkable`).
- Dates: pages, the server-rendered page and cards all print the UTC day, day first ("10 Nov 2026"),
  whatever the visitor's time zone. A check card's kicker reads "Second opinion · 10 Nov 2026"; an
  open promise's reads "Due 31 Dec 2026".
- Owner decisions still open (do not decide them in code): the final product name, a moderator key in
  the contract (v2 has none; hiding lives in the Worker), the relay write path, appeals (out of v2).
