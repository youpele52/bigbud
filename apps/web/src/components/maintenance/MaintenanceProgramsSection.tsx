import { openLinkFromClick } from "~/lib/openLink";
import { useState } from "react";
import type {
  MaintenanceProgram,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { toastManager } from "../ui/toast.manager";
import { Switch } from "../ui/switch";
import { callMaintenance } from "./maintenance.client";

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
]);
function formatTimestamp(value: number | null): string {
  return value === null ? "Not checked yet" : new Date(value).toLocaleString();
}

function ProgramDetails({ program }: { program: MaintenanceProgram }) {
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
  snapshot,
  onSnapshot,
}: {
  program: MaintenanceProgram;
  snapshot: MaintenanceSnapshot;
  onSnapshot: (snapshot: MaintenanceSnapshot) => void;
}) {
  const [busy, setBusy] = useState(false);
  const act = async (
    action: "toggle" | "update" | "skip" | "retry" | "cancel",
    enabled?: boolean,
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      const next =
        action === "toggle"
          ? await callMaintenance({
              action,
              revision: snapshot.revision,
              installationId: program.id,
              enabled: Boolean(enabled),
            })
          : await callMaintenance({ action, installationId: program.id });
      if (!next) throw new Error("Unavailable maintenance request");
      onSnapshot(next);
    } catch {
      toastManager.add({
        type: "error",
        title: `Could not update ${program.name}`,
        description: "Open Maintenance to check its status, then try again.",
      });
    } finally {
      setBusy(false);
    }
  };

  const setup = setupLinks.get(program.id);
  const controls = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {program.category === "missing" && setup ? (
        <Button variant="outline" size="xs" onClick={() => openLinkFromClick(setup)}>
          Setup guide
        </Button>
      ) : null}
      {program.category !== "missing" && program.canToggle ? (
        <Switch
          aria-label={`Automatic updates for ${program.name}`}
          checked={program.enabled}
          disabled={busy}
          onCheckedChange={(enabled) => void act("toggle", enabled)}
        />
      ) : null}
      {program.category !== "missing" && program.canUpdate ? (
        <Button size="xs" variant="outline" disabled={busy} onClick={() => void act("update")}>
          Update now
        </Button>
      ) : null}
      {program.category !== "missing" && program.status === "failed" ? (
        <Button size="xs" variant="outline" disabled={busy} onClick={() => void act("retry")}>
          Retry
        </Button>
      ) : null}
      {program.category !== "missing" &&
      program.canUpdate &&
      !!program.available &&
      program.status !== "Release skipped" ? (
        <Button size="xs" variant="ghost" disabled={busy} onClick={() => void act("skip")}>
          Skip this release
        </Button>
      ) : null}
      {program.category !== "missing" && program.canCancel ? (
        <Button size="xs" variant="outline" disabled={busy} onClick={() => void act("cancel")}>
          Cancel
        </Button>
      ) : null}
    </div>
  );

  return (
    <SettingsRow
      embedded
      title={program.name}
      description={`${program.host} · ${program.status}${program.progress === null ? "" : ` · ${Math.round(program.progress * 100)}%`}`}
      status={
        program.category === "missing" ? (
          "Not installed. Set up manually from the original source; Maintenance will not install missing tools."
        ) : program.reason ? (
          <span className="text-xs">{program.reason}</span>
        ) : undefined
      }
      control={controls}
      searchTerms={[program.host, program.category, program.installer, program.status]}
    >
      <div className="mt-3">
        <ProgramDetails program={program} />
      </div>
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
