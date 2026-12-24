import { memo, type ReactNode, useId, useCallback, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { ExecutionTargetId } from "@bigbud/contracts";
import { type TimestampFormat } from "@bigbud/contracts/settings";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, EllipsisIcon, XIcon } from "lucide-react";

import { cn, randomUUID } from "~/lib/utils";

import type { ActivePlanState, LatestProposedPlanState } from "../../../logic/session";
import {
  buildProposedPlanMarkdownFilename,
  downloadPlanAsTextFile,
  normalizePlanMarkdownForExport,
  proposedPlanTitle,
  stripDisplayedPlanMarkdown,
} from "../../../logic/proposed-plan";
import { readNativeApi } from "../../../rpc/nativeApi";
import { useExpandableText } from "../common/useExpandableText";
import { ChatTimestamp } from "../common/ChatTimestamp";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { Button } from "../../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import { toastManager } from "../../ui/toast";
import { AgentWorkingBlob } from "../../ui/agent-working-blob";
import { FloatingPanelSurface } from "../../ui/FloatingPanelSurface";
import ChatMarkdown from "../common/ChatMarkdown";

function stepStatusIcon(status: string): ReactNode {
  if (status === "completed") {
    return (
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-success/18 bg-muted/18 text-success-foreground">
        <CheckIcon className="size-3" />
      </span>
    );
  }
  if (status === "inProgress") {
    return (
      <span
        aria-label="Current step"
        className="inline-flex size-5 shrink-0 items-center justify-center"
      >
        <AgentWorkingBlob />
      </span>
    );
  }
  return (
    <span className="inline-flex size-5 shrink-0 items-center justify-center">
      <span className="h-1.5 w-1.5 rounded-full border border-border/60 bg-transparent" />
    </span>
  );
}

function PlanStepText({ step }: { step: ActivePlanState["steps"][number] }) {
  const id = useId();
  const { textRef, expanded, canExpand, toggle } = useExpandableText(step.step, step.status, 3);
  const animation = useRef<Animation | null>(null);
  const [collapsing, setCollapsing] = useState(false);

  function togglePreview() {
    const text = textRef.current;
    const container = text?.parentElement;
    if (!text || !container) return;
    const from = container.getBoundingClientRect().height;
    animation.current?.cancel();
    toggle();
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setCollapsing(false);
      return;
    }
    // Keep all lines laid out until the closing animation reaches the two-line clamp.
    setCollapsing(expanded);
    const targetHeight = () => {
      const lineHeight = parseFloat(getComputedStyle(text).lineHeight);
      const fullHeight = text.scrollHeight;
      return expanded && fullHeight > 3 * lineHeight + 1 ? 2 * lineHeight : fullHeight;
    };
    const to = targetHeight();
    const transition = container.animate([{ height: `${from}px` }, { height: `${to}px` }], {
      duration: 260,
      easing: "ease-out",
      fill: "forwards",
    });
    animation.current = transition;
    // A reflow can invalidate the pixel destination while the wrapper is animating.
    const observer = new ResizeObserver(() => {
      if (animation.current === transition && targetHeight() !== to) settle();
    });
    observer.observe(text);
    transition.addEventListener("cancel", () => observer.disconnect(), { once: true });
    transition.addEventListener("finish", settle, { once: true });
    function settle() {
      observer.disconnect();
      if (animation.current !== transition) return;
      if (expanded) flushSync(() => setCollapsing(false));
      transition.cancel();
      animation.current = null;
    }
  }

  return (
    <div className="min-w-0 flex-1">
      <div className="overflow-hidden">
        <p
          ref={textRef}
          id={id}
          className={cn(
            "text-[13px] leading-5 [overflow-wrap:anywhere]",
            canExpand && !expanded && !collapsing && "line-clamp-2",
            step.status === "completed"
              ? "text-muted-foreground/52 line-through decoration-muted-foreground/20"
              : step.status === "inProgress"
                ? "font-medium text-foreground/92"
                : "text-muted-foreground/68",
          )}
        >
          {step.step}
        </p>
      </div>
      {canExpand ? (
        <button
          type="button"
          className="block text-left text-xs leading-5 text-muted-foreground/60 transition-colors hover:text-muted-foreground/80 motion-reduce:transition-none"
          aria-controls={id}
          aria-expanded={expanded}
          onClick={togglePreview}
        >
          {expanded ? "See less" : "See more"}
        </button>
      ) : null}
    </div>
  );
}

interface FloatingPlanCardProps {
  activePlan: ActivePlanState | null;
  activeProposedPlan: LatestProposedPlanState | null;
  label?: string;
  markdownCwd: string | undefined;
  workspaceRoot: string | undefined;
  workspaceExecutionTargetId?: ExecutionTargetId | undefined;
  timestampFormat: TimestampFormat;
  onClose: () => void;
}

export const FloatingPlanCard = memo(function FloatingPlanCard({
  activePlan,
  activeProposedPlan,
  label = "Plan",
  markdownCwd,
  workspaceRoot,
  workspaceExecutionTargetId,
  timestampFormat,
  onClose,
}: FloatingPlanCardProps) {
  const [proposedPlanExpanded, setProposedPlanExpanded] = useState(false);
  const [isSavingToWorkspace, setIsSavingToWorkspace] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard();

  const planMarkdown = activeProposedPlan?.planMarkdown ?? null;
  const displayedPlanMarkdown = planMarkdown ? stripDisplayedPlanMarkdown(planMarkdown) : null;
  const planTitle = planMarkdown ? proposedPlanTitle(planMarkdown) : null;
  const cardTimestamp = activePlan?.createdAt ?? activeProposedPlan?.createdAt ?? null;
  const stepKeyCounts = new Map<string, number>();

  const handleCopyPlan = useCallback(() => {
    if (!planMarkdown) return;
    copyToClipboard(planMarkdown);
  }, [copyToClipboard, planMarkdown]);

  const handleDownload = useCallback(() => {
    if (!planMarkdown) return;
    const filename = buildProposedPlanMarkdownFilename(planMarkdown);
    downloadPlanAsTextFile(filename, normalizePlanMarkdownForExport(planMarkdown));
  }, [planMarkdown]);

  const handleSaveToWorkspace = useCallback(() => {
    const api = readNativeApi();
    if (!api || !workspaceRoot || !planMarkdown) return;
    const filename = buildProposedPlanMarkdownFilename(planMarkdown);
    setIsSavingToWorkspace(true);
    void api.projects
      .writeFile({
        cwd: workspaceRoot,
        operationId: `workspace-write-${randomUUID()}`,
        ...(workspaceExecutionTargetId ? { executionTargetId: workspaceExecutionTargetId } : {}),
        relativePath: filename,
        contents: normalizePlanMarkdownForExport(planMarkdown),
      })
      .then((result) => {
        toastManager.add({
          type: "success",
          title: "Plan saved",
          description: result.relativePath,
        });
      })
      .catch((error) => {
        toastManager.add({
          type: "error",
          title: "Could not save plan",
          description: error instanceof Error ? error.message : "An error occurred.",
        });
      })
      .then(
        () => setIsSavingToWorkspace(false),
        () => setIsSavingToWorkspace(false),
      );
  }, [planMarkdown, workspaceExecutionTargetId, workspaceRoot]);

  return (
    <FloatingPanelSurface>
      <div className="flex items-start justify-between gap-3 border-b border-border/60 px-4 py-3">
        <div className="min-w-0">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-sm font-medium text-foreground/92">{label}</span>
            {cardTimestamp ? (
              <span className="truncate text-sm text-muted-foreground/55">
                <ChatTimestamp createdAt={cardTimestamp} timestampFormat={timestampFormat} />
              </span>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {planMarkdown ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="text-muted-foreground/50 hover:text-foreground/70"
                    aria-label="Plan actions"
                  />
                }
              >
                <EllipsisIcon className="size-3.5" />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem onClick={handleCopyPlan}>
                  {isCopied ? "Copied!" : "Copy to clipboard"}
                </MenuItem>
                <MenuItem onClick={handleDownload}>Download as markdown</MenuItem>
                <MenuItem
                  onClick={handleSaveToWorkspace}
                  disabled={!workspaceRoot || isSavingToWorkspace}
                >
                  Save to workspace
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : null}
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={onClose}
            aria-label={`Close ${label.toLowerCase()} card`}
            className="text-muted-foreground/50 hover:text-foreground/70"
          >
            <XIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 py-4 [scrollbar-gutter:stable]">
        <div className="space-y-4">
          {activePlan?.explanation ? (
            <p className="text-[13px] leading-5 [overflow-wrap:anywhere] text-foreground/80">
              {activePlan.explanation}
            </p>
          ) : null}

          {activePlan && activePlan.steps.length > 0 ? (
            <div className="space-y-1.5">
              <p className="mb-2 text-sm font-medium text-foreground/90">Steps</p>
              {activePlan.steps.map((step) => {
                const stepKey = step.step;
                const occurrence = stepKeyCounts.get(stepKey) ?? 0;
                stepKeyCounts.set(stepKey, occurrence + 1);
                return (
                  <div
                    key={`${activePlan.turnId}:${stepKey}:${occurrence}`}
                    className={cn(
                      "flex items-center gap-2.5 rounded-xl border px-2.5 py-2.5 transition-colors duration-200",
                      step.status === "inProgress" &&
                        "border-border/45 bg-accent/18 shadow-[inset_0_1px_0_rgba(255,255,255,0.02)]",
                      step.status === "completed" &&
                        "border-success/14 bg-muted/18 shadow-[inset_0_1px_0_rgba(255,255,255,0.02)]",
                      step.status !== "inProgress" &&
                        step.status !== "completed" &&
                        "border-border/35 bg-transparent",
                    )}
                  >
                    {stepStatusIcon(step.status)}
                    <PlanStepText step={step} />
                  </div>
                );
              })}
            </div>
          ) : null}

          {planMarkdown ? (
            <div className="space-y-2">
              <button
                type="button"
                className="group flex w-full items-center gap-1.5 text-left"
                onClick={() => setProposedPlanExpanded((value) => !value)}
              >
                {proposedPlanExpanded ? (
                  <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground/40 transition-transform" />
                ) : (
                  <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground/40 transition-transform" />
                )}
                <span
                  className={cn(
                    "text-sm font-medium text-foreground/90",
                    "truncate group-hover:text-muted-foreground/60",
                  )}
                >
                  {planTitle ?? "Full Plan"}
                </span>
              </button>
              {proposedPlanExpanded ? (
                <div className="rounded-xl border border-border/50 bg-muted/12 p-3">
                  <ChatMarkdown
                    text={displayedPlanMarkdown ?? ""}
                    cwd={markdownCwd}
                    isStreaming={false}
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          {!activePlan && !planMarkdown ? (
            <div className="flex flex-col items-center justify-center py-8 text-center">
              <p className="text-sm text-muted-foreground/40">No active plan yet.</p>
              <p className="mt-1 text-xs text-muted-foreground/30">
                Plans will appear here when generated.
              </p>
            </div>
          ) : null}
        </div>
      </div>
    </FloatingPanelSurface>
  );
});

export type { FloatingPlanCardProps };
