import { test } from "node:test";
import assert from "node:assert/strict";

const { createScheduler, normalizeConfig } = await import("../packages/core/index.js");
const { EngineSkip } = await import("../packages/core/lib/scheduler.js");

const SOURCES = (n = 3) => Array.from({ length: n }, (_, i) => ({ url: `http://e${i}.com/x`, title: `t${i}`, snippet: `s${i}` }));
const ok = () => ({ sources: SOURCES(), truncated: false });

function makeScheduler(runners, config = {}) {
  const cfg = normalizeConfig({ chain: ["bing", "ddg", "anysearch"], cacheTtlSeconds: 0, ...config });
  const logs = [];
  const scheduler = createScheduler({ runners, env: {}, logger: { warn: (m) => logs.push(m) } });
  return { cfg, scheduler, logs };
}

test("happy path: preferred engine succeeds", async () => {
  const { cfg, scheduler } = makeScheduler({ bing: async () => ok(), ddg: async () => { throw new Error("should not run"); } });
  const r = await scheduler.search({ query: "q", cfg });
  assert.equal(r.engine, "bing");
  assert.equal(r.sources.length, 3);
  assert.equal(r.note, null);
  assert.equal(r.cached, "miss");
});

test("fallback: quota failure advances to next engine with note", async () => {
  const { cfg, scheduler } = makeScheduler({
    bing: async () => { throw new Error("HTTP 402 out of quota"); },
    ddg: async () => ok(),
  });
  const r = await scheduler.search({ query: "q", cfg });
  assert.equal(r.engine, "ddg");
  assert.ok(r.note.includes("bing"));
  assert.ok(r.note.includes("quota"));
});

test("cooldown: quota-failed engine is excluded from later chains", async () => {
  let calls = 0;
  const { cfg, scheduler } = makeScheduler({
    bing: async () => { calls += 1; throw new Error("HTTP 402 quota exceeded"); },
    ddg: async () => ok(),
  });
  await scheduler.search({ query: "q1", cfg });
  const r = await scheduler.search({ query: "q2", cfg });
  assert.equal(calls, 1); // not called again
  assert.equal(r.engine, "ddg");
});

test("transient failure retries once in place before advancing", async () => {
  let attempts = 0;
  const { cfg, scheduler } = makeScheduler({
    bing: async () => { attempts += 1; throw new Error("connection error: ECONNRESET"); },
    ddg: async () => ok(),
  });
  const r = await scheduler.search({ query: "q", cfg });
  assert.equal(attempts, 2); // retried once
  assert.equal(r.engine, "ddg");
});

test("transient success on retry stays on preferred engine", async () => {
  let attempts = 0;
  const { cfg, scheduler } = makeScheduler({
    bing: async () => { attempts += 1; if (attempts === 1) throw new Error("timed out"); return ok(); },
    ddg: async () => { throw new Error("should not run"); },
  });
  const r = await scheduler.search({ query: "q", cfg });
  assert.equal(r.engine, "bing");
  assert.equal(r.note, null);
});

test("zero results falls through without cooling the engine", async () => {
  let bingCalls = 0;
  const { cfg, scheduler } = makeScheduler({
    bing: async () => { bingCalls += 1; return { sources: [], truncated: false }; },
    ddg: async () => ok(),
  });
  await scheduler.search({ query: "q1", cfg });
  await scheduler.search({ query: "q2", cfg });
  assert.equal(bingCalls, 2); // not cooled, tried again on second search
});

test("fallbackOn restriction stops the chain with clear error", async () => {
  const { cfg, scheduler } = makeScheduler(
    {
      bing: async () => { throw new Error("HTTP 402 out of quota"); },
      ddg: async () => ok(),
    },
    { fallbackOn: ["transient"] },
  );
  await assert.rejects(scheduler.search({ query: "q", cfg }), /fallbackOn/);
});

test("EngineSkip advances chain without failure semantics", async () => {
  const { cfg, scheduler } = makeScheduler({
    bing: async () => { throw new EngineSkip("BAIDU_API_KEY is not configured", "key missing"); },
    ddg: async () => ok(),
  });
  const r = await scheduler.search({ query: "q", cfg });
  assert.equal(r.engine, "ddg");
  assert.ok(r.note.includes("key missing"));
});

test("disabled engines are skipped; all-disabled errors clearly", async () => {
  const { cfg, scheduler } = makeScheduler(
    { bing: async () => ok() },
    { disabledEngines: ["bing", "ddg", "anysearch"] },
  );
  await assert.rejects(scheduler.search({ query: "q", cfg }), /all search engines are unavailable/);
});

test("cache hit returns cached results without calling engines", async () => {
  let calls = 0;
  const cfg = normalizeConfig({ chain: ["bing"], cacheTtlSeconds: 300 });
  const scheduler = createScheduler({ runners: { bing: async () => { calls += 1; return ok(); } }, env: {}, logger: null });
  await scheduler.search({ query: "q", cfg });
  const r = await scheduler.search({ query: "q", cfg });
  assert.equal(calls, 1);
  assert.equal(r.cached, "hit");
});

test("time budget exhaustion throws timeout error", async () => {
  const cfg = normalizeConfig({ chain: ["bing"], budgetMs: 3000, engineTimeoutMs: 2000, cacheTtlSeconds: 0 });
  const scheduler = createScheduler({
    runners: { bing: async () => { await new Promise((res) => setTimeout(res, 2500)); throw new Error("transient timeout"); } },
    env: {}, logger: null,
  });
  await assert.rejects(scheduler.search({ query: "q", cfg }), /timed out|timeout/i);
});

test("blocked domains filter sources", async () => {
  const cfg = normalizeConfig({ chain: ["bing"], blockedDomains: ["e0.com"], cacheTtlSeconds: 0 });
  const scheduler = createScheduler({ runners: { bing: async () => ok() }, env: {}, logger: null });
  const r = await scheduler.search({ query: "q", cfg });
  assert.equal(r.sources.some((s) => s.url.includes("e0.com")), false);
  assert.equal(r.sources.length, 2);
});

test("all engines failing throws sanitized last error", async () => {
  const { cfg, scheduler } = makeScheduler({
    bing: async () => { throw new Error("HTTP 402 no quota"); },
    ddg: async () => { throw new Error("HTTP 401 bad key"); },
    anysearch: async () => { throw new Error("final failure"); },
  });
  await assert.rejects(scheduler.search({ query: "q", cfg }), /final failure/);
});

test("keylessFirst: keyless tier tried first even with key, key fallback on failure", async () => {
  const seen = [];
  const cfg = normalizeConfig({ preferred: "exa", chain: ["exa"], keylessFirst: true, cacheTtlSeconds: 0 });
  const scheduler = createScheduler({
    runners: {
      exa: async ({ key }) => { seen.push(key ?? "keyless"); if (!key) throw new Error("HTTP 429 rate limited"); return ok(); },
    },
    env: { EXA_API_KEY: "k-secret" },
    logger: null,
  });
  const r = await scheduler.search({ query: "q", cfg });
  assert.deepEqual(seen, ["keyless", "k-secret"]);
  assert.equal(r.engine, "exa");
});

test("keyed engine without key throws EngineSkip (skip not failure)", async () => {
  const cfg = normalizeConfig({ chain: ["zhihu", "bing"], cacheTtlSeconds: 0 });
  const scheduler = createScheduler({ runners: { bing: async () => ok() }, env: {}, logger: null });
  const r = await scheduler.search({ query: "q", cfg });
  assert.equal(r.engine, "bing");
  assert.equal(scheduler.status(cfg).find((s) => s.id === "zhihu").keyed, false);
});

test("status snapshot reflects usability", async () => {
  const { cfg, scheduler } = makeScheduler({});
  const st = scheduler.status(cfg);
  assert.ok(st.find((s) => s.id === "bing").usable);
  assert.ok(st.find((s) => s.id === "bing").keyless);
  assert.equal(st.find((s) => s.id === "baidu-html").serp, true);
});

test("testEngine live-probes one engine", async () => {
  const { cfg, scheduler } = makeScheduler({ bing: async () => ok(2) });
  const r = await scheduler.testEngine("bing", cfg);
  assert.equal(r.ok, true);
  assert.equal(r.count, 3);
  const bad = await scheduler.testEngine("nope", cfg);
  assert.equal(bad.ok, false);
});
