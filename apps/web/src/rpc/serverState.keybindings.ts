import type { ServerConfig } from "@bigbud/contracts/server/server";
import type { ServerConfigKeybindingsUpdatedPayload } from "@bigbud/contracts/server/server";

export function applyServerKeybindingsUpdated(
  current: ServerConfig | null,
  payload: ServerConfigKeybindingsUpdatedPayload,
): ServerConfig | null {
  if (!current) return null;
  const revision = payload.keybindingsRevision;
  if (revision !== undefined && current.keybindingsRevision !== undefined) {
    if (revision <= current.keybindingsRevision) return null;
  }
  return {
    ...current,
    ...(payload.keybindings !== undefined ? { keybindings: payload.keybindings } : {}),
    ...(revision !== undefined ? { keybindingsRevision: revision } : {}),
    issues: payload.issues,
  } satisfies ServerConfig;
}

export function mergeRefetchedKeybindings(
  current: ServerConfig | null,
  refetched: ServerConfig,
): ServerConfig | null {
  if (!current) return null;
  return {
    ...current,
    keybindings: refetched.keybindings,
    issues: refetched.issues,
    ...(refetched.keybindingsRevision !== undefined
      ? { keybindingsRevision: refetched.keybindingsRevision }
      : {}),
  } satisfies ServerConfig;
}
