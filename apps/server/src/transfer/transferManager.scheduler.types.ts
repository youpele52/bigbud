import type {
  TransferPublished,
  TransferSnapshot,
  TransferWarning,
} from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { RemoteAgentTransferProxyShape } from "../remote-agent/remoteAgentTransferProxy.ts";
import type { TransferJobEvent, TransferJobTransition } from "./transferJob.state.ts";
import type { TransferProgressSample } from "./transferProgress.ts";
import type { TransferExecutionOptions } from "./transferExecution.ts";
import type { TransferExecutionRow } from "./transferJournal.ts";
import type { DirectSshUploadCheckpoint } from "./transferJournal.directSshUpload.ts";
import type { ScheduledTransfer } from "./transferScheduler.ts";
import type { ResolvedTransferSpec } from "./transferResolvedSpec.ts";

export interface TransferExecutionJob extends ScheduledTransfer {
  readonly transferId: string;
}

export interface TransferManagerRuntime {
  readonly spec: ResolvedTransferSpec;
  readonly proxy?: RemoteAgentTransferProxyShape;
  state: TransferJobTransition;
  resume: boolean;
  runs: number;
  readonly expiresAt: number;
}

export interface TransferManagerSchedulerDependencies {
  readonly create: (spec: ResolvedTransferSpec) => Promise<TransferSnapshot>;
  readonly list: () => Promise<ReadonlyArray<TransferSnapshot>>;
  readonly listJobs: () => Promise<ReadonlyArray<TransferExecutionRow>>;
  readonly listCleanup: (targetId: string) => Promise<ReadonlyArray<string>>;
  readonly transition: (id: string, event: TransferJobEvent) => Promise<TransferJobTransition>;
  readonly progress: (id: string, sample: TransferProgressSample) => Promise<TransferSnapshot>;
  readonly saveResults: (
    id: string,
    published: ReadonlyArray<TransferPublished>,
    warnings: ReadonlyArray<TransferWarning>,
  ) => Promise<void>;
  readonly enqueueCleanup: (targetId: string, transferId: string) => Promise<void>;
  readonly removeCleanup: (targetId: string, transferId: string) => Promise<void>;
  readonly loadDirectSshUpload?: (
    transferId: string,
    entryIndex: number,
  ) => Promise<DirectSshUploadCheckpoint | undefined>;
  readonly saveDirectSshUpload?: (
    transferId: string,
    checkpoint: DirectSshUploadCheckpoint,
  ) => Promise<void>;
  readonly clearDirectSshUpload?: (transferId: string, entryIndex: number) => Promise<void>;
  readonly cancelDirectSshUploads?: (spec: ResolvedTransferSpec) => Promise<void>;
  readonly execute?: (options: TransferExecutionOptions) => Promise<void>;
  readonly cleanupStage?: (
    spec: ResolvedTransferSpec,
    proxy: RemoteAgentTransferProxyShape,
    finished?: boolean,
  ) => Promise<boolean>;
}
