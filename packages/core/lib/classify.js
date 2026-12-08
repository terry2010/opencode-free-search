// Ported from dsh-free-search (MIT) — Copyright (c) 2026 dsh-free-search contributors
// https://github.com/DDDMUC/dsh-free-search
//
// Failure classification: not every failure means the same thing. quota/auth are
// terminal for the process (the engine cannot succeed again without user action),
// so they take a session-long cooldown; bot-wall backs off for a while; transient
// is retried once on the same engine before advancing; invalid-response is our own
// or an upstream schema change and is surfaced as such.

export const FAILURE_CLASSES = ["quota", "auth", "bot-wall", "transient", "invalid-response", "unknown"];

export const FAILURE_CLASS_LABELS = {
  quota: "is out of quota",
  auth: "is misconfigured (API key rejected)",
  "bot-wall": "is rate-limited (anti-bot)",
  transient: "failed (transient)",
  "invalid-response": "returned an invalid response",
  cooldown: "is cooling down",
  unknown: "unavailable or failed",
};

export function classifyFailure(error) {
  const message = error instanceof Error ? error.message : String(error);
  const m = message.toLowerCase();
  const rateLimited = /\b429\b|rate limit|too many requests|overloaded|slow down/.test(m);
  // Quota exhaustion wins over bare 429 — some upstreams return 429 + "quota exceeded"
  // when the daily free tier runs out (e.g. Baidu Qianfan).
  if (/no_more_credits|quota\/billing|quota exceeded|out of quota|free quota exhausted|daily free quota|quota[^.\n]{0,64}exceed|insufficient (credits|balance|quota)|\bbudget\b|\b402\b|payment required/.test(m)) {
    return { class: "quota", message };
  }
  if (/api key is invalid|invalid api key|key is invalid|invalid.*key.*\(http (401|403)\)|unauthorized|\b401\b|\b403\b|not configured|requires [a-z0-9_]+_api_key/.test(m)) {
    return { class: "auth", message };
  }
  if (/anti-bot|captcha|unusual traffic|robot check|rate-limited right now|bot wall|bot-wall/.test(m)) {
    return { class: "bot-wall", message };
  }
  if (rateLimited || /http 5\d\d|timeout|timed out|aborted|abort|fetch failed|econn|network|socket/.test(m)) {
    return { class: "transient", message, rateLimited };
  }
  if (/invalid json|unexpected|parse|empty response|returned 0 results|schema|missing .*field|malformed/.test(m)) {
    return { class: "invalid-response", message };
  }
  return { class: "unknown", message };
}

/** auth/quota/rate-limit failures make the next key in the ring worth a try. */
export function isKeyRotationCandidate(error) {
  const failure = classifyFailure(error);
  return failure.class === "auth" || failure.class === "quota" || Boolean(failure.rateLimited);
}

/**
 * Multi-key ring: keys may be comma/semicolon/newline separated in one field.
 * peek=true probes existence without consuming the rotation position.
 */
export function pickKeyFromRing(ring, peek = false, skip = null) {
  const keys = Array.isArray(ring?.keys) ? ring.keys : [];
  if (keys.length === 0) return "";
  const index = Number(ring.index) || 0;
  for (let i = 0; i < keys.length; i += 1) {
    const at = (index + i) % keys.length;
    const key = keys[at] ?? "";
    if (skip !== null && skip(key)) continue;
    if (!peek && keys.length > 1) ring.index = (at + 1) % keys.length;
    return key;
  }
  return "";
}
