/**
 * E4d "changed on disk" early hint over Direct SSH: the agent pushes watcher notices, but a
 * Direct SSH host has no watcher, so the open file's size and modification time are polled
 * (`projects.statFile`, one short owner step). Only the file that is open is polled, at most
 * every `DISK_POLL_INTERVAL_MS`, backing off after failures; nothing is sent while the window
 * is hidden or the host is disconnected. The first answer after each read is the baseline (a
 * change landing between the read and that answer goes unnoticed until the next one; saves
 * are still guarded by the file's hash). An owner without the step answers `unsupported` and
 * the poll stops.
 *
 * @module useFilePreviewDiskPoll
 */
import { useEffect, useRef } from "react";

import { readNativeApi } from "../../rpc/nativeApi";
import { isExecutionTargetDisconnected } from "../../stores/remoteAccess/remoteAccess.store";

export const DISK_POLL_INTERVAL_MS = 3_000;
const MAX_BACKOFF_MS = 30_000;

export function isDirectSshTargetId(executionTargetId: string | undefined): boolean {
  return (
    executionTargetId?.startsWith("ssh:") === true &&
    new URLSearchParams(executionTargetId.slice(4)).get("transport") === "direct-ssh"
  );
}

const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

interface DiskPollInput {
  readonly cwd: string;
  readonly relativePath: string;
  readonly executionTargetId?: string | undefined;
  readonly nameEscaped?: boolean | undefined;
  /** The shown read; a new read starts a new baseline. 0: nothing read yet. */
  readonly readVersion: number;
  readonly onChanged: () => void;
}

export function useFilePreviewDiskPoll({
  cwd,
  relativePath,
  executionTargetId,
  nameEscaped,
  readVersion,
  onChanged,
}: DiskPollInput): void {
  const changed = useRef(onChanged);
  changed.current = onChanged;
  useEffect(() => {
    const api = readNativeApi();
    if (!api || !readVersion || !isDirectSshTargetId(executionTargetId)) return;
    let stopped = false;
    let failures = 0;
    let baseline: string | null | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (stopped) return;
      const delay = failures
        ? Math.min(MAX_BACKOFF_MS, DISK_POLL_INTERVAL_MS * 2 ** failures)
        : DISK_POLL_INTERVAL_MS;
      timer = setTimeout(() => void tick(), delay);
    };
    const tick = async () => {
      timer = undefined;
      if (stopped) return;
      if (hidden() || isExecutionTargetDisconnected(executionTargetId)) return schedule();
      try {
        const result = await api.projects.statFile({
          cwd,
          relativePath,
          ...(executionTargetId ? { executionTargetId } : {}),
          ...(nameEscaped ? { nameEscaped: true } : {}),
        });
        if (stopped) return;
        if (result.unsupported) return void (stopped = true);
        failures = 0;
        const version = result.version ?? null;
        if (baseline === undefined) baseline = version;
        else if (version !== baseline) {
          baseline = version;
          changed.current();
        }
      } catch {
        failures += 1;
      }
      schedule();
    };
    const onVisible = () => {
      if (hidden() || timer === undefined) return;
      clearTimeout(timer);
      void tick();
    };
    void tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [cwd, executionTargetId, nameEscaped, readVersion, relativePath]);
}
