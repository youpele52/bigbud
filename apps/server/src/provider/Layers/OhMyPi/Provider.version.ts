import { compareReleaseVersions } from "@bigbud/shared/releaseChannel";

// The minimum is the stable build qualified for RPC v2, not a prediction of which
// future release contains upstream PR 23868. Keep compatibility and advice separate.
const minimum = "19.8.9";
export function requireSupportedOhMyPiVersion(version: string): void {
  if (!/^\d+\.\d+\.\d+$/.test(version) || compareReleaseVersions(version, minimum) < 0) {
    throw new Error(`oh-my-pi requires stable version ${minimum} or later for RPC support.`);
  }
}

export function ohMyPiVersionAdvisory(version: string): string | undefined {
  return version === minimum
    ? "Use 19.8.9 only with trusted projects. Git status checks can run commands from repository configuration."
    : undefined;
}
