/**
 * Files of the baseline verification workspaces: `<candidateId>.sqlite` and its SQLite side files.
 *
 * @module ProjectionPipeline.baseline.workspace.files
 */
import { Effect, Exit, FileSystem, Path } from "effect";

export const cleanupWorkspaceArtifacts = (input: {
  readonly fs: FileSystem.FileSystem;
  readonly workspacePath: string;
  readonly workspaceId: string;
}) =>
  Effect.forEach(
    [
      ["database", input.workspacePath],
      ["wal", `${input.workspacePath}-wal`],
      ["shm", `${input.workspacePath}-shm`],
      ["journal", `${input.workspacePath}-journal`],
    ] as const,
    ([artifact, artifactPath]) =>
      Effect.exit(input.fs.remove(artifactPath, { force: true })).pipe(
        Effect.flatMap((exit) =>
          Exit.isSuccess(exit)
            ? Effect.void
            : Effect.logWarning("projection baseline workspace cleanup failed", {
                workspaceId: input.workspaceId,
                artifact,
                outcome: "failed",
              }),
        ),
      ),
    { concurrency: 1, discard: true },
  );

const WORKSPACE_FILE = /^(\d+)\.sqlite(?:-wal|-shm|-journal)?$/;

/**
 * Removes workspaces left behind by interrupted runs of other candidates. A workspace can only be
 * resumed by its own candidate, and `backend.lock` allows one backend per state directory. Callers
 * hold the verification permit, so no other workspace is open. Never fails verification.
 */
export const sweepStaleWorkspaces = Effect.fn("sweepStaleBaselineWorkspaces")(function* (input: {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly workspaceDirectory: string;
  readonly candidateId: number;
}) {
  const names = yield* input.fs
    .readDirectory(input.workspaceDirectory)
    .pipe(Effect.orElseSucceed((): Array<string> => []));
  for (const name of names) {
    const candidateId = WORKSPACE_FILE.exec(name)?.[1];
    if (candidateId === undefined || Number(candidateId) === input.candidateId) continue;
    const filePath = input.path.join(input.workspaceDirectory, name);
    // Only regular files: `stat` follows links, so a link is recognised by reading it.
    const isLink = Exit.isSuccess(yield* Effect.exit(input.fs.readLink(filePath)));
    if (isLink) continue;
    const info = yield* Effect.exit(input.fs.stat(filePath));
    if (Exit.isFailure(info) || info.value.type !== "File") continue;
    const removed = yield* Effect.exit(input.fs.remove(filePath, { force: true }));
    if (Exit.isFailure(removed)) {
      yield* Effect.logWarning("stale projection baseline workspace was not removed", {
        workspaceId: candidateId,
        outcome: "failed",
      });
    }
  }
});
