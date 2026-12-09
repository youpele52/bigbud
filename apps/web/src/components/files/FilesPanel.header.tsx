import { Folder03Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ComponentProps, ReactNode } from "react";

import { FilePreviewHistoryButton } from "./FilePreviewHistoryButton";
import { isElectron } from "~/config/env";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export function FilesPanelHeader({
  treeControl,
  keptOpen = false,
  actions,
}: {
  readonly treeControl?: ComponentProps<typeof Button> | undefined;
  readonly keptOpen?: boolean;
  /** Header actions before the tree toggle (the add file/folder menu). */
  readonly actions?: ReactNode;
}) {
  const treeLabel = keptOpen ? "Close file tree" : "Keep file tree open";
  return (
    <div
      data-files-panel-header
      className={cn(
        "flex h-11 shrink-0 items-center justify-between border-b border-border px-3",
        isElectron && "drag-region",
      )}
    >
      <div className="flex items-center gap-1">
        <span className="inline-flex [-webkit-app-region:no-drag]">
          <FilePreviewHistoryButton recent />
        </span>
      </div>
      {treeControl || actions ? (
        <div
          className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]"
          data-files-panel-controls
        >
          {actions}
          {treeControl ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    {...treeControl}
                    className={cn(
                      "shrink-0 [-webkit-app-region:no-drag]",
                      keptOpen && "bg-accent text-accent-foreground",
                    )}
                    data-files-tree-toggle
                    aria-label={treeLabel}
                    aria-pressed={keptOpen}
                    variant="toolbar"
                    size="icon-xs"
                  >
                    <HugeiconsIcon
                      icon={Folder03Icon}
                      size={16}
                      strokeWidth={1.5}
                      className="size-4"
                      aria-hidden="true"
                    />
                  </Button>
                }
              />
              <TooltipPopup side="bottom">{treeLabel}</TooltipPopup>
            </Tooltip>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
