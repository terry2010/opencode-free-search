# opencode-free-search

Keyless multi-engine web search provider plugin for [OpenCode](https://opencode.ai) v2. 20+ free engines, no API keys required, failure-aware fallback chain. Built on [free-search-core](https://www.npmjs.com/package/free-search-core).

## Install

Add to your `opencode.json`:

```json
{
  "plugins": ["opencode-free-search"]
}
```

## What you get

**1. A websearch provider** — OpenCode's built-in web search is routed through the engine chain. Configure it with the object-form plugin entry:

```json
{
  "plugins": [
    {
      "package": "opencode-free-search",
      "options": {
        "setDefault": true,
        "chain": ["bing", "exa", "anysearch", "keenable", "parallel", "tinyfish", "tavily"],
        "disabledEngines": ["ddg", "ddg-lite"],
        "lang": "zh"
      }
    }
  ]
}
```

**2. A `free_search` tool** your agent can call explicitly:

- `query` (required) — the search text, passed through verbatim
- `engine` (optional) — pin one engine (`bing`, `exa`, ...) or `"all"` for parallel fan-out across every healthy engine with consensus-ranked merged results
- `maxResults` (optional) — 1–30

**3. A `free_search_test` health probe** — checks which engines are actually working in your network right now.

## How the fallback chain works

Engines are tried in chain order. The first one returning usable results wins. Failures are classified — quota exhaustion, bot-walls, auth failures, regional blocks — and each class gets its own cooldown duration. A bot-walled engine is skipped for hours, not retried every search. Cooldowns persist across restarts.

Fan-out mode (`engine: "all"`) is the opposite: every engine at once, in parallel, results deduplicated by URL and ranked by how many engines agree. Great for verification and high-stakes queries — but note it burns one round of every anonymous engine's quota per call.

## License

MIT — derived from dsh-free-search by dshtoo, original copyright retained.

### free_fetch

Since 0.2.0 the plugin also exposes `free_fetch` — fetch any web page and get its main content as clean markdown. Zero-config companion to `free_search`: search finds the candidates, `free_fetch` reads the actual page. Useful when the snippet is not enough.

