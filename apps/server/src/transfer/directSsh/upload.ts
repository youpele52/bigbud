import { createHash, randomBytes } from "node:crypto";
import { posix } from "node:path";

import type { SshOwnerClientWorkspaceClient } from "../../ssh/sshOwnerClient.client.workspace.ts";
import { DirectSshTransferError, assertDirectSshFileSize } from "./errors.ts";
import { commitWithReconciliation, ownerError } from "./upload.commit.ts";
import type { DirectSshUploadCheckpoint } from "../transferJournal.directSshUpload.ts";
import { isMatchingDirectSshUploadCheckpoint } from "./upload.checkpoint.ts";
import { asTransferStageOwner } from "./stageOwner.ts";
import { digestSource, sendChunks, sourceChanged } from "./upload.stream.ts";
import type { DirectSshUploadSource } from "./upload.stream.ts";
export type { DirectSshUploadSource } from "./upload.stream.ts";

const emptyDigest = createHash("sha256").update(new Uint8Array()).digest();
const MAX_COMPOSE_ATTEMPTS = 1_024;
const MAX_PUBLISH_ATTEMPTS = 10_000;

export interface DirectSshUploadResult {
  readonly relativePath: string;
  readonly renamed: boolean;
  readonly sha256: string;
  readonly warning?: {
    readonly code: string;
    readonly message: string;
    readonly entryPath: string;
  };
}

export interface DirectSshUploadRecovery {
  readonly checkpoint?: DirectSshUploadCheckpoint;
  readonly save: (checkpoint: Omit<DirectSshUploadCheckpoint, "entryIndex">) => Promise<void>;
  readonly clear: () => Promise<void>;
}

/** Streams a local file into a hidden remote stage, then publishes with no-replace U1 naming. */
export async function uploadDirectSshFile(
  owner: SshOwnerClientWorkspaceClient,
  input: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
    readonly relativePath: string;
  },
  source: DirectSshUploadSource,
  signal?: AbortSignal,
  onBytes?: (bytesDone: number) => void | Promise<void>,
  recovery?: DirectSshUploadRecovery,
): Promise<DirectSshUploadResult> {
  assertDirectSshFileSize(input.relativePath, source.sizeBytes);
  const expectedDigest = await digestSource(source, signal);
  if (source.expectedSha256 && source.expectedSha256 !== expectedDigest) throw sourceChanged();
  const previous = recovery?.checkpoint;
  if (
    previous &&
    !isMatchingDirectSshUploadCheckpoint(previous, input, source.sizeBytes, expectedDigest)
  ) {
    if (previous.phase === "claiming") {
      if (await removeClaimingStageIfOwned(owner, input, previous.stagePath))
        await recovery.clear().catch(() => undefined);
    } else {
      await abortStage(owner, input, previous.stagePath, Buffer.from(previous.uploadId, "hex"));
      if (await removeStage(owner, input, previous.stagePath))
        await recovery.clear().catch(() => undefined);
    }
    throw sourceChanged();
  }
  let stagePath = previous?.stagePath;
  let uploadId: Uint8Array | undefined =
    previous?.phase === "uploading" ? Buffer.from(previous.uploadId, "hex") : undefined;
  let checkpointPhase = previous?.phase;
  let stageClaimMayBeOwned = previous?.phase === "claiming";
  let stageClaimed = previous?.phase === "uploading";
  let commitDispatched = false;
  let keepStageForReconciliation = false;
  try {
    if (previous?.phase === "claiming") {
      stagePath = previous.stagePath;
      if (!(await claimStage(owner, input, stagePath, true, signal)))
        throw ownerError("Remote upload stage could not be reclaimed.", "invalid");
      stageClaimed = true;
    } else if (!previous) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const candidateStagePath = makeStagePath(input.relativePath);
        stagePath = candidateStagePath;
        await recovery?.save({
          stagePath: candidateStagePath,
          uploadId: "",
          sourceSize: source.sizeBytes,
          sourceSha256: expectedDigest,
          phase: "claiming",
        });
        checkpointPhase = "claiming";
        signal?.throwIfAborted();
        stageClaimMayBeOwned = true;
        if (await claimStage(owner, input, candidateStagePath, false, signal)) {
          stageClaimed = true;
          break;
        }
        stageClaimMayBeOwned = false;
      }
      if (!stageClaimed) throw ownerError("Could not claim a private remote stage.", "invalid");
    }
    if (!stagePath || !stageClaimed)
      throw ownerError("Remote upload checkpoint is incomplete.", "invalid");
    const activeStagePath = stagePath;
    signal?.throwIfAborted();
    const begin = await asTransferStageOwner(owner).workspacePatch({
      ...input,
      relativePath: activeStagePath,
      transferStage: true,
      step: "begin",
      ...(uploadId ? { uploadId } : {}),
      binding: {
        baseSha256: emptyDigest,
        baseSize: 0,
        resultSha256: Buffer.from(expectedDigest, "hex"),
        resultSize: source.sizeBytes,
        edits: [{ offset: 0, deleteLength: 0, insertLength: source.sizeBytes }],
      },
    });
    if (
      begin.refusal !== "none" ||
      begin.uploadId.byteLength !== 16 ||
      (uploadId !== undefined && Buffer.from(begin.uploadId).compare(uploadId) !== 0) ||
      ![1, 2, 3, 4].includes(begin.state)
    ) {
      throw ownerError("Remote upload could not start or resume.", begin.refusal);
    }
    const activeUploadId = begin.uploadId;
    uploadId = activeUploadId;
    if (
      begin.received > source.sizeBytes ||
      (begin.state >= 3 && begin.state < 4 && begin.composed !== source.sizeBytes) ||
      (begin.state === 4 && begin.resultSha256 !== expectedDigest)
    ) {
      throw new DirectSshTransferError(
        "DIRECT_SSH_INTEGRITY",
        "Remote upload status does not match the saved source size and digest.",
      );
    }
    await recovery?.save({
      stagePath: activeStagePath,
      uploadId: Buffer.from(activeUploadId).toString("hex"),
      sourceSize: source.sizeBytes,
      sourceSha256: expectedDigest,
      phase: "uploading",
    });
    checkpointPhase = "uploading";
    if (begin.state !== 4) {
      if (begin.state === 1) {
        await sendChunks(
          owner,
          input,
          activeStagePath,
          source,
          activeUploadId,
          expectedDigest,
          begin.received,
          signal,
          onBytes,
        );
        signal?.throwIfAborted();
      }
      if (begin.state < 3) {
        const compose = () =>
          asTransferStageOwner(owner).workspacePatch({
            ...input,
            relativePath: activeStagePath,
            transferStage: true,
            step: "compose",
            uploadId: activeUploadId,
          });
        let composed = await compose();
        for (let attempt = 0; attempt < MAX_COMPOSE_ATTEMPTS; attempt++) {
          if (composed.refusal !== "none")
            throw ownerError("Remote upload compose failed.", composed.refusal);
          if (composed.state === 3) break;
          if (composed.state !== 2 || attempt === MAX_COMPOSE_ATTEMPTS - 1)
            throw ownerError("Remote upload compose failed.", composed.refusal);
          composed = await compose();
        }
        if (composed.composed !== source.sizeBytes)
          throw ownerError("Remote upload compose failed.", composed.refusal);
      }
      signal?.throwIfAborted();
      commitDispatched = true;
      try {
        await commitWithReconciliation(
          owner,
          input,
          activeStagePath,
          activeUploadId,
          expectedDigest,
        );
      } catch (cause) {
        keepStageForReconciliation =
          cause instanceof DirectSshTransferError && cause.code === "DIRECT_SSH_OUTCOME_UNKNOWN";
        throw cause;
      }
    } else {
      commitDispatched = true;
    }
    signal?.throwIfAborted();
    const published = await publishU1(owner, input, activeStagePath, signal);
    await recovery?.clear();
    return { ...published, sha256: expectedDigest };
  } catch (cause) {
    const cancelled = signal?.aborted && /cancelled by user/i.test(String(signal.reason ?? ""));
    const paused = signal?.aborted && !cancelled;
    const retryableTransport = !(cause instanceof DirectSshTransferError);
    const preserveStage =
      keepStageForReconciliation || paused || (retryableTransport && !cancelled);
    if (!preserveStage) {
      if (stageClaimed && stagePath && uploadId) {
        if (uploadId.byteLength === 16 && !commitDispatched)
          await abortStage(owner, input, stagePath, uploadId);
        if (await removeStage(owner, input, stagePath))
          await recovery?.clear().catch(() => undefined);
      } else if (stagePath && checkpointPhase === "claiming" && stageClaimMayBeOwned) {
        if (await removeClaimingStageIfOwned(owner, input, stagePath))
          await recovery?.clear().catch(() => undefined);
      } else {
        await recovery?.clear().catch(() => undefined);
      }
    }
    throw cause;
  }
}

function makeStagePath(relativePath: string): string {
  const parent = posix.dirname(relativePath);
  const nestedInTransferStage = relativePath
    .split("/")
    .some((component) => /^\.bigbud-xfer-[0-9a-f]{32}$/u.test(component));
  const name = nestedInTransferStage
    ? `.xfer-part-${randomBytes(12).toString("hex")}`
    : `.bigbud-xfer-${randomBytes(16).toString("hex")}`;
  return parent === "." ? name : `${parent}/${name}`;
}

async function claimStage(
  owner: SshOwnerClientWorkspaceClient,
  input: { readonly executionTargetId: string; readonly workspaceRoot: string },
  relativePath: string,
  allowExisting: boolean,
  signal?: AbortSignal,
): Promise<boolean> {
  signal?.throwIfAborted();
  const created = await asTransferStageOwner(owner).createSshOwnerWorkspaceFile({
    ...input,
    relativePath,
    contents: new Uint8Array(),
    transferStage: true,
  });
  if (created === "created") return true;
  if (!allowExisting) return false;
  const existing = await owner.workspaceEntryInfo({ ...input, relativePath });
  return existing.kind === "file" && existing.size === 0;
}

async function publishU1(
  owner: SshOwnerClientWorkspaceClient,
  input: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
    readonly relativePath: string;
  },
  stagePath: string,
  signal?: AbortSignal,
): Promise<{ relativePath: string; renamed: boolean }> {
  const parent = posix.dirname(input.relativePath);
  const name = posix.basename(input.relativePath);
  const extension = posix.extname(name);
  const stem = extension ? name.slice(0, -extension.length) : name;
  let activeStagePath = stagePath;
  let warning: DirectSshUploadResult["warning"];
  for (let suffix = 1; suffix <= MAX_PUBLISH_ATTEMPTS; suffix += 1) {
    signal?.throwIfAborted();
    const candidateName = suffix === 1 ? name : `${stem} (${suffix})${extension}`;
    const destinationPath = parent === "." ? candidateName : `${parent}/${candidateName}`;
    const result = await owner.renameWorkspaceEntry({
      executionTargetId: input.executionTargetId,
      workspaceRoot: input.workspaceRoot,
      relativePath: activeStagePath,
      destinationPath,
    });
    if (result === "done") {
      const destination = await owner.workspaceEntryInfo({
        executionTargetId: input.executionTargetId,
        workspaceRoot: input.workspaceRoot,
        relativePath: destinationPath,
      });
      if (destination.kind === "directory") {
        const nestedStagePath = posix.join(destinationPath, posix.basename(activeStagePath));
        const nested = await owner.workspaceEntryInfo({
          executionTargetId: input.executionTargetId,
          workspaceRoot: input.workspaceRoot,
          relativePath: nestedStagePath,
        });
        if (nested.kind !== "missing") {
          activeStagePath = nestedStagePath;
          warning = {
            code: "DIRECT_SSH_NEST_RACE",
            message: `A directory appeared during publish; the transfer stage was found at ${nestedStagePath} and will be republished.`,
            entryPath: nestedStagePath,
          };
          continue;
        }
      }
      return {
        relativePath: destinationPath,
        renamed: suffix > 1,
        ...(warning ? { warning } : {}),
      };
    }
    if (result !== "alreadyExists") {
      throw new DirectSshTransferError(
        "DIRECT_SSH_OWNER",
        "Remote staged upload could not be published.",
      );
    }
  }
  throw new DirectSshTransferError(
    "DIRECT_SSH_NEST_RACE",
    "No free remote destination name was found.",
  );
}

async function abortStage(
  owner: SshOwnerClientWorkspaceClient,
  input: {
    readonly executionTargetId: string;
    readonly workspaceRoot: string;
    readonly relativePath: string;
  },
  relativePath: string,
  uploadId: Uint8Array,
): Promise<void> {
  await asTransferStageOwner(owner)
    .workspacePatch({
      ...input,
      relativePath,
      transferStage: true,
      step: "abort",
      uploadId,
    })
    .catch(() => undefined);
}

async function removeClaimingStageIfOwned(
  owner: SshOwnerClientWorkspaceClient,
  input: { readonly executionTargetId: string; readonly workspaceRoot: string },
  relativePath: string,
): Promise<boolean> {
  try {
    const existing = await owner.workspaceEntryInfo({ ...input, relativePath });
    if (existing.kind === "missing") return true;
    if (existing.kind !== "file" || existing.size !== 0) return true;
    return removeStage(owner, input, relativePath);
  } catch {
    return false;
  }
}

async function removeStage(
  owner: SshOwnerClientWorkspaceClient,
  input: { readonly executionTargetId: string; readonly workspaceRoot: string },
  relativePath: string,
): Promise<boolean> {
  try {
    await owner.deleteSshOwnerWorkspaceEntry({
      ...input,
      relativePath,
      expectedDirectory: false,
      transferStage: true,
    });
    return true;
  } catch {
    return false;
  }
}
