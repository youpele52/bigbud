import { Effect } from "effect";
import { isLocalExecutionTarget } from "../../executionTargets.ts";
import type { PtyProcess } from "../Services/PTY";
import { TerminalHookControlError } from "../agentHooks/terminalHookControl.protocol.ts";
import type { ProcessLifecycleContext } from "./Manager.process-lifecycle.ts";
import type { TerminalSessionState } from "./Manager.types.ts";
import { attachRemoteAgentStatus } from "./Manager.agentHooks.remote.ts";

export function attachTerminalHookBinding(
  ctx: ProcessLifecycleContext,
  session: TerminalSessionState,
  process: PtyProcess,
  runtimeEpoch: number,
): Effect.Effect<void> {
  return Effect.gen(function* () {
    if (!isLocalExecutionTarget(session.executionTargetId)) {
      attachRemoteAgentStatus(ctx, session, process, runtimeEpoch);
      return;
    }
    if (!ctx.terminalHookLifecycle) return;
    const runtimeGeneration = session.runtimeGeneration;
    const isCurrent = () =>
      session.runtimeGeneration === runtimeGeneration &&
      session.runtimeEpoch === runtimeEpoch &&
      session.process === process &&
      session.status === "running" &&
      !session.stopPending;
    yield* Effect.tryPromise({
      try: () =>
        ctx.terminalHookLifecycle!.attach({
          runtimeGeneration,
          threadId: session.threadId,
          terminalId: session.terminalId,
          isCurrent,
        }),
      catch: (cause) => new TerminalHookControlError(String(cause)),
    }).pipe(
      Effect.flatMap((close) =>
        isCurrent()
          ? Effect.sync(() => {
              const previousClose = session.terminalHookClose;
              session.terminalHookClose = async () => {
                await Promise.all([previousClose?.(), close()]);
              };
            })
          : Effect.promise(close).pipe(Effect.ignoreCause({ log: true })),
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("terminal hook companion registration unavailable", {
          threadId: session.threadId,
          terminalId: session.terminalId,
          cause,
        }),
      ),
    );
  });
}

export function closeTerminalHookBinding(session: TerminalSessionState): Effect.Effect<void> {
  return Effect.suspend(() => {
    const close = session.terminalHookClose;
    session.terminalHookClose = undefined;
    return close ? Effect.promise(close).pipe(Effect.ignoreCause({ log: true })) : Effect.void;
  });
}
