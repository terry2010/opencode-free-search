// Core scheduler — host-agnostic port of dsh-free-search's searchOnce logic
// (MIT, Copyright (c) 2026 dsh-free-search contributors).
//
// One umbrella search() that routes across many engines with failure-aware
// fallback: quota/auth cool the engine for the session, bot-wall backs off
// briefly, transient retries once in place, invalid-response falls through
// without cooling. Missing keys and disabled engines are skips, not failures.

import { classifyFailure, FAILURE_CLASS_LABELS, pickKeyFromRing } from "./classify.js";
import { ENGINE_META, resolveEngineKeys, engineUsable } from "./config.js";
import { createCooldownStore, cooldownDelayFor, SESSION, SHORT_COOLDOWN_MS } from "./cooldown.js";
import { setActiveBlockedDomains, getActiveBlockedDomains, isDomainBlocked } from "./domain_filter.js";
import { setActiveAcceptLanguage, acceptLanguageFor, cleanSnippet, snippetCap, isFirecrawlKeylessBlocked } from "./engines/shared.js";
import { dedupeNearDuplicates } from "./dedupe.js";
import { sanitizeSearchResult, sanitizeError } from "./safe_text.js";
import { searchSerpEngine, isSerpEngine } from "./serp_engines.js";

import { searchBing } from "./engines/bing.js";
import { searchDdgHtml } from "./engines/ddg.js";
import { searchDdgLite } from "./engines/ddg-lite.js";
import { searchAnysearch } from "./engines/anysearch.js";
import { searchExa, searchExaMCP } from "./engines/exa.js";
import { searchKeenable } from "./engines/keenable.js";
import { searchTavily } from "./engines/tavily.js";
import { searchFirecrawl } from "./engines/firecrawl.js";
import { searchParallel, searchParallelMCP } from "./engines/parallel.js";
import { searchYoucom } from "./engines/you.js";
import { searchTinyfish } from "./engines/tinyfish.js";
import { searchSearxng } from "./engines/searxng.js";
import { searchZhihuGlobal } from "./engines/zhihu_global.js";
import { searchZhihuSite } from "./engines/zhihu_site.js";
import { searchBaidu } from "./engines/baidu.js";
import { searchDoubao } from "./engines/doubao.js";
import { searchAliyun } from "./engines/aliyun.js";
import { searchZhipu } from "./engines/zhipu.js";
import { searchBocha } from "./engines/bocha.js";
import { searchMetaso } from "./engines/metaso.js";

/** Missing key / not configured: a skip, never a failure. */
export class EngineSkip extends Error {
  constructor(message, preferredMessage = message) {
    super(message);
    this.preferredMessage = preferredMessage;
  }
}

const CACHE_MAX_ENTRIES = 50;
const KEYLESS_DUAL = new Set(["exa", "keenable", "tavily", "firecrawl", "parallel", "you", "anysearch", "tinyfish"]);
const KEYLESS_RETRY_CLASSES = new Set(["quota", "auth", "bot-wall", "transient"]);

function engineRunners(emit) {
  return {
    bing: ({ query, maxResults, cfg, signal }) => searchBing(query, maxResults, cfg, signal),
    ddg: ({ query, maxResults, cfg, timeRange, signal }) => searchDdgHtml(query, maxResults, { ...cfg, timeRange }, signal),
    "ddg-lite": ({ query, maxResults, cfg, timeRange, signal }) => searchDdgLite(query, maxResults, { ...cfg, timeRange }, signal),
    anysearch: ({ query, maxResults, key, signal }) => searchAnysearch(query, maxResults, signal, key),
    exa: ({ query, maxResults, key, timeRange, signal }) =>
      key ? searchExa(query, maxResults, key, timeRange, signal) : searchExaMCP(query, maxResults, signal),
    keenable: ({ query, maxResults, key, timeRange, signal }) => searchKeenable(query, maxResults, key, timeRange, signal),
    tavily: ({ query, maxResults, key, timeRange, cfg, signal }) =>
      searchTavily(query, maxResults, key, timeRange, signal, cfg.tavilyBaseUrl),
    firecrawl: ({ query, maxResults, key, timeRange, signal }) => {
      if (!key && isFirecrawlKeylessBlocked()) {
        throw new EngineSkip("Firecrawl keyless tier is blocked from this network", "firecrawl keyless blocked");
      }
      return searchFirecrawl(query, maxResults, key, timeRange, signal);
    },
    parallel: ({ query, maxResults, key, timeRange, signal }) =>
      key ? searchParallel(query, maxResults, key, timeRange, signal) : searchParallelMCP(query, maxResults, timeRange, signal),
    you: ({ query, maxResults, key, signal }) => searchYoucom(query, maxResults, key, signal),
    tinyfish: ({ query, maxResults, key, timeRange, signal }) => searchTinyfish(query, maxResults, key, timeRange, signal),
    searxng: ({ query, maxResults, cfg, timeRange, key, signal }) =>
      searchSearxng(query, maxResults, {
        ...cfg,
        timeRange,
        searxngBearerToken: key,
        ...(cfg.searxngUrl ? { searxngInstances: [cfg.searxngUrl.replace(/\/$/, "")] } : {}),
      }, signal),
    zhihu: keyed("ZHIHU_API_KEY", (q, m, k, t, s) => searchZhihuGlobal(q, m, k, t, s)),
    "zhihu-site": keyed("ZHIHU_API_KEY", (q, m, k, t, s) => searchZhihuSite(q, m, k, s)),
    baidu: keyed("BAIDU_API_KEY", (q, m, k, t, s) => searchBaidu(q, m, k, t, s)),
    doubao: keyed("DOUBAO_SEARCH_API_KEY", (q, m, k, t, s) => searchDoubao(q, m, k, t, s)),
    aliyun: keyed("DASHSCOPE_API_KEY", (q, m, k, t, s) => searchAliyun(q, m, k, t, s)),
    zhipu: keyed("ZHIPU_API_KEY", (q, m, k, t, s, cfg) => searchZhipu(q, m, k, t, s, cfg.zhipuSearchEngine)),
    bocha: keyed("BOCHA_API_KEY", (q, m, k, t, s) => searchBocha(q, m, k, t, s)),
    metaso: keyed("METASO_API_KEY", (q, m, k, t, s, cfg) => searchMetaso(q, m, k, cfg.metasoScope, t, s)),
  };

  // Keyed engines: throw EngineSkip when no key is configured so the chain
  // advances without treating it as a failure.
  function keyed(envName, run) {
    return ({ query, maxResults, key, timeRange, cfg, signal }) => {
      if (!key) throw new EngineSkip(`${envName} is not configured`);
      return run(query, maxResults, key, timeRange, signal, cfg);
    };
  }
}

function applyBlockedFilter(result) {
  const blocked = getActiveBlockedDomains();
  if (blocked.length === 0 || !Array.isArray(result?.sources)) return result;
  return { ...result, sources: result.sources.filter((s) => !isDomainBlocked(s.url, blocked)) };
}

function buildCacheKey(query, maxResults, preferred, chain, cfg) {
  return [query.trim().toLowerCase(), maxResults, preferred, chain.join(","), cfg.lang, cfg.blockedDomains.join(",")].join("|");
}

/**
 * Create a scheduler instance. One instance per process is typical; cooldowns
 * and cache live on the instance.
 *
 * @param {{storage?: {get,set,remove}, env?: object, logger?: object, now?: function}} deps
 */
export function createScheduler(deps = {}) {
  const env = deps.env ?? process.env;
  const logger = deps.logger ?? console;
  const cooldowns = createCooldownStore({ now: deps.now });
  const keyrings = new Map(); // engine id -> {keys, index}
  const cache = new Map();
  const runners = { ...engineRunners(), ...(deps.runners ?? {}) };

  function ringFor(id) {
    const keys = resolveEngineKeys(id, env);
    if (keys.length === 0) return null;
    let ring = keyrings.get(id);
    if (!ring || ring.keys.join("") !== keys.join("")) {
      ring = { keys, index: 0 };
      keyrings.set(id, ring);
    }
    return ring;
  }

  function keyFor(id) {
    const ring = ringFor(id);
    return ring ? pickKeyFromRing(ring, true) : undefined;
  }

  async function runEngine(id, args) {
    const runner = runners[id];
    if (runner === undefined && isSerpEngine(id)) {
      return searchSerpEngine(id, args.query, { maxResults: args.maxResults, timeRange: args.timeRange, signal: args.signal });
    }
    if (runner === undefined) throw new EngineSkip(`unknown engine "${id}"`);
    const key = keyFor(id);
    const meta = ENGINE_META[id];

    // keylessFirst: even with a key configured, burn the anonymous tier first;
    // if it fails with a recoverable class, retry once with the key.
    if (meta?.keyless && KEYLESS_DUAL.has(id) && key && args.cfg.keylessFirst) {
      try {
        return await runner({ ...args, key: undefined });
      } catch (error) {
        if (error instanceof EngineSkip) throw error;
        const failure = classifyFailure(error);
        if (!KEYLESS_RETRY_CLASSES.has(failure.class)) throw error;
        logger?.warn?.(`free-search: ${id} keyless tier failed [${failure.class}], retrying with the configured key`);
        return runner({ ...args, key });
      }
    }
    return runner({ ...args, key });
  }

  /**
   * Search with failure-aware fallback across the configured chain.
   * @param {{query: string, engine?: string, maxResults?: number, timeRange?: object, cfg: object, signal?: AbortSignal}} input
   */
  async function search(input) {
    const { cfg } = input;
    if (typeof input.query !== "string" || input.query.trim().length === 0) throw new Error("query is required");
    setActiveBlockedDomains(cfg.blockedDomains);
    setActiveAcceptLanguage(acceptLanguageFor(cfg));

    const disabled = new Set(cfg.disabledEngines);
    const preferred = input.engine && ENGINE_META[input.engine] ? input.engine : cfg.preferred;
    const maxResults = Math.min(Math.max(Number(input.maxResults) || cfg.maxResults, 1), 30);
    const timeRange = input.timeRange;

    const fallbackOn = new Set(cfg.fallbackOn);
    const cacheTtlMs = cfg.cacheTtlSeconds * 1000;
    const cacheEnabled = cacheTtlMs > 0;

    // Build the chain: preferred first, then the configured order.
    const ordered = [preferred, ...cfg.chain.filter((id) => id !== preferred)];
    let chain = [...new Set(ordered)].filter((id) => {
      if (disabled.has(id)) return false;
      return engineUsable(id, cfg, env) || id === preferred;
    });
    chain = chain.filter((id) => !cooldowns.isCooling(id));
    if (chain.length === 0) throw new Error("all search engines are unavailable (disabled, missing keys, or cooling down)");

    const cacheKey = cacheEnabled ? buildCacheKey(input.query, maxResults, preferred, chain, cfg) : null;
    if (cacheKey !== null) {
      const hit = cache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        cache.delete(cacheKey);
        cache.set(cacheKey, hit); // LRU touch
        return { ...applyBlockedFilter(hit.value), cached: "hit", attempts: [] };
      }
    }

    const deadline = Date.now() + cfg.budgetMs;
    const retried = new Set();
    const attempts = [];
    let lastError = null;
    let preferredFailure = null;
    let preferredFailureClass = null;

    for (let qi = 0; qi < chain.length; qi++) {
      const engine = chain[qi];
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`search timed out after ${cfg.budgetMs / 1000}s`);
      const timeout = Math.min(remaining, cfg.engineTimeoutMs);
      const effSignal = AbortSignal.any([
        ...(input.signal !== undefined ? [input.signal] : []),
        AbortSignal.timeout(timeout),
      ]);
      const startedAt = Date.now();
      try {
        // Hard wall-clock race: some vendored engines retry internally in ways that
        // outlive the abort signal, so the timeout must not depend on signal
        // propagation alone. The abandoned loser is dropped, not awaited.
        let timeoutTimer;
        let result = await Promise.race([
          runEngine(engine, { query: input.query.trim(), maxResults, timeRange, cfg, signal: effSignal }),
          new Promise((_, reject) => {
            timeoutTimer = setTimeout(() => reject(new Error(`engine "${engine}" timed out after ${timeout}ms`)), timeout);
          }),
        ]).finally(() => clearTimeout(timeoutTimer));
        if (!result || !Array.isArray(result.sources)) throw new Error(`engine "${engine}" returned an invalid result shape`);
        result = applyBlockedFilter(result);
        if (result.sources.length === 0) {
          lastError = new Error(`engine "${engine}" returned 0 results`);
          attempts.push({ engine, ok: false, class: "invalid-response", ms: Date.now() - startedAt });
          if (engine === preferred) {
            preferredFailure = "returned 0 results";
            preferredFailureClass = "invalid-response";
          }
          if (!fallbackOn.has("invalid-response")) throw lastError;
          logger?.warn?.(`free-search: ${engine} returned 0 results, trying next engine`);
          continue;
        }
        // Success path: dedupe, clean snippets, cache, annotate fallback note.
        cooldowns.clear(engine);
        const sources = dedupeNearDuplicates(result.sources).map((s) =>
          s.snippet ? { ...s, snippet: cleanSnippet(s.snippet, snippetCap(engine)) } : s,
        );
        let note = null;
        if (engine !== preferred) {
          const label = FAILURE_CLASS_LABELS[preferredFailureClass] ?? FAILURE_CLASS_LABELS.unknown;
          note = preferredFailure
            ? `Note: ${preferred} ${label} (${preferredFailure}), using ${engine}.`
            : `Note: ${preferred} unavailable or failed, using ${engine}.`;
        }
        const value = sanitizeSearchResult({ sources, truncated: result.truncated === true });
        const out = { ...value, engine, note, cached: "miss", attempts: [...attempts, { engine, ok: true, ms: Date.now() - startedAt }] };
        if (cacheKey !== null) {
          const ttl = engine !== preferred ? Math.max(cacheTtlMs / 5, 1000) : cacheTtlMs;
          cache.set(cacheKey, { value: { sources: value.sources, truncated: value.truncated, engine }, expiresAt: Date.now() + ttl });
          if (cache.size > CACHE_MAX_ENTRIES) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined) cache.delete(oldest);
          }
        }
        return out;
      } catch (error) {
        if (error instanceof EngineSkip) {
          attempts.push({ engine, ok: false, skipped: true, ms: Date.now() - startedAt });
          if (engine === preferred) preferredFailure = error.preferredMessage;
          logger?.warn?.(`free-search: engine "${engine}" skipped (${error.message}), trying next engine`);
          continue;
        }
        if (effSignal.aborted && input.signal?.aborted) throw sanitizeError(error);
        lastError = error;
        const failure = classifyFailure(error);
        attempts.push({ engine, ok: false, class: failure.class, ms: Date.now() - startedAt });
        if (engine === preferred) {
          preferredFailure = failure.message;
          preferredFailureClass = failure.class;
        }
        const delay = cooldownDelayFor(failure.class, failure.message) ?? (failure.rateLimited ? SHORT_COOLDOWN_MS : null);
        if (delay !== null) {
          const ms = failure.class === "bot-wall" ? Math.min(delay, cfg.botWallCooldownMs) : delay;
          cooldowns.set(engine, ms, { reason: failure.message, cls: failure.class });
        }
        if (failure.class === "transient" && !failure.rateLimited && !retried.has(engine)) {
          retried.add(engine);
          logger?.warn?.(`free-search: engine "${engine}" failed [transient], retrying once`);
          chain.splice(qi + 1, 0, engine);
          continue;
        }
        if (!fallbackOn.has(failure.class)) {
          throw new Error(`search stopped after "${engine}" failed: ${failure.message} — the failure class "${failure.class}" is not enabled in fallbackOn`);
        }
        logger?.warn?.(`free-search: engine "${engine}" failed [${failure.class}], trying next engine`);
      }
    }
    throw sanitizeError(lastError ?? new Error("all search engines failed"));
  }

  /** Live-probe one engine outside the chain: for the diagnostics tool. */
  async function testEngine(id, cfg) {
    const startedAt = Date.now();
    if (!ENGINE_META[id] && !isSerpEngine(id)) return { engine: id, ok: false, error: `unknown engine "${id}"` };
    if (!engineUsable(id, cfg, env)) return { engine: id, ok: false, skipped: true, error: "disabled, missing key, or not configured" };
    if (cooldowns.isCooling(id)) return { engine: id, ok: false, error: "cooling down" };
    try {
      const result = await runEngine(id, {
        query: "opencode",
        maxResults: 3,
        cfg,
        signal: AbortSignal.timeout(Math.min(cfg.engineTimeoutMs, 12000)),
      });
      return { engine: id, ok: (result?.sources?.length ?? 0) > 0, count: result?.sources?.length ?? 0, ms: Date.now() - startedAt };
    } catch (error) {
      const failure = classifyFailure(error);
      return { engine: id, ok: false, error: failure.message, class: failure.class, ms: Date.now() - startedAt };
    }
  }

  /**
   * Fan-out: run one query against every usable chain engine in parallel and
   * merge by consensus — URLs seen by more engines rank higher. Failure of any
   * single engine is isolated and reported, never fatal to the others.
   *
   * Costs the anonymous quota of every keyless engine at once, so this is a
   * diagnostic/comparison tool, not the default search path.
   */
  async function searchAll(input) {
    const { cfg } = input;
    if (typeof input.query !== "string" || input.query.trim().length === 0) throw new Error("query is required");
    setActiveBlockedDomains(cfg.blockedDomains);
    setActiveAcceptLanguage(acceptLanguageFor(cfg));

    const disabled = new Set(cfg.disabledEngines);
    const maxResults = Math.min(Math.max(Number(input.maxResults) || cfg.maxResults, 1), 30);
    const timeRange = input.timeRange;
    const chain = [...new Set(cfg.chain)].filter((id) => !disabled.has(id));
    if (chain.length === 0) throw new Error("all search engines are unavailable (disabled or missing keys)");

    const usable = chain.filter((id) => engineUsable(id, cfg, env) && !cooldowns.isCooling(id));
    const byEngine = chain
      .filter((id) => !usable.includes(id))
      .map((id) => ({
        id,
        ok: false,
        skipped: true,
        error: cooldowns.isCooling(id) ? "cooling down" : "not usable (disabled/missing key)",
      }));
    if (usable.length === 0) throw new Error("all search engines are unavailable (disabled, missing keys, or cooling down)");

    const perEngineTimeout = cfg.engineTimeoutMs;
    const budgetCap = Math.max(cfg.budgetMs, perEngineTimeout + 1000);

    const settled = await Promise.race([
      Promise.allSettled(
        usable.map(async (engine) => {
          const startedAt = Date.now();
          const effSignal = AbortSignal.any([
            ...(input.signal !== undefined ? [input.signal] : []),
            AbortSignal.timeout(perEngineTimeout),
          ]);
          let timeoutTimer;
          try {
            const result = await Promise.race([
              runEngine(engine, { query: input.query.trim(), maxResults, timeRange, cfg, signal: effSignal }),
              new Promise((_, reject) => {
                timeoutTimer = setTimeout(() => reject(new Error(`engine "${engine}" timed out after ${perEngineTimeout}ms`)), perEngineTimeout);
              }),
            ]).finally(() => clearTimeout(timeoutTimer));
            const sources = Array.isArray(result?.sources) ? applyBlockedFilter(result).sources : [];
            if (sources.length === 0) {
              return { id: engine, ok: false, error: "returned 0 results", class: "invalid-response", ms: Date.now() - startedAt, sources: [] };
            }
            cooldowns.clear(engine);
            return { id: engine, ok: true, count: sources.length, ms: Date.now() - startedAt, sources };
          } catch (error) {
            if (error instanceof EngineSkip) {
              return { id: engine, ok: false, skipped: true, error: error.message, ms: Date.now() - startedAt, sources: [] };
            }
            const failure = classifyFailure(error);
            const delay = cooldownDelayFor(failure.class, failure.message) ?? (failure.rateLimited ? SHORT_COOLDOWN_MS : null);
            if (delay !== null) {
              cooldowns.set(engine, failure.class === "bot-wall" ? Math.min(delay, cfg.botWallCooldownMs) : delay, { reason: failure.message, cls: failure.class });
            }
            return { id: engine, ok: false, error: failure.message, class: failure.class, ms: Date.now() - startedAt, sources: [] };
          }
        }),
      ),
      new Promise((resolve) => setTimeout(() => resolve("budget"), budgetCap)),
    ]);
    if (settled === "budget") throw new Error(`fan-out search timed out after ${Math.round(budgetCap / 1000)}s`);

    for (const outcome of settled) {
      byEngine.push(outcome.status === "fulfilled" ? outcome.value : { id: "unknown", ok: false, error: String(outcome.reason), sources: [] });
    }

    // consensus merge: normalize URL → count engine hits → hits desc, best position asc
    const normalize = (rawUrl) => String(rawUrl ?? "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/+$/, "");
    const merged = new Map();
    for (const entry of byEngine) {
      if (!entry.ok) continue;
      entry.sources.forEach((source, position) => {
        const key = normalize(source.url);
        if (!key) return;
        const existing = merged.get(key);
        if (existing) {
          existing.engines.push(entry.id);
          existing.hits += 1;
          existing.bestPosition = Math.min(existing.bestPosition, position);
        } else {
          merged.set(key, {
            url: source.url,
            ...(source.title ? { title: source.title } : {}),
            ...(source.snippet ? { snippet: cleanSnippet(source.snippet, 300) } : {}),
            ...(source.publishedAt ? { publishedAt: source.publishedAt } : {}),
            engines: [entry.id],
            hits: 1,
            bestPosition: position,
          });
        }
      });
    }
    const results = [...merged.values()].sort((a, b) => b.hits - a.hits || a.bestPosition - b.bestPosition);
    return { results, byEngine, query: input.query.trim() };
  }

  return {
    search,
    searchAll,
    testEngine,
    cooldowns,
    /** Snapshot of engine states for diagnostics. */
    status(cfg) {
      return Object.keys(ENGINE_META).map((id) => ({
        id,
        keyless: ENGINE_META[id].keyless === true,
        keyed: resolveEngineKeys(id, env).length > 0,
        usable: engineUsable(id, cfg, env),
        cooling: cooldowns.isCooling(id),
        serp: ENGINE_META[id].serp === true,
      }));
    },
  };
}

export { SESSION };
