// Scheduler dispatch combinations: the real runner thunks (not injected fakes) —
// firecrawl keyless-blocked short-circuit, searxng instance URL normalization,
// parallel keyless-vs-keyed dispatch, you/tinyfish passthrough.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

let server;
let base;
let captured;

const MCP = (innerText) => JSON.stringify({
  jsonrpc: "2.0", id: 1,
  result: { content: [{ type: "text", text: innerText }] },
});

function route(req, res) {
  const url = new URL(req.url, "http://x");
  const json = (obj, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    let body = null;
    try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* ignore */ }
    captured.push({ path: url.pathname, body, query: Object.fromEntries(url.searchParams) });
    const path = url.pathname;
    if (path.startsWith("/sx/search")) {
      return json({ results: [{ url: "https://example.com/opencode-x", title: "opencode result", content: "opencode snippet" }] });
    }
    if (path.startsWith("/parallelrest")) {
      return json({ results: [{ url: "https://example.com/opencode-p", title: "opencode parallel", excerpts: ["opencode"] }] });
    }
    if (path.startsWith("/parallelmcp")) {
      return json(JSON.parse(MCP(JSON.stringify({ results: [{ url: "https://example.com/opencode-pm", title: "opencode parallel mcp" }] }))));
    }
    res.writeHead(404); res.end();
  });
}

before(async () => {
  server = http.createServer((req, res) => route(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.FS_PARALLEL_URL = `${base}/parallelrest`;
  process.env.FS_PARALLEL_MCP_URL = `${base}/parallelmcp`;
  for (const v of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY"]) delete process.env[v];
  const core = await import("../packages/core/index.js");
  createScheduler = core.createScheduler;
  normalizeConfig = core.normalizeConfig;
});
after(() => server?.close());

// core must be imported lazily: endpoint constants are captured from env at
// module load, so the env overrides above must already be in place first.
let createScheduler, normalizeConfig;

function makeScheduler(config = {}, env = {}) {
  captured = [];
  const cfg = normalizeConfig({ chain: ["bing"], cacheTtlSeconds: 0, ...config });
  const logs = [];
  const scheduler = createScheduler({ env, logger: { warn: (m) => logs.push(m) } });
  return { cfg, scheduler, logs };
}

test("firecrawl: keyless-blocked short-circuit advances chain without network", async () => {
  const { markFirecrawlKeylessBlocked } = await import("../packages/core/lib/engines/shared.js");
  markFirecrawlKeylessBlocked();
  const { cfg, scheduler } = makeScheduler({ preferred: "firecrawl", chain: ["firecrawl", "parallel"] });
  const r = await scheduler.search({ query: "opencode", cfg });
  // parallel keyless MCP picks it up — firecrawl never touches the network
  assert.equal(r.engine, "parallel");
  assert.ok(captured.every((c) => !c.path.includes("firecrawl")), "firecrawl must not hit network");
});

test("searxng: trailing slash in searxngUrl is normalized away", async () => {
  const { cfg, scheduler } = makeScheduler({
    preferred: "searxng",
    chain: ["searxng"],
    searxngUrl: `${base}/sx/`, // trailing slash must not produce //search
  });
  const r = await scheduler.search({ query: "opencode", cfg });
  assert.equal(r.engine, "searxng");
  assert.ok(r.sources.length >= 1);
  assert.ok(captured.some((c) => c.path === "/sx/search"), `expected /sx/search, got ${JSON.stringify(captured.map((c) => c.path))}`);
});

test("parallel: keyed dispatch hits REST, keyless dispatch hits MCP", async () => {
  // keyed (keylessFirst off — pure keyed path)
  const keyed = makeScheduler({ preferred: "parallel", chain: ["parallel"], keylessFirst: false }, { PARALLEL_API_KEY: "test-key" });
  const r1 = await keyed.scheduler.search({ query: "opencode", cfg: keyed.cfg });
  assert.equal(r1.engine, "parallel");
  assert.ok(captured.some((c) => c.path.startsWith("/parallelrest")), `keyed should hit REST: ${JSON.stringify(captured.map((c) => c.path))}`);

  // keyless (no key at all)
  const keyless = makeScheduler({ preferred: "parallel", chain: ["parallel"] }, {});
  const r2 = await keyless.scheduler.search({ query: "opencode", cfg: keyless.cfg });
  assert.equal(r2.engine, "parallel");
  assert.ok(captured.some((c) => c.path.startsWith("/parallelmcp")), `keyless should hit MCP: ${JSON.stringify(captured.map((c) => c.path))}`);
  assert.ok(captured.every((c) => !c.path.startsWith("/parallelrest")), "keyless must not hit REST");
});

test("parallel: keylessFirst burns anonymous tier before key even when key configured", async () => {
  const both = makeScheduler({ preferred: "parallel", chain: ["parallel"], keylessFirst: true }, { PARALLEL_API_KEY: "test-key" });
  const r = await both.scheduler.search({ query: "opencode", cfg: both.cfg });
  assert.equal(r.engine, "parallel");
  assert.ok(captured.some((c) => c.path.startsWith("/parallelmcp")), `keyless-first should hit MCP first: ${JSON.stringify(captured.map((c) => c.path))}`);
});
