import { useEffect, useId, useSyncExternalStore } from "react";
import type { DesktopExternalUsageSummary } from "@bigbud/contracts/server/externalUsage.ts";
import type { ServerUsageRange } from "@bigbud/contracts/server/usage.ts";
import { createUsageSummaryPoller, watchUsageVisibility } from "./UsageSummary.polling";

interface UsageExternalDataState {
  readonly enabled: boolean;
  readonly summaries: Partial<Record<ServerUsageRange, DesktopExternalUsageSummary>>;
  readonly rangeErrors: Partial<Record<ServerUsageRange, string | null>>;
  readonly pendingRanges: ReadonlyArray<ServerUsageRange>;
  readonly freshRevisions: Partial<Record<ServerUsageRange, number>>;
  readonly pending: boolean;
  readonly initialized: boolean;
  readonly error: string | null;
}

const INITIAL_STATE: UsageExternalDataState = {
  enabled: false,
  summaries: {},
  rangeErrors: {},
  pendingRanges: [],
  freshRevisions: {},
  pending: false,
  initialized: false,
  error: null,
};

let state = INITIAL_STATE;
let generation = 0;
let enabledPromise: Promise<void> | null = null;
const summaryPromises = new Map<ServerUsageRange, Promise<void>>();
const listeners = new Set<() => void>();

function publish(next: UsageExternalDataState) {
  state = next;
  for (const listener of listeners) listener();
}

function messageFor(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

export function getDesktopExternalUsageBridge() {
  if (typeof window === "undefined" || window.desktopBridge?.getWindowRole?.() !== "main") {
    return undefined;
  }
  return window.desktopBridge.externalUsage;
}

export function getUsageExternalDataState() {
  return state;
}

export function subscribeUsageExternalData(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useUsageExternalDataState() {
  return useSyncExternalStore(
    subscribeUsageExternalData,
    getUsageExternalDataState,
    getUsageExternalDataState,
  );
}

export function initializeUsageExternalData(getEnabled: () => Promise<boolean>) {
  if (state.initialized || enabledPromise) return enabledPromise ?? Promise.resolve();
  const requestGeneration = generation;
  publish({ ...state, pending: true, error: null });
  enabledPromise = (async () => {
    try {
      const enabled = await getEnabled();
      if (generation !== requestGeneration) return;
      publish({ ...state, enabled, pending: false, initialized: true, error: null });
    } catch (error) {
      if (generation !== requestGeneration) return;
      publish({
        ...state,
        enabled: false,
        pending: false,
        initialized: true,
        error: messageFor(error, "Could not read the external usage preference."),
      });
    } finally {
      enabledPromise = null;
    }
  })();
  return enabledPromise;
}

/** Progress and request completions can arrive in either order. */
function publishSummary(
  range: ServerUsageRange,
  result: DesktopExternalUsageSummary,
  refresh?: boolean,
) {
  const previous = state.summaries[range];
  const settled =
    refresh === undefined
      ? state
      : {
          ...state,
          pendingRanges: state.pendingRanges.filter((item) => item !== range),
          error: null,
        };
  if (previous) {
    const delta = Date.parse(result.generatedAt) - Date.parse(previous.generatedAt);
    if (
      delta < 0 ||
      (delta === 0 && previous.scanComplete !== false && result.scanComplete === false)
    ) {
      if (settled !== state) publish(settled);
      return;
    }
  }
  const completed =
    result.scanComplete !== false && (refresh || !previous || previous.scanComplete === false);
  publish({
    ...settled,
    summaries: { ...state.summaries, [range]: result },
    freshRevisions: completed
      ? { ...state.freshRevisions, [range]: (state.freshRevisions[range] ?? 0) + 1 }
      : state.freshRevisions,
    rangeErrors: { ...state.rangeErrors, [range]: null },
  });
}

export function loadExternalUsageSummary(
  range: ServerUsageRange,
  getSummary: (range: ServerUsageRange, refresh?: boolean) => Promise<DesktopExternalUsageSummary>,
  refresh = false,
) {
  if (!state.enabled || (state.summaries[range] && !refresh)) return Promise.resolve();
  const existing = summaryPromises.get(range);
  if (existing) return existing;
  const requestGeneration = generation;
  publish({
    ...state,
    pendingRanges: [...state.pendingRanges, range],
    rangeErrors: { ...state.rangeErrors, [range]: null },
  });
  let request!: Promise<void>;
  request = (async () => {
    try {
      const result = await getSummary(range, refresh);
      if (generation !== requestGeneration) return;
      if (!result.enabled) {
        publish({
          ...state,
          enabled: false,
          summaries: {},
          rangeErrors: {},
          freshRevisions: {},
          pendingRanges: [],
          error: null,
        });
        return;
      }
      publishSummary(range, result, refresh);
    } catch {
      if (generation !== requestGeneration) return;
      publish({
        ...state,
        pendingRanges: state.pendingRanges.filter((item) => item !== range),
        rangeErrors: { ...state.rangeErrors, [range]: "Could not read local usage metadata." },
      });
    } finally {
      if (summaryPromises.get(range) === request) summaryPromises.delete(range);
    }
  })();
  summaryPromises.set(range, request);
  return request;
}

export function useExternalUsageForRange(range: ServerUsageRange, active = true) {
  const current = useUsageExternalDataState();
  const bridge = getDesktopExternalUsageBridge();

  const leaseId = useId();

  useEffect(() => {
    if (!bridge) return;
    return bridge.onProgress((progressRange, result) => {
      if (!state.enabled || !result.enabled || progressRange !== range) return;
      publishSummary(range, result);
    });
  }, [bridge, range]);

  useEffect(() => {
    if (!active || !current.enabled || !bridge) {
      if (bridge) void bridge.setScanLease(leaseId, null);
      return;
    }
    const poller = createUsageSummaryPoller({
      fetchSummary: () => {
        const existing = state.summaries[range];
        return loadExternalUsageSummary(
          range,
          bridge.getSummary,
          Boolean(existing && existing.scanComplete !== false),
        );
      },
    });
    return watchUsageVisibility((visible) => {
      void bridge.setScanLease(leaseId, visible ? range : null);
      poller.setEnabled(visible);
    });
  }, [active, bridge, current.enabled, range, leaseId]);

  return {
    enabled: current.enabled,
    initialized: current.initialized,
    available: Boolean(bridge),
    summary: current.summaries[range] ?? null,
    providers: current.summaries[range]?.providers ?? [],
    freshRevision: current.freshRevisions[range] ?? 0,
    loading:
      current.pendingRanges.includes(range) ||
      (active && current.enabled && !current.summaries[range] && !current.rangeErrors[range]),
    error: current.rangeErrors[range] ?? current.error,
  };
}

export async function setUsageExternalDataEnabled(
  enabled: boolean,
  setEnabled: (enabled: boolean) => Promise<boolean>,
) {
  const requestGeneration = ++generation;
  summaryPromises.clear();
  if (!enabled) {
    // Hide imported data before waiting for IPC; no stale request may restore it.
    publish({
      ...state,
      enabled: false,
      summaries: {},
      rangeErrors: {},
      freshRevisions: {},
      pendingRanges: [],
      pending: true,
      error: null,
    });
  } else {
    publish({ ...state, pending: true, error: null });
  }
  try {
    const accepted = await setEnabled(enabled);
    if (generation !== requestGeneration) return;
    if (!accepted) {
      publish({
        ...state,
        enabled: false,
        summaries: {},
        rangeErrors: {},
        pendingRanges: [],
        pending: false,
        initialized: true,
      });
      return;
    }
    publish({
      ...state,
      enabled,
      summaries: enabled ? state.summaries : {},
      rangeErrors: enabled ? state.rangeErrors : {},
      pendingRanges: enabled ? state.pendingRanges : [],
      pending: false,
      initialized: true,
    });
  } catch (error) {
    if (generation !== requestGeneration) return;
    publish({
      ...state,
      enabled: false,
      summaries: {},
      rangeErrors: {},
      freshRevisions: {},
      pendingRanges: [],
      pending: false,
      initialized: true,
      error: messageFor(error, "Could not update external usage."),
    });
  }
}

export function resetUsageExternalDataStateForTests() {
  generation += 1;
  enabledPromise = null;
  summaryPromises.clear();
  publish(INITIAL_STATE);
}
