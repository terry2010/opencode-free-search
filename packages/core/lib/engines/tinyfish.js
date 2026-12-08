// TinyFish——免 key 模式参照 OpenCode 官方实现（packages/core/src/plugin/websearch/tinyfish.ts，
// MIT）：无凭据时发 `X-TinyFish-Access-Mode: keyless` 头；有 key 时先 initialize 拿
// Mcp-Session-Id 再 tools/call。端点为 streamable-http MCP。
import { uniqueSources } from "./shared.js";
import { parseMcpResponseText } from "../mcp_adapter.js";
import { proxyFetch } from "../proxy_fetch.js";

export const TINYFISH_MCP_URL = process.env.FS_TINYFISH_MCP_URL || "https://agent.tinyfish.ai/mcp";

async function mcpPost(url, headers, payload, signal) {
  let response;
  try {
    response = await proxyFetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (error) {
    throw new Error(`connection error: ${error?.message ?? String(error)}`);
  }
  const text = await response.text();
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error(`TinyFish API key is invalid (HTTP ${response.status})`);
    }
    if (response.status === 429) throw new Error(`TinyFish rate limit (HTTP 429)`);
    throw new Error(`HTTP ${response.status} from TinyFish: ${text.slice(0, 160)}`);
  }
  return { text, sessionId: response.headers.get("mcp-session-id") };
}

export async function searchTinyfish(query, maxResults, apiKey, _timeRange, signal) {
  const keyed = Boolean(apiKey);
  const headers = keyed ? { "x-api-key": apiKey } : { "x-tinyfish-access-mode": "keyless" };

  let sessionHeaders = {};
  if (keyed) {
    // Keyed calls are rejected without the Mcp-Session-Id returned by initialize;
    // keyless ones are not (verified against OpenCode's own implementation).
    const init = await mcpPost(
      TINYFISH_MCP_URL,
      headers,
      {
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "free-search-core", version: "0.1.0" },
        },
      },
      signal,
    );
    if (init.sessionId) sessionHeaders = { "mcp-session-id": init.sessionId };
  }

  const { text } = await mcpPost(
    TINYFISH_MCP_URL,
    { ...headers, ...sessionHeaders },
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search", arguments: { query } } },
    signal,
  );
  const envelope = parseMcpResponseText(text);
  if (!envelope) throw new Error(`TinyFish MCP response is not valid JSON or SSE: ${text.slice(0, 160)}`);
  if (envelope.error) throw new Error(`TinyFish MCP error: ${envelope.error.message ?? JSON.stringify(envelope.error)}`);
  const content = envelope.result?.content;
  const item = Array.isArray(content) ? content.find((c) => c && typeof c.text === "string" && c.text.length > 0) : null;
  if (!item) return { sources: [], truncated: false };
  if (envelope.result?.isError) throw new Error(`TinyFish search failed: ${item.text.slice(0, 200)}`);
  let results;
  try {
    results = JSON.parse(item.text).results;
  } catch {
    throw new Error(`TinyFish inner content JSON parse error: ${item.text.slice(0, 160)}`);
  }
  if (!Array.isArray(results)) return { sources: [], truncated: false };
  const sources = results
    .filter((it) => it && it.url)
    .map((it) => ({
      url: String(it.url),
      ...(it.title ? { title: String(it.title) } : {}),
      ...(it.snippet ? { snippet: String(it.snippet) } : {}),
    }));
  return { sources: uniqueSources(sources, maxResults ?? 10), truncated: false };
}
