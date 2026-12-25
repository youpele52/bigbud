import { useCallback, useEffect } from "react";
import { InfoIcon } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { readNativeApi } from "../../rpc/nativeApi";
import { decideComputerUseDriver } from "@bigbud/shared/cua-driver/settingsDecision";
import {
  setDesktopComputerUsePermissionsQueryData,
  useDesktopComputerUsePermissions,
  useDesktopComputerUseStatus,
} from "../../lib/desktopComputerUseReactQuery";
import {
  invalidateDesktopComputerUseQueries,
  runComputerUseOperation,
  useComputerUseOperationPending,
} from "../../lib/desktopComputerUseOperations";
import { ComputerUseDriverSettingsRow } from "./ComputerUseDriverSettingsRow";
import { ComputerUseLimitSettingsRows } from "./ComputerUseAccessSettingsSection.limits";
import { PermissionStatusGrid } from "./ComputerUseAccessSettingsSection.permissions";
import { ComputerUseSupervisedSettings } from "./ComputerUseSupervisedSettings";
import { ComputerUseDeliverySettingsRow } from "./ComputerUseDeliverySettingsRow";
import { isMacDesktopApp } from "../../lib/macDesktopApp";
import { MacPermissionsSummary } from "./MacPermissionsSettingsSection";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { SettingsAiIcon } from "./SettingsAiIcon";
import {
  disableComputerUse,
  enableComputerUseInBackground,
} from "../computer-use/computerUseEnable";
import { normalizeComputerUsePermissionMessage } from "../computer-use/computerUsePermissionMessage";
import {
  getComputerUseLimitedCapabilityDescription,
  getComputerUsePermissionsDescription,
  getComputerUsePermissionsRequestFallback,
  getComputerUsePermissionsTitle,
  getComputerUseSettingsDescription,
  isMacComputerUsePlatform,
} from "../computer-use/computerUsePlatformCopy";

export function ComputerUseAccessSettingsSection() {
  const isDesktop = Boolean(readNativeApi());
  const isMac = isMacDesktopApp();
  const browserPlatform = typeof navigator === "undefined" ? "" : navigator.platform;
  // A Mac browser may show a bigbud on another computer, so it gets the generic wording.
  const platform = !isMac && isMacComputerUsePlatform(browserPlatform) ? "" : browserPlatform;
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const queryClient = useQueryClient();
  const statusQuery = useDesktopComputerUseStatus({ enabled: isDesktop });
  const permissionsQuery = useDesktopComputerUsePermissions({ enabled: isDesktop });
  const status = statusQuery.data ?? null;
  const permissions = permissionsQuery.data ?? null;
  const pendingOperation = useComputerUseOperationPending();
  const decision = decideComputerUseDriver({
    status,
    permissions,
    enabled: settings.computerUseEnabled,
    loading: statusQuery.isLoading,
    operationPending: pendingOperation !== null,
  });
  const requestPermissionsMutation = useMutation({
    mutationFn: async () => {
      const bridge = window.desktopBridge;
      if (!bridge?.requestComputerUsePermissions) {
        throw new Error("Computer Use permissions are only available in the desktop app.");
      }
      return runComputerUseOperation("access", () => bridge.requestComputerUsePermissions());
    },
    onSettled: () => invalidateDesktopComputerUseQueries(queryClient),
    onSuccess: (nextStatus) => {
      setDesktopComputerUsePermissionsQueryData(queryClient, nextStatus);
      toastManager.add({
        type: nextStatus.granted ? "success" : "info",
        title: nextStatus.granted ? "Desktop permissions granted" : "Desktop permissions needed",
        description: nextStatus.message
          ? normalizeComputerUsePermissionMessage(nextStatus.message)
          : getComputerUsePermissionsRequestFallback(platform),
      });
    },
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: "Permission request failed",
        description:
          error instanceof Error
            ? normalizeComputerUsePermissionMessage(error.message)
            : "Request failed.",
      });
    },
  });

  useEffect(() => {
    if (!isMac) return;
    // Passive re-check once the user returns from System Settings; never prompts.
    const refresh = () => void invalidateDesktopComputerUseQueries(queryClient);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [isMac, queryClient]);

  const handleComputerUseEnabledChange = useCallback(
    (checked: boolean) => {
      if (!checked) {
        disableComputerUse(updateSettings);
        return;
      }
      enableComputerUseInBackground({
        queryClient,
        updateSettings,
      });
    },
    [queryClient, updateSettings],
  );

  if (!isDesktop) {
    return null;
  }

  return (
    <SettingsSection title="Computer Use" icon={<SettingsAiIcon className="size-3" />}>
      <SettingsRow
        title="Enable desktop automation"
        description={getComputerUseSettingsDescription(platform)}
        control={
          <Switch
            tone="success"
            checked={settings.computerUseEnabled}
            onCheckedChange={(checked) => handleComputerUseEnabledChange(Boolean(checked))}
            aria-label="Enable desktop computer use"
          />
        }
      />

      {!settings.computerUseEnabled ? (
        <SettingsRow
          title="Limited capability"
          description={getComputerUseLimitedCapabilityDescription(platform)}
        />
      ) : null}

      <ComputerUseLimitSettingsRows settings={settings} />

      <ComputerUseDeliverySettingsRow />

      <ComputerUseSupervisedSettings />

      <SettingsRow
        title={getComputerUsePermissionsTitle(platform)}
        description={getComputerUsePermissionsDescription(platform)}
        status={
          isMac ? (
            <MacPermissionsSummary permissions={["accessibility", "screen-recording"]} />
          ) : permissionsQuery.isLoading ? (
            "Checking permission status."
          ) : !permissions ? (
            "Permission status unavailable."
          ) : undefined
        }
        control={
          isMac && !decision.offerAccessCheck ? null : (
            <Button
              size="xs"
              variant="outline"
              disabled={
                !settings.computerUseEnabled ||
                requestPermissionsMutation.isPending ||
                pendingOperation !== null ||
                !decision.offerAccessCheck
              }
              onClick={() => requestPermissionsMutation.mutate()}
            >
              Check access
            </Button>
          )
        }
      >
        {permissions && !(isMac && permissions.granted) ? (
          <div className="mt-3 space-y-3">
            {isMac ? null : <PermissionStatusGrid permissions={permissions.permissions} />}

            {!permissions.granted &&
            (permissions.message || permissions.pendingHostAccessibilityApproval) ? (
              <div className="flex items-start gap-2 rounded-lg border border-border/50 bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
                <InfoIcon className="mt-0.5 size-3 shrink-0" />
                <div className="space-y-1">
                  {permissions.message ? (
                    <p className="whitespace-pre-line">
                      {normalizeComputerUsePermissionMessage(permissions.message)}
                    </p>
                  ) : null}
                  {permissions.pendingHostAccessibilityApproval ? (
                    <p>Waiting for Accessibility approval for the current bigbud desktop app.</p>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </SettingsRow>

      <ComputerUseDriverSettingsRow
        status={status}
        permissions={permissions}
        loading={statusQuery.isLoading}
        enabled={settings.computerUseEnabled}
      />
    </SettingsSection>
  );
}
