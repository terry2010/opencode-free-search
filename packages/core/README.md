# free-search-core

Host-agnostic, keyless multi-engine web search with failure-aware fallback. Zero runtime dependencies. Ported from [dsh-free-search](https://www.npmjs.com/package/dsh-free-search) (MIT).

## What it does

Queries free web search engines — no API keys required — through a resilient fallback chain. When an engine fails, gets rate-limited, or hits a bot-wall, the chain moves on and **remembers**: failure-aware cooldowns skip unhealthy engines for minutes to days depending on the failure class (quota exhaustion, regional blocks, bot-walls all get different treatment).

- **20+ engines**: bing, ddg, ddg-lite, anysearch, exa, keenable, firecrawl, parallel, tinyfish, you, tavily, searxng, bocha, zhipu, doubao, aliyun, metaso, zhihu (site/global), baidu
- **Fallback chain** with per-engine cooldown memory (persistent across restarts)
- **Fan-out mode** (`searchAll`): query all engines in parallel, merge by URL, rank by cross-engine consensus
- **Proxy-aware transport**: HTTP/HTTPS/SOCKS5, CONNECT tunnels, gzip/deflate/brotli
- **Time-range filtering** translated to each engine's native parameters
- **LRU result cache**
- Node >= 20, ESM, zero dependencies

## Quick start

```js
import { search } from "free-search-core";

const results = await search({ query: "opencode ai agent" });
for (const r of results.results) console.log(r.title, r.url);
```

## Long-lived hosts: keep one scheduler

```js
import { createScheduler, normalizeConfig } from "free-search-core";

const scheduler = createScheduler({ env: process.env });
const cfg = normalizeConfig({
  chain: ["bing", "ddg", "anysearch", "exa"],  // override engine order
  // disabledEngines: ["ddg"],
  // keys: { zhihu: "sk-..." },                // keyed engines join the chain when listed
  // lang: "zh", maxResults: 10,
});

// fallback search — first healthy engine wins
const out = await scheduler.search({ query: "量子计算 最新进展", cfg });

// fan-out — all engines in parallel, consensus-merged
const all = await scheduler.searchAll({ query: "awesome-opencode-market", cfg });
console.log(all.results);   // deduped, ranked by cross-engine hits
console.log(all.byEngine);  // per-engine status, timing, failure classes
```

## API

| export | purpose |
|---|---|
| `search({query, config, ...})` | one-shot fallback search (fresh scheduler) |
| `createScheduler({env, logger})` | scheduler with persistent cooldowns/cache |
| `scheduler.search(...)` | fallback-chain search |
| `scheduler.searchAll(...)` | parallel fan-out + consensus merge |
| `normalizeConfig(config)` | config normalization/defaults |
| `ENGINE_IDS`, `ENGINE_META`, `DEFAULT_CHAIN` | engine registry introspection |
| `classifyFailure(err)` | failure classification (quota/bot-wall/auth/...) |

## License

MIT — derived from dsh-free-search by dshtoo, original copyright retained.
