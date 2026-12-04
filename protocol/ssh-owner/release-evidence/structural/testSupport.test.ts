import { describe, expect, it } from "vitest";

import { parseAllowlist, type Allowlist } from "./allowlist.ts";
import { checkStructural } from "./check.ts";
import type { SourceFile } from "./rules.ts";
import { isTestSupportPath, productImportedTestSupport } from "./testSupport.ts";

const empty: Allowlist = { version: 1, entries: [] };
const file = (path: string, content: string): SourceFile => ({ path, content });
const dir = "apps/server/src/ssh";
const launch = 'export const run = () => spawn("ssh", ["host"]);';
const support = file(`${dir}/sshPicker.loopback.fixture.ts`, launch);
const keygen = file(`${dir}/server.sshOwnerBaseline.fixture.ts`, 'execFile("ssh-keygen", []);');
const product = file(`${dir}/sshPicker.ts`, launch);
const testImporter = file(
  `${dir}/sshPicker.loopback.test.ts`,
  'import { run } from "./sshPicker.loopback.fixture.ts";',
);
const productImporter = file(
  `${dir}/sshPickerProduct.ts`,
  'import { run } from "./sshPicker.loopback.fixture";',
);
const paths = (files: readonly { path: string }[]) => files.map((entry) => entry.path);

describe("test-support classification (R1)", () => {
  it.each([
    "a/Foo.fixture.ts",
    "a/Foo.fixtures.ts",
    "a/Foo.testUtils.ts",
    "a/Foo.test.helpers.ts",
    "a/Foo.testInputs.ts",
    "a/Foo.preload.ts",
    "a/Foo.fixture.linux.sandbox.ts",
    "a/Foo.profile.testUtils.tsx",
  ])("classifies %s as test support", (path) => {
    expect(isTestSupportPath(path)).toBe(true);
  });

  it.each([
    "a/Foo.ts",
    "a/fixture.ts",
    "a/Foo.fixtureNames.ts",
    "a/Foo.helpers.ts",
    "a/Foo.test.ts",
    "a/Foo.fixture.rs",
  ])("does not classify %s as test support", (path) => {
    expect(isTestSupportPath(path)).toBe(false);
  });

  it("follows product imports through support files but not test imports", () => {
    const inner = file(`${dir}/inner.testUtils.ts`, launch);
    const outer = file(`${dir}/outer.fixture.ts`, 'export * from "./inner.testUtils.js";');
    const root = file(`${dir}/root.ts`, 'const m = await import("./outer.fixture");');
    expect([...productImportedTestSupport([inner, outer, root])].toSorted()).toEqual([
      inner.path,
      outer.path,
    ]);
    expect(productImportedTestSupport([inner, outer, testImporter]).size).toBe(0);
    const commented = file(`${dir}/root.ts`, '// import "./outer.fixture";');
    expect(productImportedTestSupport([outer, commented]).size).toBe(0);
  });
});

describe("structural report with an import context (R1)", () => {
  it("skips a test-support file that only tests import", () => {
    const result = checkStructural([support, keygen], empty, { importContext: [testImporter] });
    expect(paths(result.testSupportSkipped)).toEqual([support.path, keygen.path]);
    expect(result.scanned).toEqual([]);
    expect(result.summary).toMatchObject({ files: 0, testSupportSkipped: 2, violations: 0 });
    // The skip is a classification, not an allowlist entry: U9 still holds.
    expect(() =>
      parseAllowlist({
        version: 1,
        entries: [
          { path: keygen.path, rule: 1, symbol: "ssh-keygen", reason: "x", reference: "y" },
        ],
      }),
    ).toThrow(/U9/);
  });

  it("still scans a test-support file that product code imports", () => {
    const result = checkStructural([support], empty, {
      importContext: [testImporter, productImporter],
    });
    expect(result.testSupportSkipped).toEqual([]);
    expect(paths(result.scanned)).toEqual([support.path]);
    expect(result.scanned[0]?.findings).toMatchObject([{ rule: 1, symbol: "ssh", allowed: false }]);
    expect(result.status).toBe("structural-violations");
  });

  it("sees a product importer among the scan inputs", () => {
    const result = checkStructural([support, productImporter], empty, { importContext: [] });
    expect(paths(result.scanned)).toEqual([support.path, productImporter.path]);
  });

  it("still scans product files", () => {
    const result = checkStructural([product], empty, { importContext: [testImporter] });
    expect(paths(result.scanned)).toEqual([product.path]);
    expect(result.summary).toMatchObject({ testSupportSkipped: 0, violations: 1 });
  });

  it("skips nothing without an import context", () => {
    const result = checkStructural([support], empty);
    expect(result.testSupportSkipped).toEqual([]);
    expect(result.summary.violations).toBe(1);
  });
});
