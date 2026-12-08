// Engine registry metadata and configuration normalization.
// Host-agnostic: pure data + pure functions, no host API imports.

import { SERP_FAMILY } from "./serp_engines.js";

/**
 * Engine registry. `env` names the environment variable for the API key (null =
 * never needs one). `keyless` engines can run without any key. `cn-keyed` engines
 * are the Chinese free-quota tier: skipped entirely until a key is configured.
 */
export const ENGINE_META = {
  bing: { env: null, keyless: true, label: "Bing" },
  ddg: { env: null, keyless: true, label: "DuckDuckGo HTML" },
  "ddg-lite": { env: null, keyless: true, label: "DuckDuckGo Lite" },
  anysearch: { env: "ANYSEARCH_API_KEY", keyless: true, label: "AnySearch" },
  exa: { env: "EXA_API_KEY", keyless: true, label: "Exa" },
  keenable: { env: "KEENABLE_API_KEY", keyless: true, label: "Keenable" },
  tavily: { env: "TAVILY_API_KEY", keyless: true, label: "Tavily" },
  firecrawl: { env: "FIRECRAWL_API_KEY", keyless: true, label: "Firecrawl" },
  parallel: { env: "PARALLEL_API_KEY", keyless: true, label: "Parallel" },
  you: { env: "YDC_API_KEY", keyless: true, label: "You.com", envAliases: ["YOUCOM_API_KEY"] },
  tinyfish: { env: "TINYFISH_API_KEY", keyless: true, label: "TinyFish" },
  searxng: { env: "SEARXNG_BEARER_TOKEN", keyless: true, label: "SearXNG", needsInstance: true },
  zhihu: { env: "ZHIHU_API_KEY", keyless: false, label: "知乎全网" },
  "zhihu-site": { env: "ZHIHU_API_KEY", keyless: false, label: "知乎站内" },
  baidu: { env: "BAIDU_API_KEY", keyless: false, label: "百度千帆" },
  doubao: { env: "DOUBAO_SEARCH_API_KEY", keyless: false, label: "豆包搜索", envAliases: ["DOUBAO_API_KEY", "ARK_API_KEY"] },
  aliyun: { env: "DASHSCOPE_API_KEY", keyless: false, label: "阿里云百炼" },
  zhipu: { env: "ZHIPU_API_KEY", keyless: false, label: "智谱" },
  bocha: { env: "BOCHA_API_KEY", keyless: false, label: "博查" },
  metaso: { env: "METASO_API_KEY", keyless: false, label: "秘塔" },
};

// SERP family engines register with the same metadata shape (keyless but opt-in).
for (const id of SERP_FAMILY) {
  if (!ENGINE_META[id]) ENGINE_META[id] = { env: null, keyless: true, label: id, serp: true };
}

export const ENGINE_IDS = Object.keys(ENGINE_META);

/** Default chain: stable free scrapers first, anonymous-quota engines after. */
export const DEFAULT_CHAIN = [
  "bing",
  "ddg",
  "anysearch",
  "exa",
  "keenable",
  "firecrawl",
  "parallel",
  "you",
  "tavily",
  "ddg-lite",
];

export const DEFAULTS = {
  preferred: "bing",
  chain: DEFAULT_CHAIN,
  disabledEngines: [],
  serp: false,
  lang: "zh",
  bingMarket: "",
  cacheTtlSeconds: 300,
  budgetMs: 30000,
  engineTimeoutMs: 9000,
  botWallCooldownMs: 60000,
  maxResults: 10,
  blockedDomains: [],
  searxngUrl: "",
  keylessFirst: true,
  fallbackOn: null, // null = all classes
  zhipuSearchEngine: "search_std",
  metasoScope: "webpage",
  tavilyBaseUrl: "",
};

const asArray = (value) => (Array.isArray(value) ? value.map((v) => String(v ?? "").trim()).filter(Boolean) : []);

/**
 * Normalize user config into the shape the scheduler consumes. Unknown engines
 * are dropped from chain/disabled lists; invalid numbers fall back to defaults.
 */
export function normalizeConfig(raw = {}) {
  const cfg = { ...DEFAULTS, ...(raw && typeof raw === "object" ? raw : {}) };
  cfg.preferred = typeof cfg.preferred === "string" && ENGINE_META[cfg.preferred] ? cfg.preferred : DEFAULTS.preferred;
  const chain = asArray(cfg.chain).filter((id) => ENGINE_META[id]);
  cfg.chain = chain.length > 0 ? [...new Set(chain)] : [...DEFAULT_CHAIN];
  cfg.disabledEngines = [...new Set(asArray(cfg.disabledEngines).filter((id) => ENGINE_META[id]))];
  cfg.blockedDomains = asArray(cfg.blockedDomains);
  cfg.serp = cfg.serp === true;
  cfg.keylessFirst = cfg.keylessFirst !== false;
  cfg.cacheTtlSeconds = clampNumber(cfg.cacheTtlSeconds, 0, 600, DEFAULTS.cacheTtlSeconds);
  cfg.budgetMs = clampNumber(cfg.budgetMs, 3000, 120000, DEFAULTS.budgetMs);
  cfg.engineTimeoutMs = clampNumber(cfg.engineTimeoutMs, 2000, 30000, DEFAULTS.engineTimeoutMs);
  cfg.botWallCooldownMs = clampNumber(cfg.botWallCooldownMs, 5000, 3600000, DEFAULTS.botWallCooldownMs);
  cfg.maxResults = clampNumber(cfg.maxResults, 1, 30, DEFAULTS.maxResults);
  cfg.lang = typeof cfg.lang === "string" && cfg.lang.trim() ? cfg.lang.trim().toLowerCase() : DEFAULTS.lang;
  cfg.searxngUrl = typeof cfg.searxngUrl === "string" ? cfg.searxngUrl.trim() : "";
  if (Array.isArray(cfg.fallbackOn)) {
    cfg.fallbackOn = [...new Set(cfg.fallbackOn.filter((c) => ["quota", "auth", "bot-wall", "transient", "invalid-response", "unknown"].includes(c)))];
  } else {
    cfg.fallbackOn = ["quota", "auth", "bot-wall", "transient", "invalid-response", "unknown"];
  }
  return cfg;
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

/**
 * Resolve the API key for an engine: first alias hit wins; multiple keys in one
 * variable (comma/semicolon/newline separated) are all returned for ring rotation.
 */
export function resolveEngineKeys(id, env = process.env) {
  const meta = ENGINE_META[id];
  if (!meta?.env) return [];
  const names = [meta.env, ...(meta.envAliases ?? [])];
  for (const name of names) {
    const raw = env[name];
    if (raw) {
      const keys = String(raw).split(/[\n,;]+/).map((k) => k.trim()).filter(Boolean);
      if (keys.length > 0) return keys;
    }
  }
  return [];
}

/** An engine is usable when it needs no key, or at least one key is configured. */
export function engineUsable(id, cfg, env = process.env) {
  const meta = ENGINE_META[id];
  if (!meta) return false;
  if (meta.serp && cfg.serp !== true) return false;
  if (meta.needsInstance && !cfg.searxngUrl) return false;
  if (meta.keyless) return true;
  return resolveEngineKeys(id, env).length > 0;
}
