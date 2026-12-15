// opencode-free-search — OpenCode v2 plugin adapter for free-search-core.
// Registers one umbrella websearch provider whose internals run a multi-engine,
// failure-aware fallback chain. Zero dependencies beyond free-search-core.
import { createScheduler, normalizeConfig, loadUserConfig, fetchPage } from "free-search-core";

const PROVIDER_ID = "free-search";

/** Map core sources to the host's Result schema; keep the fallback note visible. */
function toHostResults(result) {
  return result.sources.map((source, index) => ({
    url: source.url,
    ...(source.title ? { title: source.title } : {}),
    content: [
      ...(index === 0 && result.note ? [result.note, ""] : []),
      ...(source.snippet ? [source.snippet] : []),
    ].join("\n"),
    // host schema: `time` struct is required even when empty; `published` inside is optional
    time: source.publishedAt && Number.isFinite(Date.parse(source.publishedAt)) ? { published: Date.parse(source.publishedAt) } : {},
  }));
}

export const FreeSearchPlugin = {
  id: "opencode-free-search",
  async setup(ctx) {
    const options = ctx.options ?? {};
    // User control file ~/.free-search/config.json is the base layer;
    // explicit host plugin options win over it.
    const cfg = normalizeConfig({ ...loadUserConfig(), ...options });
    const scheduler = createScheduler({ logger: console });

    await ctx.websearch.transform((editor) => {
      editor.add({
        id: PROVIDER_ID,
        name: "Free Search (multi-engine)",
        async execute(input, { signal }) {
          try {
            const result = await scheduler.search({ query: input.query, cfg, signal });
            console.log(`free-search: "${input.query}" served by ${result.engine}${result.note ? " (after fallback)" : ""}`);
            return toHostResults(result);
          } catch (error) {
            console.warn("free-search execute error:", error?.message, "|", (error?.stack ?? "").split("\n").slice(0, 4).join(" <- "));
            throw error;
          }
        },
      });
      if (options.setDefault === true) editor.default.set(PROVIDER_ID);
    });

    // Diagnostics: live-probe engines so the agent (or the user) can see which
    // ones are healthy without leaving the session.
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "free_search_test",
        description:
          "Test free-search engines live and report per-engine status, latency and failure class. " +
          "Pass an engine id to test one, or omit to test all currently usable engines.",
        input: {
          type: "object",
          properties: {
            engine: { type: "string", description: "Engine id (e.g. bing, ddg, exa). Omit to test all usable engines." },
          },
        },
        async execute(args) {
          const single = typeof args?.engine === "string" && args.engine.trim() ? args.engine.trim() : null;
          const states = scheduler.status(cfg);
          const targets = single ? [{ id: single }] : states.filter((s) => s.usable);
          const lines = [];
          for (const target of targets) {
            const r = await scheduler.testEngine(target.id, cfg);
            lines.push(
              r.ok
                ? `- ${r.engine}: ok · ${r.count} result(s) · ${r.ms}ms`
                : `- ${r.engine}: ${r.skipped ? "skipped" : "failed"} · ${r.error}${r.class ? ` [${r.class}]` : ""}`,
            );
          }
          const summary = states
            .filter((s) => s.cooling || (!s.usable && s.keyless))
            .map((s) => `- ${s.id}: ${s.cooling ? "cooling down" : "not usable (disabled/missing config)"}`);
          // Result contract: `output` is only legal with a declared output schema;
          // plain text results belong in `content`.
          return {
            content: [`Engine test (query "opencode"):`, ...lines, ...(summary.length ? ["", "Inactive:", ...summary] : [])].join("\n"),
          };
        },
      });

      editor.add({
        name: "free_search",
        description:
          "Search the web through the free-search multi-engine chain. Optionally pin one engine " +
          "(engine ids: bing, ddg, anysearch, exa, keenable, tavily, firecrawl, parallel, you, tinyfish, searxng, " +
          "zhihu, baidu, doubao, aliyun, zhipu, bocha, metaso, or \"all\" to fan out to every engine at once). " +
          "Omit engine for the automatic fallback chain. " +
          "Prefer the built-in websearch tool for ordinary searches; use this when you need a specific engine " +
          "or want to know which engine served the results.",
        input: {
          type: "object",
          properties: {
            query: { type: "string", description: "Search query" },
            engine: { type: "string", description: "Pin one engine id. Omit for automatic fallback." },
            maxResults: { type: "number", description: "Max results, 1-30. Default 10." },
          },
          required: ["query"],
        },
        async execute(args) {
          const query = typeof args?.query === "string" ? args.query.trim() : "";
          if (!query) throw new Error("query is required");
          const engine = typeof args?.engine === "string" && args.engine.trim() ? args.engine.trim() : undefined;
          if (engine === "all") {
            const fanout = await scheduler.searchAll({
              query,
              maxResults: typeof args?.maxResults === "number" ? args.maxResults : undefined,
              cfg,
            });
            const lines = [
              `Consensus results: ${fanout.results.length} unique URLs from ${fanout.byEngine.filter((e) => e.ok).length} engine(s)`,
              "",
              ...fanout.results.slice(0, typeof args?.maxResults === "number" ? args.maxResults : 15).flatMap((r, i) => [
                `${i + 1}. ${r.title ?? r.url}${r.hits > 1 ? ` [${r.hits} engines: ${r.engines.join(", ")}]` : ` [${r.engines[0]}]`}`,
                `   ${r.url}`,
                ...(r.snippet ? [`   ${r.snippet}`] : []),
              ]),
              "",
              "Per-engine:",
              ...fanout.byEngine.map((e) =>
                e.ok
                  ? `- ${e.id}: ${e.count} results · ${e.ms}ms`
                  : `- ${e.id}: ${e.skipped ? "skipped" : "failed"}${e.class ? ` [${e.class}]` : ""} · ${e.error}${e.ms ? ` · ${e.ms}ms` : ""}`,
              ),
            ];
            if (fanout.results.length === 0) lines.splice(1, 0, "(no engine returned results)");
            return { content: lines.join("\n") };
          }
          const result = await scheduler.search({
            query,
            engine,
            maxResults: typeof args?.maxResults === "number" ? args.maxResults : undefined,
            cfg,
          });
          const lines = [
            `Engine: ${result.engine}${result.cached === "hit" ? " (cached)" : ""}`,
            ...(result.note ? [`Note: ${result.note}`] : []),
            "",
            ...result.sources.flatMap((s, i) => [
              `${i + 1}. ${s.title ?? s.url}`,
              `   ${s.url}`,
              ...(s.snippet ? [`   ${s.snippet}`] : []),
              ...(s.publishedAt ? [`   published: ${s.publishedAt}`] : []),
            ]),
          ];
          if (result.sources.length === 0) lines.push("(no results)");
          return { content: lines.join("\n") };
        },
      });

      editor.add({
        name: "free_fetch",
        description:
          "Fetch a web page and return its main content as clean markdown — read the actual page behind a search result. " +
          "Zero-config, no API key. Use after free_search when the snippet is not enough.",
        input: {
          type: "object",
          properties: {
            url: { type: "string", description: "http(s) URL to fetch" },
            maxChars: { type: "number", description: "Cap extracted content length, default 20000." },
          },
          required: ["url"],
        },
        async execute(args) {
          const url = typeof args?.url === "string" ? args.url.trim() : "";
          if (!url) throw new Error("url is required");
          const page = await fetchPage({ url, maxChars: typeof args?.maxChars === "number" ? args.maxChars : undefined });
          return { content: `Fetched: ${page.finalUrl} (${page.chars} chars${page.truncated ? ", truncated" : ""})\n\n${page.text}` };
        },
      });
    });

    ctx.event?.emit?.("plugin.toast", { message: `free-search: ${cfg.chain.length} engines in chain` }).catch?.(() => {});
  },
};

export default FreeSearchPlugin;
