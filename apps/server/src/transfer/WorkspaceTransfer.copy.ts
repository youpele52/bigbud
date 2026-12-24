import { supportsWorkspacePublication } from "../workspace-access/WorkspaceOwner.receipt.ts";
import { publishingBinding } from "../workspace-access/WorkspacePublication.ts";
import { isDeepStrictEqual } from "node:util";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { Binding, Grant, Outcome } from "../workspace-access/WorkspaceTaskAccess.types.ts";
import { reportWorkspaceCopyProgress } from "../workspace-access/WorkspaceProgress.ts";
import {
  scopedCopyOwners,
  type WorkspaceCopyInput,
  type WorkspaceCopyOwners,
} from "./WorkspaceTransfer.copyOwners.ts";
import { matchesStream, streamWorkspaceCopy } from "./WorkspaceTransfer.copyStream.ts";
import { makeWorkspaceCopyJournal } from "./WorkspaceTransfer.journal.ts";
import {
  verifiedCopyPair,
  copyIdentity,
  copyRequest,
  reconcileWorkspaceCopy,
  ownerConfirmation,
  acknowledgedCopy,
} from "./WorkspaceTransfer.copyReplay.ts";

export function workspaceCopyGrants(input: WorkspaceCopyInput): readonly [Grant, Grant] {
  return verifiedCopyPair(input);
}

// Scoped filesystem owners cannot atomically remove a particular identity and
// version. A move is not permission for a standalone copy, even with both leases.
export const workspaceMoveUnavailable = Object.freeze({
  status: "moveUnavailable",
  reason: "atomic-source-removal-unsupported",
  copied: false,
  removed: false,
} as const);

type MoveRequest = Omit<WorkspaceCopyInput, "operation"> & { readonly operation: "move" };
export type WorkspaceCopyResult =
  | typeof workspaceMoveUnavailable
  | { readonly status: "copied"; readonly version: string; readonly size: number }
  | { readonly status: "publicationUncertain" | "denied" | "interrupted" | "receiptCapacity" };

// Select streaming only when both pinned owners negotiated it. A streaming checkpoint
// may never downgrade to a single snapshot, and a publication is never replayed.
export async function runWorkspaceCopy(
  input: WorkspaceCopyInput | MoveRequest,
  binding: Binding,
  dependencies: WorkspaceCopyOwners & { readonly sql: SqlClient.SqlClient },
  signal: AbortSignal,
): Promise<WorkspaceCopyResult> {
  if (input.operation === "move") return workspaceMoveUnavailable;
  const copy = structuredClone(input);
  const task = { ...binding };
  const { access, sql } = dependencies;
  const grants = workspaceCopyGrants(copy);
  const { transferId } = copy;
  if (task.backendId !== grants[0].destination.owner.backendId) return { status: "denied" };
  const invocation = { ...task, ...copyIdentity(transferId, grants[1], task.revision) };
  return makeWorkspaceCopyJournal(sql, task).exclusive<WorkspaceCopyResult>(
    transferId,
    async (current, commit) => {
      signal.throwIfAborted();
      if ((await Effect.runPromise(access.inspect(task), { signal })).assignmentId)
        return { status: "denied" };
      for (const grant of grants)
        await Effect.runPromise(access.authorize(task, grant), { signal });
      if (current && current.phase !== "streaming")
        return reconcileWorkspaceCopy(dependencies, task, transferId, grants, current);
      if (
        (task.revision > 1 || copy.resumeFrom) &&
        (!current || !isDeepStrictEqual(current, copy.resumeFrom))
      )
        return { status: "interrupted" };
      if (
        current &&
        (!matchesStream(task, transferId, grants, current) ||
          current.request.revision >= task.revision)
      )
        return { status: "interrupted" };
      const prior = await Effect.runPromise(access.reserve(invocation));
      if (prior.status !== "reserved")
        return { status: prior.status === "failed" ? "denied" : "publicationUncertain" };
      const revoked = await Effect.runPromise(access.dispatch(invocation));
      const live = AbortSignal.any([signal, revoked]);
      let outcome: Outcome = "failed";
      let ownerVersion: string | null = null;
      let settled = false;
      const save: typeof commit = async (next) => {
        try {
          await commit(next);
        } catch (error) {
          // Both owner adapters emit confirmed only after a correlated publish ACK.
          // Preserve that evidence independently if the post-publish journal update
          // failed. Never take this path on a lost response or a staging failure.
          if (next.phase !== "confirmed" || !ownerConfirmation(next)) throw error;
          await Effect.runPromise(
            access.settle(invocation, "succeeded", acknowledgedCopy(next.ownerVersion)),
          );
          settled = true;
        }
      };
      try {
        live.throwIfAborted();
        const destination = dependencies.current(grants[1].destination.owner.executionTargetId);
        const publishingTask =
          destination && supportsWorkspacePublication(destination.connection)
            ? publishingBinding(task, invocation, access, destination)
            : task;
        const owners = scopedCopyOwners(copy, publishingTask, dependencies, grants, live);
        const progress = (bytes: number, total: number) =>
          reportWorkspaceCopyProgress(access, task, invocation.invocationId, bytes, total);
        if (owners.streaming) {
          const result = await streamWorkspaceCopy({
            owners,
            task: publishingTask,
            transferId,
            grants,
            signal: live,
            current,
            save,
            progress,
          });
          if (result.status === "copied") {
            outcome = "succeeded";
            ownerVersion = result.version;
          } else if (result.status === "publicationUncertain") outcome = "unknown";
          return result;
        }
        if (current) return { status: "interrupted" };
        const { bytes, version } = await owners.snapshot();
        const size = bytes.byteLength;
        live.throwIfAborted();
        progress(0, size);
        const prefix = { offset: size, digest: version };
        const checkpoint = {
          request: copyRequest(task, transferId, grants, version, size),
          prefix,
        };
        live.throwIfAborted();
        await save({ ...checkpoint, phase: "publishing" });
        live.throwIfAborted();
        outcome = "unknown";
        const result = await owners.publish(bytes, version, () => progress(size, size));
        if (result.kind === "denied") {
          await save({ ...checkpoint, phase: "denied" });
          outcome = "failed";
          return { status: result.reason === "receipt-capacity" ? "receiptCapacity" : "denied" };
        }
        if (result.kind !== "written" || result.version !== version)
          return { status: "publicationUncertain" };
        await save({ ...checkpoint, phase: "confirmed", ownerVersion: result.version });
        ownerVersion = result.version;
        outcome = "succeeded";
        return { status: "copied", version, size };
      } catch {
        return { status: outcome === "unknown" ? "publicationUncertain" : "denied" };
      } finally {
        if (!settled) await Effect.runPromise(access.settle(invocation, outcome, ownerVersion));
      }
    },
  );
}
