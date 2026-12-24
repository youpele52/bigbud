/**
 * Builds Antigravity provider snapshots from the probe, version gate, sign-in state and catalog.
 *
 * Each failure state has its own message (missing, IDE launcher, timeout, non-zero exit, too
 * old, signed out); the account is "unknown" until a session proves otherwise, as upstream
 * t3code `AntigravityProvider.ts` reports it.
 *
 * @module AntigravityProvider.snapshot
 */
import type { AntigravitySettings, ServerProvider, ServerProviderAuth } from "@bigbud/contracts";

import { buildServerProvider } from "../../providerSnapshot.ts";
import { ANTIGRAVITY_SIGN_IN_INSTRUCTION } from "../../acp/AntigravityAcpSupport.ts";
import {
  antigravityPlatformWarning,
  classifyAntigravityVersion,
  type AntigravityVersionSupport,
} from "../../acp/AntigravityAcpSupport.version.ts";
import type { AntigravityProbeResult } from "./Provider.probe.ts";
import { buildAntigravityServerModels, type AntigravityModelCatalog } from "./Provider.models.ts";
import {
  ANTIGRAVITY_AUTH_UNCHECKED_MESSAGE,
  ANTIGRAVITY_DISABLED_MESSAGE,
  ANTIGRAVITY_PROBE_STEP_TIMEOUT_MS,
  PROVIDER,
} from "./Provider.shared.ts";

export type AntigravityAuthState = ServerProviderAuth["status"];

export function buildDisabledAntigravitySnapshot(checkedAt: string): ServerProvider {
  return buildServerProvider({
    provider: PROVIDER,
    enabled: false,
    checkedAt,
    models: [],
    probe: {
      installed: false,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: ANTIGRAVITY_DISABLED_MESSAGE,
    },
  });
}

export function buildCheckingAntigravitySnapshot(
  settings: Pick<AntigravitySettings, "enabled">,
  checkedAt = new Date().toISOString(),
): ServerProvider {
  if (!settings.enabled) return buildDisabledAntigravitySnapshot(checkedAt);
  return buildServerProvider({
    provider: PROVIDER,
    enabled: true,
    checkedAt,
    models: [],
    probe: {
      installed: true,
      version: null,
      status: "warning",
      auth: { status: "unknown" },
      message: "Checking the Antigravity CLI...",
    },
  });
}

/** The message for a probe that did not find a usable CLI, or undefined when it did. */
export function antigravityProbeFailureMessage(probe: AntigravityProbeResult): string | undefined {
  const seconds = ANTIGRAVITY_PROBE_STEP_TIMEOUT_MS / 1000;
  switch (probe._tag) {
    case "missing":
      return "The Antigravity CLI (`agy`) is not installed or not on PATH.";
    case "not-cli":
      return "`agy` is installed, but it is not the Antigravity CLI (it may be the Antigravity IDE launcher). Install the Antigravity CLI or set its path in settings.";
    case "timeout":
      return `The Antigravity CLI timed out after ${seconds}s while running \`agy ${probe.step === "version" ? "--version" : "acp --help"}\`.`;
    case "failed":
      return `The Antigravity CLI check failed (\`agy ${probe.step === "version" ? "--version" : "acp --help"}\`): ${probe.detail}`;
    case "ok":
      return undefined;
  }
}

export interface AntigravitySnapshotInput {
  readonly checkedAt: string;
  readonly probe: AntigravityProbeResult;
  readonly catalog: AntigravityModelCatalog;
  readonly auth: AntigravityAuthState;
  readonly discoveryWarning?: string | undefined;
  readonly platform?: NodeJS.Platform;
}

export function antigravityVersionOf(probe: AntigravityProbeResult): AntigravityVersionSupport {
  return classifyAntigravityVersion(probe._tag === "ok" ? probe.versionOutput : undefined);
}

export function buildAntigravityProviderSnapshot(input: AntigravitySnapshotInput): ServerProvider {
  const failure = antigravityProbeFailureMessage(input.probe);
  const base = { provider: PROVIDER, enabled: true, checkedAt: input.checkedAt } as const;
  if (failure !== undefined) {
    return buildServerProvider({
      ...base,
      models: [],
      probe: {
        installed: input.probe._tag !== "missing",
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message: failure,
        ...(input.probe._tag === "not-cli"
          ? {
              failure: {
                classification: "user-action-required" as const,
                reason: "invalid-binary-path" as const,
              },
            }
          : {}),
      },
    });
  }
  const version = antigravityVersionOf(input.probe);
  const versionText = version.status === "unknown" ? null : version.version;
  if (version.status === "unsupported") {
    return buildServerProvider({
      ...base,
      models: [],
      probe: {
        installed: true,
        version: versionText,
        status: "error",
        auth: { status: "unknown" },
        message: version.message,
        failure: { classification: "user-action-required", reason: "unsupported-version" },
      },
    });
  }
  const models = buildAntigravityServerModels(input.catalog);
  const warnings = [
    version.status === "supported" ? undefined : version.message,
    antigravityPlatformWarning(input.platform),
    input.discoveryWarning,
    models.length === 0 && input.auth !== "unauthenticated"
      ? "No Antigravity models are known yet. Refresh Antigravity to discover them."
      : undefined,
  ].filter((message): message is string => message !== undefined);
  if (input.auth === "unauthenticated") {
    return buildServerProvider({
      ...base,
      models,
      probe: {
        installed: true,
        version: versionText,
        status: "error",
        auth: { status: "unauthenticated" },
        message: [ANTIGRAVITY_SIGN_IN_INSTRUCTION, ...warnings].join(" "),
      },
    });
  }
  return buildServerProvider({
    ...base,
    models,
    probe: {
      installed: true,
      version: versionText,
      status: warnings.length > 0 ? "warning" : "ready",
      auth: { status: input.auth },
      message:
        warnings.length > 0
          ? warnings.join(" ")
          : input.auth === "authenticated"
            ? `Antigravity CLI ${versionText ?? ""} is ready.`.replace("  ", " ")
            : ANTIGRAVITY_AUTH_UNCHECKED_MESSAGE,
    },
  });
}
