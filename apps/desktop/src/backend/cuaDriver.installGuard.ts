import type {
  DesktopComputerUseInstallRequest,
  DesktopComputerUseOperation,
} from "@bigbud/contracts/server/ipc.desktopComputerUse.ts";

export type CuaDriverInstallGuard =
  | { readonly allowed: true; readonly operation: Exclude<DesktopComputerUseOperation, "none"> }
  | { readonly allowed: false; readonly outcome: "unchanged"; readonly message: string };

const STALE =
  "Computer Use changed since this was requested. Review the current status and try again.";

/**
 * Decide whether a request may run against the current selection. The request carries no
 * path, URL, release or permission override; it can only confirm the operation the desktop
 * itself permits for the exact selection revision the user saw. A legacy no-argument call may
 * only install a missing runtime or repair the same managed version, never update.
 */
export function guardCuaDriverInstall(input: {
  readonly request: DesktopComputerUseInstallRequest | undefined;
  readonly permittedOperation: DesktopComputerUseOperation;
  readonly selectionRevision: string;
}): CuaDriverInstallGuard {
  const permitted = input.permittedOperation;
  if (input.request === undefined) {
    return permitted === "install" || permitted === "repair"
      ? { allowed: true, operation: permitted }
      : {
          allowed: false,
          outcome: "unchanged",
          message: "No Computer Use driver change is needed. Open Settings to review its status.",
        };
  }
  const { intent, expectedSelectionRevision } = input.request;
  if (
    permitted === "none" ||
    intent !== permitted ||
    typeof expectedSelectionRevision !== "string" ||
    expectedSelectionRevision !== input.selectionRevision
  ) {
    return { allowed: false, outcome: "unchanged", message: STALE };
  }
  return { allowed: true, operation: permitted };
}

/** Accept only the two known fields with exact types; anything else is ignored. */
export function parseCuaDriverInstallRequest(
  value: unknown,
): DesktopComputerUseInstallRequest | undefined | "invalid" {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) return "invalid";
  const { intent, expectedSelectionRevision } = value as Record<string, unknown>;
  if (
    (intent !== "install" && intent !== "repair" && intent !== "update") ||
    typeof expectedSelectionRevision !== "string" ||
    expectedSelectionRevision.length === 0 ||
    expectedSelectionRevision.length > 128
  ) {
    return "invalid";
  }
  return { intent, expectedSelectionRevision };
}
