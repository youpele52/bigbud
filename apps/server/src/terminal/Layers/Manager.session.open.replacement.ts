import { isHelperOwner } from "../../terminal-host/terminalHelper.identity.ts";
import { createHash } from "node:crypto";

import type { TerminalCwdError, TerminalRuntimeLeaseError } from "@bigbud/contracts";
import {
  TerminalExecutionTargetError,
  type TerminalSessionSnapshot,
} from "@bigbud/contracts/workspace/terminal.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { RemoteAgentOwner } from "../../remote-agent/remoteAgentOwners.ts";
import { withSshExecutionTransport } from "../../ssh/sshExecutionTarget.ts";
import type { PtyTerminalReplacement } from "../Services/PTY.ts";
import { createTerminalSessionState } from "./Manager.session.state.ts";
import type { SessionApiContext, TerminalManagerShape } from "./Manager.session.types.ts";
import { defaultTerminalDropPathMode, normalizedRuntimeEnv, toSessionKey } from "./Manager.shell";
import type { TerminalSessionState } from "./Manager.types";
import { DEFAULT_OPEN_COLS, DEFAULT_OPEN_ROWS } from "./Manager.types";
import { ownedTerminalOwnerRouteKey } from "./OwnedPtyRuntime.owner.ts";
import { sessionOwnedPtyRuntime } from "./OwnedPtyRuntime.resolve.ts";

/** Stable for one exact old pane/lease, including across simultaneous requests and restarts. */
export function sshTerminalRecoveryReplacementId(
  threadId: string,
  terminalId: string,
  source: RemoteAgentOwner,
): string {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        threadId,
        terminalId,
        source.target,
        source.resourceId,
        source.reservationId ?? "",
        source.epoch,
        source.connectionId,
      ]),
    )
    .digest("hex")
    .slice(0, 32);
  return `terminal-ssh-recovery-${digest}`;
}

const sourceLink = (
  threadId: string,
  terminalId: string,
  source: RemoteAgentOwner,
): PtyTerminalReplacement => ({
  originalThreadId: threadId,
  originalTerminalId: terminalId,
  originalOwnerKey: source.ownerKey,
  originalTarget: source.target,
  originalResourceId: source.resourceId,
  ...(source.reservationId ? { originalReservationId: source.reservationId } : {}),
  originalEpoch: source.epoch,
  originalConnectionId: source.connectionId,
});

export const replaceUnsafeSshTerminalAfterReattach = Effect.fn(
  "replaceUnsafeSshTerminalAfterReattach",
)(function* (input: {
  readonly ctx: SessionApiContext;
  readonly request: Parameters<TerminalManagerShape["open"]>[0];
  readonly session: TerminalSessionState;
  readonly terminalId: string;
  readonly cwd: string;
  readonly worktreePath: string | null | undefined;
  readonly directoryFallback?: TerminalSessionState["directoryFallback"];
  readonly cols: number;
  readonly rows: number;
  readonly expectedRemoteResourceId?: string | undefined;
}): Effect.fn.Return<
  TerminalSessionSnapshot | undefined,
  TerminalExecutionTargetError | TerminalCwdError | TerminalRuntimeLeaseError
> {
  if (!input.session.unsafeSshTerminalReattach) return undefined;
  const runtime = sessionOwnedPtyRuntime(input.ctx, input.session.executionTargetId);
  if (!runtime?.localSshClient) return undefined;
  const key = ownedTerminalOwnerRouteKey(input.request.threadId, input.terminalId);
  const read = yield* Effect.exit(Effect.tryPromise(() => runtime.owners().get(key)));
  if (read._tag === "Failure" || !read.value) return undefined;
  const source = read.value;
  if (
    isHelperOwner(source) ||
    source.ownerKey !== key ||
    source.target !== input.session.executionTargetId ||
    source.state === "outcome-unknown" ||
    (input.expectedRemoteResourceId !== undefined &&
      source.resourceId !== input.expectedRemoteResourceId)
  )
    return undefined;
  return yield* openUnsafeSshTerminalReplacement({
    ctx: input.ctx,
    request: input.request,
    originalTerminalId: input.terminalId,
    source,
    cwd: input.cwd,
    worktreePath: input.worktreePath,
    directoryFallback: input.directoryFallback,
    cols: input.cols,
    rows: input.rows,
  });
});

const sameSource = (
  stored: RemoteAgentOwner["replacementFor"],
  requested: PtyTerminalReplacement,
): boolean =>
  stored?.originalThreadId === requested.originalThreadId &&
  stored.originalTerminalId === requested.originalTerminalId &&
  stored.originalOwnerKey === requested.originalOwnerKey &&
  stored.originalTarget === requested.originalTarget &&
  stored.originalResourceId === requested.originalResourceId &&
  stored.originalReservationId === requested.originalReservationId &&
  stored.originalEpoch === requested.originalEpoch &&
  stored.originalConnectionId === requested.originalConnectionId;

/** Opens one distinct login pane; the original owner row and process are never changed. */
export const openUnsafeSshTerminalReplacement = Effect.fn("openUnsafeSshTerminalReplacement")(
  function* (input: {
    readonly ctx: SessionApiContext;
    readonly request: Parameters<TerminalManagerShape["open"]>[0];
    readonly originalTerminalId: string;
    readonly source: RemoteAgentOwner;
    readonly cwd: string;
    readonly worktreePath: string | null | undefined;
    readonly directoryFallback?: TerminalSessionState["directoryFallback"];
    readonly cols: number;
    readonly rows: number;
  }): Effect.fn.Return<
    TerminalSessionSnapshot | undefined,
    TerminalExecutionTargetError | TerminalCwdError | TerminalRuntimeLeaseError
  > {
    const { ctx, request, originalTerminalId, source } = input;
    const originalOwnerKey = ownedTerminalOwnerRouteKey(request.threadId, originalTerminalId);
    if (
      source.ownerKey !== originalOwnerKey ||
      source.state === "outcome-unknown" ||
      source.replacementFor !== undefined
    )
      return undefined;

    const executionTargetId = withSshExecutionTransport(source.target, "direct-ssh");
    if (!executionTargetId) return undefined;
    const replacementId = sshTerminalRecoveryReplacementId(
      request.threadId,
      originalTerminalId,
      source,
    );
    const replacementKey = ownedTerminalOwnerRouteKey(request.threadId, replacementId);
    const runtime = sessionOwnedPtyRuntime(ctx, executionTargetId);
    if (!runtime) return undefined;
    const ownerRead = yield* Effect.exit(
      Effect.tryPromise(() => runtime.owners().get(replacementKey)),
    );
    if (ownerRead._tag === "Failure") return undefined;
    const replacementOwner = ownerRead.value;
    const link = sourceLink(request.threadId, originalTerminalId, source);
    if (
      replacementOwner &&
      (replacementOwner.ownerKey !== replacementKey ||
        replacementOwner.target !== executionTargetId ||
        !sameSource(replacementOwner.replacementFor, link) ||
        replacementOwner.state !== "may-have-been-sent")
    )
      return undefined;

    const existing = yield* ctx.getSession(request.threadId, replacementId);
    if (Option.isSome(existing) && existing.value.process) return ctx.snapshot(existing.value);
    const session = Option.isSome(existing)
      ? existing.value
      : createTerminalSessionState({
          threadId: request.threadId,
          terminalId: replacementId,
          executionTargetId,
          dropPathMode: defaultTerminalDropPathMode(executionTargetId),
          cwd: input.cwd,
          worktreePath: input.worktreePath ?? null,
          history: replacementOwner ? yield* ctx.readHistory(request.threadId, replacementId) : "",
          cols: input.cols || DEFAULT_OPEN_COLS,
          rows: input.rows || DEFAULT_OPEN_ROWS,
          runtimeEnv: normalizedRuntimeEnv(undefined),
        });
    session.executionTargetId = executionTargetId;
    session.terminalReplacement = link;
    session.recoveryReplacement = { originalTerminalId, reason: "unsafe-reattach" };
    session.remoteOwnerRecoveryRequired = replacementOwner !== undefined;
    session.expectedRemoteResourceId = replacementOwner?.resourceId;
    session.directoryFallback = input.directoryFallback;

    if (Option.isNone(existing)) {
      yield* ctx.flushPtyOutput(request.threadId, replacementId);
      yield* ctx.flushPersist(request.threadId, replacementId);
      yield* ctx.modifyManagerState((state) => {
        const sessions = new Map(state.sessions);
        sessions.set(toSessionKey(request.threadId, replacementId), session);
        return [undefined, { ...state, sessions }] as const;
      });
      yield* ctx.evictInactiveSessionsIfNeeded();
    }

    yield* ctx.acquireWorktreeLease({
      threadId: request.threadId,
      terminalId: replacementId,
      executionTargetId,
      cwd: input.cwd,
      worktreePath: input.worktreePath,
    });
    yield* ctx.startSession(
      session,
      {
        threadId: request.threadId,
        terminalId: replacementId,
        executionTargetId,
        shellProfileLaunch: null,
        cwd: input.cwd,
        ...(input.worktreePath !== undefined ? { worktreePath: input.worktreePath } : {}),
        cols: input.cols || DEFAULT_OPEN_COLS,
        rows: input.rows || DEFAULT_OPEN_ROWS,
      },
      "started",
    );
    if (session.pid !== null)
      yield* ctx.markWorktreeLeaseStarted({
        threadId: request.threadId,
        terminalId: replacementId,
        processId: session.pid,
      });
    return ctx.snapshot(session);
  },
);
