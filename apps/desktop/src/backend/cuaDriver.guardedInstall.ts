import type {
  DesktopComputerUseInstallResult,
  DesktopComputerUseRuntimeStatus,
} from "@bigbud/contracts/server/ipc.desktopComputerUse.ts";

import { guardCuaDriverInstall, parseCuaDriverInstallRequest } from "./cuaDriver.installGuard";

export interface GuardedCuaDriverInstallDeps {
  readonly getStatus: () => Promise<DesktopComputerUseRuntimeStatus>;
  /** Runs the install; `precheck` is evaluated again under the install lock. */
  readonly install: (
    precheck: () => Promise<string | null>,
  ) => Promise<DesktopComputerUseInstallResult>;
  /** Desktop-owned confirmation; the renderer can never skip or answer it. */
  readonly confirmUpdate: (message: string) => Promise<boolean>;
}

function unchanged(
  status: DesktopComputerUseRuntimeStatus,
  message: string,
): DesktopComputerUseInstallResult {
  return { ok: false, outcome: "unchanged", status: { ...status, message } };
}

function guardAgainst(
  status: DesktopComputerUseRuntimeStatus,
  request: ReturnType<typeof parseCuaDriverInstallRequest>,
) {
  if (request === "invalid") {
    return { allowed: false as const, outcome: "unchanged" as const, message: "Invalid request." };
  }
  return guardCuaDriverInstall({
    request,
    permittedOperation: status.permittedOperation ?? "none",
    selectionRevision: status.selectionRevision ?? "",
  });
}

export function cuaDriverUpdateConfirmation(status: DesktopComputerUseRuntimeStatus): string {
  const from = status.version ?? "the installed release";
  const to = status.installTarget ?? status.expectedVersion;
  return (
    `Update the Cua Driver from ${from} to ${to}?\n\n` +
    "Computer Use stops while the new release is verified. If it fails, the current release " +
    "is restored automatically."
  );
}

/**
 * The install IPC entry point. The renderer's argument only confirms the operation the desktop
 * itself permits for the selection revision it showed; it never names a release, path or URL.
 * The guard runs on the current status, again after an update confirmation, and once more
 * under the install lock, so a selection that changed in between is left untouched.
 */
export async function installCuaDriverGuarded(
  rawRequest: unknown,
  deps: GuardedCuaDriverInstallDeps,
): Promise<DesktopComputerUseInstallResult> {
  const request = parseCuaDriverInstallRequest(rawRequest);
  const initial = await deps.getStatus();
  const guard = guardAgainst(initial, request);
  if (!guard.allowed) return unchanged(initial, guard.message);

  if (guard.operation === "update") {
    const confirmed = await deps.confirmUpdate(cuaDriverUpdateConfirmation(initial));
    const current = await deps.getStatus();
    if (!confirmed) return { ok: false, outcome: "cancelled", status: current };
    const again = guardAgainst(current, request);
    if (!again.allowed || again.operation !== guard.operation) {
      return unchanged(current, again.allowed ? "Computer Use changed." : again.message);
    }
  }

  const precheck = async (): Promise<string | null> => {
    const locked = guardAgainst(await deps.getStatus(), request);
    if (!locked.allowed) return locked.message;
    return locked.operation === guard.operation ? null : "Computer Use changed.";
  };
  try {
    return await deps.install(precheck);
  } catch (error) {
    const status = await deps.getStatus();
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, outcome: "failed", status: { ...status, message } };
  }
}
