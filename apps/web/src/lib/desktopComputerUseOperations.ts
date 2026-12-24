import { useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type {
  DesktopComputerUseBridge,
  DesktopComputerUseInstallResult,
  DesktopComputerUsePermissionsStatus,
  DesktopComputerUseRuntimeStatus,
} from "@bigbud/contracts";
import type { ComputerUseDriverAction } from "@bigbud/shared/cua-driver/settingsDecision";

import {
  desktopComputerUseQueryKeys,
  setDesktopComputerUsePermissionsQueryData,
  setDesktopComputerUseStatusQueryData,
} from "./desktopComputerUseReactQuery";

export type ComputerUseOperationKind =
  | "install"
  | "repair"
  | "update"
  | "health"
  | "access"
  | "setup";

/**
 * One install, repair, update, health or access operation at a time across Settings, the
 * enable flow and startup notices. A second request is refused rather than queued: a timeout
 * or a busy operation is never permission to repeat a mutation.
 */
let pending: ComputerUseOperationKind | null = null;
const listeners = new Set<() => void>();

function setPending(next: ComputerUseOperationKind | null): void {
  pending = next;
  for (const listener of listeners) listener();
}

export class ComputerUseOperationBusyError extends Error {
  constructor(readonly running: ComputerUseOperationKind) {
    super("Another Computer Use operation is already running.");
  }
}

export async function runComputerUseOperation<T>(
  kind: ComputerUseOperationKind,
  operation: () => Promise<T>,
): Promise<T> {
  if (pending) throw new ComputerUseOperationBusyError(pending);
  setPending(kind);
  try {
    return await operation();
  } finally {
    setPending(null);
  }
}

export function useComputerUseOperationPending(): ComputerUseOperationKind | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pending,
    () => null,
  );
}

/** After install, repair, update, rollback, restart, host or access changes. */
export function invalidateDesktopComputerUseQueries(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: desktopComputerUseQueryKeys.status() });
  void queryClient.invalidateQueries({ queryKey: desktopComputerUseQueryKeys.permissions() });
}

export interface PairedComputerUseState {
  readonly status: DesktopComputerUseRuntimeStatus;
  readonly permissions: DesktopComputerUsePermissionsStatus | null;
  /** Both reads describe the same live runtime; only then may they be combined. */
  readonly paired: boolean;
}

/**
 * Status, then passive permissions, then status again for the same runtime identity. On a
 * mismatch retry once; a still-unpaired result never yields a combined success.
 */
export async function readPairedComputerUseState(
  bridge: Pick<
    DesktopComputerUseBridge,
    "getComputerUseRuntimeStatus" | "getComputerUsePermissionsStatus"
  >,
  queryClient: QueryClient,
): Promise<PairedComputerUseState> {
  let last: PairedComputerUseState | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const before = await bridge.getComputerUseRuntimeStatus();
    const permissions = before.available ? await bridge.getComputerUsePermissionsStatus() : null;
    const after = await bridge.getComputerUseRuntimeStatus();
    const id = after.runtimeId ?? null;
    const paired =
      id !== null && before.runtimeId === id && (permissions?.runtimeId ?? null) === id;
    last = { status: after, permissions, paired };
    if (paired || !after.available) break;
  }
  setDesktopComputerUseStatusQueryData(queryClient, last!.status);
  setDesktopComputerUsePermissionsQueryData(queryClient, last!.paired ? last!.permissions : null);
  return last!;
}

/** The guarded request for a decided managed action; `null` when nothing may be requested. */
export function computerUseInstallRequest(
  status: DesktopComputerUseRuntimeStatus | null,
  action: ComputerUseDriverAction,
) {
  if (!status?.guardedInstall || !status.selectionRevision) return null;
  if (action.kind !== "install" && action.kind !== "repair" && action.kind !== "update") {
    return null;
  }
  if (status.permittedOperation !== action.kind) return null;
  return { intent: action.kind, expectedSelectionRevision: status.selectionRevision } as const;
}

export interface ComputerUseOutcomeToast {
  readonly type: "success" | "error" | "warning";
  readonly title: string;
  readonly description?: string;
}

/**
 * Only `applied` with a verified runtime is a success; cancelled and unchanged are silent.
 * Descriptions come only from allowlisted copy for the resulting status (`describe`), never
 * from desktop messages, which can carry driver stderr or private paths.
 */
export function computerUseInstallOutcomeToast(
  result: DesktopComputerUseInstallResult,
  describe: (status: DesktopComputerUseRuntimeStatus) => string | null,
): ComputerUseOutcomeToast | null {
  const description = describe(result.status) ?? undefined;
  switch (result.outcome) {
    case "cancelled":
    case "unchanged":
      return null;
    case "rolled-back":
      return {
        type: "error",
        title: "Computer Use update did not start",
        description: `The previous driver${result.status.version ? ` (${result.status.version})` : ""} was restored.`,
      };
    case "applied":
      return result.ok
        ? { type: "success", title: "Computer Use driver installed" }
        : {
            type: "warning",
            title: "Computer Use driver installed but not ready",
            ...(description ? { description } : {}),
          };
    default:
      return {
        type: "error",
        title: "Computer Use driver setup failed",
        description: description ?? "Open Settings › AI › Computer Use for details.",
      };
  }
}
