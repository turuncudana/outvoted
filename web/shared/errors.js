// How a contract's refusal reads on every GenVM, for the website (web/src/errors.js) and the Worker
// (web/worker/chain.js). No imports, so every runtime can load it.
//
// The contract raises "<code>: <sentence>". GenVM v0.2 hands that text on as it is; GenVM v0.3 can
// hand on the exception as Python prints it: UserError('<code>: <sentence>'), with double quotes when
// the sentence holds an apostrophe, or UserError(message='...'). Without this step the wrapper's
// last two characters stay on the sentence and a code is not found at the start of the text.

const WRAPPED = /(?:^|[\s.:])UserError\(\s*(?:message\s*=\s*)?(['"])([\s\S]*)\1\s*,?\s*\)\s*$/;

// The text inside UserError('...'), or the text as given when it is not wrapped.
export function unwrapUserError(text) {
  const s = String(text ?? "").trim();
  const m = WRAPPED.exec(s);
  if (!m) return s;
  // Python's repr escapes the quote it wraps with, the backslash and line breaks.
  return m[2].replace(/\\(['"\\])/g, "$1").replace(/\\n/g, "\n").trim();
}
