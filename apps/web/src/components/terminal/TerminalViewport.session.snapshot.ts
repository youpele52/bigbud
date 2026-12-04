import type { TerminalSessionSnapshot } from "@bigbud/contracts/workspace/terminal.ts";
import type { MutableRefObject } from "react";

import type { TerminalDropPathMode } from "@bigbud/contracts";
import { recordTerminalTransportOutcome } from "./TerminalViewport.session.transport.ts";

/** Apply one authoritative snapshot to the mounted pane and report whether it is running. */
export function applyTerminalViewportSnapshot(input: {
  readonly snapshot: TerminalSessionSnapshot;
  readonly recordProfileSnapshot: (snapshot: TerminalSessionSnapshot) => boolean;
  readonly onRestorableChange?: ((restorable: boolean) => void) | undefined;
  readonly dropPathModeRef: MutableRefObject<TerminalDropPathMode>;
  readonly replaceLinks: (snapshot: TerminalSessionSnapshot) => void;
  readonly setStartupPending: (pending: boolean) => void;
  readonly setStartupFailed: (failed: boolean) => void;
  readonly setHistoryUnavailable: (unavailable: boolean) => void;
  readonly setDirectoryNotice: (notice: string | null) => void;
  readonly acceptsInput: boolean;
}): boolean | null {
  const { snapshot } = input;
  if (!input.recordProfileSnapshot(snapshot)) return null;
  input.onRestorableChange?.(snapshot.restorable === true);
  input.dropPathModeRef.current = snapshot.dropPathMode;
  input.replaceLinks(snapshot);
  const hasRunningSnapshot = snapshot.status === "running" && snapshot.pid !== null;
  recordTerminalTransportOutcome(snapshot);
  input.setStartupPending(false);
  input.setStartupFailed(!hasRunningSnapshot);
  input.setHistoryUnavailable(
    !input.acceptsInput && Boolean(snapshot.historyTruncated || snapshot.historyUnavailable),
  );
  input.setDirectoryNotice(
    snapshot.directoryFallback
      ? `${snapshot.directoryFallback.reason}: ${snapshot.directoryFallback.requestedCwd}. Started in ${snapshot.cwd}.`
      : null,
  );
  return hasRunningSnapshot;
}
