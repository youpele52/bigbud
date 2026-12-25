/**
 * Semantic version parsing and precedence for moment audiences, mirroring the
 * Rust `semver` crate as used by `crates/bigbud-moments` (strict SemVer 2.0,
 * numeric parts within u64, build metadata ignored for precedence). The
 * release-channel helpers in `../releaseChannel.ts` accept only bigbud's
 * release format, so they cannot serve arbitrary audience bounds.
 */

const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;
const U64_MAX = 18_446_744_073_709_551_615n;

export interface MomentSemver {
  readonly core: readonly [bigint, bigint, bigint];
  readonly prerelease: readonly string[];
}

export function parseMomentSemver(value: string): MomentSemver | undefined {
  const match = SEMVER.exec(value);
  if (!match) return undefined;
  const core = [BigInt(match[1]!), BigInt(match[2]!), BigInt(match[3]!)] as const;
  if (core.some((part) => part > U64_MAX)) return undefined;
  return { core, prerelease: match[4] === undefined ? [] : match[4].split(".") };
}

const isNumeric = (identifier: string) => /^\d+$/.test(identifier);

function compareIdentifiers(left: string, right: string): number {
  const leftNumeric = isNumeric(left);
  const rightNumeric = isNumeric(right);
  if (leftNumeric && rightNumeric) {
    const difference = BigInt(left) - BigInt(right);
    return difference === 0n ? 0 : difference < 0n ? -1 : 1;
  }
  if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
  return left < right ? -1 : left > right ? 1 : 0;
}

/** SemVer precedence: negative when `left` ranks below `right`, 0 when equal. */
export function compareMomentSemver(left: MomentSemver, right: MomentSemver): number {
  for (let index = 0; index < 3; index += 1) {
    const difference = left.core[index]! - right.core[index]!;
    if (difference !== 0n) return difference < 0n ? -1 : 1;
  }
  const a = left.prerelease;
  const b = right.prerelease;
  if (a.length === 0 || b.length === 0) return b.length - a.length;
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const difference = compareIdentifiers(a[index]!, b[index]!);
    if (difference !== 0) return difference;
  }
  return a.length - b.length;
}
