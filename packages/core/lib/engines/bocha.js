// 博查搜索（https://open.bochaai.com）——DeepSeek 官方搜索的供应方之一。
// 按 dsh-free-search 引擎同款契约手写（上游未收录该引擎）：throw 分类友好的错误、
// 返回 { sources, truncated }，sources 项 {url, title?, snippet?}。
import { uniqueSources } from "./shared.js";
import { proxyFetch } from "../proxy_fetch.js";

export const BOCHA_URL = process.env.FS_BOCHA_URL || "https://api.bochaai.com/v1/web-search";

const FRESHNESS = { day: "oneDay", week: "oneWeek", month: "oneMonth" };

export async function searchBocha(query, maxResults, apiKey, timeRange, signal) {
  if (!apiKey) throw new Error("Bocha requires BOCHA_API_KEY");
  const body = {
    query,
    count: Math.min(Math.max(maxResults ?? 10, 1), 50),
  };
  if (timeRange?.days) {
    const days = timeRange.days;
    body.freshness = days <= 2 ? "oneDay" : days <= 14 ? "oneWeek" : days <= 90 ? "oneMonth" : "noLimit";
  }
  let response;
  try {
    response = await proxyFetch(BOCHA_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    throw new Error(`connection error: ${error?.message ?? String(error)}`);
  }
  const text = await response.text();
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error(`Bocha API key is invalid (HTTP ${response.status})`);
    }
    if (response.status === 402 || /insufficient|balance|quota/i.test(text)) {
      throw new Error(`Bocha is out of quota (HTTP ${response.status}): ${text.slice(0, 160)}`);
    }
    throw new Error(`HTTP ${response.status} from Bocha: ${text.slice(0, 160)}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`Bocha returned invalid JSON: ${text.slice(0, 160)}`);
  }
  if (data.code !== undefined && data.code !== 200 && data.code !== 0) {
    throw new Error(`Bocha API error ${data.code}: ${data.message ?? data.msg ?? text.slice(0, 160)}`);
  }
  const items = data?.data?.webPages?.value;
  if (!Array.isArray(items)) return { sources: [], truncated: false };
  const sources = items
    .filter((it) => it && it.url)
    .map((it) => ({
      url: String(it.url),
      ...(it.name ? { title: String(it.name) } : {}),
      ...(it.snippet ? { snippet: String(it.snippet) } : {}),
      ...(it.datePublished ? { publishedAt: String(it.datePublished) } : {}),
    }));
  return { sources: uniqueSources(sources, maxResults ?? 10), truncated: false };
}
