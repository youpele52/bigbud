import { createHash } from "node:crypto";

import { digest, token } from "../cutover/evidence.ts";
import { allowFinding, type Allowlist } from "./allowlist.ts";
import { scanFile, type Finding, type SourceFile } from "./rules.ts";
import { isTestSupportPath, productImportedTestSupport } from "./testSupport.ts";

export interface ReportedFinding extends Finding {
  readonly allowed: boolean;
  readonly reason?: string;
  readonly reference?: string;
}

export interface ScannedFile {
  readonly id: string;
  readonly path: string;
  readonly sha256: string;
  readonly findings: readonly ReportedFinding[];
}

export interface SkippedFile {
  readonly path: string;
  readonly sha256: string;
}

export interface StructuralOptions {
  /**
   * Files read only to find importers of test-support modules (R1). Without
   * it, no test-support file is skipped: the exclusion needs a known context.
   */
  readonly importContext?: readonly SourceFile[];
}

export interface StructuralReport {
  readonly kind: "ssh-owner-structural-report-v1";
  readonly status: "structural-conform" | "structural-violations";
  /** A pass is source-shape only. Indirect launches are outside this tool. */
  readonly structuralOnly: true;
  readonly s4Accepted: false;
  readonly scanned: readonly ScannedFile[];
  /** Test-support files skipped under R1: support-named and not product-imported. */
  readonly testSupportSkipped: readonly SkippedFile[];
  readonly summary: {
    readonly files: number;
    readonly testSupportSkipped: number;
    readonly findings: number;
    readonly allowed: number;
    readonly violations: number;
  };
}

const pathDigest = (path: string) => createHash("sha256").update(path, "utf8").digest("hex");
const contentDigest = (file: SourceFile) =>
  digest(createHash("sha256").update(file.content, "utf8").digest("hex"));

function skippedSupport(files: readonly SourceFile[], options: StructuralOptions) {
  if (options.importContext === undefined) return new Set<string>();
  const graph = new Map<string, SourceFile>();
  for (const file of [...options.importContext, ...files]) graph.set(file.path, file);
  const imported = productImportedTestSupport([...graph.values()]);
  return new Set(
    files
      .filter((file) => isTestSupportPath(file.path) && !imported.has(file.path))
      .map((file) => file.path),
  );
}

const findingKey = (finding: Finding) =>
  `${finding.rule}:${finding.path}:${finding.line}:${finding.symbol}`;

export function checkStructural(
  files: readonly SourceFile[],
  allowlist: Allowlist,
  options: StructuralOptions = {},
): StructuralReport {
  const seen = new Set<string>();
  const scanned: ScannedFile[] = [];
  const skip = skippedSupport(files, options);
  const testSupportSkipped: SkippedFile[] = [];
  let allowedCount = 0;
  let violations = 0;
  for (const file of files) {
    if (skip.has(file.path)) {
      testSupportSkipped.push({ path: file.path, sha256: contentDigest(file) });
      continue;
    }
    const findings: ReportedFinding[] = [];
    for (const finding of scanFile(file)) {
      const key = findingKey(finding);
      if (seen.has(key)) continue;
      seen.add(key);
      const allowed = allowFinding(allowlist, finding);
      if (allowed) allowedCount += 1;
      else violations += 1;
      findings.push({
        ...finding,
        allowed: allowed !== undefined,
        ...(allowed ? { reason: allowed.reason, reference: allowed.reference } : {}),
      });
    }
    scanned.push({
      id: token(pathDigest(file.path).slice(0, 24)),
      path: file.path,
      sha256: contentDigest(file),
      findings,
    });
  }
  return {
    kind: "ssh-owner-structural-report-v1",
    status: violations === 0 ? "structural-conform" : "structural-violations",
    structuralOnly: true,
    s4Accepted: false,
    scanned,
    testSupportSkipped,
    summary: {
      files: scanned.length,
      testSupportSkipped: testSupportSkipped.length,
      findings: allowedCount + violations,
      allowed: allowedCount,
      violations,
    },
  };
}
