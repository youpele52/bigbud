import { useTimestampFormat } from "~/hooks/useTimestampFormat";
import { formatClock } from "~/utils/timestamp/timestamp.utils";
import { ChevronDownIcon } from "lucide-react";
import { openLinkFromClick } from "~/lib/openLink";
import { cn } from "~/lib/utils";
import { useState } from "react";
import type {
  MaintenanceProgram,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

import { Button } from "../ui/button";
import { Collapsible, CollapsibleContent } from "../ui/collapsible";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { toastManager } from "../ui/toast.manager";
import { Switch } from "../ui/switch";
import { callMaintenance } from "./maintenance.client";
import { ANTIGRAVITY_SETUP_URL } from "../chat/provider/antigravityProviderCopy";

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

type FormatTimestamp = (value: number | null) => string;

function ProgramDetails({
  program,
  formatTimestamp,
}: {
  program: MaintenanceProgram;
  formatTimestamp: FormatTimestamp;
}) {
  return (
    <dl className="grid gap-x-4 gap-y-1 text-xs text-muted-foreground sm:grid-cols-2">
      <div>
        <dt className="inline">Installed: </dt>
        <dd className="inline">
          {program.installed ??
            (program.category === "missing" ? "Not installed" : "Version unknown")}
        </dd>
      </div>
      <div>
        <dt className="inline">Running: </dt>
        <dd className="inline">{program.running ?? "Unknown"}</dd>
      </div>
      <div>
        <dt className="inline">Available: </dt>
        <dd className="inline">{program.available ?? "No update found"}</dd>
      </div>
      <div>
        <dt className="inline">Installer: </dt>
        <dd className="inline">{program.installer}</dd>
      </div>
      <div>
        <dt className="inline">Location: </dt>
        <dd className="inline break-all">{program.path ?? "Not detected"}</dd>
      </div>
      <div>
        <dt className="inline">Last check: </dt>
        <dd className="inline">{formatTimestamp(program.lastChecked)}</dd>
      </div>
      {program.nextCheck !== null ? (
        <div>
          <dt className="inline">Next eligible run: </dt>
          <dd className="inline">{formatTimestamp(program.nextCheck)}</dd>
        </div>
      ) : null}
      {program.reason ? (
        <div className="sm:col-span-2">
          <dt className="inline">Status: </dt>
          <dd className="inline">{program.reason}</dd>
        </div>
      ) : null}
      {program.releaseNotes ? (
        <div className="sm:col-span-2">
          <dt className="inline">Release notes: </dt>
          <dd className="inline">{program.releaseNotes}</dd>
        </div>
      ) : null}
    </dl>
  );
}

function ProgramRow({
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
  const act = async (
    action: "toggleChecks" | "checkProgram" | "toggle" | "update" | "skip" | "retry" | "cancel",
    enabled?: boolean,
  ) => {
    if (busy) return;
    setPending(action);
    try {
      const next =
        action === "toggle" || action === "toggleChecks"
          ? await callMaintenance({
              action,
              revision: snapshot.revision,
              installationId: program.id,
              enabled: Boolean(enabled),
            })
          : await callMaintenance({ action, installationId: program.id });
      if (!next) throw new Error("Unavailable maintenance request");
      onSnapshot(next);
      if (action === "checkProgram") {
        const result = next.programs.find((row) => row.id === program.id);
        if (result)
          toastManager.add({
            type: "success",
            title: `Checked ${result.name}`,
            description: result.available
              ? `Version ${result.available} is available.`
              : "No new version found.",
          });
      }
    } catch {
      toastManager.add({
        type: "error",
        title:
          action === "checkProgram"
            ? `Could not check ${program.name}`
            : `Could not update ${program.name}`,
        description: "Open Maintenance to check its status, then try again.",
      });
    } finally {
      setPending(null);
    }
  };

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
            onClick={() => void act("checkProgram")}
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
              onCheckedChange={(enabled) => void act("toggleChecks", enabled)}
            />
          </label>
        </>
      ) : null}
      {installed && program.canCancel ? (
        <Button size="xs" variant="outline" disabled={busy} onClick={() => void act("cancel")}>
          Cancel
        </Button>
      ) : null}
    </div>
  );

  return (
    <SettingsRow
      title={
        <>
          <span>{program.name}</span>
          {version ? (
            <span className="ml-1.5 text-sm font-light text-muted-foreground">{version}</span>
          ) : null}
        </>
      }
      description={`${program.host} · ${program.status}${program.progress === null ? "" : ` · ${Math.round(program.progress * 100)}%`}`}
      status={
        program.category === "missing" ? (
          "Not installed. Set up manually from the original source; Maintenance will not install missing tools."
        ) : program.status === "failed" && program.reason ? (
          <span className="text-xs">{program.reason}</span>
        ) : !program.canCheck && program.checkReason ? (
          <span className="text-xs">{program.checkReason}</span>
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
                  <label className="flex items-center gap-2 text-sm">
                    Auto-install
                    <Switch
                      tone="success"
                      aria-label={`Auto-install updates for ${program.name}`}
                      checked={program.enabled}
                      disabled={busy}
                      onCheckedChange={(enabled) => void act("toggle", enabled)}
                    />
                  </label>
                ) : !program.canUpdate && program.category === "program" ? (
                  <p className="text-xs text-muted-foreground">
                    Update manually using the original installer or package manager.
                  </p>
                ) : null}
                {program.canUpdate ? (
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={`Update now for ${program.name}`}
                    disabled={busy}
                    onClick={() => void act("update")}
                  >
                    Update now
                  </Button>
                ) : null}
                {program.status === "failed" ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void act("retry")}
                  >
                    Retry
                  </Button>
                ) : null}
                {program.canUpdate && program.available && program.status !== "Release skipped" ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void act("skip")}
                  >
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
            <ProgramDetails program={program} formatTimestamp={formatTimestamp} />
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
    </SettingsRow>
  );
}

const CATEGORY_TITLES = {
  program: "Programs",
  managed: "Managed components",
  missing: "Missing dependencies",
} as const;

export function MaintenanceProgramsSection({
  snapshot,
  onSnapshot,
}: {
  snapshot: MaintenanceSnapshot;
  onSnapshot: (snapshot: MaintenanceSnapshot) => void;
}) {
  const timestampFormat = useTimestampFormat();
  const formatTimestamp = (value: number | null) =>
    value === null ? "Not checked yet" : formatClock(value, timestampFormat, "date-time");
  return (
    <>
      {(["program", "managed", "missing"] as const).map((category) => {
        const programs = snapshot.programs.filter((program) => program.category === category);
        return (
          <SettingsSection
            key={category}
            id={
              category === "program"
                ? "maintenance-programs"
                : category === "managed"
                  ? "maintenance-managed"
                  : "maintenance-missing"
            }
            title={CATEGORY_TITLES[category]}
          >
            {programs.map((program) => (
              <ProgramRow
                key={program.id}
                formatTimestamp={formatTimestamp}
                program={program}
                snapshot={snapshot}
                onSnapshot={onSnapshot}
              />
            ))}
          </SettingsSection>
        );
      })}
    </>
  );
}
