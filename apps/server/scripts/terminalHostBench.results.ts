interface CargoResult {
  readonly ok: boolean;
  readonly text: string;
}

export function parseBenchmarkRuns(value: string): number {
  const runs = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(runs) || runs < 1) {
    throw new Error("--runs must be a positive integer");
  }
  return runs;
}

function measurement(text: string, pattern: RegExp): number | null {
  const raw = pattern.exec(text)?.[1];
  if (raw === undefined) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

// Rust's Duration debug format selects its own unit for each sample.
function serializationMs(text: string, name: "mixed" | "dense"): number | null {
  const pattern = new RegExp(
    `${name}: fence copy p95 [^;\\n]+; serialize p95 (\\d+(?:\\.\\d+)?)(ns|µs|us|ms|s);`,
  );
  const match = pattern.exec(text);
  if (!match) return null;
  const scale =
    match[2] === "ns" ? 0.000001 : match[2] === "ms" ? 1 : match[2] === "s" ? 1000 : 0.001;
  const value = Number(match[1]) * scale;
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function parseScreenRun({ ok, text }: CargoResult) {
  const mixedMiBps = measurement(text, /ingest mixed: ([\d.]+) MiB\/s/);
  const coreSharePercentAt100KBps = measurement(text, /\(([\d.]+)% of a core at 100 KB\/s\)/);
  const rawVt100MiBps = measurement(text, /raw vt100 ([\d.]+) MiB\/s/);
  const boxDrawingMiBps = measurement(text, /ingest box drawing and CJK: ([\d.]+) MiB\/s/);
  const backgroundColourMiBps = measurement(
    text,
    /ingest with a background colour: ([\d.]+) MiB\/s/,
  );
  const mixedSerializeP95Ms = serializationMs(text, "mixed");
  const denseSerializeP95Ms = serializationMs(text, "dense");
  const ratesComplete = [mixedMiBps, rawVt100MiBps, boxDrawingMiBps, backgroundColourMiBps].every(
    (v) => v !== null && v > 0,
  );
  return {
    passed: ok,
    mixedMiBps,
    coreSharePercentAt100KBps,
    rawVt100MiBps,
    boxDrawingMiBps,
    backgroundColourMiBps,
    mixedSerializeP95Ms,
    denseSerializeP95Ms,
    ratesComplete,
    ingestOk: ratesComplete && mixedMiBps !== null && mixedMiBps >= 50,
    cpuOk: coreSharePercentAt100KBps !== null && coreSharePercentAt100KBps < 2,
    serializationOk: [mixedSerializeP95Ms, denseSerializeP95Ms].every((v) => v !== null && v <= 15),
  };
}

export function parseHostRun({ ok, text }: CargoResult) {
  const screenModelsMiB = measurement(text, /screen models (\d+) MiB across 24 PTYs/);
  const idleMiB = measurement(text, /host RSS idle (\d+) MiB/);
  const peakMiB = measurement(text, /peak (\d+) MiB with/);
  const snapshots = measurement(text, /with (\d+) snapshots/);
  return {
    passed: ok,
    screenModelsMiB,
    idleMiB,
    peakMiB,
    snapshots,
    rssOk:
      ok &&
      screenModelsMiB !== null &&
      screenModelsMiB > 0 &&
      idleMiB !== null &&
      idleMiB > 0 &&
      peakMiB !== null &&
      peakMiB >= idleMiB &&
      peakMiB <= 256 &&
      snapshots !== null &&
      snapshots >= 2,
  };
}

// Sample around every ingest run, before the 24-PTY stress test raises load itself.
export function isIdleWindow(platform: string, cpuCount: number, loads: readonly number[]) {
  return (
    (platform === "darwin" || platform === "linux") &&
    cpuCount > 0 &&
    loads.length > 0 &&
    loads.every((load) => Number.isFinite(load) && load >= 0 && load < cpuCount * 0.25)
  );
}

export function benchmarkCriteria({
  runs,
  ingest,
  rss,
  skipRss,
  idle,
  calibrate = false,
}: {
  readonly calibrate?: boolean;
  readonly runs: number;
  readonly ingest: ReadonlyArray<ReturnType<typeof parseScreenRun>>;
  readonly rss: ReadonlyArray<ReturnType<typeof parseHostRun>>;
  readonly skipRss: boolean;
  readonly idle: boolean;
}) {
  const screensComplete = runs > 0 && ingest.length === runs;
  const hostsComplete = runs > 0 && rss.length === runs;
  const rates = ingest
    .map((row) => row.mixedMiBps)
    .filter((v) => v !== null)
    .toSorted((a, b) => a - b);
  const peaks = rss.map((row) => row.peakMiB).filter((v) => v !== null);
  const screenProcessOk = screensComplete && ingest.every((row) => row.passed);
  const ingestOk = screensComplete && ingest.every((row) => row.ingestOk);
  const cpuOk = screensComplete && ingest.every((row) => row.cpuOk);
  const serializationOk = screensComplete && ingest.every((row) => row.serializationOk);
  const rssOk = skipRss ? null : hostsComplete && rss.every((row) => row.rssOk);
  const measurementsPassed =
    screenProcessOk && ingestOk && cpuOk && serializationOk && rssOk !== false;
  const ingestMedianMiBps =
    screensComplete && rates.length === runs
      ? (rates[Math.floor((runs - 1) / 2)]! + rates[Math.floor(runs / 2)]!) / 2
      : null;
  const referenceReady =
    calibrate &&
    runs >= 3 &&
    idle &&
    rssOk === true &&
    screenProcessOk &&
    cpuOk &&
    serializationOk &&
    ingest.every((row) => row.ratesComplete);
  return {
    ingestMedianMiBps,
    referenceMiBps: referenceReady ? ingestMedianMiBps : null,
    ingestOk,
    cpuOk,
    serializationOk,
    screenProcessOk,
    rssPeakMaxMiB:
      hostsComplete && peaks.length === runs ? peaks.reduce((a, b) => Math.max(a, b)) : null,
    rssOk,
    measurementsPassed,
    qualified: !calibrate && measurementsPassed && runs >= 3 && idle && !skipRss,
  };
}
