import { randomUUID } from "node:crypto";

import type {
  WorkspaceModeSshOwner,
  WorkspaceModeSshPublishOutcome,
} from "../remote-backend/workspaceMode.ssh.owner.ts";
import type {
  SshOwnerClientWorkspaceGitInput,
  SshOwnerClientWorkspaceGitResult,
} from "./sshOwnerClient.codec.git.ts";
import { withPickerReadCancellation, type SendPickerCancel } from "./sshOwnerClient.client.list.ts";
import type { SshOwnerClientOperation } from "./sshOwnerClient.codec.ts";
import type { Outcome } from "./sshOwnerClient.codec.outcome.ts";
import type { SshOwnerClientWorkspaceReadiness } from "./sshOwnerClient.codec.readiness.ts";
import { invalid, SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import { withHostNamedFolderRefusals } from "./sshOwnerClient.client.workspace.hostNamed.ts";
import {
  clampWorkspaceContentSearchLimit,
  isWorkspaceWriteContents,
  MAX_WORKSPACE_WRITE_BYTES,
  type SshOwnerClientWorkspaceContentMatches,
  type SshOwnerClientWorkspaceContentSearchInput,
  type SshOwnerClientWorkspaceDirectory,
  type SshOwnerClientWorkspaceFile,
  type SshOwnerClientWorkspaceIndex,
  type SshOwnerClientWorkspaceIndexInput,
  type SshOwnerClientWorkspaceListInput,
  type SshOwnerClientWorkspaceReadInput,
  type SshOwnerClientWorkspaceWriteInput,
} from "./sshOwnerClient.codec.workspace.ts";
import {
  MAX_WORKSPACE_STAGED_WRITE_BYTES,
  MAX_WORKSPACE_WRITE_CHUNK_BYTES,
  type SshOwnerWorkspaceWriteBinding,
} from "./sshOwnerClient.codec.workspace.mutation.ts";

import type { SshOwnerWorkspaceModeInspection } from "./sshOwnerClient.codec.workspaceMode.ts";
import {
  makeWorkspaceEntryClient,
  type SshOwnerClientWorkspaceEntryClient,
} from "./sshOwnerClient.client.workspaceEntry.ts";
import {
  prepareGuardedWriteForProof,
  validateGuardedWriteForProof,
} from "./sshOwnerClient.guardedWriteStage.ts";
import type {
  GuardedWriteBinding,
  GuardedWriteOperation,
  GuardedWriteResult,
} from "./sshOwnerClient.codec.guardedWrite.ts";

type GuardedWriteInput = Parameters<typeof prepareGuardedWriteForProof>[1] & {
  readonly executionTargetId: string;
};

type SshOwnerClientWorkspaceEntryInput = {
  readonly executionTargetId: string;
  readonly workspaceRoot: string;
  readonly relativePath: string;
  readonly transferStage?: boolean;
};

export interface SshOwnerClientWorkspaceClient extends SshOwnerClientWorkspaceEntryClient {
  inspectSshOwnerWorkspaceMode(input: {
    readonly executionTargetId: string;
    readonly root: string;
  }): Promise<SshOwnerWorkspaceModeInspection>;
  publishSshOwnerWorkspaceMode(
    request: Parameters<WorkspaceModeSshOwner["publishWorkspaceMode"]>[0],
  ): Promise<WorkspaceModeSshPublishOutcome>;
  readSshOwnerWorkspaceFile(
    input: SshOwnerClientWorkspaceReadInput,
    signal?: AbortSignal,
  ): Promise<SshOwnerClientWorkspaceFile>;
  listSshOwnerWorkspaceDirectory(
    input: SshOwnerClientWorkspaceListInput,
    signal?: AbortSignal,
  ): Promise<SshOwnerClientWorkspaceDirectory>;
  snapshotSshOwnerWorkspaceDirectory(
    input: SshOwnerClientWorkspaceListInput,
    signal?: AbortSignal,
  ): Promise<string>;
  probeSshOwnerWorkspaceReadiness(
    input: SshOwnerClientWorkspaceIndexInput,
  ): Promise<SshOwnerClientWorkspaceReadiness>;
  indexSshOwnerWorkspace(
    input: SshOwnerClientWorkspaceIndexInput,
  ): Promise<SshOwnerClientWorkspaceIndex>;
  searchSshOwnerWorkspaceContents(
    input: SshOwnerClientWorkspaceContentSearchInput,
    signal?: AbortSignal,
  ): Promise<SshOwnerClientWorkspaceContentMatches>;
  createSshOwnerWorkspaceFile(
    input: SshOwnerClientWorkspaceWriteInput,
  ): Promise<"created" | "alreadyExists">;
  createSshOwnerWorkspaceDirectory(
    input: SshOwnerClientWorkspaceEntryInput,
  ): Promise<"created" | "alreadyExists">;
  deleteSshOwnerWorkspaceEntry(
    input: SshOwnerClientWorkspaceEntryInput & { readonly expectedDirectory: boolean },
  ): Promise<"deleted" | "notFound">;
  writeSshOwnerWorkspaceFile(input: SshOwnerClientWorkspaceWriteInput): Promise<void>;
  validateSshOwnerGuardedWrite(
    input: GuardedWriteInput,
    signal?: AbortSignal,
  ): ReturnType<typeof validateGuardedWriteForProof>;
  applySshOwnerGuardedWrite(
    input: GuardedWriteInput,
    beforeApply: (binding: GuardedWriteBinding) => Promise<void>,
    signal?: AbortSignal,
  ): Promise<GuardedWriteResult>;
  executeSshOwnerWorkspaceGit(
    input: SshOwnerClientWorkspaceGitInput,
  ): Promise<SshOwnerClientWorkspaceGitResult>;
}

export function makeSshOwnerClientWorkspaceClient(
  /** The exact runtime target, or a predicate for a production bound target. */
  target: string | ((executionTargetId: string) => boolean),
  execute: (
    operation: SshOwnerClientOperation,
    beforeDispatch?: (id: Uint8Array) => void,
  ) => Promise<Exclude<Outcome, { kind: "error" }>>,
  sendCancel?: SendPickerCancel,
): SshOwnerClientWorkspaceClient {
  const serves = typeof target === "string" ? (id: string) => id === target : target;
  function requireTarget(input: { readonly executionTargetId: string }) {
    if (typeof input !== "object" || input === null || !serves(input.executionTargetId))
      throw new SshOwnerClientOwnerError("invalidOperands");
  }

  async function executeStage(operation: GuardedWriteOperation) {
    const outcome = await execute(operation);
    return outcome.kind === "proofGuardedWriteStage" ? outcome.value : invalid();
  }

  // A signal without a bound private cancel capability still prevents a queued
  // dispatch; it never launches a second SSH command.
  async function executeAtSignal(
    signal: AbortSignal | undefined,
    operation: SshOwnerClientOperation,
  ) {
    signal?.throwIfAborted();
    return execute(operation);
  }

  return withHostNamedFolderRefusals<SshOwnerClientWorkspaceClient>({
    async inspectSshOwnerWorkspaceMode(input) {
      requireTarget(input);
      const outcome = await execute({ kind: "proofWorkspaceModeInspect", root: input.root });
      return outcome.kind === "proofWorkspaceModeInspection" ? outcome.value : invalid();
    },
    async publishSshOwnerWorkspaceMode({ observation, nextRecord }) {
      requireTarget(observation);
      if (!observation.publicationToken) throw new SshOwnerClientOwnerError("operationDenied");
      const outcome = await execute({
        kind: "proofWorkspaceModePublish",
        root: observation.workspaceRoot,
        publicationToken: Uint8Array.from(observation.publicationToken),
        nextRecord,
      });
      return outcome.kind === "proofWorkspaceModePublication" ? outcome.value : invalid();
    },
    async readSshOwnerWorkspaceFile(input, signal) {
      requireTarget(input);
      const { workspaceRoot, relativePath, relativePathBytes } = input;
      const read =
        input.kind === "streamOpen" || input.kind === "streamClose"
          ? { kind: input.kind, lease: input.lease }
          : input.kind === "range"
            ? { kind: input.kind, offset: input.offset, maxBytes: input.maxBytes }
            : input.kind === "chunk"
              ? { kind: input.kind, offset: input.offset }
              : input.kind === "digest"
                ? { kind: input.kind, offset: input.offset, length: input.length }
                : { kind: input.kind };
      const request = {
        kind: "proofWorkspaceRead",
        workspaceRoot,
        relativePath,
        read,
        ...(relativePathBytes ? { relativePathBytes } : {}),
      } as const;
      const outcome =
        signal && sendCancel
          ? await withPickerReadCancellation(
              signal,
              sendCancel,
              "listCancelled",
              (beforeDispatch) => execute(request, beforeDispatch),
            )
          : await executeAtSignal(signal, request);
      return outcome.kind === "proofWorkspaceFile" ? outcome.value : invalid();
    },
    async listSshOwnerWorkspaceDirectory(input, signal) {
      requireTarget(input);
      const { workspaceRoot, relativeDir } = input;
      const request = { kind: "proofWorkspaceList", workspaceRoot, relativeDir } as const;
      const outcome =
        signal && sendCancel
          ? await withPickerReadCancellation(
              signal,
              sendCancel,
              "listCancelled",
              (beforeDispatch) => execute(request, beforeDispatch),
            )
          : await executeAtSignal(signal, request);
      return outcome.kind === "proofWorkspaceDirectory" ? outcome.value : invalid();
    },
    async snapshotSshOwnerWorkspaceDirectory(input, signal) {
      requireTarget(input);
      const { workspaceRoot, relativeDir } = input;
      const request = { kind: "proofWorkspaceSnapshot", workspaceRoot, relativeDir } as const;
      signal?.throwIfAborted();
      const outcome =
        signal && sendCancel
          ? await withPickerReadCancellation(
              signal,
              sendCancel,
              "listCancelled",
              (beforeDispatch) => execute(request, beforeDispatch),
            )
          : await execute(request);
      return outcome.kind === "proofWorkspaceSnapshot" ? outcome.value : invalid();
    },
    async probeSshOwnerWorkspaceReadiness(input) {
      requireTarget(input);
      const outcome = await execute({
        kind: "proofWorkspaceReadiness",
        workspaceRoot: input.workspaceRoot,
      });
      return outcome.kind === "proofWorkspaceReadiness" ? outcome.value : invalid();
    },
    async indexSshOwnerWorkspace(input) {
      requireTarget(input);
      const { workspaceRoot } = input;
      const outcome = await execute({ kind: "proofWorkspaceIndex", workspaceRoot });
      return outcome.kind === "proofWorkspaceIndex" ? outcome.value : invalid();
    },
    async searchSshOwnerWorkspaceContents(input, signal) {
      requireTarget(input);
      const { workspaceRoot, query, limit } = input;
      const request = {
        kind: "proofWorkspaceContentSearch",
        workspaceRoot,
        query,
        limit: clampWorkspaceContentSearchLimit(limit),
      } as const;
      const outcome =
        signal && sendCancel
          ? await withPickerReadCancellation(
              signal,
              sendCancel,
              "listCancelled",
              (beforeDispatch) => execute(request, beforeDispatch),
            )
          : await executeAtSignal(signal, request);
      return outcome.kind === "proofWorkspaceContentMatches" ? outcome.value : invalid();
    },
    ...makeWorkspaceEntryClient(requireTarget, (operation) => execute(operation)),
    async validateSshOwnerGuardedWrite(input, signal) {
      requireTarget(input);
      return validateGuardedWriteForProof(executeStage, input, signal);
    },
    async applySshOwnerGuardedWrite(input, beforeApply, signal) {
      requireTarget(input);
      const { binding, lease } = await prepareGuardedWriteForProof(executeStage, input, signal);
      try {
        await beforeApply(binding);
        signal?.throwIfAborted();
      } catch (cause) {
        await executeStage({ kind: "proofGuardedWriteAbort", binding, lease }).catch(
          () => undefined,
        );
        throw cause;
      }
      const outcome = await execute({ kind: "proofGuardedWriteApply", binding, lease });
      if (outcome.kind !== "proofGuardedWriteResult") return invalid();
      if (
        outcome.value.kind === "saved" &&
        outcome.value.resultSha256 !== Buffer.from(binding.attemptedSha256).toString("hex")
      )
        return invalid();
      return outcome.value;
    },
    async createSshOwnerWorkspaceFile(input) {
      requireTarget(input);
      const { workspaceRoot, relativePath, contents, transferStage } = input;
      if (!isWorkspaceWriteContents(contents))
        throw new SshOwnerClientOwnerError("invalidOperands");
      const outcome = await execute({
        kind: "proofWorkspaceCreate",
        workspaceRoot,
        relativePath,
        contents: new Uint8Array(contents),
        ...(transferStage === true ? { transferStage } : {}),
      });
      return outcome.kind === "proofWorkspaceCreateResult" ? outcome.value : invalid();
    },
    async createSshOwnerWorkspaceDirectory(input) {
      requireTarget(input);
      const { workspaceRoot, relativePath, transferStage } = input;
      const outcome = await execute({
        kind: "proofWorkspaceCreateDirectory",
        workspaceRoot,
        relativePath,
        ...(transferStage === true ? { transferStage } : {}),
      });
      if (outcome.kind !== "proofWorkspaceEntryMutation") return invalid();
      if (outcome.value === "created" || outcome.value === "alreadyExists") return outcome.value;
      return invalid();
    },
    async deleteSshOwnerWorkspaceEntry(input) {
      requireTarget(input);
      const { workspaceRoot, relativePath, expectedDirectory, transferStage } = input;
      const outcome = await execute({
        kind: "proofWorkspaceDeleteEntry",
        workspaceRoot,
        relativePath,
        expectedDirectory,
        ...(transferStage === true ? { transferStage } : {}),
      });
      if (outcome.kind !== "proofWorkspaceEntryMutation") return invalid();
      if (outcome.value === "deleted" || outcome.value === "notFound") return outcome.value;
      return invalid();
    },
    async writeSshOwnerWorkspaceFile(input) {
      requireTarget(input);
      const { workspaceRoot, relativePath, contents } = input;
      if (contents.byteLength > MAX_WORKSPACE_STAGED_WRITE_BYTES)
        throw new SshOwnerClientOwnerError("invalidOperands");
      if (contents.byteLength <= MAX_WORKSPACE_WRITE_BYTES) {
        if (!isWorkspaceWriteContents(contents))
          throw new SshOwnerClientOwnerError("invalidOperands");
        const outcome = await execute({
          kind: "proofWorkspaceWrite",
          workspaceRoot,
          relativePath,
          // Bind both grant and execution to one copy even if the caller mutates its buffer.
          contents: new Uint8Array(contents),
        });
        if (outcome.kind !== "proofWorkspaceWritten") return invalid();
        return;
      }
      const binding: SshOwnerWorkspaceWriteBinding = {
        operationId: randomUUID(),
        workspaceRoot,
        relativePath,
        bodyBytes: contents.byteLength,
      };
      const begun = await execute({ kind: "proofWorkspaceWriteBegin", binding });
      if (begun.kind !== "proofWorkspaceWriteStage" || begun.value.kind !== "begun")
        return invalid();
      const lease = begun.value.lease;
      let offset = 0;
      try {
        while (offset < contents.byteLength) {
          const end = Math.min(offset + MAX_WORKSPACE_WRITE_CHUNK_BYTES, contents.byteLength);
          const data = new Uint8Array(contents.subarray(offset, end));
          const chunk = await execute({
            kind: "proofWorkspaceWriteChunk",
            binding,
            lease,
            offset,
            data,
          });
          if (
            chunk.kind !== "proofWorkspaceWriteStage" ||
            chunk.value.kind !== "chunkAccepted" ||
            chunk.value.nextOffset !== end
          )
            return invalid();
          offset = end;
        }
      } catch (cause) {
        await execute({ kind: "proofWorkspaceWriteAbort", binding, lease }).catch(() => undefined);
        throw cause;
      }
      // Once COMMIT is dispatched a lost reply is unknown; never abort or replay it.
      const committed = await execute({ kind: "proofWorkspaceWriteCommit", binding, lease });
      if (committed.kind !== "proofWorkspaceWriteStage" || committed.value.kind !== "written")
        return invalid();
    },
    async executeSshOwnerWorkspaceGit(input) {
      requireTarget(input);
      const { executionTargetId: _target, ...operands } = input;
      const outcome = await execute({ kind: "proofWorkspaceGit", ...operands });
      return outcome.kind === "proofWorkspaceGit" ? outcome.value : invalid();
    },
  });
}
