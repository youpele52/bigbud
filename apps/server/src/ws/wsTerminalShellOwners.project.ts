/**
 * Project-wide view of the direct-shell records that block removing a project. Removing a project
 * deletes each of its threads as a subtree, so a record on any live thread of the project (often a
 * nested side chat, not the thread the failure names) holds the whole removal. Listing and the
 * explicit Forget therefore cover every live thread, reusing the thread-scoped API: a hosted SSH
 * pane the terminal host reports live is closed before its record goes; a legacy record is only
 * forgotten, because nothing can verify or stop its shell.
 *
 * @module wsTerminalShellOwners.project
 */
import * as Effect from "effect/Effect";
import type { ProjectId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  TerminalExecutionTargetError,
  type TerminalError,
} from "@bigbud/contracts/workspace/terminal.ts";
import type {
  TerminalForgetRetainedShellOwnersResult,
  TerminalProjectRetainedShellOwners,
  TerminalProjectShellOwnersInput,
} from "@bigbud/contracts/workspace/terminal.shellOwners.ts";

import type { TerminalManagerShape } from "../terminal/Services/Manager";

export interface ProjectShellOwnerDeps {
  readonly terminalManager: Pick<
    TerminalManagerShape,
    "retainedShellOwners" | "forgetRetainedShellOwners"
  >;
  /** Live (not deleted) thread ids of the project. */
  readonly listProjectThreadIds: (projectId: ProjectId) => Effect.Effect<ReadonlyArray<ThreadId>>;
}

const unavailable = (detail: string) =>
  new TerminalExecutionTargetError({
    threadId: "unknown",
    terminalId: "unknown",
    executionTargetId: "unknown",
    detail,
  });

export function makeProjectShellOwnerApi(deps: ProjectShellOwnerDeps) {
  // Read on each call, like every other terminal handler: building the handlers must not
  // require a terminal manager (contexts for unrelated handlers omit it).
  const manager = (): Partial<ProjectShellOwnerDeps["terminalManager"]> =>
    deps.terminalManager ?? {};

  const inspect = Effect.fn("terminal.projectRetainedShellOwners")(function* (
    input: TerminalProjectShellOwnersInput,
  ): Effect.fn.Return<
    TerminalProjectRetainedShellOwners & { readonly threadIds: ReadonlyArray<ThreadId> },
    TerminalError
  > {
    const empty = { hosts: [], count: 0, legacyCount: 0, threadCount: 0, threadIds: [] };
    const { retainedShellOwners } = manager();
    if (!retainedShellOwners) return empty;
    const hosts = new Set<string>();
    const threadIds: ThreadId[] = [];
    let count = 0;
    let legacyCount = 0;
    for (const threadId of yield* deps.listProjectThreadIds(input.projectId)) {
      const owners = yield* retainedShellOwners({ threadId });
      if (owners.count === 0) continue;
      threadIds.push(threadId);
      count += owners.count;
      legacyCount += owners.legacyCount ?? 0;
      for (const host of owners.hosts) hosts.add(host);
    }
    return { hosts: [...hosts], count, legacyCount, threadCount: threadIds.length, threadIds };
  });

  return {
    projectRetainedShellOwners: (input: TerminalProjectShellOwnersInput) =>
      inspect(input).pipe(Effect.map(({ threadIds: _threadIds, ...owners }) => owners)),
    /**
     * Explicit user recovery for the whole project. Threads are settled one at a time under their
     * own thread lock; the first failure stops the run and is reported, and records already
     * forgotten stay forgotten (the person asked for exactly that).
     */
    forgetProjectRetainedShellOwners: Effect.fn("terminal.forgetProjectRetainedShellOwners")(
      function* (
        input: TerminalProjectShellOwnersInput,
      ): Effect.fn.Return<TerminalForgetRetainedShellOwnersResult, TerminalError> {
        const { forgetRetainedShellOwners } = manager();
        if (!forgetRetainedShellOwners)
          return yield* unavailable("This bigbud server cannot forget remote shell records.");
        const { threadIds } = yield* inspect(input);
        let forgotten = 0;
        for (const threadId of threadIds)
          forgotten += (yield* forgetRetainedShellOwners({ threadId })).forgotten;
        yield* Effect.logWarning("forgot a project's unverifiable direct shell records", {
          projectId: input.projectId,
          threads: threadIds.length,
          forgotten,
        });
        return { forgotten };
      },
    ),
  };
}
