import { ArrowLeftIcon, ArrowRightIcon, XIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { writeFilesPanelDragEntry } from "./filesPanel.dnd";

interface FilePreviewHeaderProps {
  readonly breadcrumb: ReadonlyArray<{ id: string; label: string }>;
  readonly absolutePath: string;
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
  canNavigateBack,
  canNavigateForward,
  onNavigateBack,
  onNavigateForward,
  onClose,
  onContextMenu,
  leadingActions,
  actions,
}: FilePreviewHeaderProps) {
  const shortBreadcrumb = breadcrumb.length > 1 ? breadcrumb.slice(-2) : breadcrumb;
  // Side tracks never shrink below their controls and split leftover space equally,
  // so the path stays centered and truncates only when the header gets tight.
  return (
    <div
      className="grid min-w-0 grid-cols-[minmax(max-content,1fr)_minmax(0,max-content)_minmax(max-content,1fr)] items-center gap-1 border-b border-border px-2 py-2"
      data-file-preview-header
      onContextMenu={onContextMenu}
    >
      <div className="flex items-center gap-1 justify-self-start">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={!canNavigateBack}
          onClick={onNavigateBack}
          aria-label="Back"
          title="Back"
        >
          <ArrowLeftIcon />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={!canNavigateForward}
          onClick={onNavigateForward}
          aria-label="Forward"
          title="Forward"
        >
          <ArrowRightIcon />
        </Button>
        {leadingActions ? (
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
                        className="cursor-grab truncate font-medium text-foreground active:cursor-grabbing"
                        onDragStart={(event) => {
                          if (
                            !writeFilesPanelDragEntry(event.dataTransfer, {
                              name: part.label,
                              path: absolutePath,
                              entryKind: "file",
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
