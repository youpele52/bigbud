import { describe, expect, it } from "vitest";

import {
  buildContractFixtureFiles,
  compareContractFixtures,
  contractFixtureNames,
  recordContractFixtures,
  sanitizeContractFixture,
  type ContractFixtureFs,
} from "./verify-cua-driver-contract.fixtures.ts";
import { cuaDriverContractRecordDir } from "./verify-cua-driver-contract.paths.ts";
import { EXACT_DENIAL, toolResult } from "./verify-cua-driver-contract.test.helpers.ts";

const DIR = cuaDriverContractRecordDir("/repo", "0.38.0", "darwin", "arm64");

function fakeFs(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const writes: Array<string> = [];
  const mkdirs: Array<string> = [];
  const fs: ContractFixtureFs = {
    readFile: async (path) => files.get(path) ?? null,
    exists: async (path) => files.has(path),
    mkdir: async (path) => {
      mkdirs.push(path);
    },
    writeNewFile: async (path, content) => {
      if (files.has(path)) throw new Error(`EEXIST ${path}`);
      writes.push(path);
      files.set(path, content);
    },
  };
  return { fs, files, writes, mkdirs };
}

const files = buildContractFixtureFiles({
  version: "0.38.0",
  platform: "darwin",
  arch: "arm64",
  binaryVersion: "cua-driver 0.38.0",
  manifest: { tools: [] },
  artifactSha256: "abc",
  captures: {
    toolsList: { tools: [] },
    health: toolResult("/tmp/bigbud-cua-contract-x1/cua.sock healthy"),
    permissions: { pid: 4242, granted: true },
    startSession: toolResult("bigbud-contract-01234567-89ab-cdef-0123-456789abcdef"),
    endSession: toolResult("ended"),
    denied: { error: { code: -32000, message: EXACT_DENIAL } },
  },
  privatePaths: ["/tmp/bigbud-cua-contract-x1"],
});

describe("verify-cua-driver-contract fixtures", () => {
  it("builds the platform-named capture set and sanitises run-specific values", () => {
    expect([...files.keys()]).toEqual(Object.values(contractFixtureNames("darwin")));
    expect(files.get("health-report.darwin.json")).toContain("<TEMP_DIR>/cua.sock healthy");
    expect(files.get("check-permissions.darwin.json")).toContain('"pid": 0');
    // A `pid` schema property is evidence, not a run-specific value.
    const schema = { properties: { pid: { type: "integer" } } };
    expect(sanitizeContractFixture(schema, [])).toEqual(schema);
    expect(sanitizeContractFixture({ parent_pid: 7, parent_process_id: 8 }, [])).toEqual({
      parent_pid: 0,
      parent_process_id: 0,
    });
    expect(files.get("action-outcomes.json")).toContain("bigbud-contract-session");
    expect(JSON.parse(files.get("action-outcomes.json") ?? "{}").denied).toEqual({
      error: { code: -32000, message: EXACT_DENIAL },
    });
    expect(
      sanitizeContractFixture(
        "\\\\.\\pipe\\bigbud-cua-contract-01234567-89ab-cdef-0123-456789abcdef",
        [],
      ),
    ).toBe("\\\\.\\pipe\\bigbud-cua-contract-endpoint");
  });

  it("default compare mode performs zero writes and fails on a missing baseline", async () => {
    const { fs, writes, mkdirs } = fakeFs();
    const result = await compareContractFixtures(DIR, files, fs);
    expect(result.ok).toBe(false);
    expect(result.report).toContain("MISSING BASELINE manifest.json");
    expect(result.report.some((line) => line.includes("README.md"))).toBe(false);
    expect(writes).toEqual([]);
    expect(mkdirs).toEqual([]);
  });

  it("reports a mismatch with its first differing line and passes on an exact match", async () => {
    const baseline = Object.fromEntries(
      [...files].map(([name, content]) => [`${DIR}/${name}`, content]),
    );
    expect((await compareContractFixtures(DIR, files, fakeFs(baseline).fs)).ok).toBe(true);
    baseline[`${DIR}/tools-list.json`] = '{\n  "tools": ["x"]\n}\n';
    const result = await compareContractFixtures(DIR, files, fakeFs(baseline).fs);
    expect(result.ok).toBe(false);
    expect(result.report).toContain(
      `MISMATCH tools-list.json: line 2: expected ${JSON.stringify('  "tools": ["x"]')}, got ${JSON.stringify('  "tools": []')}`,
    );
  });

  it("record mode writes every file only under <version>/<platform>-<arch>", async () => {
    const { fs, writes, mkdirs } = fakeFs();
    await recordContractFixtures(DIR, files, fs);
    expect(mkdirs).toEqual(["/repo/scripts/fixtures/cua-driver/0.38.0/darwin-arm64"]);
    expect(writes).toHaveLength(files.size);
    for (const path of writes) {
      expect(path.startsWith("/repo/scripts/fixtures/cua-driver/0.38.0/darwin-arm64/")).toBe(true);
    }
  });

  it("record mode refuses an existing target before writing anything", async () => {
    const existing = `${DIR}/README.md`;
    const { fs, writes, mkdirs } = fakeFs({ [existing]: "hand-written provenance" });
    await expect(recordContractFixtures(DIR, files, fs)).rejects.toThrow(
      `Refusing to overwrite existing fixtures: ${existing}`,
    );
    expect(writes).toEqual([]);
    expect(mkdirs).toEqual([]);
  });
});
