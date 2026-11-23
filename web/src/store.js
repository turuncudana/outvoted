// Browser storage, always inside try/catch: private windows, blocked storage and full quotas
// must never break the page. localStorage keeps per-browser things (pending requests, the
// address of the throwaway key); sessionStorage keeps per-tab things (the draft that Try again
// resubmits, one-shot messages, the network probe).
//
// The keys keep the "verdict." prefix of the product's old working name on purpose: they are
// internal, and renaming them would lose the throwaway keys, pending requests and promise ids
// that visitors' browsers already hold. The throwaway private key itself ("verdict.key") is only
// read by src/write.js.

const KEYS = {
  pending: "verdict.pending",
  addr: "verdict.addr",
  key: "verdict.key",
  mine: "verdict.mine",
  draft: "verdict.draft",
  flash: "verdict.flash",
  hint: "verdict.hint",
  probe: "verdict.probe",
};

function area(name) {
  try {
    return globalThis[name] || null;
  } catch {
    return null;
  }
}

function get(name, key) {
  try {
    return area(name)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function set(name, key, value) {
  try {
    if (value === null || value === undefined) area(name)?.removeItem(key);
    else area(name)?.setItem(key, value);
  } catch {
    /* storage unavailable: carry on without it */
  }
}

function getJSON(name, key, fallback) {
  const s = get(name, key);
  if (!s) return fallback;
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
}

const setJSON = (name, key, v) => set(name, key, v === null || v === undefined ? null : JSON.stringify(v));

// ---------------------------------------------------------------- pending requests

const WEEK = 7 * 864e5;
const MAX_PENDING = 10;

// [{hash, kind, created, fn, preview?, done?, failed?, id?, code?}], newest first.
export function listPending(now = Date.now()) {
  const list = getJSON("localStorage", KEYS.pending, []);
  return Array.isArray(list) ? list.filter((e) => e && e.hash && now - Number(e.created || 0) < WEEK).slice(0, MAX_PENDING) : [];
}

export function addPending(entry) {
  const list = listPending().filter((e) => e.hash !== entry.hash);
  setJSON("localStorage", KEYS.pending, [{ created: Date.now(), ...entry }, ...list].slice(0, MAX_PENDING));
}

export function updatePending(hash, patch) {
  const list = listPending();
  const i = list.findIndex((e) => e.hash === hash);
  if (i < 0) return;
  list[i] = { ...list[i], ...patch };
  setJSON("localStorage", KEYS.pending, list);
}

export const getPending = (hash) => listPending().find((e) => e.hash === hash) || null;

// ---------------------------------------------------------------- the draft (Try again)

export const draft = {
  get: () => getJSON("sessionStorage", KEYS.draft, null),
  set: (d) => setJSON("sessionStorage", KEYS.draft, d),
  update: (patch) => {
    const d = getJSON("sessionStorage", KEYS.draft, null);
    if (d) setJSON("sessionStorage", KEYS.draft, { ...d, ...patch });
  },
  clear: () => set("sessionStorage", KEYS.draft, null),
};

// ---------------------------------------------------------------- this browser's identity

// Can this browser keep something after the page closes? (A blocked or throwing localStorage
// cannot: a key made there would be lost with the tab, and a promise signed with it orphaned.)
export function canPersist() {
  try {
    const s = area("localStorage");
    if (!s) return false;
    const probe = "verdict.probe.write";
    s.setItem(probe, "1");
    const ok = s.getItem(probe) === "1";
    s.removeItem(probe);
    return ok;
  } catch {
    return false;
  }
}

export const myAddress = () => (get("localStorage", KEYS.addr) || "").toLowerCase();
export const hasBrowserKey = () => !!get("localStorage", KEYS.key);

// Promise ids made in this browser (a fallback when the address is not known yet).
export function myPromises() {
  const v = getJSON("localStorage", KEYS.mine, []);
  return Array.isArray(v) ? v.map(Number) : [];
}
export function addMyPromise(id) {
  const list = myPromises().filter((x) => x !== Number(id));
  setJSON("localStorage", KEYS.mine, [Number(id), ...list].slice(0, 50));
}

// ---------------------------------------------------------------- one-shot messages

export const flash = {
  set: (key, value) => {
    const all = getJSON("sessionStorage", KEYS.flash, {});
    setJSON("sessionStorage", KEYS.flash, { ...(all && typeof all === "object" ? all : {}), [key]: value });
  },
  take: (key) => {
    const all = getJSON("sessionStorage", KEYS.flash, {});
    if (!all || typeof all !== "object" || !(key in all)) return null;
    const v = all[key];
    delete all[key];
    setJSON("sessionStorage", KEYS.flash, all);
    return v;
  },
};

export const hint = {
  set: (v) => set("sessionStorage", KEYS.hint, v),
  take: () => {
    const v = get("sessionStorage", KEYS.hint);
    set("sessionStorage", KEYS.hint, null);
    return v;
  },
};

export const probeCache = {
  get: () => getJSON("sessionStorage", KEYS.probe, null),
  set: (v) => setJSON("sessionStorage", KEYS.probe, v),
};
