// Cooldown semantics: the contracts the scheduler actually depends on —
// reset-time parsing in all upstream spellings, class-driven delays, and
// file persistence roundtrips (what survives a restart and what must not).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const {
  createCooldownStore, SESSION, SHORT_COOLDOWN_MS, DEFAULT_QUOTA_COOLDOWN_MS,
  MONTHLY_COOLDOWN_MS, REGION_COOLDOWN_MS,
  parseResetDelay, keyFingerprint, cooldownDelayFor, isRegionLocked, keyCooldownId,
} = await import("../packages/core/lib/cooldown.js");

test("parseResetDelay: retry-after in every unit", () => {
  assert.equal(parseResetDelay("retry-after: 500ms"), 5000, "clamped up to 5s floor");
  assert.equal(parseResetDelay("retry after 30 seconds"), 30000);
  assert.equal(parseResetDelay("Retry-After: 90s"), 90000);
  assert.equal(parseResetDelay("retry after 5 minutes"), 300000);
  assert.equal(parseResetDelay("retry after 2 hours"), 7_200_000);
  assert.equal(parseResetDelay("retry after 2h"), 7_200_000);
});

test("parseResetDelay: resets-in and resets-at spellings", () => {
  assert.equal(parseResetDelay("quota resets in 10 minutes"), 600000);
  assert.equal(parseResetDelay("resets in 2 hours"), 7_200_000);
  assert.equal(parseResetDelay("reset in 1 day"), 86_400_000);
  const future = new Date(Date.now() + 3600_000).toISOString();
  const parsed = parseResetDelay(`resets at ${future}`);
  assert.ok(parsed > 3_000_000 && parsed <= 3_600_000, `expected ~1h, got ${parsed}`);
});

test("parseResetDelay: clamping, monthly hint, and garbage", () => {
  assert.equal(parseResetDelay("retry after 999 hours"), 7 * 86_400_000, "capped at 7 days");
  assert.equal(parseResetDelay("monthly quota exceeded"), MONTHLY_COOLDOWN_MS);
  assert.equal(parseResetDelay("you have hit your monthly limit"), MONTHLY_COOLDOWN_MS);
  assert.equal(parseResetDelay(""), null);
  assert.equal(parseResetDelay("some unrelated error"), null);
  assert.equal(parseResetDelay(null), null);
});

test("cooldownDelayFor: class-driven delays honor explicit resets", () => {
  assert.equal(cooldownDelayFor("auth", "bad key"), SESSION, "auth rests for the session");
  assert.equal(cooldownDelayFor("quota", "out of credits"), DEFAULT_QUOTA_COOLDOWN_MS);
  assert.equal(cooldownDelayFor("quota", "quota exhausted, retry after 10 minutes"), 600000, "explicit reset wins");
  assert.equal(cooldownDelayFor("bot-wall", "captcha"), SHORT_COOLDOWN_MS);
  assert.equal(cooldownDelayFor("bot-wall", "retry after 2 minutes"), 120000);
  assert.equal(cooldownDelayFor("transient", "connection reset"), null, "no reset hint → no cooldown");
  assert.equal(cooldownDelayFor("transient", "retry after 30 seconds"), 30000);
  assert.equal(cooldownDelayFor("invalid-response", "garbage"), null);
});

test("region lock wins over everything, even auth class", () => {
  assert.ok(isRegionLocked("not available in your country"));
  assert.ok(isRegionLocked("eligibility check failed"));
  assert.equal(cooldownDelayFor("auth", "not currently available in your location"), REGION_COOLDOWN_MS);
  assert.equal(cooldownDelayFor("quota", "not available in your region"), REGION_COOLDOWN_MS);
});

test("keyFingerprint: stable, distinct, and does not leak the key", () => {
  const fp = keyFingerprint("sk-secret-key-1234567890");
  assert.equal(fp, keyFingerprint("sk-secret-key-1234567890"), "deterministic");
  assert.notEqual(fp, keyFingerprint("sk-other-key-0987654321"));
  assert.ok(!fp.includes("secret"), "fingerprint must not contain the key body");
  assert.ok(fp.length <= 20, `compact: ${fp}`);
  assert.equal(keyCooldownId("EXA_API_KEY", "sk-test"), `key:EXA_API_KEY:${keyFingerprint("sk-test")}`);
});

test("persistence roundtrip: live entries survive a restart, expired do not", () => {
  const path = `/tmp/cd-test-${process.pid}-${Date.now()}.json`;
  try {
    let now = 1_000_000;
    const store = createCooldownStore({ statePath: path, now: () => now });
    store.set("live", 60_000, { reason: "quota hit", cls: "quota" });
    store.set("short", 5_000, { reason: "bot", cls: "bot-wall" });

    // restart later: "short" has expired, "live" has not
    now += 10_000;
    const store2 = createCooldownStore({ statePath: path, now: () => now });
    assert.equal(store2.isCooling("live"), true, "live entry survives restart");
    assert.equal(store2.isCooling("short"), false, "expired entry does not survive");
    assert.equal(store2.reasonFor("live"), "quota hit", "reason survives");
    const remaining = store2.remaining("live");
    assert.ok(remaining > 40_000 && remaining <= 50_000, `remaining ≈ 50s, got ${remaining}`);
    assert.equal(store2.remaining("nonexistent"), 0);
  } finally {
    fs.rmSync(path, { force: true });
  }
});

test("persistence: session-length entries are never written to disk", () => {
  const path = `/tmp/cd-test-${process.pid}-${Date.now()}-s.json`;
  try {
    const store = createCooldownStore({ statePath: path });
    store.set("session-locked", SESSION, { reason: "auth", cls: "auth" });
    store.set("timed", 60_000, { reason: "q", cls: "quota" });
    const raw = JSON.parse(fs.readFileSync(path, "utf8"));
    const ids = raw.entries.map((e) => e.id);
    assert.ok(!ids.includes("session-locked"), "SESSION entry must not persist — it describes this process only");
    assert.ok(ids.includes("timed"));
  } finally {
    fs.rmSync(path, { force: true });
  }
});

test("persistence: corrupt or missing state file is tolerated", () => {
  const path = `/tmp/cd-test-${process.pid}-${Date.now()}-c.json`;
  fs.writeFileSync(path, "{corrupt json");
  try {
    const store = createCooldownStore({ statePath: path });
    assert.equal(store.isCooling("anything"), false, "corrupt file = empty state, not a crash");
    assert.equal(store.size(), 0);
  } finally {
    fs.rmSync(path, { force: true });
  }
  const missing = createCooldownStore({ statePath: "/tmp/cd-definitely-does-not-exist-x7.json" });
  assert.equal(missing.isCooling("x"), false);
});

test("clear variants: single, all-via-undefined, clearAll", () => {
  const path = `/tmp/cd-test-${process.pid}-${Date.now()}-cl.json`;
  try {
    const store = createCooldownStore({ statePath: path });
    store.set("a", 60_000, {});
    store.set("b", 60_000, {});
    assert.equal(store.size(), 2);
    assert.equal(store.clear("a"), true);
    assert.equal(store.isCooling("a"), false);
    assert.equal(store.isCooling("b"), true);
    store.clear(undefined);
    assert.equal(store.size(), 0, "clear(undefined) wipes everything");
    store.set("c", 60_000, {});
    store.clearAll();
    assert.equal(store.size(), 0);
    assert.equal(store.clear("c"), false, "already gone");
  } finally {
    fs.rmSync(path, { force: true });
  }
});

test("snapshot: live entries with remaining time, expired pruned, session null-valued", () => {
  let now = 5000;
  const store = createCooldownStore({ now: () => now });
  store.set("timed", 30_000, { reason: "r1", cls: "quota" });
  store.set("forever", SESSION, { reason: "r2", cls: "auth" });
  const snap = store.snapshot();
  const timed = snap.find((e) => e.id === "timed");
  const forever = snap.find((e) => e.id === "forever");
  assert.ok(timed.remainingMs > 20_000 && timed.remainingMs <= 30_000);
  assert.equal(forever.remainingMs, null, "session entries have no countdown");
  assert.equal(timed.cls, "quota");
  now += 60_000;
  assert.equal(store.snapshot().find((e) => e.id === "timed"), undefined, "expired pruned from snapshot");
});
