import { ServiceMap } from "effect";
import type { Effect } from "effect";

import type {
  TransferPublished,
  TransferSnapshot,
  TransferWarning,
} from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { TransferProgressSample } from "./transferProgress.ts";
import type { TransferExecutionRow, TransferJournalError } from "./transferJournal.ts";
import type { ResolvedTransferSpec } from "./transferResolvedSpec.ts";
import type { TransferJobEvent, TransferJobTransition } from "./transferJob.state.ts";
import type { RemoteAgentTransferProxy } from "../remote-agent/remoteAgentTransferProxy.ts";

export interface TransferManagerShape {
  readonly create: (
    spec: ResolvedTransferSpec,
  ) => Effect.Effect<TransferSnapshot, TransferJournalError>;
  readonly startResolved: (
    spec: ResolvedTransferSpec,
  ) => Effect.Effect<TransferSnapshot, TransferJournalError>;
  readonly pause: (transferId: string) => Effect.Effect<void, TransferJournalError>;
  readonly pauseAll: () => Effect.Effect<void, TransferJournalError>;
  readonly resumeAll: () => Effect.Effect<void, TransferJournalError>;
  readonly cancelAll: () => Effect.Effect<void, TransferJournalError>;
  readonly resume: (transferId: string) => Effect.Effect<void, TransferJournalError>;
  readonly cancel: (transferId: string) => Effect.Effect<void, TransferJournalError>;
  readonly targetConnected: (targetId: string) => Effect.Effect<void, TransferJournalError>;
  readonly subscribe: (
    transferId: string,
    listener: (snapshot: TransferSnapshot) => void,
  ) => Effect.Effect<() => void, TransferJournalError>;
  readonly subscribeAll: (
    listener: (snapshot: TransferSnapshot) => void,
  ) => Effect.Effect<() => void, TransferJournalError>;
  readonly list: () => Effect.Effect<ReadonlyArray<TransferSnapshot>, TransferJournalError>;
  readonly publication: (
    transferId: string,
  ) => Effect.Effect<
    { readonly snapshot: TransferSnapshot; readonly execution: TransferExecutionRow } | undefined,
    TransferJournalError
  >;
  readonly updateProgress: (
    transferId: string,
    sample: TransferProgressSample,
  ) => Effect.Effect<TransferSnapshot, TransferJournalError>;
  readonly transition: (
    transferId: string,
    event: TransferJobEvent,
  ) => Effect.Effect<TransferJobTransition, TransferJournalError>;
  readonly clearHistory: () => Effect.Effect<ReadonlyArray<string>, TransferJournalError>;
  readonly recordFinderDelivery: (input: {
    readonly transferId: string;
    readonly publishedPath: string;
    readonly destinationPath: string;
  }) => Effect.Effect<TransferSnapshot, TransferJournalError>;
  readonly saveResults: (
    transferId: string,
    published: ReadonlyArray<TransferPublished>,
    warnings: ReadonlyArray<TransferWarning>,
  ) => Effect.Effect<void, TransferJournalError>;
  readonly enqueueCleanup: (
    targetId: string,
    transferId: string,
  ) => Effect.Effect<void, TransferJournalError>;
  readonly pendingCleanup: (
    targetId: string,
  ) => Effect.Effect<ReadonlyArray<string>, TransferJournalError>;
  readonly removeHostFiles: (
    targetId: string,
  ) => Effect.Effect<void, TransferJournalError, RemoteAgentTransferProxy>;
}

export class TransferManager extends ServiceMap.Service<TransferManager, TransferManagerShape>()(
  "bigbud/transfer/TransferManager",
) {}
