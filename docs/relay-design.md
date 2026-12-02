# Outvoted on Testnet Bradbury: relay design

Status: built on 12 November 2026 and reviewed; not yet run live. No transaction was sent and
nothing was deployed: everything in section 6 is still unverified until the lead's live run on
Bradbury. Three engineers built it in parallel: A (contract), B (Worker), C (site and scripts).
Every name, shape and text that two of them share is fixed here.

Changed after the review (the page below says what the code does now):

- `settle_promise` refuses a proof together with links that are not a list of strings (2.1).
- A send whose outcome nobody saw is `unknown`, not `failed`: it keeps its slot in every limit
  and its request is never sent a second time (3.3, steps 12 to 15).
- The per address limit counts an IPv6 /64 as one address (3.3, limits).
- The Worker forwards the proof in its canonical form (3.3, step 15).
- The cron's backfill moves every transaction it could not mirror to the back of the line (3.2).
- The site tries again by itself only where nothing was sent, waits on `in_progress`, and gives
  the relay 80 s (4.2).
- Abandoned reservations: a `reserved` row older than 5 minutes no longer counts, and the cron
  then closes it as `unknown`, which counts again (3.3).
- Sizes: the promises build is 22,225 bytes (16,650 under the limit); checks is unchanged.

Rules that stay in force: no transaction, deploy or faucet use by anyone but the lead; `.env` and
`web/.dev.vars` are never read or printed; English only; no author and no quote of a post on pages
or cards; no betting; X only through official endpoints; studionet keeps working exactly as today.

## 0. Decisions

| Topic | Decision |
| --- | --- |
| Who pays | The Worker holds a funded key (`RELAY_KEY`, a Worker secret) and sends visitors' writes. Daily cap, per visitor limits, low balance refusal, the existing pause switch. |
| Promise maker | **Signature route. The fallback (a privileged relay address) is not used.** The browser key signs a maker proof. The promises contract recovers the signer itself with pure Python secp256k1 and Keccak-256. No caller is privileged. |
| Why it is feasible | Measured on 12 November 2026 with a patched copy of the source: the direct test VM accepts signed `make_promise` and `settle_promise` (whole contract and the built promises part), a signed call takes about 15 ms, the promises build grows from 18,195 to 22,167 bytes (22,225 as built after the review, 16,650 under the limit), and `contracts/build/checks.py` stays byte for byte identical (37,404 bytes). |
| Two contracts | `web/config.js` gains `CONTRACT_PROMISES`. `CONTRACT` stays the checks contract (or the only contract). The mirror keeps one generation with two addresses and one merged `stats`. |
| SDKs | `genlayer-js` stays 1.1.8 (browser, studionet scripts). `genlayer-js-v2` is the npm alias of `genlayer-js@2.2.0` since 2 December 2026 (2.0.0-rc.3 when this was written; the SDK must match the testnet's consensus deployment, see `docs/testnet.md`) (Worker relay, scripts on a network that is not a Studio). The browser bundle never contains v2. |
| New item id | The Worker reads it after acceptance: `find_claim`, `find_post`, or the newest promise of the proof's maker. `/api/ingest` answers with the item as on studionet. |
| Browser on Bradbury | Never talks to the RPC. It posts to `/api/relay`, follows `/api/tx`, then `/api/ingest`. Its key only signs maker proofs. |

Terms. "Fee network": a row of `web/shared/networks.js` with `fees: true` (Bradbury). "Pair": the
checks contract and the promises contract of one generation. "Maker proof": the string defined in
section 1.3, the last argument of `make_promise` and `settle_promise`.

## 1. Shared interfaces (all three engineers)

### 1.1 `web/config.js`

Studionet, unchanged (the file on disk is not edited by anyone in this work):

```js
// Public settings. Written by scripts/deploy.mjs.
export const NETWORK = "studionet";
export const GEN = "s3";
export const CONTRACT = "0x1A330297EC96B6C836D3326bB098eFd9A9E6b4d3";
export const FIRST_ID = 1;
```

A pair on Bradbury, as `deploy.mjs` writes it:

```js
// Public settings. Written by scripts/deploy.mjs.
export const NETWORK = "bradbury";
export const GEN = "b1";
export const CONTRACT = "0x51F09F54aCc40Be4776Eeb2c93b5001757459ad2";          // checks
export const CONTRACT_PROMISES = "0x8DA927F27DB06371C078b4ABa32DCB33cA3e437a"; // promises
export const FIRST_ID = 100001;
export const DEPLOYER = "0xFBFeA7Eeeb4C2c9F63c6bd7A92CEC21d08B83f34";
```

- `CONTRACT_PROMISES` missing or empty means one contract for everything.
- `DEPLOYER` (public address, optional) lets the Worker refuse a relay key that is the deployer key.
- Both contracts of a pair are deployed with the same start id, so `FIRST_ID` is one number.
- Readers that may meet the old shape use `import * as CONFIG from "../config.js"` and
  `contractsOf(CONFIG)`. Never a named import of `CONTRACT_PROMISES` or `DEPLOYER` (a missing named
  export is a load error). `web/src/api.js` keeps its named import of `CONTRACT` and `NETWORK` and
  takes the promises address from `/api/config` only.

### 1.2 `web/shared/relay.js` (new, owner B, verbatim)

B creates this file exactly as below. C codes against it and may create the identical file locally
to run tests. It was run against the vectors in 1.4.

```js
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
```

### 1.3 The maker proof

What is signed. A UTF-8 text of exactly six lines joined by `\n`, no trailing newline:

```
Outvoted maker proof 1
chain <chain id, decimal>
contract <promises contract address, 0x and 40 lowercase hex>
method <make_promise | settle_promise>
args <64 lowercase hex>
at <milliseconds since 1970, decimal>
```

- `args` is `sha256hex(sha256hex(a1) + sha256hex(a2) + ...)` over the UTF-8 of each bound string.
  Hashing each argument first means no two argument lists share a digest.
  - `make_promise`: `[handle, text, proof_url, deadline]`, the four strings exactly as they are
    sent to the contract (before the contract cleans them).
  - `settle_promise`: `[str(promise_id), url1, url2, ...]`, the id in decimal, then every entry of
    `extra_urls` as sent, in order. No links: just the id. With a proof, `extra_urls` must be a
    list of strings: the contract refuses anything else (`bad_proof`), so the links it uses are
    exactly the links that were signed.
- The signature is `personal_sign` (EIP-191): secp256k1 over
  `keccak256("\x19Ethereum Signed Message:\n" + <byte length of the text, decimal> + <text>)`,
  65 bytes `r || s || v`, `v` 27 or 28 (0 or 1 is accepted too), low `s` only.
- The proof argument is `"<maker>:<at>:<signature>"`, lowercase: `0x` + 40 hex, 13 to 15 digits,
  `0x` + 130 hex (`PROOF_RE`). The maker is named so that a wrong signature is an error, not a
  promise by an unknown address.
- `at` comes from the signer's clock. The contract accepts it from 30 minutes before to 10 minutes
  after the transaction's time. The Worker is stricter (5 minutes back, 2 ahead) and returns its
  own clock on refusal so the browser can sign again.
- Replay: the contract stores the newest `at` used per maker and refuses a proof whose `at` is not
  higher. A proof is also dead for any other contract, chain, method or argument list, and after
  30 minutes.
- Who signs: the browser key that already exists (`localStorage` "verdict.key", `src/write.js`),
  with `account.signMessage({ message })`. The same key is the maker on studionet, so a visitor's
  address is the same on both networks.

### 1.4 Test vectors (two independent libraries agree)

Key `0x1111111111111111111111111111111111111111111111111111111111111111`, address
`0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A`, chain 4221, contract
`0x8DA927F27DB06371C078b4ABa32DCB33cA3e437a`. Produced with `eth_account` (Python) and with viem
(JavaScript); both gave the same bytes.

Vector 1, `make_promise`, `at` 1794480000000, arguments
`["jack", "I will publish the source code under an open licence", "https://example.org/proof", "2026-12-31"]`:

```
message   "Outvoted maker proof 1\nchain 4221\ncontract 0x8da927f27db06371c078b4aba32dcb33ca3e437a\nmethod make_promise\nargs c16a075d740f15c7e9652a082454ec8a101baf82e3587f38cb221191995cca0e\nat 1794480000000"
signature 0x92e3bc1c5acd902c47238536952d42195c8501dd3e962b47808fb505ff7300500c71880dcdfdf16f3e4b3179f449b420936f7965fb14e9e5f521e3966b4e1eb01c
proof     0x19e7e376e7c213b7e7e7e46cc70a5dd086daff2a:1794480000000:0x92e3bc1c5acd902c47238536952d42195c8501dd3e962b47808fb505ff7300500c71880dcdfdf16f3e4b3179f449b420936f7965fb14e9e5f521e3966b4e1eb01c
```

Vector 2, `settle_promise`, `at` 1794480000001, arguments `[100001, ["https://example.org/more"]]`:

```
message   "Outvoted maker proof 1\nchain 4221\ncontract 0x8da927f27db06371c078b4aba32dcb33ca3e437a\nmethod settle_promise\nargs 2959014ac2ace9a8afed9589a297c7b8ab4947ea3c824cbb66bacd7dcdfd733c\nat 1794480000001"
signature 0xbcc2f59207d84bdf370fe6f0aa804a2b90b10184147d85482697adc3bb55707b15ff70f53ae83177adc9f60b6db4af47440f6b4ffdc6adfd985355463b2c3c8e1c
```

### 1.5 Contract methods as callers see them

| Method | Contract | Arguments on a fee network | Arguments on studionet today |
| --- | --- | --- | --- |
| `check_post` | checks | `[post_url, source_urls, second_opinion]` | same |
| `check_claim` | checks | `[claim, source_urls, second_opinion]` | same |
| `make_promise` | promises | `[handle, text, proof_url, deadline, sig]` | `[handle, text, proof_url, deadline]` |
| `verify_handle` | promises | `[promise_id, post_url]` | same |
| `settle_promise` | promises | `[promise_id, extra_urls, sig]` | `[promise_id, extra_urls]` |

`sig` is a maker proof or `""`. On a fee network every caller (relay, `call.mjs`) always sends
the full list, with `""` when there is no proof, so nothing depends on GenVM filling in a default.
On studionet nothing changes: the live contract there has no `sig` parameter.

### 1.6 Error codes added

| Code | Raised by | Meaning |
| --- | --- | --- |
| `bad_proof` | contract, Worker | The proof cannot be read, the signature does not match the request, or (settle) the signer is not the promise's maker. |
| `proof_expired` | contract, Worker | `at` is outside the allowed window. |
| `proof_used` | contract | `at` is not higher than the maker's last used proof. |
| `proof_required` | Worker | `make_promise` through the relay without a proof. |
| `relay_off` | Worker | This network needs no relay (studionet). |
| `relay_unconfigured` | Worker | No usable `RELAY_KEY`. |
| `relay_low_balance` | Worker | The relay's balance is under the floor. |
| `daily_cap` | Worker | Today's relayed transactions are used up. |
| `visitor_limit` | Worker | This visitor or address reached today's limit. |
| `relay_busy` | Worker | Could not get the send lock in time. |
| `in_progress` | Worker | The same request from the same visitor is being sent right now. |
| `send_failed` | Worker | The network refused the transaction before it was listed. |

## 2. A: contract (`contracts/**`, `tests/direct/**`)

### 2.1 Changes to `contracts/outvoted.py`

Only the promise side. Nothing that `check_post`, `check_claim`, the check views or `stats` reach
may reference a new name, and `__init__` must not touch the new field (both builds keep
`__init__`, so a reference there would pull the field into the checks build).

Storage: append one field after `makers`.

```python
    proof_at: TreeMap[str, u256]  # maker address, lowercase -> "at" of the newest maker proof used
```

Signatures (the parameter is named `sig`: `make_promise` already has a local named `proof`):

```python
    @gl.public.write
    def make_promise(self, handle: str, text: str, proof_url: str, deadline: str, sig: str = "") -> int:

    @gl.public.write
    def settle_promise(self, promise_id: int, extra_urls: list[str], sig: str = "") -> str:

    @gl.public.view
    def proof_domain(self) -> str:
        return f"{int(gl.message.chain_id)}:{gl.message.contract_address.as_hex.lower()}"
```

`verify_handle`, `get_promise`, `get_promises`, `verify_code`, `stats`, the `Promise` record and
every existing error text stay as they are. `proof_domain` is new and exists so the lead can read
what chain id GenVM reports on Bradbury (`4221:0x...` is expected).

Behaviour:

- `make_promise`. First line: `signed = [str(a) for a in (handle, text, proof_url, deadline)]`
  (the raw arguments). All existing validation runs unchanged and in the same order. Where the
  maker is taken today:
  `maker = _proof_maker("make_promise", signed, sig, self.proof_at) if sig else gl.message.sender_address.as_hex`.
  Everything after that (the 10 minute rule, the 5 open promises, the record, `makers`) uses
  `maker` as today. So the per maker limits apply to the signer, and an unsigned direct call still
  has its sender as maker.
- `settle_promise`. After the `already_settled` check:

  ```python
        is_maker = gl.message.sender_address.as_hex.lower() == p.maker.lower()
        if sig:
            # The proof covers exactly the links that are used below: anything but a list of strings is refused.
            if not isinstance(extra_urls, list) or not all(isinstance(u, str) for u in extra_urls):
                _fail("bad_proof", "The maker signature does not cover these links.")
            signed = [str(promise_id)] + extra_urls
            if _proof_maker("settle_promise", signed, sig, self.proof_at).lower() != p.maker.lower():
                _fail("bad_proof", "This maker signature is not from the person who made this promise.")
            is_maker = True
  ```

  The rest is unchanged (`is_maker` skips the cooldown, may add links before the deadline, keeps
  its links on the promise).
- `verify_code` binds to the promise id and the maker's address as before
  (`outvoted-<id>-<maker hex 2..7>`). With a proof the maker is the signer, so the code names the
  visitor's own key, never the relay.
- `Promise.maker` for a signed promise is `type(gl.message.sender_address)(signer).as_hex`: the
  same checksummed form as an unsigned one, without depending on how each SDK exports `Address`.

Reference code (tested, see 2.3). Put the constants next to `MAX_OPEN_PROMISES` and the functions
before `_bump`. `_sha256` already exists in the source and is reused.

```python
EC_P = 2**256 - 2**32 - 977
EC_N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141
EC_G = (0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798,
        0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8)
KECCAK_RC = (1, 0x8082, 0x800000000000808A, 0x8000000080008000, 0x808B, 0x80000001, 0x8000000080008081,
             0x8000000000008009, 0x8A, 0x88, 0x80008009, 0x8000000A, 0x8000808B, 0x800000000000008B,
             0x8000000000008089, 0x8000000000008003, 0x8000000000008002, 0x8000000000000080, 0x800A,
             0x800000008000000A, 0x8000000080008081, 0x8000000000008080, 0x80000001, 0x8000000080008008)
KECCAK_ROT = (0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14)
MASK64 = 2**64 - 1
PROOF_PREFIX = "Outvoted maker proof 1"  # must match PROOF_PREFIX in web/shared/relay.js
PROOF_MAX_AGE_MS = 30 * 60 * 1000
PROOF_MAX_AHEAD_MS = 10 * 60 * 1000
PROOF_RE = re.compile(r"^(0x[0-9a-f]{40}):([1-9][0-9]{12,14}):0x([0-9a-f]{130})$")


def _keccak256(data: bytes) -> bytes:
    """Keccak-256 as Ethereum uses it (padding 0x01, not SHA-3's 0x06). Lane i sits at x = i % 5, y = i // 5."""
    msg = bytearray(data) + b"\x01" + bytes(-(len(data) + 1) % 136)
    msg[-1] |= 0x80
    s = [0] * 25
    for at in range(0, len(msg), 136):
        for i in range(17):
            s[i] ^= int.from_bytes(msg[at + 8 * i:at + 8 * i + 8], "little")
        for rc in KECCAK_RC:
            c = [s[x] ^ s[x + 5] ^ s[x + 10] ^ s[x + 15] ^ s[x + 20] for x in range(5)]
            d = [c[x - 1] ^ ((c[(x + 1) % 5] << 1 | c[(x + 1) % 5] >> 63) & MASK64) for x in range(5)]
            s = [s[i] ^ d[i % 5] for i in range(25)]
            b = [0] * 25
            for i in range(25):
                x, y, r = i % 5, i // 5, KECCAK_ROT[i]
                b[y + 5 * ((2 * x + 3 * y) % 5)] = (s[i] << r | s[i] >> (64 - r)) & MASK64
            s = [b[i] ^ (~b[i - i % 5 + (i + 1) % 5] & b[i - i % 5 + (i + 2) % 5]) for i in range(25)]
            s[0] ^= rc
    return b"".join(v.to_bytes(8, "little") for v in s[:4])


def _ec_add(a, b):
    """Two points of secp256k1 in affine form; None is the point at infinity."""
    if a is None or b is None:
        return a or b
    if a[0] == b[0]:
        if (a[1] + b[1]) % EC_P == 0:
            return None
        m = 3 * a[0] * a[0] * pow(2 * a[1], -1, EC_P)
    else:
        m = (b[1] - a[1]) * pow(b[0] - a[0], -1, EC_P)
    x = (m * m - a[0] - b[0]) % EC_P
    return x, (m * (a[0] - x) - a[1]) % EC_P


def _ec_mul(k: int, p):
    out = None
    while k:
        if k & 1:
            out = _ec_add(out, p)
        p = _ec_add(p, p)
        k >>= 1
    return out


def _recover(digest: bytes, sig: bytes):
    """The 20 address bytes that signed digest, or None. sig is r (32) + s (32) + v (1: 0, 1, 27 or 28)."""
    r, s, v = int.from_bytes(sig[:32], "big"), int.from_bytes(sig[32:64], "big"), sig[64]
    v -= 27 if v >= 27 else 0
    if len(sig) != 65 or v not in (0, 1) or not 0 < r < EC_N or not 0 < s <= EC_N // 2:
        return None
    y2 = (pow(r, 3, EC_P) + 7) % EC_P
    y = pow(y2, (EC_P + 1) // 4, EC_P)
    if y * y % EC_P != y2:
        return None
    if y & 1 != v:
        y = EC_P - y
    inv = pow(r, -1, EC_N)
    q = _ec_add(_ec_mul(-int.from_bytes(digest, "big") * inv % EC_N, EC_G), _ec_mul(s * inv % EC_N, (r, y)))
    if q is None:
        return None
    return _keccak256(q[0].to_bytes(32, "big") + q[1].to_bytes(32, "big"))[12:]


def _proof_message(chain_id: int, contract: str, method: str, args: list, at: int) -> str:
    return "\n".join((PROOF_PREFIX, f"chain {chain_id}", f"contract {contract.lower()}", f"method {method}",
                      f"args {_sha256(''.join(_sha256(a) for a in args))}", f"at {at}"))


def _proof_digest(message: str) -> bytes:
    body = message.encode("utf-8")
    return _keccak256(b"\x19Ethereum Signed Message:\n" + str(len(body)).encode() + body)


def _proof_maker(method: str, args: list, sig: typing.Any, used: TreeMap[str, u256]) -> str:
    """The maker named by a maker proof, as a checksummed address, after checking the proof and marking it used."""
    m = PROOF_RE.match(str(sig).strip().lower())
    if not m:
        _fail("bad_proof", "The maker signature cannot be read.")
    at, now = int(m[2]), int(_now().timestamp() * 1000)
    if not now - PROOF_MAX_AGE_MS <= at <= now + PROOF_MAX_AHEAD_MS:
        _fail("proof_expired", "The maker signature is too old. Please send the request again.")
    message = _proof_message(int(gl.message.chain_id), gl.message.contract_address.as_hex, method, args, at)
    signer = _recover(_proof_digest(message), bytes.fromhex(m[3]))
    if signer is None or signer.hex() != m[1][2:]:
        _fail("bad_proof", "The maker signature does not match this request.")
    if at <= int(used.get(m[1], u256(0))):
        _fail("proof_used", "This maker signature was used before. Please send the request again.")
    used[m[1]] = u256(at)
    return type(gl.message.sender_address)(signer).as_hex
```

Order of failures in `_proof_maker`: unreadable (`bad_proof`), time (`proof_expired`), signature
(`bad_proof`), replay (`proof_used`). The used mark is written before the method's remaining
checks; a later failure rolls the whole transaction back, so a refused request leaves the proof
usable until it expires.

Also update the module's header comment and the two docstrings to describe `sig`. Add the three
codes to nothing else: they are raised with their own sentences, `OUTCOMES` is not touched.

### 2.2 `contracts/build_split.py` and the built files

- `PARTS["promises"]`: add `"proof_domain"`. Nothing else changes in the tool.
- Rebuild: `PYTHONUTF8=1 .venv/Scripts/python -W ignore contracts/build_split.py`.
- Sizes as built: promises 22,225 bytes (16,650 under the limit). **`contracts/build/checks.py` must come out byte for byte as it is today
  (37,404 bytes).** If it changes, a new name leaked into the check path: fix that, do not accept
  the new file.

### 2.3 Tests (`tests/direct/`)

The venv has `eth_account`, `eth_keys` and `eth_hash` (checked with a read-only import). Vectors
must come from those libraries and from 1.4, never from the contract's own functions.

New file `tests/direct/test_maker_proof.py`, at least:

1. `_keccak256` equals `eth_hash.auto.keccak` for lengths 0, 1, 55, 135, 136, 137, 272, 1000.
2. `_proof_message`, `_proof_digest` and `_recover` reproduce vectors 1 and 2 of section 1.4
   (reach the module the way `test_layout_compat.py` does). The message text is compared as a
   literal string.
3. Thirty random keys: `eth_account.Account.sign_message(encode_defunct(text=message), key)`
   recovers to that key's address; one flipped bit does not.
4. `_recover` returns `None` for: 64 or 66 bytes, `v` 2 or 29, `r` 0, `s` 0, high `s` (`EC_N - s`
   with the other `v`), `r` that is not on the curve.
5. End to end with the relay as sender (`direct_vm.sender = direct_bob`): a signed `make_promise`
   stores `maker` equal to the signer's checksummed address, `verify_code` names the signer, the
   relay's own `makers` entry stays empty. The test signs with `eth_account` for the domain the VM
   has: chain id from `direct_vm` (set `direct_vm._chain_id = 4221` before deploying) and the
   contract address read once through `proof_domain()`; assert that view's text separately.
6. Refusals: same proof twice (`proof_used`), a lower `at` after a higher one (`proof_used`),
   changed handle, text, link or deadline (`bad_proof`), a proof made for `settle_promise` used on
   `make_promise` (`bad_proof`), another contract address or chain id in the message
   (`bad_proof`), `at` 31 minutes old and 11 minutes ahead (`proof_expired`), garbage
   (`bad_proof`), uppercase hex accepted.
7. Limits follow the signer: six signed promises by one key through one relay (sixth:
   `promise_limit`), two keys through one relay are independent, the 10 minute rule per signer.
8. `settle_promise`: before the deadline the relay without a proof gets `maker_only` when it adds
   links, with the maker's proof the links stay on the promise and the cooldown is skipped, a
   valid proof from another key gets `bad_proof`, a proof for other links gets `bad_proof`.
9. Unsigned calls behave as today: the existing 512 tests pass untouched (they call with four
   and two arguments).
10. `OUTVOTED_BUILD=promises` passes the new file; `OUTVOTED_BUILD=checks` skips it the way the
    promise tests are skipped today.

Existing files: `test_layout_compat.py` passes without edits (the field is appended); add the row
`("proof_at", "TreeMap[str, u256]")` with a comment "appended for the relay, November 2026" to
`DEPLOYED_ROOT`. `test_build_split.py` needs `proof_domain` only through `PARTS`.

## 3. B: Worker (`web/worker/**`, `web/shared/relay.js`, `web/shared/networks.js`, `web/migrations/**`, `web/wrangler.toml`, `web/.dev.vars.example`)

`web/shared/networks.js` needs no change. Do not rename or remove any export that
`web/test/networks.test.mjs`, `audit-site.test.mjs`, `router.test.mjs` or `views.test.mjs` import
from `worker/` (C owns those tests). In particular `classifyTx` keeps answering `unresolved` for
a creating method on a node receipt.

### 3.1 Two contracts in the mirror

Migration `web/migrations/0005_relay.sql`:

```sql
ALTER TABLE generations ADD COLUMN address_p TEXT;   -- promises contract of a pair; NULL: one contract
CREATE TABLE IF NOT EXISTS relay (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,            -- UTC date the request counts against, YYYY-MM-DD
  created_at TEXT NOT NULL,     -- ISO 8601 UTC
  visitor TEXT NOT NULL,        -- metrics.js visitorHash (address, user agent, daily salt); never the IP
  address_hash TEXT NOT NULL,   -- metrics.js lineHash: the address, or the /64 of an IPv6 address
  maker TEXT,                   -- lowercase address from the maker proof, else NULL
  method TEXT NOT NULL,
  contract TEXT NOT NULL,
  args_hash TEXT NOT NULL,      -- sha256Hex(JSON.stringify([method, args])): double clicks
  state TEXT NOT NULL,          -- reserved | sent | failed | unknown
  hash TEXT,                    -- GenLayer transaction id once sent, lowercase
  fee_wei TEXT,                 -- the deposit attached, decimal
  error TEXT
);
CREATE INDEX IF NOT EXISTS relay_day ON relay (day, state);
CREATE INDEX IF NOT EXISTS relay_visitor ON relay (visitor, day);
CREATE INDEX IF NOT EXISTS relay_hash ON relay (hash);
```

`mirror.js`:

- `liveGeneration(config, env)` returns `{gen, network, address, address_p, first_id}`.
  `address` is `contractsOf(config).checks`; `address_p` is `contractsOf(config).promises` when
  `split`, else `""`. Dev override: `DEV_CONTRACT_PROMISES` next to `DEV_CONTRACT`.
- New export `contractOf(gen, kind)`: `kind === "p" && gen.address_p ? gen.address_p : gen.address`.
  Every `genCall(gen.address, ...)` for an item goes through it (`finalizeRow`, `ingest`,
  `liveRead`, the cron's pages and stale promises). `toItem`'s fallback explorer link uses it too.
- `GEN_COLS` gains `address_p`. `ensureGeneration` stores it, and treats a changed `address` or
  `address_p` under the same generation name as today's "generation moved" (rows dropped).
  `loadContext`'s stale test compares `address_p` too (`NULL` equals `""`).
- Stats: the cron reads `stats` from `address` and, for a pair, from `address_p`, and stores one
  merged object in `generations.stats` with the keys the contract's `stats()` has today:

  ```json
  { "first_id": 100001,
    "checks": 12, "latest_check_id": 100012, "verdicts": {"TRUE": 5, "FALSE": 4, "MISLEADING": 2, "UNVERIFIABLE": 1},
    "promises": 3, "latest_promise_id": 100003, "promise_status": {"OPEN": 2, "KEPT": 1, "BROKEN": 0, "UNCLEAR": 0} }
  ```

  Check keys from the checks contract, promise keys from the promises contract (each contract
  reports zeros for the other half; ignore those). When one of the two reads fails, keep that
  half from the stored object and report the error; `stats_at` moves only when both halves are
  from this run. `latestIds`, `totals`, `/api/stats`, `/api/metrics`, `knownLatest` then need no
  change: this is how the API presents one product.
- `chain.js classifyTx(tx, generations)`: a generation matches when `to` equals `address` or
  `address_p`. For a pair, a check method sent to `address_p` or a promise method sent to
  `address` is `not_ours` with reason `method`. `queueRoute` matches both addresses the same way.

### 3.2 The id of a new item (`mirror.js ingest`)

`ingest` no longer answers 501. For `c.state === "unresolved"` it resolves the item and then
continues exactly like `done`, reusing the dict it found (no second read):

| Method | Read (ingest budget) | Item |
| --- | --- | --- |
| `check_claim` | `find_claim(t.args[0])` on `address` | the returned dict, if it has an id |
| `check_post` | `find_post(t.args[0])` on `address` | the returned dict, if it has an id |
| `make_promise` | `get_promises(0, 20)` on `contractOf(gen, "p")` | the newest entry whose `maker` (lowercase) equals `parseProof(t.args[4])?.maker ?? t.from` and whose `created_at` is not more than 120 s before `t.created_at` |

Nothing found: 503 `unavailable` with "The contract did not return this item yet." (the site
retries). On a node receipt the creator rule is: `old?.tx_hash === hash`, or no `tx_hash` yet and
`dict.created_at` is not more than 120 s before `t.created_at` (a repeated check that got an
existing id back is then a request, not a creation, as on studionet). `returned` stays `null`.

Cron addition: up to 3 relay rows per run with `state = 'sent'`, younger than 24 hours and no row
in `txs` are passed to `ingest`, oldest first. On a network without an explorer API this is the
only way an item gets its transaction (and panel votes) when the visitor closed the tab.
A row that is still not mirrored ten minutes after it was sent, whatever the answer was (404
or 403, 202 for a transaction that stays pending, 503 when its item cannot be found or a read
failed), gets `relay.error = "backfill: <time> <reason>"` and goes behind the rows that were
never tried; marked rows are tried again in turn, the least recently tried first. So three
transactions that never get accepted cannot hold up the ones behind them. A 422 (the transaction
failed in the contract) is recorded in `txs` and is done.
For a relayed transaction store `txs.sender` as `relay:<visitor hash>` so "unique requesters"
does not collapse to one address.

### 3.3 The relay

Files: `worker/relay.js` (route, validation, limits, lock, bookkeeping) and
`worker/relay-send.js` (the only Worker module that imports `genlayer-js-v2`, loaded with
`import()` on first use). Checked: esbuild bundles `genlayer-js-v2` for a Worker without Node
built-ins (677 KB minified, 149 KB gzipped). The SDK's `writeContract` does the whole send: fee
policy read, `addTransaction` on the consensus contract (`0x2E2766cbc3E5e61Ce93bBcdCBb3eAcB82082A019`
for `testnetBradbury`), pending nonce, gas estimate, gas price, local signing,
`eth_sendRawTransaction`, wait for the EVM receipt, and it returns the GenLayer transaction id
read from the receipt's logs.

```js
// worker/relay-send.js
// openRelay({ key, network, rpcUrl }) -> {
//   address,                                  // checksummed, derived from the key
//   balance(): Promise<bigint>,               // eth_getBalance(address, "latest"), wei
//   send({ contract, method, args }): Promise<{ hash, fee_wei }>
// }
// send(): refuses any method not in WRITE_METHODS; value is always 0n;
//   fees = await client.estimateTransactionFees(units)   (units from RELAY_LEADER_UNITS and
//   RELAY_VALIDATOR_UNITS when set, as scripts/call.mjs does with CALL_*_UNITS);
//   hash = await client.writeContract({ address: contract, functionName: method, args, value: 0n,
//                                       fees: { distribution: fees.distribution, feeValue: fees.feeValue } })
// Errors: RelaySendError with kind "funds" | "nonce" | "rejected" | "network" and a short message.
```

Tests inject `deps.openRelay` with the same shape; `index.js` wires the real one.

What makes it impossible to sign anything else:

- The key is read in one place (`env.RELAY_KEY` inside `relay.js`), handed only to `openRelay`,
  and the account object never leaves `relay-send.js`. No log line, response or D1 row holds it.
- `send` takes a method name and checks it against `WRITE_METHODS` again. There is no export that
  signs a message, a raw transaction, a transfer or a deploy.
- The contract address is never taken from the request: `relay.js` computes it from
  `contractOf(live generation, kind of method)`.
- Arguments are rebuilt by the validator below into fresh arrays of strings, booleans and safe
  integers; nothing from the request body is passed through.
- Refuse to relay (503 `relay_unconfigured`, one log line `relay_key_is_deployer`) when the
  relay address equals `config.DEPLOYER`.
- Admin routes only read.

Route `POST /api/relay` (same-site rule as every POST; body at most 8192 bytes):

```json
{ "method": "check_claim", "args": ["The Eiffel Tower is in Berlin", [], false] }
{ "method": "check_post", "args": ["https://x.com/jack/status/20", ["https://example.org/a"], true] }
{ "method": "make_promise", "args": ["jack", "I will publish the source code under an open licence", "https://example.org/proof", "2026-12-31"], "sig": "0x19e7...:1794480000000:0x92e3..." }
{ "method": "verify_handle", "args": [100001, "https://x.com/jack/status/20"] }
{ "method": "settle_promise", "args": [100001, ["https://example.org/more"]], "sig": "" }
```

`args` are the method's own arguments without the proof. The Worker appends `sig` (or `""`) as
the last contract argument of `make_promise` and `settle_promise` (section 1.5).

Answer 200:

```json
{ "hash": "0x9ea6f9bdb5c8c1930c382d833315f69ed7e30ddfd3dd32333a4d7a64c6b5fdff",
  "method": "check_claim",
  "contract": "0x51F09F54aCc40Be4776Eeb2c93b5001757459ad2",
  "duplicate": false,
  "left": { "visitor": 9, "day": 187 } }
```

Every other answer is `{ "error": "<code>", "message": "<one English sentence>" }` with
`cache-control: no-store`. Steps in this order; the first that fails answers:

| # | Check | Status | `error` |
| --- | --- | --- | --- |
| 1 | The live network has `fees` | 404 | `relay_off` |
| 2 | JSON body, known keys only | 400 | `bad_request` |
| 3 | `method` is one of the five | 400 | `bad_method` |
| 4 | Arguments well formed (below) | 400 | `bad_args` (message names the argument) |
| 5 | Writes not paused (`writesPaused`) | 503 | `paused` |
| 6 | `RELAY_KEY` is 0x + 64 hex, address is not `DEPLOYER` | 503 | `relay_unconfigured` |
| 7 | `make_promise` has a `sig` | 400 | `proof_required` |
| 8 | `sig` (when not empty) parses, `at` within 5 minutes back and 2 ahead of the Worker's clock | 400 | `bad_proof`, or `proof_expired` with an extra field `"now": <ms>` |
| 9 | `verifyMessage` (viem) of `proofMessage({chainId, contract, method, args, at})` against the named maker. `chainId` is `Number(env.PROOF_CHAIN_ID)` or the network's `chain_id`; `contract` is the promises address | 400 | `bad_proof` |
| 10 | Rules the mirror can already answer (below) | 409 | the contract's own code and sentence |
| 11 | Balance at or above the floor (read at most once a minute per isolate) | 503 | `relay_low_balance` |
| 12 | Same visitor, same `args_hash`, within 10 minutes: `sent` answers 200 with that hash and `"duplicate": true`; `reserved` and `unknown` answer 409 | 409 | `in_progress` |
| 13 | Reserve a row (limits below) | 429 | `visitor_limit` or `daily_cap`, with `retry-after` = seconds to the next UTC midnight |
| 14 | Send lock | 503 | `relay_busy`, `retry-after: 5` |
| 15 | Send. A signed method gets the proof in its canonical form (`encodeProof` of the parsed proof: lowercase, nothing around it), never the request's own text | 502 | `send_failed` (kind `rejected`, `nonce` after one retry), 503 `relay_low_balance` (kind `funds`), 503 `unavailable` (kind `network`, or no answer within 50 s) |

Argument rules (step 4). Every string must pass `isWellFormed()` and hold no NUL.

| Method | Arguments |
| --- | --- |
| `check_post` | `[string 1..300, array of at most 3 strings of 1..2000 starting with "https://", boolean]` |
| `check_claim` | `[string 12..2000, same array, boolean]` |
| `make_promise` | `[string 0..120, string 12..2000, string 9..500 starting with "https://", string matching /^\d{4}-\d{2}-\d{2}$/]` |
| `verify_handle` | `[safe integer >= live first_id, string 1..300]` |
| `settle_promise` | `[safe integer >= live first_id, array as above]` |

The contract stays the judge of content (X link shapes, public hosts, the 400 and 280 character
cuts). These rules only guarantee type and size.

Mirror rules (step 10), to save a fee where the answer is already known. Each uses the contract's
code and sentence so the site shows the same text as on studionet:

- `make_promise`: `deadline` not a real date, in the past, or more than 731 days ahead
  (`bad_deadline`); the proof's maker has 5 mirrored OPEN promises in the live generation
  (`items.actor`) or one created less than 10 minutes ago (`promise_limit`).
- `settle_promise` and `verify_handle`: id above the known latest (`no_such_promise`).
  `settle_promise`: mirrored status not OPEN (`already_settled`); no proof, or a proof whose
  maker is not the mirrored maker: inside the cooldown (`cooldown`) or links before the deadline
  (`maker_only`); a proof whose maker differs from the mirrored maker (`bad_proof`).
- `verify_handle`: mirrored promise without a handle (`no_handle`).

An item that is not mirrored yet skips these rules.

Limits (step 13). One statement inserts the `reserved` row only when all three counts allow it
(`INSERT ... SELECT ... WHERE (SELECT COUNT(*) ...) < ?`), so two requests cannot both take the
last slot. Rows in state `sent` and `unknown` count, and `reserved` rows younger than 5 minutes.
Rows in state `failed` never count. A day is a UTC date.

The address limit is per line, not per host (`metrics.js lineHash`): an IPv6 address counts by
its first 64 bits, because one subscriber owns a whole /64 and can pick a new source address for
every request. IPv4 (also as an IPv4-mapped IPv6 address) counts by the whole address. The
visitor hash and the report limits are unchanged.

| Env var (`[vars]`, also in `[env.production.vars]`) | Default | Meaning |
| --- | --- | --- |
| `RELAY_DAILY_CAP` | `"200"` | relayed transactions per UTC day, all visitors |
| `RELAY_PER_VISITOR_DAY` | `"10"` | per visitor hash and day |
| `RELAY_PER_ADDRESS_DAY` | `"30"` | per address hash and day |
| `RELAY_MIN_BALANCE_GEN` | `"2"` | refuse below this balance |
| `PROOF_CHAIN_ID` | unset | only if `proof_domain` on the live contract reports another chain id than the network table |
| `RELAY_LEADER_UNITS`, `RELAY_VALIDATOR_UNITS` | unset | fee budget overrides |
| `RELAY_KEY` | secret | `npx wrangler secret put RELAY_KEY --env production`; locally a line in `web/.dev.vars` that the owner or lead fills in. `web/.dev.vars.example` gets the line `RELAY_KEY=` with a comment, no value. |

Why 200: six live transactions cost about 0.11 GEN together, so about 0.02 GEN each after the
deposit comes back; 200 a day is about 4 GEN a day against a faucet of 100 GEN a week. Each
transaction locks 0.1 GEN while it runs, which is why the floor is 2 GEN.

Nonce and the send lock (step 14). The SDK reads the pending nonce itself, so two sends at the
same moment would collide. One send at a time, across isolates, through a row in `settings`:

```sql
INSERT INTO settings (key, value, updated_at) VALUES ('relay_lock', ?1, ?2)
ON CONFLICT (key) DO UPDATE SET value = ?1, updated_at = ?2 WHERE CAST(settings.value AS INTEGER) < ?3
-- ?1 = now + 60000 (the lock's expiry, ms), ?2 = ISO now, ?3 = now (ms). meta.changes === 1: acquired.
```

Try every 500 ms for at most 20 s, then `relay_busy`. Release with
`UPDATE settings SET value = '0' WHERE key = 'relay_lock' AND value = ?1` in a `finally`. The
lock is held from before `send` until it returns (the SDK returns after the EVM receipt, when
the pending nonce has moved). A `nonce` error is retried once inside the lock.

After the send, the row becomes one of three things:

- `sent` with `hash` and `fee_wei`.
- `failed` with `error`, only when the transaction cannot be on the network: the SDK refused it
  (kind `funds`, `nonce`, `rejected`), or the error came before anything was broadcast
  (`relay-send.js` sets `before: true` on an error of the fee estimate). Failed rows free their
  slot, and the same request may be sent again.
- `unknown` with `error`, when nobody saw how the send ended: it did not return within 50 s
  (`LOCK.sendMs`; the SDK call cannot be cancelled and may still broadcast), or the sending call
  itself raised a `network` error (the SDK waits for the EVM receipt after it has handed the
  transaction to the node). The answer is 503 `unavailable` with the sentence "GenLayer's test
  network did not answer in time. Your request may still go through. Try again in a moment."
  An unknown row keeps its slot in the daily cap, the visitor limit and the address limit for
  the rest of the day, and for 10 minutes a repeat of the same request is answered 409
  `in_progress` instead of being sent again. So the cap bounds what the relay pays even when the
  network is slow.

A send that timed out keeps the lock (it expires by itself after 60 s), so the next send cannot
overlap it. The Worker follows the still running send for at most 25 s more (`LOCK.followMs`,
inside `waitUntil`): if it ends with a transaction id the row becomes `sent` with that hash (a
repeat then gets it as a duplicate, and the cron can backfill it); if it ends with a known
refusal the row becomes `failed`; in both cases the lock is released. Otherwise the row stays
`unknown`. A `reserved` row older than 5 minutes (the isolate died mid-send) is closed by the
cron as `unknown` with error `abandoned`.

Every send that does not end in `sent` writes one log line with the answer's code, for example
`{"relay":"check_claim","ms":1,"state":"failed","kind":"rejected","code":"send_failed","error":"..."}`
or `{"relay":"check_claim","ms":50003,"state":"unknown","kind":"network","code":"unavailable","error":"..."}`.

Then, through `waitUntil`, refresh the `relay_state` setting.

`relay_state` (a JSON row in `settings`, written by the cron once per run when a key is set and
after each send; `loadContext` reads it with the other settings):

```json
{ "address": "0x...", "balance_wei": "48890000000000000000", "balance_at": "2026-11-12T15:00:00.000Z", "day": "2026-11-12", "used": 13 }
```

Housekeeping: `pruneOld` also deletes `relay` rows older than `RETENTION.events_days`.

### 3.4 Other routes

`GET /api/tx?hash=0x...` (new; the site's wait screen on a network that is not a Studio). One
`getTxStatus` from the transaction budget, edge cache 4 s:

```json
{ "hash": "0x...", "status": "COMMITTING" }
```

`status` is one of the names `statusName()` gives. 404 `not_found` while the node does not list
the id (cache 4 s), 400 `bad_hash`, 503 `unavailable`.

`GET /api/config` and the boot JSON (`publicConfig`), additions only:

```json
{ "contract": "0x51F0...",
  "contracts": { "checks": "0x51F0...", "promises": "0x8DA9..." },
  "relay": { "enabled": true, "open": true, "reason": "", "daily_cap": 200, "per_visitor": 10 },
  "proof": { "chain_id": 4221, "contract": "0x8da927f27db06371c078b4aba32dcb33ca3e437a" } }
```

- `contract` keeps its meaning (checks, or the only contract). On studionet both entries of
  `contracts` are that address.
- `relay.enabled`: the network has fees. `relay.open`: a request would be taken now. `reason`
  when not open, first match: `"paused"`, `"relay_unconfigured"`, `"relay_low_balance"`
  (from `relay_state`; unknown balance counts as open), `"daily_cap"` (`relay_state.day` is today
  and `used >= cap`). On studionet: `{ "enabled": false, "open": false, "reason": "", ... }`.
- `proof`: `null` on a network without fees.

`GET /api/stats`: same body as today (merged through 3.1).

`GET /api/health`, additions (the meaning of `ok` does not change):

```json
{ "contracts": { "checks": "0x51F0...", "promises": "0x8DA9..." },
  "relay": { "enabled": true, "open": true, "reason": "", "address": "0x...", "balance_gen": 48.89,
             "min_balance_gen": 2, "day": "2026-11-12", "used_today": 13, "daily_cap": 200 } }
```

`GET /api/admin/relay?day=YYYY-MM-DD&limit=100` (Bearer `ADMIN_TOKEN`, read only):

```json
{ "address": "0x...", "balance_wei": "48890000000000000000", "balance_gen": 48.89,
  "today": { "day": "2026-11-12", "sent": 13, "failed": 1, "unknown": 0, "reserved": 0, "cap": 200 },
  "days": [ { "day": "2026-11-12", "sent": 13, "failed": 1, "unknown": 0, "deposit_gen": 1.3 } ],
  "items": [ { "id": 41, "created_at": "...", "method": "check_claim", "state": "sent", "hash": "0x...", "fee_wei": "100000000000000000", "maker": null, "error": null } ] }
```

`days` covers the last 30 days; `items` is the chosen day, newest first. No visitor hash leaves
the Worker.

Router: add `/api/tx` to `API_GET`, `/api/relay` to `API_POST`, `relay` to the admin read routes.
CSP: no change (the browser on a fee network talks only to this site; the RPC origin stays
allowed, which is harmless). `wrangler.toml`: the vars above in both sections and a comment for
the secret. The cron schedule stays.

### 3.5 Tests

New files `web/test/relay-*.test.mjs` (stub `deps.openRelay`, `deps.chain`, an in-memory D1 as
the existing worker tests do):

- `relay-shared`: `web/shared/relay.js` against vectors 1 and 2 (viem signs, `verifyMessage`
  verifies), `contractsOf` for both config shapes.
- `relay-route`: every row of the step table, in order; the argument rules; the appended `sig`;
  that the contract passed to `send` is the configured one whatever the body says; a body with a
  `contract` or `value` key is `bad_request`.
- `relay-limits`: visitor, address and daily caps, UTC rollover, failed rows free the slot,
  duplicate and `in_progress`, 20 parallel requests never exceed the cap.
- `relay-lock`: two requests send one after the other; an expired lock is taken over; release
  on error.
- `relay-ingest`: the three resolutions of 3.2 on recorded Bradbury receipts, nothing found is
  503, the creator rule, the cron's relay backfill.
- `relay-pair`: merged stats (also with one half failing), `classifyTx` with two addresses,
  `contractOf`, generation moved when either address changes, `/api/config`, `/api/health`,
  `/api/admin/relay`.
- Keep `worker-*.test.mjs` and `audit-worker.test.mjs` passing; studionet cases unchanged.

## 4. C: site and scripts (`web/src/**`, `web/public/**`, `web/scripts/**`, `web/package.json`, `web/package-lock.json`, `web/shared/copy.js`, `web/shared/errors.js`, `web/DEPLOY.md`, tests not owned by B)

### 4.1 Packages

`npm install --save-exact genlayer-js-v2@npm:genlayer-js@2.0.0-rc.3` (allowed by the brief).
`package.json` then has `"genlayer-js": "^1.1.8"` as today and
`"genlayer-js-v2": "npm:genlayer-js@2.0.0-rc.3"`. Also list `"viem"` as a direct dependency at
the exact version already in `package-lock.json` (2.57.17 today): the Worker imports
`verifyMessage` from it and should not depend on hoisting. This downloads nothing new. If the
lead objects, tell B: step 9 of the relay then drops to format and time checks only.

Nothing under `web/src` may import `genlayer-js-v2`. Add a test that reads the sources and one
that greps the built `public/js` for the string `2.0.0-rc` after `npm run build`.

### 4.2 The write flow

`normalizeConfig` (`src/api.js`) gains, with safe defaults:

```js
contracts: { checks: r.contracts?.checks || r.contract || CONTRACT || "", promises: r.contracts?.promises || r.contract || CONTRACT || "" },
relay: { enabled: yes(r.relay?.enabled), open: yes(r.relay?.open), reason: String(r.relay?.reason || "") },
proof: r.proof?.contract ? { chain_id: Number(r.proof.chain_id), contract: String(r.proof.contract).toLowerCase() } : null,
```

`src/chain.js`:

- `classifyProbe`: when `expected.fees` and `expected.relay?.enabled`, answer
  `{ ok: true, stack: "relay", reason: "" }` after the chain id test. Without `relay` it still
  answers `fees_required` (existing tests keep passing). On a fee network `probeNetwork` is not
  called from the browser at all: `writeRequest` takes the relay path first.
- `writeRequest(fn, args, config, { sign = false } = {})`:
  1. `config.writes_paused`: `AppError("paused")`. `make_promise` without storage: `no_storage`.
  2. `config.fees`: `if (!config.relay?.open) throw new AppError(config.relay?.reason || "relay_unconfigured")`,
     then `return relayWrite(fn, args, config, { sign })`.
  3. Otherwise today's code, unchanged (probe, `write.js send`, three tries).
- `readLive` returns `null` on a network that is not a Studio.

New `src/relay.js`:

```js
// relayWrite(fn, args, config, { sign }) -> the transaction hash (lowercase). Throws AppError.
//   sign: make_promise always; settle_promise when this browser is the promise's maker.
//   1. if sign: at = Date.now(); message = await proofMessage({ chainId: config.proof.chain_id,
//        contract: config.proof.contract, method: fn, args, at });
//        signature = await (await loadWriter()).signProof(message);
//        sig = encodeProof({ maker: (await loadWriter()).address(), at, signature })
//   2. POST /api/relay { method: fn, args, sig } with an 80 s timeout (api.relay in src/api.js;
//      the Worker can hold a request for 70 s: 20 s for the lock, 50 s for the send).
//   3. 200: return data.hash.
//      400 proof_expired with a number in data.now: sign once more with at = data.now, send again.
//      status 0 or 503 relay_busy: retry up to 3 times in all (withRetry). Nothing was sent after
//        relay_busy, and a request without an answer is safe to repeat because the Worker
//        refuses a twin of a request it is still handling.
//      409 in_progress: the Worker is sending this request or does not know yet how its send
//        ended. Wait 3 s and ask again, up to 30 times (IN_PROGRESS), then throw in_progress.
//      502 send_failed, 503 unavailable: never repeated by the site itself. One click is one
//        transaction; the visitor decides with the retry button. A repeat after "unavailable"
//        meets the unknown row and is answered in_progress, or the hash once the Worker has it.
//      anything else: throw new AppError(data.error, data.message).
```

`src/write.js` gains one export and is otherwise unchanged (it still imports only
`genlayer-js` 1.1.8 and is still loaded on demand):

```js
export const signProof = (message) => getAccount().signMessage({ message });
```

So on a fee network the browser key signs maker proofs and nothing else. It holds no funds.

`src/submit.js`: pass `job.sign` through to `writeRequest`. `views/promises.js` sets
`sign: true` on `make_promise`; `views/promise.js` sets `sign: maker` on `settle_promise` (the
`maker` flag it already computes). On a fee network the `args` of a job stay as today
(four and two entries): the Worker appends the proof. `verify_handle` and checks never sign.

`views/tx.js` (wait screen): when `config.studio === false`, pass `watchTx` an `rpc` adapter
that answers `gen_getTransactionStatus` from `GET /api/tx?hash=` (`data.status`; a 404 becomes
the existing "not found" error shape) and answers `eth_getTransactionByHash` with `null`, and
pass no `queue`. `finish()` already works with `tx === null` as long as `/api/ingest` names the
item, which it now does. Skip the settle result flash when there is no transaction object (the
promise page shows `last_result` from the item). `ingestOutcome` on such a network gets
`tries: 20, budgetMs: 180000`. The explorer link stays.

Blocked states. `state.blocked` may also be `relay_off`, `relay_empty` or `relay_cap`, and
`renderBanner` shows `banner.<state>` (`maintenance` and `paused` as today). After the config
is known, on a fee network with `relay.open === false`:
`paused` -> `paused`, `relay_unconfigured` -> `relay_off`, `relay_low_balance` -> `relay_empty`,
`daily_cap` -> `relay_cap`. `submitWrite` calls `setBlocked` for the same codes when a write
fails with them. `visitor_limit` is an error on the form, not a banner.

### 4.3 Copy (`src/copy.js`; existing lines stay)

```
banner.relay_off     New requests are switched off on this site for now. Results you already have still work.
banner.relay_empty   New requests are paused: this site pays the network fee for you and its balance needs a top-up. Results you already have still work.
banner.relay_cap     Today's free requests are used up. New requests open again after midnight UTC. Results you already have still work.
wait.lead.node       Usually one to three minutes: five validators on GenLayer's test network check every request.
wait.sending         Sending your request...
err.visitor_limit.title   That's all for today
err.visitor_limit.body    You have used today's free requests. This site pays the network fee for each one. Try again tomorrow.
err.daily_cap.title       Today's requests are used up
err.daily_cap.body        This site pays the network fee for every request and has reached today's limit. Try again after midnight UTC.
err.relay_low_balance.title   Paused for a top-up
err.relay_low_balance.body    This site pays the network fee for you and its balance needs a top-up. Please try again later.
err.relay_unconfigured.title  Not available right now
err.relay_unconfigured.body   New requests are switched off on this site for now. Results you already have still work.
err.relay_busy.title      One moment
err.relay_busy.body       Many requests arrived at once. Try again in a few seconds.
err.in_progress.title     Already on its way
err.in_progress.body      This request is still being sent, and the network has not confirmed it yet. Wait a minute before trying again.
err.send_failed.title     The network did not take it
err.send_failed.body      GenLayer's test network did not accept the request, so nothing was recorded. Try again in a minute.
err.bad_proof.title       We could not confirm it is you
err.bad_proof.body        This browser's key did not match the request. Reload the page and try again from the browser that made the promise.
err.proof_expired.title   That took too long
err.proof_expired.body    The request was signed too long ago. Try again.
err.proof_used.title      Already sent
err.proof_used.body       This request was sent before. Open your promises to see it.
```

`err.proof_required` uses the `bad_proof` texts. `src/errors.js`: add `bad_proof`,
`proof_expired`, `proof_used` to `CONTRACT_CODES`; add the Worker codes to `OTHER_CODES`;
`ACTIONS`: `visitor_limit`, `daily_cap`, `relay_low_balance`, `relay_unconfigured`: `["home"]`;
`relay_busy`, `in_progress`, `send_failed`, `proof_expired`: `["retry", "home"]`; `bad_proof`,
`proof_required`: `["back", "home"]`; `proof_used`: `["back"]`. The wait screen uses
`wait.lead.node` when `config.studio === false`. The How page and the privacy page each get one
sentence: on GenLayer's test network this site sends the request for the visitor and pays its
fee, within a daily limit; and for those limits the Worker keeps a salted daily hash per
request for 90 days, never the address itself. `err.no_storage.body` stays true (the key still
proves who made a promise).

### 4.4 Scripts

`scripts/net.mjs`:

```js
// The SDK package for a network: "genlayer-js-v2" where the network is not a Studio, else "genlayer-js".
export const sdkPackage = (profile) => (profile.studio === false ? "genlayer-js-v2" : "genlayer-js");
// sdk(profile) -> { createClient, createAccount, generatePrivateKey, abi, chains, TransactionStatus, version }
//   from import(sdkPackage(profile)), import(`${sdkPackage(profile)}/chains`), import(`${sdkPackage(profile)}/types`)
```

`sdkChain`, `sdkClient`, `sdkVersion(profile)` and `staticChecks` use it, so the "install 2.x"
refusal goes away and no script needs a package swap. `call.mjs`, `deploy.mjs`, `tx.mjs`,
`inspect-tx.mjs`, `schema.mjs` stop importing `genlayer-js` statically.

`scripts/deploy.mjs`:

- On a network that is not a Studio and without `--contract`: deploy the pair,
  `contracts/build/checks.py` then `contracts/build/promises.py`, both with the same
  `--start-id`, one preflight for both (each file: GenVM header, at most 38,875 bytes), fee
  deposit as today. New flags `--checks 0x...` and `--promises 0x...` reuse an address instead of
  deploying that half (to finish a run whose second deploy failed). It refuses a pair when the
  built files are older than `contracts/outvoted.py` and prints the build command.
- `configText` writes the shape of 1.1: `CONTRACT_PROMISES` only for a pair, `DEPLOYER` always
  on a fee network. `--dry-run` prints it. With `--contract FILE`, or on studionet, the output is
  the four lines of today.
- `--gen` and `--start-id` rules stay. Do not run a real deploy.

`scripts/call.mjs`:

- Address per method: `process.env.CALL_CONTRACT || contractFor(CONFIG, method)` with
  `import * as CONFIG`. `stats` reads both contracts of a pair and prints the merged object of
  3.1. `read <fn>` routes through `VIEW_METHODS`. New command `proof_domain`.
- Writes on a network that is not a Studio send the full argument lists of 1.5 with `sig` `""`
  (the deployer is the sender and so the maker). On studionet the lists stay as today.
- After a write whose receipt has no return value, print the item: `find_claim` or `find_post`
  with the first argument, or the newest entry of `get_promises(0, 5)` whose maker is the
  deployer; for `make_promise` also the verify code.

`scripts/admin.mjs`: command `relay` (GET `/api/admin/relay`). `scripts/deploy-site.mjs`: on a
fee network, warn when the `RELAY_KEY` secret is missing (the site then deploys read only with
the `relay_off` banner). `scripts/mock-api.mjs`: `contracts`, `relay` and `proof` in its config,
and simple `/api/relay` and `/api/tx` answers, so `npm run dev:mock` can show the flow.

`web/DEPLOY.md`: the `RELAY_KEY` secret (a fresh key, never the deployer's, funded by the owner
from the faucet), the vars of 3.3, a rate limiting rule for `/api/relay` (6 a minute per
address), `admin.mjs relay`, the pair deploy, and the smoke list of section 6.

### 4.5 Tests

- `networks.test.mjs`: delete the case "a creating transaction is not mirrored (501)" (B covers
  the new behaviour in `relay-ingest`); add `classifyProbe` with a relay; `sdkPackage`.
- New `site-relay.test.mjs`: `relayWrite` signs vector 1's message for a `make_promise` job
  (stub `loadWriter`), sends `{method, args, sig}`, retries once on `proof_expired` with `now`,
  maps every error code to copy, never loads the SDK for a check; `writeRequest` on studionet
  still calls `write.js send` and never `/api/relay`.
- `views.test.mjs` / `wait.test.mjs`: the wait screen with the `/api/tx` adapter and a `null`
  transaction ends on the item; banners for the four relay reasons.
- `deploy.test.mjs`: `--dry-run --network bradbury --gen b9` prints the pair config;
  `--checks`/`--promises`; studionet dry run prints today's four lines; `config.js` untouched.
- `copy.test.mjs`, `errors.test.mjs`: the new keys and codes.
- New `scripts-call.test.mjs`: method to contract routing for both config shapes (pure helpers).

## 5. Files and order

| Engineer | May touch | Must not touch |
| --- | --- | --- |
| A | `contracts/outvoted.py`, `contracts/build_split.py`, `contracts/build/*.py` (generated only), `tests/direct/**` | everything under `web/` |
| B | `web/worker/**`, `web/shared/relay.js` (new), `web/shared/networks.js`, `web/migrations/0005_relay.sql` (new), `web/wrangler.toml`, `web/.dev.vars.example`, `web/test/worker*.test.mjs`, `web/test/audit-worker.test.mjs`, new `web/test/relay-*.test.mjs`, new `web/test/fixtures/relay-*` | `web/src/**`, `web/scripts/**`, `web/package.json`, `web/shared/copy.js`, `web/shared/errors.js`, other tests |
| C | `web/src/**`, `web/public/**` (not `public/js`, it is built), `web/scripts/**`, `web/package.json`, `web/package-lock.json`, `web/shared/copy.js`, `web/shared/errors.js`, `web/shared/claim.js`, `web/DEPLOY.md`, every `web/test/*.test.mjs` not listed for B, new `web/test/site-*.test.mjs` and `scripts-*.test.mjs` | `web/worker/**`, `web/shared/relay.js` (a local identical copy for tests is fine), `web/migrations/**`, `web/wrangler.toml` |
| Lead, after merge | `web/config.js` (written by the deploy), `README.md`, `docs/testnet.md`, `docs/launch-checklist.md`, `docs/v2-spec.md`, `.env`, `web/.dev.vars`, the secret | |

Dependencies, all fixed in this page so each side can stub:

1. Section 1 (config shape, `shared/relay.js`, the proof, argument lists, error codes) is the
   contract between all three. Nobody changes it alone.
2. B needs `genlayer-js-v2` and `viem` in `node_modules` to run the real `relay-send.js`. Until
   C's `package.json` lands, B's tests use the `deps.openRelay` stub and viem as installed.
3. C needs `/api/relay`, `/api/tx` and the new `/api/config` keys only as HTTP shapes (3.3, 3.4)
   and stubs them in tests and in `mock-api.mjs`.
4. A needs nothing from B or C. B and C need from A only 1.3 to 1.6.

Merge order: A, then C's `package.json`, then B, then the rest of C. Then, from the root and
from `web/`: the contract tests, `build_split.py --check`, `npm test`, `npm run build`.

## 6. Risks, and what stays untested until a live run

Not testable before the lead's live run on Bradbury:

1. **Chain id inside GenVM.** The proof binds `gl.message.chain_id`. The network table says 4221;
   what GenVM reports there is unknown. First live step: `node scripts/call.mjs proof_domain`.
   If it is not `4221:<promises address>`, set the Worker var `PROOF_CHAIN_ID` to what it says.
2. **Speed of the pure Python signature check in GenVM.** 15 ms natively; the real VM is slower
   by an unknown factor, and every validator runs it. If a signed `make_promise` takes more than
   a few seconds, switch `_ec_mul` to Jacobian coordinates (no interface change).
3. **`pow(x, -1, m)` and big integers in GenVM v0.3.** Standard Python 3.8 and later; not run
   there yet.
4. **The SDK inside a real Worker.** It bundles; it has not run on Cloudflare. A send is roughly
   10 to 30 subrequests and some CPU for signing: use Workers Paid. `2.0.0-rc.3` is a release
   candidate.
5. **The id lookup.** `find_claim`, `find_post` and `get_promises` right after acceptance with
   `latest-nonfinal`, and whether `created_at` inside the contract is close to the receipt's
   `Created` time (the 120 s rule). If the contract's clock differs more, widen the rule.
6. **Contract error texts on Bradbury.** A receipt carries no error text, so a refusal inside the
   contract shows as a generic failure. The Worker's own checks (argument rules, mirror rules,
   the proof) cover the common cases before any fee is spent; the rest stays generic.
7. **Real cost per transaction** and what happens to the unused deposit. The cap of 200 assumes
   about 0.02 GEN each.
8. **Nonce behaviour** when the node's pending count lags behind a sent transaction. The lock
   plus one retry is the answer; watch `send_failed` in the logs (the `code` field of a relay
   log line).
10. **How long a send takes.** The Worker waits 50 s for the SDK. How often a real send is
   slower, or ends with a network error after the broadcast, is unknown. Each such send becomes
   an `unknown` row that uses a slot of the day's cap; watch `"state":"unknown"` in the logs and
   the `unknown` count of `admin.mjs relay`. Whether a Worker's `waitUntil` really lets the
   25 s follow-up finish is also unverified.
11. **A map where a list is expected.** Whether real GenVM delivers a calldata map to a
   parameter annotated `list[str]` is unknown. The contract refuses it with a proof either way.
9. **Finality** of relayed items (the mirror clears "provisional" on FINALIZED as today).

Known limits of the design:

- **Requester identity.** Every check on Bradbury has the relay as `requested_by`. "Unique
  requesters" in the metrics uses the daily visitor hash instead.
- **Abuse.** Limits are per daily hash of address and user agent, and per address (an IPv6 /64
  counts as one address). Someone with many addresses or many IPv6 lines can use up the day's cap; the cost is bounded by the cap and the balance floor.
  Add a Cloudflare rate limiting rule, and a challenge on `/api/relay` if it happens.
- **A copied proof.** A proof is public once its transaction is listed. Replaying it is refused
  (`proof_used`, 30 minutes). Someone who sends the same arguments and proof first only creates
  the promise the maker asked for; the maker's own transaction then fails with `proof_used`.
- **Out of order.** Two proofs by one maker that land in reverse order: the older fails with
  `proof_used`. The site sends one request at a time.
- **Lost browser key.** As on studionet, the promise can then no longer be managed by its maker.
- **The relay key** sits in Cloudflare as a secret. Keep a few GEN on it, top up from the
  owner's wallet, never reuse the deployer key (the Worker refuses it when `DEPLOYER` is set).
- **Studionet.** Unchanged for visitors. A future studionet redeploy of the twin gains the `sig`
  parameter; the site there keeps sending four and two arguments, which Python's default covers.
- **Old Bradbury contracts.** The promises contract at `0x8DA9...` is the first experiment's
  build and has no proof support. The relay needs a fresh pair from `contracts/build/`.

Live smoke list for the lead (after merge, with a funded deployer and a separate funded relay
key): pair deploy; `call.mjs proof_domain`; `call.mjs stats`; one `check_claim` and one
`check_post` from the site through the relay; a signed `make_promise` from the site, then
`verify_code` naming the browser's address; a maker `settle_promise` with a link before the
deadline; the same from another browser (expect `maker_only` from the Worker); `/api/health`
and `admin.mjs relay`; set `RELAY_DAILY_CAP` to 1 on a preview and see the banner.
