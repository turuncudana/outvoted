// What the relay path shares between the Worker, the site and the scripts: which contract a method
// lives on, and the maker proof (docs/relay-design.md). No imports, so every runtime can load it.

// The five write methods and the part of the product each one belongs to.
export const WRITE_METHODS = {
  check_post: "checks", check_claim: "checks",
  make_promise: "promises", verify_handle: "promises", settle_promise: "promises",
};
// The views. stats exists on both contracts and is merged by the caller.
export const VIEW_METHODS = {
  get_check: "checks", get_checks: "checks", find_post: "checks", find_claim: "checks",
  get_promise: "promises", get_promises: "promises", verify_code: "promises", proof_domain: "promises",
};
// Methods that take a maker proof as their last argument.
export const SIGNED_METHODS = { make_promise: "required", settle_promise: "optional" };

// config: the exports of web/config.js. One contract (studionet) answers for both parts.
export function contractsOf(config = {}) {
  const checks = String(config.CONTRACT || "").trim();
  const promises = String(config.CONTRACT_PROMISES || "").trim() || checks;
  return { checks, promises, split: !!checks && promises.toLowerCase() !== checks.toLowerCase() };
}

// The address a method is sent to. Throws for a method this product does not have (stats included:
// read it from both).
export function contractFor(config, method) {
  const part = WRITE_METHODS[method] || VIEW_METHODS[method];
  if (!part) throw new Error(`no contract for method ${method}`);
  return contractsOf(config)[part];
}

export const PROOF_PREFIX = "Outvoted maker proof 1";
export const PROOF_RE = /^(0x[0-9a-f]{40}):([1-9][0-9]{12,14}):(0x[0-9a-f]{130})$/;

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

// The strings a proof binds, from the method's own arguments (without the proof).
export function proofArgs(method, args) {
  if (method === "make_promise") return args.slice(0, 4).map(String);
  if (method === "settle_promise") return [String(args[0]), ...(Array.isArray(args[1]) ? args[1] : []).map(String)];
  throw new Error(`${method} takes no maker proof`);
}

// The text the maker's key signs with personal_sign (EIP-191). at: milliseconds since 1970.
export async function proofMessage({ chainId, contract, method, args, at }) {
  const parts = await Promise.all(proofArgs(method, args).map(sha256Hex));
  return [
    PROOF_PREFIX,
    `chain ${Number(chainId)}`,
    `contract ${String(contract).toLowerCase()}`,
    `method ${method}`,
    `args ${await sha256Hex(parts.join(""))}`,
    `at ${Number(at)}`,
  ].join("\n");
}

// The contract argument: "<maker>:<at>:<signature>", all lowercase.
export const encodeProof = ({ maker, at, signature }) => `${String(maker).toLowerCase()}:${Number(at)}:${String(signature).toLowerCase()}`;

// {maker, at, signature} or null.
export function parseProof(sig) {
  const m = PROOF_RE.exec(String(sig ?? "").trim().toLowerCase());
  return m ? { maker: m[1], at: Number(m[2]), signature: m[3] } : null;
}
