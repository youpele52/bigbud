import type {
  MaintenanceInput,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

const listeners = new Set<() => void>();
let snapshot: MaintenanceSnapshot | null = null;

/** Maintenance is intentionally available only to the controlling desktop window. */
export function readMaintenanceBridge() {
  if (typeof window === "undefined") return undefined;
  const bridge = window.desktopBridge;
  if (!bridge?.maintenance || bridge.getWindowRole?.() !== "main") return undefined;
  return bridge.maintenance;
}

export async function callMaintenance(
  input: MaintenanceInput,
): Promise<MaintenanceSnapshot | null> {
  const maintenance = readMaintenanceBridge();
  if (!maintenance) return null;
  const result = await maintenance(input);
  if (result) publishMaintenanceSnapshot(result);
  return result;
}

export function publishMaintenanceSnapshot(next: MaintenanceSnapshot | null): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

export function subscribeMaintenance(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getMaintenanceSnapshot(): MaintenanceSnapshot | null {
  return snapshot;
}
