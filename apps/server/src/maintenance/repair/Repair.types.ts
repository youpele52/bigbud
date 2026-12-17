import type { MessageId, ThreadId, TurnId } from "@bigbud/contracts/core/baseSchemas";
import type { ModelSelection } from "@bigbud/contracts/orchestration/orchestration.provider.ts";
import type { Effect } from "effect";
import type * as SqlClient from "effect/unstable/sql/SqlClient";

import type { OrchestrationEngineShape } from "../../orchestration/Services/OrchestrationEngine.ts";
import type { ProviderServiceShape } from "../../provider/Services/ProviderService.ts";
import type { ServerSettingsShape } from "../../ws/serverSettings.ts";

export type RepairActionId = string & { readonly __brand: "RepairActionId" };
export type RepairEvidenceCursor = string & { readonly __brand: "RepairEvidenceCursor" };

export interface MaintenanceRepairEvidencePage {
  readonly json: string;
  readonly nextCursor?: RepairEvidenceCursor;
  readonly omissions: readonly string[];
  readonly expired: boolean;
}

export interface MaintenanceRepairProbe {
  readonly revision: number;
  readonly state: "failed" | "already-fixed" | "uncertain" | "changed-owner" | "unavailable";
  readonly safeFacts: readonly string[];
}

export interface MaintenanceRepairReceipt {
  readonly actionId: RepairActionId;
  readonly revision: number;
  readonly state: "committed" | "proven-absent" | "uncertain" | "rejected";
  readonly receiptId?: string;
}

export interface MaintenanceRepairMetadata {
  readonly revision: number;
  readonly candidateAvailable: boolean;
  readonly safeFactCodes: readonly string[];
}

export interface MaintenanceRepairVerification {
  readonly revision: number;
  readonly outcome: "verified-resolved" | "waiting-for-activation" | "blocked" | "unresolved";
  readonly receiptIds: readonly string[];
  readonly factCodes: readonly string[];
}

export interface MaintenanceRepairCallbacks {
  readonly readIncident: (input: {
    readonly repairJobId: string;
    readonly cursor?: RepairEvidenceCursor;
    readonly maxBytes: number;
  }) => Effect.Effect<MaintenanceRepairEvidencePage, Error>;
  readonly probeOriginalOwner: (input: {
    readonly repairJobId: string;
  }) => Effect.Effect<MaintenanceRepairProbe, Error>;
  readonly reconcileReceipt: (input: {
    readonly repairJobId: string;
    readonly actionId: RepairActionId;
    readonly receiptId: string;
  }) => Effect.Effect<MaintenanceRepairReceipt, Error>;
  readonly quarantineOwnedPartial: (input: {
    readonly repairJobId: string;
    readonly actionId: RepairActionId;
    readonly receiptId: string;
    readonly expectedRevision: number;
  }) => Effect.Effect<MaintenanceRepairReceipt, Error>;
  readonly refreshTrustedMetadata: (input: {
    readonly repairJobId: string;
    readonly actionId: RepairActionId;
    readonly expectedRevision: number;
  }) => Effect.Effect<MaintenanceRepairMetadata, Error>;
  readonly retryOriginalTransaction: (input: {
    readonly repairJobId: string;
    readonly actionId: RepairActionId;
    readonly expectedRevision: number;
  }) => Effect.Effect<MaintenanceRepairReceipt, Error>;
  readonly verifyHealth: (input: {
    readonly repairJobId: string;
  }) => Effect.Effect<MaintenanceRepairVerification, Error>;
}

export interface StartMaintenanceRepairInput {
  /** Opaque incident ID returned only after the trusted human Resolve claim committed. */
  readonly repairJobId: string;
  readonly sql: SqlClient.SqlClient;
  readonly orchestrationEngine: OrchestrationEngineShape;
  readonly providerService: ProviderServiceShape;
  readonly serverSettings: ServerSettingsShape;
  readonly callbacks: MaintenanceRepairCallbacks;
  /** Final server-side fence immediately before a provider request is dispatched. */
  readonly validateModelDispatch?: () => Effect.Effect<void, Error>;
}

export type MaintenanceRepairStartResult =
  | {
      readonly state: "started" | "waiting" | "resolved";
      readonly childId: ThreadId;
      readonly turnId: TurnId;
    }
  | {
      readonly state: "blocked";
      readonly reason:
        | "no-accepted-model"
        | "provider-unavailable"
        | "isolation-unavailable"
        | "incident-expired"
        | "grant-revoked"
        | "origin-unavailable"
        | "decision-ambiguous";
      readonly childId?: ThreadId;
    };

export interface ClaimedRepairJob {
  readonly repairJobId: string;
  readonly state:
    | "claimed"
    | "creating"
    | "running"
    | "waiting"
    | "blocked"
    | "resolved"
    | "unresolved";
  readonly modelSelection: ModelSelection | null;
  readonly executionTargets: Readonly<Record<string, string | null>> | null;
  readonly originThreadId: ThreadId | null;
  readonly childId: ThreadId;
  readonly childProjectId: string;
  readonly initialMessageId: MessageId;
  readonly createCommandId: string;
  readonly turnId: TurnId;
  readonly turnCommandId: string;
  readonly safeSummary: string;
  readonly evidenceDigest: string;
  readonly deadlineAt: string;
  readonly decisionCount: number;
  readonly decisionInflight: boolean;
}

export interface MaintenanceRepairReportInput {
  readonly sql: SqlClient.SqlClient;
  readonly engine: OrchestrationEngineShape;
  readonly job: ClaimedRepairJob;
  readonly verification: MaintenanceRepairVerification;
  readonly receiptIds: readonly string[];
  readonly actionCode: string;
  /** Status-only report after the installer independently verifies a waiting activation. */
  readonly verificationOnly?: boolean;
}
