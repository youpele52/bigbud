import { useTimestampFormat } from "~/hooks/useTimestampFormat";
import type {
  TransferPublished,
  TransferSnapshot,
} from "@bigbud/contracts/transfer/transfer.schema.ts";
import { formatBytes } from "@bigbud/shared/bytes";
import { GripVertical } from "lucide-react";
import { Fragment, useEffect } from "react";

import { useTheme } from "~/hooks/useTheme";
import { inferTransferEntryKindFromPath } from "~/lib/vscode-icons";
import { formatHumanReadableDate, formatRelativeTimeLabel } from "~/utils/timestamp";
import { VscodeEntryIcon } from "../chat/common/VscodeEntryIcon";
import { Collapsible, CollapsiblePanel, CollapsibleRowTrigger } from "../ui/collapsible";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  canRegisterPublishedTransferDrag,
  getTransferDownloadGrantId,
  registerPublishedTransferDrag,
  startPublishedTransferDrag,
  usePublishedTransferDragId,
} from "./fileTransferActions";
import { transferItemName, transferStateLabel } from "./TransferPanel.labels";
import { openCompletedTransferItem } from "./TransferPanel.open";
import { TransferWarnings } from "./TransferPanel.warnings";

function PublishedFileDragHandle({
  transferId,
  destinationPath,
}: {
  transferId: string;
  destinationPath: string;
}) {
  const destinationGrantId = getTransferDownloadGrantId(transferId);
  const dragId = usePublishedTransferDragId(transferId, destinationPath);
  const canRegister = canRegisterPublishedTransferDrag(transferId);
  useEffect(() => {
    if (!destinationGrantId || !canRegister) return;
    void registerPublishedTransferDrag(transferId, destinationPath).catch(() => undefined);
  }, [canRegister, destinationGrantId, destinationPath, transferId]);

  if (!canRegister || !dragId) return null;

  return (
    <button
      type="button"
      draggable
      aria-label={`Drag ${transferItemName(destinationPath)} to Finder`}
      title="Drag the saved item to Finder"
      className="inline-flex size-6 shrink-0 cursor-grab items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-ring"
      onDragStart={(event) => {
        if (!startPublishedTransferDrag(transferId, destinationPath, dragId)) {
          event.preventDefault();
        }
        void registerPublishedTransferDrag(transferId, destinationPath).catch(() => undefined);
      }}
    >
      <GripVertical aria-hidden="true" className="size-3.5" />
    </button>
  );
}

function CompletionTime({ value }: { value: string | undefined }) {
  const timestampFormat = useTimestampFormat();
  if (!value || !Number.isFinite(Date.parse(value))) {
    return <span className="text-xs text-muted-foreground">Completion time unavailable</span>;
  }
  return (
    <time
      className="text-xs text-muted-foreground"
      dateTime={value}
      title={formatHumanReadableDate(value, "date-time", timestampFormat)}
    >
      {formatRelativeTimeLabel(value)}
    </time>
  );
}

function CompletedItemRow({
  item,
  snapshot,
  theme,
}: {
  item: TransferPublished;
  snapshot: TransferSnapshot;
  theme: "light" | "dark";
}) {
  const { destinationPath, kind } = item;
  const name = transferItemName(destinationPath);
  const entryKind = kind ?? inferTransferEntryKindFromPath(name);
  return (
    <li className="flex items-start gap-2.5 py-2 text-sm">
      <div className="min-w-0 flex-1 space-y-0.5">
        <Tooltip>
          <TooltipTrigger
            type="button"
            aria-label={`Open ${name}`}
            onClick={() => void openCompletedTransferItem(snapshot, destinationPath, kind)}
            className="flex max-w-full items-center gap-2.5 rounded-sm text-left font-medium hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            <VscodeEntryIcon pathValue={name} kind={entryKind} theme={theme} />
            <bdi className="truncate">{name}</bdi>
          </TooltipTrigger>
          <TooltipPopup side="bottom" align="start" className="max-w-[min(22rem,calc(100vw-2rem))]">
            <bdi className="[overflow-wrap:anywhere]">{destinationPath}</bdi>
          </TooltipPopup>
        </Tooltip>
        <p className="pl-6.5 text-xs text-muted-foreground">
          {item.sizeBytes !== undefined ? <>{formatBytes(item.sizeBytes)} · </> : null}
          <CompletionTime value={snapshot.completedAt} />
        </p>
      </div>
      <PublishedFileDragHandle transferId={snapshot.transferId} destinationPath={destinationPath} />
    </li>
  );
}

function CompletedTransferList({ snapshots }: { snapshots: readonly TransferSnapshot[] }) {
  const { resolvedTheme } = useTheme();
  const newestFirst = snapshots.toSorted((a, b) =>
    (b.completedAt ?? "").localeCompare(a.completedAt ?? ""),
  );
  return (
    <ul className="divide-y pl-5">
      {newestFirst.map((snapshot) => {
        const { transferId, published, completedAt, state, warnings } = snapshot;
        return (
          <Fragment key={transferId}>
            {published.map((item) => (
              <CompletedItemRow
                key={item.destinationPath}
                item={item}
                snapshot={snapshot}
                theme={resolvedTheme}
              />
            ))}
            {state === "doneWithWarnings" || warnings.length > 0 ? (
              <li className="space-y-0.5 py-2 pl-6">
                <p className="text-xs text-warning-foreground">
                  {transferStateLabel.doneWithWarnings}
                </p>
                {published.length === 0 ? <CompletionTime value={completedAt} /> : null}
                <TransferWarnings warnings={warnings} />
              </li>
            ) : null}
          </Fragment>
        );
      })}
    </ul>
  );
}

export function CompletedTransfers({ snapshots }: { snapshots: readonly TransferSnapshot[] }) {
  return (
    <Collapsible>
      <CollapsibleRowTrigger className="w-full py-2 text-sm">
        <span className="font-medium">Completed</span>
        <span className="text-xs text-muted-foreground">{snapshots.length}</span>
      </CollapsibleRowTrigger>
      <CollapsiblePanel>
        <CompletedTransferList snapshots={snapshots} />
      </CollapsiblePanel>
    </Collapsible>
  );
}
