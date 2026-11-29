import type { ThreadId } from "@bigbud/contracts/core/baseSchemas";

import { useTerminalStateStore } from "../../stores/terminal";
import { useTerminalCloseConfirmationStore } from "../../stores/terminal/terminalCloseConfirmation.store";
import { useTerminalLivenessStore } from "../../stores/terminal/terminalLiveness.store";
import { getRemoteWorkspaceTargetLabel } from "../sidebar/Sidebar.remoteWorkspaces.logic";
import { Button } from "../ui/button";
import { MenuItem, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger } from "../ui/menu";
import {
  idleRemoteTerminals,
  REMOTE_STOP_PROMPT,
  remoteTerminalRows,
  type RemoteTerminalRow,
} from "./RemoteTerminalList.logic";
import { RunningTerminalList } from "./RunningTerminalList";
import { identifyKnownTerminal } from "./RunningTerminalList.identity";
import { numberDuplicateTitles, runningTerminalsSummary } from "./RunningTerminalList.logic";
import { isTerminalBusy, requestTerminalClose } from "./terminalCloseGuard";
import type { useRemoteTerminals } from "./useRemoteTerminals";

type RemoteTerminals = ReturnType<typeof useRemoteTerminals>;

interface Props {
  readonly threadId: ThreadId;
  readonly terminalId: string;
  readonly target: string;
  readonly remote: RemoteTerminals;
  /** Closes the whole terminal menu (before opening a pane or a confirmation). */
  readonly closeMenu: () => void;
}

/** The "Remote terminals" list: this chat's shells on the host, attach by click, × to stop. */
function RemoteTerminalSubmenu({ threadId, terminalId, target, remote, closeMenu }: Props) {
  const liveness = useTerminalLivenessStore((state) => state.byThreadId[threadId]);
  const store = useTerminalStateStore.getState();
  const [rows = []] = numberDuplicateTitles([
    remoteTerminalRows({
      sessions: remote.page?.sessions ?? [],
      include: (session) => session.threadId === threadId,
      current: { threadId, terminalId },
      identify: (thread, id) => identifyKnownTerminal(store, thread as ThreadId, id),
      liveness: () => liveness,
    }),
  ]);
  const idle = idleRemoteTerminals(rows);
  const host = getRemoteWorkspaceTargetLabel(target) ?? "remote host";
  const stop = (row: RemoteTerminalRow) => {
    // The confirmation is a dialog: leave the menu first so it does not cover it.
    if (isTerminalBusy(threadId, row.session.terminalId)) closeMenu();
    requestTerminalClose({
      threadId,
      terminalId: row.session.terminalId,
      close: () => void remote.stop(row.session),
      prompt: REMOTE_STOP_PROMPT,
    });
  };
  const closeAll = () => {
    closeMenu();
    const count = rows.length;
    const busyLabels = rows.filter((row) => row.state === "busy").map((row) => row.title);
    useTerminalCloseConfirmationStore.getState().request({
      title: `Close all ${count} remote ${count === 1 ? "terminal" : "terminals"}?`,
      description: `${runningTerminalsSummary(busyLabels)} Closing stops their shells on the server.`,
      confirmLabel: "Close all",
      watch: null,
      close: () => void remote.stopMany(rows.map((row) => row.session)),
    });
  };
  const loading = remote.busy && !remote.page;
  const notice = loading ? (
    <p className="py-1 text-xs text-muted-foreground">Discovering remote terminals…</p>
  ) : remote.error ? (
    <p role="alert" className="py-1 text-xs text-destructive">
      {remote.error}
    </p>
  ) : rows.length === 0 ? (
    <p className="py-1 text-xs text-muted-foreground">
      No running terminals for this chat on this host.
    </p>
  ) : null;
  const nextCursor = remote.page?.nextCursor;
  return (
    <div className="px-2 py-1.5">
      <RunningTerminalList
        title={`Running terminals · ${host}`}
        rows={rows}
        idleCount={idle.length}
        disabled={remote.busy}
        showLabel={(row) => `Open ${row.title}`}
        closeLabel="Stop terminal"
        onShow={(row) => {
          closeMenu();
          void remote.attach(row.session);
        }}
        onClose={stop}
        onCloseAll={closeAll}
        onCloseIdle={() =>
          void remote.stopMany(
            idle.map((row) => row.session),
            { skipBusy: true },
          )
        }
        onRefresh={() => remote.refresh()}
        refreshing={remote.busy}
        notice={notice}
        footerStart={
          nextCursor ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={remote.busy}
              onClick={() => remote.refresh(nextCursor)}
            >
              Next page
            </Button>
          ) : null
        }
      />
    </div>
  );
}

/**
 * The terminal menu's remote-agent section: "Remote terminals ›" and "Keep running in
 * background" for the current pane. Rendered only for remote-agent targets.
 */
export function RemoteTerminalMenuItems(props: Props) {
  const { remote } = props;
  return (
    <>
      <MenuSeparator />
      <MenuSub
        onOpenChange={(open) => {
          if (open) remote.refresh();
        }}
      >
        <MenuSubTrigger>Remote terminals</MenuSubTrigger>
        <MenuSubPopup className="w-max min-w-80 max-w-[min(28rem,90vw)]">
          <RemoteTerminalSubmenu {...props} />
        </MenuSubPopup>
      </MenuSub>
      <MenuItem
        disabled={remote.busy || !remote.canDetach}
        onClick={() => void remote.detach()}
        className="flex-col items-start gap-0"
      >
        <span>Keep running in background</span>
        <span className="text-xs text-muted-foreground">
          Closes this pane; the shell keeps running on the server.
        </span>
      </MenuItem>
    </>
  );
}
