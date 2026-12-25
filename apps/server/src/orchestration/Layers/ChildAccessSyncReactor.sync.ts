/**
 * Syncs one child's access to its parent through the same validated command path a manual
 * change uses (`Normalizer.providerModes.ts`), so every gate and apply rule still holds:
 * a busy child is deferred rather than interrupted, and a refusal leaves the child unchanged
 * with a warning activity.
 *
 * @module ChildAccessSyncReactor.sync
 */
import {
  CommandId,
  EventId,
  type OrchestrationCommand,
  type OrchestrationThread,
  type RuntimeMode,
} from "@bigbud/contracts";
import { THREAD_ACCESS_SYNC_COMMAND_PREFIX } from "@bigbud/contracts/orchestration/orchestration.access.ts";
import { isReadOnlyProviderThread } from "@bigbud/shared/providerLifecycle";
import { isLiveThread } from "@bigbud/shared/threadAccess";
import { Cause, Effect, Exit, Option } from "effect";

import { ACCESS_LABELS } from "../../provider/providerModeGroups.ts";
import {
  ProviderRegistry,
  type ProviderRegistryShape,
} from "../../provider/Services/ProviderRegistry.ts";
import {
  normalizeLegacyModeCommand,
  normalizeProviderModesSetCommand,
} from "../Normalizer.providerModes.ts";
import {
  getOrchestrationThread,
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../Services/OrchestrationEngine.ts";
import { currentAccessGroups } from "../threadAccess.groups.ts";
import {
  childAccessDiffers,
  childAccessSelection,
  threadAccessState,
} from "../threadAccess.logic.ts";

export interface ChildAccessSyncDeps {
  readonly engine: OrchestrationEngineShape;
  readonly registry: Option.Option<ProviderRegistryShape>;
}

export type ChildAccessSyncResult = "dispatched" | "unchanged" | "deferred" | "skipped" | "refused";

export const accessSyncCommandId = (triggerId: string, childId: string) =>
  CommandId.make(`${THREAD_ACCESS_SYNC_COMMAND_PREFIX}${triggerId}:${childId}`);

/** A running turn, an unconfirmed mode change or a starting session: never change it now. */
export function isAccessChangeBusy(thread: OrchestrationThread): boolean {
  if (thread.pendingSelection) return true;
  const session = thread.session;
  return (
    session !== null &&
    session.status !== "stopped" &&
    (session.activeTurnId !== null || session.status === "running" || session.status === "starting")
  );
}

/** Runs the shared normaliser with the reactor's engine and registry in scope. */
function withSyncServices<A, E>(deps: ChildAccessSyncDeps, effect: Effect.Effect<A, E>) {
  const withEngine = effect.pipe(Effect.provideService(OrchestrationEngineService, deps.engine));
  return Option.isSome(deps.registry)
    ? withEngine.pipe(Effect.provideService(ProviderRegistry, deps.registry.value))
    : withEngine;
}

const appendAccessActivity = Effect.fn("appendAccessActivity")(function* (
  deps: ChildAccessSyncDeps,
  input: {
    readonly child: OrchestrationThread;
    readonly commandId: CommandId;
    readonly kind: "thread.access.synced" | "thread.access.sync-failed";
    readonly summary: string;
    readonly runtimeMode: RuntimeMode;
    readonly parentRuntimeMode: RuntimeMode;
    readonly createdAt: string;
  },
) {
  yield* deps.engine
    .dispatch({
      type: "thread.activity.append",
      commandId: CommandId.make(`${input.commandId}:notice`),
      threadId: input.child.id,
      createdAt: input.createdAt,
      activity: {
        id: EventId.make(`${input.commandId}:notice`),
        tone: "info",
        kind: input.kind,
        summary: input.summary,
        payload: {
          runtimeMode: input.runtimeMode,
          // The startup re-sync never repeats a refusal at the same levels (`.resync.ts`).
          parentRuntimeMode: input.parentRuntimeMode,
          ...(input.child.parentThread
            ? { parentThreadId: input.child.parentThread.threadId }
            : {}),
          ...(input.kind === "thread.access.sync-failed" ? { severity: "warning" } : {}),
        },
        // The web work log shows only the latest turn's activities, so attach the row to it.
        turnId: input.child.latestTurn?.turnId ?? null,
        createdAt: input.createdAt,
      },
    })
    .pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("child access sync notice failed", {
          threadId: input.child.id,
          cause: Cause.pretty(cause),
        }),
      ),
    );
});

const errorMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
};

/** Applies the parent's confirmed access to one following child. */
export const syncChildAccess = Effect.fn("syncChildAccess")(function* (
  deps: ChildAccessSyncDeps,
  input: {
    readonly parent: OrchestrationThread;
    readonly child: OrchestrationThread;
    readonly triggerId: string;
    readonly createdAt: string;
  },
): Effect.fn.Return<ChildAccessSyncResult> {
  const { parent, child } = input;
  if (!isLiveThread(child) || child.accessFollowsParent === false) return "skipped";
  if (isReadOnlyProviderThread(child)) return "skipped";
  if (child.parentThread?.threadId !== parent.id) return "skipped";
  if (isAccessChangeBusy(child)) return "deferred";
  const childState = threadAccessState(child);
  const groups = yield* withSyncServices(deps, currentAccessGroups(childState.provider));
  const commandId = accessSyncCommandId(input.triggerId, child.id);
  const level = ACCESS_LABELS[parent.runtimeMode];
  const refuse = (reason: string) =>
    appendAccessActivity(deps, {
      child,
      commandId,
      kind: "thread.access.sync-failed",
      summary: `Permissions did not follow the parent (${level}): ${reason}`,
      runtimeMode: child.runtimeMode,
      parentRuntimeMode: parent.runtimeMode,
      createdAt: input.createdAt,
    }).pipe(Effect.as("refused" as const));
  // A turn or a mode request that began after the busy check refuses the command: wait for
  // the child to be idle again instead of reporting a refusal.
  const refuseUnlessBusy = Effect.fn("refuseUnlessBusy")(function* (cause: Cause.Cause<unknown>) {
    const latest = yield* getOrchestrationThread(deps.engine, child.id);
    if (latest && isAccessChangeBusy(latest)) return "deferred" as const;
    return yield* refuse(errorMessage(cause));
  });
  const next = childAccessSelection(threadAccessState(parent), childState, groups);
  if (!next) return yield* refuse("this provider has no equivalent access level.");
  if (!childAccessDiffers(groups, childState, next)) return "unchanged";
  const normalized = yield* withSyncServices(
    deps,
    next.selection
      ? normalizeProviderModesSetCommand({
          type: "thread.provider-modes.set",
          commandId,
          threadId: child.id,
          selection: next.selection,
          createdAt: input.createdAt,
        })
      : normalizeLegacyModeCommand({
          type: "thread.runtime-mode.set",
          commandId,
          threadId: child.id,
          runtimeMode: next.runtimeMode,
          createdAt: input.createdAt,
        }),
  ).pipe(Effect.exit);
  if (Exit.isFailure(normalized)) return yield* refuseUnlessBusy(normalized.cause);
  const command = normalized.value as OrchestrationCommand;
  const dispatched = yield* deps.engine.dispatch(command).pipe(Effect.exit);
  if (Exit.isFailure(dispatched)) return yield* refuseUnlessBusy(dispatched.cause);
  const pending = command.type === "thread.provider-modes.set" && !!command.pendingSelection;
  yield* appendAccessActivity(deps, {
    child,
    commandId,
    kind: "thread.access.synced",
    summary: pending
      ? `Permissions are changing to ${ACCESS_LABELS[next.runtimeMode]} to match the parent`
      : `Permissions changed to ${ACCESS_LABELS[next.runtimeMode]} to match the parent`,
    runtimeMode: next.runtimeMode,
    parentRuntimeMode: parent.runtimeMode,
    createdAt: input.createdAt,
  });
  return "dispatched";
});
