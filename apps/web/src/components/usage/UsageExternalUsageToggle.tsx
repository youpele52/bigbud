import { useEffect, useState } from "react";
import type { ServerUsageRange } from "@bigbud/contracts/server/usage.ts";
import { RefreshIconButton } from "../ui/RefreshIconButton";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  getDesktopExternalUsageBridge,
  initializeUsageExternalData,
  loadExternalUsageSummary,
  setUsageExternalDataEnabled,
  useUsageExternalDataState,
} from "./UsageExternalData.store";

const REFRESH_COOLDOWN_MS = 3 * 60 * 1000;

export function UsageExternalUsageToggle({
  range = "7d",
  visible = true,
}: {
  readonly range?: ServerUsageRange;
  readonly visible?: boolean;
}) {
  const state = useUsageExternalDataState();
  const bridge = getDesktopExternalUsageBridge();
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const freshRevision = state.freshRevisions[range] ?? 0;
  const active = visible && state.enabled;
  const pending = state.pendingRanges.includes(range);

  useEffect(() => {
    if (bridge) void initializeUsageExternalData(bridge.getEnabled);
  }, [bridge]);

  const refreshKey = `${range}:${freshRevision}`;
  useEffect(() => {
    setReadyKey(null);
    if (!active || !freshRevision || pending) return;
    let remaining = REFRESH_COOLDOWN_MS;
    let deadline = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pause = () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      remaining = Math.max(0, deadline - Date.now());
    };
    const updateVisibility = () => {
      if (document.visibilityState !== "visible") {
        pause();
        return;
      }
      if (timer !== undefined) return;
      deadline = Date.now() + remaining;
      timer = setTimeout(() => {
        timer = undefined;
        remaining = 0;
        setReadyKey(refreshKey);
      }, remaining);
    };
    updateVisibility();
    document.addEventListener("visibilitychange", updateVisibility);
    return () => {
      document.removeEventListener("visibilitychange", updateVisibility);
      pause();
    };
  }, [active, freshRevision, pending, refreshKey]);

  if (!bridge) return null;

  const showRefresh =
    active && (Boolean(state.rangeErrors[range]) || (!pending && readyKey === refreshKey));
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {showRefresh ? (
        <RefreshIconButton
          label="Refresh local history"
          busy={pending}
          onClick={() => void loadExternalUsageSummary(range, bridge.getSummary, true)}
        />
      ) : null}
      <ToggleGroup
        aria-label="Usage history source"
        className="shrink-0"
        disabled={state.pending || !state.initialized}
        size="xs"
        value={[state.enabled ? "providers" : "bigbud"]}
        variant="toolbar"
        onValueChange={(value) => {
          const next = value[0];
          if (next !== "bigbud" && next !== "providers") return;
          const nextEnabled = next === "providers";
          if (nextEnabled !== state.enabled) {
            void setUsageExternalDataEnabled(nextEnabled, bridge.setEnabled);
          }
        }}
      >
        <Toggle aria-label="Show bigbud usage" value="bigbud">
          bigbud
        </Toggle>
        <Toggle aria-label="Show local history" value="providers">
          Local history
        </Toggle>
      </ToggleGroup>
      {state.error && !state.enabled ? (
        <p role="alert" className="max-w-72 text-right text-xs text-destructive">
          {state.error}
        </p>
      ) : null}
    </div>
  );
}
