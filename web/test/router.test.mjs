// BN-07 (1), (8): real paths, and old #/ links converted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { parseRoute, legacyTarget, resolvePath, isAppPath, stripParams } from "../src/router.js";
import { arrivalEvent } from "../src/api.js";
import { CLIENT_EVENT_TYPES } from "../worker/metrics.js";

const HASH = "0x217cc90d1bfcb30149158b33ac8930e16250faeae08eb108674cfb7618b3fd5d";

test("parseRoute reads every page from the path", () => {
  assert.deepEqual(parseRoute("/"), { name: "home", path: "/" });
  assert.equal(parseRoute("/index.html").name, "home");
  assert.deepEqual(parseRoute("/v/5"), { name: "check", id: 5, path: "/v/5" });
  assert.equal(parseRoute("/v/5/").id, 5);
  assert.deepEqual(parseRoute("/p/3"), { name: "promise", id: 3, path: "/p/3" });
  for (const p of ["promises", "how", "stats", "removed"]) assert.equal(parseRoute(`/${p}`).name, p);
  assert.deepEqual(parseRoute(`/t/${HASH}`), { name: "tx", hash: HASH, path: `/t/${HASH}` });
  assert.equal(parseRoute(`/t/${HASH.toUpperCase().replace("0X", "0x")}`).hash, HASH);
  assert.equal(parseRoute("//v//5").name, "check");
});

test("anything else is the 404 view", () => {
  for (const p of ["/v/abc", "/v/", "/p/-1", "/t/0x123", "/x", "/promises/extra", "/v/5/6"]) {
    assert.equal(parseRoute(p).name, "notfound", p);
  }
});

test("legacy #/ links become real paths", () => {
  assert.equal(legacyTarget("#/v/5?tx=0xabc"), "/v/5");
  assert.equal(legacyTarget("#/"), "/");
  assert.equal(legacyTarget("#/promises"), "/promises");
  assert.equal(legacyTarget("#/p/3"), "/p/3");
  assert.equal(legacyTarget("#src-N1"), null);
  assert.equal(legacyTarget(""), null);
});

test("a /v/2 URL with hash #/v/5 resolves to /v/5", () => {
  assert.equal(resolvePath({ pathname: "/v/2", hash: "#/v/5" }), "/v/5");
  assert.equal(parseRoute(resolvePath({ pathname: "/v/2", hash: "#/v/5" })).id, 5);
  assert.equal(resolvePath({ pathname: "/p/3", hash: "" }), "/p/3");
  assert.equal(resolvePath({ pathname: "/v/2", hash: "#src-N1" }), "/v/2");
});

test("the click interceptor leaves files, images and the API to the browser", () => {
  for (const p of ["/", "/v/5", "/promises", "/how", "/stats", "/removed", `/t/${HASH}`, "/unknown"]) assert.equal(isAppPath(p), true, p);
  for (const p of ["/og/v/5.png", "/api/feed", "/robots.txt", "/sitemap.xml", "/og-home.png", "/js/app.js"]) assert.equal(isAppPath(p), false, p);
});

test("the share channel is dropped from the address bar, other parameters stay", () => {
  assert.deepEqual(stripParams("?s=KEPT&r=xr"), { changed: true, search: "?s=KEPT" });
  assert.deepEqual(stripParams("?r=wa"), { changed: true, search: "" });
  assert.deepEqual(stripParams("?s=KEPT"), { changed: false, search: "?s=KEPT" });
  assert.deepEqual(stripParams(""), { changed: false, search: "" });
});

test("an arrival is counted with its share channel, or the referring site's host only (BN-12)", () => {
  const origin = "https://outvoted.example";
  const at = (search, referrer, path = "/v/5") => arrivalEvent({ search, referrer, origin, route: parseRoute(path) });
  assert.deepEqual(at("?r=wa", ""), { type: "page_view", channel: "wa", kind: "v", id: 5 });
  assert.equal(at("?r=wa", "https://t.co/abc").channel, "wa", "?r= wins over the referrer");
  assert.equal(at("", "https://t.co/abc?x=secret").channel, "t.co", "only the host, never the path or query");
  assert.equal(at("", `${origin}/how`).channel, undefined, "moving around the site is not a channel");
  assert.equal(at("?r=bogus", "").channel, undefined);
  assert.deepEqual(at("", "", "/promises"), { type: "page_view" });
  assert.equal(at("", "", "/p/3").kind, "p");
  assert.equal(arrivalEvent({ route: parseRoute("/"), gen: "s1" }).gen, "s1");
  // The site is English only: beacons carry no language, even from an old caller that passes one.
  assert.equal("lang" in arrivalEvent({ search: "?r=xp", route: parseRoute("/v/5"), lang: "en" }), false);
});

// BN-12: the beacon types are an interface with web/worker/metrics.js CLIENT_EVENT_TYPES. The
// Worker takes those from browsers and records the others itself (item-page views when it serves
// them, card fetches, and how each check transaction ended, at ingest). The website sends exactly
// the browser's types: one more would be refused or counted twice, one fewer would leave a count
// empty.
test("the website sends exactly the beacon types the Worker takes from browsers", () => {
  const src = new URL("../src/", import.meta.url);
  const files = [...readdirSync(src).filter((f) => f.endsWith(".js")), ...readdirSync(new URL("views/", src)).map((f) => `views/${f}`)];
  const sent = new Set();
  for (const f of files) {
    for (const m of readFileSync(new URL(f, src), "utf8").matchAll(/\btype:\s*"([a-z_]+)"/g)) sent.add(m[1]);
  }
  assert.deepEqual([...sent].sort(), [...CLIENT_EVENT_TYPES].sort());
});
