import type { DesktopUpdateState } from "./ipc.desktop.ts";
import type { MaintenanceInput, MaintenanceSnapshot } from "./maintenance.ts";

// Private inherited child IPC only. None of these envelopes is a WS operation.
export type DesktopFacts = {
  state: Omit<DesktopUpdateState, "message">;
  battery: boolean;
  online: boolean;
  metered: boolean | null;
  lastDownload?: MaintenanceObservation | undefined;
  policyGeneration?: string | undefined;
};
export type MaintenanceObservation = {
  id: string;
  phase: "start" | "staged" | "failed" | "offline";
  version: string;
  code: string | null;
  timestamp: number;
};
export type MaintenanceMessage =
  | {
      type: "maintenance.request";
      presentation?: string | undefined;
      id: string;
      input: MaintenanceInput;
      facts: DesktopFacts;
    }
  | { type: "maintenance.response"; id: string; snapshot: MaintenanceSnapshot | null }
  | {
      type: "maintenance.control";
      id: string;
      action: "reserve" | "release" | "receipt" | "observation";
      observation?: MaintenanceObservation;
      facts: DesktopFacts;
      receipt?: {
        id: string;
        operationId: string;
        channel: string;
        version: string;
        installed: boolean;
      };
    }
  | { type: "maintenance.confirm"; id: string; ok: boolean }
  | { type: "maintenance.ready" }
  | { type: "maintenance.status"; facts: DesktopFacts }
  | {
      type: "maintenance.run";
      id: string;
      action: "check" | "download" | "allow-quit" | "deny-quit" | "confirm-presentation";
      version: string | null;
      until: number;
      operationId?: string;
      policyGeneration?: string | undefined;
    }
  | { type: "maintenance.reply"; id: string; accepted: boolean; facts: DesktopFacts }
  | MaintenanceEvidenceMessage;

export type MaintenanceEvidenceCommand =
  | { type: "put"; record: MaintenanceEvidenceRecord }
  | { type: "get"; ownerId: string; incidentId: string }
  | { type: "close"; ownerId: string; incidentId: string; closedAt: number }
  | { type: "purge"; ownerId?: string };
export interface MaintenanceEvidenceRecord {
  readonly incidentId: string;
  readonly ownerId: string;
  readonly capturedAt: number;
  readonly closedAt: number | null;
  readonly json: string;
}
export type MaintenanceEvidenceResult =
  | { ok: true; record?: MaintenanceEvidenceRecord | null }
  | { ok: false; code: "unavailable" | "invalid" | "expired" | "immutable" };
export type MaintenanceEvidenceMessage =
  | { type: "maintenance.evidence.request"; id: string; command: MaintenanceEvidenceCommand }
  | { type: "maintenance.evidence.response"; id: string; result: MaintenanceEvidenceResult };
