import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as Effect from "effect/Effect";
import { expect, it } from "vitest";
import {
  copyIdentity,
  copyRequest,
  recoverWorkspaceCopies,
  verifiedCopyPair,
} from "./WorkspaceTransfer.copyReplay.ts";
import { initialize, open, setup } from "./WorkspaceTransfer.databaseFixture.ts";
import { makeWorkspaceCopyJournal } from "./WorkspaceTransfer.journal.ts";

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

it("bounds a startup pass and leaves additional receipts for the next pass", () =>
  open(":memory:", async (sql, access) => {
    await Effect.runPromise(initialize(sql));
    for (let n = 1; n <= 65; n++) {
      const id = `transfer-${n}`;
      const pair = verifiedCopyPair({ transferId: id, source: grants[0], destination: grants[1] });
      const caller = {
        backendId: "backend",
        threadId: "thread",
        sessionEpoch: `epoch-${n}`,
        turnId: `turn-${n}`,
      };
      const task = await Effect.runPromise(
        access.admit({
          ...caller,
          kind: "new",
          grants: pair,
          origin: {
            threadId: caller.threadId,
            commandId: `cmd-${n}`,
            messageId: `message-${n}`,
            sourceSequence: n * 2,
            turnSequence: n * 2 + 1,
          },
        }),
      );
      const binding = {
        ...caller,
        taskId: task.taskId,
        revision: task.revision,
        handle: task.handle!,
        nativeThreadId: "native",
        nativeTurnId: `native-${n}`,
      };
      await Effect.runPromise(access.bind(binding));
      const invocation = { ...binding, ...copyIdentity(id, pair[1]) };
      await Effect.runPromise(access.reserve(invocation));
      await Effect.runPromise(access.dispatch(invocation));
      await makeWorkspaceCopyJournal(sql, task).exclusive(id, async (_, save) =>
        save({
          phase: "confirmed",
          ownerVersion: version,
          prefix: { offset: 1, digest: version },
          request: copyRequest(task, id, pair, version, 1),
        }),
      );
    }
    expect(await Effect.runPromise(recoverWorkspaceCopies(sql))).toBe(64);
    expect(await Effect.runPromise(recoverWorkspaceCopies(sql))).toBe(1);
    expect(await Effect.runPromise(recoverWorkspaceCopies(sql))).toBe(0);
  }));

it.each([
  "revoked",
  "completed",
  "suspended",
  "deleted",
  "wrong version",
  "wrong revision",
  "changed pair",
  "corrupt",
  "terminal",
] as const)("recovers only confirmed historical evidence: %s", (mode) =>
  open(":memory:", async (sql, access) => {
    const task = await setup(sql, access, grants);
    const invocation = { ...task, ...copyIdentity(transferId, grants[1]) };
    await Effect.runPromise(access.reserve(invocation));
    await Effect.runPromise(access.dispatch(invocation));
    const request = copyRequest(task, transferId, grants, version, 17);
    await makeWorkspaceCopyJournal(sql, task).exclusive(transferId, async (_, save) => {
      await save({
        phase: "confirmed",
        ownerVersion: mode === "wrong version" ? "b".repeat(64) : version,
        prefix: { offset: 17, digest: version },
        request,
      });
    });
    if (mode === "revoked" || mode === "completed" || mode === "suspended")
      await Effect.runPromise(access.transition(task, mode));
    if (mode === "deleted") await Effect.runPromise(sql`DELETE FROM projection_threads`);
    if (mode === "terminal") await Effect.runPromise(access.settle(invocation, "failed"));
    if (mode === "wrong revision")
      await Effect.runPromise(
        sql`UPDATE workspace_transfers SET checkpoint=json_set(checkpoint,'$.request.revision',2)`,
      );
    if (mode === "changed pair")
      await Effect.runPromise(
        sql`UPDATE workspace_transfers SET checkpoint=json_set(checkpoint,'$.request.destination.path','different')`,
      );
    if (mode === "corrupt")
      await Effect.runPromise(sql`UPDATE workspace_transfers SET checkpoint='bad-json'`);
    const historical = mode === "revoked" || mode === "completed" || mode === "suspended";
    expect(await Effect.runPromise(recoverWorkspaceCopies(sql))).toBe(historical ? 1 : 0);
    expect(await Effect.runPromise(recoverWorkspaceCopies(sql))).toBe(0);
    if (historical) {
      const state = await Effect.runPromise(access.inspect(task));
      expect(state.status).toBe(mode);
      expect(state.revision).toBe(task.revision + 1);
      await expect(Effect.runPromise(access.authorize(task, grants[0]))).rejects.toThrow();
    }
    const [receipt] = await Effect.runPromise(
      sql<{
        status: string;
        result_id: string | null;
      }>`SELECT status,result_id FROM workspace_task_receipts`,
    );
    if (mode === "deleted") expect(receipt).toBeUndefined();
    else
      expect(receipt).toEqual({
        status: historical ? "succeeded" : mode === "terminal" ? "failed" : "dispatched",
        result_id: historical ? version : null,
      });
  }),
);
