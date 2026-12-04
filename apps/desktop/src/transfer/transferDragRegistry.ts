import { randomUUID } from "node:crypto";

const MAX_ENTRIES = 512;
const ENTRY_TTL_MS = 24 * 60 * 60 * 1000;
interface TimedValue<T> {
  readonly value: T;
  readonly expiresAt: number;
}
interface PublishedFile {
  readonly path: string;
  readonly root: string;
  readonly destinationIssuedAt: number;
}
const destinations = new Map<
  string,
  TimedValue<{ readonly root: string; readonly issuedAt: number }>
>();
const publishedFiles = new Map<string, TimedValue<PublishedFile>>();

function prune<T>(map: Map<string, TimedValue<T>>, now: number, reserveSlot = false): void {
  for (const [id, item] of map) if (item.expiresAt <= now) map.delete(id);
  if (reserveSlot) {
    while (map.size >= MAX_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }
}
function opaqueId(): string {
  return randomUUID().replaceAll("-", "");
}

export function registerDestinationFolder(root: string, now = Date.now()): string {
  prune(destinations, now, true);
  const grantId = opaqueId();
  destinations.set(grantId, {
    value: { root, issuedAt: now },
    expiresAt: now + ENTRY_TTL_MS,
  });
  return grantId;
}

export function resolveDestinationFolder(
  grantId: unknown,
  now = Date.now(),
): { readonly root: string; readonly issuedAt: number } | null {
  prune(destinations, now);
  if (typeof grantId !== "string" || !/^[0-9a-f]{32}$/.test(grantId)) return null;
  return destinations.get(grantId)?.value ?? null;
}

export function registerPublishedFile(
  filePath: string,
  root: string,
  destinationIssuedAt: number,
  now = Date.now(),
): string {
  prune(publishedFiles, now, true);
  const dragId = opaqueId();
  publishedFiles.set(dragId, {
    value: { path: filePath, root, destinationIssuedAt },
    expiresAt: now + ENTRY_TTL_MS,
  });
  return dragId;
}

export function consumePublishedFile(dragId: unknown, now = Date.now()): PublishedFile | null {
  prune(publishedFiles, now);
  if (typeof dragId !== "string" || !/^[0-9a-f]{32}$/.test(dragId)) return null;
  const file = publishedFiles.get(dragId)?.value;
  if (!file) return null;
  publishedFiles.delete(dragId);
  return file;
}

export function clearPublishedDragCandidates(): void {
  destinations.clear();
  publishedFiles.clear();
}
