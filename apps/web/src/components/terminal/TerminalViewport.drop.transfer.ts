import type { DroppedTerminalPath } from "./TerminalViewport.drop";
import { shouldUseTerminalTransfer, containsDroppedFolder } from "./TerminalViewport.drop";
import { terminalPasteHostKind } from "./TerminalViewport.paste.logic";
import { REMOTE_TO_REMOTE_REFUSAL } from "../transfers/transferDrop.logic";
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
    input.notice(REMOTE_TO_REMOTE_REFUSAL);
    return true;
  }
  if (
    !input.targetId ||
    terminalPasteHostKind(input.targetId) !== "remote" ||
    !input.hasDesktopBridge ||
    !input.workspaceRoot ||
    !shouldUseTerminalTransfer({
      paths: input.dropped,
      containsFolder: containsDroppedFolder(input.dataTransferItems),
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
