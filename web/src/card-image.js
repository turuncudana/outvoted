// The card as a real image: X's post intent cannot attach one, so the page puts the card PNG on
// the clipboard (to paste into the composer) or hands it to the phone's share sheet. Everything
// the browser provides comes in as `env` (navigator, ClipboardItem, fetch), so the flow is tested
// without a browser.

const PNG = "image/png";

// One fetch of the card. The URL is the one the page's own tags and the Save image link use, so
// the edge cache answers it. A failed fetch is tried once more on the next read().
// With {eager: false} nothing is fetched until start() or read(): the result page starts it when
// the visitor reaches for a share button (armCard), not on every page view, because a card that
// is not in the edge cache yet costs the Worker a render from a small per-minute ration that
// link-preview crawlers need too.
export function cardSource(url, fetchFn, { eager = true } = {}) {
  const src = { url, blob: null, failed: false, promise: null };
  const load = () => {
    src.failed = false;
    let p;
    try {
      p = Promise.resolve(fetchFn(url)).then((r) => {
        if (!r || !r.ok) throw new Error("card fetch failed");
        // The Worker's stand-in image (card not drawn yet) is not the card: never copy it.
        if (/^fallback/i.test(String(r.headers?.get?.("x-card") || ""))) throw new Error("card not ready");
        return r.blob();
      });
    } catch (e) {
      p = Promise.reject(e);
    }
    src.promise = p
      .then((b) => {
        // The clipboard takes image/png only; anything else (an error page, say) is no card.
        if (!b || !b.size || b.type !== PNG) throw new Error("not a card");
        src.blob = b;
        return b;
      })
      .catch((e) => {
        src.failed = true;
        throw e;
      });
    src.promise.catch(() => {});
    return src.promise;
  };
  // The image now (a Blob) when it is here, else a promise of it.
  src.start = () => src.promise || load();
  src.read = () => src.blob || (src.failed || !src.promise ? load() : src.promise);
  if (eager) load();
  return src;
}

// Start the card fetch at the first sign the visitor is going for a share button: the pointer
// or a finger on the share row, or keyboard focus inside it. That is some 100 ms or more before
// the click, and the click itself starts it if nothing else did.
export const CARD_INTENT_EVENTS = ["pointerenter", "pointerdown", "touchstart", "focusin"];
export function armCard(box, source) {
  let armed = true;
  const go = () => {
    if (!armed) return;
    armed = false;
    for (const t of CARD_INTENT_EVENTS) box.removeEventListener?.(t, go);
    source.start();
  };
  for (const t of CARD_INTENT_EVENTS) box.addEventListener(t, go, { passive: true });
  return go;
}

export function canCopyImage(env = globalThis) {
  try {
    return typeof env.navigator?.clipboard?.write === "function" && typeof env.ClipboardItem === "function";
  } catch {
    return false;
  }
}

// Put the card on the clipboard. clipboard.write() is called before this function returns, so
// it runs inside the click that asked for it (Safari and Firefox need that); a card that is
// still loading goes in as a promise. Resolves to "copied", "unsupported" or "failed" and never
// rejects. While one write is under way a second call joins it.
export function copyCard(source, env = globalThis) {
  if (!canCopyImage(env)) return Promise.resolve("unsupported");
  if (source.copying) return source.copying;
  let writing;
  try {
    const item = new env.ClipboardItem({ [PNG]: source.read() });
    writing = Promise.resolve(env.navigator.clipboard.write([item]));
  } catch {
    return Promise.resolve("failed");
  }
  const done = writing.then(
    () => "copied",
    () => "failed"
  );
  source.copying = done;
  done.then(() => {
    if (source.copying === done) source.copying = null;
  });
  return done;
}

// Whether the share sheet takes a PNG file here, asked with an empty stand-in so the card itself
// need not be fetched to know.
export function canShareFiles(env = globalThis) {
  try {
    return typeof env.Blob === "function" && !!shareableFile(new env.Blob([], { type: PNG }), "card.png", env);
  } catch {
    return false;
  }
}

// The card as a file for the share sheet, or null where the browser cannot share files.
export function shareableFile(blob, name, env = globalThis) {
  try {
    if (typeof env.navigator?.canShare !== "function" || typeof env.navigator?.share !== "function" || typeof env.File !== "function") return null;
    const file = new env.File([blob], name, { type: PNG });
    return env.navigator.canShare({ files: [file] }) ? file : null;
  } catch {
    return null;
  }
}

// A second click on the same button within `ms` is a double click, not a second share.
export function repeatGuard(ms = 1000) {
  const last = new Map();
  return (key, now = Date.now()) => {
    const before = last.get(key);
    if (before !== undefined && now - before < ms) return true;
    last.set(key, now);
    return false;
  };
}

// Which "paste it" hint fits this device: touch, Mac or other keyboards.
export function pasteHintKey(env = globalThis) {
  try {
    if (typeof env.matchMedia === "function" && env.matchMedia("(pointer: coarse)").matches) return "share.copied_touch";
    const p = String(env.navigator?.userAgentData?.platform || env.navigator?.platform || "");
    if (/mac|iphone|ipad/i.test(p)) return "share.copied_mac";
  } catch {
    /* default below */
  }
  return "share.copied";
}
