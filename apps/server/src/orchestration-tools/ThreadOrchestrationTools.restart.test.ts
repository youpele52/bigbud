import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import {
  createRuntime,
  engineFor,
} from "../orchestration/Layers/OrchestrationEngine.test.runtime.ts";
import { getThreadStatusViaOrchestration } from "./ThreadOrchestrationTools.ts";
import { listThreadsViaOrchestration } from "./ThreadOrchestrationTools.listThreads.ts";
import { sendThreadMessageViaOrchestration } from "./ThreadOrchestrationTools.sendMessage.ts";
import {
  callerId,
  targetId,
  unrelatedId,
  otherProjectId,
  projectId,
  withDormantThreads,
} from "./ThreadOrchestrationTools.restart.fixture.ts";
import { makeTestCoordination } from "./ThreadCoordinationConfirmation.test.helpers.ts";
import type { ThreadCoordinationDeps } from "./ThreadCoordinationConfirmation.ts";

it.each(["status", "send"] as const)(
  "%s resolves persisted dormant participants after a real engine restart without prior attachment",
  async (operation) => {
    await withDormantThreads({}, async ({ engine, runtime, repository, catalog }) => {
      const args = {
        orchestrationEngine: engine,
        threadDelegationRepository: repository,
        callerThreadId: callerId,
        threadId: targetId,
      };
      expect(
        (
          await runtime.runPromise(
            listThreadsViaOrchestration({
              projectionCatalogQuery: catalog,
              callerThreadId: callerId,
            }),
          )
        ).threads.map((t) => t.threadId),
      ).toContain(targetId);
      expect((await runtime.runPromise(engine.getReadModel())).threads).toEqual([]);
      const before = (await runtime.runPromise(engine.getReadModel())).snapshotSequence;
      if (operation === "status") {
        expect(await runtime.runPromise(getThreadStatusViaOrchestration(args))).toMatchObject({
          threadId: targetId,
          workflowStatus: "idle",
        });
        expect((await runtime.runPromise(engine.getReadModel())).snapshotSequence).toBe(before);
      } else {
        const send = {
          ...args,
          message: "canonical dormant delivery",
          delivery: "queue" as const,
          invocationId: "restart-send",
        };
        const outcome = await runtime.runPromise(sendThreadMessageViaOrchestration(send));
        expect(outcome).toMatchObject({ delivery: "queued" });
        const sequence = (await runtime.runPromise(engine.getReadModel())).snapshotSequence;
        expect(await runtime.runPromise(sendThreadMessageViaOrchestration(send))).toEqual(outcome);
        expect((await runtime.runPromise(engine.getReadModel())).snapshotSequence).toBe(sequence);
        const queued =
          (await runtime.runPromise(engine.getReadModel())).threads.find((t) => t.id === targetId)!
            .queuedPrompts ?? [];
        expect(queued).toHaveLength(1);
        expect(queued[0]).toMatchObject({
          text: send.message,
          originSegments: [
            { kind: "crossThreadAgent", verified: true, sourceThreads: [{ threadId: callerId }] },
          ],
        });
      }
      const model = await runtime.runPromise(engine.getReadModel());
      expect(model.threads.map((t) => t.id).toSorted()).toEqual([callerId, targetId].toSorted());
      expect(model.threads.find((t) => t.id === targetId)).toMatchObject({
        projectId,
        modelSelection: { provider: "codex", model: "gpt-5-codex" },
        session: null,
      });
      expect(model.threads.map((t) => t.id)).not.toContain(unrelatedId);
      expect(model.projects).toEqual([
        expect.objectContaining({
          id: projectId,
          title: "Recovery",
          workspaceRoot: expect.any(String),
        }),
      ]);
    });
  },
);

it.each(["codex", "pi", "ohMyPi"] as const)(
  "canonical sends preserve the dormant target's independent %s model",
  async (provider) => {
    await withDormantThreads({ provider }, async ({ engine, runtime, repository }) => {
      await runtime.runPromise(
        sendThreadMessageViaOrchestration({
          orchestrationEngine: engine,
          threadDelegationRepository: repository,
          callerThreadId: callerId,
          threadId: targetId,
          message: "start on target provider",
          delivery: "auto",
          invocationId: "auto-start",
        }),
      );
      const replay = await runtime.runPromise(engine.readReplay(0));
      expect(replay.events.filter((e) => e.type === "thread.turn-start-requested")).toEqual([
        expect.objectContaining({ payload: expect.objectContaining({ threadId: targetId }) }),
      ]);
      expect(
        (await runtime.runPromise(engine.getReadModel())).threads.find((t) => t.id === targetId)
          ?.modelSelection.provider,
      ).toBe(provider);
      expect(
        replay.events.find((e) => e.type === "thread.turn-start-requested")?.payload,
      ).not.toHaveProperty("modelSelection");
    });
  },
);

it("replays one exact canonical send after a second engine restart without a duplicate inbox event", async () => {
  await withDormantThreads({}, async ({ engine, runtime, repository, dbPath }) => {
    const args = {
      threadDelegationRepository: repository,
      callerThreadId: callerId,
      threadId: targetId,
      message: "durable exact invocation",
      delivery: "queue" as const,
      invocationId: "receipt-across-restart",
    };
    const accepted = await runtime.runPromise(
      sendThreadMessageViaOrchestration({ ...args, orchestrationEngine: engine }),
    );
    const before = (await runtime.runPromise(engine.readReplay(0))).events;
    await runtime.dispose();
    const second = createRuntime(dbPath);
    try {
      const resumed = await engineFor(second);
      // Startup recovery flushes the durable queued prompt on its own; let it settle first so
      // the replayed send is compared against a stable log instead of racing that flush.
      const replay = async () => (await second.runPromise(resumed.readReplay(0))).events;
      await vi.waitFor(async () =>
        expect((await replay()).map((event) => event.type)).toContain(
          "thread.queued-prompts-flushed",
        ),
      );
      const recovered = await replay();
      expect(recovered.slice(0, before.length)).toEqual(before);
      expect(
        await second.runPromise(
          sendThreadMessageViaOrchestration({ ...args, orchestrationEngine: resumed }),
        ),
      ).toEqual(accepted);
      const after = await replay();
      expect(after).toEqual(recovered);
      expect(after.filter((event) => event.type === "thread.prompt-queued")).toHaveLength(1);
    } finally {
      await second.dispose();
    }
  });
});

it("self status resolves the authenticated caller once and warms no other dormant participant", async () => {
  await withDormantThreads({}, async ({ engine, runtime, repository }) => {
    const ensure = vi.spyOn(engine, "ensureThreadState");
    expect(
      await runtime.runPromise(
        getThreadStatusViaOrchestration({
          orchestrationEngine: engine,
          threadDelegationRepository: repository,
          callerThreadId: callerId,
          threadId: callerId,
        }),
      ),
    ).toMatchObject({ threadId: callerId });
    expect(ensure.mock.calls).toEqual([[callerId, "operational"]]);
    expect((await runtime.runPromise(engine.getReadModel())).threads.map((t) => t.id)).toEqual([
      callerId,
    ]);
    expect(
      (await runtime.runPromise(engine.readReplay(0))).events.every(
        (e) => e.type === "thread.created" || e.type === "project.created",
      ),
    ).toBe(true);
  });
});

it.each([false, true])(
  "post-restart direct-child cross-project access, delegated=%s",
  async (delegated) => {
    await withDormantThreads(
      { foreign: true, delegated },
      async ({ engine, runtime, repository }) => {
        const args = {
          orchestrationEngine: engine,
          threadDelegationRepository: repository,
          callerThreadId: callerId,
          threadId: targetId,
        };
        if (delegated) {
          expect(await runtime.runPromise(getThreadStatusViaOrchestration(args))).toMatchObject({
            threadId: targetId,
          });
          expect(
            await runtime.runPromise(
              sendThreadMessageViaOrchestration({
                ...args,
                message: "child",
                delivery: "queue",
                invocationId: "child-call",
              }),
            ),
          ).toMatchObject({ delivery: "queued" });
        } else {
          // Reads are open across projects; writes need a grant, which a restart loses.
          expect(await runtime.runPromise(getThreadStatusViaOrchestration(args))).toMatchObject({
            threadId: targetId,
          });
          const send = (coordination: ThreadCoordinationDeps, invocationId = "foreign-call") =>
            runtime.runPromise(
              sendThreadMessageViaOrchestration({
                ...args,
                coordination,
                message: "foreign",
                delivery: "queue",
                invocationId,
              }),
            );
          const lost = makeTestCoordination();
          expect(await send(lost.coordination)).toMatchObject({ status: "confirmation_required" });
          const granted = makeTestCoordination();
          await Effect.runPromise(granted.grants.grant(callerId, otherProjectId));
          const delivered = await send(granted.coordination);
          expect(delivered).toMatchObject({ delivery: "queued" });
          // After the grant is lost again, the committed send replays without confirmation.
          expect(await send(makeTestCoordination().coordination)).toEqual(delivered);
          expect(await send(lost.coordination, "next-call")).toMatchObject({
            status: "confirmation_required",
          });
        }
      },
    );
  },
);

it.each(["deleted", "deleting", "archived", "missing"] as const)(
  "post-restart %s targets retain status/send restrictions",
  async (state) => {
    await withDormantThreads({ [state]: true }, async ({ engine, runtime, repository }) => {
      const args = {
        orchestrationEngine: engine,
        threadDelegationRepository: repository,
        callerThreadId: callerId,
        threadId: state === "missing" ? ThreadId.make("missing") : targetId,
      };
      if (state === "archived")
        expect(await runtime.runPromise(getThreadStatusViaOrchestration(args))).toMatchObject({
          workflowStatus: "archived",
        });
      else
        await expect(runtime.runPromise(getThreadStatusViaOrchestration(args))).rejects.toThrow(
          /not found|being deleted/,
        );
      await expect(
        runtime.runPromise(
          sendThreadMessageViaOrchestration({
            ...args,
            message: "forbidden",
            delivery: "auto",
            invocationId: "denied-call",
          }),
        ),
      ).rejects.toThrow(/not found|not available|being deleted/);
    });
  },
);
