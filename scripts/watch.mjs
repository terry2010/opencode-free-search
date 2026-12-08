// Watch mode: re-run verification whenever source or test files change.
// Debounced; a change during a run queues exactly one follow-up run.
// Usage: npm run watch        (full verify incl. acceptance)
//        SKIP_ACCEPTANCE=1 npm run watch   (fast loop: offline suite only)
import { watch } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const root = new URL("..", import.meta.url).pathname;
const WATCHED = [join(root, "packages"), join(root, "test")];
const DEBOUNCE_MS = 800;

let running = false;
let queued = false;
let timer = null;

function verify() {
  running = true;
  console.log(`\n[watch] ${new Date().toLocaleTimeString()} — verifying…`);
  const r = spawnSync("node", ["scripts/verify.mjs"], { cwd: root, stdio: "inherit" });
  console.log(`[watch] ${r.status === 0 ? "PASS" : "FAIL"}`);
  running = false;
  if (queued) {
    queued = false;
    verify();
  }
}

function onChange() {
  if (running) { queued = true; return; }
  clearTimeout(timer);
  timer = setTimeout(verify, DEBOUNCE_MS);
}

for (const dir of WATCHED) {
  watch(dir, { recursive: true }, (_event, filename) => {
    if (!filename || filename.includes("node_modules")) return;
    if (!/\.(js|mjs|json)$/.test(filename)) return;
    onChange();
  });
}

console.log(`[watch] monitoring packages/ and test/ — edit code to trigger verification`);
console.log(`[watch] mode: ${process.env.SKIP_ACCEPTANCE === "1" ? "fast (offline only)" : "full (incl. E2E acceptance)"}`);
verify();
