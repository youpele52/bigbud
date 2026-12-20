import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import { createThreadViaOrchestration } from "../orchestration-tools/ThreadOrchestrationTools.createThread.ts";
import {
  callerThreadId,
  makeSystem,
  sourceMessageId,
  targetProjectId,
} from "../orchestration-tools/ThreadOrchestrationTools.createThread.test.helpers.ts";
import {
  isWorkspaceFallbackAuthority,
  mintWorkspaceFallbackAuthority,
} from "./WorkspaceFallback.authority.ts";

const create = (system: ReturnType<typeof makeSystem>, serverAuthority?: unknown) =>
  Effect.runPromise(
    createThreadViaOrchestration({
      orchestrationEngine: system.engine,
      threadDelegationRepository: system.repository,
      projectionThreadWatchRepository: system.projectionThreadWatchRepository,
      callerThreadId,
      sourceMessageId,
      invocationId: "fallback-authority",
      title: "Child",
      task: "Fix the editor",
      projectId: targetProjectId,
      watchForCompletion: true,
      ...(serverAuthority ? { serverAuthority: serverAuthority as never } : {}),
    }),
  );

describe("workspace fallback authority", () => {
  it("is valid only for the thread and project it was minted for", () => {
    const authority = mintWorkspaceFallbackAuthority("event-1", "thread-a", "project-a");
    expect(isWorkspaceFallbackAuthority(authority, "thread-a", "project-a")).toBe(true);
    expect(isWorkspaceFallbackAuthority(authority, "thread-a", "project-b")).toBe(false);
    expect(isWorkspaceFallbackAuthority(authority, "thread-b", "project-a")).toBe(false);
  });

  it("cannot be forged from decoded data", () => {
    const forged = JSON.parse(
      JSON.stringify({ origin: "event-1", projectId: "project-a" }),
    ) as unknown;
    expect(isWorkspaceFallbackAuthority(forged, "thread-a", "project-a")).toBe(false);
    expect(
      isWorkspaceFallbackAuthority(
        { ...mintWorkspaceFallbackAuthority("e", "thread-a", "project-a") },
        "thread-a",
        "project-a",
      ),
    ).toBe(false);
  });

  it("keeps create_thread's cross-project confirmation without it", async () => {
    const system = makeSystem();
    await expect(create(system)).resolves.toMatchObject({ status: "confirmation_required" });
    await expect(
      create(system, mintWorkspaceFallbackAuthority("event-1", callerThreadId, "another-project")),
    ).resolves.toMatchObject({ status: "confirmation_required" });
    await expect(
      create(system, mintWorkspaceFallbackAuthority("event-1", "other-thread", targetProjectId)),
    ).resolves.toMatchObject({ status: "confirmation_required" });
    expect(system.dispatch).not.toHaveBeenCalled();
  });

  it("lets the server-decided fallback create in its own project", async () => {
    const system = makeSystem();
    await expect(
      create(system, mintWorkspaceFallbackAuthority("event-1", callerThreadId, targetProjectId)),
    ).resolves.toMatchObject({ accepted: true, replayed: false });
  });
});
