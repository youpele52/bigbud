import { writeBackendLifecycleEvent, writeBackendSessionBoundary } from "../logging/logging";
import type { BackendManagerDeps } from "./backendManager.types";

export function createBackendManagerLoggers(getDeps: () => BackendManagerDeps | null) {
  const logBoundary = (phase: "START" | "END", details: string) => {
    const deps = getDeps();
    if (deps) writeBackendSessionBoundary(phase, details, deps.getBackendLogSink(), deps.runId);
  };
  const logLifecycle = (event: string, details: string) => {
    const deps = getDeps();
    if (deps) writeBackendLifecycleEvent(event, details, deps.getBackendLogSink(), deps.runId);
  };
  return { logBoundary, logLifecycle };
}
