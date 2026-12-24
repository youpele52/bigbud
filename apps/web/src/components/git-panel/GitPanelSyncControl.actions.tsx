import type { GitStatusResult } from "@bigbud/contracts";
import { CloudUploadIcon, DownloadIcon, LoaderCircleIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useFetchPresentation } from "./GitPanelLastFetch";
import { Button } from "~/components/ui/button";
import type { GitSyncAction, GitSyncIssue } from "./GitPanelSyncPrompt";

export function actionsForStatus(status: GitStatusResult | null): GitSyncAction[] {
  if (!status) return ["fetch"];
  const actions: GitSyncAction[] = [];
  if (status.behindCount > 0) actions.push("pull");
  if (status.aheadCount > 0) actions.push("push");
  if (actions.length === 0) actions.push("fetch");
  return actions;
}

export interface GitPanelSyncActionButton {
  action: GitSyncAction;
  label: string;
  issue: GitSyncIssue | null;
}

export function GitPanelSyncActionButtons({
  status,
  fetching,
  failedAt,
  actions,
  disabled,
  onAction,
}: {
  status: GitStatusResult | null;
  fetching: boolean;
  failedAt: number | null;
  actions: GitPanelSyncActionButton[];
  disabled: boolean;
  onAction: (action: GitSyncAction) => void;
}) {
  const { tone, caption } = useFetchPresentation(status, fetching, failedAt);
  return (
    <>
      {caption && (
        <span
          className="text-[11px] text-muted-foreground/80"
          title="Fetches observed by this server; external fetches may not be included."
        >
          {caption}
        </span>
      )}
      <div className="flex items-center gap-1">
        {actions.map((entry) => (
          <Button
            key={entry.action}
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => onAction(entry.action)}
            title={
              entry.action === "push"
                ? entry.label
                : entry.issue
                  ? "Review this Git issue"
                  : undefined
            }
            aria-label={entry.label}
            className={cn(
              "h-auto justify-start px-1 py-1 text-foreground active:bg-accent",
              entry.action === "fetch" &&
                !entry.issue && [
                  tone === "synced" &&
                    "text-muted-foreground hover:text-foreground focus-visible:text-foreground",
                  tone === "working" && "text-blue-500",
                  tone === "failed" && "text-destructive",
                ],
            )}
          >
            {entry.action === "fetch" && tone === "working" ? (
              <LoaderCircleIcon aria-hidden="true" className="size-3.5 animate-spin" />
            ) : entry.action === "push" ? (
              <CloudUploadIcon aria-hidden="true" className="size-3.5" />
            ) : (
              <DownloadIcon aria-hidden="true" className="size-3.5" />
            )}
            <span className="text-xs font-medium">
              {entry.action === "push" || entry.action === "pull"
                ? entry.label.replace(/ (\d+) commits?$/, " ($1)")
                : tone === "working"
                  ? "Fetching…"
                  : entry.label}
            </span>
          </Button>
        ))}
      </div>
    </>
  );
}
