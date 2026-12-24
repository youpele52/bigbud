import type { MaintenanceOperation } from "@bigbud/contracts/server/maintenance.operation.ts";
import type {
  MaintenanceProgram,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

export const makeOperation = (input: Partial<MaintenanceOperation> = {}): MaintenanceOperation => ({
  id: "operation-1",
  state: "installing",
  version: "1.1.0",
  changes: [],
  services: [],
  servicesShared: false,
  keepsOldCopy: true,
  digest: null,
  waitingFor: [],
  idleUnconfirmed: false,
  holds: [],
  slow: false,
  stalled: false,
  canCancel: false,
  approvalExpires: null,
  ...input,
});

export const makeProgram = (input: Partial<MaintenanceProgram> = {}): MaintenanceProgram => ({
  id: "opencodeV2",
  name: "OpenCode",
  host: "This computer",
  category: "program",
  installer: "npm",
  path: "/opt/opencode",
  installed: "1.0.0",
  running: "1.0.0",
  available: "1.1.0",
  canCheck: true,
  checksEnabled: true,
  enabled: false,
  canToggle: true,
  canUpdate: true,
  canCancel: false,
  status: "ready",
  reason: null,
  releaseNotes: null,
  progress: null,
  lastChecked: null,
  nextCheck: null,
  ...input,
});

export const makeSnapshot = (...programs: MaintenanceProgram[]): MaintenanceSnapshot => ({
  revision: 1,
  policy: {
    checks: true,
    intervalDays: 3,
    startMinute: 120,
    endMinute: 300,
    allowBattery: false,
    allowMetered: false,
    failureAction: "draft",
  },
  programs,
  history: [],
  notifications: [],
  incidents: [],
  warning: null,
  timeZone: "UTC",
});
