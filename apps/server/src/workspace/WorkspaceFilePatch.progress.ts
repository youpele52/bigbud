/**
 * E4c: progress of large patch saves, by operation id, for the app's progress display. Entries
 * live while their save runs and a short while after (so a last poll sees the end). Only the
 * connection that started a save reads its progress (second review, finding 6).
 *
 * @module WorkspaceFilePatch.progress
 */
import type { ProjectWriteFileProgress } from "@bigbud/contracts/workspace/projectWritePatch.ts";

import type { PatchProgressPhase } from "./WorkspaceFilePatch.ts";

const LINGER_MS = 30_000;
const MAX_ENTRIES = 256;
const entries = new Map<string, ProjectWriteFileProgress & { readonly at: number }>();
const owners = new Map<string, string>();

/** Records which connection started the save `operationId` (before it runs). */
export function claimPatchProgress(operationId: string, owner: string): void {
  if (!owners.has(operationId) && owners.size >= MAX_ENTRIES) {
    const oldest = owners.keys().next().value;
    if (oldest !== undefined) owners.delete(oldest);
  }
  owners.set(operationId, owner);
}

export function recordPatchProgress(
  operationId: string,
  phase: PatchProgressPhase,
  doneBytes: number,
  totalBytes: number,
): void {
  if (!entries.has(operationId) && entries.size >= MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) entries.delete(oldest);
  }
  entries.set(operationId, { phase, doneBytes, totalBytes, at: Date.now() });
}

/** Forgets the save after a short linger. */
export function finishPatchProgress(operationId: string): void {
  setTimeout(() => {
    entries.delete(operationId);
    owners.delete(operationId);
  }, LINGER_MS).unref?.();
}

export function readPatchProgress(operationId: string, owner: string): ProjectWriteFileProgress {
  const entry = entries.get(operationId);
  if (!entry || owners.get(operationId) !== owner)
    return { phase: "idle", doneBytes: 0, totalBytes: 0 };
  return { phase: entry.phase, doneBytes: entry.doneBytes, totalBytes: entry.totalBytes };
}
