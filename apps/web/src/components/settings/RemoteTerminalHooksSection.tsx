import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import type { TerminalAgentHookRelayStatus } from "@bigbud/contracts/workspace/terminal.agentHooks.ts";
import { persistServerSettings, useSettings } from "../../hooks/useSettings";
import { ensureNativeApi } from "../../rpc/nativeApi";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { Switch } from "../ui/switch";
import { RELAY_STATE_TEXT, relayStateTone } from "./RemoteTerminalHooksSection.logic";

function HostHookRow({
  host,
  refresh,
}: {
  host: TerminalAgentHookRelayStatus;
  refresh: () => void;
}) {
  const allowed = useSettings(
    (settings) => settings.terminalHookHostOverrides?.[host.targetId] !== false,
  );
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const editable = /^[a-f0-9]{64}$/.test(host.targetId);
  const change = async (value: boolean) => {
    setSaving(true);
    setFailed(false);
    try {
      await persistServerSettings({ terminalHookHostOverrides: { [host.targetId]: value } });
      refresh();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <SettingsRow
      title={host.hostLabel}
      description={
        failed
          ? "The preference could not be saved. Try again."
          : allowed
            ? RELAY_STATE_TEXT[host.state]
            : "Observation is disabled for this host. Existing terminals keep running; enabling applies to new panes."
      }
      searchTerms={["hooks", "ssh", "relay", "needs you"]}
      control={
        editable ? (
          <Switch
            aria-label={`Allow terminal agent hooks on ${host.hostLabel}`}
            checked={allowed}
            disabled={saving}
            tone="success"
            onCheckedChange={(value) => void change(Boolean(value))}
          />
        ) : (
          <span
            className={
              relayStateTone(host.state) === "success"
                ? "text-xs text-success-foreground"
                : "text-xs text-warning-foreground"
            }
          >
            {host.state === "active" ? "On" : "Off"}
          </span>
        )
      }
    />
  );
}

export function RemoteTerminalHooksSection() {
  const enabled = useSettings((settings) => settings.terminalAgentHooksEnabled);
  const relays = ensureNativeApi().terminal.agentHookRelays;
  const status = useQuery({
    queryKey: ["terminal-agent-hook-relays"],
    queryFn: () => relays!(),
    enabled: enabled && relays !== undefined,
    refetchInterval: 10_000,
  });
  if (!enabled) return null;
  const hosts = status.data ?? [];
  return (
    <SettingsSection title="Terminal agent hooks over SSH">
      {hosts.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">
          {status.isError ? "Status unavailable." : "No Direct SSH hosts are available."}
        </p>
      ) : null}
      {hosts.map((host) => (
        <HostHookRow key={host.targetId} host={host} refresh={() => void status.refetch()} />
      ))}
    </SettingsSection>
  );
}
