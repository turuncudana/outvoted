// Shared helpers for the Worker tests (track B1): a D1-compatible shim over node:sqlite, an
// in-memory Cache API, a fake GenLayer Studio (JSON-RPC and explorer) backed by the saved
// transactions in test/fixtures, stub cards and a stub jury. Imported by worker-*.test.mjs;
// when run on its own it checks the shim itself.

import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { encodeCalldata, decodeCalldata, fromHex, toHex } from "../worker/chain.js";
import { PRODUCT_NAME } from "../shared/copy.js";

const here = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS = join(here, "..", "migrations");
export const FIXTURES = join(here, "fixtures");

// ------------------------------------------------------------------ D1 shim

const isQuery = (sql) => /^\s*(SELECT|WITH|PRAGMA|VALUES)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);

class Stmt {
  constructor(d1, sql, params = []) {
    this.d1 = d1;
    this.sql = sql;
    this.params = params;
  }
  bind(...params) {
    for (const p of params) {
      // D1 refuses undefined; booleans are bound explicitly as 1/0 in the Worker code.
      if (p === undefined) throw new TypeError("D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined'");
      if (typeof p === "boolean") throw new TypeError("shim: bind booleans as 1 or 0");
      if (p !== null && typeof p === "object") throw new TypeError("shim: objects cannot be bound");
    }
    return new Stmt(this.d1, this.sql, params);
  }
  _exec() {
    this.d1.queries++;
    const st = this.d1.db.prepare(this.sql);
    if (isQuery(this.sql)) {
      const rows = st.all(...this.params).map((r) => ({ ...r }));
      return { results: rows, success: true, meta: { changes: 0, rows_read: rows.length } };
    }
    const r = st.run(...this.params);
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  }
  async all() {
    return this._exec();
  }
  async run() {
    return this._exec();
  }
  async first(col) {
    const row = this._exec().results[0] ?? null;
    if (!row) return null;
    return col === undefined ? row : row[col] ?? null;
  }
  async raw() {
    return this._exec().results.map((r) => Object.values(r));
  }
}

export class D1Shim {
  constructor() {
    this.db = new DatabaseSync(":memory:");
    this.queries = 0;
  }
  prepare(sql) {
    return new Stmt(this, sql);
  }
  async batch(stmts) {
    this.db.exec("BEGIN");
    try {
      const out = stmts.map((s) => s._exec());
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  async exec(sql) {
    this.db.exec(sql);
    return { count: 1, duration: 0 };
  }
  migrate(dir = MIGRATIONS) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) this.db.exec(readFileSync(join(dir, f), "utf8"));
    return this;
  }
  all(sql, ...params) {
    return this.db.prepare(sql).all(...params).map((r) => ({ ...r }));
  }
}

// ------------------------------------------------------------------ Cache API

export class MemCache {
  constructor() {
    this.map = new Map();
    this.puts = 0;
  }
  async match(req) {
    const e = this.map.get(typeof req === "string" ? req : req.url);
    if (!e) return undefined;
    return new Response(e.body.slice(0), { status: e.status, headers: e.headers });
  }
  async put(req, res) {
    this.puts++;
    const body = await res.arrayBuffer();
    this.map.set(typeof req === "string" ? req : req.url, { body, status: res.status, headers: [...res.headers.entries()] });
  }
  async delete(req) {
    return this.map.delete(typeof req === "string" ? req : req.url);
  }
  keys() {
    return [...this.map.keys()];
  }
}

// ------------------------------------------------------------------ fixtures

export const V1 = "0xC5d807ee4dbdA3678EB1a1082203550Fc1449262";
export const OLD = "0x3a0c031576e329443eeE17885Bd61C74364b633f";
export const HASH = {
  post1: "0x64ad1173cfeaa63bd7b0ada83059da1fc987e4ed6c1edc9c892bcf16b46a3c3f",
  claim2: "0xbeda9d47b1e2037440a9435ddc201454cee89227d1c8347d7fe3867a6f62c041",
  make: "0x825672fb33ef55e1e0e97ee29601d7f54b4bcc5c3e15872219881b161636255d",
  settle: "0x217cc90d1bfcb30149158b33ac8930e16250faeae08eb108674cfb7618b3fd5d",
  oldclaim: "0x29e6a77238d9b58e71a486ee69b226ec0fbeaac8764e7ffc7b5e183170735130",
};

export function fixture(name) {
  return JSON.parse(readFileSync(join(FIXTURES, `${name}.raw.json`), "utf8")).result;
}

const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const fakeHash = (n) => "0x" + String(n).padStart(2, "0").repeat(32).slice(0, 64);

// Variants built in memory (fixtures stay read-only).
export function variants() {
  const otherMethod = structuredClone(fixture("settle"));
  otherMethod.hash = fakeHash(11);
  otherMethod.data.calldata = b64(encodeCalldata({ method: "get_check", args: [1] }));
  const undetermined = structuredClone(fixture("claim2"));
  undetermined.hash = fakeHash(12);
  undetermined.status = "UNDETERMINED";
  const contractError = structuredClone(fixture("make"));
  contractError.hash = fakeHash(13);
  const lr = contractError.consensus_data.leader_receipt.find((r) => r.mode === "leader");
  lr.execution_result = "ERROR";
  lr.result = b64(Uint8Array.from([1, ...new TextEncoder().encode("deadline is in the past")]));
  const pending = structuredClone(fixture("claim2"));
  pending.hash = fakeHash(14);
  pending.status = "COMMITTING";
  const accepted = structuredClone(fixture("post1"));
  accepted.hash = fakeHash(15);
  accepted.status = "ACCEPTED";
  return { otherMethod, undetermined, contractError, pending, accepted };
}

// The v1 contract's state behind the fixtures (v1 dict shapes, post_text included on purpose).
export function v1State() {
  return {
    checks: {
      1: {
        id: 1, post_url: "https://x.com/jack/status/20", author: "jack", post_text: "just setting up my twttr",
        claim: "Jack Dorsey posted the first tweet.", verdict: "TRUE", summary: "True: It is the first public post on the service.",
        reasoning: "Several sources agree [N1].",
        // Three sources: enough for the automatic listing rule (web/shared/listing.js). Check 2 below has one.
        sources: [
          { title: "First tweet", url: "https://en.wikipedia.org/wiki/Twitter" },
          { title: "History of the service", url: "https://www.britannica.com/topic/Twitter" },
          { title: "The first post, fifteen years on", url: "https://www.reuters.com/technology/first-post" },
        ],
        requested_by: "0x6A23bD7691F13D92f1F285DD17F7001A09e434E1", created_at: "2026-11-09T13:30:37.127106+00:00",
      },
      2: {
        id: 2, post_url: "", author: "", post_text: "Humans only use 10% of their brains",
        claim: "Humans use only 10% of their brains.", verdict: "FALSE", summary: "False: Brain imaging shows most regions are active.",
        reasoning: "Britannica and others call it a myth.", sources: [{ title: "Do We Really Use Only 10 Percent?", url: "https://www.britannica.com/story/do-we-really-use-only-10-percent-of-our-brain" }],
        requested_by: "0x6A23bD7691F13D92f1F285DD17F7001A09e434E1", created_at: "2026-11-09T13:31:29.402880+00:00",
      },
    },
    promises: {
      1: {
        id: 1, maker: "0xFBFeA7Eeeb4C2c9F63c6bd7A92CEC21d08B83f34", handle: "genlayer",
        text: "I will keep the GenLayer documentation site online with a page about Optimistic Democracy",
        proof_url: "https://docs.genlayer.com/understand-genlayer-protocol/optimistic-democracy-how-genlayer-works",
        deadline: "2026-12-31", status: "KEPT", reasoning: "The proof page is online.",
        evidence_urls: ["https://docs.genlayer.com/understand-genlayer-protocol/optimistic-democracy-how-genlayer-works"],
        created_at: "2026-11-09T13:31:50.848402+00:00", settled_at: "2026-11-09T13:35:23.627149+00:00",
      },
    },
  };
}

// ------------------------------------------------------------------ fake Studio

function rlpFirstItem(bytes) {
  let i = 0;
  const b0 = bytes[i++];
  if (b0 >= 0xf8) i += b0 - 0xf7;
  else if (b0 < 0xc0) throw new Error("not a list");
  const h = bytes[i++];
  if (h < 0x80) return Uint8Array.of(h);
  if (h <= 0xb7) return bytes.slice(i, i + (h - 0x80));
  const ll = h - 0xb7;
  let len = 0;
  for (let k = 0; k < ll; k++) len = len * 256 + bytes[i + k];
  i += ll;
  return bytes.slice(i, i + len);
}

// gen_call matches the contract address exactly, like Studio (a lowercase address is "not found").
export function fakeStudio({ txs = [], contracts = { [V1]: v1State() }, rpcUrl = "https://studio.test/api", down = false } = {}) {
  const byHash = new Map(txs.map((t) => [String(t.hash).toLowerCase(), t]));
  const calls = { gen_call: 0, status: 0, tx: 0, explorer: 0, log: [] };
  const err = (id, code, message, data) => ({ jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } });
  const userError = (id, msg) =>
    err(id, -32000, "execution failed", { receipt: { execution_result: "ERROR", result: b64(Uint8Array.from([1, ...new TextEncoder().encode(msg)])), contract_state: { secret: "never echo" } } });

  function view(state, method, args) {
    const page = (map, start, limit) => {
      const count = Math.max(0, ...Object.keys(map).map(Number));
      let i = start <= 0 ? count : Math.min(start, count);
      const out = [];
      for (let n = Math.min(Math.max(limit, 1), 50); n > 0 && i > 0; n--, i--) if (map[i]) out.push(map[i]);
      return out;
    };
    switch (method) {
      case "stats": return { checks: Object.keys(state.checks).length, promises: Object.keys(state.promises).length };
      case "get_check": return state.checks[args[0]] ?? { error: "no such check" };
      case "get_promise": return state.promises[args[0]] ?? { error: "no such promise" };
      case "get_checks": return page(state.checks, args[0], args[1]);
      case "get_promises": return page(state.promises, args[0], args[1]);
      default: return { error: "exit_code 1", code: 2 };
    }
  }

  async function fetchFn(input, init = {}) {
    const url = typeof input === "string" ? input : input.url;
    if (down) throw new TypeError("fetch failed");
    if (url.startsWith(`${rpcUrl}/explorer/transactions`)) {
      calls.explorer++;
      const q = new URL(url).searchParams;
      let list = [...byHash.values()].filter((t) => !q.get("address") || t.to_address.toLowerCase() === q.get("address").toLowerCase());
      if (q.get("status")) list = list.filter((t) => t.status === q.get("status"));
      if (q.get("from_date")) list = list.filter((t) => Date.parse(t.created_at) >= Date.parse(q.get("from_date")));
      if (q.get("to_date")) list = list.filter((t) => Date.parse(t.created_at) <= Date.parse(q.get("to_date")));
      const limit = Number(q.get("limit") || 20);
      return Response.json({ transactions: list.slice(0, limit), pagination: { page: 1, limit, total: list.length } });
    }
    if (url !== rpcUrl) return new Response("not found", { status: 404 });
    const body = JSON.parse(init.body);
    const { id, method, params } = body;
    calls.log.push(method);
    if (method === "gen_getTransactionStatus") {
      calls.status++;
      const t = byHash.get(String(params[0]).toLowerCase());
      return Response.json(t ? { jsonrpc: "2.0", id, result: t.status } : err(id, -32001, `Transaction ${params[0]} not found`));
    }
    if (method === "eth_getTransactionByHash") {
      calls.tx++;
      const t = byHash.get(String(params[0]).toLowerCase());
      return Response.json(t ? { jsonrpc: "2.0", id, result: t } : err(id, -32001, `Transaction ${params[0]} not found`));
    }
    if (method === "gen_call") {
      calls.gen_call++;
      const p = params[0];
      const state = contracts[String(p.to)];
      const call = decodeCalldata(rlpFirstItem(fromHex(p.data)));
      if (!state) return Response.json(err(id, -32001, `Contract ${String(p.to).toLowerCase()} not found`));
      const out = view(state, call.method, call.args || []);
      if (out && out.error && !Array.isArray(out)) return Response.json(userError(id, out.error));
      return Response.json({ jsonrpc: "2.0", id, result: toHex(encodeCalldata(out)) });
    }
    return Response.json(err(id, -32601, "Method not found"));
  }
  return { fetch: fetchFn, calls, byHash, contracts, rpcUrl };
}

// ------------------------------------------------------------------ stubs

export const SHELL = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <!--meta--><title>${PRODUCT_NAME}</title><meta property="og:title" content="${PRODUCT_NAME}"><!--/meta-->
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <main id="app"><!--ssr--></main>
  <!--boot-->
  <script type="module" src="/js/app.js"></script>
</body>
</html>`;

export function stubAssets(shell = SHELL) {
  return {
    fetches: 0,
    async fetch(req) {
      this.fetches++;
      const path = new URL(typeof req === "string" ? req : req.url).pathname;
      if (path === "/" || path === "/index.html") return new Response(shell, { headers: { "content-type": "text/html" } });
      return new Response(`asset ${path}`, { status: 200 });
    },
  };
}

export const PNG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);

export function stubCards() {
  const cards = {
    renders: 0,
    checkCard: (item, o) => `<div>check ${item.id} ${item.verdict} ${o?.domain}</div>`,
    promiseCard: (item, o) => `<div>promise ${item.id} ${item.status} ${o?.domain}</div>`,
    homeCard: () => "<div>home</div>",
    removedCard: () => "<div>removed</div>",
    async renderPng(html) {
      cards.renders++;
      cards.last = html;
      return PNG.slice().buffer;
    },
  };
  return cards;
}

export function stubJury(tx) {
  if (!tx?.consensus_data) return null;
  const rounds = (tx.consensus_history?.consensus_results || []).map((r) => ({
    result: /accepted/i.test(r.consensus_round) ? "accepted" : "rejected",
    seats: [{ role: "proposer", vote: "agreed", disagreed_at: null, note: null, setup: "policy:prd-test" }],
  }));
  return { agreed: 3, disagreed: 1, not_needed: 1, timed_out: 0, errors: 0, voted: 4, seats: 5, rounds_count: rounds.length || 1, rotations: Number(tx.rotation_count || 0), rounds };
}

export function makeCtx() {
  const pending = [];
  return {
    waitUntil(p) {
      pending.push(Promise.resolve(p).catch(() => {}));
    },
    async flush() {
      while (pending.length) await pending.shift();
    },
  };
}

export const CONFIG = { NETWORK: "studionet", GEN: "v1", CONTRACT: V1, FIRST_ID: 1 };

// A whole Worker world: env (D1, assets, vars), deps (stubs, fake Studio), ctx.
export function world({ txs, contracts, env: extra = {}, studio: studioOpts = {} } = {}) {
  const db = new D1Shim().migrate();
  const studio = fakeStudio({ txs: txs ?? defaultTxs(), contracts, ...studioOpts });
  const cache = new MemCache();
  const cards = stubCards();
  const logs = [];
  const env = {
    DB: db, ASSETS: stubAssets(), SITE_ORIGIN: "https://outvoted.test", MENTION_GENLAYER: "false",
    SHOW_MODEL_SETUP: "false", WRITES_PAUSED: "false", ADMIN_TOKEN: "test-admin-token", ALLOW_DEV_OVERRIDES: "true", RPC_URL: studio.rpcUrl, ...extra,
  };
  const deps = { config: CONFIG, cards, jury: stubJury, cache: () => cache, fetch: studio.fetch, log: (l) => logs.push(l) };
  return { db, studio, cache, cards, logs, env, deps };
}

export function defaultTxs() {
  const v = variants();
  return [fixture("post1"), fixture("claim2"), fixture("make"), fixture("settle"), fixture("oldclaim"), v.otherMethod, v.undetermined, v.contractError, v.pending, v.accepted];
}

// ------------------------------------------------------------------ self-check

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { test } = await import("node:test");
  const assert = (await import("node:assert/strict")).default;
  test("D1 shim: migrations, binds, first/all/run/batch", async () => {
    const db = new D1Shim().migrate();
    await db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)").bind("k", "v", "t").run();
    assert.equal(await db.prepare("SELECT value FROM settings WHERE key = ?").bind("k").first("value"), "v");
    assert.equal(await db.prepare("SELECT value FROM settings WHERE key = 'rev'").first("value"), "1");
    const [a, b] = await db.batch([db.prepare("SELECT 1 AS x"), db.prepare("UPDATE settings SET value = ?1 WHERE key = ?2").bind("w", "k")]);
    assert.equal(a.results[0].x, 1);
    assert.equal(b.meta.changes, 1);
    assert.throws(() => db.prepare("SELECT ?").bind(undefined), /D1_TYPE_ERROR/);
  });
}
