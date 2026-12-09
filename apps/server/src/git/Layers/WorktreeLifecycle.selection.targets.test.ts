import { expect, it, vi } from "vitest";
import { worktreeFixture } from "./WorktreeLifecycle.test.helpers.ts";
import { makeWorktreeSelection } from "./WorktreeLifecycle.selection.ts";

it("rejects live worktree selection without changing chat or provider cwd", async () => {
  const h = await worktreeFixture();
  try {
    const threadId = await h.addThread("live-selection");
    const runtimeCwd = JSON.stringify({ cwd: h.worktree });
    await h.runtime.runPromise(h.sql`INSERT INTO provider_session_runtime(
      thread_id,provider_name,adapter_key,status,last_seen_at,runtime_payload_json
    ) VALUES (${threadId},'codex','codex','running','fixture',${runtimeCwd})`);
    const entries = (await h.runtime.runPromise(h.service.inventory({ cwd: h.repo }))).entries;
    const main = entries.find((entry) => entry.main)!;
    await expect(
      h.runtime.runPromise(
        h.service.select({
          cwd: h.repo,
          path: h.repo,
          threadId,
          commandId: crypto.randomUUID(),
          expectedPath: h.worktree,
          expectedIdentity: main.identity!,
        }),
      ),
    ).rejects.toThrow("Stop the active session");
    const [thread] = await h.runtime.runPromise(
      h.sql<{ readonly path: string | null }>`SELECT worktree_path AS path
        FROM projection_threads WHERE thread_id = ${threadId}`,
    );
    const [session] = await h.runtime.runPromise(
      h.sql<{ readonly payload: string }>`SELECT runtime_payload_json AS payload
        FROM provider_session_runtime WHERE thread_id = ${threadId}`,
    );
    expect(thread?.path).toBe(h.worktree);
    expect(JSON.parse(session!.payload)).toEqual({ cwd: h.worktree });
  } finally {
    await h.dispose();
  }
});

it("rejects unsupported remote selection before inventory or host path resolution", async () => {
  const h = await worktreeFixture();
  try {
    const threadId = await h.addThread("saved");
    const execute = vi.fn(h.core.execute);
    const select = makeWorktreeSelection({
      sql: h.sql,
      git: { ...h.core, execute },
      engine: h.engine,
    });
    for (const executionTargetId of ["ssh:fixture", "wsl:Ubuntu", "remote-agent:fixture"]) {
      await expect(
        h.runtime.runPromise(
          select({
            cwd: h.repo,
            path: h.worktree,
            threadId,
            commandId: crypto.randomUUID(),
            expectedPath: h.worktree,
            expectedIdentity: "not-used",
            executionTargetId,
          }),
        ),
      ).rejects.toThrow("No host filesystem lookup or local fallback");
    }
    expect(execute).not.toHaveBeenCalled();
    const [thread] = await h.runtime.runPromise(
      h.sql<{
        readonly path: string;
      }>`SELECT worktree_path AS path FROM projection_threads WHERE thread_id = ${threadId}`,
    );
    expect(thread?.path).toBe(h.worktree);
  } finally {
    await h.dispose();
  }
});
