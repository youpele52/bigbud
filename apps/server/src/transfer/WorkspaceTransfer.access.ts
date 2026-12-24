import { createHash, randomUUID } from "node:crypto";
import { LOCAL_EXECUTION_TARGET_ID } from "@bigbud/contracts/core/baseSchemas.ts";
import type { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import {
  isWorkspaceDestinationEntry,
  sameWorkspaceDestination,
} from "../workspace-access/WorkspaceDestination.paths.ts";
import { reportWorkspaceCopyProgress } from "../workspace-access/WorkspaceProgress.ts";
import type { WorkspaceTaskAccess } from "../workspace-access/WorkspaceTaskAccess.ts";
import type { Binding, Grant } from "../workspace-access/WorkspaceTaskAccess.types.ts";
import { makeWorkspaceTransferJournal } from "./WorkspaceTransfer.journal.ts";
import { runWorkspaceTransfer } from "./WorkspaceTransfer.ts";
import type {
  WorkspaceTransferDependencies,
  WorkspaceTransferRequest,
} from "./WorkspaceTransfer.types.ts";

// Supplied by trusted admission/resolution, never reconstructed from provider arguments.
export interface WorkspaceTransferPlan {
  readonly transferId: string;
  readonly source: WorkspaceDestination;
  readonly destination: WorkspaceDestination;
  readonly size: number;
  readonly sourceVersion: string;
  readonly destinationVersion: string | null;
  readonly operation: WorkspaceTransferRequest["operation"];
  readonly overwrite: WorkspaceTransferRequest["overwrite"];
}

export function workspaceTransferEndpoint(destination: WorkspaceDestination) {
  const { owner, scope, suffix, rootIdentity, leafIdentity, id } = destination;
  if (scope !== "file" || !isWorkspaceDestinationEntry(destination, suffix.join("/")))
    throw new Error("Workspace transfer requires an exact file.");
  return {
    kind:
      owner.executionTargetId === LOCAL_EXECUTION_TARGET_ID
        ? ("local" as const)
        : ("remote" as const),
    ownerId: owner.executionTargetId,
    rootId: rootIdentity,
    path: suffix.join("/"),
    fileId: leafIdentity ?? id,
  };
}

function scope(plan: WorkspaceTransferPlan) {
  const { transferId, operation, overwrite, size, sourceVersion, destinationVersion } = plan;
  if (
    sameWorkspaceDestination(plan.source, plan.destination) ||
    !plan.source.leafIdentity ||
    (plan.destination.leafIdentity === null) !== (destinationVersion === null)
  )
    throw new Error("Workspace transfer version does not match the resolved leaf.");
  const source = { ...workspaceTransferEndpoint(plan.source), version: sourceVersion, size };
  const destination = {
    ...workspaceTransferEndpoint(plan.destination),
    version: destinationVersion,
  };
  return { transferId, source, destination, operation, overwrite };
}

// Each role is specific to one ordered pair and one immutable transfer intent. Unrelated
// inspect/edit grants, or a read and a write from two different transfers, cannot compose.
export function workspaceTransferGrants(plan: WorkspaceTransferPlan) {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        scope(plan),
        plan.source.id,
        plan.source.revision,
        plan.destination.id,
        plan.destination.revision,
      ]),
    )
    .digest("hex");
  const grant = (destination: WorkspaceDestination, role: "read" | "write" | "remove"): Grant => ({
    destination,
    operation: `transfer:${role}:${digest}`,
  });
  return {
    read: grant(plan.source, "read"),
    write: grant(plan.destination, "write"),
    ...(plan.operation === "move" ? { remove: grant(plan.source, "remove") } : {}),
  };
}

// Deliberately no default owner adapters or RPC wiring. The injected pair authority must
// independently verify current owner identity, cancellation and conditional I/O support.
export async function runBoundWorkspaceTransfer(
  input: WorkspaceTransferPlan,
  binding: Binding,
  dependencies: Omit<WorkspaceTransferDependencies, "journal"> & {
    readonly access: typeof WorkspaceTaskAccess.Service;
    readonly sql: SqlClient.SqlClient;
  },
  signal: AbortSignal,
) {
  const plan = structuredClone(input);
  if (
    plan.operation === "move" &&
    plan.source.owner.executionTargetId === plan.destination.owner.executionTargetId &&
    (plan.source.owner.hostIdentity !== plan.destination.owner.hostIdentity ||
      plan.source.owner.accountIdentity !== plan.destination.owner.accountIdentity ||
      plan.source.owner.bindingRevision !== plan.destination.owner.bindingRevision)
  )
    throw new Error("Different move owners.");
  const caller = { ...binding };
  const { access, sql, authority } = dependencies;
  const grants = workspaceTransferGrants(plan);
  const request = { ...scope(plan), taskId: caller.taskId, revision: caller.revision };
  const check = async (remove = false) => {
    signal.throwIfAborted();
    if (
      plan.source.owner.backendId !== caller.backendId ||
      plan.destination.owner.backendId !== caller.backendId ||
      (remove && !grants.remove)
    )
      throw new Error("Workspace transfer task mismatch.");
    await Effect.runPromise(access.authorize(caller, grants.read));
    await Effect.runPromise(access.authorize(caller, grants.write));
    if (remove && grants.remove) await Effect.runPromise(access.authorize(caller, grants.remove));
    signal.throwIfAborted();
  };
  // A dispatch is one transport attempt. The durable transfer ID, not this attempt ID,
  // fences replay across new sessions and reconciles ambiguous earlier attempts.
  const invocation = {
    ...caller,
    grant: grants.write,
    digest: grants.write.operation,
    invocationId: `workspace-transfer:${randomUUID()}`,
  };
  let dispatched = false;
  let outcome: "failed" | "unknown" | "succeeded" = "failed";
  let publicationId: string | null = null;
  try {
    const result = await runWorkspaceTransfer(
      request,
      {
        ...dependencies,
        journal: makeWorkspaceTransferJournal(sql, caller),
        progress(bytes, total) {
          reportWorkspaceCopyProgress(access, caller, invocation.invocationId, bytes, total);
          dependencies.progress?.(bytes, total);
        },
        authority: {
          async authorize(verified, live) {
            await check(plan.operation === "move");
            await Effect.runPromise(access.reserve(invocation));
            const revoked = await Effect.runPromise(access.dispatch(invocation));
            dispatched = true;
            const combined = AbortSignal.any([live, revoked]);
            combined.throwIfAborted();
            const pair = await authority.authorize(verified, combined);
            return {
              read: pair.read,
              write: pair.write,
              revoked: AbortSignal.any([revoked, pair.revoked]),
              async recheck(action) {
                await pair.recheck(action);
                await check(plan.operation === "move");
                // A failed receipt commit after dispatch cannot prove publication failed.
                if (action === "publish") outcome = "unknown";
              },
              async authorizeRemoval() {
                await check(true);
                return pair.authorizeRemoval();
              },
              release: () => pair.release(),
            };
          },
        },
      },
      signal,
    );
    if (result.status === "publicationUncertain" || result.status === "removalUncertain")
      outcome = "unknown";
    if ("receipt" in result || result.status === "retained") {
      publicationId = "receipt" in result ? result.receipt.publicationId : null;
      if (result.status !== "removalUncertain") {
        outcome =
          result.status === "bothCopies" || result.status === "retained" ? "failed" : "succeeded";
        const earlier = await Effect.runPromise(sql<{ invocation_id: string; revision: number }>`
        SELECT invocation_id,revision FROM workspace_task_receipts
        WHERE task_id=${caller.taskId} AND digest=${invocation.digest} AND status='unknown'
          AND invocation_id LIKE 'workspace-transfer:%' AND invocation_id<>${invocation.invocationId}`);
        for (const row of earlier) {
          await Effect.runPromise(
            access.settle(
              { ...invocation, invocationId: row.invocation_id, revision: row.revision },
              outcome,
              publicationId,
            ),
          );
        }
      }
    }
    return result;
  } finally {
    if (dispatched) await Effect.runPromise(access.settle(invocation, outcome, publicationId));
  }
}
