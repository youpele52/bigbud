import { randomUUID } from "node:crypto";

import type {
  TransferPublished,
  TransferSnapshot,
  TransferWarning,
} from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { RemoteAgentTransferFrame } from "../remote-agent/remoteAgentProtocol.transfer.ts";
import type { TransferJobEvent } from "./transferJob.state.ts";
import { TransferExecutionActiveFiles } from "./transferExecution.activeFiles.ts";
import { sample } from "./transferExecution.progress.ts";
import { toPublished } from "./transferExecution.paths.ts";
import { relayTransfer } from "./transferRelay.ts";
import {
  openTransferReceiver,
  openTransferSender,
  openTransferWorkspace,
} from "./transferLane.session.ts";
import {
  openLocalTransferLane,
  openRemoteTransferLane,
  type TransferAgentLane,
} from "./transferLane.ts";
import type { RemoteAgentTransferProxyShape } from "../remote-agent/remoteAgentTransferProxy.ts";
import type { ResolvedTransferEndpoint, ResolvedTransferSpec } from "./transferResolvedSpec.ts";
import type { TransferProgressSample } from "./transferProgress.ts";
import type { DirectSshUploadCheckpoint } from "./transferJournal.directSshUpload.ts";

export interface TransferExecutionCallbacks {
  readonly transition: (event: TransferJobEvent) => Promise<void>;
  readonly progress: (sample: TransferProgressSample) => Promise<TransferSnapshot>;
  readonly publish: (
    entries: ReadonlyArray<TransferPublished>,
    hasWarnings: boolean,
    warnings?: ReadonlyArray<TransferWarning>,
  ) => Promise<void>;
  readonly lanes: (lanes: TransferExecutionLanes | undefined) => void;
  readonly directSshUpload?: {
    readonly load: (entryIndex: number) => Promise<DirectSshUploadCheckpoint | undefined>;
    readonly save: (checkpoint: DirectSshUploadCheckpoint) => Promise<void>;
    readonly clear: (entryIndex: number) => Promise<void>;
  };
}

export interface TransferExecutionLanes {
  readonly sender: TransferAgentLane;
  readonly receiver: TransferAgentLane;
  readonly abort: AbortController;
  readonly transferId: Uint8Array;
}

export interface TransferExecutionOptions {
  readonly spec: ResolvedTransferSpec;
  readonly resume: boolean;
  readonly initialSnapshot?: TransferSnapshot;
  readonly reconcileUnknown?: boolean;
  readonly proxy?: RemoteAgentTransferProxyShape;
  readonly callbacks: TransferExecutionCallbacks;
  readonly signal?: AbortSignal;
  readonly laneFactory?: {
    readonly local: () => Promise<TransferAgentLane>;
    readonly remote: (targetId: string) => Promise<TransferAgentLane>;
  };
}

const TRANSFER_REQUEST_TIMEOUT_MS = 30_000;
const TRANSFER_COMMIT_TIMEOUT_MS = 5 * 60_000;
const idBytes = (id: string) => Buffer.from(id, "hex");
const requestTimeout = (timeoutMs = TRANSFER_REQUEST_TIMEOUT_MS) => AbortSignal.timeout(timeoutMs);
const matchesTransferId = (actual: Uint8Array, expected: Uint8Array) =>
  Buffer.from(actual).equals(Buffer.from(expected));
const decode = (value: Uint8Array) => Buffer.from(value).toString("utf8");

export async function runTransferExecution(options: TransferExecutionOptions): Promise<void> {
  const { spec, callbacks } = options;
  const source = mergeSourceEndpoints(spec.sources);
  const destination = spec.destination;
  if (source.kind === "workspace" && destination.kind === "workspace") {
    throw new Error("Remote-to-remote transfers are not supported.");
  }
  if (source.kind !== "workspace" && destination.kind !== "workspace") {
    throw new Error("Transfer route requires one remote workspace endpoint.");
  }
  const proxy = options.proxy;
  if (!proxy) throw new Error("Agent transfer proxy is unavailable.");
  let sender: TransferAgentLane | undefined;
  let receiver: TransferAgentLane | undefined;
  const abort = new AbortController();
  const onAbort = () => abort.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (options.signal?.aborted) abort.abort(options.signal.reason);
  const transferId = idBytes(spec.transferId);
  try {
    // Receiver is opened first so its session and initial credit exist before sender frames flow.
    receiver = await openEndpointLane(destination, proxy, options.laneFactory);
    const receiverSession = await openTransferWorkspace(
      receiver,
      destination,
      spec.transferId,
      "receiver",
      abort.signal,
      spec.placement === "terminalStaging",
    );
    const destinationRoot = receiverSession.root;
    const receiverOpen = await openTransferReceiver(
      receiverSession,
      spec,
      options.resume,
      abort.signal,
    );
    if (
      options.reconcileUnknown &&
      (await reconcileBeforeRelay(
        receiver,
        transferId,
        destinationRoot,
        Boolean(options.initialSnapshot?.warnings.length),
        callbacks,
      ))
    )
      return;
    sender = await openEndpointLane(source, proxy, options.laneFactory);
    const senderSession = await openTransferWorkspace(
      sender,
      source,
      spec.transferId,
      "sender",
      abort.signal,
    );
    await openTransferSender(senderSession, spec, receiverOpen, options.resume, abort.signal);
    callbacks.lanes({ sender, receiver, abort, transferId });
    await callbacks.transition({ type: "lanesOpened" });

    const initial = options.initialSnapshot;
    const current = {
      bytes: initial?.bytesDone ?? 0,
      matched: initial?.savedByDelta ?? 0,
      filesDone: initial?.filesDone ?? 0,
      filesTotal: initial?.filesTotal ?? 0,
      bytesTotal: initial?.bytesTotal ?? 0,
    };
    const baseBytes = current.bytes;
    const baseMatched = current.matched;
    const baseFilesDone = current.filesDone;
    const settledIndexes = new Set<number>();
    const activeFiles = new TransferExecutionActiveFiles(
      options.initialSnapshot?.activeFiles ?? [],
    );
    const sourcePaths = new Map<number, string>();
    let hasWarnings = false;
    await relayTransfer({
      transferId,
      sender,
      receiver,
      signal: abort.signal,
      stopAfterSettled: true,
      literalOnly: spec.literalOnly === true || spec.kind === "browserUpload",
      onManifestEntries: (entries) => {
        for (const entry of entries) sourcePaths.set(entry.index, decode(entry.relativePath));
      },
      onFileStarted: async (index, entry, resumeFrom) => {
        activeFiles.start(index, entry, resumeFrom);
        await callbacks.progress(sample(current, activeFiles.snapshot()));
      },
      onFileProgress: async (index, literalBytes, matchedBytes) => {
        activeFiles.progress(index, literalBytes, matchedBytes);
        await callbacks.progress(sample(current, activeFiles.snapshot()));
      },
      onManifest: async (filesTotal, bytesTotal) => {
        current.filesTotal = filesTotal;
        current.bytesTotal = bytesTotal;
        await callbacks.transition({ type: "manifestComplete" });
        await callbacks.progress(sample(current, activeFiles.snapshot()));
      },
      onByteCounts: async (literalBytes, matchedBytes) => {
        current.bytes = baseBytes + literalBytes + matchedBytes;
        current.matched = baseMatched + matchedBytes;
        await callbacks.progress(sample(current, activeFiles.snapshot()));
      },
      onFileSettled: async (index, state, errorCode) => {
        activeFiles.finish(index, state, errorCode);
        settledIndexes.add(index);
        current.filesDone = Math.max(
          baseFilesDone,
          Math.min(current.filesTotal, baseFilesDone + settledIndexes.size),
        );
        hasWarnings ||= state !== 1 || Boolean(errorCode);
        await callbacks.progress(sample(current, activeFiles.snapshot()));
      },
    });
    if (abort.signal.aborted) throw new Error("Transfer execution was interrupted before commit.");
    await callbacks.transition({ type: "entriesSettled", hasWarnings });
    await commitWithReconciliation(
      receiver,
      transferId,
      destinationRoot,
      sourcePaths,
      hasWarnings,
      callbacks,
    );
  } finally {
    callbacks.lanes(undefined);
    options.signal?.removeEventListener("abort", onAbort);
    abort.abort();
    await Promise.allSettled([
      sender?.close() ?? Promise.resolve(),
      receiver?.close() ?? Promise.resolve(),
    ]);
  }
}

function mergeSourceEndpoints(sources: ResolvedTransferSpec["sources"]): ResolvedTransferEndpoint {
  const first = sources[0];
  if (!first || sources.some((source) => source.kind !== first.kind)) {
    throw new Error("Transfer sources must share one resolved endpoint kind.");
  }
  if (first.kind === "local") {
    return {
      kind: "local",
      paths: sources.flatMap((source) => (source.kind === "local" ? source.paths : [])),
    };
  }
  if (
    sources.some(
      (source) =>
        source.kind !== "workspace" ||
        source.executionTargetId !== first.executionTargetId ||
        source.workspaceRoot !== first.workspaceRoot,
    )
  ) {
    throw new Error("Transfer sources must share one authorized workspace root.");
  }
  return {
    kind: "workspace",
    executionTargetId: first.executionTargetId,
    workspaceRoot: first.workspaceRoot,
    relativePaths: sources.flatMap((source) =>
      source.kind === "workspace" ? source.relativePaths : [],
    ),
  };
}

async function openEndpointLane(
  endpoint: ResolvedTransferEndpoint,
  proxy: RemoteAgentTransferProxyShape,
  laneFactory?: TransferExecutionOptions["laneFactory"],
): Promise<TransferAgentLane> {
  if (endpoint.kind === "workspace") {
    return laneFactory
      ? laneFactory.remote(endpoint.executionTargetId)
      : openRemoteTransferLane(proxy, endpoint.executionTargetId);
  }
  return laneFactory ? laneFactory.local() : openLocalTransferLane();
}

async function reconcileBeforeRelay(
  receiver: TransferAgentLane,
  transferId: Uint8Array,
  destinationRoot: string,
  hasWarnings: boolean,
  callbacks: TransferExecutionCallbacks,
): Promise<boolean> {
  const status = await requestStatus(receiver, transferId);
  if (status.value.state === 4) {
    const response = await requestControl(receiver, transferId, 3);
    if (response.value.errorCode)
      throw new Error(response.value.errorMessage || response.value.errorCode);
    await callbacks.publish(toPublished(response, destinationRoot, new Map()), hasWarnings);
    await callbacks.transition({ type: "statusCommitted", hasWarnings });
    return true;
  }
  if (status.value.errorCode === "TRANSFER_UNKNOWN") {
    await callbacks.transition({ type: "statusUnknown" });
    return true;
  }
  if (status.value.errorCode) {
    throw new Error(status.value.errorMessage || status.value.errorCode);
  }
  if (status.value.state === 1) {
    await callbacks.transition({ type: "statusUncommitted" });
    return false;
  }
  if (status.value.state === 3) {
    await callbacks.transition({ type: "statusUncommitted" });
    try {
      const response = await requestControl(receiver, transferId, 3);
      if (response.value.errorCode)
        throw new Error(response.value.errorMessage || response.value.errorCode);
      await callbacks.publish(toPublished(response, destinationRoot, new Map()), hasWarnings);
      await callbacks.transition({ type: "commitAcknowledged", hasWarnings });
    } catch {
      await callbacks.transition({ type: "commitOutcomeUnknown" });
    }
    return true;
  }
  return false;
}

async function commitWithReconciliation(
  receiver: TransferAgentLane,
  transferId: Uint8Array,
  destinationRoot: string,
  sourcePaths: ReadonlyMap<number, string>,
  hasWarnings: boolean,
  callbacks: TransferExecutionCallbacks,
): Promise<void> {
  try {
    const response = await requestControl(receiver, transferId, 3);
    if (response.value.errorCode)
      throw new Error(response.value.errorMessage || response.value.errorCode);
    await callbacks.publish(toPublished(response, destinationRoot, sourcePaths), hasWarnings);
    await callbacks.transition({ type: "commitAcknowledged", hasWarnings });
    return;
  } catch {
    await callbacks.transition({ type: "commitOutcomeUnknown" });
  }

  let status: Awaited<ReturnType<typeof requestStatus>>;
  try {
    status = await requestStatus(receiver, transferId);
  } catch {
    return;
  }
  if (status.value.errorCode === "TRANSFER_UNKNOWN") {
    await callbacks.transition({ type: "statusUnknown" });
    return;
  }
  if (status.value.state === 4) {
    try {
      const committed = await requestControl(receiver, transferId, 3);
      if (committed.value.errorCode)
        throw new Error(committed.value.errorMessage || committed.value.errorCode);
      await callbacks.publish(toPublished(committed, destinationRoot, sourcePaths), hasWarnings);
      await callbacks.transition({ type: "statusCommitted", hasWarnings });
    } catch {
      // Keep outcomeUnknown until a later reconnect confirms the durable result.
    }
    return;
  }
  if (status.value.state !== 1 && status.value.state !== 3) return;

  await callbacks.transition({ type: "statusUncommitted" });
  try {
    const response = await requestControl(receiver, transferId, 3);
    if (response.value.errorCode)
      throw new Error(response.value.errorMessage || response.value.errorCode);
    await callbacks.publish(toPublished(response, destinationRoot, sourcePaths), hasWarnings);
    await callbacks.transition({ type: "commitAcknowledged", hasWarnings });
  } catch {
    await callbacks.transition({ type: "commitOutcomeUnknown" });
  }
}

async function requestStatus(receiver: TransferAgentLane, transferId: Uint8Array) {
  const requestId = randomUUID();
  const frame: RemoteAgentTransferFrame = {
    type: "transferStatusRequest",
    value: { requestId, transferId },
  };
  const response = await receiver.request(
    frame,
    (candidate) =>
      candidate.type === "transferStatusResponse" && candidate.value.requestId === requestId,
    requestTimeout(),
  );
  if (response.type !== "transferStatusResponse")
    throw new Error("Invalid transfer status response.");
  if (!matchesTransferId(response.value.transferId, transferId)) {
    throw new Error("Transfer status response ID does not match the request.");
  }
  return response;
}

export async function requestControl(
  lane: TransferAgentLane,
  transferId: Uint8Array,
  action: number,
): Promise<Extract<RemoteAgentTransferFrame, { type: "transferControlResponse" }>> {
  const requestId = randomUUID();
  const frame: RemoteAgentTransferFrame = {
    type: "transferControlRequest",
    value: { requestId, transferId, action },
  };
  const response = await lane.request(
    frame,
    (candidate) =>
      candidate.type === "transferControlResponse" && candidate.value.requestId === requestId,
    requestTimeout(action === 3 ? TRANSFER_COMMIT_TIMEOUT_MS : TRANSFER_REQUEST_TIMEOUT_MS),
  );
  if (response.type !== "transferControlResponse")
    throw new Error("Invalid transfer control response.");
  if (!matchesTransferId(response.value.transferId, transferId)) {
    throw new Error("Transfer control response ID does not match the request.");
  }
  return response;
}
