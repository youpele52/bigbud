import type { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import type { TaskRef } from "./WorkspaceTaskAccess.types.ts";
import { notifyWorkspaceAccess } from "./WorkspaceAccessView.events.ts";

type Access = typeof WorkspaceTaskAccess.Service;
type Progress = { bytes: number; total: number; lastSent: number };
// Progress is a view hint, not durable evidence of staging or publication.
const live = new WeakMap<object, Map<string, Progress>>();
const key = (task: TaskRef, id: string) =>
  JSON.stringify([task.backendId, task.threadId, task.taskId, task.revision, id]);
export function reportWorkspaceCopyProgress(
  access: Access,
  task: TaskRef,
  invocationId: string,
  bytes: number,
  total: number,
) {
  if (
    !Number.isSafeInteger(bytes) ||
    !Number.isSafeInteger(total) ||
    bytes < 0 ||
    bytes > total ||
    !invocationId
  )
    return;
  const map = live.get(access.inspect) ?? new Map<string, Progress>();
  const id = key(task, invocationId);
  const last = map.get(id);
  if (last && (last.total !== total || bytes <= last.bytes)) return;
  if (!last && map.size >= 128) return;
  const now = performance.now();
  const send = !last || bytes === total || now - last.lastSent >= 150;
  map.set(id, { bytes, total, lastSent: send ? now : last.lastSent });
  live.set(access.inspect, map);
  if (send) notifyWorkspaceAccess(access, task);
}
export function clearWorkspaceProgress(
  access: Pick<Access, "inspect">,
  task: TaskRef,
  id?: string,
) {
  const map = live.get(access.inspect);
  if (!map) return;
  if (id !== undefined) {
    map.delete(key(task, id));
    return;
  }
  const prefix =
    JSON.stringify([task.backendId, task.threadId, task.taskId, task.revision]).slice(0, -1) + ",";
  for (const entry of map.keys()) if (entry.startsWith(prefix)) map.delete(entry);
}
export function workspaceCopyProgress(access: Access, task: TaskRef, id: string) {
  const progress = live.get(access.inspect)?.get(key(task, id));
  return progress ? { bytes: progress.bytes, total: progress.total } : undefined;
}
