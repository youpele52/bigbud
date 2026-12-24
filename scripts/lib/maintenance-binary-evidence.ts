import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

interface MaintenanceBinaryEvidence {
  readonly schemaVersion: 1;
  readonly binary: string;
  readonly targetTriple: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export function maintenanceBinaryFileEvidence(binaryPath: string) {
  const bytes = readFileSync(binaryPath);
  return {
    sizeBytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

export function writeMaintenanceBinaryEvidence(binaryPath: string, targetTriple: string): void {
  const evidence: MaintenanceBinaryEvidence = {
    schemaVersion: 1,
    binary: basename(binaryPath),
    targetTriple,
    ...maintenanceBinaryFileEvidence(binaryPath),
  };
  writeFileSync(
    join(dirname(binaryPath), "artifact-manifest.json"),
    `${JSON.stringify(evidence, null, 2)}\n`,
  );
}

export function verifyMaintenanceBinaryEvidence(binaryPath: string): MaintenanceBinaryEvidence {
  const manifest = JSON.parse(
    readFileSync(join(dirname(binaryPath), "artifact-manifest.json"), "utf8"),
  ) as Partial<MaintenanceBinaryEvidence>;
  const actual = maintenanceBinaryFileEvidence(binaryPath);
  if (
    manifest.schemaVersion !== 1 ||
    manifest.binary !== basename(binaryPath) ||
    typeof manifest.targetTriple !== "string" ||
    !Number.isSafeInteger(manifest.sizeBytes) ||
    manifest.sizeBytes !== actual.sizeBytes ||
    typeof manifest.sha256 !== "string" ||
    manifest.sha256 !== actual.sha256
  ) {
    throw new Error(`Native maintenance artifact evidence does not match ${binaryPath}`);
  }
  return manifest as MaintenanceBinaryEvidence;
}
