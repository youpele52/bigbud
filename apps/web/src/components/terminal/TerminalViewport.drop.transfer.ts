import type { DroppedTerminalPath } from "./TerminalViewport.drop";
import { shouldUseTerminalTransfer, containsDroppedFolder } from "./TerminalViewport.drop";
import { terminalPasteHostKind } from "./TerminalViewport.paste.logic";
import {
  REMOTE_TO_LOCAL_TERMINAL_REFUSAL,
  REMOTE_TO_REMOTE_REFUSAL,
} from "../transfers/transferDrop.logic";
import { transferTerminalDrop } from "../transfers/terminalDrop";

export function routeTerminalDropTransfer(input: {
  readonly dropped: ReadonlyArray<DroppedTerminalPath>;
  readonly targetId: string | undefined;
  readonly workspaceRoot: string | null | undefined;
  readonly dataTransferItems: DataTransferItemList;
  readonly hasDesktopBridge: boolean;
  readonly deliverPaths: (paths: Promise<ReadonlyArray<string>>) => void;
  readonly notice: (message: string) => void;
}): boolean {
  const remoteSource = input.dropped.find(
    (item) => item.origin === "internal" && item.executionTargetId,
  );
  if (remoteSource?.origin === "internal" && remoteSource.executionTargetId !== input.targetId) {
    input.notice(
      terminalPasteHostKind(input.targetId) === "remote"
        ? REMOTE_TO_REMOTE_REFUSAL
        : REMOTE_TO_LOCAL_TERMINAL_REFUSAL,
    );
    return true;
  }
  if (
    !input.targetId ||
    terminalPasteHostKind(input.targetId) !== "remote" ||
    !input.hasDesktopBridge ||
    !input.workspaceRoot ||
    !shouldUseTerminalTransfer({
      paths: input.dropped,
      // A Files panel entry already names a path on the terminal's machine. Its drag may list
      // file items too (the native drag promises Finder a file), and those are not an upload.
      containsFolder:
        input.dropped.some((item) => item.origin === "native") &&
        containsDroppedFolder(input.dataTransferItems),
    })
  ) {
    return false;
  }
  input.deliverPaths(
    transferTerminalDrop({
      executionTargetId: input.targetId,
      workspaceRoot: input.workspaceRoot,
    }).catch((error: unknown) => {
      input.notice(
        error instanceof Error ? error.message : "Terminal transfer could not be started.",
      );
      return [];
    }),
  );
  return true;
}
