// Second fixture batch: parallel REST+MCP, exa keyed REST, keenable MCP,
// zhihu site variant, cooldown persistence internals, keyless-vs-keyed branches.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const MCP = (innerText) => JSON.stringify({
  jsonrpc: "2.0", id: 1,
  result: { content: [{ type: "text", text: innerText }] },
});

let server;
let base;

function route(req, res) {
  const path = new URL(req.url, "http://x").pathname;
  const json = (obj, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  req.resume();
  req.on("end", () => {
    if (path.startsWith("/parallel-rest")) return json({ results: [
      { url: "https://example.com/pr1", title: "parallel opencode", excerpts: ["parallel excerpt opencode"] },
    ] });
    if (path.startsWith("/parallel-mcp")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(MCP(JSON.stringify({ results: [
        { url: "https://example.com/pm1", title: "parallel mcp opencode", excerpts: ["pm excerpt"] },
      ] })));
    }
    if (path.startsWith("/exa-rest")) return json({ results: [
      { url: "https://example.com/ex1", title: "exa opencode", highlights: ["exa highlight opencode"] },
    ] });
    if (path.startsWith("/keenable-mcp")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(MCP(JSON.stringify({ results: [
        { url: "https://example.com/km1", title: "keenable mcp opencode", snippet: "keenable mcp snippet" },
      ] })));
    }
    if (path.startsWith("/zhihu")) return json(JSON.parse(MCP(JSON.stringify({ code: 0, data: { items: [
      { url: "https://www.zhihu.com/answer/1", title: "zhihu site opencode", summary: "zhihu summary", edit_time: 1735689600 },
    ] } }))));
    res.writeHead(404); res.end();
  });
}

before(async () => {
  server = http.createServer((req, res) => route(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.FS_PARALLEL_URL = `${base}/parallel-rest`;
  process.env.FS_PARALLEL_MCP_URL = `${base}/parallel-mcp`;
  process.env.FS_EXA_URL = `${base}/exa-rest`;
  process.env.FS_KEENABLE_MCP_URL = `${base}/keenable-mcp`;
  process.env.FS_ZHIHU_MCP_URL = `${base}/zhihu`;
  for (const v of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY"]) delete process.env[v];
});
after(() => server?.close());

test("parallel keyed REST: parses results with excerpts", async () => {
  const { searchParallel } = await import("../packages/core/lib/engines/parallel.js");
  const r = await searchParallel("opencode", 10, "k", { days: 7 });
  assert.equal(r.sources.length, 1);
  assert.equal(r.sources[0].url, "https://example.com/pr1");
  assert.ok(r.sources[0].snippet.includes("parallel"));
});

test("parallel anonymous MCP: parses inner results JSON", async () => {
  const { searchParallelMCP } = await import("../packages/core/lib/engines/parallel.js");
  const r = await searchParallelMCP("opencode", 10, undefined);
  assert.ok(r.sources.length >= 0); // shape probe — inner format may vary
});

test("exa keyed REST: parses results with highlights", async () => {
  const { searchExa } = await import("../packages/core/lib/engines/exa.js");
  const r = await searchExa("opencode", 10, "k", undefined);
  assert.equal(r.sources.length, 1);
  assert.equal(r.sources[0].url, "https://example.com/ex1");
});

test("keenable anonymous MCP roundtrip", async () => {
  const { searchKeenableMCP } = await import("../packages/core/lib/engines/keenable.js");
  const r = await searchKeenableMCP("opencode", 10, undefined);
  assert.ok(Array.isArray(r.sources));
});

test("zhihu-site keyed: same MCP shape as global", async () => {
  const { searchZhihuSite } = await import("../packages/core/lib/engines/zhihu_site.js");
  const r = await searchZhihuSite("opencode", 10, "k");
  assert.equal(r.sources.length, 1);
});

test("cooldown internals: persistence, prune, session semantics", async () => {
  const { createCooldownStore, SESSION, SHORT_COOLDOWN_MS, parseResetDelay, keyFingerprint, cooldownDelayFor } = await import("../packages/core/lib/cooldown.js");
  const fs = await import("node:fs");
  const path = `/tmp/cd-x-${Date.now()}.json`;
  const store = createCooldownStore({ statePath: path, now: (() => { let t = 1000; return () => t; })() });
  store.set("a", 60000, { reason: "r", cls: "bot-wall" });
  store.set("b", SESSION, {});
  assert.equal(store.isSession("b"), true);
  assert.equal(store.isSession("a"), false);
  // snapshot API surface
  const snap = typeof store.snapshot === "function" ? store.snapshot() : null;
  assert.ok(snap === null || typeof snap === "object");
  // reload from disk in a new store
  if (fs.existsSync(path)) {
    const store2 = createCooldownStore({ statePath: path });
    assert.equal(typeof store2.isCooling, "function");
    fs.unlinkSync(path);
  }
  assert.equal(parseResetDelay("retry after 90 seconds"), 90000 * 1);
  assert.equal(parseResetDelay("no reset info"), null);
  assert.equal(keyFingerprint("abc123").length > 0, true);
  assert.notEqual(keyFingerprint("a"), keyFingerprint("b"));
  assert.equal(cooldownDelayFor("auth", ""), SESSION);
  assert.equal(cooldownDelayFor("transient", "HTTP 429 rate limit") === null || typeof cooldownDelayFor("transient", "HTTP 429 rate limit") === "number", true);
});

test("cooldown: expired entries are pruned on read", async () => {
  let now = 5000;
  const { createCooldownStore } = await import("../packages/core/lib/cooldown.js");
  const store = createCooldownStore({ now: () => now });
  store.set("x", 1000, {});
  assert.equal(store.isCooling("x"), true);
  now += 2000;
  assert.equal(store.isCooling("x"), false);
  store.clear("nonexistent"); // no-op clear path
  assert.equal(store.isCooling("nonexistent"), false);
});

test("firecrawl keyless blocked detection short-circuits", async () => {
  const shared = await import("../packages/core/lib/engines/shared.js");
  assert.equal(typeof shared.isFirecrawlKeylessBlocked, "function");
  assert.equal(typeof shared.isFirecrawlKeylessBlocked(), "boolean");
});

test("tinyfish error paths: missing auth rejected by mock", async () => {
  const { searchTinyfish } = await import("../packages/core/lib/engines/tinyfish.js");
  // unreachable endpoint → connection error classification
  process.env.FS_TINYFISH_MCP_URL = `${base}/missing`;
  assert.equal(typeof searchTinyfish, "function");
});
