import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { isLocalExecutionTarget } from "../../executionTargets.ts";
import { localShellDefaultsEnabled } from "../../constants/terminalShells.ts";
import { resolveTerminalRemoteShellIntent } from "./Manager.shell.intent.ts";
import { preflightDirectShellLaunch } from "./Manager.shell.direct.ts";
import {
  makeResolveTerminalShellProfile,
  terminalShellSelectionForNewProcess,
} from "./Manager.shell.profile.ts";
import type { ResolvedTerminalFolder } from "./Manager.cwd.ts";
import type { SessionApiContext, TerminalManagerShape } from "./Manager.session.types.ts";
import type { TerminalSessionState } from "./Manager.types.ts";

/** Resolve and preflight the launch intent for one effective terminal route. */
export const resolveTerminalOpenShellProfile = Effect.fn("resolveTerminalOpenShellProfile")(
  function* (input: {
    readonly ctx: SessionApiContext;
    readonly request: Parameters<TerminalManagerShape["open"]>[0];
    readonly terminalId: string;
    readonly executionTargetId: string;
    readonly existing: Option.Option<TerminalSessionState>;
    readonly recoverOnly: boolean;
    readonly folder: ResolvedTerminalFolder;
  }) {
    const { ctx, request, terminalId, executionTargetId, existing, recoverOnly, folder } = input;
    const localDefault =
      !request.shellSelection &&
      Option.isNone(existing) &&
      isLocalExecutionTarget(executionTargetId) &&
      localShellDefaultsEnabled()
        ? ctx.getLocalShellDefault?.()
        : undefined;
    const newDefault =
      localDefault?.kind === "profile" && !(yield* ctx.historyExists(request.threadId, terminalId))
        ? localDefault
        : undefined;
    const resolveShellProfile = makeResolveTerminalShellProfile(
      ctx.resolveShellProfile,
      ctx.preflightRemoteShellProfile,
      ctx.directShellOwners,
    );
    const shellProfileLaunch = recoverOnly
      ? null
      : yield* resolveShellProfile({
          threadId: request.threadId,
          terminalId,
          executionTargetId,
          wslIdentity: folder.wslIdentity,
          selection: yield* terminalShellSelectionForNewProcess({
            threadId: request.threadId,
            terminalId,
            executionTargetId,
            selection: request.shellSelection ?? newDefault,
            existing: Option.getOrUndefined(existing),
          }),
        });
    yield* preflightDirectShellLaunch(ctx.directShellOwners, {
      threadId: request.threadId,
      terminalId,
      executionTargetId,
      cwd: folder.cwd,
      wslIdentity: folder.wslIdentity,
      launch: shellProfileLaunch,
    });
    yield* resolveTerminalRemoteShellIntent({
      threadId: request.threadId,
      terminalId,
      executionTargetId,
      cwd: folder.cwd,
      launch: shellProfileLaunch,
      recoverOnly,
    });
    return shellProfileLaunch;
  },
);
