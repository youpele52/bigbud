import { describe, expect, it } from "vitest";
import {
  benchmarkCriteria,
  isIdleWindow,
  parseBenchmarkRuns,
  parseHostRun,
  parseScreenRun,
} from "../../scripts/terminalHostBench.results.ts";

const screen = `test terminal_screen::tests::bench::ingest_throughput_meets_the_budget ... ingest mixed: 52.3 MiB/s (0.19% of a core at 100 KB/s); raw vt100 55.8 MiB/s
 ingest box drawing and CJK: 73.5 MiB/s
ingest with a background colour: 39.6 MiB/s
mixed: fence copy p95 160.125µs; serialize p95 987.45µs; snapshot 66010 bytes; model ~6762000 bytes
dense: fence copy p95 433.75µs; serialize p95 15ms; snapshot 1115050 bytes; model ~6762000 bytes`;
const host = `screen models 154 MiB across 24 PTYs
host RSS idle 227 MiB, peak 256 MiB with 21 snapshots`;
const goodScreen = parseScreenRun({ ok: true, text: screen });
const goodHost = parseHostRun({ ok: true, text: host });
const sample = { runs: 1, ingest: [goodScreen], rss: [goodHost], skipRss: false, idle: true };

describe("terminal release benchmark evidence", () => {
  it("rejects load spikes during measurement and unsupported idle readings", () => {
    expect(isIdleWindow("darwin", 10, [2, 1, 2.49])).toBe(true);
    expect(isIdleWindow("linux", 10, [2, 2.5, 1])).toBe(false);
    expect(isIdleWindow("win32", 10, [0])).toBe(false);
    expect(isIdleWindow("linux", 0, [0])).toBe(false);
    expect(isIdleWindow("linux", 10, [])).toBe(false);
    expect(isIdleWindow("linux", 10, [NaN])).toBe(false);
  });
  it("can collect an idle reference below 50 without qualifying that build", () => {
    const slower = parseScreenRun({ ok: true, text: screen.replace("52.3", "32.4") });
    const input = {
      ...sample,
      runs: 3,
      calibrate: true,
      ingest: [slower, slower, slower],
      rss: [goodHost, goodHost, goodHost],
    };
    expect(benchmarkCriteria(input)).toMatchObject({
      referenceMiBps: 32.4,
      qualified: false,
      ingestOk: false,
      measurementsPassed: false,
    });
    expect(benchmarkCriteria({ ...input, calibrate: false })).toMatchObject({
      referenceMiBps: null,
      qualified: false,
    });
    expect(
      benchmarkCriteria({ ...input, ingest: [goodScreen, goodScreen, goodScreen] }).qualified,
    ).toBe(false);
    for (const change of [
      { idle: false },
      { runs: 1, ingest: [slower], rss: [goodHost] },
      { skipRss: true, rss: [] },
      { rss: [] },
      { rss: [goodHost, goodHost, { ...goodHost, rssOk: false }] },
    ]) {
      expect(benchmarkCriteria({ ...input, ...change }).referenceMiBps).toBeNull();
    }
    for (const bad of [
      { ...slower, passed: false },
      { ...slower, cpuOk: false },
      { ...slower, serializationOk: false },
      parseScreenRun({ ok: true, text: screen.replace("55.8", "?") }),
      parseScreenRun({ ok: true, text: screen.replace("52.3", "0") }),
    ]) {
      expect(
        benchmarkCriteria({ ...input, ingest: [slower, bad, slower] }).referenceMiBps,
      ).toBeNull();
    }
  });
  it("keeps existing summary fields and reports both serialization measurements in ms", () => {
    expect(goodScreen.mixedSerializeP95Ms).toBeCloseTo(0.98745);
    expect(goodScreen.denseSerializeP95Ms).toBe(15);
    expect(benchmarkCriteria(sample)).toMatchObject({
      ingestMedianMiBps: 52.3,
      ingestOk: true,
      cpuOk: true,
      serializationOk: true,
      rssPeakMaxMiB: 256,
      rssOk: true,
      measurementsPassed: true,
      qualified: false,
    });
    expect(
      benchmarkCriteria({
        ...sample,
        runs: 3,
        ingest: [goodScreen, goodScreen, goodScreen],
        rss: [goodHost, goodHost, goodHost],
      }).qualified,
    ).toBe(true);
  });

  it("averages the middle pair and keeps two samples diagnostic only", () => {
    expect(
      benchmarkCriteria({
        ...sample,
        runs: 2,
        ingest: [goodScreen, { ...goodScreen, mixedMiBps: 60.3 }],
        rss: [goodHost, goodHost],
      }),
    ).toMatchObject({ ingestMedianMiBps: 56.3, measurementsPassed: true, qualified: false });
  });

  it.each(["", "NaN", "0", "-3", "1.1", "1e3", "Infinity", "9007199254740992"])(
    "rejects invalid --runs %s",
    (runs) => {
      expect(() => parseBenchmarkRuns(runs)).toThrow("--runs");
    },
  );

  it("validates a decimal count before starting cargo", () => {
    expect(parseBenchmarkRuns("3")).toBe(3);
  });

  it.each([
    ["52.3 MiB/s", "49.9 MiB/s", "ingestOk"],
    ["0.19%", "2.00%", "cpuOk"],
    ["15ms", "15.565042ms", "serializationOk"],
    ["987.45µs", "0.016s", "serializationOk"],
    ["987.45µs", "999units", "serializationOk"],
    ["987.45µs", "", "serializationOk"],
    ["raw vt100 55.8", "raw vt100 ?", "ingestOk"],
  ] as const)("does not hide one bad %s result behind two good runs", (from, to, metric) => {
    const bad = parseScreenRun({ ok: true, text: screen.replace(from, to) });
    const result = benchmarkCriteria({
      ...sample,
      runs: 3,
      ingest: [goodScreen, bad, goodScreen],
      rss: [goodHost, goodHost, goodHost],
    });
    expect(result[metric]).toBe(false);
    expect(result.measurementsPassed).toBe(false);
    expect(result.qualified).toBe(false);
  });

  it("does not misattribute a throughput failure to serialization", () => {
    const bad = parseScreenRun({ ok: false, text: screen.replace("52.3", "20.2") });
    expect(benchmarkCriteria({ ...sample, ingest: [bad] })).toMatchObject({
      ingestOk: false,
      serializationOk: true,
      screenProcessOk: false,
      qualified: false,
    });
  });

  it("rejects failed processes even if rounded output looks within budget", () => {
    expect(
      benchmarkCriteria({ ...sample, ingest: [parseScreenRun({ ok: false, text: screen })] })
        .measurementsPassed,
    ).toBe(false);
    expect(
      benchmarkCriteria({ ...sample, rss: [parseHostRun({ ok: false, text: host })] })
        .measurementsPassed,
    ).toBe(false);
  });

  it("does not qualify an incomplete or oversized RSS run", () => {
    for (const text of [
      "",
      host.replace("256", "257"),
      host.replace("21 snapshots", "1 snapshots"),
      host.replace("24 PTYs", "23 PTYs"),
    ]) {
      expect(benchmarkCriteria({ ...sample, rss: [parseHostRun({ ok: true, text })] }).rssOk).toBe(
        false,
      );
    }
    expect(benchmarkCriteria({ ...sample, runs: 2 })).toMatchObject({
      ingestMedianMiBps: null,
      rssPeakMaxMiB: null,
      qualified: false,
    });
  });

  it("distinguishes passing diagnostic runs from qualification", () => {
    expect(benchmarkCriteria({ ...sample, idle: false })).toMatchObject({
      measurementsPassed: true,
      qualified: false,
    });
    expect(benchmarkCriteria({ ...sample, skipRss: true, rss: [] })).toMatchObject({
      rssOk: null,
      measurementsPassed: true,
      qualified: false,
    });
  });
});
