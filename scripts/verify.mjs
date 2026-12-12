// One-command verification: offline suite + coverage gate + E2E acceptance.
// Run after every code change. SKIP_ACCEPTANCE=1 / SKIP_LLM=1 for partial runs.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;

// Dual-source drift guard: repo-root docs and the published package docs must
// stay byte-identical (the 0.2.4 split-README incident).
for (const f of ["README.md", "llms.txt", "llms-install.md"]) {
  const a = readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  const b = readFileSync(new URL(`../packages/opencode/${f}`, import.meta.url), "utf8");
  if (a !== b) {
    console.error(`VERIFY FAIL: ${f} drifted between repo root and packages/opencode/`);
    process.exit(1);
  }
}
console.log("=== doc parity check (root vs packages/opencode) === OK");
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
