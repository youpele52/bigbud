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
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  canRegisterPublishedTransferDrag,
  getTransferDownloadGrantId,
  registerPublishedTransferDrag,
  startPublishedTransferDrag,
  usePublishedTransferDragId,
} from "./fileTransferActions";
import { transferItemName, transferStateLabel } from "./TransferPanel.labels";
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
  if (!value || !Number.isFinite(Date.parse(value))) {
    return <span className="text-xs text-muted-foreground">Completion time unavailable</span>;
  }
  return (
    <time
      className="text-xs text-muted-foreground"
      dateTime={value}
      title={formatHumanReadableDate(value, "date-time")}
    >
      {formatRelativeTimeLabel(value)}
    </time>
  );
}

function CompletedItemRow({
  item,
  transferId,
  completedAt,
  theme,
}: {
  item: TransferPublished;
  transferId: string;
  completedAt: string | undefined;
  theme: "light" | "dark";
}) {
  const { destinationPath, kind } = item;
  const name = transferItemName(destinationPath);
  return (
    <li className="flex items-start gap-2.5 py-2 text-sm">
      <div className="min-w-0 flex-1 space-y-0.5">
        <Popover>
          <PopoverTrigger
            openOnHover
            delay={250}
            aria-label={`Show path for ${name}`}
            className="flex max-w-full items-center gap-2.5 rounded-sm text-left font-medium hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            <VscodeEntryIcon
              pathValue={name}
              kind={kind ?? inferTransferEntryKindFromPath(name)}
              theme={theme}
            />
            <bdi className="truncate">{name}</bdi>
          </PopoverTrigger>
          <PopoverPopup
            aria-label="Destination path"
            tooltipStyle
            align="start"
            className="max-w-[min(22rem,calc(100vw-2rem))]"
          >
            <p className="select-text text-xs [overflow-wrap:anywhere]">
              <bdi>{destinationPath}</bdi>
            </p>
          </PopoverPopup>
        </Popover>
        <p className="pl-6.5 text-xs text-muted-foreground">
          {item.sizeBytes !== undefined ? <>{formatBytes(item.sizeBytes)} · </> : null}
          <CompletionTime value={completedAt} />
        </p>
      </div>
      <PublishedFileDragHandle transferId={transferId} destinationPath={destinationPath} />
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
      {newestFirst.map(({ transferId, published, completedAt, state, warnings }) => (
        <Fragment key={transferId}>
          {published.map((item) => (
            <CompletedItemRow
              key={item.destinationPath}
              item={item}
              transferId={transferId}
              completedAt={completedAt}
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
      ))}
    </ul>
  );
}

export function CompletedTransfers({ snapshots }: { snapshots: readonly TransferSnapshot[] }) {
  return (
    <Collapsible>
      <CollapsibleRowTrigger className="w-full py-2 text-sm">
        <span className="font-medium">Completed transfers</span>
        <span className="text-xs text-muted-foreground">{snapshots.length}</span>
      </CollapsibleRowTrigger>
      <CollapsiblePanel>
        <CompletedTransferList snapshots={snapshots} />
      </CollapsiblePanel>
    </Collapsible>
  );
}
