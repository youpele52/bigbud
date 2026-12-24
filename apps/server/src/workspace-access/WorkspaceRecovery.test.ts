import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import {
  copyIdentity,
  copyRequest,
  verifiedCopyPair,
} from "../transfer/WorkspaceTransfer.copyReplay.ts";
import { open, setup } from "../transfer/WorkspaceTransfer.databaseFixture.ts";
import { makeWorkspaceCopyJournal } from "../transfer/WorkspaceTransfer.journal.ts";
import { workspaceRecoveryPasses } from "./WorkspaceRecovery.ts";
import { makeWorkspaceAccessView } from "./WorkspaceAccessView.ts";
import { reportWorkspaceCopyProgress, workspaceCopyProgress } from "./WorkspaceProgress.ts";

const transferId = "copy";
const version = "a".repeat(64);
const file = (name: string, leafIdentity: string | null) => ({
  destination: WorkspaceDestination.make({
    id: WorkspaceDestination.fields.id.make(name),
    revision: 1,
    scope: "file",
    canonicalRoot: "/files",
    rootIdentity: "directory",
    suffix: [name],
    leafIdentity,
    owner: {
      backendId: "backend",
      executionTargetId: "local",
      hostIdentity: "host",
      accountIdentity: "account",
      platform: "linux",
      bindingRevision: 1,
    },
  }),
});
const grants = verifiedCopyPair({
  transferId,
  source: file("from", "leaf"),
  destination: file("to", null),
});

it.each(["confirmed", "publishing"] as const)(
  "production startup recovers %s after reopening SQLite without preparing a prompt",
  async (phase) => {
    const dir = await mkdtemp(join(tmpdir(), "workspace-recovery-"));
    const db = join(dir, "state.sqlite");
    try {
      await open(db, async (sql, access) => {
        const binding = await setup(sql, access, grants);
        const invocation = { ...binding, ...copyIdentity(transferId, grants[1]) };
        await Effect.runPromise(access.reserve(invocation));
        await Effect.runPromise(access.dispatch(invocation));
        const request = copyRequest(binding, transferId, grants, version, 17);
        await makeWorkspaceCopyJournal(sql, binding).exclusive(transferId, async (_, save) => {
          const base = { request, prefix: { offset: 17, digest: version } };
          await save(
            phase === "confirmed" ? { ...base, phase, ownerVersion: version } : { ...base, phase },
          );
        });
      });
      for (let n = 0; n < 2; n++)
        await open(db, async (sql) => {
          const recovery = workspaceRecoveryPasses(sql, { run: Effect.void });
          await Effect.runPromise(Effect.scoped(recovery.start));
          const [receipt] = await Effect.runPromise(
            sql`SELECT status,result_id FROM workspace_task_receipts`,
          );
          expect(receipt).toEqual(
            phase === "confirmed"
              ? { status: "succeeded", result_id: version }
              : { status: "dispatched", result_id: null },
          );
          expect(
            await Effect.runPromise(sql`SELECT task_id FROM workspace_task_turns`),
          ).toHaveLength(1);
        });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

it("exposes only monotonic progress on the active copy and clears it on revoke", () =>
  open(":memory:", async (sql, access) => {
    const binding = await setup(sql, access, grants);
    const invocation = { ...binding, ...copyIdentity(transferId, grants[1]) };
    await Effect.runPromise(access.reserve(invocation));
    const signal = await Effect.runPromise(access.dispatch(invocation));
    const id = invocation.invocationId;
    reportWorkspaceCopyProgress(access, binding, id, 10, 20);
    reportWorkspaceCopyProgress(access, binding, id, 1, 20);
    reportWorkspaceCopyProgress(access, binding, id, 11, 30);
    const threadId = ThreadId.make(binding.threadId);
    const view = makeWorkspaceAccessView(sql, access, Effect.succeed({ ...binding, threadId }));
    expect((await Effect.runPromise(view.get({ threadId }))).activities[0]?.progress).toEqual({
      bytes: 10,
      total: 20,
    });
    const after = await Effect.runPromise(view.revoke({ ...binding, threadId }));
    expect(signal.aborted).toBe(true);
    expect(after.activities[0]?.progress).toBeUndefined();
    expect(workspaceCopyProgress(access, binding, id)).toBeUndefined();
  }));
