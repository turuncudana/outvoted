// Sending a request to the contract, the same way from every page: keep the draft (so Try
// again can resubmit it), write, remember the hash in this browser, then go to /t/<hash> where
// the wait screen follows it (BN-14 (1)).

import { writeRequest } from "./chain.js";
import { describe } from "./errors.js";
import { draft, addPending } from "./store.js";
import { beacon } from "./api.js";
import { METHOD_KIND } from "./tx.js";
import { clip } from "./html.js";
import { blockFor } from "./relay.js";

const IS_CHECK = (fn) => fn === "check_post" || fn === "check_claim";

// job: {fn, args, preview, back, form?, sign?, retryOf?}. form holds what the home page needs to refill its
// fields (text and sources); back is where a failure screen's Back button goes. sign: on a network
// where the Worker's relay sends the request, add a maker proof from this browser's key
// (make_promise always, settle_promise when this browser made the promise). retryOf: the hash of
// the failed request this one repeats (set by resubmit), so that its failure screen, and no other,
// can offer the draft again when this send is refused too.
export async function submitWrite(job, ctx, { onError, onBusy } = {}) {
  const { fn, args } = job;
  const kind = METHOD_KIND[fn] || "v";
  draft.set({ ...job, kind, at: Date.now(), hash: null, retryOf: job.retryOf || null });
  onBusy?.(true);
  let sending = false;
  try {
    await ctx.ready;
    // /api/config did not answer when the page loaded: ask once more before deciding anything
    // from it (without it the relay would look switched off).
    if (ctx.config && ctx.config.loaded === false && ctx.loadConfig) await ctx.loadConfig();
    // Through the relay the answer takes a while (the Worker waits until the network lists the
    // request), so say that it is on its way.
    if (ctx.config?.fees && ctx.config.relay?.open && ctx.toast) {
      sending = true;
      ctx.toast(ctx.L("wait.sending"), { sticky: true });
    }
    const hash = String(await writeRequest(fn, args, ctx.config, { sign: !!job.sign })).toLowerCase();
    draft.update({ hash });
    addPending({ hash, kind, fn, created: Date.now(), preview: clip(job.preview || "", 90), back: job.back || "" });
    if (IS_CHECK(fn)) beacon({ type: "check_submitted", kind });
    ctx.navigate(`/t/${hash}`);
    return hash;
  } catch (e) {
    const d = describe(e);
    // A failure that holds for every request (paused, the relay off, empty or at its daily cap)
    // also raises the banner; this visitor's own limit does not.
    if (blockFor(d.code)) ctx.setBlocked(blockFor(d.code));
    if (IS_CHECK(fn)) beacon({ type: "check_error", kind });
    onError?.(d);
    return null;
  } finally {
    if (sending) ctx.toast("");
    onBusy?.(false);
  }
}

// Is the saved draft the request that transaction `hash` carried? Either it was sent as that
// transaction, or it is a retry of it that was refused before it got a transaction of its own.
// A draft of any other request (one typed later and refused, say) is not.
export function draftIsFor(d, hash) {
  const h = String(hash || "").toLowerCase();
  if (!d?.fn || !h) return false;
  if (d.hash) return String(d.hash).toLowerCase() === h;
  return String(d.retryOf || "").toLowerCase() === h;
}

// Resubmit the saved draft (the failure screen's Try again). hash: the transaction that screen is
// about; nothing is sent when the draft belongs to another request.
export function resubmit(ctx, handlers, hash = "") {
  const d = draft.get();
  if (!d?.fn) return null;
  if (hash && !draftIsFor(d, hash)) return null;
  return submitWrite({ fn: d.fn, args: d.args, preview: d.preview, back: d.back, form: d.form, sign: d.sign, retryOf: hash || d.retryOf || null }, ctx, handlers);
}
