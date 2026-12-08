// Engine tests against a local mock server. Every FS_* endpoint override is set
// BEFORE the dynamic imports so module-load-time constants pick them up.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const BING_HTML = `<html><head><!--xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx--></head><body><ol id="b_results">
<li class="b_algo"><h2><a href="https://example.com/one">OpenCode AI agent</a></h2><p>opencode is an open source agent</p></li>
<li class="b_algo"><h2><a href="https://example.com/two">opencode docs</a></h2><p>docs for opencode</p></li>
</ol></body></html>`;

const DDG_HTML = `<html><head><!--xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx--></head><body>
<div class="result results_links"><div><div>
<a class="result__a" href="/l/?uddg=https%3A%2F%2Fexample.com%2Fopencode">opencode agent</a>
<a class="result__snippet" href="#">the opencode agent for terminal</a>
</div></div></div>
<div class="result results_links"><div><div>
<a class="result__a" href="//plain.example.com/x">second opencode result</a>
<a class="result__snippet" href="#">more opencode stuff</a>
</div></div></div>
</body></html>`;

const DDG_LITE_HTML = `<html><head><!--xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx--></head><body><table>
<tr><td><a class="result-link" href="/l/?uddg=https%3A%2F%2Fexample.com%2flite">opencode lite result</a></td></tr>
<tr><td class="result-snippet">opencode lite snippet text</td></tr>
</table></body></html>`;

const MCP_RESULT = (results) => JSON.stringify({
  jsonrpc: "2.0", id: 1,
  result: { content: [{ type: "text", text: JSON.stringify({ results }) }] },
});

let server;
let base;

function route(req, res) {
  const url = new URL(req.url, "http://x");
  const path = url.pathname;
  const json = (obj, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  const html = (s, code = 200) => { res.writeHead(code, { "content-type": "text/html" }); res.end(s); };
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    if (path.startsWith("/bing")) return html(BING_HTML);
    if (path.startsWith("/ddg-html")) return html(DDG_HTML);
    if (path.startsWith("/ddg-lite")) return html(DDG_LITE_HTML);
    if (path.startsWith("/anysearch")) {
      return json({ code: 0, data: { results: [
        { url: "https://example.com/as1", title: "anysearch opencode", snippet: "anysearch result about opencode" },
        { url: "https://example.com/as2", title: "second opencode", snippet: "more opencode" },
      ] } });
    }
    if (path.startsWith("/bocha")) {
      return json({ code: 200, data: { webPages: { value: [
        { url: "https://example.com/b1", name: "bocha opencode", snippet: "bocha result opencode", datePublished: "2026-01-01" },
      ] } } });
    }
    if (path.startsWith("/tinyfish")) {
      if (!req.headers["x-tinyfish-access-mode"] && !req.headers["x-api-key"]) return json({ error: "missing auth" }, 401);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(MCP_RESULT([
        { url: "https://example.com/tf1", title: "tinyfish opencode", snippet: "tf opencode" },
      ]));
    }
    if (path.startsWith("/exa-mcp")) {
      const exaText = "Title: exa opencode\nURL: https://example.com/exa1\nPublished: 2026-01-01\nHighlights:\nopencode highlight one\nopencode highlight two";
      return html("data: " + JSON.stringify({
        jsonrpc: "2.0", id: 1,
        result: { content: [{ type: "text", text: exaText }] },
      }) + "\n\n");
    }
    if (path.startsWith("/err402")) return json({ error: "payment required" }, 402);
    if (path.startsWith("/err500")) return json({ error: "boom" }, 500);
    if (path.startsWith("/empty")) return html("<html><body>nothing here</body></html>");
    res.writeHead(404); res.end("nope");
  });
}

before(async () => {
  server = http.createServer((req, res) => route(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.FS_BING_URL = `${base}/bing`;
  process.env.FS_DDG_HTML_URL = `${base}/ddg-html`;
  process.env.FS_DDG_LITE_URL = `${base}/ddg-lite`;
  process.env.FS_ANYSEARCH_URL = `${base}/anysearch`;
  process.env.FS_BOCHA_URL = `${base}/bocha`;
  process.env.FS_TINYFISH_MCP_URL = `${base}/tinyfish`;
  process.env.FS_EXA_MCP_URL = `${base}/exa-mcp`;
  delete process.env.HTTP_PROXY;
  delete process.env.HTTPS_PROXY;
  delete process.env.http_proxy;
  delete process.env.https_proxy;
  delete process.env.ALL_PROXY;
});
after(() => server?.close());

test("bing parses b_algo blocks", async () => {
  const { searchBing } = await import("../packages/core/lib/engines/bing.js");
  const r = await searchBing("opencode", 10, { lang: "en" });
  assert.equal(r.sources.length, 2);
  assert.equal(r.sources[0].url, "https://example.com/one");
  assert.ok(r.sources[0].title.includes("OpenCode"));
});

test("bing irrelevant results degrade to empty", async () => {
  const { searchBing } = await import("../packages/core/lib/engines/bing.js");
  const r = await searchBing("zzzqqqxyzzy-no-overlap", 10, { lang: "en" });
  assert.equal(r.sources.length, 0);
});

test("ddg html parses result links and unwraps uddg", async () => {
  const { searchDdgHtml } = await import("../packages/core/lib/engines/ddg.js");
  const r = await searchDdgHtml("opencode", 10, {});
  assert.equal(r.sources.length, 2);
  assert.equal(r.sources[0].url, "https://example.com/opencode");
  assert.equal(r.sources[1].url, "https://plain.example.com/x");
});

test("anysearch parses JSON results keyless", async () => {
  const { searchAnysearch } = await import("../packages/core/lib/engines/anysearch.js");
  const r = await searchAnysearch("opencode", 10);
  assert.equal(r.sources.length, 2);
  assert.ok(r.sources[0].title.includes("anysearch"));
});

test("bocha parses webPages value array", async () => {
  const { searchBocha } = await import("../packages/core/lib/engines/bocha.js");
  const r = await searchBocha("opencode", 10, "test-key", { days: 7 });
  assert.equal(r.sources.length, 1);
  assert.equal(r.sources[0].title, "bocha opencode");
  assert.equal(r.sources[0].publishedAt, "2026-01-01");
});

test("bocha without key throws auth-class error", async () => {
  const { searchBocha } = await import("../packages/core/lib/engines/bocha.js");
  await assert.rejects(searchBocha("q", 10, undefined), /BOCHA_API_KEY/);
});

test("tinyfish keyless mode hits MCP with access-mode header", async () => {
  const { searchTinyfish } = await import("../packages/core/lib/engines/tinyfish.js");
  const r = await searchTinyfish("opencode", 10, undefined);
  assert.equal(r.sources.length, 1);
  assert.equal(r.sources[0].url, "https://example.com/tf1");
});

test("exa anonymous MCP parses SSE envelope", async () => {
  const { searchExaMCP } = await import("../packages/core/lib/engines/exa.js");
  const r = await searchExaMCP("opencode", 10);
  assert.equal(r.sources.length, 1);
  assert.equal(r.sources[0].url, "https://example.com/exa1");
});

