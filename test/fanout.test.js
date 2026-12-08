// searchAll fan-out: consensus merge ranking, parallel execution timing,
// failure isolation, skip/cooling visibility — mostly via injected runners
// for deterministic control, plus one adapter wiring test.
import { test } from "node:test";
import assert from "node:assert/strict";

const { createScheduler, normalizeConfig } = await import("../packages/core/index.js");

function makeScheduler(runners, config = {}) {
  const cfg = normalizeConfig({ chain: ["bing", "ddg", "anysearch"], cacheTtlSeconds: 0, ...config });
  const logs = [];
  const scheduler = createScheduler({ runners, env: {}, logger: { warn: (m) => logs.push(m) } });
  return { cfg, scheduler, logs };
}

const src = (n, prefix = "e") => Array.from({ length: n }, (_, i) => ({ url: `http://${prefix}${i}.com/x`, title: `t${i}`, snippet: `s${i}` }));

test("consensus merge: shared URLs rank first with engine hits, unique after", async () => {
  const { cfg, scheduler } = makeScheduler({
    bing: async () => ({ sources: [
      { url: "https://shared.com/a", title: "shared", snippet: "from bing" },
      { url: "https://bing-only.com/1", title: "bing only", snippet: "s" },
    ], truncated: false }),
    ddg: async () => ({ sources: [
      { url: "https://shared.com/a", title: "shared", snippet: "from ddg" },
      { url: "https://ddg-only.com/1", title: "ddg only", snippet: "s" },
    ], truncated: false }),
    anysearch: async () => ({ sources: [
      { url: "https://ddg-only.com/1", title: "ddg only", snippet: "s" },
    ], truncated: false }),
  });
  const out = await scheduler.searchAll({ query: "q", cfg });
  assert.equal(out.results.length, 3, "4 raw results merge into 3 unique URLs");
  assert.equal(out.results[0].url, "https://shared.com/a", "2-hit URL first");
  assert.equal(out.results[0].hits, 2);
  assert.deepEqual(out.results[0].engines.sort(), ["bing", "ddg"]);
  assert.equal(out.results[1].url, "https://ddg-only.com/1", "second 2-hit URL");
  assert.equal(out.results[1].hits, 2);
  assert.equal(out.results[2].hits, 1);
});

test("url normalization: protocol/www/trailing-slash variants merge", async () => {
  const { cfg, scheduler } = makeScheduler({
    bing: async () => ({ sources: [{ url: "https://www.example.com/page/", title: "a" }], truncated: false }),
    ddg: async () => ({ sources: [{ url: "http://example.com/page", title: "a" }], truncated: false }),
    anysearch: async () => ({ sources: [], truncated: false }),
  });
  const out = await scheduler.searchAll({ query: "q", cfg });
  assert.equal(out.results.length, 1, "same page across schemes must merge");
  assert.equal(out.results[0].hits, 2);
});

test("parallel proof: total time approximates slowest engine, not the sum", async () => {
  const delay = (ms, sources) => new Promise((r) => setTimeout(() => r({ sources, truncated: false }), ms));
  const { cfg, scheduler } = makeScheduler({
    bing: () => delay(300, src(1, "b")),
    ddg: () => delay(300, src(1, "d")),
    anysearch: () => delay(300, src(1, "a")),
  });
  const start = Date.now();
  await scheduler.searchAll({ query: "q", cfg });
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 600, `parallel should finish in ~300ms not 900ms, took ${elapsed}ms`);
});

test("failure isolation: one engine throwing does not affect the others", async () => {
  const { cfg, scheduler } = makeScheduler({
    bing: async () => { throw new Error("HTTP 402 quota exhausted"); },
    ddg: async () => ({ sources: src(2, "d"), truncated: false }),
    anysearch: async () => ({ sources: src(1, "a"), truncated: false }),
  });
  const out = await scheduler.searchAll({ query: "q", cfg });
  assert.equal(out.results.length, 3);
  const bing = out.byEngine.find((e) => e.id === "bing");
  assert.equal(bing.ok, false);
  assert.equal(bing.class, "quota");
  const ddg = out.byEngine.find((e) => e.id === "ddg");
  assert.equal(ddg.ok, true);
  assert.equal(ddg.count, 2);
});

test("skipped and cooling engines appear in breakdown, not in results", async () => {
  const { cfg, scheduler } = makeScheduler({
    bing: async () => ({ sources: src(1, "b"), truncated: false }),
    ddg: async () => { throw new Error("HTTP 402 out of quota"); },
    anysearch: async () => ({ sources: src(1, "a"), truncated: false }),
  }, { chain: ["bing", "ddg", "anysearch", "zhihu"] }); // zhihu: no key in env → not usable
  // burn ddg once so it cools
  await scheduler.searchAll({ query: "warm", cfg });
  const out = await scheduler.searchAll({ query: "q", cfg });
  const zhihu = out.byEngine.find((e) => e.id === "zhihu");
  assert.ok(zhihu && zhihu.skipped, "zhihu must be reported as skipped");
  const ddg = out.byEngine.find((e) => e.id === "ddg");
  assert.ok(ddg.skipped && /cooling/.test(ddg.error), `cooling ddg reported: ${JSON.stringify(ddg)}`);
  assert.ok(out.results.length >= 1);
});

test("zero results everywhere: empty merge, no crash", async () => {
  const { cfg, scheduler } = makeScheduler({
    bing: async () => ({ sources: [], truncated: false }),
    ddg: async () => ({ sources: [], truncated: false }),
    anysearch: async () => ({ sources: [], truncated: false }),
  });
  const out = await scheduler.searchAll({ query: "q", cfg });
  assert.deepEqual(out.results, []);
  assert.ok(out.byEngine.every((e) => !e.ok));
});

test("budget: a hung engine cannot stall the fan-out forever", async () => {
  const { cfg, scheduler } = makeScheduler({
    bing: () => new Promise(() => {}), // never settles
    ddg: async () => ({ sources: src(1, "d"), truncated: false }),
    anysearch: async () => ({ sources: src(1, "a"), truncated: false }),
  }, { engineTimeoutMs: 1500, budgetMs: 4000 });
  const start = Date.now();
  const out = await scheduler.searchAll({ query: "q", cfg });
  const elapsed = Date.now() - start;
  assert.ok(elapsed < 6000, `must abandon the hung engine, took ${elapsed}ms`);
  assert.equal(out.results.length, 2, "healthy engines still reported");
  const bing = out.byEngine.find((e) => e.id === "bing");
  assert.equal(bing.ok, false);
  assert.match(bing.error, /timed out/);
}, 10000);
