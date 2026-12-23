import { ChevronDownIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
  MaintenanceInput,
  MaintenanceProgram,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

import { openLinkFromClick } from "~/lib/openLink";
import { cn } from "~/lib/utils";
import { ANTIGRAVITY_SETUP_URL } from "../chat/provider/antigravityProviderCopy";
import { BrowserFaviconIcon } from "../browser/BrowserPanel.faviconIcon";
import { SettingsRow } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { Collapsible, CollapsibleContent } from "../ui/collapsible";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast.manager";
import { callMaintenance } from "./maintenance.client";
import {
  describeOperation,
  forgetUpdateStarted,
  isOperationActive,
  markUpdateStarted,
  takeApprovalAutoOpen,
} from "./maintenance.operation.logic";
import { MaintenanceApprovalDialog } from "./MaintenanceApprovalDialog";
import { toolLogoUrl } from "./maintenance.ownCommand.logic";
import { MaintenanceOwnCommandActions } from "./MaintenanceOwnCommandActions";
import { MaintenanceProgramDetails, type FormatTimestamp } from "./MaintenanceProgramDetails";
import { MaintenanceCompatibilityNote } from "./MaintenanceCompatibilityNote";
import { useRestartApplication } from "./useRestartApplication";

// Only app-owned documentation destinations, never URLs passed by an installer.
const setupLinks = new Map([
  ["gh", "https://cli.github.com/"],
  ["git", "https://git-scm.com/downloads"],
  ["pdftotext", "https://poppler.freedesktop.org/"],
  ["poppler", "https://poppler.freedesktop.org/"],
  ["tesseract", "https://tesseract-ocr.github.io/tessdoc/Installation.html"],
  ["tailscale", "https://tailscale.com/download"],
  ["ollama", "https://ollama.com/download"],
  ["codex", "https://github.com/openai/codex"],
  ["claudeAgent", "https://code.claude.com/docs/en/setup"],
  ["copilot", "https://github.com/github/copilot-cli"],
  ["devin", "https://docs.devin.ai/cli/"],
  ["muse", "https://dev.meta.ai/docs/muse-code"],
  ["antigravity", ANTIGRAVITY_SETUP_URL],
]);

export function MaintenanceProgramRow({
  program,
  formatTimestamp,
  snapshot,
  onSnapshot,
}: {
  program: MaintenanceProgram;
  formatTimestamp: FormatTimestamp;
  snapshot: MaintenanceSnapshot;
  onSnapshot: (snapshot: MaintenanceSnapshot) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const busy = pending !== null;
  const operation = program.operation ?? null;
  const updating = isOperationActive(operation);
  const progress = operation ? describeOperation(operation) : null;
  const reviewing = operation?.state === "needs_approval";
  const reviewRef = useRef<HTMLButtonElement>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const { restart, restarting } = useRestartApplication();

  useEffect(() => {
    if (takeApprovalAutoOpen(program.id, operation)) setReviewOpen(true);
  }, [program.id, operation]);

  const submit = async (input: MaintenanceInput): Promise<MaintenanceSnapshot | null> => {
    if (busy) return null;
    setPending(input.action);
    try {
      const next = await callMaintenance(input);
      if (!next) throw new Error("Unavailable maintenance request");
      onSnapshot(next);
      return next;
    } catch {
      toastManager.add({
        type: "error",
        title:
          input.action === "checkProgram"
            ? `Could not check ${program.name}`
            : input.action === "cancelOperation"
              ? `Could not cancel the ${program.name} update`
              : input.action === "removeCommand"
                ? `Could not remove ${program.name}`
                : `Could not update ${program.name}`,
        description: "Open Maintenance to check its status, then try again.",
      });
      return null;
    } finally {
      setPending(null);
    }
  };
  const act = (action: "skip" | "cancel") => void submit({ action, installationId: program.id });
  const toggle = (action: "toggle" | "toggleChecks", enabled: boolean) =>
    void submit({
      action,
      revision: snapshot.revision,
      installationId: program.id,
      enabled,
    });
  const check = async () => {
    const next = await submit({ action: "checkProgram", installationId: program.id });
    const result = next?.programs.find((row) => row.id === program.id);
    if (!result) return;
    toastManager.add({
      type: "success",
      title: `Checked ${result.name}`,
      description: result.available
        ? `Version ${result.available} is available.`
        : "No new version found.",
    });
  };
  const startUpdate = async (action: "update" | "retry") => {
    // Marked first: the reply can already carry the change list to review.
    markUpdateStarted(program.id);
    if (!(await submit({ action, installationId: program.id }))) forgetUpdateStarted(program.id);
  };
  const cancelOperation = async () => {
    if (operation && (await submit({ action: "cancelOperation", operationId: operation.id }))) {
      setReviewOpen(false);
    }
  };
  const approve = async (digest: string) => {
    if (operation && (await submit({ action: "approve", operationId: operation.id, digest }))) {
      setReviewOpen(false);
    }
  };

  const removeCommand = async () =>
    (await submit({ action: "removeCommand", installationId: program.id })) !== null;

  // The specific reason first; a row that may update later says nothing.
  const checkOnlyReason =
    program.category === "program" &&
    !program.canUpdate &&
    (program.canCheck || program.checkReason)
      ? (program.reason ?? program.checkReason)
      : !program.canCheck
        ? program.checkReason
        : undefined;
  const logo = toolLogoUrl(program.ownCommand?.website);
  const setup = setupLinks.get(program.id);
  const version = program.installed ?? program.running;
  const installed = program.category !== "missing";
  const history = isOpen
    ? snapshot.history.filter((notice) => notice.installationId === program.id).slice(0, 3)
    : [];
  const controls = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button
        size="sm"
        variant="ghost"
        className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground"
        onClick={() => setIsOpen((open) => !open)}
        aria-label={`Toggle ${program.name} details`}
        aria-expanded={isOpen}
      >
        <ChevronDownIcon className={cn("size-3.5 transition-transform", isOpen && "rotate-180")} />
      </Button>
      {program.category === "missing" && setup ? (
        <Button variant="outline" size="xs" onClick={() => openLinkFromClick(setup)}>
          Setup guide
        </Button>
      ) : null}
      {installed && program.canCheck ? (
        <>
          <Button
            size="xs"
            variant="outline"
            aria-label={`Check now for ${program.name}`}
            disabled={busy}
            onClick={() => void check()}
          >
            {pending === "checkProgram" ? "Checking…" : "Check now"}
          </Button>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            Auto-check
            <Switch
              tone="success"
              aria-label={`Automatic checks for ${program.name}`}
              checked={program.checksEnabled ?? false}
              disabled={busy}
              onCheckedChange={(enabled) => toggle("toggleChecks", enabled)}
            />
          </label>
        </>
      ) : null}
      {updating && operation.canCancel ? (
        <Button
          size="xs"
          variant="outline"
          aria-label={`Cancel the ${program.name} update`}
          disabled={busy}
          onClick={() => void cancelOperation()}
        >
          Cancel
        </Button>
      ) : installed && program.canCancel && !updating ? (
        <Button size="xs" variant="outline" disabled={busy} onClick={() => act("cancel")}>
          Cancel
        </Button>
      ) : null}
      {reviewing ? (
        <Button
          ref={reviewRef}
          size="xs"
          aria-label={`Review the ${program.name} update`}
          disabled={busy}
          onClick={() => setReviewOpen(true)}
        >
          Review
        </Button>
      ) : null}
      {program.needsAppRestart ? (
        <Button size="xs" disabled={restarting} onClick={restart}>
          Restart bigbud
        </Button>
      ) : null}
    </div>
  );

  return (
    <SettingsRow
      title={
        <>
          {logo ? (
            <span className="mr-1.5 inline-flex align-[-2px]">
              <BrowserFaviconIcon faviconUrl={logo} />
            </span>
          ) : null}
          <span>{program.name}</span>
          {version ? (
            <span className="ml-1.5 text-sm font-light text-muted-foreground">{version}</span>
          ) : null}
        </>
      }
      description={`${program.host} · ${program.status}${program.progress === null ? "" : ` · ${Math.round(program.progress * 100)}%`}`}
      status={
        program.needsAppRestart ? (
          `${program.name} was updated, but bigbud couldn't reconnect.`
        ) : progress ? (
          <span className="text-xs" role="status" aria-label={`${program.name} update`}>
            {progress}
          </span>
        ) : program.category === "missing" ? (
          "Not installed. Set up manually from the original source; Maintenance will not install missing tools."
        ) : program.status === "failed" && program.reason ? (
          <span className="text-xs">{program.reason}</span>
        ) : checkOnlyReason ? (
          <span className="text-xs">{checkOnlyReason}</span>
        ) : program.compatibilityNote && !isOpen ? (
          // Expanded details show the same note, so it appears in one place at a time.
          <MaintenanceCompatibilityNote program={program} />
        ) : undefined
      }
      control={controls}
      searchTerms={[
        program.name,
        program.host,
        program.category,
        program.installer,
        program.status,
      ]}
    >
      <Collapsible open={isOpen} onOpenChange={setIsOpen}>
        <CollapsibleContent>
          <div className="mt-3 space-y-3 border-t border-border/60 pt-3">
            {installed ? (
              <div className="flex flex-wrap items-center gap-3 empty:hidden">
                {program.canToggle ? (
                  <label className="flex flex-wrap items-center gap-2 text-sm">
                    Auto-install
                    <Switch
                      tone="success"
                      aria-label={`Auto-install updates for ${program.name}`}
                      checked={program.enabled}
                      disabled={busy}
                      onCheckedChange={(enabled) => toggle("toggle", enabled)}
                    />
                    {program.restartsService ? (
                      <span className="text-xs text-muted-foreground">
                        Updating also restarts {program.restartsService}.
                      </span>
                    ) : null}
                  </label>
                ) : !program.canUpdate && program.category === "program" ? (
                  <p className="text-xs text-muted-foreground">
                    Update manually using the original installer or package manager.
                  </p>
                ) : null}
                {program.canUpdate && !updating ? (
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={`Update now for ${program.name}`}
                    disabled={busy}
                    onClick={() => void startUpdate("update")}
                  >
                    Update now
                  </Button>
                ) : null}
                {program.status === "failed" && !updating ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void startUpdate("retry")}
                  >
                    Retry
                  </Button>
                ) : null}
                {program.canUpdate &&
                !updating &&
                program.available &&
                program.status !== "Release skipped" ? (
                  <Button size="xs" variant="ghost" disabled={busy} onClick={() => act("skip")}>
                    Skip this release
                  </Button>
                ) : null}
              </div>
            ) : null}
            {program.enabled &&
            program.canToggle &&
            (!snapshot.policy.checks || program.checksEnabled === false) ? (
              <p className="text-xs text-muted-foreground">
                Auto-install is paused while automatic checks are off.
              </p>
            ) : null}
            <MaintenanceOwnCommandActions
              program={program}
              snapshot={snapshot}
              disabled={busy || updating}
              onSnapshot={onSnapshot}
              onRemove={removeCommand}
            />
            <MaintenanceProgramDetails program={program} formatTimestamp={formatTimestamp} />
            {history.length > 0 ? (
              <div className="space-y-1 text-xs text-muted-foreground">
                <h4 className="font-medium text-foreground">Recent history</h4>
                {history.map((notice) => (
                  <p key={notice.id}>
                    {formatTimestamp(notice.timestamp)} · {notice.title} — {notice.description}
                  </p>
                ))}
              </div>
            ) : null}
          </div>
        </CollapsibleContent>
      </Collapsible>
      {operation && reviewing ? (
        <MaintenanceApprovalDialog
          program={program}
          operation={operation}
          open={reviewOpen}
          busy={busy}
          returnFocusRef={reviewRef}
          onClose={() => setReviewOpen(false)}
          onApprove={(digest) => void approve(digest)}
          onCancel={() => void cancelOperation()}
        />
      ) : null}
    </SettingsRow>
  );
}
