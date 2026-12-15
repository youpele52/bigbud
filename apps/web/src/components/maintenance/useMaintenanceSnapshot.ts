import { useSyncExternalStore } from "react";
import { getMaintenanceSnapshot, subscribeMaintenance } from "./maintenance.client";

export function useMaintenanceSnapshot() {
  return useSyncExternalStore(subscribeMaintenance, getMaintenanceSnapshot, getMaintenanceSnapshot);
}
