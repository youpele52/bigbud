import { useCallback, useEffect, useRef, useState } from "react";

import type { RemoteBackendDeploymentStatus } from "@bigbud/contracts/server/remoteBackendDeployment.ts";
import type { RemoteBackendRelayProfile } from "@bigbud/contracts/server/remoteBackendRelay.ts";

import { randomUUID } from "../../lib/utils";
import { isBoundBackendWindow } from "../../rpc/backendScope.state";
import { readNativeApi } from "../../rpc/nativeApi";
import { getWsRpcClient } from "../../rpc/wsRpcClient";
import {
  loadRemoteBackendEntry,
  remoteBackendUnavailableLabel,
} from "../sidebar/SidebarRemoteBackends.logic";
import {
  isFinalSetupError,
  remoteBackendInstallFailureNotice,
  remoteBackendInstallingNotice,
  remoteBackendInstallSuccessNotice,
  resolveRemoteBackendAvailability,
  type RemoteBackendAvailability,
  type RemoteBackendNotice,
} from "./RemoteBackendInstall.logic";

export type RemoteBackendProfilesState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly profiles: readonly RemoteBackendRelayProfile[] }
  | { readonly status: "failed"; readonly message: string };

/** Whether this window can install or open a remote backend (Windows, bound window, desktop). */
export function useRemoteBackendAvailability(
  platform: string = typeof navigator === "undefined" ? "" : navigator.platform,
): RemoteBackendAvailability {
  return resolveRemoteBackendAvailability({
    platform,
    isBoundWindow: isBoundBackendWindow(),
    canOpenWindow: typeof window.desktopBridge?.openRemoteBackendWindow === "function",
  });
}

export interface RemoteBackendInstallRequest {
  /** Row or dialog key the busy state and notice belong to. */
  readonly key: string;
  /** SSH remote-agent execution target; the server enforces D5 approval and host trust. */
  readonly executionTargetId: string;
  readonly hostLabel: string;
  /** D8: boot startup only on explicit consent. */
  readonly enableBoot: boolean;
}

/**
 * Remote backend install and open, shared by Settings › Remote and the remote workspace dialog.
 * Reuses `server.setupRemoteBackend` (WP-3A), `listRemoteBackendRelayProfiles` and the desktop
 * bound-window opener. Every action runs only on an explicit click; listing opens no SSH.
 */
export function useRemoteBackendInstall(enabled: boolean) {
  const [profiles, setProfiles] = useState<RemoteBackendProfilesState>({ status: "loading" });
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notices, setNotices] = useState<Record<string, RemoteBackendNotice>>({});
  const [results, setResults] = useState<Record<string, RemoteBackendDeploymentStatus>>({});
  // One request id per target and boot choice, kept until the outcome is final so a retry after a
  // lost reply re-joins the running deployment instead of starting a second one.
  const requestIds = useRef(new Map<string, string>());

  const notify = useCallback((key: string, notice: RemoteBackendNotice) => {
    setNotices((current) => ({ ...current, [key]: notice }));
  }, []);

  const refresh = useCallback(async () => {
    const entry = await loadRemoteBackendEntry({
      isBoundWindow: false,
      canOpenWindow: true,
      list: readNativeApi()?.server.listRemoteBackendRelayProfiles,
    });
    if (entry.status === "available") setProfiles({ status: "ready", profiles: entry.profiles });
    else if (entry.status === "unavailable" && entry.reason === "relay-failed")
      setProfiles({ status: "failed", message: remoteBackendUnavailableLabel(entry.reason) });
    else setProfiles({ status: "ready", profiles: [] });
  }, []);

  useEffect(() => {
    if (enabled) void refresh();
  }, [enabled, refresh]);

  const install = useCallback(
    async (request: RemoteBackendInstallRequest) => {
      const { key, executionTargetId, hostLabel, enableBoot } = request;
      const requestKey = `${executionTargetId}|${enableBoot}`;
      const requestId = requestIds.current.get(requestKey) ?? randomUUID();
      requestIds.current.set(requestKey, requestId);
      setBusyKey(key);
      notify(key, remoteBackendInstallingNotice(hostLabel));
      try {
        const result = await getWsRpcClient().server.setupRemoteBackend({
          executionTargetId,
          requestId,
          enableBoot,
        });
        requestIds.current.delete(requestKey);
        setResults((current) => ({ ...current, [key]: result.status }));
        notify(key, remoteBackendInstallSuccessNotice(hostLabel, result.status));
        await refresh();
      } catch (error) {
        if (isFinalSetupError(error)) requestIds.current.delete(requestKey);
        notify(key, remoteBackendInstallFailureNotice(hostLabel, error));
      } finally {
        setBusyKey(null);
      }
    },
    [notify, refresh],
  );

  /** Opens (or focuses) the window bound to this backend. Resolves true once it opened. */
  const open = useCallback(
    async (key: string, hostLabel: string, profile: RemoteBackendRelayProfile) => {
      const openWindow = window.desktopBridge?.openRemoteBackendWindow;
      if (!openWindow) return false;
      try {
        const result = await openWindow(profile.profileId);
        if (result.status === "opened") return true;
        notify(key, {
          hostLabel,
          tone: "warning",
          message: remoteBackendUnavailableLabel(result.reason),
        });
      } catch {
        notify(key, {
          hostLabel,
          tone: "error",
          message: "The remote backend window could not be opened.",
        });
      }
      return false;
    },
    [notify],
  );

  return { profiles, busyKey, notices, results, install, open, refresh };
}
