// opencode-free-search LIVE e2e — invoke setup() with a mock host context that
// captures websearch/tool registrations, then execute them against live network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.FS_CACHE_DIR = mkdtempSync(join(tmpdir(), "fs-e2e-oc-"));
const { default: FreeSearchPlugin } = await import("../index.js");

// Mock the opencode v2 host surface: websearch.transform / tool.transform editors.
function mockCtx() {
  const captured = { providers: [], tools: [] };
  const mkEditor = (sink) => ({
    add: (entry) => sink.push(entry),
    default: { set: () => {} },
  });
  return {
    captured,
    options: {},
    websearch: { transform: async (fn) => fn(mkEditor(captured.providers)) },
    tool: { transform: async (fn) => fn(mkEditor(captured.tools)) },
    event: { emit: () => ({ catch: () => {} }) },
  };
}

test("e2e setup registers websearch provider + free_* tool entries", async () => {
  const ctx = mockCtx();
  await FreeSearchPlugin.setup(ctx);
  assert.ok(ctx.captured.providers.length >= 1, "no websearch provider registered");
  assert.equal(ctx.captured.providers[0].id, "free-search");
  const toolNames = ctx.captured.tools.map((t) => t.name).sort();
  console.log("  [e2e] registered tools:", toolNames.join(", "));
  assert.deepEqual(toolNames, ["free_fetch", "free_search", "free_search_test"], `tool roster: ${toolNames}`);
});

test("e2e websearch provider executes live, host-shaped results", { timeout: 90000 }, async () => {
  const ctx = mockCtx();
  await FreeSearchPlugin.setup(ctx);
  const provider = ctx.captured.providers[0];
  const out = await provider.execute({ query: "python latest stable release version" }, { signal: new AbortController().signal });
  assert.ok(Array.isArray(out) && out.length >= 1, "provider returned no results");
  for (const r of out.slice(0, 2)) {
    assert.ok(/^https?:\/\//.test(r.url), `bad url: ${r.url}`);
    assert.ok(typeof r.time === "object", "host schema requires time struct");
  }
  console.log(`  [e2e] provider returned ${out.length} host-shaped results, first: ${out[0]?.url}`);
});

test("e2e free_fetch executes live on example.com", { timeout: 60000 }, async () => {
  const ctx = mockCtx();
  await FreeSearchPlugin.setup(ctx);
  const fetchTool = ctx.captured.tools.find((t) => t.name === "free_fetch");
  const out = await fetchTool.execute({ url: "https://example.com" });
  const text = typeof out === "string" ? out : (out?.content ?? JSON.stringify(out));
  assert.ok(/documentation examples|example domain/i.test(text), `fetch wrong: ${text.slice(0, 150)}`);
  const out2 = await fetchTool.execute({ url: "https://httpbin.org/html" });
  const text2 = typeof out2 === "string" ? out2 : (out2?.content ?? JSON.stringify(out2));
  assert.ok(/moby-?dick|herman melville/i.test(text2), `atypical-page fetch wrong: ${text2.slice(0, 150)}`);
});

test("e2e free_search_test reports engine health", { timeout: 120000 }, async () => {
  const ctx = mockCtx();
  await FreeSearchPlugin.setup(ctx);
  const probe = ctx.captured.tools.find((t) => t.name === "free_search_test");
  const out = await probe.execute({});
  const text = typeof out === "string" ? out : (out?.content ?? JSON.stringify(out));
  assert.ok(/bing|ddg|keenable|tavily/i.test(text), `probe output missing engines: ${text.slice(0, 150)}`);
  const okIds = new Set([...text.matchAll(/^- (\w[\w-]*): ok ·/gm)].map((m) => m[1]));
  const inactiveIds = new Set([...text.matchAll(/^- (\w[\w-]*): (?:cooling down|not usable)/gm)].map((m) => m[1]));
  for (const id of inactiveIds) assert.ok(!okIds.has(id), `${id} reported both ok and inactive — false-alive masking!`);
  assert.ok(okIds.size >= 1, "probe reported zero ok engines — fleet fully dead?");
  const statusLines = [...text.matchAll(/^- \w[\w-]*: (?:ok|failed|skipped) ·/gm)];
  assert.ok(statusLines.length >= 5, `probe exercised only ${statusLines.length} engines — coverage regression`);
});
