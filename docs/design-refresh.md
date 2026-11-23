# Design refresh: build spec ("Front page")

Status: ready to build. This is a visual redesign. No route, form field, id, request or behaviour changes.

Reference files: the page mock-up (`mock.html`), the card mock-up (`cards.html`, built by a `gen-cards.js` that held the sizing rules in code) and their screenshots at 1280px and at a true 375px were local working files. They are not part of this repository; the result of this spec is the current `web/public/styles.css` and `web/worker/card.js`.

The mock's stylesheet is written against the real markup of `web/src/views/*.js`, `web/public/index.html` and `web/worker/ssr.js` (same class names, same nesting), so sections 1 to 15 of its `<style>` block can replace the body of `web/public/styles.css` almost as they are. Keep the `@font-face` rules at the top of the current file. Leave out the block marked "mock only".

---

## 1. The decision

**Winner: the editorial direction**, renamed "Front page" here. Warm paper, ink type, thin rules instead of boxes, and the verdict as the headline: the largest thing on the page and the only strong colour.

Why it won, judged against the other two:

| | Editorial (winner) | Stamp | Panel |
|---|---|---|---|
| Identity | Clear and calm. A page of record. | Charming, but a costume: tilted stamps, zigzag edges and offset shadows on every surface get loud fast. | Pleasant, but still white rounded cards with soft shadows: the closest to what the owner called generic. |
| Hierarchy | Verdict at up to 200px, then claim, then vote, then evidence. | Verdict sits inside a stamp at 84px at most; the frame competes with the word. | Good, but the verdict shares its row with five large seats. |
| Card at 300px wide | Best. A solid colour band with a 172px word reads as a colour and a word even at thumbnail size. | Weakest. An outlined, rotated stamp on paper loses contrast when small, and "Powered by GenLayer" is as loud as the brand. | Dark gradient card; green text on navy reads, but less than a solid band, and gradients are a satori risk. |
| Diagram | Inline SVG, four nodes, a dashed retry loop, a real tall version for phones, title and description for screen readers. | Four boxes drawn in CSS; fine, but heavier. | HTML nodes with a grouped round; clear, but relies on color-mix and a dense layout. |
| Feasibility | Rules and type only. Almost no new markup. No masks, shadows or gradients. | Needs CSS masks, rotation and dashed borders in satori. | Needs the seat row threaded through many views. |

**Grafted from the panel direction:** the vote is drawn, not only written. A row of small "seats" (one per validator: filled for agreed, a ring for disagreed, a dotted ring for not needed) appears on the result band, in the panel list, in the diagram, in the real example on How it works, and on the share card. Shape carries the vote, so it never depends on colour alone.

**Grafted from the stamp direction:** monospace "receipt" details for facts that are data, not prose (check numbers, dates, the contract line, counters, status chips), and its rule that the dark band for an open promise is plain ink.

**Dropped from the editorial mock:** the strap line under the masthead (new copy, and "no token" does not belong in a header), the two-column result markup that needed new wrappers (done in CSS here), and red rings for "disagreed" (on a False verdict red means agreement, so the ring is ink).

---

## 2. Rules that do not change

- English only. No em dashes in any text people read.
- No betting, money, market or token language beyond what the How it works page already says.
- Pages and cards never show a post's author and never quote the post. Cards never show model names. A promise card shows a handle only when it is verified.
- No inline scripts, no remote assets, no new dependencies. Fonts are the local Inter files. Inline SVG in markup is fine. Inline `style` attributes are allowed by the current policy (`style-src 'self' 'unsafe-inline'` in `web/worker/api.js`), but this spec needs none on pages apart from the bar heights the stats chart already sets.
- No GenLayer logo or artwork. The credit is the words "Powered by GenLayer".
- Every existing id, label, `aria-*` attribute, `role="alert"` and `role="status"` slot, focus style, 44px tap target and the reduced-motion rule stay.
- Do not touch `web/config.js`, `contracts/**`, `web/worker/relay*.js`, or how requests are sent.

---

## 3. Design tokens

### 3.1 Colour

The site already follows `prefers-color-scheme`, so both themes are defined. Contrast ratios below were computed with the WCAG formula, not estimated.

| Token | Light | Dark | Used for | Contrast on paper (light / dark) |
|---|---|---|---|---|
| `--paper` | `#f5f2ea` | `#121110` | page background | |
| `--field` | `#fbf9f4` | `#1a1917` | inputs, callouts | |
| `--ink` | `#16140f` | `#f1ede4` | text, strong rules, primary button | 16.5 / 16.1 |
| `--ink-2` | `#47433a` | `#cbc6ba` | secondary text | 8.8 / 11.1 |
| `--muted` | `#696459` | `#9d978a` | hints, labels, dates | 5.3 / 6.5 (5.6 / 6.1 on `--field`) |
| `--rule` | `#d8d2c3` | `#33302a` | hairlines between rows (decorative only) | not text |
| `--rule-strong` | `#8c8676` | `#7a7468` | borders of controls and chips | 3.2 / 4.1 (meets 3:1 for control edges) |
| `--accent` | `#2438c9` | `#a3b2ff` | focus ring, hover, citation marks, the current waiting step | 7.6 / 9.3 |
| `--on-accent` | `#ffffff` | `#10121f` | text on an accent fill (button hover) | 8.5 / 9.2 on accent |
| `--true` | `#0a6b3c` | `#4fd08a` | True, Kept | 5.9 / 9.6 |
| `--false` | `#b3261e` | `#ff7a70` | False, Broken, errors | 5.8 / 7.4 |
| `--mis` | `#8a5200` | `#f0ad45` | Misleading, cautions | 5.7 / 9.7 |
| `--unv` | `#555d6b` | `#aab2bf` | Not enough evidence, Unclear | 5.9 / 8.8 |

Rules for colour:

- One accent. It never fills anything at rest. It appears on focus, on hover, on citation marks and on the current step of the waiting page.
- Verdict colours appear only on: the verdict word, the filled seats that agreed with it, the small feed tag, and the card band. Nothing else is green, red or amber, except the red retry loop in the diagram and error text.
- The old tinted backgrounds (`--true-bg`, `--false-bg`, `--mis-bg`, `--unv-bg`), `--panel`, `--line`, `--bg`, `--bar`, `--radius` and `--shadow` are removed. Search for leftovers.
- `<meta name="theme-color">` in `web/public/index.html` becomes `#f5f2ea` (light) and `#121110` (dark).

Card colours are fixed (cards do not follow the viewer's theme):

| Status | Band | Text on band | Credit on band | Contrast text / credit |
|---|---|---|---|---|
| True, Kept | `#0a6b3c` | `#ffffff` | `rgba(255,255,255,0.86)` | 6.6 / 5.3 |
| False, Broken | `#b3261e` | `#ffffff` | `rgba(255,255,255,0.86)` | 6.5 / 5.2 |
| Misleading | `#e9a11f` | `#16140f` | `rgba(22,20,15,0.82)` | 8.4 / 6.1 |
| Not enough evidence, Unclear | `#454c59` | `#ffffff` | `rgba(255,255,255,0.86)` | 8.6 / 6.9 |
| Promised (open) | `#16140f` | `#f5f2ea` | `rgba(245,242,234,0.82)` | 16.5 / about 11 |

Card paper is `#f5f2ea`, card ink `#16140f`, card secondary text `#696459` (5.3) and `#47433a` (8.8).

### 3.2 Type

Inter only (the local files, weights 400, 500, 600, 700, 800). The system monospace stack the site already uses is for data. There is no serif. Contrast comes from weight and size.

| Role | Size | Weight | Tracking | Line height |
|---|---|---|---|---|
| Verdict word (True, False, Kept, Broken, Unclear) | `clamp(84px, 23vw, 200px)` | 800 | -0.045em | 1, plus 0.12em bottom padding for descenders |
| Verdict word, medium (Misleading, Promised) | `clamp(56px, 15vw, 160px)` | 800 | -0.045em | 1 |
| Verdict word, long (Not enough evidence) | `clamp(40px, 9.2vw, 96px)` | 800 | -0.04em | 1, balanced wrap (two lines on a phone) |
| Display heading (home, promises, how) | `clamp(40px, 7.4vw, 76px)` | 800 | -0.04em | 1 |
| Page heading (wait, failure, stats, legal, notice) | `clamp(34px, 6vw, 56px)` | 800 | -0.04em | 1 |
| Claim quote | `clamp(22px, 3.2vw, 34px)` | 500 | -0.02em | 1.25 |
| Ask box text | `clamp(19px, 2.4vw, 24px)` | 500 | -0.015em | 1.45 |
| Summary | `clamp(19px, 2.2vw, 22px)` | 500 | -0.01em | 1.5 |
| Lead | `clamp(18px, 2.1vw, 21px)` | 400 | 0 | 1.5 |
| Block heading (Not convinced?, A real example, verify box) | 22px | 800 | -0.02em | 1.05 |
| Body | 17px | 400 | 0 | 1.6 |
| Feed row title, source title, buttons | 16px | 600 to 700 | -0.01em | 1.4 |
| Field label, nav, small buttons | 15px and 14px | 600 to 700 | 0 | |
| Hint | 14px | 400 | 0 | 1.5 |
| Kicker and section label | 12px, uppercase | 700 | 0.14em | 1.4 |
| Feed tag | 12px, uppercase | 800 | 0.12em | 1.4 |
| Mono data (dates, counter, contract, meta, chips, elapsed) | 12px to 14px | 400 to 600 | 0 to 0.04em | 1.6 |

Which size a verdict word gets is decided in CSS by the status class the markup already carries (`.v-MISLEADING`, `.p-OPEN`, `.v-UNVERIFIABLE`), so no markup changes.

### 3.3 Spacing, radii, shadows, motion

- Spacing steps: 4, 8, 12, 16, 24, 32, 40, 56, 72px. Sections on a page are 32 to 56px apart. Columns are 72px apart.
- Page frame: content is at most 1120px wide with a 20px gutter on phones and 40px from 720px. Reading pages (legal, stats, notice, wait) are at most 720px (640px for the wait page), left aligned to the same edge as the masthead.
- Radii: 3px on buttons, inputs and callouts; 2px on chips and the focus ring; 50% on seats and step dots. Nothing else is rounded. No pills.
- Rules: 2px ink for the start of a block (under the masthead, above a section label, under the verdict). 1px `--rule` between rows.
- Shadows: none, except the toast (`0 6px 24px rgba(0,0,0,.18)`).
- Motion: 150ms colour transitions on controls; the arrow on the main button moves 3px on hover; the current waiting step has a slow ring pulse; the loading line has a sheen. All of it stops under `prefers-reduced-motion: reduce` (the existing rule stays, and the current step keeps a static ring).
- Focus: `outline: 3px solid var(--accent); outline-offset: 3px` everywhere. Fields also turn their bottom rule to the accent.

---

## 4. Markup and copy changes (all small, all additive)

Everything else is the stylesheet. These are the only edits outside `styles.css` and `card.js`:

1. **Footer credit.** In `web/public/index.html`, after `<p data-foot-contract></p>`, add
   `<p class="powered" data-foot-powered><a href="https://www.genlayer.com" target="_blank" rel="noopener"><span>Powered by</span> GenLayer</a></p>`.
   Add `powered_by: "Powered by GenLayer"` to `T.en` in `web/shared/copy.js` for the cards. `src/app.js` does not need to touch the new element.
2. **Vote tally in the band.** In `renderCheck` (`views/check.js`) and `renderPromise` (`views/promise.js`), when the item has a jury with a finite `agreed`, add this between the `h1.label` and `p.chips`:
   `<p class="tally"><span class="pips" aria-hidden="true">…</span><span class="tally-line">{voteShort(jury)}</span></p>`
   The pips are one `<i>` per validator, in this order: `agreed` times `<i class="pip-yes"></i>`, `disagreed` times `<i class="pip-no"></i>`, `not_needed` times `<i class="pip-idle"></i>`. Leave the row out when the three counts add up to more than 9 or to 0. `voteShort` already exists in `web/shared/copy.js`. The panel block further down keeps its full vote line as today. Do not name the classes `yes`, `no` or `skip`: `.skip` is the skip link.
3. **How it works.** `views/how.js` is rebuilt around the diagram (section 7).
4. **Promises form.** New proof placeholder and hint, and one `aria-describedby` addition (section 8).
5. **Theme colour.** The two `theme-color` metas (section 3.1).
6. **Cards.** `worker/card.js` layout (section 9), `CARD_VERSION` becomes `"8"`, and `public/og-home.png` is rendered again from the new `homeCard()`.

Nothing else in the views changes. In particular the header keeps `<span class="mark" aria-hidden="true">✓</span>`: the new mark is drawn over it in CSS.

---

## 5. Components

Selectors are the real ones. "Mock section N" points at the numbered comment blocks in the mock's stylesheet.

### 5.1 Masthead (`header.top`) : mock section 3

- A row: brand on the left, `nav[data-main]` on the right, then a full-width 2px ink rule drawn with `.top::after`. No background, no box.
- Brand: 20px, weight 800, tracking -0.03em, 44px tall hit area.
- Mark: two overlapping 16px discs, the first filled ink, the second an ink ring filled with paper, drawn with `.mark::before` and `.mark::after` (the span's own "✓" is hidden with `font-size: 0`). It reads as "one opinion, then a second". It is our own mark, not GenLayer's.
- Nav links: 15px, weight 600, `--ink-2`; hover is ink with a 2px `--rule-strong` underline; the current page (`a.on`) is ink with a 2px ink underline. Underlines are inset box-shadows, so nothing shifts.
- Phone (600px and less): the nav drops to its own row under the brand, left aligned, 14px, 18px apart; the rule sits under it. This is what the current site does, restyled.
- Skip link: ink block, paper text, appears at the top left on focus.

### 5.2 Banner, noscript note, toast : mock sections 3 and 13

- `.banner` (role="status"): `--field` background, 3px amber (`--mis`) left edge, 15px `--ink-2` text, 16px under the masthead, aligned to the content edges.
- `.noscript`: 1px dashed `--rule-strong` border, same width.
- `.toast`: ink block, paper text, 15px weight 600, 3px radius, the one shadow.

### 5.3 Footer (`footer.foot`) with the credit : mock section 3

- Starts with a 2px ink rule (`.foot::before`).
- From 760px, two columns: the disclaimer line (`[data-foot-line]`, 14px muted, at most 40em) on the left; on the right the links (15px, weight 600, ink, no underline until hover), the contract line (12.5px mono, muted) and the credit.
- Credit (`.powered`): a 1px rule, then the link. "POWERED BY" as a 12px uppercase kicker in muted, then "GenLayer" at 18px weight 800 in ink. The whole thing is one link to `https://www.genlayer.com`, opens in a new tab, hover turns it accent. Text only.
- `.foot a` keeps `min-height: 44px` (a test reads this rule).
- Phone: one column, same order.

### 5.4 Hero (`section.hero`) : mock section 4

- 48px above (32px on a phone). Left aligned, never centred.
- `h1` at the display size. `.lead` 20px under it, at most 34em. `.counter` is a mono line 14px under the lead ("1,284 claims checked").

### 5.5 Input card (`form.ask`) : mock section 7

- `.panel` no longer draws a box anywhere. The ask form is: the textarea, the hint, the optional sources box, then a row with "+ Add source links" on the left and the main button on the right, then the error line.
- Textarea: `--field` background, no border except a 2px ink rule along the bottom, 3px top radius, text at the ask-box size, at least 124px tall. Placeholder in `--muted`. Hover: background becomes paper. Focus: 3px accent outline and an accent bottom rule.
- Under the hint, one more line in the same `.hint` style (`.hint.also`, 2px below it): "Seen it on Facebook, Instagram, Threads or TikTok? Paste the claim."
- Source inputs (`#srcbox input`): the same field at 17px.
- "Ask the panel" (`#go`): the primary button with an arrow added by `#go::after` (the button's words do not change).
- Phone: the button is full width directly under the field, with the link button below it.

### 5.6 Sample chips (`.examples button.chip`) : mock section 8

- Not chips any more: ruled rows. A small "TRY AN EXAMPLE" label comes from the group's own `aria-label` through `.examples::before`, then each example is a full-width row, 16px weight 500, at least 48px tall, with a 1px rule under it and a muted arrow at the right. Hover: text and rule turn accent, the arrow moves 3px.

### 5.7 Buttons : mock section 5

| Kind | Rest | Hover | Active | Disabled |
|---|---|---|---|---|
| `.btn` (primary) | ink fill, paper text, 1.5px ink border, 48px tall, 22px side padding, 16px weight 700, 3px radius | accent fill, `--on-accent` text | moves down 1px | 45% opacity, no hover |
| `.btn.ghost` | transparent, ink text, 1.5px ink border | ink fill, paper text | moves down 1px | 45% opacity |
| `.btn.small` and the secondary share buttons | 44px tall, 14px weight 600, 1px `--rule-strong` border | ink fill, paper text | moves down 1px | 45% opacity |
| `.linkbtn` | 15px weight 600, `--ink-2`, underlined, 44px tall | accent | | |
| `button.chip` (promise templates) | 44px tall, 1px `--rule-strong` border, 14px weight 600, 3px radius | ink fill, paper text | | |

Loading: buttons are disabled while a request is in flight (existing behaviour); the disabled style is the loading style. Do not add spinners.

### 5.8 Form fields : mock section 7

- Labels above fields: 15px, weight 700, 24px above and 6px below. Hints under fields: 14px muted, 8px above.
- All inputs and textareas (ask, promises form, report, verify, settle) share the ruled field style of 5.5 at 17px.
- `.grid2` is two columns with a 24px gap; one column at 600px and less.
- `.err` (role="alert"): 14px weight 600 in `--false` with a 3px red left edge. Empty error slots stay hidden.
- Radio rows in the report form keep their 44px height; the radio uses `accent-color: var(--ink)`.

### 5.9 Result band per verdict (`article.result > header.band`) : mock section 9

The band is no longer a tinted box. From top to bottom:

1. `.kicker`: 12px uppercase muted ("SECOND OPINION" or "PUBLIC PROMISE").
2. On a promise, `.by`: 16px weight 700, with the verified chip beside it.
3. `.claim`: the claim quote, at most 26em, balanced wrap.
4. `.label` (the `h1`): the verdict word in the verdict colour at the sizes of section 3.2.
5. `.tally` (new, section 4): a 2px ink rule, then the pips and "4 of 5 validators agreed" at 15px weight 600.
6. `.chips`: the status and confidence chips, then a 1px rule. Without a tally the 2px ink rule sits above the chips instead.

Colour per status, set once as `--v` on the article and used by the word and the filled pips:

| Class | Word | `--v` | Word size |
|---|---|---|---|
| `.v-TRUE` | True | `--true` | large |
| `.v-FALSE` | False | `--false` | large |
| `.v-MISLEADING` | Misleading | `--mis` | medium |
| `.v-UNVERIFIABLE` | Not enough evidence | `--unv` | long |
| `.p-OPEN` | Promised | `--ink` | medium |
| `.p-KEPT` | Kept | `--true` | large |
| `.p-BROKEN` | Broken | `--false` | large |
| `.p-UNCLEAR` | Unclear | `--unv` | large |
| any other status | its own word | `--unv` | large, wraps anywhere |

Pips: 14px circles, 6px apart. `pip-yes` is filled with `--v`. `pip-no` is a 2px ink ring. `pip-idle` is a 2px dotted `--muted` ring. The row is `aria-hidden`; the sentence beside it carries the meaning.

### 5.10 Chips (`span.chip`) : mock section 6

- Small facts, not buttons: 26px tall, 8px side padding, 1px `--rule-strong` border, 2px radius, 12px mono uppercase, `--ink-2`.
- `.chip-provisional`: dashed border. `.chip-final`: ink text and ink border. The verified badge ("✓ Verified X handle") uses `.chip-final`. Tooltips (`title`) stay.

### 5.11 Result body, sources list, meta : mock section 9

- `.result .body` is a plain column, 36px under the band, 32px between sections. Section headings (`h2.k`) are 12px uppercase muted labels.
- `.summary` at the summary size. Reasoning at body size, at most 38em. Long links wrap anywhere.
- Citation marks (`a.cite`): small mono superscripts in accent, no underline until hover.
- Sources (`ol.src`, `ul.src`): ruled rows. The source id (`.sid`) sits in a 34px left gutter in mono muted; the title is a normal underlined link with `padding: 11px 0` (a test reads this rule); the outlet (`.outlet`) is on its own line, 13px muted. A row that is the target of a citation gets a `--field` background and a 3px accent left edge.
- `.flash` (role="status"): `--field` background, 3px accent left edge, weight 600.
- `footer.meta`: a 1px rule, then 12.5px mono muted lines.

### 5.12 Panel block (`section.jury`) : mock section 9

- Label "THE PANEL", then the full vote line at weight 700, then the optional timeline at 14px.
- Seats (`ol.seats > li.seat`): ruled rows, name on the left at weight 500, vote on the right at weight 700 with a 10px mark before it: filled `--v` for agreed, ink ring for disagreed, dotted muted ring for not needed and no vote, dashed amber ring for timed out and error. Extra lines (why, note, setup) run full width under the row in 14px muted.
- Earlier rounds stay in `details.round`; summaries are underlined 14px links, 44px tall.
- From 960px, in browsers that support `:has()`, the panel block moves into a right-hand column beside the evidence (7 to 4 split, 72px gap). This is CSS only: `.result .body:has(> .jury)` becomes a grid and `.jury` is placed in column 2 across all rows. Without `:has()` it stays in the single column. No wrapper is added.

### 5.13 Share row, second panel, report : mock section 9

- `section.share`: a section label over a 2px ink rule, then the buttons. One button is filled (the primary): Reply on X when the check is of an X post found False or Misleading, else Post the card (on phones that can share files, Share card takes its place); the rest use the small bordered style. Order: Reply on X (when it leads), Share card (phones only), Post the card, Reply on X (other labels), Facebook, Threads, WhatsApp, Telegram, Copy image, Save image, Copy link. Phone: the filled button is full width, the others two per row. Under the buttons: one muted line saying the X buttons copy the card image first, then a live line (`role="status"`) with the result of the copy. The card PNG is not fetched on page load: the fetch starts when the pointer, a finger or keyboard focus first reaches the share row (or at the click). The X buttons put the card PNG on the clipboard inside the click and open X's composer through their own link (`web/src/card-image.js`, `web/src/views/share-ui.js`). Threads opens its official web intent (`https://www.threads.com/intent/post` with `text` and `url`) with the same words as the X post and channel `th`.
- `section.more`: its heading ("Not convinced?") is 22px weight 800 in ink over a 2px rule. `.second` puts the ghost button and its hint side by side, wrapping on a phone. "Verify on GenLayer" stays a link button. The report form sits in its `details`, with the summary styled as an underlined link.
- `.back`: 15px weight 600 link, 28px below.

### 5.14 Wait steps and failure (`section.progress`, `section.failure`) : mock section 10

- Heading at the page size, then the lead hint at 18px `--ink-2`.
- `.live-line` (role="status"): 2px ink rule above, 1px rule below, 17px weight 700.
- `.rotated`: 15px with a 3px amber left edge.
- `.steps`: a vertical timeline. Each step has a 32px circle (`.dot`) and a 1.5px connector to the next. Numbers come from a CSS counter, so the empty `span.dot` stays as it is.
  - upcoming: `--rule-strong` ring, number in muted, text in muted;
  - `li.active`: 2px accent ring, accent number, title at weight 800 in ink, and a slow accent ring pulse (static under reduced motion);
  - `li.done`: ink disc with a paper check mark, ink connector, text in `--ink-2`.
- `.elapsed`: mono, tabular figures, under a 1px rule.
- `.slow`: a callout with a 1px `--rule-strong` border and `--field` background, with its small ghost button.
- `.failure`: a short 56 by 6px red bar above the heading (`.failure::before`), the body at 18px, then the action buttons. The `role="alert"` slot keeps the error style.

### 5.15 Feed lists (`.feed > a.item`, `.mine-list`) : mock section 8

- Rows, not boxes. Each `a.item` is a block with a 1px rule under it: the tag on the first line, the title (`.t`, 16px weight 600) under it, the meta line (`.m`, 12px mono muted) last. Hover: the title underlines and the rule turns ink.
- `.tag`: 12px uppercase weight 800 in the verdict colour with an 8px dot before it. `OPEN` is ink with a ring instead of a dot. No tinted backgrounds.
- "Load more" is a small ghost button, left aligned.
- `.empty`: 15px muted, left aligned, a 1px rule below. The loading state (`.empty[role="status"]`) adds a 2px sheen line along that rule.
- `.mine-list`: ruled rows; the kind in weight 700, the preview in muted with an ellipsis, the state at the right in 12px mono uppercase (`ready` green, `failed` red, others muted).
- `.found` (the "already checked" notice on the home page) and `.verify` are the only boxed callouts: 1.5px ink border, `--field` background, 20px padding, 3px radius.
- Home and Promises, from 960px with `:has()` support: the page becomes two columns (7 to 4, 72px gap) with the feed ("Latest checks", "Recent promises") in the right column. CSS only: `main:has(> form.ask)` and `main:has(> #pf)` become grids and the feed section is placed in column 2. The last grid row is `1fr` so a long feed never stretches the form. Without `:has()` the page is one column, as on a phone.

### 5.16 Promise page : mock sections 9 and 4b of the markup

- The band follows 5.9. An open promise shows "Promised" in ink with the countdown chip. A settled one shows Kept, Broken or Unclear with the tally.
- `.by` shows the handle only when verified (existing rule), with the verified chip.
- Body sections (Proof will be at, Deadline, What the validators found, Pages they read) are label plus text; `ul.src` rows have no id gutter.
- `.verify` box as in 5.15; the code sits in a bordered mono chip that selects in one click (`user-select: all`); the link field and "Verify" share a row.
- `.settle`: label, the optional extra-links `details`, the primary button, the hint.

### 5.17 Error states

- Field errors: 5.8.
- Failure screen: 5.14.
- Not found and removed notices (`section.notice`, `article.ssr-notice`): page heading, 17px `--ink-2` text, then the primary button or links. No box.
- Feed load errors use `.empty` with the error sentence.

### 5.18 Stats : mock section 12

- Tiles: no boxes. Each tile has a 2px ink rule on top, a 12px uppercase muted label and a 40px weight 800 value with tabular figures. Grid of 180px minimum columns, 24px gap.
- Tables: ruled rows, 15px, numbers right aligned with tabular figures, header cells as 12px uppercase labels.
- Chart: bars are ink, square, on a 1px ink baseline; the hovered or focused bar turns accent; the tooltip is an ink block with paper mono text; axis labels are 12px mono muted. The class names `.cols`, `.col`, `.bar` stay (a test counts `li.col`).

### 5.19 Legal pages, removals log : mock section 12

- `div.how.legal`: page heading, lead, then sections separated by 1px rules (the first by a 2px ink rule). Section headings 20px weight 800; text `--ink-2`, at most 38em.
- `.removed-list`: ruled rows; the item number in mono ink, the reason and date in `--ink-2`.

### 5.20 Server-rendered article (`article.ssr`) : mock section 14

The same look for readers without scripts, using only the classes `worker/ssr.js` already writes (tests match that markup, so do not change it):

- `.ssr-kicker` as the kicker; the `h1.ssr-claim` at the claim size (weight 500, not a heavy heading);
- `.ssr-label` as the verdict word: coloured text, no background, a 2px ink rule under it. `.ssr-true`, `.ssr-kept`, `.ssr-false`, `.ssr-broken`, `.ssr-misleading`, `.ssr-unverifiable`, `.ssr-unclear`, `.ssr-open` set the colour and, for the medium and long words, the size;
- `h2` as section labels, `.ssr-summary` at the summary size, `.ssr-sources` as ruled rows, `.ssr-panel` in weight 700 over a 2px rule, `.ssr-meta` and `.ssr-explorer` in mono muted, `.ssr-chip` as a small bordered chip.

---

## 6. Name

The owner asked whether to call it "Second Opinion" instead of "Outvoted". The design works with either, and the mock shows "Second Opinion". The swap is one line: `PRODUCT_NAME` in `web/shared/copy.js`. If the name changes:

- do not change `CODE_PREFIX` (it must match the contract);
- the kicker "Second opinion" on result pages would repeat the name right under the masthead, so change `T.en.kicker` to "Panel answer";
- the page titles and descriptions in `web/public/index.html` and the saved image file name follow `PRODUCT_NAME` already, apart from the literal "Outvoted" strings in `index.html`, which need the same edit;
- several tests name the product through `PRODUCT_NAME` and will follow; any that spell "Outvoted" need updating.

This is the owner's call. Build with whatever `PRODUCT_NAME` says.

---

## 7. How it works: the diagram

The page becomes: heading, one-line lead, the diagram, the legend, the real example, three short blocks, two links. The long paragraphs go.

### 7.1 Structure of the page (`renderHow`)

```
div.how
  h1[tabindex=-1]            "How it works"                       (L("nav.how"), unchanged)
  p.lead                     "A second opinion from a panel, not from one AI."   (how.lead, unchanged)
  figure.flow
    svg.wide  (shown from 900px)
    svg.tall  (shown below 900px)
    figcaption.legend
  section.example[aria-labelledby=ex-h]
  div.facts3
    section  A public record
    section  Promises
    section  Free, and no token
  p.how-links                 contract link (when there is a contract), Stats
```

### 7.2 The drawing

Inline SVG in the markup, styled by classes in `styles.css` that use the page's colour variables, so it follows light and dark. No `<img>`, no data URL, no script. Copy both `<svg>` elements from the mock; the coordinates there are final.

Four nodes on one line, joined by ink arrows, with a dashed red arrow looping from node 3 back to node 2:

| # | Node drawing | Title (800, 17px) | Text (400, 14px, two lines) |
|---|---|---|---|
| 01 | circle with three text lines | You paste a post or claim | An X post link, or one sentence / in English. |
| 02 | circle with a magnifier | A proposer gathers evidence | One validator reads the sources / and proposes an answer. |
| 03 | a pill holding five seats: three filled green, one ink ring, one dotted ring | Validators re-check and vote | Each has its own AI setup. / Votes stay sealed until counted. |
| 04 | filled green circle with a check mark | Majority reached | The verdict is recorded publicly / on GenLayer's test network. |

- Loop label, in red, weight 700: "Proposal rejected? A new proposer starts over."
- Numbers "01" to "04" are 12px mono in muted.
- Wide drawing: `viewBox="0 0 1120 320"`. Node centres at x = 125, 415, 705, 995 and y = 150; node radius 34; captions centred under each node at y = 222 (number), 248 (title), 272 and 292 (text); the loop is a curve from (705,114) over y = 46 to (415,110) with its label centred at (560,40).
- Tall drawing (phones): `viewBox="0 0 360 590"`, at most 440px wide. Nodes stacked at x = 60, y = 50, 200, 370, 520, radius 27; captions to the right starting at x = 106; the loop curves on the left side from node 3 up to node 2; its two-line label sits between captions 2 and 3.
- Strokes: 1.5px ink for nodes and arrows; 2px for the glyphs; the loop is 1.5px red, dashed 5 5. Arrowheads are SVG markers; the four marker ids must be unique on the page (`ah`, `ahl`, `av`, `avl`).
- The seats in node 3 use the same three shapes as everywhere else.

### 7.3 Text alternative

Each `<svg>` has `role="img"` and `aria-labelledby` pointing at its own `<title>` and `<desc>` (ids `fw-t`, `fw-d` for the wide one, `ft-t`, `ft-d` for the tall one). Only one drawing is displayed at a time, so a screen reader meets one.

- Title: "How a check works"
- Description: "Step 1: you paste a post or claim. Step 2: a proposer, one validator, gathers evidence and proposes an answer. Step 3: the other validators re-check it and vote. If they reject the proposal, a new proposer starts over at step 2. Step 4: when a majority agrees, the verdict is recorded publicly on GenLayer's test network. If no majority forms, nothing is recorded."

### 7.4 Legend (`figcaption.legend`)

One wrapping row between two 1px rules, 14px `--ink-2`: a filled seat "Agreed"; a ring "Disagreed"; a dotted ring "Not needed: a majority was already reached"; and the sentence "No majority? Nothing is recorded." The seat marks are `span.pips` with one `<i>` each and are `aria-hidden`.

### 7.5 The real example (`section.example`)

Keeps the recorded transaction, the constants and the strings the tests check.

- `h2#ex-h`: "A real example" (how.s3.t), 22px over a 2px ink rule.
- One sentence (new, shorter `how.s3.b`): "In this promise check the first proposal was rejected, a new proposer took over, and its answer was accepted."
- `p.timeline`: the existing `timelineText(EXAMPLE_ROUNDS, L)` line.
- `ol.rounds-list`, one row per round: the round name (`span.round-name`, weight 700), a `span.pips[aria-hidden]` built from that round's votes in recorded order (agreed is `pip-yes`, disagreed is `pip-no`, anything else is `pip-idle`), and the existing counts text (`span.round-votes`, unchanged: "Votes: Disagreed 3 · Not needed 2"). Three columns from 560px, stacked below.
- `p.vote-line`: `voteLine(EXAMPLE_JURY)`, unchanged.
- The explorer link and the short hash, unchanged.

### 7.6 Three short blocks (`div.facts3`)

Three columns from 760px, stacked below. Each is an `h2` (19px, over a 2px ink rule) and 15px `--ink-2` text. New copy keys, so the old long paragraphs (`how.s1.b`, `how.s2.b`, `how.s4.b`, `how.s5.b`, `how.s6.b`) can stay in `copy.js` for the tests that read them, but the page no longer prints `s1`, `s2`, `s4` and `s5` bodies.

| Heading (existing key) | Text (new key) |
|---|---|
| A public record (`how.s4.t`) | `how.s4.short`: "Every verdict is public on GenLayer's test network. A second panel's answer is added, never swapped in." Then the existing link "See the removals log" to `/removed`. |
| Promises (`how.s5.t`) | `how.s5.short`: "The same validators check promises people make about themselves. Before the deadline a promise to do something can be marked Kept once it is done. A promise that something stays true until the deadline is judged only after it has passed. After the deadline: Kept, Broken or Unclear." |
| Free, and no token (`how.s6.t`) | `how.s6.short`: "No money, no betting, no tokens. Answers are AI generated and can be wrong; they are not investment advice." When `config.fees` is set, add the existing `how.s6.relay` sentence as a second paragraph (a test checks it is on the page then, and absent otherwise). |

The two closing links (contract on the explorer when there is one, and Stats) sit in `p.how-links`.

Note for the builder: `how.s2.b` is the only place the site's copy says "Wikipedia" (it lists what the proposer searches). The page stops printing it, which also answers part of the owner's Wikipedia remark.

---

## 8. Promises form

The owner's remark: the promise draft showed a Wikipedia page as proof, and that makes no sense. Nothing in the form's code suggests Wikipedia: the templates point at GitHub and the App Store, and the proof placeholder is a bare `https://`. So a Wikipedia link was typed in by hand (a test promise, or a refilled draft). The real problem is that the field does not say what counts as proof. Fix it with words, not with new validation.

What the proof field should say:

- Label (unchanged): "Where will the proof be?"
- Placeholder (was `https://`): `https://github.com/you/project/releases`
- Hint, `pf.proof_hint` (new text): "The page where the finished result will show: a GitHub release, an app store listing, a changelog page, a published article. An encyclopedia article, or a home page that does not show the result, is not proof. Links to X can't be used."
- Template placeholders, `TEMPLATES` in `web/src/copy.js` (display only, they are never submitted):
  - Ship: `https://github.com/you/project/releases`
  - Launch: `https://apps.apple.com/app/your-app`
  - Publish: `https://the-site.example/your-article`
- The template note (`p[data-tpl-proof]`) moves to sit directly under the proof hint, gets `id="pproof-tpl"`, and the input's `aria-describedby` becomes `"pproof-hint pproof-tpl"`. It shows with a 3px accent left edge. Its words stay ("Good proof: A GitHub release page. Proof hosted by the person who promised is weaker than third-party proof.").
- Promise text placeholder (`pf.text_placeholder`), was "launch the beta of myapp.xyz with working signup": use "ship version 1.0 of my project as a GitHub release", so the example promise and the example proof match.

Layout of the form (mock section 7): templates row, then each field as label, input, hint; deadline and handle side by side; the two closing notes under a 1px rule in 14px muted; the primary button right aligned (full width on a phone); the error slot last. All ids stay: `pf`, `ptext`, `pproof`, `pdate`, `phandle`, `pf-err`, `tpl-h`, and the hint ids.

Out of scope, for the owner to decide later: warning on, or refusing, encyclopedia links in the form or the contract. That would be a behaviour change.

---

## 9. Share cards (`web/worker/card.js`)

Goal: five pieces of text at most, a band of solid colour, the verdict readable when the card is 300px wide.

What is on a card now: the brand, the page address, the claim (or promise), the verdict word, "Powered by GenLayer". The vote is drawn as seats. Gone: the date kicker, the footer sentence, the vote sentence, the summary note under the claim, the reasoning note, the unverified address line, the check-mark image.

Satori rules still apply (see the comment at the top of `card.js`): flex only, inline styles only, solid colours, no pseudo elements, a spacer instead of `space-between`, text that wraps in a `<p style="display:block">`. Yoga sizes boxes border-box; the mock's cards set `box-sizing:border-box` on every padded fixed-size box so the browser shows what satori draws. Keep it in the real markup (satori ignores it). Font family is `Inter, InterExt` (the mock adds system fallbacks only because Inter is not installed on the review machine).

All measures are in px on the 1200 by 630 canvas.

### 9.1 Frame shared by check and promise cards

```
root        1200 x 630, column, background #f5f2ea, colour #16140f, overflow hidden
  top       grows to fill (406 high), column, padding 52 72 0 72, overflow hidden
    header  row, 40 high: mark, brand, spacer, address        (y 52 to 92)
    rule    3 high, #16140f, margin-top 26                    (y 118 to 121)
    [byline]  promise cards only
    claim
  band      224 high, full width, the status colour           (y 406 to 630)
```

- Mark: two 26px discs (radius 13). The first is filled `#16140f`. The second has a 4px `#16140f` border, a `#f5f2ea` fill and `margin-left:-10px`.
- Brand: `PRODUCT_NAME`, 32px, weight 800, letter-spacing -1.2px, 14px to the right of the mark.
- Address: `<host>/v/<id>` or `<host>/p/<id>`, right aligned, 24px, weight 500, `#696459`. If it is wider than 520px at 24px, step down through 22 and 20; if it still does not fit, leave it out.
- Claim: a `<p>` with curly quotes, weight 600, letter-spacing -0.031em, `word-break:break-word`, margin-top 40 (12 after a byline). Sizes and line heights: 58/68, 52/61, 46/54, 42/50. Pick the largest size at which the text takes at most 3 lines and fits the height budget, using the existing `fit()` with the W600 width table and a 1056px box. Height budget: 221px on a check card, 185px on a promise card. If nothing fits, use 42px and cut with an ellipsis (existing `cut()`). `CLAIM_MAX` (110) and `PROMISE_MAX` (140) stay. Keep `line-clamp` as the safety net.
- Byline (promise cards): one line, 26px, weight 700, line height 32, `#696459`, margin-top 32. Text: "@handle promised" when the handle is verified, otherwise "Promise". On an open promise add " · due 9 Dec 2026" (the existing `day()` format). Never an unverified handle, and no maker address.

### 9.2 Band, normal layout (every word that fits beside the credit)

```
band   row, align-items flex-end, padding 0 72 44 66
  word        verdict word
  spacer
  right       column, align-items flex-end
    seats     row of 28px circles            (only with a jury)
    gap       18 high                        (only with a jury)
    credit    "Powered by GenLayer", 24px, weight 600, line height 30, the band's credit colour
```

- Word size: `min(172, floor(760 / w))`, where `w` is the word's width in em at weight 800 (W800 table) minus 0.035em per character. Letter-spacing is `-0.035 * size` px, line height `round(0.93 * size)` px. Results: True, False, Kept, Broken, Unclear 172 (line 160, spacing -6.0); Promised 171; Misleading 148 (line 138, spacing -5.2).
- Keep the style order `font-size:…px;font-weight:800;line-height:…px;letter-spacing:…px;` on the word (a test reads the label back with that pattern).
- The left padding is 66, not 72: heavy capitals have a side bearing, and 66 lines the word up optically with the brand above.
- Seats: one 28px circle (radius 14) per validator, 10px apart, in the order agreed, disagreed, not needed. Agreed: filled with the band's text colour. Disagreed: a 4px ring in the band's text colour. Not needed: a 4px ring at the faint colour (`rgba(255,255,255,0.45)`; on amber `rgba(22,20,15,0.42)`; on ink `rgba(245,242,234,0.42)`). No seats when there is no jury, on an open promise, or when the counts add up to more than 7.
- Positions that result: the credit's box is y 556 to 586 with its right edge at x 1128; the seats are y 510 to 538.

### 9.3 Band, wide layout (a word that would be under 132px beside the credit)

Used by "Not enough evidence", and by any unknown status word that long.

```
band   column, justify-content flex-end, padding 0 72 34 68
  row A   30 high, align-items center, padding-left 4: seats, spacer, credit
  word    margin-top 20, one line
```

- Word size: `min(120, floor(1054 / w))`, line height equal to the size, letter-spacing `-0.035 * size`. "Not enough evidence" comes out at 106px, which is 26px tall on a 300px thumbnail, and keeps the test that wants it on one line at 90px or more.
- Row A sits at y 440 to 470; the word at y 490 to 596.

### 9.4 Fallback layouts

| Case | Layout |
|---|---|
| Long claim | Same frame. The claim steps down 58, 52, 46, 42 and is cut to three lines with an ellipsis. The band never changes size. |
| Text in a script the card fonts lack, or with a symbol they lack (`prepare()` says not covered) | No quote. In its place, the existing line "Read the claim at {url}" (or "Read the promise at {url}"), without quote marks, weight 600, colour `#47433a`, sizes 44, 40, 36 with a line height of 1.2 times the size, at most 2 lines. The band and the address stay. A promise card keeps its byline. |
| No jury recorded | No seats, and no sentence in their place. The credit alone sits at the bottom right. |
| Unknown status word | Grey band (`#454c59`), the word as stored, sized by the same two rules. |
| Removed item | Unchanged: a plain 1200 by 630 `#9ca3af` rectangle, no brand, no text. |
| Home card | See 9.5. |

Emoji in a claim are still drawn from the twemoji images as today.

### 9.5 Home card (`homeCard()`, rendered once into `public/og-home.png`)

```
root   1200 x 630, paper
  top    480 high, padding 52 72 0 72
    header   mark, brand, spacer, "Powered by GenLayer" (24px, weight 500, #696459)
    rule     3 high, margin-top 26
    title    "Check a claim" (T.mode), 136px, weight 800, line height 130, letter-spacing -5.4px, margin-top 34, margin-left -6
    sub      T.home_sub, 34px, weight 400, line height 44, #47433a, margin-top 16, at most 2 lines
  band   150 high, a row of four blocks, no gaps
    True                  336 wide, padding 0 16 26 72, #0a6b3c, white
    False                 288 wide, padding 0 16 26 28, #b3261e, white
    Misleading            288 wide, padding 0 16 26 28, #e9a11f, ink
    Not enough evidence   288 wide, padding 0 16 26 28, #454c59, white (wraps to two lines)
    each: align-items flex-end, 34px, weight 800, line height 36, letter-spacing -1px
```

No kicker, no call to action line, no "independent app" line.

### 9.6 Alt text and versions

- The image alt text written into the page head stays as it is (it already names the verdict and the product).
- Bump `CARD_VERSION` to `"8"` so cached images are redrawn.
- `THEME` in `card.js` takes the colours of section 3.1; the `bar` entries go away.

### 9.7 Checked and not checked

The cards were laid out and viewed in headless Chrome at full size, at 40% and at 300px wide. They were not drawn with satori in this pass. Things to confirm when building: 4px ring borders render inside the 28px box; the negative margin on the second disc of the mark; a `<p>` inside the padded top area clips cleanly at the band. The existing satori layout test (`cards lay out without overflow`) is the gate.

---

## 10. Tests that will need updating

The redesign keeps behaviour, but a few tests assert on words or styles that this spec changes on purpose:

- `test/card.test.mjs`: the check card no longer prints the vote line, "Second opinion · date", the summary note, or "Checked by GenLayer validators (test network)"; the promise card no longer prints the vote line, the reasoning note, "Public promise", or the unverified address. The home card no longer prints "Second opinion", "Ask the panel" or "Independent app built on GenLayer". Replace those with checks for: brand, address, quoted claim, label, "Powered by GenLayer", the number of seat elements, and that no handle shows unless verified. The label-fit test's width limit and the `CARD_VERSION >= 7` check keep passing.
- `test/views.test.mjs`: the CSS tap-target test reads `.foot a` and `.result .src li a`; both rules are kept with the values it wants. The How it works test strings (explorer link, timeline line, both "Votes:" lines, the vote line) are all still on the page.
- `test/site-relay.test.mjs`: the relay sentence is still on How it works when fees are on, and absent otherwise.
- `test/copy.test.mjs` and `test/audit-site.test.mjs` read `how.s1.b` and `how.s4.b` from the copy table; keep those keys.
- `test/worker-ssr.test.mjs`: no markup changes in `ssr.js`, so nothing to update.

Run `npm test` and `npm run build` in `web/` after the change.

---

## 11. Open decisions for the owner

1. **Name.** "Second Opinion" or "Outvoted" (section 6).
2. **The domain on cards.** The mock prints a placeholder host; the real card prints the configured one.
3. **Promise byline on the card.** One short line above the promise ("@handle promised", or "Promise") keeps a promise from being read as a fact check. Drop it if the card must carry five pieces of text and no more.
4. **Encyclopedia links as proof.** This spec only changes the words (section 8). Blocking such links is a separate change.
5. **Favicon and touch icon.** Done in section 13: a small stamp with the letters O and V.

---

## 12. How this was checked

- All three mock-ups were read in full and viewed as screenshots (pages at 1280px and 375px, and the cards).
- The winning mock was rebuilt against the real markup and rendered with headless Chrome at 1280px and at a true 375px (through a 375px frame). Fixed after viewing: a class clash between the "not needed" seat and the skip link, a descender touching the rule under "Kept", a long proof link overflowing on a phone, card boxes sized content-box in the browser.
- Colour contrast was computed, not estimated (section 3.1).
- Not checked: a real `prefers-color-scheme: dark` switch (the dark theme was viewed through a class-scoped specimen with the same values), real Inter (the review machine falls back to Segoe UI, which is slightly wider), the cards in satori, and the `:has()` fallbacks in an old browser.
- No project file other than this document was changed.

## 13. Stamp (added after the owner's review)

The owner liked the rubber stamp of the runner-up mock-up (`research/design-options/stamp-mock.html`) and asked to keep it. It is added to this design as an accent, not as a second look: paper, ink, rules and the giant verdict word stay as they are. Where this section differs from sections 5.1, 5.15 and 9.1, this section wins.

What a stamp is: spaced capitals at weight 800 inside a border in the same colour, a thin second border just inside it, small radius, tilted 2 to 8 degrees. It is drawn in CSS only (`public/styles.css`, section 17 and the `.tag` rule), with no image and no animation, so reduced motion needs nothing. Its colour is the verdict token (`--true`, `--false`, `--mis`, `--unv`, or `--ink`), the same tokens the verdict words already use on paper and in the dark theme, so the text meets AA in both. Borders use `currentColor`, so forced colours keep them.

Where it is used:

- **Wordmark.** `a.brand` keeps its link, its 44px height and its name; the name's own span (`[data-product]`) is the box: 16px (15px on a phone), letter-spacing .09em, 2px ink border, tilted -2deg. The two-disc mark and its `span.mark` are gone from `public/index.html` (a cached old shell hides the span).
- **Feed rows.** `span.tag` (latest checks, the earlier answer on the home page, recent promises, the verdict table on Stats) is a small stamp instead of a dot and a label: 11px, double border, turned around its centre by -2deg, every second row +1.5deg (small angles, so a long label moves about 2px at each end). `span.state` in "Your checks" is the same stamp in its state colour. No markup change.
- **Home hero.** `div.hero-stamps[aria-hidden]` holds three stamps (True, False, Misleading) beside the headline. Shown from 760px wide, in space the hero reserves for them (`padding-right`), so they never sit on text; not shown on a phone, in print, or from 960px to 1179px wide (the first two-column widths, where the hero column is too narrow to give that space away).
- **Result and promise pages.** One small stamp of the answer (`span.stamp.band-stamp[aria-hidden]`, 13px on a phone (11px for "Not enough evidence"), 15px from 760px, tilted -4deg, in `--v`) at the top right of the head, level with the kicker; not printed. The giant coloured word stays the only verdict in text. It is in the client views only; the server's first paint (`worker/ssr.js`) has none. This is an open choice for the owner: it can be removed by deleting that one span in `src/views/check.js` and `src/views/promise.js`.
- **Share cards.** The band and its big word are unchanged. The brand in the header is the stamp wordmark: 26px capitals, 2.6px letter-spacing, 3px ink border, radius 6, 46px high, tilted -2deg (satori draws the rotation cleanly; checked on real PNGs from `worker/dev-cards.js`). `CARD_VERSION` is `"10"` and `public/og-home.png` was rendered again (`?v=9` in `index.html`).
- **Favicon and touch icon.** A stamp on the ink square: a tilted paper box holding the letters O and V. The inline SVG icon in `public/index.html` and `scripts/icons.mjs` (which draws `favicon.ico` and `apple-touch-icon.png`) hold the same shape.

Copy changed in the same pass: the home page is "Check a claim" (title, heading, nav, home card), the lead and the placeholder say a claim from anywhere can be typed (only X links are read as links), and the disclaimer reads "AI generated".
