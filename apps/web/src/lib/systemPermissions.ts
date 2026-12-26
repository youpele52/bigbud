import type {
  DesktopSystemPermission,
  DesktopSystemPermissionsStatus,
} from "@bigbud/contracts/server/ipc.desktopSystemPermissions.ts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { toastManager } from "../components/ui/toast";
import { isMacDesktopApp } from "./macDesktopApp";

const QUERY_KEY = ["desktop", "system-permissions"] as const;

/** Live macOS permission status; re-read whenever the user returns to bigbud. Never prompts. */
export function useSystemPermissions(): DesktopSystemPermissionsStatus | null {
  const queryClient = useQueryClient();
  const enabled = isMacDesktopApp();
  const { data } = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => (await window.desktopBridge?.getSystemPermissions?.()) ?? null,
    enabled,
    refetchOnMount: "always",
  });
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => void queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [enabled, queryClient]);
  return data ?? null;
}

/** Click handler: asks macOS or opens the matching System Settings page. */
export async function openSystemPermission(permission: DesktopSystemPermission): Promise<void> {
  try {
    if (await window.desktopBridge?.openSystemPermission?.(permission)) return;
  } catch (error) {
    console.error("Unable to open System Settings:", error);
  }
  toastManager.add({
    type: "error",
    title: "Unable to open System Settings",
    description: "Open System Settings → Privacy & Security yourself.",
  });
}
