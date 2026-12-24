import type {
  RemoteHostProviderAvailability,
  ServerProbeRemoteHostProvidersResult,
} from "@bigbud/contracts/server/server.remoteHostProviders.ts";

export type RemoteHostProviderCheck =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly result: ServerProbeRemoteHostProvidersResult }
  | { readonly status: "error"; readonly message: string };

export type RemoteHostProviderTone = "success" | "warning" | "error";

export interface RemoteHostProviderRow {
  readonly provider: RemoteHostProviderAvailability["provider"];
  readonly label: string;
  readonly text: string;
  readonly tone: RemoteHostProviderTone;
}

const LABEL: Record<RemoteHostProviderAvailability["provider"], string> = {
  codex: "Codex",
  pi: "Pi",
  ohMyPi: "oh-my-pi",
};

export const REMOTE_HOST_PROVIDERS_UNSUPPORTED =
  "This bigbud server can't check providers on the remote host.";

/** Green when installed, amber when missing (the user can install it), red when unchecked. */
export function remoteHostProviderRows(
  result: ServerProbeRemoteHostProvidersResult,
): ReadonlyArray<RemoteHostProviderRow> {
  return result.providers.map((entry) => ({
    provider: entry.provider,
    label: LABEL[entry.provider],
    text:
      entry.status === "available"
        ? `Installed${entry.version ? ` (${entry.version})` : ""}`
        : entry.status === "not-installed"
          ? "Not installed on this host"
          : `Couldn't check: ${entry.message}`,
    tone:
      entry.status === "available"
        ? "success"
        : entry.status === "not-installed"
          ? "warning"
          : "error",
  }));
}

/** A request failure; an older server without the RPC gets a plain explanation. */
export function remoteHostProviderErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message.trim() : "";
  if (!message) return "Failed to check providers on the remote host.";
  return message.startsWith("Unknown request tag") ? REMOTE_HOST_PROVIDERS_UNSUPPORTED : message;
}
