import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import { useCallback, useEffect, useRef } from "react";

import { subscribeTransferSnapshot } from "../transfers/transferStore";

export interface NativeUploadRefreshTarget {
  readonly transferId: string;
  readonly executionTargetId: string;
  readonly workspaceRoot: string;
  readonly relativePath: string;
}

interface NativeUploadRefreshContext {
  readonly target: NativeUploadRefreshTarget;
  readonly snapshot: TransferSnapshot | undefined;
  readonly activeExecutionTargetId: string | undefined;
  readonly activeWorkspaceRoot: string | null;
}

const TERMINAL_TRANSFER_STATES = new Set([
  "done",
  "doneWithWarnings",
  "failed",
  "cancelled",
  "expired",
]);
const MAX_TRACKED_NATIVE_UPLOADS = 32;

/** `undefined` means wait; `null` means terminal but not eligible to refresh. */
export function nativeUploadRefreshPath(
  input: NativeUploadRefreshContext,
): string | null | undefined {
  const { target, snapshot } = input;
  if (!snapshot || !TERMINAL_TRANSFER_STATES.has(snapshot.state)) return undefined;
  if (snapshot.state !== "done" && snapshot.state !== "doneWithWarnings") return null;
  if (
    snapshot.transferId !== target.transferId ||
    snapshot.direction !== "upload" ||
    snapshot.executionTargetId !== target.executionTargetId ||
    input.activeExecutionTargetId !== target.executionTargetId ||
    input.activeWorkspaceRoot !== target.workspaceRoot
  ) {
    return null;
  }
  return target.relativePath === "." ? "" : target.relativePath;
}

export function useFilesPanelNativeUploadRefresh(input: {
  readonly executionTargetId: string | undefined;
  readonly workspaceRoot: string | null;
  readonly loadDirectory: (
    relativePath: string,
    options: { readonly force: true },
  ) => Promise<void>;
}) {
  const inputRef = useRef(input);
  const subscriptionsRef = useRef(new Map<string, () => void>());

  useEffect(() => {
    inputRef.current = input;
  }, [input]);

  useEffect(
    () => () => {
      for (const unsubscribe of subscriptionsRef.current.values()) unsubscribe();
      subscriptionsRef.current.clear();
    },
    [],
  );

  return useCallback((target: NativeUploadRefreshTarget) => {
    const { transferId } = target;
    subscriptionsRef.current.get(transferId)?.();
    subscriptionsRef.current.delete(transferId);

    let unsubscribe: (() => void) | undefined;
    let terminalHandled = false;
    const onSnapshot = (snapshot: TransferSnapshot) => {
      if (terminalHandled) return;
      const active = inputRef.current;
      const path = nativeUploadRefreshPath({
        target,
        snapshot,
        activeExecutionTargetId: active.executionTargetId,
        activeWorkspaceRoot: active.workspaceRoot,
      });
      if (path === undefined) return;
      terminalHandled = true;
      subscriptionsRef.current.delete(transferId);
      unsubscribe?.();
      if (path !== null) void active.loadDirectory(path, { force: true });
    };
    unsubscribe = subscribeTransferSnapshot(transferId, onSnapshot);
    if (terminalHandled) unsubscribe();
    else subscriptionsRef.current.set(transferId, unsubscribe);

    while (subscriptionsRef.current.size > MAX_TRACKED_NATIVE_UPLOADS) {
      const oldest = subscriptionsRef.current.keys().next().value;
      if (oldest === undefined) break;
      subscriptionsRef.current.get(oldest)?.();
      subscriptionsRef.current.delete(oldest);
    }
  }, []);
}
