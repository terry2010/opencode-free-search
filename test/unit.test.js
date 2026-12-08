import { test } from "node:test";
import assert from "node:assert/strict";

const CORE = "../packages/core/index.js";
const core = await import(CORE);
const { classifyFailure } = core;
const { pickKeyFromRing } = await import("../packages/core/lib/classify.js");
const { normalizeConfig, resolveEngineKeys, engineUsable, ENGINE_META, DEFAULT_CHAIN } = await import("../packages/core/lib/config.js");
const { createCooldownStore, cooldownDelayFor, parseResetDelay, keyFingerprint, SESSION, SHORT_COOLDOWN_MS } = await import("../packages/core/lib/cooldown.js");
const { normalizeDomainList, setActiveBlockedDomains, isDomainBlocked, getActiveBlockedDomains } = await import("../packages/core/lib/domain_filter.js");
const { stripLoneSurrogates, truncateText, sanitizeSource, sanitizeSearchResult, sanitizeError } = await import("../packages/core/lib/safe_text.js");
const { stripTrackingParams } = await import("../packages/core/lib/url_norm.js");
const { minHash, similarity, dedupeNearDuplicates } = await import("../packages/core/lib/dedupe.js");
const { parseMcpResponseText } = await import("../packages/core/lib/mcp_adapter.js");
const { cleanSnippet, decodeEntities, stripTags, parseTimeRange, approximateTimeRange, queryOverlapTokens, looksRelevant, extractDdgUrl, splitApiKeys, acceptLanguageFor, snippetCap, uniqueSources, isoDaysAgo } = await import("../packages/core/lib/engines/shared.js");
const { parseZhipuResponse, zhipuRecency, normalizeMetasoScope } = await import("../packages/core/lib/engines/zhipu.js").then(m => ({ parseZhipuResponse: m.parseZhipuResponse, zhipuRecency: m.zhipuRecency, ...( {} ) })).catch(() => ({}));

test("classifyFailure: quota/auth/bot-wall/transient/invalid/unknown", () => {
  assert.equal(classifyFailure(new Error("HTTP 402 payment required")).class, "quota");
  assert.equal(classifyFailure(new Error("quota exceeded for today")).class, "quota");
  assert.equal(classifyFailure(new Error("NO_MORE_CREDITS")).class, "quota");
  assert.equal(classifyFailure(new Error("insufficient balance")).class, "quota");
  assert.equal(classifyFailure(new Error("HTTP 401 unauthorized")).class, "auth");
  assert.equal(classifyFailure(new Error("invalid api key")).class, "auth");
  assert.equal(classifyFailure(new Error("TAVILY_API_KEY is not configured")).class, "auth");
  assert.equal(classifyFailure(new Error("anti-bot captcha unusual traffic")).class, "bot-wall");
  assert.equal(classifyFailure(new Error("DuckDuckGo is rate-limited right now (anti-bot challenge, usually temporary)")).class, "bot-wall");
  const t429 = classifyFailure(new Error("HTTP 429 too many requests"));
  assert.equal(t429.class, "transient");
  assert.equal(t429.rateLimited, true);
  assert.equal(classifyFailure(new Error("request timed out")).class, "transient");
  assert.equal(classifyFailure(new Error("ECONNREFUSED")).class, "transient");
  assert.equal(classifyFailure(new Error("invalid JSON in response")).class, "invalid-response");
  assert.equal(classifyFailure(new Error("something completely different")).class, "unknown");
  assert.equal(classifyFailure("string error").class, "unknown");
});

test("pickKeyFromRing: rotation, peek, skip", () => {
  const ring = { keys: ["a", "b", "c"], index: 0 };
  assert.equal(pickKeyFromRing(ring, true), "a");
  assert.equal(ring.index, 0); // peek doesn't consume
  assert.equal(pickKeyFromRing(ring), "a");
  assert.equal(ring.index, 1);
  assert.equal(pickKeyFromRing(ring), "b");
  assert.equal(pickKeyFromRing(ring, false, (k) => k === "c"), "a");
  assert.equal(pickKeyFromRing({ keys: [], index: 0 }), "");
  assert.equal(pickKeyFromRing(null), "");
  const single = { keys: ["x"], index: 0 };
  pickKeyFromRing(single);
  assert.equal(single.index, 0); // single key doesn't advance
});

test("normalizeConfig: defaults, filtering, clamps", () => {
  const cfg = normalizeConfig({});
  assert.equal(cfg.preferred, "bing");
  assert.deepEqual(cfg.chain, DEFAULT_CHAIN);
  assert.equal(cfg.maxResults, 10);
  assert.equal(cfg.serp, false);
  const custom = normalizeConfig({
    preferred: "exa", chain: ["exa", "bogus-engine", "bing"], disabledEngines: ["you", "nope"],
    maxResults: 999, cacheTtlSeconds: -5, serp: true, fallbackOn: ["quota", "junk"],
  });
  assert.equal(custom.preferred, "exa");
  assert.deepEqual(custom.chain, ["exa", "bing"]);
  assert.deepEqual(custom.disabledEngines, ["you"]);
  assert.equal(custom.maxResults, 30);
  assert.equal(custom.cacheTtlSeconds, 0);
  assert.equal(custom.serp, true);
  assert.deepEqual(custom.fallbackOn, ["quota"]);
  assert.equal(normalizeConfig({ preferred: "nonexistent" }).preferred, "bing");
  assert.equal(normalizeConfig(null).preferred, "bing");
});

test("resolveEngineKeys + engineUsable", () => {
  assert.deepEqual(resolveEngineKeys("exa", { EXA_API_KEY: "k1, k2" }), ["k1", "k2"]);
  assert.deepEqual(resolveEngineKeys("you", { YOUCOM_API_KEY: "legacy" }), ["legacy"]); // alias
  assert.deepEqual(resolveEngineKeys("bing", {}), []); // no env for bing
  assert.deepEqual(resolveEngineKeys("zhihu", {}), []);
  const cfg = normalizeConfig({});
  assert.equal(engineUsable("bing", cfg, {}), true);
  assert.equal(engineUsable("zhihu", cfg, {}), false); // keyed, no key
  assert.equal(engineUsable("zhihu", cfg, { ZHIHU_API_KEY: "x" }), true);
  assert.equal(engineUsable("searxng", cfg, {}), false); // needs instance
  assert.equal(engineUsable("searxng", normalizeConfig({ searxngUrl: "http://localhost:8888" }), {}), true);
  assert.equal(engineUsable("baidu-html", cfg, {}), false); // serp opt-in off
  assert.equal(engineUsable("baidu-html", normalizeConfig({ serp: true }), {}), true);
  assert.equal(engineUsable("bogus", cfg, {}), false);
});

test("cooldown store: set/isCooling/clear/snapshot", () => {
  let now = 1000000;
  const store = createCooldownStore({ now: () => now });
  assert.equal(store.isCooling("bing"), false);
  store.set("bing", 60000, { reason: "test", cls: "bot-wall" });
  assert.equal(store.isCooling("bing"), true);
  now += 30000;
  assert.equal(store.isCooling("bing"), true);
  now += 31000;
  assert.equal(store.isCooling("bing"), false);
  store.set("ddg", SESSION, {});
  assert.equal(store.isCooling("ddg"), true);
  assert.equal(store.isSession("ddg"), true);
  store.clear("ddg");
  assert.equal(store.isCooling("ddg"), false);
  assert.equal(typeof cooldownDelayFor("quota", ""), "number");
  assert.equal(cooldownDelayFor("invalid-response", ""), null);
  assert.equal(typeof keyFingerprint("somekey"), "string");
  const reset = parseResetDelay("try again after 3600 seconds");
  assert.equal(typeof reset === "number" || reset === null, true);
});

test("domain_filter: normalize/match/block", () => {
  assert.deepEqual(normalizeDomainList(["https://www.CSDN.net/blog/x", "csdn.net", " bad domain!! ", "example.com."]), ["csdn.net", "example.com"]);
  setActiveBlockedDomains(["csdn.net"]);
  assert.equal(isDomainBlocked("https://blog.csdn.net/article", getActiveBlockedDomains()), true);
  assert.equal(isDomainBlocked("https://notcsdn.net/x", getActiveBlockedDomains()), false);
  assert.equal(isDomainBlocked("https://csdn.net./x", getActiveBlockedDomains()), true);
  setActiveBlockedDomains([]);
  assert.deepEqual(getActiveBlockedDomains(), []);
});

test("safe_text: surrogates/truncate/sanitize", () => {
  assert.equal(stripLoneSurrogates("a\uD800b").includes("\uD800"), false); // lone surrogate removed or replaced
  assert.equal(truncateText("abcdef", 3), "abc");
  assert.equal(truncateText("ab\uD83D\uDE00cd", 3), "ab\uD83D\uDE00"); // never cuts a pair
  const s = sanitizeSource({ url: "http://x", title: "t\uD800", snippet: "ok" });
  assert.equal(s.title.includes("\uD800"), false);
  const r = sanitizeSearchResult({ sources: [{ url: "http://x" }], truncated: true });
  assert.equal(r.truncated, true);
  assert.ok(sanitizeError(new Error("x")) instanceof Error);
});

test("url_norm: strip tracking params", () => {
  assert.equal(stripTrackingParams("https://x.com/a?utm_source=fb&id=1"), "https://x.com/a?id=1");
  assert.equal(stripTrackingParams("https://x.com/a"), "https://x.com/a");
});

test("dedupe: minhash/similarity/near-duplicates", () => {
  const a = minHash("the quick brown fox");
  const b = minHash("the quick brown fox");
  assert.equal(similarity(a, b), 1);
  const sources = [
    { url: "http://1", title: "hello world foo", snippet: "a" },
    { url: "http://2", title: "hello world foo", snippet: "a" },
    { url: "http://3", title: "completely different content here", snippet: "z" },
  ];
  const out = dedupeNearDuplicates(sources);
  assert.equal(out.length, 2);
});

test("mcp_adapter: parseMcpResponseText json + sse", () => {
  assert.deepEqual(parseMcpResponseText('{"jsonrpc":"2.0","id":1,"result":{"x":1}}'), { jsonrpc: "2.0", id: 1, result: { x: 1 } });
  const sse = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"y":2}}\n\n';
  assert.equal(parseMcpResponseText(sse).result.y, 2);
  assert.equal(parseMcpResponseText("not json at all"), null);
  assert.equal(parseMcpResponseText(""), null);
});

test("shared helpers: entities/tags/snippets/time", () => {
  assert.equal(decodeEntities("&amp;&lt;&gt;&quot;&#39;&nbsp;"), "&<>\"' ");
  assert.equal(stripTags("<b>bold</b> text"), "bold text");
  assert.ok(!cleanSnippet("sign up to continue reading this story about cats").startsWith("sign up")); // boilerplate noise stripped
  assert.ok(!cleanSnippet("x".repeat(400), 300).length || cleanSnippet("x".repeat(400), 300).length <= 300);
  assert.deepEqual(parseTimeRange("week"), { days: 7 });
  assert.deepEqual(parseTimeRange("3d"), { days: 3 });
  assert.deepEqual(parseTimeRange("2026-01-01"), { after: "2026-01-01" });
  assert.deepEqual(parseTimeRange({ days: 5 }), { days: 5 });
  assert.equal(parseTimeRange("garbage"), undefined);
  assert.equal(parseTimeRange(null), undefined);
  assert.equal(approximateTimeRange(1), "day");
  assert.equal(approximateTimeRange(10), "week");
  assert.equal(approximateTimeRange(60), "month");
  assert.equal(approximateTimeRange(300), "year");
  assert.ok(queryOverlapTokens("搜索 test").length > 0);
  assert.equal(extractDdgUrl("/l/?uddg=https%3A%2F%2Fexample.com%2F"), "https://example.com/");
  assert.equal(extractDdgUrl("//x.com/a"), "https://x.com/a");
  assert.equal(extractDdgUrl(null), null);
  assert.deepEqual(splitApiKeys("a,b;c\nd"), ["a", "b", "c", "d"]);
  assert.ok(acceptLanguageFor({ lang: "zh" }).includes("zh"));
  assert.equal(snippetCap("doubao"), 2000);
  assert.equal(snippetCap("bing"), 300);
  assert.ok(isoDaysAgo(1).includes("T"));
  assert.equal(looksRelevant("opencode", [{ title: "opencode ai agent", snippet: "opencode", url: "http://x" }]), true);
  assert.equal(looksRelevant("zzzzqqqq", [{ title: "completely unrelated", snippet: "nothing", url: "http://x" }]), false);
});

test("uniqueSources: dedupe + limit + blocklist", () => {
  setActiveBlockedDomains([]);
  const out = uniqueSources([{ url: "http://a" }, { url: "http://a" }, { url: "http://b" }, { url: "http://c" }], 2);
  assert.equal(out.length, 2);
  assert.equal(out[0].url, "http://a");
});
