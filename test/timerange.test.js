// timeRange parameter construction: every engine that accepts {days} / {after}
// must translate it into the provider-native time filter. Mock server captures
// request bodies/URLs; tests assert the exact wire parameters.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const MCP = (innerText) => JSON.stringify({
  jsonrpc: "2.0", id: 1,
  result: { content: [{ type: "text", text: innerText }] },
});

let server;
let base;
let captured; // path -> { body, query }

function route(req, res) {
  const url = new URL(req.url, "http://x");
  const json = (obj, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const bodyText = Buffer.concat(chunks).toString();
    let body = null;
    try { body = JSON.parse(bodyText); } catch { /* not json */ }
    captured[url.pathname] = { body, query: Object.fromEntries(url.searchParams) };
    const path = url.pathname;
    if (path.startsWith("/bocha")) return json({ code: 200, data: { webPages: { value: [] } } });
    if (path.startsWith("/doubao")) return json({ Result: { WebResults: [] } });
    if (path.startsWith("/exa")) return json({ results: [] });
    if (path.startsWith("/keenable")) return json({ results: [] });
    if (path.startsWith("/parallel")) return json({ results: [] });
    if (path.startsWith("/tavily")) return json({ results: [] });
    if (path.startsWith("/zhipu")) return json({ search_result: [] });
    if (path.startsWith("/baidu")) return json({ references: [] });
    if (path.includes("/search")) return json({ results: [{ url: "https://example.com/sx1", title: "opencode searxng", content: "opencode" }] });
    if (path.startsWith("/firecrawl")) return json({ data: { web: [] } });
    if (path.startsWith("/zhihu")) return json(JSON.parse(MCP(JSON.stringify({ code: 0, data: { items: [] } }))));
    res.writeHead(404); res.end();
  });
}

before(async () => {
  server = http.createServer((req, res) => route(req, res));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  process.env.FS_BOCHA_URL = `${base}/bocha`;
  process.env.FS_DOUBAO_SEARCH_URL = `${base}/doubao`;
  process.env.FS_EXA_URL = `${base}/exa`;
  process.env.FS_KEENABLE_URL = `${base}/keenable`;
  process.env.FS_PARALLEL_URL = `${base}/parallel`;
  process.env.FS_TAVILY_URL = `${base}/tavily`;
  process.env.FS_ZHIPU_URL = `${base}/zhipu`;
  process.env.FS_BAIDU_CHAT_URL = `${base}/baidu`;
  process.env.FS_BAIDU_WEB_URL = `${base}/baiduweb`;
  process.env.FS_FIRECRAWL_URL = `${base}/firecrawl`;
  process.env.FS_ZHIHU_MCP_URL = `${base}/zhihu`;
  for (const v of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY"]) delete process.env[v];
});
after(() => server?.close());
beforeEach(() => { captured = {}; });

const DAYS = { days: 7 };
const AFTER = { after: "2026-01-15" };

test("bocha: days map to freshness buckets", async () => {
  const { searchBocha } = await import("../packages/core/lib/engines/bocha.js");
  await searchBocha("q", 5, "k", { days: 1 });
  assert.equal(captured["/bocha"].body.freshness, "oneDay");
  await searchBocha("q", 5, "k", DAYS);
  assert.equal(captured["/bocha"].body.freshness, "oneWeek");
  await searchBocha("q", 5, "k", { days: 30 });
  assert.equal(captured["/bocha"].body.freshness, "oneMonth");
  await searchBocha("q", 5, "k", { days: 365 });
  assert.equal(captured["/bocha"].body.freshness, "noLimit");
  await searchBocha("q", 5, "k", undefined);
  assert.equal(captured["/bocha"].body.freshness, undefined);
});

test("doubao: days map to OneDay/OneWeek+ and after to range string", async () => {
  const { searchDoubao } = await import("../packages/core/lib/engines/doubao.js");
  await searchDoubao("q", 5, "k", { days: 1 });
  assert.equal(captured["/doubao"].body.TimeRange, "OneDay");
  await searchDoubao("q", 5, "k", DAYS);
  assert.equal(captured["/doubao"].body.TimeRange, "OneWeek");
  await searchDoubao("q", 5, "k", AFTER);
  const range = captured["/doubao"].body.TimeRange;
  assert.match(range, /^2026-01-15\.\.\d{4}-\d{2}-\d{2}$/);
  await searchDoubao("q", 5, "k", undefined);
  assert.equal(captured["/doubao"].body.TimeRange, undefined);
});

test("exa: after passes through, days convert to ISO date", async () => {
  const { searchExa } = await import("../packages/core/lib/engines/exa.js");
  await searchExa("q", 5, "k", AFTER);
  assert.equal(captured["/exa"].body.startPublishedDate, "2026-01-15");
  await searchExa("q", 5, "k", DAYS);
  const date = captured["/exa"].body.startPublishedDate;
  assert.match(date, /^\d{4}-\d{2}-\d{2}/);
  const diffDays = (Date.now() - Date.parse(date)) / 86_400_000;
  assert.ok(diffDays > 5.5 && diffDays < 8.5, `expected ~7 days ago, got ${diffDays}`);
});

test("keenable REST: after passes through, days use relative format", async () => {
  const { searchKeenableREST, formatKeenableRelative } = await import("../packages/core/lib/engines/keenable.js");
  assert.equal(formatKeenableRelative(0.4), "12h");
  assert.equal(formatKeenableRelative(0.8), "19h");
  assert.equal(formatKeenableRelative(7), "7d");
  assert.equal(formatKeenableRelative(60), "2mo");
  assert.equal(formatKeenableRelative(800), "2y");
  await searchKeenableREST("q", 5, "k", AFTER);
  assert.equal(captured["/keenable"].body.published_after, "2026-01-15");
  await searchKeenableREST("q", 5, "k", DAYS);
  assert.equal(captured["/keenable"].body.published_after, "7d");
});

test("parallel: time filters nest under advanced_settings.source_policy", async () => {
  const { searchParallel } = await import("../packages/core/lib/engines/parallel.js");
  await searchParallel("q", 5, "k", AFTER);
  assert.equal(captured["/parallel"].body.advanced_settings.source_policy.after_date, "2026-01-15");
  await searchParallel("q", 5, "k", DAYS);
  const date = captured["/parallel"].body.advanced_settings.source_policy.after_date;
  assert.match(date, /^\d{4}-\d{2}-\d{2}$/);
  await searchParallel("q", 5, "k", undefined);
  assert.equal(captured["/parallel"].body.advanced_settings.source_policy, undefined);
});

test("tavily: days map via approximateTimeRange buckets", async () => {
  const { searchTavily } = await import("../packages/core/lib/engines/tavily.js");
  await searchTavily("q", 5, "k", { days: 1 });
  assert.equal(captured["/tavily"].body.time_range, "day");
  await searchTavily("q", 5, "k", DAYS);
  assert.equal(captured["/tavily"].body.time_range, "week");
  await searchTavily("q", 5, "k", { days: 60 });
  assert.equal(captured["/tavily"].body.time_range, "month");
  await searchTavily("q", 5, "k", { days: 300 });
  assert.equal(captured["/tavily"].body.time_range, "year");
});

test("zhipu: recency filter buckets incl. exported pure function", async () => {
  const { searchZhipu, zhipuRecency } = await import("../packages/core/lib/engines/zhipu.js");
  assert.equal(zhipuRecency(undefined), "noLimit");
  assert.equal(zhipuRecency({ days: 0 }), "noLimit");
  assert.equal(zhipuRecency({ days: 1 }), "oneDay");
  assert.equal(zhipuRecency({ days: 7 }), "oneWeek");
  await searchZhipu("q", 5, "k", DAYS);
  assert.equal(captured["/zhipu"].body.search_recency_filter, "oneWeek");
  await searchZhipu("q", 5, "k", undefined);
  assert.equal(captured["/zhipu"].body.search_recency_filter, undefined);
});

test("baidu: start/end window construction for both after and days", async () => {
  const { searchBaidu } = await import("../packages/core/lib/engines/baidu.js");
  await searchBaidu("q", 5, "k", AFTER);
  const serialized = JSON.stringify(captured["/baiduweb"].body);
  assert.ok(serialized.includes("2026-01-15"), `after date should appear in body: ${serialized}`);
  await searchBaidu("q", 5, "k", DAYS);
  const serialized2 = JSON.stringify(captured["/baiduweb"].body);
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  assert.ok(serialized2.includes(weekAgo), `days-ago date should appear in body: ${serialized2}`);
});

test("firecrawl: after uses cdr/cd_min, days use qdr buckets", async () => {
  const { searchFirecrawl } = await import("../packages/core/lib/engines/firecrawl.js");
  await searchFirecrawl("q", 5, "k", AFTER);
  assert.equal(captured["/firecrawl"].body.tbs, "cdr:1,cd_min:1/15/2026");
  await searchFirecrawl("q", 5, "k", { days: 1 });
  assert.equal(captured["/firecrawl"].body.tbs, "qdr:d");
  await searchFirecrawl("q", 5, "k", { days: 300 });
  assert.equal(captured["/firecrawl"].body.tbs, "qdr:y");
  await searchFirecrawl("q", 5, "k", undefined);
  assert.equal(captured["/firecrawl"].body.tbs, undefined);
});

test("zhihu: filter expression publish_time>=unix for both input forms", async () => {
  const { searchZhihuGlobal } = await import("../packages/core/lib/engines/zhihu_global.js");
  await searchZhihuGlobal("q", 5, "k", AFTER);
  const args = captured["/zhihu"].body.params.arguments;
  const expectedUnix = Math.floor(Date.parse("2026-01-15T00:00:00Z") / 1000);
  assert.equal(args.filter, `publish_time>=${expectedUnix}`);
  await searchZhihuGlobal("q", 5, "k", { days: 3 });
  const args2 = captured["/zhihu"].body.params.arguments;
  const unix = Number(args2.filter.replace("publish_time>=", ""));
  const diffDays = (Date.now() / 1000 - unix) / 86_400;
  assert.ok(diffDays > 2.5 && diffDays < 3.5, `expected ~3 days back, got ${diffDays}`);
  await searchZhihuGlobal("q", 5, "k", undefined);
  assert.equal(captured["/zhihu"].body.params.arguments.filter, undefined);
});

test("searxng: time_range becomes a URL query param", async () => {
  // engine appends /search to each instance URL, treats 0 results as failure,
  // and gates on query relevance — fixture must echo the query term.
  const { searchSearxng } = await import("../packages/core/lib/engines/searxng.js");
  await searchSearxng("opencode", 5, { searxngInstances: [`${base}/sx`], timeRange: DAYS });
  assert.equal(captured["/sx/search"].query.time_range, "week");
  await searchSearxng("opencode", 5, { searxngInstances: [`${base}/sx`] });
  assert.equal(captured["/sx/search"].query.time_range, undefined);
});
