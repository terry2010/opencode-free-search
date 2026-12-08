// free_search tool: registration contract, query validation, engine pinning,
// serving-engine annotation, fallback note surfacing — all offline via mock endpoints.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

let server;
let base;
let captured;

function route(req, res) {
  const url = new URL(req.url, "http://x");
  const json = (obj, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    let body = null;
    try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* ignore */ }
    captured.push({ path: url.pathname, body });
    if (url.pathname.startsWith("/anysearch")) {
      return json({ code: 0, data: { results: [
        { url: "https://example.com/opencode-1", title: "opencode deep dive", snippet: "opencode is an agent" },
        { url: "https://example.com/opencode-2", title: "opencode guide", snippet: "opencode usage" },
      ] } });
    }
    res.writeHead(404); res.end();
  });
}

let tools;

before(async () => {
  server = http.createServer((req, res) => route(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  // env must precede the first core import — endpoint constants are captured at module load
  process.env.FS_ANYSEARCH_URL = `${base}/anysearch`;
  for (const v of ["FS_DDG_HTML_URL","FS_DDG_LITE_URL","FS_EXA_MCP_URL","FS_EXA_URL","FS_KEENABLE_MCP_URL","FS_KEENABLE_URL","FS_FIRECRAWL_URL","FS_PARALLEL_MCP_URL","FS_PARALLEL_URL","FS_TINYFISH_MCP_URL","FS_TINYFISH_URL","FS_YOUCOM_FREE_URL","FS_YOUCOM_URL","FS_TAVILY_URL"]) process.env[v] = `${base}/junk-${v.toLowerCase()}`;
  process.env.FS_BING_URL = `${base}/bing-dead`; // bing must fail fast if the chain wrongly consults it
  for (const v of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY"]) delete process.env[v];

  const { FreeSearchPlugin } = await import("../packages/opencode/index.js");
  const captured_tools = [];
  const ctx = {
    options: { cacheTtlSeconds: 0, chain: ["anysearch"] },
    websearch: { transform: async (fn) => fn({ add: () => {}, default: { set: () => {} } }) },
    tool: { transform: async (fn) => fn({ add: (t) => captured_tools.push(t) }) },
    event: { emit: () => ({ catch: () => {} }) },
  };
  await FreeSearchPlugin.setup(ctx);
  tools = captured_tools;
});
after(() => server?.close());

function freeSearch() {
  return tools.find((t) => (t.name ?? t.id) === "free_search");
}

test("registration: query is required, engine/maxResults optional, input schema present", () => {
  const tool = freeSearch();
  assert.ok(tool, "free_search registered");
  assert.deepEqual(tool.input.required, ["query"]);
  assert.ok(tool.input.properties.engine);
  assert.equal(tool.parameters, undefined, "host contract: schema under input, not parameters");
});

test("missing or blank query throws query is required", async () => {
  await assert.rejects(freeSearch().execute({}), /query is required/);
  await assert.rejects(freeSearch().execute({ query: "   " }), /query is required/);
});

test("engine pinning: anysearch endpoint hit, result annotated with serving engine", async () => {
  captured = [];
  const out = await freeSearch().execute({ query: "opencode", engine: "anysearch" });
  assert.ok(typeof out.content === "string", "plain text in content, not output");
  assert.equal("output" in out, false);
  assert.ok(out.content.startsWith("Engine: anysearch"), `annotation:\n${out.content.slice(0, 120)}`);
  assert.ok(out.content.includes("opencode deep dive"));
  assert.ok(out.content.includes("https://example.com/opencode-1"));
  assert.ok(captured.some((c) => c.path.startsWith("/anysearch")), "anysearch endpoint hit");
  assert.ok(captured.every((c) => !c.path.includes("bing")), "pinned engine must not consult bing");
});

test("maxResults passthrough reaches the engine request body", async () => {
  captured = [];
  await freeSearch().execute({ query: "opencode", engine: "anysearch", maxResults: 2 });
  const hit = captured.find((c) => c.path.startsWith("/anysearch"));
  assert.equal(hit.body.max_results, 2);
});

test("unpinned search annotates the engine the chain settled on", async () => {
  captured = [];
  const out = await freeSearch().execute({ query: "opencode" });
  assert.match(out.content, /^Engine: \w+/m, `must always name the serving engine:\n${out.content.slice(0, 120)}`);
});

test('engine "all": fan-out output has consensus section and per-engine breakdown', async () => {
  captured = [];
  const out = await freeSearch().execute({ query: "opencode", engine: "all" });
  assert.ok(typeof out.content === "string");
  assert.match(out.content, /^Consensus results: \d+ unique URLs from \d+ engine/m);
  assert.ok(out.content.includes("Per-engine:"), `breakdown missing:\n${out.content.slice(0, 300)}`);
  assert.ok(/- anysearch: \d+ results/.test(out.content), `engine line missing:\n${out.content.slice(-300)}`);
});

// ── provider execute + probe coverage (offline) ─────────────────────────────
async function setupCapturing() {
  const { FreeSearchPlugin } = await import("../packages/opencode/index.js");
  const providers = [];
  const toolsCaptured = [];
  const ctx = {
    options: { cacheTtlSeconds: 0, chain: ["anysearch"] },
    websearch: { transform: async (fn) => fn({ add: (p) => providers.push(p), default: { set: () => {} } }) },
    tool: { transform: async (fn) => fn({ add: (t) => toolsCaptured.push(t) }) },
    event: { emit: () => ({ catch: () => {} }) },
  };
  await FreeSearchPlugin.setup(ctx);
  return { providers, toolsCaptured };
}

test("provider execute returns host-schema results (url/content/time struct)", async () => {
  const { providers } = await setupCapturing();
  const provider = providers.find((p) => p.id === "free-search");
  assert.ok(provider, "provider registered");
  const results = await provider.execute({ query: "opencode" }, { signal: undefined });
  assert.ok(Array.isArray(results) && results.length >= 1);
  assert.ok(results[0].url.startsWith("http"));
  assert.equal(typeof results[0].content, "string");
  assert.equal(typeof results[0].time, "object", "time struct always present");
}, 30000);

test("provider execute error path: warns and rethrows on bad query", async () => {
  const { providers } = await setupCapturing();
  const provider = providers.find((p) => p.id === "free-search");
  await assert.rejects(provider.execute({ query: "" }, { signal: undefined }));
});

test("setDefault true registers provider as default", async () => {
  const { FreeSearchPlugin } = await import("../packages/opencode/index.js");
  let defaulted = null;
  const ctx = {
    options: { setDefault: true },
    websearch: { transform: async (fn) => fn({ add: () => {}, default: { set: (id) => { defaulted = id; } } }) },
    tool: { transform: async (fn) => fn({ add: () => {} }) },
    event: { emit: () => ({ catch: () => {} }) },
  };
  await FreeSearchPlugin.setup(ctx);
  assert.equal(defaulted, "free-search");
});

test("free_search_test probe: single engine ok line", async () => {
  const { toolsCaptured } = await setupCapturing();
  const probe = toolsCaptured.find((t) => (t.name ?? t.id) === "free_search_test");
  const out = await probe.execute({ engine: "anysearch" });
  assert.equal(typeof out.content, "string");
  assert.match(out.content, /anysearch/);
}, 30000);

test("free_search_test probe: unpinned run stays offline and reports per-engine lines", async () => {
  const { toolsCaptured } = await setupCapturing();
  const probe = toolsCaptured.find((t) => (t.name ?? t.id) === "free_search_test");
  const out = await probe.execute({});
  assert.equal(typeof out.content, "string");
  assert.match(out.content, /Engine test/);
}, 60000);

test("free_search_test probe: dead engine reports failure line", async () => {
  const { toolsCaptured } = await setupCapturing();
  const probe = toolsCaptured.find((t) => (t.name ?? t.id) === "free_search_test");
  const out = await probe.execute({ engine: "bing" });
  assert.match(out.content, /bing.*(failed|skipped)/);
}, 30000);

// ---------- free_fetch ----------

function freeFetch() {
  return tools.find((t) => (t.name ?? t.id) === "free_fetch");
}

test("free_fetch registration: url required, schema under input", () => {
  const tool = freeFetch();
  assert.ok(tool, "free_fetch registered");
  assert.deepEqual(tool.input.required, ["url"]);
  assert.ok(tool.input.properties.maxChars);
});

test("free_fetch missing url throws", async () => {
  await assert.rejects(freeFetch().execute({}), /url is required/);
});

test("free_fetch extracts content from html endpoint", async () => {
  const out = await freeFetch().execute({ url: `${base}/anysearch` });
  assert.ok(typeof out.content === "string");
  assert.match(out.content, /^Fetched: /);
  assert.ok(out.content.length > 50, "extracted content present");
});
