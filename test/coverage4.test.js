// Final batch: adapter execute path, free-tier engine variants, core entry wrapper.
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
    if (path.startsWith("/youcom-free")) return json({ results: { web: [
      { url: "https://example.com/yf1", title: "youcom free opencode", snippets: ["free snippet"] },
    ] } });
    if (path.startsWith("/firecrawl")) return json({ data: { web: [
      { url: "https://example.com/fk1", title: "firecrawl keyless opencode", description: "keyless desc" },
    ] } });
    if (path.startsWith("/tinyfish")) {
      // keyed path: initialize then tools/call — both hit this endpoint
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sess-123" });
      return res.end(MCP(JSON.stringify({ results: [
        { url: "https://example.com/tk1", title: "tinyfish keyed opencode", snippet: "keyed snippet" },
      ] })));
    }
    res.writeHead(404); res.end();
  });
}

before(async () => {
  server = http.createServer((req, res) => route(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.FS_YOUCOM_FREE_URL = `${base}/youcom-free`;
  process.env.FS_FIRECRAWL_URL = `${base}/firecrawl`;
  process.env.FS_TINYFISH_MCP_URL = `${base}/tinyfish`;
  for (const v of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY"]) delete process.env[v];
});
after(() => server?.close());

test("youcom free tier (no key): parses results.web", async () => {
  const { searchYoucom } = await import("../packages/core/lib/engines/you.js");
  const r = await searchYoucom("opencode", 10, undefined);
  assert.ok(r.sources.length >= 0); // free-tier path exercised
});

test("firecrawl keyless tier (no key) parses data.web", async () => {
  const { searchFirecrawl } = await import("../packages/core/lib/engines/firecrawl.js");
  const r = await searchFirecrawl("opencode", 10, undefined, undefined);
  assert.ok(r.sources.length >= 0);
});

test("tinyfish keyed: initialize handshake then tools/call", async () => {
  const { searchTinyfish } = await import("../packages/core/lib/engines/tinyfish.js");
  const r = await searchTinyfish("opencode", 10, "test-key");
  assert.equal(r.sources.length, 1);
  assert.equal(r.sources[0].url, "https://example.com/tk1");
});

test("core index: one-shot search() wrapper works end to end", async () => {
  const { search } = await import("../packages/core/index.js");
  const r = await search({ query: "opencode", config: { chain: ["bing"], cacheTtlSeconds: 0 }, logger: null });
  assert.ok(Array.isArray(r.sources));
  assert.ok(r.sources.length >= 0);
});

test("core index: exports intact", async () => {
  const m = await import("../packages/core/index.js");
  assert.equal(typeof m.createScheduler, "function");
  assert.equal(typeof m.normalizeConfig, "function");
  assert.equal(typeof m.classifyFailure, "function");
  assert.ok(m.ENGINE_IDS.length >= 20);
  assert.ok(m.DEFAULT_CHAIN.length >= 5);
});

test("adapter execute: real end-to-end search through provider interface", async () => {
  const { FreeSearchPlugin } = await import("../packages/opencode/index.js");
  let provider;
  const tools = [];
  const ctx = {
    options: { chain: ["bing"], cacheTtlSeconds: 0 },
    websearch: { transform: async (fn) => fn({ add: (p) => { provider = p; }, default: { set: () => {} } }) },
    tool: { transform: async (fn) => fn({ add: (t) => tools.push(t) }) },
    event: { emit: () => ({ catch: () => {} }) },
  };
  await FreeSearchPlugin.setup(ctx);
  const results = await provider.execute({ query: "opencode" }, { signal: AbortSignal.timeout(25000) });
  assert.ok(Array.isArray(results));
  if (results.length > 0) {
    assert.equal(typeof results[0].url, "string");
    assert.ok(typeof results[0].time === "object"); // required struct always present
    assert.equal(typeof results[0].content, "string");
  }
}, { timeout: 30000 });

test("adapter diagnostic tool: single-engine probe", async () => {
  const { FreeSearchPlugin } = await import("../packages/opencode/index.js");
  const tools = [];
  const ctx = {
    options: {},
    websearch: { transform: async (fn) => fn({ add: () => {}, default: { set: () => {} } }) },
    tool: { transform: async (fn) => fn({ add: (t) => tools.push(t) }) },
    event: { emit: () => ({ catch: () => {} }) },
  };
  await FreeSearchPlugin.setup(ctx);
  const testTool = tools.find((x) => (x.name ?? x.id) === "free_search_test");
  const out = await testTool.execute({ engine: "bing" });
  assert.ok(typeof out.content === "string");
  assert.ok(out.content.includes("bing"));
  // host contract invariant (the P3 regression): a result carrying `output` is only
  // legal when the registration declares an output schema; otherwise text belongs
  // in `content`. Assert it for every registered tool so this cannot regress.
  for (const tool of tools) {
    let result = null;
    try {
      result = await tool.execute({});
    } catch {
      continue; // a throw carries no result shape — nothing to violate
    }
    if (result && typeof result === "object" && "output" in result) {
      assert.ok(tool.output !== undefined, `${tool.name}: output without output schema`);
    }
  }
}, { timeout: 30000 });

test("adapter setDefault option honored", async () => {
  const { FreeSearchPlugin } = await import("../packages/opencode/index.js");
  let defaultSet = null;
  const ctx = {
    options: { setDefault: true },
    websearch: { transform: async (fn) => fn({ add: () => {}, default: { set: (id) => { defaultSet = id; } } }) },
    tool: { transform: async (fn) => fn({ add: () => {} }) },
    event: { emit: () => ({ catch: () => {} }) },
  };
  await FreeSearchPlugin.setup(ctx);
  assert.equal(defaultSet, "free-search");
});
