// Coverage gate: run the full offline suite with coverage and fail under threshold.
// Usage: node scripts/coverage-check.mjs [threshold]   (default 90)
import { execSync } from "node:child_process";

const threshold = Number(process.argv[2] ?? 90);

let out;
try {
  out = execSync("node --test --experimental-test-coverage test/unit.test.js test/scheduler.test.js test/engines.test.js test/keyed-engines.test.js test/coverage.test.js test/coverage2.test.js test/coverage3.test.js test/coverage4.test.js test/coverage5.test.js test/proxy.test.js test/timerange.test.js test/errormatrix.test.js test/dispatch.test.js test/cooldown.test.js test/transport.test.js test/freesearch.test.js test/fanout.test.js 2>/dev/null", {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    cwd: new URL("..", import.meta.url).pathname,
  });
} catch (error) {
  out = (error.stdout ?? "") + (error.stderr ?? "");
  console.error("test run failed — coverage gate cannot pass");
  console.error(out.slice(-2000));
  process.exit(1);
}

const line = out.split("\n").find((l) => l.includes("all files"));
const match = line ? /all files\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)/.exec(line) : null;
if (!match) {
  console.error("could not parse coverage summary");
  process.exit(1);
}
const [linePct, branchPct, funcsPct] = [Number(match[1]), Number(match[2]), Number(match[3])];
console.log(`coverage: lines ${linePct}% · branch ${branchPct}% · funcs ${funcsPct}% (gate: lines >= ${threshold}%)`);
if (linePct < threshold) {
  console.error(`FAIL: line coverage ${linePct}% < ${threshold}%`);
  process.exit(1);
}
const passFail = /# fail\s+(\d+)/.exec(out);
if (passFail && Number(passFail[1]) > 0) {
  console.error(`FAIL: ${passFail[1]} test(s) failing`);
  process.exit(1);
}
console.log("coverage gate PASS");
