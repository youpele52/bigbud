import { useCallback } from "react";
import { MACOS_SCREEN_RECORDING_SETTINGS_URL } from "@bigbud/shared/screenRecording";
import { ArrowUpRightIcon, InfoIcon } from "lucide-react";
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
  const platform = typeof navigator === "undefined" ? "" : navigator.platform;
  const isMac = isMacComputerUsePlatform(platform);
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

  const refreshOnReturn = useCallback(() => {
    // Passive refresh once the user returns from System Settings; never prompts.
    window.addEventListener("focus", () => invalidateDesktopComputerUseQueries(queryClient), {
      once: true,
    });
  }, [queryClient]);

  const handleOpenAccessibilitySettings = useCallback(() => {
    const api = readNativeApi();
    if (api) {
      refreshOnReturn();
      void api.shell.openExternal(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      );
    }
  }, [refreshOnReturn]);

  const handleOpenScreenRecordingSettings = useCallback(() => {
    const api = readNativeApi();
    if (api) {
      refreshOnReturn();
      void api.shell.openExternal(MACOS_SCREEN_RECORDING_SETTINGS_URL);
    }
  }, [refreshOnReturn]);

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
          permissionsQuery.isLoading
            ? "Checking permission status."
            : !permissions
              ? "Permission status unavailable."
              : undefined
        }
        control={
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
        }
      >
        {permissions ? (
          <div className="mt-3 space-y-3">
            <PermissionStatusGrid permissions={permissions.permissions} />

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

            {permissions.source?.attribution || permissions.source?.hostBundleId ? (
              <dl className="space-y-1 border-t border-border/60 pt-3 text-xs">
                {permissions.source.attribution ? (
                  <div className="flex gap-1.5">
                    <dt className="text-muted-foreground">Permission attribution:</dt>
                    <dd className="text-foreground">{permissions.source.attribution}</dd>
                  </div>
                ) : null}
                {permissions.source.hostBundleId ? (
                  <div className="flex min-w-0 gap-1.5">
                    <dt className="shrink-0 text-muted-foreground">Host bundle:</dt>
                    <dd className="break-all text-sm font-light text-foreground">
                      {permissions.source.hostBundleId}
                    </dd>
                  </div>
                ) : null}
              </dl>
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

      {isMac ? (
        <SettingsRow
          title="System Settings"
          description="Manage Accessibility and Screen Recording permissions in macOS System Settings."
          control={
            <div className="flex flex-wrap gap-2">
              <Button
                variant="ghost"
                size="sm"
                className="gap-1.5 text-xs"
                onClick={handleOpenAccessibilitySettings}
              >
                Accessibility
                <ArrowUpRightIcon className="size-3" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="gap-1.5 text-xs"
                onClick={handleOpenScreenRecordingSettings}
              >
                Screen Recording
                <ArrowUpRightIcon className="size-3" />
              </Button>
            </div>
          }
        />
      ) : null}
    </SettingsSection>
  );
}
