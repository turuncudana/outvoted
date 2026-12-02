// Every string the website shows. The site is English only: there is no language choice, and
// dates and numbers are always formatted in English.
// Words shared with the share cards and the Worker (product name, labels, the vote line, the
// disclaimer) live in web/shared/copy.js and are re-exported from here, so a rename stays a
// one-line change there.
//
// Placeholders use {name}. {product} is filled in automatically.

import { PRODUCT_NAME, CODE_PREFIX, LABELS, T, t, label, unlabel, plainKinds, promiseReasoning, voteLine, voteShort, votesLost, verifyCode, SEATS_MAX } from "../shared/copy.js";

export { PRODUCT_NAME, CODE_PREFIX, LABELS, T, label, unlabel, plainKinds, promiseReasoning, voteLine, voteShort, votesLost, verifyCode, SEATS_MAX };

export const UI = {
  // header, footer, global
  "nav.promises": "Promises",
  "nav.how": "How it works",
  "nav.label": "Main",
  "skip": "Skip to content",
  "foot.line": "Answers come from GenLayer validators, each with its own AI setup, and are recorded on GenLayer's test network. AI generated assessments can be wrong. Not investment advice.",
  // {network} is the network name the Worker reports in /api/config.
  "foot.contract": "Contract {addr} on GenLayer {network}",
  "foot.stats": "Stats",
  "foot.removed": "Removals log",
  "foot.privacy": "Privacy",
  "foot.terms": "Terms",
  "banner.maintenance": "GenLayer's test network is being upgraded, so new requests are paused. Results you already have still work.",
  "banner.paused": "New requests are paused for a moment. Results you already have still work.",
  // A network where this site sends requests for its visitors and pays the fee (the Worker's relay).
  "banner.relay_off": "New requests are switched off on this site for now. Results you already have still work.",
  "banner.relay_empty": "New requests are paused: this site pays the network fee for you and its balance needs a top-up. Results you already have still work.",
  "banner.relay_cap": "Today's free requests are used up. New requests open again after midnight UTC. Results you already have still work.",
  "loading": "Loading…",
  "load_more": "Load more",
  "load_more_failed": "Could not load more. Try again.",
  "copied": "Link copied",
  "copy_manual": "Copy this link",
  "view_tx": "View the transaction",
  "title.home": "Check a claim",

  // home
  "home.lead": "Paste an X post link, or type a claim you saw anywhere. A panel of GenLayer validators gathers the evidence and must reach a majority.",
  "home.counter_1": "1 claim checked",
  "home.counter_n": "{n} claims checked",
  "home.input_label": "X post link or claim",
  "home.placeholder": "Paste an X post link, or type any claim",
  "home.input_hint": "A link like x.com/name/status/123, or a claim in one English sentence. Enter sends it; Shift+Enter starts a new line.",
  "home.social_hint": "Seen it on Facebook, Instagram, Threads or TikTok? Paste the claim.",
  "home.add_sources": "+ Add source links",
  "home.hide_sources": "Hide source links",
  "home.sources_hint": "Optional: up to 3 links the validators should also read. Links to X can't be added here.",
  "home.source_label": "Source link {n}",
  "home.examples": "Try an example",
  "home.latest": "Latest checks",
  "home.feed_empty": "Nothing listed yet. Finished checks with a clear answer and at least three sources show up here.",
  "home.feed_error": "Could not load the latest checks. Try again in a minute.",
  "home.yours": "Your checks",
  "home.err_short": "Give the claim a few more words.",
  "home.err_long": "Keep it under {n} characters.",
  "home.err_link": "Only X post links can be checked directly. For other pages, type the claim and add the page as a source link.",
  "home.err_source": "Source links must start with https://",
  // The contract's own sentence (contracts/outvoted.py _https_list).
  "home.err_x_link": "Links to X cannot be added: give a public page instead.",
  "home.err_post_only": "To check an X post, paste only its link, with nothing else in the box.",
  "home.err_source_long": "Keep each link under 2,000 characters.",
  "home.looking": "Looking for an earlier answer…",
  "home.sending": "Sending to GenLayer…",
  "home.paste_hint": "Paste the words of the post here, in English. The panel will check them as a claim.",
  "home.blocked": "New requests are paused right now.",

  // your checks
  "mine.waiting": "In line",
  "mine.running": "Being checked",
  "mine.ready": "Ready",
  "mine.failed": "Not recorded",
  "mine.check_post": "Post check",
  "mine.check_claim": "Claim check",
  "mine.make_promise": "Promise",
  "mine.settle_promise": "Promise check",
  "mine.verify_handle": "Handle check",

  // an earlier answer for the same post or claim
  "found.title": "Already checked",
  "found.people_1": "1 person asked",
  "found.people_n": "{n} people asked",
  "found.open": "See the answer",
  "found.edit": "Check something else",
  "feed.archive": "Archive",
  "found.fresh": "Check again with today's evidence",

  // second panel
  "second.ask": "Disagree? Ask a second panel",
  "second.wait": "A second panel can be asked 1 hour after the last check (in {m} min).",
  "second.note": "A new panel of GenLayer validators checks it again from scratch. Both answers stay linked.",
  "second.earlier": "Earlier check of the same post or claim: #{id}",
  "second.newer": "Newer check of the same post or claim: #{id}",

  // wait screen
  "wait.title.check_post": "Checking this post",
  "wait.title.check_claim": "Checking this claim",
  "wait.title.make_promise": "Recording your promise",
  "wait.title.settle_promise": "Checking this promise",
  "wait.title.verify_handle": "Checking your X post",
  "wait.title.other": "Waiting for GenLayer",
  "wait.lead": "Usually under 2 minutes, longer if others are in line.",
  // On a node network (Testnet Bradbury): a claim check took 63 s and a post check 148 s there.
  "wait.lead.node": "Usually one to three minutes: a panel of validators on GenLayer's test network checks every request.",
  "wait.sending": "Sending your request...",
  "wait.keep": "You can close this tab: this page's link keeps working.",
  "wait.elapsed": "Elapsed",
  "wait.opening": "Accepted. Opening the result…",
  "wait.finished": "The network has finished. Getting the result…",
  "wait.late": "The network finished this request, but the result is not on this site yet. Reload this page in a minute.",
  "wait.not_found": "GenLayer has not listed this request yet. If you just sent it, wait a few seconds.",
  "wait.lost": "GenLayer's test network does not know this request. Check the link, or ask the panel again.",
  "wait.trouble": "Connection trouble. Still trying…",
  "wait.rotated": "The first proposal was rejected; a new proposer is re-checking.",
  "wait.retrying": "The proposer ran out of time. The network may pick a new one.",
  "wait.retrying_validators": "The validators ran out of time. The network may try again.",
  "wait.slow_title": "Taking longer than usual",
  "wait.slow_body": "GenLayer's test network is busy. Your request stays in line and nothing is cancelled.",
  "wait.keep_waiting": "Keep waiting",

  // stages
  "stage.line": "In line",
  "stage.line_n": "#{n} in line, about {a} to {b} minutes",
  "stage.propose": "A proposer is reading the sources",
  "stage.commit": "Validators are re-checking, votes sealed",
  "stage.commit_k": "{k} of {m} validators done, votes sealed",
  "stage.reveal": "Votes revealed",
  "stage.accepted": "Accepted (provisional)",
  "stage.final": "Final",
  "stage.line.sub": "GenLayer runs one request per contract at a time.",
  "stage.propose.sub": "It reads the sources, then proposes an answer.",
  "stage.commit.sub": "Other validators re-check the proposal; a majority must agree.",
  "stage.reveal.sub": "The sealed votes are opened and counted.",
  "stage.accepted.sub": "Recorded on GenLayer's test network; it becomes final after a short appeal window.",
  "stage.final.sub": "Final on GenLayer's test network.",

  // failures
  "err.no_majority.title": "No majority",
  "err.no_majority.body": "The validators could not agree, so nothing was recorded.",
  "err.timeout.title": "Timed out",
  "err.timeout.body": "No answer arrived in time. Nothing was recorded.",
  "err.stalled.title": "Not finished",
  "err.stalled.body": "The network has not finished this request. If it does, this link will open the result.",
  "err.canceled.title": "Cancelled",
  "err.canceled.body": "The network cancelled this request. Nothing was recorded.",
  "err.busy.title": "The network is busy",
  "err.busy.body": "GenLayer's test network is busy. Try again in a minute.",
  "err.network.title": "No answer from the network",
  "err.network.body": "We could not reach this site's server or GenLayer's test network. Check your connection and try again.",
  "err.maintenance.title": "Paused for an upgrade",
  "err.maintenance.body": "GenLayer's test network is being upgraded, so new requests are paused. Results you already have still work.",
  "err.no_storage.title": "This browser can't keep your promise",
  "err.no_storage.body": "A promise belongs to a key kept in this browser's storage, and storage is blocked here (a private window or a strict setting). Allow storage for this site, or use another browser, then make the promise again.",
  "err.paused.title": "Paused for a moment",
  "err.paused.body": "New requests are paused for a moment. Please try again later.",
  // the relay: this site sends the request and pays the network fee (docs/relay-design.md)
  "err.visitor_limit.title": "That's all for today",
  "err.visitor_limit.body": "You have used today's free requests. This site pays the network fee for each one. Try again tomorrow.",
  "err.daily_cap.title": "Today's requests are used up",
  "err.daily_cap.body": "This site pays the network fee for every request and has reached today's limit. Try again after midnight UTC.",
  "err.relay_low_balance.title": "Paused for a top-up",
  "err.relay_low_balance.body": "This site pays the network fee for you and its balance needs a top-up. Please try again later.",
  "err.relay_unconfigured.title": "Not available right now",
  "err.relay_unconfigured.body": "New requests are switched off on this site for now. Results you already have still work.",
  "err.relay_off.title": "Not available right now",
  "err.relay_off.body": "This site could not send the request for you. Reload the page and try again.",
  "err.relay_busy.title": "One moment",
  "err.relay_busy.body": "Many requests arrived at once. Try again in a few seconds.",
  "err.in_progress.title": "Already on its way",
  "err.in_progress.body": "This request is still being sent, and the network has not confirmed it yet. Wait a minute before trying again.",
  "err.send_failed.title": "The network did not take it",
  "err.send_failed.body": "GenLayer's test network did not accept the request, so nothing was recorded. Try again in a minute.",
  "err.bad_proof.title": "We could not confirm it is you",
  "err.bad_proof.body": "This browser's key did not match the request. Reload the page and try again from the browser that made the promise.",
  "err.proof_required.title": "We could not confirm it is you",
  "err.proof_required.body": "This browser's key did not match the request. Reload the page and try again from the browser that made the promise.",
  "err.proof_expired.title": "That took too long",
  "err.proof_expired.body": "The request was signed too long ago. Try again.",
  "err.proof_used.title": "Already sent",
  "err.proof_used.body": "This request was sent before. Open your promises to see it.",
  "err.post_unavailable.title": "This post can't be read",
  "err.post_unavailable.body": "X did not show this post: it may be deleted, private or age-restricted. You can paste its words instead.",
  "err.post_unavailable.verify": "X did not show this post: it may be deleted, from a protected account, or not visible yet. Check the link to your post, or try again in a few minutes.",
  "err.x_unavailable.title": "X did not answer",
  "err.x_unavailable.body": "X did not answer just now, so the post could not be read. Nothing was recorded. Try again in a few minutes.",
  "err.not_checkable.title": "Nothing to check",
  "err.not_checkable.body": "The validators found no factual claim to check: it reads as an opinion, a joke or a question. Rephrase it as a claim about what happened.",
  "err.forecast.title": "That's a prediction",
  "err.forecast.body": "We check what already happened. Predictions about the future can't be checked.",
  "err.not_english.title": "Not in English",
  "err.not_english.body": "Claims are checked in English, so please type yours in English. A link to an X post works in any language.",
  "err.too_short.title": "Too short",
  "err.too_short.body": "Give the claim or promise a few more words.",
  "err.bad_url.title": "Check the link",
  "err.bad_url.body": "One of the links isn't a public https:// page. Fix it and try again.",
  "err.bad_url_x.title": "Links to X can't be added",
  "err.bad_url_x.body": "Links to X, or to a copy of an X post, can't be used as a source or as proof. Give a public page instead, such as a news article or a release page.",
  "err.bad_deadline.title": "Check the deadline",
  "err.bad_deadline.body": "Pick a real date from today on, at most 2 years away.",
  "err.second_opinion_too_soon.title": "Too soon for a second panel",
  "err.second_opinion_too_soon.body": "A second panel can be asked 1 hour after the last check.",
  "err.no_such_check.title": "Check not found",
  "err.no_such_check.body": "We couldn't find that check.",
  "err.no_such_promise.title": "Promise not found",
  "err.no_such_promise.body": "We couldn't find that promise.",
  "err.already_settled.title": "Already settled",
  "err.already_settled.body": "This promise has already been settled.",
  "err.cooldown.title": "Checked recently",
  "err.cooldown.body": "This promise was checked a short while ago. Anyone but its maker waits 24 hours before the deadline, and 1 hour after it, between checks.",
  "err.promise_limit.title": "Too many promises for now",
  "err.promise_limit.body": "You can make one promise every 10 minutes and keep up to 5 open promises at a time. Wait a little, or settle one of yours first.",
  "err.maker_only.title": "Only the maker can add links yet",
  "err.maker_only.body": "Before the deadline, only the person who made this promise can add proof links. Anyone can add them once the deadline has passed.",
  "err.no_handle.title": "No X handle",
  "err.no_handle.body": "This promise has no X handle to verify.",
  "err.bad_handle.title": "Check the X handle",
  "err.bad_handle.body": "An X handle is 1 to 15 letters, digits or underscores.",
  "err.handle_not_verified.title": "Post not matched",
  "err.handle_not_verified.body": "The validators could not match that post: it must be posted from the promise's X account and contain the code.",
  // No article before {product}: "a" or "an" depends on the name, which may change again.
  "err.not_ours.title": "Not a request to {product}",
  "err.not_ours.body": "This transaction was not sent to this site's contract.",
  "err.failed.title": "Not recorded",
  "err.failed.body": "The request did not go through, so nothing was recorded.",
  "err.refused.title": "Not accepted",
  "err.refused.body": "The validators did not accept this request, so nothing was recorded. Sending the same request again would end the same way.",
  "err.bad_args.title": "Check what you entered",
  "err.bad_args.body": "Part of this request is not in a form the site can send: a text may be too long or too short, or a link may not be a public https:// page. Nothing was recorded. Edit it and send it again.",
  "err.contract.title": "The validators could not finish",
  "err.contract.body": "The validators could not complete this request, so nothing was recorded. Try again in a moment.",
  "err.unknown.title": "Something went wrong",
  "err.unknown.body": "Nothing was recorded. Try again in a moment.",

  // actions on failure screens
  "act.retry": "Try again",
  "act.retry_panel": "Try again with a new panel",
  "act.edit": "Edit and try again",
  "act.paste_text": "Paste the text instead",
  "act.home": "Check something else",
  "act.back": "Back",

  // result page (checks)
  "check.answer": "Panel answer:",
  "check.evidence": "What the evidence shows",
  "check.reasoning": "Reasoning",
  "check.sources": "Sources the validators fetched",
  "check.no_evidence": "The validators could not fetch any evidence for this one.",
  "check.post": "The post",
  "check.show_post": "Show the post (loads X's embed)",
  "check.open_x": "Open on X",
  "check.media": "The post has images or video; the validators read only its text.",
  "check.truncated": "The post's text was cut off; the validators read only the visible part.",
  "check.confidence": "Confidence: {c}",
  "conf.high": "high",
  "conf.medium": "medium",
  "conf.low": "low",
  "chip.provisional": "Provisional",
  "chip.final": "Final",
  "chip.provisional_tip": "Accepted by the validators. It can still be appealed for a short time.",
  "chip.final_tip": "Final on GenLayer's test network.",
  "check.as_of": "as of {date}",
  "check.number": "Check #{id}",
  "check.share": "Share the answer",
  "check.more": "Not convinced?",
  "check.not_found": "Check #{id} doesn't exist.",
  "promise.not_found": "Promise #{id} doesn't exist.",
  "item.unavailable": "This page is temporarily unavailable. Trying again…",
  "item.unavailable_final": "This page is temporarily unavailable. Try again in a minute.",

  // live read
  "live.button": "Verify on GenLayer",
  "live.reading": "Reading the contract on GenLayer…",
  "live.match": "Matches the record on GenLayer's test network (read just now).",
  "live.mismatch": "Differs from the record on GenLayer: {fields}. The record on GenLayer is the reference.",
  "live.failed": "Could not read GenLayer right now. Try again later.",

  // report
  "report.link": "Report",
  "report.title": "Report this page",
  "report.why": "What's wrong?",
  "report.cat.wrong_author": "Wrong author",
  "report.cat.private_person": "About a private person",
  "report.cat.harassment": "Harassment or hate",
  "report.cat.illegal": "Illegal content",
  "report.cat.copyright": "Copyright",
  "report.cat.other": "Other",
  "report.note": "Details (optional)",
  "report.send": "Send report",
  "report.thanks": "Thanks. Every report is reviewed.",
  "report.limit": "You have reached today's report limit. Try again tomorrow.",
  "report.failed": "Could not send the report. Try again later.",
  "report.pick": "Pick a reason.",
  // reason categories in the removal notice: "Removed from this site: <reason>, <date>."
  "reason.wrong_author": "wrong author",
  "reason.private_person": "private person",
  "reason.harassment": "harassment or hate",
  "reason.illegal": "illegal content",
  "reason.copyright": "copyright",
  "reason.legal": "legal request",
  "reason.other": "other",

  // share
  "share.reply": "Reply on X with this verdict",
  "share.post_card": "Post the card",
  "share.whatsapp": "WhatsApp",
  "share.telegram": "Telegram",
  "share.save": "Save image",
  "share.copy": "Copy link",
  "share.post_promise": "Post on X",
  "share.title": "Share",
  "share.facebook": "Facebook",
  "share.threads": "Threads",
  "share.native": "Share card",
  "share.copy_image": "Copy image",
  "share.tip": "The X buttons copy the card image first, so you can paste it into your post.",
  "share.copied": "Card copied. Paste it into your post (Ctrl+V).",
  "share.copied_mac": "Card copied. Paste it into your post (Cmd+V).",
  "share.copied_touch": "Card copied. Paste it into your post (long-press, then Paste).",
  "share.image_copied": "Card image copied.",
  "share.copy_failed": "Could not copy the card here. Use Save image, then add it to your post.",
  "share.native_failed": "Could not open sharing here. Use Save image instead.",
  "share.native_retry": "The card is ready now. Tap Share card again.",

  // prefilled share text ({g} is "GenLayer" or "@GenLayer")
  "st.vote": "{vote} on {g}",
  "st.checked_on": "checked on {g}",
  "st.reply": "Second opinion on this post: {label} ({vote}).",
  "st.reply_nojury": "Second opinion on this post: {label}, checked on {g}.",
  "st.due": "due {date}, to be checked on {g}",
  // The code comes first: X's oEmbed can cut a long post, and the code must survive.
  "st.verify_post": "{code} · My public promise: {text}",

  // the panel
  "panel.title": "The panel",
  "panel.proposer": "Proposer",
  "panel.validator": "Validator {n}",
  "vote.agreed": "Agreed",
  "vote.disagreed": "Disagreed",
  "vote.not_needed": "Not needed",
  "vote.timed_out": "Timed out",
  "vote.error": "Error",
  "vote.unknown": "No vote recorded",
  "panel.at_claim": "disagreed with the claim wording",
  "panel.at_verdict": "disagreed with the verdict",
  "panel.not_needed": "A majority was already reached, so this validator did not need to finish.",
  "panel.note": "Validator's note: {note}",
  "panel.note_tag": "reported by the validator, not checked by consensus",
  "panel.note_claim_ok": "claim wording accepted",
  "panel.note_claim_bad": "claim wording questioned",
  "panel.note_err": "the validator reported an error",
  "panel.note_ok": "found no problem with the request",
  "panel.note_mismatch": "the proposal did not match its own reading",
  "panel.note_verified": "the post matched",
  "panel.note_not_verified": "the post did not match",
  "panel.note_post_unavailable": "could not read the post",
  "panel.note_x_unavailable": "X did not answer",
  "panel.note_not_checkable": "found nothing checkable",
  "panel.note_forecast": "found a prediction",
  "panel.note_not_english": "found the claim was not in English",
  "panel.earlier": "Votes in round {n}",
  "panel.round": "Round {n}: {result}",
  "panel.res.accepted": "accepted",
  "panel.res.rejected": "proposal rejected",
  "panel.res.undetermined": "no majority",
  "panel.new_proposer": "new proposer",
  "panel.contract": "Contract code",
  "panel.setup": "Configured setup: {setup}",
  "panel.models": "The validators are set up with different AI models (some may end up using the same one).",
  "panel.final_round": "Votes in the final round",

  // promises page
  "promises.lead": "Promise something about yourself in public, say where the proof will be and pick a deadline. GenLayer validators check the proof.",
  "promises.recent": "Recent promises",
  "promises.empty": "No promises yet.",
  "promises.feed_error": "Could not load promises. Try again in a minute.",
  "promises.weaker": "Proof hosted by the person who promised is weaker than third-party proof.",
  "pf.templates": "Start from a template",
  "tpl.ship": "Ship",
  "tpl.ship.text": "ship version 1.0 of my project as a GitHub release",
  "tpl.ship.proof": "A GitHub release page",
  "tpl.launch": "Launch",
  "tpl.launch.text": "launch my app on the App Store",
  "tpl.launch.proof": "The App Store or Google Play listing",
  "tpl.publish": "Publish",
  "tpl.publish.text": "publish my first article on a site I don't run",
  "tpl.publish.proof": "The published article on that site",
  "tpl.proof_label": "Good proof: {proof}.",
  "pf.text": "I promise to…",
  "pf.text_placeholder": "ship version 1.0 of my project as a GitHub release",
  "pf.text_hint": "Something about yourself that a public page can prove. Please write it in English.",
  "pf.proof": "Where will the proof be?",
  "pf.proof_hint": "The page where the finished result will show: a GitHub release, an app store listing, a changelog page, a published article. An encyclopedia article, or a home page that does not show the result, is not proof. Links to X can't be used.",
  "pf.deadline": "Deadline",
  "pf.deadline_hint": "The end of this day (UTC).",
  "pf.deadline_limit": "At most 2 years from today.",
  "pf.handle": "Your X handle (optional)",
  "pf.handle_hint": "Shown only after you prove it with a post from that account.",
  "pf.submit": "Make the promise",
  "pf.rules": "Before the deadline you can ask for a check as soon as you're done: a promise to do something can be marked Kept then. A promise that something stays true until the deadline is judged only after it has passed, so ask for that check soon after the deadline. After the deadline anyone can ask.",
  "pf.identity": "Your promise belongs to this browser: it keeps the key that can ask for an early check and verify your handle. If you clear this site's data or switch browsers, you can no longer manage the promise.",
  "pf.err_text": "Describe the promise in a few more words.",
  "pf.err_proof": "The proof link must start with https://",
  "pf.err_deadline": "Pick a deadline from today on.",
  "pf.err_deadline_far": "Pick a deadline at most 2 years from today.",
  "pf.err_proof_long": "Keep the proof link under {n} characters.",
  "pf.err_handle": "An X handle has 1 to 15 letters, digits or underscores.",

  // promise page
  "promise.by": "@{handle} promised",
  "promise.unverified": "Unverified · {addr}",
  "promise.verified": "Verified X handle",
  "promise.proof": "Proof will be at",
  "promise.proof_done": "Proof",
  "promise.deadline": "Deadline",
  "promise.deadline_val": "End of {date} (UTC)",
  "promise.due_n": "Due in {n} days",
  "promise.due_1": "Due in 1 day",
  "promise.due_0": "Due today",
  "promise.over_1": "The deadline passed 1 day ago",
  "promise.over_n": "The deadline passed {n} days ago",
  "promise.found": "What the validators found",
  "promise.evidence": "Pages they read",
  "promise.last_not_yet": "Checked on {date}: not yet, so the promise stays open.",
  "promise.last_unclear": "Checked on {date}: unclear. The promise stays open until 14 days after the deadline.",
  "promise.result.KEPT": "Result of this check: Kept. The validators found the proof.",
  "promise.result.BROKEN": "Result of this check: Broken.",
  "promise.result.UNCLEAR": "Result of this check: Unclear. The promise stays open until 14 days after the deadline.",
  "promise.result.NOT_YET": "Result of this check: Not yet. The promise stays open.",
  "promise.verified_now": "Your X handle is verified. It now shows on the page and the card.",
  "promise.settle_maker": "I did it: check now",
  "promise.settle_all": "Check it now",
  "promise.settle_title": "Ask the validators to check it",
  "promise.settle_hint_before": "Before the deadline a promise to do something can be marked Kept once it is done. A promise that something stays true until the deadline is judged only after it has passed. Until then it stays open.",
  "promise.settle_hint_after": "The validators read the proof page and decide Kept, Broken or Unclear.",
  "promise.extra": "Add proof links (optional)",
  "promise.extra_label": "Extra proof link {n}",
  "promise.cooldown": "Checked less than an hour ago. You can ask again after {time}.",
  "promise.maker_only": "Before the deadline, only the person who made this promise can ask for a check.",
  "promise.number": "Promise #{id}",
  "promise.all": "All promises",
  "promise.made": "Made on {date}",
  "promise.settled_on": "Settled on {date}",

  // verify the handle
  "verify.title": "Verify your X handle",
  "verify.body": "Post this from @{handle} so the validators can confirm the promise is yours. Until then, your handle stays hidden.",
  "verify.code": "Your code",
  "verify.post": "Post it on X",
  "verify.posted": "I posted it: paste the link to your post",
  "verify.submit": "Verify",
  "verify.err_link": "Paste the link to your X post (x.com/name/status/123).",
  "verify.no_handle": "You didn't add an X handle, so this promise shows your browser's address instead.",

  // how it works
  "how.lead": "A second opinion from a panel, not from one AI.",
  "how.s3.t": "A real example",
  // The diagram (docs/design-refresh.md section 7): four steps, each a title and two short lines,
  // the loop back from step 3 to step 2, the legend, and the text read out in place of the drawing.
  "how.d.title": "How a check works",
  "how.d.desc": "Step 1: you paste a post or claim. Step 2: a proposer, one validator, gathers evidence and proposes an answer. Step 3: the other validators re-check it and vote. If they reject the proposal, a new proposer starts over at step 2. Step 4: when a majority agrees, the verdict is recorded publicly on GenLayer's test network. If no majority forms, nothing is recorded.",
  "how.d1.t": "You paste a post or claim",
  "how.d1.a": "An X post link, or one sentence",
  "how.d1.b": "in English.",
  "how.d2.t": "A proposer gathers evidence",
  "how.d2.a": "One validator reads the sources",
  "how.d2.b": "and proposes an answer.",
  "how.d3.t": "Validators re-check and vote",
  "how.d3.a": "Each has its own AI setup.",
  "how.d3.b": "A majority must agree.",
  "how.d4.t": "Majority reached",
  "how.d4.a": "The verdict is recorded publicly",
  "how.d4.b": "on GenLayer's test network.",
  "how.d.loop": "Proposal rejected? A new proposer starts over.",
  "how.d.loop.a": "Proposal rejected?",
  "how.d.loop.b": "A new proposer starts over.",
  "how.legend.not_needed": "Not needed: a majority was already reached",
  "how.legend.none": "No majority? Nothing is recorded.",
  "how.s3.short": "In this promise check the first proposal was rejected, a new proposer took over, and its answer was accepted.",
  "how.s4.short": "Every verdict, and every change to the contract's code, is public on GenLayer's test network. A second panel's answer is added, never swapped in. Items can be hidden from this site, for example for legal reasons, and every removal is listed in the removals log.",
  "how.s5.short": "The same validators check promises people make about themselves. Before the deadline a promise to do something can be marked Kept once it is done. A promise that something stays true until the deadline is judged only after it has passed. After the deadline: Kept, Broken or Unclear.",
  "how.s3.link": "See this transaction on the explorer",
  "how.s3.votes": "Votes",
  "how.s4.t": "A public record",
  "how.s5.t": "Promises",
  "how.s6.t": "Free, and no token",
  "how.s6.b": "No money, no betting, no tokens. It runs on GenLayer's test network, so checks are free. Answers are AI generated and can be wrong; they are not investment advice.",
  // how.s6.b where the site sends requests through its relay (a network with fees): free for the
  // visitor, not for the site. how.s6.relay follows it.
  "how.s6.b.fees": "No money, no betting, no tokens. It runs on GenLayer's test network and costs you nothing. Answers are AI generated and can be wrong; they are not investment advice.",
  "how.s6.relay": "On GenLayer's test network every request carries a small network fee. This site sends the request for you and pays that fee, within a daily limit.",
  "how.contract": "View the contract on the explorer",

  // stats
  "stats.title": "Stats",
  "stats.lead": "Live numbers from this site. Requester counts are approximate: each browser has its own key.",
  "stats.checks": "Claims checked",
  "stats.promises": "Promises",
  "stats.requesters": "Unique requesters (approx.)",
  "stats.median": "Median time to an answer",
  "stats.p90": "90% of answers within",
  "stats.queue": "Median wait in line",
  "stats.share_rate": "Requesters who share",
  "stats.share_action": "Visitors who share",
  "stats.instant": "Answered instantly (checked before)",
  "stats.exec": "Median time the validators worked",
  "stats.window": "Rates and times cover the last {n} days.",
  "stats.reports": "Reports",
  "stats.conversion": "Visitors who ask the panel",
  "stats.nee": "'Not enough evidence' answers",
  "stats.dissent": "Checks with a dissenting validator",
  "stats.revote": "Checks that needed a new proposer",
  "stats.removals": "Removals",
  "stats.per_day": "Checks per day",
  "stats.day": "Day",
  "stats.count": "Checks",
  "stats.channels": "Visits per share, by channel",
  "stats.channel": "Channel",
  "stats.visits": "Visits per share",
  "stats.labels": "Answers by label",
  "stats.updated": "Updated {date}",
  "stats.unavailable": "Stats are not available right now.",
  "stats.channel.xr": "X reply",
  "stats.channel.xp": "X post",
  "stats.channel.fb": "Facebook",
  "stats.channel.th": "Threads",
  "stats.channel.wa": "WhatsApp",
  "stats.channel.tg": "Telegram",
  "stats.channel.sh": "Share sheet",
  "stats.channel.cp": "Copied link",
  "stats.sec": "{n} s",
  "stats.min": "{m} min {s} s",

  // removals
  "removed.title": "Removals log",
  "removed.lead": "Items hidden from this site, with the reason category and the date.",
  "removed.line": "Removed from this site: {reason}, {date}.",
  "removed.line_nodate": "Removed from this site: {reason}.",
  "removed.network": "The record on GenLayer's network is not controlled by this site.",
  "removed.empty": "Nothing has been removed.",
  "removed.failed": "Could not load the removals log. Try again in a minute.",
  "removed.see_log": "See the removals log",

  // privacy ({events} and {reports} are the retention periods in days, web/shared/copy.js RETENTION)
  "privacy.title": "Privacy",
  "privacy.lead": "What this site stores, what it never stores, and what is public.",
  "privacy.s1.t": "What you submit is public",
  "privacy.s1.b": "A post link, a claim or a promise that you send is recorded on GenLayer's test network together with the validators' answer, and shown on this site. That record is public, and this site cannot change or delete it on the network. The GenLayer validators, and the AI model providers they use, process the text to produce the answer. Do not submit private information about yourself or anyone else.",
  "privacy.s2.t": "Your browser's key",
  "privacy.s2.b": "To send a request without an account or a wallet, your browser creates a random key and keeps it in its own storage (localStorage), next to a list of your recent requests. The key never leaves your browser. Its public address is recorded with each request you send, and is shown in short form on a promise without a verified handle. If you clear this site's data, the key is gone, and with it the ability to manage promises made with it.",
  // privacy.s2.b where the site sends requests through its relay (a network with fees): only a
  // promise carries the browser key's address. privacy.s2.relay follows it.
  "privacy.s2.b.fees": "To make a promise without an account or a wallet, your browser creates a random key and keeps it in its own storage (localStorage), next to a list of your recent requests. The key never leaves your browser. Its public address is recorded with each promise you make, and is shown in short form on a promise without a verified handle. A check is recorded with this site's sending address, not with yours. If you clear this site's data, the key is gone, and with it the ability to manage promises made with it.",
  "privacy.s2.relay": "On GenLayer's test network this site sends your request for you and pays its fee, within a daily limit. To keep those limits, it stores one line per request with the same kind of daily hash as the visit statistics, for {events} days, never the IP address itself. Your browser's key then only signs a short proof that a promise is yours.",
  "privacy.s3.t": "Visit statistics",
  "privacy.s3.b": "The site counts page views, card fetches, share clicks and requests, to draw its public stats page. A count holds the page, the channel a visit came from (a share button, or a well-known site such as a search engine), a two-letter country code and a visitor hash. The hash is made from the IP address, the browser's user agent and a random value that is replaced every day, so it cannot be turned back into an IP address and cannot link one day's visits to the next. The IP address itself is never stored. Counts are deleted after {events} days.",
  "privacy.s4.t": "Reports",
  "privacy.s4.b": "When you report a page, the site stores the reason you picked, your optional note and the same kind of daily hash, which limits abuse. Reports are deleted after {reports} days.",
  "privacy.s5.t": "Cookies and other services",
  "privacy.s5.b": "This site sets no cookies of its own and loads no advertising or analytics scripts. Fonts and scripts are served from this site. Two things contact another service, and only after you ask for them: 'Show the post' loads X's official embed, and sending a request talks to GenLayer's network straight from your browser. Those services see your IP address and apply their own policies. The site is hosted on Cloudflare, which handles every request on its behalf.",
  // privacy.s5.b where the site sends requests through its relay: the browser never talks to
  // GenLayer's network there.
  "privacy.s5.b.fees": "This site sets no cookies of its own and loads no advertising or analytics scripts. Fonts and scripts are served from this site. One thing contacts another service, and only after you ask for it: 'Show the post' loads X's official embed. X then sees your IP address and applies its own policy. Your requests go to this site, which sends them to GenLayer's network for you, so that network does not see your IP address. The site is hosted on Cloudflare, which handles every request on its behalf.",
  "privacy.s6.t": "Removal",
  "privacy.s6.b": "A page can be hidden from this site, for example when it is about a private person. Hidden pages are listed in the removals log with the reason category and the date. The record on GenLayer's network is not controlled by this site.",

  // terms
  "terms.title": "Terms",
  "terms.lead": "The rules for using this site. By using it you agree to them.",
  "terms.s1.t": "What the answers are",
  "terms.s1.b": "Answers are produced by AI models that GenLayer validators run. They can be wrong, incomplete or out of date. They are assessments of public evidence, not statements of fact by this site, and not legal, medical, financial or investment advice. Read the sources before you rely on an answer.",
  "terms.s2.t": "What you may submit",
  "terms.s2.b": "Submit public X posts, factual claims and promises about yourself. Do not submit private information about other people, content that is illegal, harassing or hateful, or anything you have no right to share. Do not send requests with a script or a bot, and do not try to disrupt the site or the network.",
  "terms.s3.t": "Public and permanent",
  "terms.s3.b": "Everything you submit, and the answer to it, is recorded on GenLayer's test network and shown on this site. It is public and cannot be deleted from the network.",
  "terms.s4.t": "Removal from this site",
  "terms.s4.b": "The operator of this site may hide any page, for example when it is about a private person, harasses someone or breaks the law. Every removal is listed in the removals log with its reason category.",
  "terms.s5.t": "A test network",
  "terms.s5.b": "The site runs on GenLayer's test network, which is free to use and can be reset or changed at any time. Records, links and promises may be lost. The service is provided as it is, without any warranty, and may be paused or ended.",
  // terms.s5.b where the site pays a network fee for each request.
  "terms.s5.b.fees": "The site runs on GenLayer's test network, which can be reset or changed at any time. Using the site costs you nothing: the network fee of each request is paid by this site, within a daily limit, and requests stop when that limit is reached. Records, links and promises may be lost. The service is provided as it is, without any warranty, and may be paused or ended.",
  "terms.s6.t": "No money",
  "terms.s6.b": "There are no payments, stakes, tokens or rewards here, and nothing on this site is an offer of any.",

  // privacy and terms: how to reach the operator
  "legal.contact.t": "Removal requests and contact",
  "legal.contact_report": "To ask for a page to be removed from this site, use the Report link on that page. Every report is read.",
  "legal.contact_mail": "To ask for a page to be removed from this site, use the Report link on that page, or write to",

  // not found
  "nf.title": "Page not found",
  "nf.body": "This page doesn't exist, or the link is incomplete.",
};

// Example chips on the home page: evergreen, non-political myths.
export const EXAMPLES = [
  "The Great Wall of China is visible from the Moon with the naked eye",
  "Bitcoin's supply is capped at 21 million coins",
  "Humans only use 10% of their brains",
];

// Promise templates (BN-17): each suggests third-party proof.
export const TEMPLATES = [
  { id: "ship", proof: "https://github.com/you/project/releases" },
  { id: "launch", proof: "https://apps.apple.com/app/your-app" },
  { id: "publish", proof: "https://the-site.example/your-article" },
];

// One string by key, with its placeholders filled: msg("found.people_n", { n: 3 }). Keys missing
// here fall back to the shared words (web/shared/copy.js T), then to the key itself.
export function msg(key, vars) {
  const s = UI[key] ?? t(key);
  const all = { product: PRODUCT_NAME, ...(vars || {}) };
  return String(s).replace(/\{(\w+)\}/g, (m, k) => (all[k] === undefined || all[k] === null ? m : String(all[k])));
}

// What views receive as ctx.L: L("home.lead"), L("found.people_n", { n: 3 }), and
// L.plural("found.people", 3), which picks the _1 or _n key and formats the number.
export const L = (key, vars) => msg(key, vars);
L.plural = (base, n, vars) => msg(n === 1 ? `${base}_1` : `${base}_n`, { n: fmtNumber(n), ...(vars || {}) });

// English formatting everywhere, whatever the browser's language: "9 Nov 2026", "14:05",
// "1,234", "27%".
const LOCALE = "en-GB";
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

// Dates are the UTC day, whatever the visitor's time zone: the Worker's server-rendered page
// (web/worker/ssr.js), the share card (web/worker/card.js) and the contract's "today" are all UTC,
// so the page the app draws over the server's, and its card, never show different days.
export function fmtDate(value) {
  if (!value) return "";
  const s = String(value);
  const d = DATE_ONLY.test(s) ? new Date(`${s}T00:00:00Z`) : new Date(s);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(d);
}

export function fmtTime(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit" }).format(d);
}

// opts: Intl.NumberFormat options, for example { maximumFractionDigits: 1 }.
export const fmtNumber = (n, opts) => new Intl.NumberFormat(LOCALE, opts).format(Number(n) || 0);

export function fmtPercent(x) {
  const v = Number(x);
  if (!Number.isFinite(v)) return "";
  const frac = v > 1 ? v / 100 : v;
  return new Intl.NumberFormat(LOCALE, { style: "percent", maximumFractionDigits: 0 }).format(frac);
}

export function fmtDuration(seconds) {
  const n = Math.round(Number(seconds));
  if (!Number.isFinite(n) || n < 0) return "";
  if (n < 60) return msg("stats.sec", { n });
  return msg("stats.min", { m: Math.floor(n / 60), s: n % 60 });
}

// Calendar days (UTC) from today to a YYYY-MM-DD deadline: 0 is today, negative means passed.
export function daysLeft(deadline, now = Date.now()) {
  const m = DATE_ONLY.exec(String(deadline || ""));
  if (!m) return null;
  const due = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(now);
  const today = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return Math.round((due - today) / 86400000);
}

export const deadlinePassed = (deadline, now = Date.now()) => {
  const n = daysLeft(deadline, now);
  return n !== null && n < 0;
};

// "Due in 52 days", "Due today", "The deadline passed 8 days ago".
export function countdown(deadline, now = Date.now()) {
  const n = daysLeft(deadline, now);
  if (n === null) return "";
  if (n > 1) return msg("promise.due_n", { n: fmtNumber(n) });
  if (n === 1) return msg("promise.due_1");
  if (n === 0) return msg("promise.due_0");
  if (n === -1) return msg("promise.over_1");
  return msg("promise.over_n", { n: fmtNumber(-n) });
}
