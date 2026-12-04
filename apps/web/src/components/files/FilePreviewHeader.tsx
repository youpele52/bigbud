import { EllipsisVerticalIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useLayoutEffect, useRef, useState } from "react";
import { Popover, PopoverTrigger, PopoverPopup } from "../ui/popover";
import { FilePreviewHistoryButton } from "./FilePreviewHistoryButton";
import { XIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { writeFilesPanelDragEntry } from "./filesPanel.dnd";
import { isRemoteExecutionTargetId } from "@bigbud/contracts/core/baseSchemas";
import { workspaceRelativePath } from "../transfers/transferDrop.logic";
import {
  canStartFinderDrag,
  dragRemoteItemToFinder,
  finderDragRowRect,
} from "../transfers/finderPromise";

interface FilePreviewHeaderProps {
  readonly breadcrumb: ReadonlyArray<{ id: string; label: string }>;
  readonly absolutePath: string;
  readonly workspaceRoot?: string | undefined;
  readonly executionTargetId?: string | undefined;
  readonly canNavigateBack: boolean;
  readonly canNavigateForward: boolean;
  readonly onNavigateBack: () => void;
  readonly onNavigateForward: () => void;
  readonly onClose?: (() => void) | undefined;
  readonly onContextMenu?: ((event: React.MouseEvent<HTMLDivElement>) => void) | undefined;
  readonly leadingActions?: React.ReactNode;
  readonly actions?: React.ReactNode;
}

export function FilePreviewHeader({
  breadcrumb,
  absolutePath,
  workspaceRoot,
  executionTargetId,
  canNavigateBack,
  canNavigateForward,
  onNavigateBack,
  onNavigateForward,
  onClose,
  onContextMenu,
  leadingActions,
  actions,
}: FilePreviewHeaderProps) {
  const header = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const element = header.current;
    if (!element) return;
    const measure = () => {
      const width = element.getBoundingClientRect().width;
      setCompact(width > 0 && width < 460);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const remote =
    executionTargetId && isRemoteExecutionTargetId(executionTargetId)
      ? executionTargetId
      : undefined;
  const relativePath =
    remote && workspaceRoot ? workspaceRelativePath(workspaceRoot, absolutePath) : null;
  const finder =
    remote &&
    relativePath &&
    !relativePath.includes("\\") &&
    typeof window !== "undefined" &&
    !!window.desktopBridge?.transferBeginFinderDrop;
  const shortBreadcrumb = breadcrumb.length > 1 ? breadcrumb.slice(-2) : breadcrumb;
  // Side tracks never shrink below their controls and split leftover space equally,
  // so the path stays centered and truncates only when the header gets tight.
  return (
    <div
      className="group/preview-header grid min-w-0 grid-cols-[minmax(max-content,1fr)_minmax(0,max-content)_minmax(max-content,1fr)] items-center gap-1 border-b border-border px-2 py-2"
      ref={header}
      data-compact={compact || undefined}
      data-file-preview-header
      onContextMenu={onContextMenu}
    >
      <div className="flex items-center gap-1 justify-self-start">
        {!compact && <FilePreviewHistoryButton recent />}
        <FilePreviewHistoryButton back canStep={canNavigateBack} step={onNavigateBack} />
        <FilePreviewHistoryButton canStep={canNavigateForward} step={onNavigateForward} />
        {compact ? (
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  title="More file actions"
                  aria-label="More file actions"
                >
                  <HugeiconsIcon icon={EllipsisVerticalIcon} size={16} aria-hidden="true" />
                </Button>
              }
            />
            <PopoverPopup
              align="start"
              sideOffset={2}
              className="[&_[data-slot=popover-viewport]]:p-1"
            >
              <div className="flex items-center gap-1">
                <FilePreviewHistoryButton recent />
                {leadingActions}
              </div>
            </PopoverPopup>
          </Popover>
        ) : leadingActions ? (
          <div className="ml-1 flex items-center gap-1">{leadingActions}</div>
        ) : null}
      </div>
      <div className="min-w-0" aria-label={absolutePath} data-file-preview-identity>
        <div className="flex min-w-0 items-center gap-1 overflow-hidden text-xs">
          {shortBreadcrumb.map((part, index) => (
            <span key={part.id} className="flex min-w-0 items-center gap-1">
              {index > 0 ? <span className="text-muted-foreground/45">&gt;</span> : null}
              {index === shortBreadcrumb.length - 1 ? (
                <Tooltip>
                  <TooltipTrigger
                    delay={0}
                    render={
                      <span
                        draggable
                        className={cn(
                          "cursor-grab truncate font-medium text-foreground active:cursor-grabbing",
                          finder && "select-none",
                        )}
                        data-finder-promise-name={finder ? part.label : undefined}
                        onDragStart={(event) => {
                          if (
                            finder &&
                            remote &&
                            relativePath &&
                            workspaceRoot &&
                            canStartFinderDrag(part.label)
                          ) {
                            event.preventDefault();
                            void dragRemoteItemToFinder(
                              remote,
                              workspaceRoot,
                              relativePath,
                              part.label,
                              "file",
                              finderDragRowRect(event.currentTarget),
                            );
                            return;
                          }
                          if (
                            !writeFilesPanelDragEntry(event.dataTransfer, {
                              name: part.label,
                              path: absolutePath,
                              entryKind: "file",
                              ...(remote && workspaceRoot
                                ? { executionTargetId: remote, workspaceRoot }
                                : {}),
                            })
                          )
                            event.preventDefault();
                        }}
                      >
                        {part.label}
                      </span>
                    }
                  />
                  <TooltipPopup>{absolutePath}</TooltipPopup>
                </Tooltip>
              ) : (
                <span className={cn("truncate", "text-muted-foreground/75")}>{part.label}</span>
              )}
            </span>
          ))}
        </div>
      </div>
      <div className="flex items-center gap-2 justify-self-end">
        {actions}
        {onClose ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onClose}
            className="size-6 sm:size-6"
            aria-label="Close file"
            title="Close file"
          >
            <XIcon />
          </Button>
        ) : null}
      </div>
    </div>
  );
}
