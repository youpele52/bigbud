/**
 * Antigravity CLI version gates (plan D6), platform claim (D8) and session `_meta`.
 *
 * Adapted from upstream t3code `acp/AntigravityConfig.ts` (version parsing and comparison) and
 * `acp/AntigravityAcpSupport.ts` (`antigravitySessionMeta`). bigbud refuses anything older than
 * the first CLI with eager MCP, so the upstream 1.3–1.5.25 branches are not carried over.
 *
 * @module AntigravityAcpSupport.version
 */
import type * as EffectAcpSchema from "effect-acp/schema";

export type AntigravityVersion = readonly [number, number, number];

/** First CLI with eager client MCP servers through `_meta.antigravity.eagerMcpServers`. */
export const ANTIGRAVITY_MINIMUM_VERSION: AntigravityVersion = [1, 5, 26];
/** 1.5.30 fixed ignored permission rules; older supported versions get a warning. */
export const ANTIGRAVITY_RECOMMENDED_VERSION: AntigravityVersion = [1, 5, 30];
/** Newest CLI the qualification (docs/validation/antigravity-acp-qualification-*.md) exercised. */
export const ANTIGRAVITY_TESTED_UP_TO_VERSION: AntigravityVersion = [1, 6, 1];
/** Platforms the qualification exercised (D8). */
export const ANTIGRAVITY_CLAIMED_PLATFORMS: ReadonlyArray<NodeJS.Platform> = ["darwin"];

/** `1.6.1`, `v1.5.30`, `agy 1.6.1` or the ACP server's `agy_acp_server_1.1.1`. */
export function parseAntigravityVersion(
  version: string | null | undefined,
): AntigravityVersion | undefined {
  const match = /(?:^|[\s/])(?:v|agy_acp_server_)?(\d+)\.(\d+)\.(\d+)/.exec(
    ` ${version?.trim() ?? ""}`,
  );
  return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareAntigravityVersions(
  left: AntigravityVersion,
  right: AntigravityVersion,
): number {
  for (let index = 0; index < 3; index++) {
    const difference = left[index]! - right[index]!;
    if (difference !== 0) return difference;
  }
  return 0;
}

export function formatAntigravityVersion(version: AntigravityVersion): string {
  return version.join(".");
}

export type AntigravityVersionSupport =
  | { readonly status: "unknown"; readonly message: string }
  | { readonly status: "unsupported"; readonly version: string; readonly message: string }
  | { readonly status: "outdated"; readonly version: string; readonly message: string }
  | { readonly status: "untested"; readonly version: string; readonly message: string }
  | { readonly status: "supported"; readonly version: string };

/** D6: refuse below 1.5.26, warn below 1.5.30, warn above the tested-up-to version. */
export function classifyAntigravityVersion(
  versionText: string | null | undefined,
): AntigravityVersionSupport {
  const parsed = parseAntigravityVersion(versionText);
  if (parsed === undefined) {
    return {
      status: "unknown",
      message: "The Antigravity CLI version could not be read from `agy --version`.",
    };
  }
  const version = formatAntigravityVersion(parsed);
  if (compareAntigravityVersions(parsed, ANTIGRAVITY_MINIMUM_VERSION) < 0) {
    return {
      status: "unsupported",
      version,
      message: `Antigravity CLI ${version} is too old. bigbud needs ${formatAntigravityVersion(ANTIGRAVITY_MINIMUM_VERSION)} or newer; run \`agy update\` or reinstall it.`,
    };
  }
  if (compareAntigravityVersions(parsed, ANTIGRAVITY_RECOMMENDED_VERSION) < 0) {
    return {
      status: "outdated",
      version,
      message: `Antigravity CLI ${version} may ignore permission rules. Update to ${formatAntigravityVersion(ANTIGRAVITY_RECOMMENDED_VERSION)} or newer.`,
    };
  }
  if (compareAntigravityVersions(parsed, ANTIGRAVITY_TESTED_UP_TO_VERSION) > 0) {
    return {
      status: "untested",
      version,
      message: `Antigravity CLI ${version} is not yet tested with bigbud (tested up to ${formatAntigravityVersion(ANTIGRAVITY_TESTED_UP_TO_VERSION)}).`,
    };
  }
  return { status: "supported", version };
}

/** D8: undefined on a claimed platform, otherwise the warning shown on the provider card. */
export function antigravityPlatformWarning(
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  return ANTIGRAVITY_CLAIMED_PLATFORMS.includes(platform)
    ? undefined
    : "Antigravity is untested on this platform in bigbud; only macOS has been verified.";
}

/**
 * `_meta` for `session/new` and `session/resume`: the bigbud MCP servers named here are exposed
 * to the model directly rather than through `call_mcp_tool`. Older agents get no `_meta`.
 */
export function antigravitySessionMeta(
  initializeResult: Pick<EffectAcpSchema.InitializeResponse, "agentInfo">,
  eagerMcpServers: ReadonlyArray<string>,
): Record<string, unknown> | undefined {
  const version = parseAntigravityVersion(initializeResult.agentInfo?.version);
  if (
    eagerMcpServers.length === 0 ||
    version === undefined ||
    compareAntigravityVersions(version, ANTIGRAVITY_MINIMUM_VERSION) < 0
  ) {
    return undefined;
  }
  return { antigravity: { eagerMcpServers: [...eagerMcpServers] } };
}
