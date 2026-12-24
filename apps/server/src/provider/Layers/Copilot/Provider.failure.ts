import { INCOMPATIBLE_COPILOT_MESSAGE } from "@bigbud/contracts/server/copilotRuntime";

import type { ProviderProbeResult } from "../../providerSnapshot";
import type { ProviderAdapterProcessError } from "../../Errors";
import { IncompatibleCopilotRuntimeError } from "./Runtime.compatibility.ts";

/** Health-check probe for a client that failed to start or answer. */
export function copilotFailureProbe(failure: ProviderAdapterProcessError): ProviderProbeResult {
  // The runtime exists but speaks another SDK protocol: say so verbatim, and never auto-retry.
  if (failure.detail === INCOMPATIBLE_COPILOT_MESSAGE) {
    return {
      installed: true,
      version:
        failure.cause instanceof IncompatibleCopilotRuntimeError
          ? (failure.cause.version ?? null)
          : null,
      status: "error",
      auth: { status: "unknown" },
      message: INCOMPATIBLE_COPILOT_MESSAGE,
      failure: { classification: "user-action-required", reason: "unsupported-version" },
    };
  }
  const message = failure.message.toLowerCase();
  const missing =
    message.includes("enoent") ||
    message.includes("not found") ||
    message.includes("cannot find module");
  return {
    installed: !missing,
    version: null,
    status: "error",
    auth: { status: "unknown" },
    message: missing
      ? "GitHub Copilot CLI (`copilot`) is not installed or not on PATH."
      : `Failed to execute GitHub Copilot health check: ${failure.message}`,
  };
}
