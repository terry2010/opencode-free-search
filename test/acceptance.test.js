// E2E acceptance suite — automates the manual verification flow from
// docs/acceptance.md against a real opencode server and the real local model.
//
// Unlike the unit/integration tests (offline, mock servers), these tests boot a
// real `opencode serve` instance with the user's global config and exercise the
// production path end to end. They require: opencode CLI on PATH, network access,
// and (for the LLM test) the local omlx server running. SKIP_LLM=1 skips the
// model-inference test.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execSync } from "node:child_process";
import net from "node:net";

const BOOT_TIMEOUT_MS = 45000;
const SEARCH_TIMEOUT_MS = 60000;

let serverProc = null;
let serverPort = null;
let serverPassword = null;
let bootLog = "";

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

async function apiFetch(path, { method = "GET", body } = {}) {
  const auth = "Basic " + Buffer.from(`opencode:${serverPassword}`).toString("base64");
  const res = await fetch(`http://127.0.0.1:${serverPort}${path}`, {
    method,
    headers: { authorization: auth, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  try {
    return { status: res.status, json: JSON.parse(text) };
  } catch {
    return { status: res.status, json: null, text };
  }
}

async function providers() {
  const out = await apiFetch("/api/websearch/provider");
  return Array.isArray(out.json?.data) ? out.json.data.map((p) => p.id) : [];
}

before(async () => {
  serverPort = await freePort();
  serverProc = spawn("opencode", ["serve", "--port", String(serverPort), "--hostname", "127.0.0.1"], {
    cwd: "/tmp/fs-acceptance",
    stdio: ["ignore", "pipe", "pipe"],
  });
  serverProc.stdout.on("data", (d) => {
    bootLog += d.toString();
    const m = /server password (\S+)/.exec(bootLog);
    if (m) serverPassword = m[1];
  });
  serverProc.stderr.on("data", (d) => { bootLog += d.toString(); });
  // wait for password + plugin registration (plugins load asynchronously)
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (serverPassword) {
      try {
        if ((await providers()).includes("free-search")) return;
      } catch { /* server not yet listening */ }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`server boot/plugin registration timed out.\n${bootLog.slice(-800)}`);
}, BOOT_TIMEOUT_MS + 10000);

after(() => {
  try { serverProc?.kill("SIGTERM"); } catch {}
  // the listener is a child process — kill by port as well
  try {
    // -sTCP:LISTEN is essential: without it lsof also matches this test process's
    // own keep-alive client sockets to the server, and the cleanup SIGTERMs the
    // test runner itself (reproducible when after() runs within the keep-alive window).
    execSync(`lsof -ti :${serverPort} -sTCP:LISTEN | xargs kill 2>/dev/null`);
  } catch {}
});

test("A1: free-search provider registers in a real opencode server", async () => {
  const list = await providers();
  assert.ok(list.includes("free-search"), `providers: ${list.join(",")}`);
  // built-ins must still be there — our plugin must not break the host
  assert.ok(list.includes("tinyfish"));
});

test("A2: POST /api/websearch returns schema-valid real results", async () => {
  const out = await apiFetch("/api/websearch", {
    method: "POST",
    body: { query: "awesome-opencode-market opencode plugin market", providerID: "free-search" },
  });
  assert.equal(out.status, 200, JSON.stringify(out.json ?? out.text).slice(0, 200));
  const results = out.json?.data?.results ?? out.json?.results ?? out.json?.data;
  assert.ok(Array.isArray(results), `unexpected shape: ${JSON.stringify(out.json).slice(0, 200)}`);
  assert.ok(results.length >= 3, `expected >=3 results, got ${results.length}`);
  for (const r of results) {
    assert.equal(typeof r.url, "string");
    assert.ok(r.url.startsWith("http"));
    assert.equal(typeof r.time, "object", "time struct is required by the host schema");
    if (r.title !== undefined) assert.equal(typeof r.title, "string");
    if (r.content !== undefined) assert.equal(typeof r.content, "string");
  }
}, SEARCH_TIMEOUT_MS);

test("A3: chinese query returns results (Accept-Language path)", async () => {
  const out = await apiFetch("/api/websearch", {
    method: "POST",
    body: { query: "量子计算 最新进展", providerID: "free-search" },
  });
  assert.equal(out.status, 200);
  const results = out.json?.data?.results ?? out.json?.results ?? out.json?.data;
  assert.ok(Array.isArray(results) && results.length >= 1, "chinese query should return results");
}, SEARCH_TIMEOUT_MS);

test("A4: fallback chain survives hostile query (empty-spam tokens)", async () => {
  const out = await apiFetch("/api/websearch", {
    method: "POST",
    body: { query: "xqzv-mnemonic-2026-nonexistent", providerID: "free-search" },
  });
  // chain must settle gracefully — either results or a clean error, never a hang
  assert.ok([200, 503].includes(out.status), `unexpected status ${out.status}`);
}, SEARCH_TIMEOUT_MS);

test("A5: CLI end-to-end — real model invokes Free-search tool", { skip: process.env.SKIP_LLM === "1" && "SKIP_LLM=1" }, async (t) => {
  const out = await new Promise((resolve) => {
    const proc = spawn(
      "opencode",
      ["run", "使用 websearch 搜索 opencode 是什么，用一句话回答", "--model", "omlx/Ornith-1.5-35B-A3B-BigBang-MTP-mlx-4bit"],
      { cwd: "/tmp/fs-acceptance", stdio: ["ignore", "pipe", "pipe"] },
    );
    let buf = "";
    proc.stdout.on("data", (d) => { buf += d.toString(); });
    proc.stderr.on("data", (d) => { buf += d.toString(); });
    proc.on("close", () => resolve(buf));
    setTimeout(() => { proc.kill("SIGTERM"); resolve(buf); }, 110000);
  });
  const plain = out.replace(/\[[0-9;]*m/g, "");
  assert.ok(
    /web ?search/i.test(plain) && /free-search/i.test(plain),
    `expected the model to invoke Web Search via Free-search.\n--- output tail ---\n${plain.slice(-600)}`,
  );
  // the answer must contain actual information, not an error admission
  assert.ok(plain.length > 100, "output suspiciously short");
}, 120000);

test("A6: CLI — model can invoke free_search_test without contract errors", { skip: process.env.SKIP_LLM === "1" && "SKIP_LLM=1" }, async () => {
  // Regression test for the P3 bug: tool results must satisfy the host's
  // Tool.Result contract (output requires declared output schema). This class
  // of failure only surfaces through the real codemode execution path.
  const out = await new Promise((resolve) => {
    const proc = spawn(
      "opencode",
      ["run", "调用 free_search_test 工具（engine 参数传 bing），然后把结果原样复述给我", "--model", "omlx/Ornith-1.5-35B-A3B-BigBang-MTP-mlx-4bit"],
      { cwd: "/tmp/fs-acceptance", stdio: ["ignore", "pipe", "pipe"] },
    );
    let buf = "";
    proc.stdout.on("data", (d) => { buf += d.toString(); });
    proc.stderr.on("data", (d) => { buf += d.toString(); });
    proc.on("close", () => resolve(buf));
    setTimeout(() => { proc.kill("SIGTERM"); resolve(buf); }, 110000);
  });
  const plain = out.replace(/\u001b\[[0-9;]*m/g, "");
  assert.ok(
    !/declared output without an output schema/i.test(plain),
    `tool contract regression — the P3 bug is back.\n--- output tail ---\n${plain.slice(-500)}`,
  );
  assert.ok(/bing/i.test(plain), "expected the engine probe result mentioning bing");
}, 120000);

test("A7: CLI — model uses free_search with an explicit engine pin", { skip: process.env.SKIP_LLM === "1" && "SKIP_LLM=1" }, async () => {
  // The acceptance-driven feature: structured per-search engine control.
  // Small models follow tool schemas better than prompt instructions, so the
  // engine pin travels as a real parameter.
  const out = await new Promise((resolve) => {
    const proc = spawn(
      "opencode",
      ["run", "调用 free_search 工具，query 参数填 opencode，engine 参数填 bing。然后把工具返回内容的第一行原样告诉我", "--model", "omlx/Ornith-1.5-35B-A3B-BigBang-MTP-mlx-4bit"],
      { cwd: "/tmp/fs-acceptance", stdio: ["ignore", "pipe", "pipe"] },
    );
    let buf = "";
    proc.stdout.on("data", (d) => { buf += d.toString(); });
    proc.stderr.on("data", (d) => { buf += d.toString(); });
    proc.on("close", () => resolve(buf));
    setTimeout(() => { proc.kill("SIGTERM"); resolve(buf); }, 110000);
  });
  const plain = out.replace(/\u001b\[[0-9;]*m/g, "");
  assert.ok(/free_search/.test(plain), `expected the free_search tool to be invoked.\n--- tail ---\n${plain.slice(-600)}`);
  assert.ok(
    !/declared output without an output schema|No tool named "free_search"/i.test(plain),
    `tool contract or registration failure.\n--- tail ---\n${plain.slice(-600)}`,
  );
}, 120000);

// ── searchAll fan-out acceptance: real engines, real network ────────────────
// These call the core scheduler directly (searchAll is not reachable through
// the host websearch API — that path is fallback-only). Tool wiring is covered
// offline in freesearch.test.js. Network env is left untouched on purpose:
// engines should walk the same proxy/direct paths as the production service.
// NOTE: each fan-out burns one round of every anonymous engine's quota.

test("A8: fan-out real engines — english query", async () => {
  const { createScheduler, normalizeConfig } = await import("../packages/core/index.js");
  const cfg = normalizeConfig({ cacheTtlSeconds: 0 });
  const scheduler = createScheduler({ logger: { warn: () => {} } });
  const out = await scheduler.searchAll({ query: "awesome-opencode-market opencode plugin market", cfg });
  assert.ok(Array.isArray(out.results), "results array");
  assert.ok(out.results.length >= 3, `expected a decent supply for this topic, got ${out.results.length}`);
  const healthy = out.byEngine.filter((e) => e.ok);
  assert.ok(healthy.length >= 2, `expected >=2 healthy engines, got ${healthy.length}: ${JSON.stringify(out.byEngine.map((e) => [e.id, e.ok, e.error]).slice(0, 12))}`);
  // consensus structure present: every merged entry carries hits + engines
  for (const r of out.results.slice(0, 5)) {
    assert.ok(Array.isArray(r.engines) && r.engines.length >= 1, "engines attribution");
    assert.ok(r.hits >= 1);
    assert.ok(r.url.startsWith("http"));
  }
  // breakdown covers the whole chain with honest statuses
  assert.ok(out.byEngine.length >= 8, `breakdown should cover the chain, got ${out.byEngine.length}`);
}, SEARCH_TIMEOUT_MS);

test("A9: fan-out real engines — mixed chinese query", async () => {
  const { createScheduler, normalizeConfig } = await import("../packages/core/index.js");
  const cfg = normalizeConfig({ cacheTtlSeconds: 0 });
  const scheduler = createScheduler({ logger: { warn: () => {} } });
  const out = await scheduler.searchAll({ query: "opencode 插件 市场 awesome-opencode-market", cfg });
  assert.ok(Array.isArray(out.results) && out.results.length >= 1, `mixed query should return results, got ${out.results.length}`);
  const healthy = out.byEngine.filter((e) => e.ok);
  assert.ok(healthy.length >= 2, `expected >=2 healthy engines, got ${healthy.length}`);
}, SEARCH_TIMEOUT_MS);
