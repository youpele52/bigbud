import type {
  CuaDriverReleaseArtifact,
  CuaDriverReleaseTable,
  CuaDriverRuntimeArch,
  CuaDriverRuntimePlatform,
} from "./release.types.ts";
import { CUA_DRIVER_0_9_1_ARTIFACTS } from "./release.v0_9_1.ts";
import { CUA_DRIVER_0_38_0_ARTIFACTS } from "./release.v0_38_0.ts";
import { CUA_DRIVER_0_76_3_ARTIFACTS } from "./release.v0_76_3.ts";

/**
 * The bundled/download default, not a runtime compatibility requirement.
 * Flipping it selects that release's table only: the public contract
 * profile stays `legacy` (`@bigbud/shared/computer-use/selection`) and the
 * supervised gate stays closed.
 *
 * 0.76.3 is the upgrade candidate: its table resolves for typed qualification
 * and rollback tests, but it is never the pin until every release gate passes.
 */
export type CuaDriverKnownVersion = "0.9.1" | "0.38.0" | "0.76.3";
export const CUA_DRIVER_VERSION: CuaDriverKnownVersion = "0.38.0";
export const CUA_DRIVER_REPOSITORY = "trycua/cua";
export const CUA_DRIVER_RELEASE_TAG = cuaDriverReleaseTag(CUA_DRIVER_VERSION);

export function cuaDriverReleaseTag(version: CuaDriverKnownVersion): string {
  return `cua-driver-rs-v${version}`;
}

export type {
  CuaDriverReleaseArtifact,
  CuaDriverRuntimeArch,
  CuaDriverRuntimePlatform,
} from "./release.types.ts";

const RELEASES: Readonly<Record<CuaDriverKnownVersion, CuaDriverReleaseTable>> = {
  "0.9.1": CUA_DRIVER_0_9_1_ARTIFACTS,
  "0.38.0": CUA_DRIVER_0_38_0_ARTIFACTS,
  "0.76.3": CUA_DRIVER_0_76_3_ARTIFACTS,
};

export class CuaDriverArtifactUnverifiedError extends Error {
  constructor(version: string, platform: string, arch: string) {
    super(`No verified Cua Driver ${version} artifact exists for ${platform}-${arch}.`);
  }
}

export function resolveCuaDriverReleaseArtifactFor(
  version: CuaDriverKnownVersion,
  platform: CuaDriverRuntimePlatform,
  arch: CuaDriverRuntimeArch,
): CuaDriverReleaseArtifact {
  // Indexed defensively: callers can reach this with unchecked runtime strings.
  const releases = RELEASES as Readonly<Record<string, CuaDriverReleaseTable | undefined>>;
  const table = Object.hasOwn(releases, version) ? releases[version] : undefined;
  const targets = table && Object.hasOwn(table, platform) ? table[platform] : undefined;
  const artifact = targets && Object.hasOwn(targets, arch) ? targets[arch] : null;
  if (!artifact) throw new CuaDriverArtifactUnverifiedError(version, platform, arch);
  return artifact;
}

export function resolveCuaDriverReleaseArtifact(
  platform: CuaDriverRuntimePlatform,
  arch: CuaDriverRuntimeArch,
): CuaDriverReleaseArtifact {
  return resolveCuaDriverReleaseArtifactFor(CUA_DRIVER_VERSION, platform, arch);
}

/** `version` defaults to the pin; pass it when resolving another release's artifact. */
export function cuaDriverReleaseUrl(
  artifact: CuaDriverReleaseArtifact,
  version: CuaDriverKnownVersion = CUA_DRIVER_VERSION,
): string {
  return `https://github.com/${CUA_DRIVER_REPOSITORY}/releases/download/${cuaDriverReleaseTag(version)}/${artifact.archiveName}`;
}

/**
 * One release choice carried as a unit, so the version, tag, archive and URL
 * can never disagree. Production composes it from the static pin only; typed
 * qualification and rollback tests may compose any known version.
 */
export interface CuaDriverReleaseSelection {
  readonly version: CuaDriverKnownVersion;
  readonly tag: string;
  readonly artifact: CuaDriverReleaseArtifact;
  readonly url: string;
}

export function selectCuaDriverRelease(
  version: CuaDriverKnownVersion,
  platform: CuaDriverRuntimePlatform,
  arch: CuaDriverRuntimeArch,
): CuaDriverReleaseSelection {
  const artifact = resolveCuaDriverReleaseArtifactFor(version, platform, arch);
  return Object.freeze({
    version,
    tag: cuaDriverReleaseTag(version),
    artifact,
    url: cuaDriverReleaseUrl(artifact, version),
  });
}
