// Following one transaction until it is done (BN-14 (2) to (5)).
//
// One 1-second timer drives everything: it updates the elapsed time and, every 3 s, asks Studio
// for the status (gen_getTransactionStatus, a cheap read). The full transaction is fetched only
// when the status changes, and every 6 s while COMMITTING to count finished validators. While
// PENDING, /api/queue gives the place in line. Nothing here touches the DOM.

import { isDone, validatorsProgress, wasRotated } from "./tx.js";
import { isRetrying, isTimeoutStatus, statusAnswer } from "../shared/status.js";

export const STAGES = ["line", "propose", "commit", "reveal", "accepted", "final"];
// LEADER_REVEALING is a node network's step between the sealed votes and their opening. A timeout
// that the network has not closed (retrying) reads as the proposing stage: it may pick a new
// proposer.
const STAGE_INDEX = {
  PENDING: 0, PROPOSING: 1, COMMITTING: 2, LEADER_REVEALING: 2, REVEALING: 3, ACCEPTED: 4, FINALIZED: 5,
  LEADER_TIMEOUT: 1, VALIDATORS_TIMEOUT: 1,
  // An appeal comes after acceptance (seen live on Bradbury: Accepted, AppealCommitting,
  // AppealRevealing, Accepted), so it never reads as "in line".
  APPEAL_COMMITTING: 4, APPEAL_REVEALING: 4,
};

// Where a transaction is, as {index, key, vars, rotated, retrying}: key and vars pick the copy
// ("stage.line_n" with {n, a, b}, "stage.commit_k" with {k, m}...). retrying: the status is a
// timeout the network has not given up on.
export function stageOf({ status, tx, queue, retrying = false } = {}) {
  const s = String(status || "").toUpperCase();
  const index = STAGE_INDEX[s] ?? 0;
  const out = { index, key: STAGES[index], vars: {}, rotated: !!(tx && wasRotated(tx)), retrying: !!retrying && isTimeoutStatus(s), status: s };
  const pos = Number(queue?.position);
  if (index === 0 && Number.isFinite(pos) && pos > 0) {
    out.key = "line_n";
    out.vars = { n: pos, a: pos, b: pos * 3 };
  }
  if (index === 2 && tx) {
    const p = validatorsProgress(tx);
    if (p.total > 0) {
      out.key = "commit_k";
      out.vars = { k: Math.min(p.done, p.total), m: p.total };
    }
  }
  return out;
}

export const SLOW_AFTER_MS = 5 * 60 * 1000;
export const NOT_FOUND_LIMIT = 40; // about 2 minutes of "not found" before giving up the hope

const isNotFound = (e) => e?.rpcCode === -32001 || /not found/i.test(String(e?.detail || e?.message || ""));

// watchTx(hash, {...}) -> {stop}. Callbacks:
//   onTick(seconds)                       every second
//   onUpdate({status, tx, queue, notFound, retrying}) after each poll
//   onDone({status, tx})                  once, when the status is final (see tx.isDone)
//   onError(error)                        a poll failed; polling goes on
// node: the transaction runs on a node network (Testnet Bradbury). There a timeout status does not
// end the wait (web/shared/status.js): the network picks a new proposer, so polling goes on and
// onUpdate says retrying. It ends as a failure only when the network has left the timeout
// untouched for the backstop: by the Worker's count (the status answer's stalled_ms) and, only
// when the answer carries none, by how long this watcher has seen nothing but the timeout. The
// Worker's count is the network's own clock, so the page and POST /api/ingest cannot disagree.
export function watchTx(hash, opts) {
  const {
    rpcUrl, rpc, queue, onTick, onUpdate, onDone, onError,
    every = 3, txEvery = 6, isHidden = () => false, node = false, now = () => Date.now(),
    timers = { set: (f, ms) => setInterval(f, ms), clear: (t) => clearInterval(t) },
  } = opts;
  let tick = 0;
  let busy = false;
  let stopped = false;
  let last = "";
  let tx = null;
  let place = null;
  let notFound = 0;
  let sinceTx = 0;
  let sinceQueue = 0;
  let timeoutSince = null; // when the status became a timeout and stayed one

  async function poll() {
    busy = true;
    try {
      let status, stalledMs;
      try {
        ({ status, stalledMs } = statusAnswer(await rpc(rpcUrl, "gen_getTransactionStatus", [hash])));
        notFound = 0;
      } catch (e) {
        if (!isNotFound(e)) throw e;
        notFound++;
        if (!stopped) onUpdate?.({ status: "", tx, queue: place, notFound });
        return;
      }
      const changed = status !== last;
      sinceTx += every;
      sinceQueue += every;
      if (!isTimeoutStatus(status)) timeoutSince = null;
      else timeoutSince ??= now();
      const rule = { node, stalledMs: timeoutSince === null ? null : stalledMs ?? now() - timeoutSince };
      const done = isDone(status, rule);
      if (changed || done || (status === "COMMITTING" && sinceTx >= txEvery)) {
        try {
          tx = (await rpc(rpcUrl, "eth_getTransactionByHash", [hash])) || tx;
          sinceTx = 0;
        } catch (e) {
          if (done) throw e; // the final answer needs the full transaction
        }
      }
      if (status === "PENDING" && queue && (changed || sinceQueue >= txEvery)) {
        sinceQueue = 0;
        try {
          place = (await queue(hash)) || place;
        } catch {
          /* the place in line is a nicety */
        }
      }
      last = status;
      if (stopped) return;
      onUpdate?.({ status, tx, queue: place, notFound: 0, changed, retrying: isRetrying(status, rule) });
      if (done) {
        stop();
        onDone?.({ status, tx });
      }
    } catch (e) {
      onError?.(e);
    } finally {
      busy = false;
    }
  }

  const timer = timers.set(() => {
    if (stopped) return;
    tick++;
    onTick?.(tick);
    const period = isHidden() ? every * 3 : every;
    if (!busy && (tick - 1) % period === 0) poll();
  }, 1000);

  function stop() {
    stopped = true;
    timers.clear(timer);
  }

  return { stop, poll };
}
