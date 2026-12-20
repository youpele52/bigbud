import { posix, win32 } from "node:path";
import type { WorkspaceProposal } from "@bigbud/contracts/orchestration/orchestration.workspaceAccess.ts";
import type { Grant, TaskRef } from "./WorkspaceTaskAccess.types.ts";

type Access = { readonly inspect: object };
type Preview = WorkspaceProposal & { readonly destinationId: string };
// Key by the shared service function, not the events decorator or a client handle.
const previews = new WeakMap<Access["inspect"], Map<string, Map<string, Preview>>>();
const key = (task: TaskRef) =>
  JSON.stringify([task.backendId, task.threadId, task.taskId, task.revision]);
export const workspaceProposals = (access: Access, task: TaskRef) => [
  ...(previews.get(access.inspect)?.get(key(task))?.values() ?? []),
];
export function removeWorkspaceProposal(access: Access, task: TaskRef, destinationId?: string) {
  const held = previews.get(access.inspect);
  if (!held) return;
  const id = key(task);
  if (destinationId !== undefined) held.get(id)?.delete(destinationId);
  if (destinationId === undefined || !held.get(id)?.size) held.delete(id);
}
export function previewTasks(access: Access): TaskRef[] {
  return [...(previews.get(access.inspect)?.keys() ?? [])].map((value) => {
    const [backendId, threadId, taskId, revision] = JSON.parse(value) as [
      string,
      string,
      string,
      number,
    ];
    return { backendId, threadId, taskId, revision };
  });
}
export function stageWorkspaceProposal(
  access: Access,
  task: TaskRef,
  grant: Grant,
  version: string,
  bytes: Uint8Array,
  replacement: string,
) {
  if (
    grant.operation !== "propose" ||
    grant.destination.scope !== "file" ||
    !grant.destination.leafIdentity ||
    !version ||
    bytes.byteLength > 131072 ||
    Buffer.byteLength(replacement) > 131072 ||
    replacement.includes("\0") ||
    bytes.includes(0)
  )
    return false;
  const original = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  if (original === replacement || Buffer.from(replacement).toString("utf8") !== replacement)
    return false;
  const { id: destinationId, owner, canonicalRoot, suffix } = grant.destination;
  const path = (owner.platform === "win32" ? win32 : posix).join(canonicalRoot, ...suffix);
  const held = previews.get(access.inspect) ?? new Map<string, Map<string, Preview>>();
  const taskKey = key(task);
  const group = held.get(taskKey) ?? new Map<string, Preview>();
  // Refuse excess previews rather than silently dropping a different accepted diff.
  if (
    !group.has(destinationId) &&
    (group.size >= 16 || [...held.values()].reduce((sum, m) => sum + m.size, 0) >= 64)
  )
    return "capacity" as const;
  group.delete(destinationId);
  group.set(
    destinationId,
    Object.freeze({
      destinationId,
      hostIdentity: owner.hostIdentity,
      path,
      original,
      replacement,
      version,
    }),
  );
  held.set(taskKey, group);
  previews.set(access.inspect, held);
  return true;
}
