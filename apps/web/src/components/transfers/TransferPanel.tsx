import { TRANSFER_MAX_FILES_IN_FLIGHT } from "@bigbud/contracts/transfer/transfer.limits.ts";
import { useEffect, useState } from "react";
import { ArrowDownToLine, Pause, Play, X } from "lucide-react";

import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { useTransferSnapshots, controlTransfer } from "./transferStore";
import {
  canRegisterPublishedTransferDrag,
  getTransferDownloadGrantId,
  registerPublishedTransferDrag,
  startPublishedTransferDrag,
  usePublishedTransferDragId,
} from "./fileTransferActions";
import { removeHostTransferFiles } from "./removeHostTransferFiles";
import { isBrowserUploadActive } from "./browserUpload.sessions";

function progress(snapshot: { bytesDone: number; bytesTotal: number }) {
  if (snapshot.bytesTotal <= 0) return 0;
  return Math.min(100, Math.floor((snapshot.bytesDone / snapshot.bytesTotal) * 100));
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value.toFixed(1)} ${units[unitIndex]}`;
}

function activeFileName(relativePath: string) {
  const segments = relativePath.split(/[\\/]/);
  return segments[segments.length - 1] || relativePath;
}

function ActiveFileProgress({
  file,
}: {
  file: NonNullable<ReturnType<typeof useTransferSnapshots>[number]["activeFiles"]>[number];
}) {
  const name = activeFileName(file.relativePath);
  const value = progress(file);
  return (
    <li className="space-y-0.5 rounded px-1 py-0.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="min-w-0 truncate" title={name}>
          {name}
        </span>
        <span className="shrink-0 text-muted-foreground">
          {formatBytes(file.bytesDone)} / {formatBytes(file.bytesTotal)}
        </span>
      </div>
      <div
        className="h-1 overflow-hidden rounded bg-muted"
        role="progressbar"
        aria-label={`Progress for ${name}`}
        aria-valuenow={value}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className={
            file.state === "failed"
              ? "h-full bg-destructive"
              : file.state === "warning"
                ? "h-full bg-warning"
                : "h-full bg-primary"
          }
          style={{ width: `${value}%` }}
        />
      </div>
    </li>
  );
}

function PublishedFileDragHandle({
  transferId,
  destinationPath,
}: {
  transferId: string;
  destinationPath: string;
}) {
  const destinationGrantId = getTransferDownloadGrantId(transferId);
  const dragId = usePublishedTransferDragId(transferId, destinationPath);
  const [dragError, setDragError] = useState<string | null>(null);
  useEffect(() => {
    if (!destinationGrantId || !canRegisterPublishedTransferDrag(transferId)) return;
    let active = true;
    void registerPublishedTransferDrag(transferId, destinationPath)
      .then((registeredId) => {
        if (!active) return;
        setDragError(registeredId ? null : `File no longer at ${destinationPath}`);
      })
      .catch(() => {
        if (active) setDragError(`File no longer at ${destinationPath}`);
      });
    return () => {
      active = false;
    };
  }, [destinationGrantId, destinationPath, transferId]);

  return (
    <button
      type="button"
      draggable={Boolean(dragId)}
      disabled={!dragId}
      aria-label={`Drag ${destinationPath} to Finder`}
      title={
        dragError ??
        (dragId
          ? "Drag the downloaded file to Finder"
          : destinationGrantId
            ? "Waiting for signed published-file authorization"
            : "Drag authorization is unavailable")
      }
      className="inline-flex items-center gap-1 px-2 text-xs text-muted-foreground disabled:cursor-not-allowed"
      onDragStart={(event) => {
        if (!dragId || !startPublishedTransferDrag(transferId, destinationPath, dragId)) {
          event.preventDefault();
          setDragError(`File no longer at ${destinationPath}`);
          if (dragId) {
            void registerPublishedTransferDrag(transferId, destinationPath)
              .then((nextDragId) => {
                if (nextDragId) setDragError(null);
              })
              .catch(() => undefined);
          }
          return;
        }
        setDragError(null);
        void registerPublishedTransferDrag(transferId, destinationPath)
          .then((nextDragId) => {
            if (!nextDragId) setDragError(`File no longer at ${destinationPath}`);
          })
          .catch(() => setDragError(`File no longer at ${destinationPath}`));
      }}
    >
      <ArrowDownToLine className="size-3.5" />
      Drag out
    </button>
  );
}

function TransferRow({ snapshot }: { snapshot: ReturnType<typeof useTransferSnapshots>[number] }) {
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
  const completed = snapshot.state === "done" || snapshot.state === "doneWithWarnings";
  const terminal = completed || ["failed", "cancelled", "expired"].includes(snapshot.state);
  const browserUpload = isBrowserUploadActive(snapshot.transferId);
  return (
    <li className="space-y-1 rounded-md border p-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate">{snapshot.reason ?? snapshot.state}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          {snapshot.filesDone}/{snapshot.filesTotal} files
        </span>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded bg-muted"
        role="progressbar"
        aria-valuenow={progress(snapshot)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div className="h-full bg-primary" style={{ width: `${progress(snapshot)}%` }} />
      </div>
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          {Math.round(progress(snapshot))}%
          {snapshot.rateBytesPerSecond
            ? ` · ${(snapshot.rateBytesPerSecond / 1048576).toFixed(1)} MB/s`
            : ""}
        </span>
        <span className="ml-auto">
          {snapshot.etaSeconds !== undefined ? `${Math.ceil(snapshot.etaSeconds)}s remaining` : ""}
          {snapshot.savedByDelta > 0
            ? ` · ${formatBytes(snapshot.savedByDelta)} saved by delta`
            : ""}
        </span>
        {completed && snapshot.published.length > 0 ? (
          <span>Saved {snapshot.published.length} items</span>
        ) : null}
      </div>
      {snapshot.warnings.length > 0 ? (
        <details className="text-xs">
          <summary className="cursor-pointer text-warning-foreground">Transfer warnings</summary>
          <ul className="max-h-32 space-y-1 overflow-y-auto pt-1">
            {snapshot.warnings.map((warning) => (
              <li
                key={`${warning.code}:${warning.entryPath ?? warning.message}`}
                className="break-words"
              >
                {warning.entryPath && <bdi>{warning.entryPath}: </bdi>}
                {warning.message}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {snapshot.activeFiles?.length ? (
        <ul className="max-h-24 space-y-0.5 overflow-y-auto border-t pt-1">
          {snapshot.activeFiles.slice(0, TRANSFER_MAX_FILES_IN_FLIGHT).map((file) => (
            <ActiveFileProgress key={`${snapshot.transferId}-${file.index}`} file={file} />
          ))}
        </ul>
      ) : null}
      <div className="flex justify-end gap-1">
        {snapshot.state === "paused" ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            aria-label="Resume transfer"
            onClick={() => void act("resume")}
          >
            <Play />
          </Button>
        ) : !terminal && !browserUpload ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            aria-label="Pause transfer"
            onClick={() => void act("pause")}
          >
            <Pause />
          </Button>
        ) : null}
        {!terminal ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            aria-label="Cancel transfer"
            onClick={() => void act("cancel")}
          >
            <X />
          </Button>
        ) : null}
        {completed
          ? snapshot.published.map((item) => (
              <PublishedFileDragHandle
                key={item.destinationPath}
                transferId={snapshot.transferId}
                destinationPath={item.destinationPath}
              />
            ))
          : null}
      </div>
    </li>
  );
}

export function TransferPanel({ onClose }: { onClose: () => void }) {
  const snapshots = useTransferSnapshots();
  const knownTargets = [
    ...new Set(snapshots.flatMap((snapshot) => snapshot.executionTargetId ?? [])),
  ];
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
  return (
    <section aria-label="Transfers" className="w-full rounded-lg p-3 text-popover-foreground">
      <header className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-medium">Transfers</h2>
        <div className="flex gap-1">
          <Button size="xs" variant="ghost" onClick={() => void controlAll("pause")}>
            Pause all
          </Button>
          <Button size="xs" variant="ghost" onClick={() => void controlAll("cancel")}>
            Cancel all
          </Button>
          <Button size="xs" variant="ghost" aria-label="Close transfers" onClick={onClose}>
            <X />
          </Button>
        </div>
      </header>
      {snapshots.length ? (
        <ul className="max-h-80 space-y-2 overflow-y-auto">
          {snapshots.map((snapshot) => (
            <TransferRow key={snapshot.transferId} snapshot={snapshot} />
          ))}
        </ul>
      ) : (
        <p className="py-4 text-center text-xs text-muted-foreground">No transfers yet</p>
      )}
      {knownTargets.length > 0 ? (
        <div className="mt-3 space-y-1 border-t pt-2">
          <h3 className="text-xs font-medium text-muted-foreground">Transfer storage</h3>
          <p className="text-xs text-muted-foreground">
            Only transfer staging files are removed; published files are kept.
          </p>
          {knownTargets.map((targetId) => (
            <Button
              key={targetId}
              size="xs"
              variant="ghost"
              className="w-full justify-start truncate"
              aria-label={`Remove bigbud transfer files on ${targetId}`}
              onClick={() => void removeHostTransferFiles(targetId)}
            >
              Remove bigbud transfer files · {targetId}
            </Button>
          ))}
        </div>
      ) : null}
    </section>
  );
}
