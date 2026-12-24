import {
  DEFAULT_UNIFIED_SETTINGS,
  PERMISSION_REQUEST_TIMEOUT_ACTIONS,
  PERMISSION_REQUEST_TOAST_LIFETIME_SECONDS,
  type PermissionRequestTimeoutAction,
} from "@bigbud/contracts/settings";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { formatPermissionToastLifetime } from "../../notifications/pendingRequest.logic";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingResetButton, SettingsRow } from "./settingsLayout";

const TIMEOUT_ACTION_LABELS: Record<PermissionRequestTimeoutAction, string> = {
  wait: "Keep waiting",
  decline: "Decline",
  accept: "Approve once",
};

export function PermissionRequestToastSettings() {
  const lifetime = useSettings((settings) => settings.permissionRequestToastLifetimeSeconds);
  const action = useSettings((settings) => settings.permissionRequestTimeoutAction);
  const { updateSettings } = useUpdateSettings();

  return (
    <>
      <SettingsRow
        title="Permission toast duration"
        description="How long a permission request toast from another thread stays on screen."
        resetAction={
          lifetime !== DEFAULT_UNIFIED_SETTINGS.permissionRequestToastLifetimeSeconds ? (
            <SettingResetButton
              label="permission toast duration"
              onClick={() =>
                updateSettings({
                  permissionRequestToastLifetimeSeconds:
                    DEFAULT_UNIFIED_SETTINGS.permissionRequestToastLifetimeSeconds,
                })
              }
            />
          ) : null
        }
        control={
          <Select
            value={String(lifetime)}
            onValueChange={(value) => {
              const seconds = PERMISSION_REQUEST_TOAST_LIFETIME_SECONDS.find(
                (option) => String(option) === value,
              );
              if (seconds) updateSettings({ permissionRequestToastLifetimeSeconds: seconds });
            }}
          >
            <SelectTrigger
              aria-label="Permission toast duration"
              variant="muted-outline"
              className="w-full sm:w-40"
            >
              <SelectValue>{formatPermissionToastLifetime(lifetime)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {PERMISSION_REQUEST_TOAST_LIFETIME_SECONDS.map((seconds) => (
                <SelectItem hideIndicator key={seconds} value={String(seconds)}>
                  {formatPermissionToastLifetime(seconds)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title="When a permission toast times out"
        description="Applies only to requests that showed a toast. Closing the toast or opening the thread keeps the request waiting."
        resetAction={
          action !== DEFAULT_UNIFIED_SETTINGS.permissionRequestTimeoutAction ? (
            <SettingResetButton
              label="permission timeout action"
              onClick={() =>
                updateSettings({
                  permissionRequestTimeoutAction:
                    DEFAULT_UNIFIED_SETTINGS.permissionRequestTimeoutAction,
                })
              }
            />
          ) : null
        }
        control={
          <Select
            value={action}
            onValueChange={(value) => {
              const next = PERMISSION_REQUEST_TIMEOUT_ACTIONS.find((option) => option === value);
              if (next) updateSettings({ permissionRequestTimeoutAction: next });
            }}
          >
            <SelectTrigger
              aria-label="When a permission toast times out"
              variant="muted-outline"
              className="w-full sm:w-40"
            >
              <SelectValue>{TIMEOUT_ACTION_LABELS[action]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {PERMISSION_REQUEST_TIMEOUT_ACTIONS.map((option) => (
                <SelectItem hideIndicator key={option} value={option}>
                  {TIMEOUT_ACTION_LABELS[option]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
    </>
  );
}
