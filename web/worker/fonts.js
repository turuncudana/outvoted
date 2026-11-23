// Card fonts and the PNG renderer for share cards (satori through workers-og).
//
// The fonts load once per isolate: the first request starts the load and every later request
// reuses the same promise (a failed load is forgotten so the next request retries).
// workers-og is imported lazily so that Node tests can import card.js without its .wasm files.

const FILES = [
  ["inter-400.woff", "Inter", 400], ["inter-600.woff", "Inter", 600], ["inter-800.woff", "Inter", 800],
  // Basic and extended Latin are separate files. The extended one must keep its own family name
  // (InterExt, listed after Inter in every font-family) so the renderer falls back to it for
  // letters like ł, ř and ő in the names English claims mention (Łódź, Dvořák, Erdős).
  ["inter-ext-400.woff", "InterExt", 400], ["inter-ext-600.woff", "InterExt", 600], ["inter-ext-800.woff", "InterExt", 800],
];

let fontsPromise = null;

export function loadFonts(env, origin) {
  if (!fontsPromise) {
    fontsPromise = Promise.all(
      FILES.map(async ([file, name, weight]) => {
        const res = await env.ASSETS.fetch(new URL(`/fonts/${file}`, origin));
        if (!res.ok) throw new Error(`card font ${file}: HTTP ${res.status}`);
        const data = await res.arrayBuffer();
        // With single-page-app fallback a missing file comes back as index.html with status 200.
        if (new TextDecoder().decode(new Uint8Array(data, 0, Math.min(4, data.byteLength))) !== "wOFF") {
          throw new Error(`card font ${file}: not a WOFF file`);
        }
        return { name, data, weight, style: "normal" };
      })
    ).catch((e) => {
      fontsPromise = null;
      throw e;
    });
  }
  return fontsPromise;
}

// Emoji are drawn from twemoji images, fetched by workers-og and cached per isolate. The renderer
// asks for an image only for a character the fonts lack, so \u00A9, \u00AE and \u2122 (drawn by Inter) are not
// emoji here.
const EMOJI_PARTS = /(?![\u00A9\u00AE\u2122])[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\u200D\uFE0F\u20E3\u{E0020}-\u{E007F}]/gu;

// How long a card with emoji may take before it is drawn without them. workers-og fetches the
// emoji images from a CDN with no time limit of its own; drawing 50 of them takes about 2 s.
export const EMOJI_WAIT_MS = 8000;

// renderPng(html, env, origin) -> Promise<ArrayBuffer>, a 1200x630 PNG.
export async function renderPng(html, env, origin) {
  const fonts = await loadFonts(env, origin);
  const { ImageResponse } = await import("workers-og");
  const draw = (markup, emoji) =>
    new ImageResponse(markup, { width: 1200, height: 630, fonts, ...(emoji ? { emoji: "twemoji" } : {}) }).arrayBuffer();
  return drawCard(html, draw);
}

// draw(markup, emoji) -> Promise<ArrayBuffer>. An emoji image that cannot be fetched, or not in
// time, must not cost the whole card (nor hold every later request for it): draw it without emoji.
export async function drawCard(html, draw, wait = EMOJI_WAIT_MS) {
  EMOJI_PARTS.lastIndex = 0;
  if (!EMOJI_PARTS.test(html)) return draw(html, false);
  const withEmoji = Promise.resolve().then(() => draw(html, true));
  withEmoji.catch(() => {}); // it may still fail after the time limit
  let timer;
  try {
    return await Promise.race([withEmoji, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error("emoji timeout")), wait)))]);
  } catch {
    return draw(html.replace(EMOJI_PARTS, ""), false);
  } finally {
    clearTimeout(timer);
  }
}
