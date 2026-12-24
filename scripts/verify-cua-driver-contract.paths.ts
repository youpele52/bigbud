import * as Path from "node:path";

/** Historical fixture folder for one Driver: `scripts/fixtures/cua-driver/<version>`. */
export function cuaDriverContractFixtureDir(root: string, version: string): string {
  return Path.join(root, "scripts", "fixtures", "cua-driver", version);
}

/**
 * The only folder the harness compares against or records into:
 * `scripts/fixtures/cua-driver/<version>/<platform>-<arch>`. Files directly in
 * the version folder (the 0.9.1 captures and the 0.38.0 static fixtures) are
 * historical evidence and are never read or written by the harness.
 */
export function cuaDriverContractRecordDir(
  root: string,
  version: string,
  platform: string,
  arch: string,
): string {
  for (const segment of [version, platform, arch]) {
    if (!/^[0-9A-Za-z._]+$/.test(segment) || segment === "." || segment === "..") {
      throw new Error(`Invalid fixture path segment '${segment}'.`);
    }
  }
  return Path.join(cuaDriverContractFixtureDir(root, version), `${platform}-${arch}`);
}

export function cuaDriverContractReadme(version: string, platform: string, arch: string): string {
  return `# cua-driver ${version} contract (${platform}-${arch})\n\nCaptured by \`bun run scripts/verify-cua-driver-contract.ts --version ${version} --record\` on ${platform}/${arch}. The harness uses production release metadata, child environment, invocation arguments, policy bytes and the no-target policy probe.\n`;
}
