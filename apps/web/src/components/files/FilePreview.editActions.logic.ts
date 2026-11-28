export const SAVED_CONFIRMATION_MS = 25_000;

/** Only acknowledged writes receive the temporary green confirmation. */
export function isRecentFileSave(savedAt: number | null, now: number): boolean {
  return savedAt !== null && now - savedAt < SAVED_CONFIRMATION_MS;
}

const MiB = 1024 * 1024;
const mib = (bytes: number) => (bytes / MiB).toFixed(bytes < 10 * MiB ? 1 : 0);

const VERBS = {
  sending: "Sending to bigbud",
  uploading: "Uploading to host",
  writing: "Writing on host",
} as const;

/**
 * "Sending to bigbud 4 / 50 MiB…" (app to server), "Uploading to host 12 / 50 MiB…",
 * "Writing on host 30 / 50 MiB…", "Committing…" (E4c).
 */
export function describeSaveProgress(progress: {
  readonly phase: "sending" | "uploading" | "writing" | "committing";
  readonly doneBytes: number;
  readonly totalBytes: number;
}): string {
  if (progress.phase === "committing") return "Committing…";
  const verb = VERBS[progress.phase];
  return `${verb} ${mib(progress.doneBytes)} / ${mib(progress.totalBytes)} MiB…`;
}
