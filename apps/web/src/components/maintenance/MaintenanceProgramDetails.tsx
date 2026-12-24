import type { MaintenanceProgram } from "@bigbud/contracts/server/maintenance.ts";

import { MaintenanceCompatibilityNote } from "./MaintenanceCompatibilityNote";

export type FormatTimestamp = (value: number | null) => string;

export function MaintenanceProgramDetails({
  program,
  formatTimestamp,
}: {
  program: MaintenanceProgram;
  formatTimestamp: FormatTimestamp;
}) {
  // No release source is asked for a user's own command; bigbud only knows when it ran.
  const own = !!program.ownCommand;
  return (
    <>
      <MaintenanceCompatibilityNote program={program} />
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
          <dd className="inline">
            {program.available ?? (own ? "Known after the command runs" : "No update found")}
          </dd>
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
          <dt className="inline">{own ? "Last attempt: " : "Last check: "}</dt>
          <dd className="inline">
            {own && program.lastChecked === null
              ? "Not run yet"
              : formatTimestamp(program.lastChecked)}
          </dd>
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
    </>
  );
}
