// free-search-core public API — host-agnostic multi-engine search with
// failure-aware fallback. Zero runtime dependencies.
import { createScheduler } from "./lib/scheduler.js";
import { normalizeConfig, ENGINE_META, ENGINE_IDS, DEFAULT_CHAIN } from "./lib/config.js";
import { classifyFailure, FAILURE_CLASSES } from "./lib/classify.js";

export { createScheduler, normalizeConfig, ENGINE_META, ENGINE_IDS, DEFAULT_CHAIN, classifyFailure, FAILURE_CLASSES };

/**
 * One-shot convenience: search with a fresh scheduler. Long-lived hosts should
 * prefer createScheduler() so cooldowns and cache persist across searches.
 */
export async function search({ query, engine, maxResults, timeRange, signal, config, env, logger }) {
  const cfg = normalizeConfig(config);
  const scheduler = createScheduler({ env, logger });
  return scheduler.search({ query, engine, maxResults, timeRange, cfg, signal });
}
