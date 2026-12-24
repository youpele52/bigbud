import * as FSP from "node:fs/promises";
import * as Path from "node:path";

import { cuaDriverContractReadme } from "./verify-cua-driver-contract.paths.ts";
import type { CuaDriverContractCaptures } from "./verify-cua-driver-contract.sequence.ts";

export const CONTRACT_README_NAME = "README.md";

/** Every file one capture produces, so record pre-checks and writes can never disagree. */
export function contractFixtureNames(platform: string) {
  return {
    manifest: "manifest.json",
    toolsList: "tools-list.json",
    health: `health-report.${platform}.json`,
    permissions: `check-permissions.${platform}.json`,
    outcomes: "action-outcomes.json",
    readme: CONTRACT_README_NAME,
  } as const;
}

/** File access injected so tests can prove which mode writes. */
export interface ContractFixtureFs {
  /** `null` when the file does not exist. */
  readonly readFile: (path: string) => Promise<string | null>;
  readonly exists: (path: string) => Promise<boolean>;
  readonly mkdir: (path: string) => Promise<void>;
  /** Must fail when `path` already exists. */
  readonly writeNewFile: (path: string, content: string) => Promise<void>;
}

export const nodeContractFixtureFs: ContractFixtureFs = {
  readFile: async (path) => {
    try {
      return await FSP.readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  },
  exists: async (path) => (await nodeContractFixtureFs.readFile(path)) !== null,
  mkdir: async (path) => {
    await FSP.mkdir(path, { recursive: true });
  },
  writeNewFile: (path, content) => FSP.writeFile(path, content, { flag: "wx" }),
};

const PID_KEYS: ReadonlySet<string> = new Set([
  "pid",
  "responsible_ppid",
  "parent_pid",
  "parent_process_id",
]);

/**
 * Replace run-specific paths, session names and PIDs so captures are comparable.
 * Only numeric PID values are redacted: a `pid` schema property (an object in
 * `tools/list`) is evidence and is kept.
 */
export function sanitizeContractFixture(
  value: unknown,
  privatePaths: ReadonlyArray<string>,
  key?: string,
): unknown {
  if (key !== undefined && PID_KEYS.has(key) && typeof value === "number") return 0;
  if (typeof value === "string") {
    let text = value;
    for (const path of privatePaths) text = text.replaceAll(path, "<TEMP_DIR>");
    return text
      .replace(/bigbud-contract-[0-9a-f-]{36}/g, "bigbud-contract-session")
      .replace(/bigbud-cua-contract-[0-9a-f-]{36}/g, "bigbud-cua-contract-endpoint");
  }
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeContractFixture(entry, privatePaths));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entry]) => [
        entryKey,
        sanitizeContractFixture(entry, privatePaths, entryKey),
      ]),
    );
  }
  return value;
}

export function buildContractFixtureFiles(input: {
  readonly version: string;
  readonly platform: string;
  readonly arch: string;
  readonly binaryVersion: string;
  readonly manifest: unknown;
  readonly artifactSha256: string;
  readonly captures: CuaDriverContractCaptures;
  readonly privatePaths: ReadonlyArray<string>;
}): ReadonlyMap<string, string> {
  const json = (value: unknown) =>
    `${JSON.stringify(sanitizeContractFixture(value, input.privatePaths), null, 2)}\n`;
  const { captures } = input;
  const names = contractFixtureNames(input.platform);
  return new Map([
    [
      names.manifest,
      json({
        version: input.binaryVersion,
        manifest: input.manifest,
        artifactSha256: input.artifactSha256,
      }),
    ],
    [names.toolsList, json(captures.toolsList)],
    [names.health, json(captures.health)],
    [names.permissions, json(captures.permissions)],
    [
      names.outcomes,
      json({
        startSession: captures.startSession,
        endSession: captures.endSession,
        denied: captures.denied,
      }),
    ],
    [names.readme, cuaDriverContractReadme(input.version, input.platform, input.arch)],
  ]);
}

function firstDifference(expected: string, actual: string): string {
  const expectedLines = expected.split("\n");
  const actualLines = actual.split("\n");
  const length = Math.max(expectedLines.length, actualLines.length);
  for (let index = 0; index < length; index += 1) {
    if (expectedLines[index] !== actualLines[index]) {
      return `line ${index + 1}: expected ${JSON.stringify(expectedLines[index] ?? "<eof>")}, got ${JSON.stringify(actualLines[index] ?? "<eof>")}`;
    }
  }
  return "contents differ";
}

/** Compare-only: reads the baseline, never writes. The README is provenance, not contract. */
export async function compareContractFixtures(
  directory: string,
  files: ReadonlyMap<string, string>,
  fs: Pick<ContractFixtureFs, "readFile">,
): Promise<{ readonly ok: boolean; readonly report: ReadonlyArray<string> }> {
  const report: Array<string> = [];
  for (const [name, content] of files) {
    if (name === CONTRACT_README_NAME) continue;
    const baseline = await fs.readFile(Path.join(directory, name));
    if (baseline === null) report.push(`MISSING BASELINE ${name}`);
    else if (baseline !== content)
      report.push(`MISMATCH ${name}: ${firstDifference(baseline, content)}`);
    else report.push(`OK ${name}`);
  }
  return { ok: report.every((line) => line.startsWith("OK ")), report };
}

/** Throws (before writing anything) when any target already exists. */
export async function assertContractRecordTargetsFree(
  directory: string,
  names: Iterable<string>,
  fs: Pick<ContractFixtureFs, "exists">,
): Promise<void> {
  const existing: Array<string> = [];
  for (const name of names) {
    const target = Path.join(directory, name);
    if (await fs.exists(target)) existing.push(target);
  }
  if (existing.length > 0) {
    throw new Error(`Refusing to overwrite existing fixtures: ${existing.join(", ")}`);
  }
}

/** Record mode: every file is created exclusively inside `directory`. */
export async function recordContractFixtures(
  directory: string,
  files: ReadonlyMap<string, string>,
  fs: ContractFixtureFs,
): Promise<ReadonlyArray<string>> {
  await assertContractRecordTargetsFree(directory, files.keys(), fs);
  await fs.mkdir(directory);
  const written: Array<string> = [];
  for (const [name, content] of files) {
    const target = Path.join(directory, name);
    await fs.writeNewFile(target, content);
    written.push(target);
  }
  return written;
}
