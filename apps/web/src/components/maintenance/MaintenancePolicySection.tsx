import { Input } from "../ui/input";
import { useState } from "react";
import type {
  MaintenancePolicy,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

import { useTimestampFormat } from "~/hooks/useTimestampFormat";
import { formatClock } from "~/utils/timestamp/timestamp.utils";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { callMaintenance } from "./maintenance.client";
import { MaintenanceFailureActionRow } from "./MaintenanceFailureActionRow";

const INTERVALS = [1, 3, 7, 14, 30] as const;

function minuteToTime(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

function timeToMinute(value: string): number {
  const [hours = 0, minutes = 0] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

export function MaintenancePolicySection({
  snapshot,
  onSnapshot,
}: {
  snapshot: MaintenanceSnapshot;
  onSnapshot: (snapshot: MaintenanceSnapshot) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (policy: MaintenancePolicy) => {
    if (saving) return;
    if (policy.startMinute === policy.endMinute) {
      setError("The maintenance window start and end times must be different.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const next = await callMaintenance({
        action: "settings",
        revision: snapshot.revision,
        policy,
      });
      if (next) onSnapshot(next);
      else setError("Maintenance settings are not available in this window.");
    } catch {
      setError("Unable to save Maintenance settings. Refresh and try again.");
    } finally {
      setSaving(false);
    }
  };

  const update = (patch: Partial<MaintenancePolicy>) => void save({ ...snapshot.policy, ...patch });
  const checkNow = async () => {
    setSaving(true);
    setError(null);
    try {
      const next = await callMaintenance({ action: "check" });
      if (next) onSnapshot(next);
    } catch {
      setError("Unable to check for updates. Try again.");
    } finally {
      setSaving(false);
    }
  };
  const policy = snapshot.policy;
  const timestampFormat = useTimestampFormat();
  // These are wall-clock minutes on the controlling machine, not instants to convert.
  const windowTime = (minute: number) =>
    formatClock(new Date(2000, 0, 15, 0, minute), timestampFormat, "minutes");

  return (
    <SettingsSection id="maintenance-schedule" title="Schedule">
      <SettingsRow
        title="Automatic checks"
        description="Check for eligible updates in the background. Turning this off pauses scheduled work without changing individual program switches."
        control={
          <Switch
            aria-label="Automatic maintenance checks"
            checked={policy.checks}
            disabled={saving}
            onCheckedChange={(checks) => update({ checks })}
          />
        }
      />
      <SettingsRow
        title="Check frequency"
        description="How often bigbud checks for updates."
        control={
          <Select
            value={String(policy.intervalDays)}
            disabled={saving}
            onValueChange={(value) => {
              const days = Number(value);
              if (INTERVALS.includes(days as (typeof INTERVALS)[number])) {
                update({ intervalDays: days as MaintenancePolicy["intervalDays"] });
              }
            }}
          >
            <SelectTrigger
              size="sm"
              variant="muted-outline"
              className="w-36"
              aria-label="Check frequency"
            >
              <SelectValue>
                {policy.intervalDays} days{policy.intervalDays === 3 ? " (default)" : ""}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {INTERVALS.map((days) => (
                <SelectItem key={days} value={String(days)}>
                  {days} {days === 1 ? "day" : "days"}
                  {days === 3 ? " (default)" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      <SettingsRow
        title="Download and install window"
        description={`Automatic downloads and installs run from ${windowTime(policy.startMinute)} to ${windowTime(policy.endMinute)} on the controlling machine (${snapshot.timeZone}). Metadata checks can happen outside it.`}
        control={
          <div className="flex items-center gap-2">
            <label className="flex items-center gap-1 text-xs text-muted-foreground">
              Start
              <Input
                nativeInput
                aria-label="Maintenance window start"
                className="w-32"
                type="time"
                value={minuteToTime(policy.startMinute)}
                disabled={saving}
                onChange={(event) =>
                  update({ startMinute: timeToMinute(event.currentTarget.value) })
                }
              />
            </label>
            <label className="flex items-center gap-1 text-xs text-muted-foreground">
              End
              <Input
                nativeInput
                aria-label="Maintenance window end"
                className="w-32"
                type="time"
                value={minuteToTime(policy.endMinute)}
                disabled={saving}
                onChange={(event) => update({ endMinute: timeToMinute(event.currentTarget.value) })}
              />
            </label>
          </div>
        }
        status={
          policy.startMinute > policy.endMinute ? "Runs overnight across midnight." : undefined
        }
      />
      <SettingsRow
        title="Automatic updates on battery"
        description="Allow automatic downloads and installs while the controlling machine is on battery power."
        control={
          <Switch
            aria-label="Allow maintenance on battery"
            checked={policy.allowBattery}
            disabled={saving}
            onCheckedChange={(allowBattery) => update({ allowBattery })}
          />
        }
      />
      <SettingsRow
        title="Automatic updates on metered networks"
        description="When off, automatic updates pause on networks the system reports as metered or constrained. Unknown network costs do not pause updates."
        control={
          <Switch
            aria-label="Allow maintenance on metered networks"
            checked={policy.allowMetered}
            disabled={saving}
            onCheckedChange={(allowMetered) => update({ allowMetered })}
          />
        }
      />
      <MaintenanceFailureActionRow
        value={policy.failureAction}
        disabled={saving}
        onChange={(failureAction) => update({ failureAction })}
      />
      <SettingsRow
        title="Check now"
        description="Check for available updates only. This does not download or install anything."
        control={
          <Button size="xs" variant="outline" disabled={saving} onClick={() => void checkNow()}>
            Check now
          </Button>
        }
      />
      {error ? (
        <p className="px-5 pb-3 text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </SettingsSection>
  );
}
