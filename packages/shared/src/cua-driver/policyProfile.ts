import {
  CUA_DRIVER_DENIED_TOOLS,
  CUA_DRIVER_POLICY_SHA256,
  CUA_DRIVER_POLICY_VERSION,
  CUA_DRIVER_POLICY_YAML,
  CUA_DRIVER_REQUIRED_TOOLS,
  renderCuaDriverPolicyYaml,
} from "./policy.ts";
import { cuaDriverHonoursCursorTheme } from "./cursorTheme.ts";
import { cuaDriverHonoursPidFile } from "./invocation.ts";
import type { CuaDriverKnownVersion } from "./release.ts";

/**
 * Policy FILE versions. `2` is unrelated to the public computer-use V2
 * contract or the supervised gate: it only names a different allowlist.
 */
export type CuaDriverPolicyFileVersion = "1" | "2";

export interface CuaDriverPolicyProfile {
  readonly version: CuaDriverPolicyFileVersion;
  /** Exactly the allowlist; every tool bigbud requires the runtime to advertise. */
  readonly requiredTools: ReadonlyArray<string>;
  readonly deniedTools: ReadonlyArray<string>;
  readonly yaml: string;
  readonly sha256: string;
}

/** One immutable, per-release record selected by verified runtime identity. */
export interface CuaDriverReleaseProfile {
  readonly version: CuaDriverKnownVersion;
  readonly policy: CuaDriverPolicyProfile;
  readonly honoursPidFile: boolean;
  readonly honoursCursorTheme: boolean;
  /**
   * With bigbud's policy loaded, `tools/list` advertises exactly the allowlist, so any
   * other tool is rejected at the handshake. Set only from native evidence: the
   * 0.76.3 darwin-arm64 capture of 2026-12-18 listed exactly the 15 policy v2 tools.
   */
  readonly advertisesOnlyAllowlist: boolean;
}

/** 0.9.1 and 0.38.0: unchanged bytes and digest; old files are never rewritten. */
const POLICY_V1: CuaDriverPolicyProfile = Object.freeze({
  version: CUA_DRIVER_POLICY_VERSION as "1",
  requiredTools: Object.freeze([...CUA_DRIVER_REQUIRED_TOOLS]),
  deniedTools: Object.freeze([...CUA_DRIVER_DENIED_TOOLS]),
  yaml: CUA_DRIVER_POLICY_YAML,
  sha256: CUA_DRIVER_POLICY_SHA256,
});

/**
 * 0.76.3 candidate: v1 minus the removed `get_session_state` and the
 * deprecated native `get_accessibility_tree` (the public accessibility action
 * is served through another read path). Every denial is preserved and no
 * newly available upstream tool (`get_session`, `escalate_session`, ...) is
 * added. The digest is asserted against the rendered bytes in tests.
 */
const V2_REMOVED_TOOLS: ReadonlySet<string> = new Set([
  "get_session_state",
  "get_accessibility_tree",
]);
const V2_REQUIRED_TOOLS = Object.freeze(
  CUA_DRIVER_REQUIRED_TOOLS.filter((tool) => !V2_REMOVED_TOOLS.has(tool)),
);
const POLICY_V2: CuaDriverPolicyProfile = Object.freeze({
  version: "2",
  requiredTools: V2_REQUIRED_TOOLS,
  deniedTools: Object.freeze([...CUA_DRIVER_DENIED_TOOLS]),
  yaml: renderCuaDriverPolicyYaml(V2_REQUIRED_TOOLS, CUA_DRIVER_DENIED_TOOLS),
  sha256: "3eeb0e0e899709c69a75abb7eff60bd3ab5f8ae1796c4262da12ae5e5136a036",
});

function releaseProfile(
  version: CuaDriverKnownVersion,
  policy: CuaDriverPolicyProfile,
  advertisesOnlyAllowlist = false,
): CuaDriverReleaseProfile {
  return Object.freeze({
    version,
    policy,
    honoursPidFile: cuaDriverHonoursPidFile(version),
    honoursCursorTheme: cuaDriverHonoursCursorTheme(version),
    advertisesOnlyAllowlist,
  });
}

const PROFILES: Readonly<Record<CuaDriverKnownVersion, CuaDriverReleaseProfile>> = Object.freeze({
  "0.9.1": releaseProfile("0.9.1", POLICY_V1),
  "0.38.0": releaseProfile("0.38.0", POLICY_V1),
  "0.76.3": releaseProfile("0.76.3", POLICY_V2, true),
});

/** The profile for a known release. Callers must first verify the runtime is that release. */
export function cuaDriverReleaseProfile(version: CuaDriverKnownVersion): CuaDriverReleaseProfile {
  return PROFILES[version];
}

/**
 * Look up a profile for a version taken from VERIFIED identity only: the
 * install manifest, pointer and archive hash of a managed generation, or the
 * typed release pin. A version a binary merely reports is never enough to
 * select a profile. `null` for anything not listed, including prototype keys.
 */
export function findCuaDriverReleaseProfile(
  verifiedVersion: string,
): CuaDriverReleaseProfile | null {
  const version = verifiedVersion;
  return Object.hasOwn(PROFILES, version) ? PROFILES[version as CuaDriverKnownVersion] : null;
}

/**
 * The allowed (verified version, policy digest) pair; a mismatch never widens
 * to another profile. Same verified-identity rule as above.
 */
export function isCuaDriverAllowedPolicyPair(
  verifiedVersion: string,
  policySha256: string,
): boolean {
  return findCuaDriverReleaseProfile(verifiedVersion)?.policy.sha256 === policySha256;
}
