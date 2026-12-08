// One-command verification: offline suite + coverage gate + E2E acceptance.
// Run after every code change. SKIP_ACCEPTANCE=1 / SKIP_LLM=1 for partial runs.
import { spawnSync } from "node:child_process";

const root = new URL("..", import.meta.url).pathname;
const run = (cmd, args, label, env = {}) => {
  console.log(`\n=== ${label} ===`);
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });
  if (r.status !== 0) {
    console.error(`\nVERIFY FAIL at: ${label}`);
    process.exit(1);
  }
};

run("node", ["scripts/coverage-check.mjs", "90"], "offline suite + coverage gate (>=90%)");

if (process.env.SKIP_ACCEPTANCE !== "1") {
  run("node", ["--test", "test/acceptance.test.js"], "E2E acceptance (real server + real model)");
} else {
  console.log("\n=== acceptance skipped (SKIP_ACCEPTANCE=1) ===");
}

console.log("\nVERIFY PASS — all gates green");
