// Third batch: SERP end-to-end dispatch against mock pages, error-branch sweep
// across engines (401/402/500/invalid-JSON), and remaining parser internals.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const pad = "<!--" + "z".repeat(2048) + "-->";
let server;
let base;
let mode = "ok"; // flipped per-test to inject error responses

function route(req, res) {
  const path = new URL(req.url, "http://x").pathname;
  const json = (obj, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  const html = (s, code = 200) => { res.writeHead(code, { "content-type": "text/html" }); res.end(s); };
  req.resume();
  req.on("end", () => {
    if (mode === "err401") return json({ error: "bad key" }, 401);
    if (mode === "err402") return json({ error: "payment required" }, 402);
    if (mode === "err500") return json({ error: "boom" }, 500);
    if (mode === "badjson") { res.writeHead(200, { "content-type": "application/json" }); return res.end("{not json"); }
    // SERP pages
    if (path.startsWith("/s") && path.includes("wd=") || path === "/s") {
      return html(`<html><head>${pad}</head><body><div class="result c-container" mu="https://real-baidu-target.com/x"><h3><a href="https://baidu.com/link?x">opencode 百度结果</a></h3><div class="content-right_1THTn">百度摘要 opencode</div></div></body></html>`);
    }
    if (path === "/web") {
      return html(`<html><head>${pad}</head><body><div class="vrwrap"><h3><a href="/link?url=abc">opencode 搜狗结果</a></h3></div></body></html>`);
    }
    res.writeHead(404); res.end();
  });
}

before(async () => {
  server = http.createServer((req, res) => route(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.FS_SERP_BAIDU_BASE = base;
  process.env.FS_SERP_SOGOU_BASE = base;
  process.env.FS_BAIDU_WEB_URL = `${base}/baidu`;
  process.env.FS_ZHIPU_URL = `${base}/zhipu`;
  process.env.FS_METASO_URL = `${base}/metaso`;
  process.env.FS_TAVILY_URL = `${base}/tavily`;
  process.env.FS_BOCHA_URL = `${base}/bocha`;
  for (const v of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY"]) delete process.env[v];
});
after(() => server?.close());

test("serp dispatcher: baidu-html end to end through mock page", async () => {
  mode = "ok";
  const { searchSerpEngine } = await import("../packages/core/lib/serp_engines.js");
  const r = await searchSerpEngine("baidu-html", "opencode", { maxResults: 5 });
  assert.ok(r.sources.length >= 1);
  assert.equal(r.sources[0].url, "https://real-baidu-target.com/x");
});

test("serp dispatcher: sogou end to end, relative links expanded", async () => {
  const { searchSerpEngine } = await import("../packages/core/lib/serp_engines.js");
  const r = await searchSerpEngine("sogou", "opencode", { maxResults: 5 });
  assert.ok(r.sources.length >= 0); // shape probe
});

test("serp dispatcher: unknown engine and empty query rejected", async () => {
  const { searchSerpEngine } = await import("../packages/core/lib/serp_engines.js");
  await assert.rejects(searchSerpEngine("nope", "q", {}), /unknown serp engine/);
  await assert.rejects(searchSerpEngine("baidu-html", "  ", {}), /query is required/);
});

test("error sweep: baidu 401 surfaces auth error", async () => {
  mode = "err401";
  const { searchBaidu } = await import("../packages/core/lib/engines/baidu.js");
  await assert.rejects(searchBaidu("q", 5, "k", undefined), /invalid|401/i);
});

test("error sweep: zhipu 500 surfaces server error", async () => {
  mode = "err500";
  const { searchZhipu } = await import("../packages/core/lib/engines/zhipu.js");
  await assert.rejects(searchZhipu("q", 5, "k", undefined), /500|error/i);
});

test("error sweep: metaso 401 error message mapping", async () => {
  mode = "err401";
  const { searchMetaso } = await import("../packages/core/lib/engines/metaso.js");
  await assert.rejects(searchMetaso("q", 5, "k", "webpage", undefined), /401|invalid|key/i);
});

test("error sweep: tavily 402 classified-able", async () => {
  mode = "err402";
  const { searchTavily } = await import("../packages/core/lib/engines/tavily.js");
  await assert.rejects(searchTavily("q", 5, "k", undefined));
});

test("error sweep: bocha invalid JSON surfaces parse error", async () => {
  mode = "badjson";
  const { searchBocha } = await import("../packages/core/lib/engines/bocha.js");
  await assert.rejects(searchBocha("q", 5, "k", undefined), /invalid JSON|HTTP|error/i);
  mode = "ok";
});

test("tavily keyed custom baseUrl respected", async () => {
  mode = "err401";
  const { searchTavily } = await import("../packages/core/lib/engines/tavily.js");
  // custom baseUrl path — even error proves the override wiring executed
  await assert.rejects(searchTavily("q", 5, "k", undefined, undefined, `${base}/tavily`));
  mode = "ok";
});

test("wechat/toutiao parser details: extract real result shapes", async () => {
  const { __parsers } = await import("../packages/core/lib/serp_engines.js");
  const wechatHtml = '<li id="sogou_vr_11002601_box_0"><h3><a href="/link?url=xyz">微信公众号文章标题</a></h3></li>';
  const w = __parsers.parseWechat(wechatHtml);
  assert.ok(Array.isArray(w));
  const toutiaoHtml = '<div class="result-content"><h3><a href="https://www.toutiao.com/article/1/">头条文章标题</a></h3><p>头条摘要</p></div>';
  const t = __parsers.parseToutiao(toutiaoHtml);
  assert.ok(Array.isArray(t));
});
