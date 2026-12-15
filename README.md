# opencode-free-search

**Keyless multi-engine web search for [OpenCode](https://opencode.ai) — 25 free engines, no API keys, failure-aware fallback.**

Routes OpenCode's built-in websearch through a resilient multi-engine chain and gives your agent explicit search tools with engine pinning and cross-engine consensus fan-out. Thin adapter over [free-search-core](https://www.npmjs.com/package/free-search-core).

[![npm](https://img.shields.io/npm/v/opencode-free-search)](https://www.npmjs.com/package/opencode-free-search)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![core](https://img.shields.io/badge/core-free--search--core-blue)](https://www.npmjs.com/package/free-search-core)

## Why?

OpenCode's search deserves better than a single point of failure. Every free engine has bad days — bot-walls, quota exhaustion, regional blocks. This plugin chains 25 of them with per-failure-class cooldown memory: when Bing empties out or DuckDuckGo walls you, the chain moves on and *remembers* — no re-tuition every search.

## Install

```jsonc
// opencode.json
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

Bare `"plugins": ["opencode-free-search"]` also works — it just uses the default chain and leaves OpenCode's built-in provider selection alone.

## What you get

**1. A websearch provider** — OpenCode's native `websearch` is served by the fallback chain. Set `setDefault: true` to make it the default.

**2. `free_search` tool** — explicit search your agent can call:

| arg | effect |
|---|---|
| `query` (required) | passed verbatim — no rewriting, no operator injection |
| `engine` | pin one engine (`bing`, `exa`, ...) or `"all"` for parallel fan-out |
| `maxResults` | 1–30 |

Every result is annotated with the engine that actually served it — full observability, no guessing.

**3. `free_fetch` tool** — fetch any web page and get its main content as clean markdown. Zero-config companion to `free_search`: search finds the candidates, `free_fetch` reads the actual page. Useful when the snippet is not enough.

**4. `free_search_test` probe** — live health check: which engines work in *your* network right now, latency and failure class per engine.

## Fan-out mode

`engine: "all"` queries every healthy engine in parallel, dedupes by URL, ranks by **cross-engine consensus** — results several engines agree on float up. Per-engine breakdown included. Superb for high-stakes queries — but agreement is a prioritization signal, not proof: verify key claims by fetching the sources. Note it burns one round of every anonymous quota per call.

## Options

| key | default | effect |
|---|---|---|
| `setDefault` | false | make free-search the default websearch provider |
| `chain` | built-in order | engine fallback order |
| `disabledEngines` | [] | engines to never use |
| `keys` | {} | API keys for keyed engines (zhihu, baidu, bocha, zhipu, ...) |
| `lang` | en | language/region profile |
| `cacheTtlSeconds` | 900 | result cache |

## User configuration

The shared user control file `~/.free-search/config.json` is the base layer — `chain`, `disabledEngines`, `searxngUrl`, `keys`, `blockedDomains`, `maxResults`, default `timeRange` — loaded once at startup. Explicit plugin options above win over the file; invalid entries are dropped. `FS_CONFIG` env overrides the path.

## The free-search family

One engine layer, many ways to use it — pick yours:

- **[opencode-free-search](https://www.npmjs.com/package/opencode-free-search)** — this package, the OpenCode plugin.
- **[free-search](https://www.npmjs.com/package/free-search)** — the command-line tool (`free-search "anything"`) and `--mcp` mode for any MCP host. **Start here if unsure.**
- **[free-search-core](https://www.npmjs.com/package/free-search-core)** — the engine library everything is built on: 25 search engines, zero dependencies, zero API keys. For developers embedding search in their own tools.
- **[@free-search/mcp](https://www.npmjs.com/package/@free-search/mcp)** — the canonical MCP shell; every family host plugin wraps it.
- **[pi-free-search](https://github.com/terry2010/pi-free-search)** — the extension for the pi terminal coding agent.
- **[kilo-free-search](https://www.npmjs.com/package/kilo-free-search)** — the native plugin for the Kilo CLI.
- **[claude-free-search](https://github.com/terry2010/claude-free-search)** — the flagship plugin repo covering Claude Code and the Codex/Grok marketplaces; also the source format for the Cline, Copilot, Cursor, Junie and Vibe integrations.

All are free (MIT), need no accounts or API keys, and share the same engine core.

## Quality

Offline contract tests + live acceptance suite (A1–A9) booting a real OpenCode server against real engines — schema validation, chinese-language queries, hostile-query resilience, model-driven tool use. 100% line coverage on the adapter.

## License

MIT — derived from [dsh-free-search](https://www.npmjs.com/package/dsh-free-search) by dshtoo, original copyright retained.
