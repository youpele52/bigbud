/**
 * Idle-machine release bench for the terminal host (plan §13, Q1): the R1 screen ingest rate
 * (target ≥ 50 MiB/s per terminal) and snapshot serialisation, and the R5/R7 host RSS at 24 PTYs
 * with two snapshots in flight (target ≤ 256 MiB peak). It runs the crate's ignored release
 * benches with a clean `TMPDIR`, repeats them, parses their output and writes a JSON report.
 * macOS runs set `MallocMaxMagazines=1`, as the shipped host launch does (R7).
 *
 *   bun run --cwd apps/server benchmark:terminal-host -- --runs 3 --out bench.json
 *
 * Close other apps first: the report records the load average, and a busy machine understates
 * the ingest rate (R1 measured 34 MiB/s under load).
 *
 * @module terminalHostBench
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, loadavg, platform, release } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  benchmarkCriteria,
  isIdleWindow,
  parseBenchmarkRuns,
  parseHostRun,
  parseScreenRun,
} from "./terminalHostBench.results.ts";

const { values: flags } = parseArgs({
  options: {
    runs: { type: "string", default: "3" },
    calibrate: { type: "boolean", default: false },
    out: { type: "string" },
    "skip-rss": { type: "boolean", default: false },
  },
});
const runs = parseBenchmarkRuns(flags.runs);
const calibrate = flags.calibrate;
if (calibrate && (runs < 3 || flags["skip-rss"])) {
  throw new Error("Calibration requires at least three runs including RSS.");
}
const repository = resolve(import.meta.dirname, "../../..");
const out = resolve(flags.out ?? `/tmp/bigbud-terminal-bench-${Date.now()}.json`);

function cargo(args: ReadonlyArray<string>, env: NodeJS.ProcessEnv = {}) {
  const tmp = mkdtempSync("/tmp/bigbud-bench-");
  try {
    const result = spawnSync("cargo", args, {
      cwd: repository,
      encoding: "utf8",
      env: { ...process.env, TMPDIR: tmp, ...env },
      maxBuffer: 64 * 1024 * 1024,
    });
    return {
      ok: result.status === 0 && !result.error,
      text: `${result.stdout}\n${result.stderr}\n${result.error?.message ?? ""}`,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const screenTarget = ["test", "--release", "--locked", "-p", "bigbud-terminal", "--lib"];
const INGEST = [
  ...screenTarget,
  "--",
  calibrate
    ? "terminal_screen::tests::bench::idle_ingest_sample"
    : "terminal_screen::tests::bench::ingest_throughput_meets_the_budget",
  "terminal_screen::tests::bench::snapshot_serialization_meets_the_budget",
  "--exact",
  "--ignored",
  "--nocapture",
  "--test-threads=1",
];
const hostTarget = [
  "test",
  "--release",
  "--locked",
  "-p",
  "bigbud-remote-agent",
  "--test",
  "terminal_host_load",
];
const RSS = [
  ...hostTarget,
  "host_rss_stays_within_256_mib_at_24_ptys_with_two_snapshots_in_flight",
  "--",
  "--ignored",
  "--nocapture",
  "--test-threads=1",
];
const hostEnv: NodeJS.ProcessEnv = platform() === "darwin" ? { MallocMaxMagazines: "1" } : {};

const before = loadavg();
console.error("building release benches…");
const builds = flags["skip-rss"] ? [screenTarget] : [screenTarget, hostTarget];
for (const args of builds) {
  const build = cargo([...args, "--no-run"]);
  if (!build.ok) {
    console.error(build.text);
    process.exit(2);
  }
}

const afterBuild = loadavg();
const cpuCount = cpus().length;
const idleBeforeBuild = isIdleWindow(platform(), cpuCount, [before[0]!]);
const idleAfterBuild = isIdleWindow(platform(), cpuCount, [afterBuild[0]!]);
const idleAtStart = idleBeforeBuild && idleAfterBuild;
if (calibrate && !idleAtStart) {
  console.error(
    `No idle reference: one-minute load ${before[0]} before and ${afterBuild[0]} after build; need < ${cpuCount * 0.25} on a supported host. Retry when idle.`,
  );
  process.exit(2);
}
if (!idleAtStart || flags["skip-rss"] || runs < 3) {
  console.error(
    "Diagnostic run only: qualification requires at least three runs, an idle machine before and after the build, and RSS measurements.",
  );
}
const ingest: ReturnType<typeof parseScreenRun>[] = [];
const rss: ReturnType<typeof parseHostRun>[] = [];
const ingestLoads = [afterBuild[0]!];
for (let run = 1; run <= runs; run++) {
  console.error(`run ${run}/${runs}: screen ingest and serialisation`);
  ingest.push(parseScreenRun(cargo(INGEST)));
  ingestLoads.push(loadavg()[0]!);
}
const idle = idleAtStart && isIdleWindow(platform(), cpuCount, ingestLoads);
if (idleAtStart && !idle)
  console.error("Load increased during ingest; no idle reference or qualification.");
for (let run = 1; !flags["skip-rss"] && run <= runs; run++) {
  console.error(`run ${run}/${runs}: host RSS at 24 PTYs`);
  rss.push(parseHostRun(cargo(RSS, hostEnv)));
}

const report = {
  kind: "bigbud-terminal-host-bench",
  at: new Date().toISOString(),
  machine: {
    platform: platform(),
    release: release(),
    cpu: cpus()[0]?.model ?? "unknown",
    cpus: cpuCount,
    loadavgBefore: before,
    loadavgAfterBuild: afterBuild,
    loadavgAfter: loadavg(),
    idleBeforeBuild,
    idleAfterBuild,
    ingestLoads,
    idle,
  },
  hostEnv,
  ingest,
  rss,
  mode: calibrate ? "calibration" : "benchmark",
  criteria: benchmarkCriteria({ runs, ingest, rss, skipRss: flags["skip-rss"], idle, calibrate }),
};
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
console.log(
  JSON.stringify(
    { out: join(out), mode: report.mode, machine: report.machine, criteria: report.criteria },
    null,
    2,
  ),
);
// The exit code reflects the requested measurements. Only `qualified` is rollout evidence.
const success = calibrate
  ? report.criteria.referenceMiBps !== null
  : report.criteria.measurementsPassed;
process.exit(success ? 0 : 1);
