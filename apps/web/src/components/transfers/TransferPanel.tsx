import { formatBytes } from "@bigbud/shared/bytes";
import { useState } from "react";
import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  CircleAlert,
  Pause,
  Play,
  Trash2,
  X,
  XCircle,
} from "lucide-react";

import { Button } from "../ui/button";
import { FloatingPanelSurface } from "../ui/FloatingPanelSurface";
import { toastManager } from "../ui/toast";
import { clearTransferHistory, useTransferSnapshots, controlTransfer } from "./transferStore";
import { CompletedTransfers } from "./TransferPanel.completed";
import { TransferGroup, canPauseTransfer, groupTransfers } from "./TransferPanel.groups";
import { TransferWarnings } from "./TransferPanel.warnings";
import { TransferStorage } from "./TransferPanel.storage";
import { transferItemName, transferStateLabel } from "./TransferPanel.labels";

function TransferRow({ snapshot, issue = false }: { snapshot: TransferSnapshot; issue?: boolean }) {
  const [busy, setBusy] = useState(false);
  const act = async (action: "pause" | "resume" | "cancel") => {
    setBusy(true);
    try {
      await controlTransfer(action, snapshot.transferId);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: `Unable to ${action} transfer`,
        description: error instanceof Error ? error.message : "The request could not be sent.",
      });
    } finally {
      setBusy(false);
    }
  };
  const terminal = issue && snapshot.state !== "outcomeUnknown";
  const canPause = canPauseTransfer(snapshot);
  const { activeFiles, bytesDone, bytesTotal, direction, filesDone, filesTotal, state } = snapshot;
  const progress =
    bytesTotal > 0 ? Math.min(100, Math.floor((bytesDone / bytesTotal) * 100)) : undefined;
  const currentFile = activeFiles?.[0];
  const status = transferStateLabel[state];
  const title =
    !issue && filesTotal === 1 && currentFile ? transferItemName(currentFile.relativePath) : status;
  const meta = [
    title !== status ? status : null,
    bytesTotal > 0 ? `${formatBytes(bytesDone)} / ${formatBytes(bytesTotal)}` : null,
    filesTotal > 1 && bytesTotal <= 0 ? `${filesDone}/${filesTotal} files` : null,
    snapshot.etaSeconds !== undefined && snapshot.etaSeconds > 0
      ? `${Math.ceil(snapshot.etaSeconds)}s remaining`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const Icon = issue ? CircleAlert : direction === "upload" ? ArrowUpFromLine : ArrowDownToLine;
  return (
    <li className="flex items-start gap-2.5 py-2 text-sm">
      <Icon
        aria-hidden="true"
        className={`mt-0.5 size-4 shrink-0 ${issue && state !== "cancelled" ? "text-destructive-foreground" : "text-muted-foreground"}`}
      />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="truncate font-medium" title={title}>
          {title}
        </p>
        {snapshot.reason ? (
          <p className="break-words text-xs text-muted-foreground">{snapshot.reason}</p>
        ) : null}
        {!issue ? (
          <>
            {meta ? <p className="text-xs text-muted-foreground">{meta}</p> : null}
            <div
              className="h-1 overflow-hidden rounded-full bg-muted"
              role="progressbar"
              aria-label={`Progress for ${title}`}
              aria-valuenow={progress}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div className="h-full bg-info" style={{ width: `${progress ?? 0}%` }} />
            </div>
          </>
        ) : null}
        <TransferWarnings warnings={snapshot.warnings} />
      </div>
      {!terminal ? (
        <div className="flex shrink-0 items-center">
          {state === "paused" ? (
            <Button
              size="icon-xs"
              variant="toolbar"
              disabled={busy}
              aria-label="Resume transfer"
              title="Resume transfer"
              onClick={() => void act("resume")}
            >
              <Play />
            </Button>
          ) : canPause ? (
            <Button
              size="icon-xs"
              variant="toolbar"
              disabled={busy}
              aria-label="Pause transfer"
              title="Pause transfer"
              onClick={() => void act("pause")}
            >
              <Pause />
            </Button>
          ) : null}
          {state !== "cancelling" ? (
            <Button
              size="icon-xs"
              variant="toolbar"
              disabled={busy}
              aria-label="Cancel transfer"
              title="Cancel transfer"
              onClick={() => void act("cancel")}
            >
              <X />
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function TransferPanel({ onClose }: { onClose: () => void }) {
  const snapshots = useTransferSnapshots();
  const [clearing, setClearing] = useState(false);
  const { ongoing, completed, issues } = groupTransfers(snapshots);
  const knownTargets = [
    ...new Set(snapshots.flatMap((snapshot) => snapshot.executionTargetId ?? [])),
  ];
  const hasTransferRows = ongoing.length > 0 || issues.length > 0 || completed.length > 0;
  const canPauseAll = ongoing.some(canPauseTransfer);
  const canCancelAll = ongoing.some((snapshot) => snapshot.state !== "cancelling");
  const controlAll = async (action: "pause" | "cancel") => {
    try {
      await controlTransfer(action, "all");
    } catch (error) {
      toastManager.add({
        type: "error",
        title: `Unable to ${action} all transfers`,
        description: error instanceof Error ? error.message : "The request could not be sent.",
      });
    }
  };
  const clearHistory = async () => {
    setClearing(true);
    try {
      await clearTransferHistory();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Unable to clear transfer history",
        description: error instanceof Error ? error.message : "The server refused the request.",
      });
    } finally {
      setClearing(false);
    }
  };
  return (
    <FloatingPanelSurface>
      <section aria-label="Transfers" className="flex min-h-0 flex-col">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-border/60 px-4 py-3">
          <h2 className="text-sm font-medium text-foreground/92">Transfers</h2>
          <div className="flex gap-1">
            {canPauseAll ? (
              <Button
                size="icon-xs"
                variant="toolbar"
                aria-label="Pause all"
                title="Pause all"
                onClick={() => void controlAll("pause")}
              >
                <Pause />
              </Button>
            ) : null}
            {canCancelAll ? (
              <Button
                size="icon-xs"
                variant="toolbar"
                aria-label="Cancel all"
                title="Cancel all"
                onClick={() => void controlAll("cancel")}
              >
                <XCircle />
              </Button>
            ) : null}
            {completed.length > 0 || issues.some(({ state }) => state !== "outcomeUnknown") ? (
              <Button
                size="icon-xs"
                variant="toolbar"
                className="group"
                aria-label="Clear history"
                title="Clear history (keeps saved files)"
                disabled={clearing}
                onClick={() => void clearHistory()}
              >
                <Trash2 className="group-hover:text-destructive" />
              </Button>
            ) : null}
            <Button
              size="icon-xs"
              variant="toolbar"
              className="text-muted-foreground/50 hover:text-foreground/70"
              aria-label="Close transfers"
              title="Close transfers"
              onClick={onClose}
            >
              <X className="size-3.5" />
            </Button>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 [scrollbar-gutter:stable]">
          {hasTransferRows ? (
            <div className="divide-y">
              {ongoing.length > 0 ? (
                <TransferGroup title="Ongoing transfers">
                  {ongoing.map((snapshot) => (
                    <TransferRow key={snapshot.transferId} snapshot={snapshot} />
                  ))}
                </TransferGroup>
              ) : null}
              {issues.length > 0 ? (
                <TransferGroup title="Transfer issues">
                  {issues.map((snapshot) => (
                    <TransferRow key={snapshot.transferId} snapshot={snapshot} issue />
                  ))}
                </TransferGroup>
              ) : null}
              {completed.length > 0 ? <CompletedTransfers snapshots={completed} /> : null}
            </div>
          ) : (
            <p className="py-8 text-center text-sm text-muted-foreground/40">No transfers yet</p>
          )}
          {knownTargets.length > 0 ? <TransferStorage targets={knownTargets} /> : null}
        </div>
      </section>
    </FloatingPanelSurface>
  );
}
