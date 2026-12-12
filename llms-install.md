# Installing opencode-free-search

Keyless multi-engine web search for OpenCode — 25 free engines, no API keys, no accounts.

## Install

Add the plugin to `opencode.json` (project) or `~/.config/opencode/opencode.json` (global):

```jsonc
{
  "plugins": [
    {
      "package": "opencode-free-search",
      "options": {
        "setDefault": true,
        "chain": ["bing", "exa", "anysearch", "keenable", "parallel", "tinyfish", "tavily"]
      }
    }
  ]
}
```

- `"package": "opencode-free-search"` floats on the latest npm release. Pin with `"opencode-free-search@0.2.5"` if you need a frozen snapshot.
- `"plugins": ["opencode-free-search"]` (bare string) works with all defaults.
- Requires Node.js >= 20.

## Verify it works

Ask the agent to run the `free_search_test` tool — it probes every engine live and reports which ones work in your network, with latency and failure class. Or just search: `free_search` with a query returns results annotated with the engine that served them.

## Options reference

| key | default | effect |
|---|---|---|
| `setDefault` | false | serve OpenCode's native `websearch` through the chain |
| `chain` | built-in order | engine fallback order (engine ids: bing, ddg, anysearch, exa, keenable, tavily, firecrawl, parallel, you, tinyfish, searxng, zhihu, baidu, doubao, aliyun, zhipu, bocha, metaso) |
| `disabledEngines` | [] | engines to never use |
| `keys` | {} | API keys for keyed engines (zhihu, baidu, bocha, zhipu, ...) |
| `lang` | en | language/region profile |
| `cacheTtlSeconds` | 900 | result cache TTL |

## Not the right fit? Pick the right family member

- **Different host** → `@free-search/mcp` is the canonical MCP shell every family plugin wraps; `free-search`/`free-search-cli` cover the terminal; `kilo-free-search` and `pi-free-search` cover Kilo and pi.
- **Want `web_*`-prefixed tool names** → `@websearch/mcp`.
- **Embedding in your own app** → `free-search-core` is the engine library.

## Troubleshooting

- **All engines failing** → check proxy env vars (`HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY` are honored, lowercase too). Run `free_search_test` to see per-engine failure classes.
- **Want debug evidence** → set `{"debugLog": true}` in `~/.free-search/config.json`; JSONL logs land in the debug log directory.
- **OpenCode's built-in search unchanged** → you probably didn't set `setDefault: true`; the provider transform only becomes the default with that option.
