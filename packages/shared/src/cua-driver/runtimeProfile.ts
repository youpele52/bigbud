import {
  cuaDriverReleaseProfile,
  findCuaDriverReleaseProfile,
  type CuaDriverPolicyProfile,
  type CuaDriverReleaseProfile,
} from "./policyProfile.ts";

/**
 * Backend env key carrying the verified release whose profile the desktop
 * selected. Only the version crosses: policy bytes, paths and command
 * overrides never do. Absent means an unverified runtime on the strict
 * legacy (policy v1) path.
 */
export const CUA_DRIVER_RELEASE_PROFILE_KEY = "BIGBUD_CUA_RELEASE_PROFILE";

/**
 * Releases reviewed against native evidence (live MCP schemas and CLI). Every
 * other release, including the 0.76.3 candidate, is validated strictly at each
 * handshake and has its CLI probed.
 */
export const CUA_DRIVER_REVIEWED_VERSIONS: ReadonlySet<string> = new Set(["0.9.1", "0.38.0"]);

const LEGACY_POLICY = cuaDriverReleaseProfile("0.38.0").policy;

export interface CuaDriverRuntimeIdentity {
  /** Version from verified install metadata (bundled pin or managed pointer); `null` when unknown. */
  readonly expectedVersion: string | null;
  /** `binary_version` reported by the executable's `manifest` command. */
  readonly reportedVersion: string;
  /** SHA-256 of the exact policy bytes the runtime loads; `null` without a policy. */
  readonly policySha256: string | null;
}

export interface CuaDriverRuntimeProfile {
  /** The verified release, or `null` for a runtime kept on the strict legacy path. */
  readonly release: CuaDriverReleaseProfile | null;
  readonly policy: CuaDriverPolicyProfile;
  /** Validate protocol and tool schemas at every handshake, not only at install. */
  readonly strictMcp: boolean;
  /** Strict checks also reject any advertised tool outside the allowlist. */
  readonly exclusiveMcp: boolean;
}

function unverifiedProfile(strictMcp: boolean): CuaDriverRuntimeProfile {
  return Object.freeze({ release: null, policy: LEGACY_POLICY, strictMcp, exclusiveMcp: false });
}

function verifiedProfile(release: CuaDriverReleaseProfile): CuaDriverRuntimeProfile {
  return Object.freeze({
    release,
    policy: release.policy,
    strictMcp: !CUA_DRIVER_REVIEWED_VERSIONS.has(release.version),
    exclusiveMcp: release.advertisesOnlyAllowlist,
  });
}

function expectedRelease(expectedVersion: string): CuaDriverReleaseProfile {
  const release = findCuaDriverReleaseProfile(expectedVersion);
  if (!release) {
    throw new Error(`Computer Use runtime version ${expectedVersion} is not a supported release.`);
  }
  return release;
}

/**
 * Check the policy bytes before the runtime is executed at all: the digest
 * allowed for the expected release, or policy v1 when no install metadata
 * names one. A policy-less runtime is only accepted on the unverified path.
 */
export function assertCuaDriverPolicyDigest(
  expectedVersion: string | null,
  policySha256: string | null,
): void {
  if (expectedVersion === null) {
    if (policySha256 !== null && policySha256 !== LEGACY_POLICY.sha256) {
      throw new Error("Computer Use runtime policy does not match the pinned policy digest.");
    }
    return;
  }
  const release = expectedRelease(expectedVersion);
  if (policySha256 !== release.policy.sha256) {
    throw new Error(
      `Computer Use runtime policy does not match the policy allowed for ${release.version}.`,
    );
  }
}

/**
 * Select a profile from verified identity. With install metadata, the
 * reported version and the policy digest must both match that release
 * exactly. Without it (legacy `bin/` or PATH binaries) the runtime keeps
 * policy v1 and is never trusted as a newer release because of the version
 * it reports: a candidate binary there fails the v1 tool inventory.
 */
export function selectCuaDriverRuntimeProfile(
  identity: CuaDriverRuntimeIdentity,
): CuaDriverRuntimeProfile {
  assertCuaDriverPolicyDigest(identity.expectedVersion, identity.policySha256);
  if (identity.expectedVersion === null) {
    return unverifiedProfile(!CUA_DRIVER_REVIEWED_VERSIONS.has(identity.reportedVersion));
  }
  const release = expectedRelease(identity.expectedVersion);
  if (identity.reportedVersion !== release.version) {
    throw new Error(
      `Computer Use runtime reports version ${identity.reportedVersion}, expected ${release.version}.`,
    );
  }
  return verifiedProfile(release);
}

/** Env entries that hand the selected profile to the backend. */
export function cuaDriverRuntimeProfileEnvironment(
  profile: CuaDriverRuntimeProfile,
): Record<string, string> {
  return profile.release ? { [CUA_DRIVER_RELEASE_PROFILE_KEY]: profile.release.version } : {};
}

/**
 * The profile a client must enforce, read from the env the desktop handed
 * over. Absent means the strict legacy path (standalone servers keep their
 * behaviour); an unrecognised value fails closed rather than guessing.
 */
export function cuaDriverRuntimeProfileFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): CuaDriverRuntimeProfile {
  const forcedStrict = environment.BIGBUD_CUA_VALIDATE_MCP === "1";
  const value = environment[CUA_DRIVER_RELEASE_PROFILE_KEY]?.trim();
  if (!value) return unverifiedProfile(forcedStrict);
  const release = findCuaDriverReleaseProfile(value);
  if (!release) {
    throw new Error(`Computer Use runtime profile ${JSON.stringify(value)} is not supported.`);
  }
  const profile = verifiedProfile(release);
  return forcedStrict && !profile.strictMcp
    ? Object.freeze({ ...profile, strictMcp: true })
    : profile;
}
