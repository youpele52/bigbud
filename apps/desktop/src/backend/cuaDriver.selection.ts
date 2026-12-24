import * as Crypto from "node:crypto";

import type {
  DesktopComputerUseOperation,
  DesktopComputerUseReasonCode,
  DesktopComputerUseRuntimeSource,
} from "@bigbud/contracts/server/ipc.desktopComputerUse.ts";

/** Per-process salt: identities and revisions are only meaningful to this desktop session. */
const SESSION_SALT = Crypto.randomBytes(16).toString("hex");

export interface CuaDriverSelectionFacts {
  readonly platformSupported: boolean;
  readonly source: DesktopComputerUseRuntimeSource;
  readonly binaryPath: string | null;
  /** The release install metadata names (`verifiedVersion`), else the recorded version. */
  readonly version: string | null;
  readonly policySha256: string | null;
  /** The exact release this build installs. */
  readonly target: string;
  /** Manifest, policy digest and identity validated for the selected runtime. */
  readonly validated: boolean;
  /** Validation failed on the policy digest (never a reason to widen permissions). */
  readonly policyMismatch: boolean;
  readonly daemonState: "stopped" | "starting" | "ready" | "restarting" | "degraded";
  readonly daemonRepairRequired: boolean;
  readonly daemonRetired: boolean;
  /** A validated generation exists to fall back to if an update fails. */
  readonly rollbackAvailable: boolean;
  readonly hostBundleId: string;
  /** Daemon incarnation (runtime generation and PID); rotates on every respawn. */
  readonly incarnation: string | null;
}

function releaseParts(version: string): number[] {
  return version.split(".").map((part) => Number.parseInt(part, 10) || 0);
}

/** `true` only when `target` is a strictly newer release than `current`. */
export function isForwardRelease(current: string, target: string): boolean {
  const [a, b] = [releaseParts(current), releaseParts(target)];
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (b[index] ?? 0) - (a[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

export function cuaDriverReasonCode(facts: CuaDriverSelectionFacts): DesktopComputerUseReasonCode {
  if (!facts.platformSupported) return "unsupported-platform";
  if (facts.source === "missing") return "missing";
  if (facts.daemonRetired) return "retired";
  if (!facts.validated) {
    if (facts.source === "bundled") return "bundled-damaged";
    return facts.policyMismatch ? "policy-mismatch" : "incompatible";
  }
  if (facts.daemonState === "starting" || facts.daemonState === "restarting") return "starting";
  if (facts.daemonState === "stopped") return "daemon-stopped";
  if (facts.source === "system") return "system-runtime";
  if (facts.daemonState === "degraded") {
    return facts.daemonRepairRequired ? "degraded" : "access-needed";
  }
  if (
    facts.source === "managed" &&
    facts.version &&
    isForwardRelease(facts.version, facts.target)
  ) {
    return "outdated";
  }
  return "ready";
}

/**
 * The one managed operation allowed now. Install only a confirmed missing runtime; update only
 * a known, older managed release with a rollback available (never a downgrade); repair only a
 * same-version or unrecorded managed install with a fault reinstalling can address. Bundled
 * and system runtimes are never replaced.
 */
export function cuaDriverPermittedOperation(
  facts: CuaDriverSelectionFacts,
): DesktopComputerUseOperation {
  if (!facts.platformSupported) return "none";
  if (facts.source === "missing") return "install";
  if (facts.source !== "managed") return "none";
  // Reinstalling an unrecorded release is a version change of unknown direction: never a
  // repair, and never an update without a known, older version to roll back to.
  if (facts.version === null) return "none";
  if (facts.version !== facts.target) {
    return isForwardRelease(facts.version, facts.target) && facts.rollbackAvailable
      ? "update"
      : "none";
  }
  const reason = cuaDriverReasonCode(facts);
  return reason === "incompatible" ||
    reason === "policy-mismatch" ||
    reason === "retired" ||
    reason === "daemon-stopped" ||
    reason === "degraded"
    ? "repair"
    : "none";
}

function digest(parts: ReadonlyArray<string | number | boolean | null>): string {
  return Crypto.createHash("sha256")
    .update([SESSION_SALT, ...parts.map((part) => String(part))].join("\u0000"))
    .digest("hex")
    .slice(0, 24);
}

/** Bound to the session, selection, version, target, digest, operation and rollback. */
export function cuaDriverSelectionRevision(facts: CuaDriverSelectionFacts): string {
  return digest([
    "selection",
    facts.source,
    facts.binaryPath,
    facts.version,
    facts.policySha256,
    facts.target,
    cuaDriverPermittedOperation(facts),
    facts.rollbackAvailable,
  ]);
}

/** Live runtime identity; `null` without a running, unretired daemon. */
export function cuaDriverRuntimeId(facts: CuaDriverSelectionFacts): string | null {
  const live = facts.daemonState === "ready" || facts.daemonState === "degraded";
  if (!live || facts.daemonRetired || facts.incarnation === null || !facts.binaryPath) return null;
  return digest([
    "runtime",
    facts.hostBundleId,
    facts.binaryPath,
    facts.policySha256,
    facts.incarnation,
  ]);
}
