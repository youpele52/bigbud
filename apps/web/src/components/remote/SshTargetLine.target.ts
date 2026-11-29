import type { ServerSshConfigHost } from "@bigbud/contracts/server/server.sshConfig";
import { useEffect, useMemo, useState } from "react";

import { readNativeApi } from "../../rpc/nativeApi";
import { useStore } from "../../stores/main/main.store";
import { isSshExecutionTargetId } from "../sidebar/Sidebar.remoteWorkspaces.logic";
import { resolveSshHostDisplayName } from "./SshHostDisplayName.logic";
import {
  describeSshTarget,
  formatSshTargetPhrase,
  nameSshHostPhrase,
  type SshTargetDescriptor,
} from "./SshTargetLine.logic";

/** The backend's SSH config aliases change rarely; one listing serves every prompt for a while. */
const CONFIG_HOSTS_TTL_MS = 5 * 60_000;

let cached: { readonly at: number; readonly hosts: readonly ServerSshConfigHost[] } | null = null;
let inflight: Promise<readonly ServerSshConfigHost[]> | null = null;

/** The last SSH config listing, if any (possibly stale): enough to name a target synchronously. */
export function readCachedSshConfigHosts(): readonly ServerSshConfigHost[] | null {
  return cached?.hosts ?? null;
}

/**
 * Lists the backend's SSH config aliases through the existing picker RPC, once per TTL. A failed
 * or unavailable listing resolves empty and is not cached, so prompts fall back to the target id.
 */
export function loadSshConfigHosts(): Promise<readonly ServerSshConfigHost[]> {
  if (cached && Date.now() - cached.at < CONFIG_HOSTS_TTL_MS) return Promise.resolve(cached.hosts);
  if (inflight) return inflight;
  const list = readNativeApi()?.server.listSshConfigHosts;
  if (typeof list !== "function") return Promise.resolve([]);
  inflight = Promise.resolve()
    .then(() => list({}))
    .then(
      (result) => {
        cached = { at: Date.now(), hosts: result.hosts };
        return result.hosts;
      },
      () => [] as readonly ServerSshConfigHost[],
    )
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Test-only reset of the cached listing. */
export function resetSshConfigHostsCacheForTest(): void {
  cached = null;
  inflight = null;
}

/** The descriptor of an SSH target with its Display name; while `enabled`, an alias resolves
 * through the listing. */
export function useSshTargetDescriptor(
  executionTargetId: string | null | undefined,
  enabled: boolean,
): SshTargetDescriptor | null {
  const [hosts, setHosts] = useState(readCachedSshConfigHosts);
  useEffect(() => {
    if (!enabled || !isSshExecutionTargetId(executionTargetId)) return;
    let live = true;
    void loadSshConfigHosts().then((next) => {
      if (live && next.length > 0) setHosts(next);
    });
    return () => {
      live = false;
    };
  }, [enabled, executionTargetId]);
  const projects = useStore((state) => state.projects);
  return useMemo(
    () =>
      describeSshTarget(
        executionTargetId,
        hosts,
        resolveSshHostDisplayName(executionTargetId, projects),
      ),
    [executionTargetId, hosts, projects],
  );
}

/** The descriptor right now, for toasts and other non-React callers: the cached SSH config
 * listing plus the host's Display name from the saved workspaces. */
export function describeSshTargetNow(
  executionTargetId: string | null | undefined,
): SshTargetDescriptor | null {
  return describeSshTarget(
    executionTargetId,
    readCachedSshConfigHosts(),
    resolveSshHostDisplayName(executionTargetId, useStore.getState().projects),
  );
}

/**
 * Server text with its neutral SSH host phrase replaced by the target's name (`clawded (46.225.127.53)`). Server errors never carry the host; the web names it here.
 */
export function nameSshHostNow(text: string, executionTargetId: string | null | undefined): string {
  const target = describeSshTargetNow(executionTargetId);
  return nameSshHostPhrase(text, target ? formatSshTargetPhrase(target) : null);
}

/** `clawded (46.225.127.53)` for a target right now (`formatSshTargetPhrase`), else `fallback`. */
export function nameSshTargetNow<T extends string | null>(
  executionTargetId: string | null | undefined,
  fallback: T,
): string | T {
  const target = describeSshTargetNow(executionTargetId);
  return target ? formatSshTargetPhrase(target) : fallback;
}
