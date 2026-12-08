// Error-branch sweep #2: per-engine 401/402/429/500 handling and edge envelopes.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

let server;
let base;
let mode = "err401";

function route(req, res) {
  const json = (obj, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  req.resume();
  req.on("end", () => {
    if (mode === "err401") return json({ error: "bad key" }, 401);
    if (mode === "err402") return json({ error: "payment required" }, 402);
    if (mode === "err429") return json({ error: "rate limited" }, 429);
    if (mode === "err500") return json({ error: "boom" }, 500);
    if (mode === "badjson") { res.writeHead(200, { "content-type": "application/json" }); return res.end("{broken"); }
    if (mode === "err-envelope") return json({ ResponseMetadata: { Error: { Code: "1001", Message: "envelope error" } } });
    json({});
  });
}

before(async () => {
  server = http.createServer((req, res) => route(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.FS_YOUCOM_URL = `${base}/youcom`;
  process.env.FS_YOUCOM_FREE_URL = `${base}/youcom-free`;
  process.env.FS_FIRECRAWL_URL = `${base}/firecrawl`;
  process.env.FS_ALIYUN_MCP_URL = `${base}/aliyun`;
  process.env.FS_DOUBAO_SEARCH_URL = `${base}/doubao`;
  process.env.FS_ZHIHU_MCP_URL = `${base}/zhihu`;
  process.env.FS_ANYSEARCH_URL = `${base}/anysearch`;
  process.env.FS_EXA_URL = `${base}/exa`;
  process.env.FS_KEENABLE_URL = `${base}/keenable`;
  process.env.FS_TAVILY_URL = `${base}/tavily`;
  process.env.FS_PARALLEL_URL = `${base}/parallel`;
  process.env.FS_METASO_URL = `${base}/metaso`;
  for (const v of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY"]) delete process.env[v];
});
after(() => server?.close());

const cases = [
  ["youcom keyed 401", "err401", async () => (await import("../packages/core/lib/engines/you.js")).searchYoucom("q", 5, "k")],
  ["youcom keyed 402 quota", "err402", async () => (await import("../packages/core/lib/engines/you.js")).searchYoucom("q", 5, "k")],
  ["youcom free 429", "err429", async () => (await import("../packages/core/lib/engines/you.js")).searchYoucom("q", 5, undefined)],
  ["youcom keyed 429", "err429", async () => (await import("../packages/core/lib/engines/you.js")).searchYoucom("q", 5, "k")],
  ["firecrawl 401", "err401", async () => (await import("../packages/core/lib/engines/firecrawl.js")).searchFirecrawl("q", 5, "k", undefined)],
  ["firecrawl 500", "err500", async () => (await import("../packages/core/lib/engines/firecrawl.js")).searchFirecrawl("q", 5, "k", undefined)],
  ["aliyun 401", "err401", async () => (await import("../packages/core/lib/engines/aliyun.js")).searchAliyun("q", 5, "k", undefined)],
  ["aliyun 500", "err500", async () => (await import("../packages/core/lib/engines/aliyun.js")).searchAliyun("q", 5, "k", undefined)],
  ["aliyun badjson", "badjson", async () => (await import("../packages/core/lib/engines/aliyun.js")).searchAliyun("q", 5, "k", undefined)],
  ["doubao 401", "err401", async () => (await import("../packages/core/lib/engines/doubao.js")).searchDoubao("q", 5, "k", undefined)],
  ["doubao error envelope", "err-envelope", async () => (await import("../packages/core/lib/engines/doubao.js")).searchDoubao("q", 5, "k", undefined)],
  ["exa keyed 401", "err401", async () => (await import("../packages/core/lib/engines/exa.js")).searchExa("q", 5, "k", undefined)],
  ["keenable REST 401", "err401", async () => (await import("../packages/core/lib/engines/keenable.js")).searchKeenableREST("q", 5, "k", undefined)],
  ["tavily 401", "err401", async () => (await import("../packages/core/lib/engines/tavily.js")).searchTavily("q", 5, "k", undefined)],
  ["parallel REST 401", "err401", async () => (await import("../packages/core/lib/engines/parallel.js")).searchParallel("q", 5, "k", undefined)],
  ["metaso 500", "err500", async () => (await import("../packages/core/lib/engines/metaso.js")).searchMetaso("q", 5, "k", "webpage", undefined)],
];

for (const [name, m, run] of cases) {
  test(name, async () => {
    mode = m;
    await assert.rejects(run());
    mode = "err401";
  });
}

test("zhihu error envelope surfaces API error", async () => {
  // zhihu inner {code: !=0} — unit-level through zhihuToSources
  const { zhihuToSources } = await import("../packages/core/lib/engines/zhihu_shared.js");
  const fake = { content: [{ type: "text", text: JSON.stringify({ code: 100, message: "zhihu err" }) }] };
  assert.throws(() => zhihuToSources(fake, 5), /Zhihu API error/);
  const empty = zhihuToSources({ content: [] }, 5);
  assert.deepEqual(empty.sources, []);
  const badjson = { content: [{ type: "text", text: "{broken" }] };
  assert.throws(() => zhihuToSources(badjson, 5), /parse error/);
});
