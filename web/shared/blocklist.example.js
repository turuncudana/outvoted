// Word data for the listing rule: the public stand-in. The matching logic is in
// web/shared/listing.js and holds no words; the real list is private and is not in this repository.
//
// Every word below is made up and harmless. It is here so a fresh clone builds, and so the tests
// can exercise the logic (evasions, false positives, the length cap) without any real slur.
//
// To supply a real list: copy this file to web/shared/blocklist.private.js (git-ignored), set
// IS_EXAMPLE to false and replace the lists, keeping every export and its shape. Then run
// `npm run build` or `npm test`: web/scripts/blocklist.mjs copies the private file, or this one
// when there is none, to web/shared/blocklist.js (generated, git-ignored), which is what the
// Worker bundle imports. `npm run deploy:site` refuses to deploy with this example list.
// After changing a list, raise LISTING_RULE in web/shared/listing.js.
//
// All entries are lowercase a to z (phrases: words with single spaces). The logic folds case,
// accents, look-alike letters, leetspeak, repeated letters, masks and separators itself.

export const IS_EXAMPLE = true;

// Matched anywhere inside a word ("youblockedword", "xXblockedwordXx"). Only for words that no
// innocent word contains, apart from the few named in INNOCENT.
export const ANYWHERE = ["blockedword", "exampleslur"];

// Regular expression sources for families of respellings, matched anywhere inside a word like
// the entries above. Write "+" after a letter that may repeat.
export const RESPELLINGS = ["b+l+o+[ck]+e+d+w+[eu]+r+d+"];

// Innocent words that contain an ANYWHERE entry; they are cut out of a word before it is
// compared. Global flag required.
export const INNOCENT = /blockedwordshire|exampleslurry/g;

// Matched as a whole word, alone or as a plural ("demobashes", "demonasties").
export const WORDS = ["blorp", "demoinsult", "demobash", "demonasty"];

// Words that only look like a WORDS entry and are not.
export const INNOCENT_WORDS = new Set(["blorpp"]);

// Matched as whole words in a row.
export const PHRASES = ["this is a demo threat", "demo insult phrase"];

// Phrases that contain a listed word and are not abuse; they are cut out of the text first.
// Global flag required.
export const INNOCENT_PHRASES = /\bblorp (?:festivals?|museum)\b/g;

// Stems a masked word ("bl*ckedword") is compared with, each also with the common endings the
// logic adds (s, es, ed, er, ers, ing, in, y). The WORDS entries are added by the logic itself.
export const MASK_STEMS = ["blockedword", "exampleslur"];

// A word masked down to its first letter, in the lengths people write.
export const SOLO_MASK = /^(?:b\*{10}|e\*{10})$/;

// Ordinary words next to each other that would spell a listed word if joined ("a demo bash").
// Compared with the pieces joined by single spaces.
export const NOT_A_SPLIT = /^(?:demo bash)/;
