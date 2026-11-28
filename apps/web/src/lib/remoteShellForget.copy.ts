/**
 * Shared wording and toast ownership for the explicit "Forget remote shell" recovery, used by
 * both thread deletion and project (workspace) removal. Both failures share one toast slot, so
 * the latest offer owns it: an older inspection that resolves late never overwrites a newer one.
 *
 * @module remoteShellForget.copy
 */

let deletionToastOwner: string | null = null;

/** Marks which failure (`thread:<id>` / `project:<id>`) the shared deletion toast describes. */
export function claimDeletionToast(owner: string | null): void {
  deletionToastOwner = owner;
}

export function ownsDeletionToast(owner: string): boolean {
  return deletionToastOwner === owner;
}

export function remoteShellHostsLabel(hosts: ReadonlyArray<string>): string {
  return hosts.length > 0 ? hosts.join(", ") : "a remote host";
}

/** The running-process warning every Forget confirmation carries. */
export function remoteShellMayStillRunNotice(hosts: ReadonlyArray<string>): string {
  const where = remoteShellHostsLabel(hosts);
  return (
    `A shell on ${where} may still be running. bigbud cannot verify or stop it, and will stop ` +
    "tracking it. Stop it on that host yourself if it is still needed or still running."
  );
}

/** Why a legacy record can only be forgotten; empty when none of the records is legacy. */
export function legacyRemoteShellNotice(legacyCount: number | undefined): string {
  if (!legacyCount) return "";
  return legacyCount === 1
    ? "It was started by an older bigbud version whose shell launcher has been retired, so it can never be verified or stopped from bigbud."
    : `${legacyCount} of them were started by an older bigbud version whose shell launcher has been retired, so they can never be verified or stopped from bigbud.`;
}

export function joinNoticeParagraphs(paragraphs: ReadonlyArray<string>): string {
  return paragraphs.filter((paragraph) => paragraph.length > 0).join("\n\n");
}
