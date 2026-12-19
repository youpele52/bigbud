import { Effect, Layer } from "effect";

import { isLocalExecutionTarget } from "../executionTargets.ts";
import {
  WorkspaceFileSystem,
  WorkspaceFileSystemError,
} from "../workspace/Services/WorkspaceFileSystem.ts";
import { WorkspacePaths } from "../workspace/Services/WorkspacePaths.ts";
import { LocalWorkspaceAgent } from "../workspace-runtime/Services/LocalWorkspaceAgent.ts";
import { WorkspaceWatch } from "../workspace-runtime/Services/WorkspaceWatch.ts";
import { makeLocalWorkspaceWatch } from "./localWorkspaceWatch.ts";

export function makeLocalWorkspaceWatchLayer() {
  return Layer.effect(
    WorkspaceWatch,
    Effect.gen(function* () {
      const fileSystem = yield* WorkspaceFileSystem;
      const workspacePaths = yield* WorkspacePaths;
      const local = makeLocalWorkspaceWatch(yield* LocalWorkspaceAgent);
      return {
        watchDirectory: (input: Parameters<typeof local.watchDirectory>[0]) =>
          isLocalExecutionTarget(input.executionTargetId)
            ? Effect.gen(function* () {
                // Root failures were untyped leaks before Effect 4.2's literal error tags; they
                // now reach the client as the watch RPC's declared filesystem error.
                const cwd = yield* workspacePaths.normalizeWorkspaceRoot(input.cwd).pipe(
                  Effect.mapError(
                    (cause) =>
                      new WorkspaceFileSystemError({
                        cwd: input.cwd,
                        operation: "workspaceWatch.normalizeWorkspaceRoot",
                        detail: cause.message,
                        cause,
                      }),
                  ),
                );
                const relativePath = input.relativePath
                  ? (yield* workspacePaths.resolveRelativePathWithinRoot({
                      workspaceRoot: cwd,
                      relativePath: input.relativePath,
                    })).relativePath
                  : "";
                return yield* local.watchDirectory({ ...input, cwd, relativePath });
              })
            : fileSystem.watchDirectory(input),
      };
    }),
  );
}
