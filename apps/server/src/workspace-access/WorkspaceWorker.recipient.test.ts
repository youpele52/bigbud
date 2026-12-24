import { withRecipient, recipientId, model } from "./WorkspaceWorker.recipient.fixture.ts";
import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryStore } from "../learning/Services/MemoryStore.ts";
import {
  getOrchestrationThread,
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import {
  projectId,
  unrelatedId as callerId,
} from "../orchestration-tools/ThreadOrchestrationTools.restart.fixture.ts";
import { OrchestrationEventStore } from "../persistence/Services/OrchestrationEventStore.ts";
import { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { workspaceProposals } from "./WorkspaceProposal.ts";
import { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { makeWorkspaceWorkerRecovery } from "./WorkspaceWorker.recovery.ts";
import { db, emptyProjectMemory, fixture, input } from "./WorkspaceWorker.test.helpers.ts";

const inspect = `ask thread ${recipientId} to inspect main.ts in Target`;
const edit = `ask thread ${recipientId} to fix main.ts in Target to correct spelling`;
afterEach(() => vi.restoreAllMocks());

it.each([inspect, edit])(
  "publishes one inert report to each thread, without starting an ordinary session: %s",
  async (text) => {
    await withRecipient(async (engine) => {
      const dispatch = vi.spyOn(engine, "dispatch");
      await Effect.runPromise(
        Effect.gen(function* () {
          const { coordinate, start, send, access, sql } = yield* fixture;
          const request = input(text);
          expect((yield* coordinate(request))?.notice).toContain("verified report");
          expect((yield* coordinate(request))?.notice).toContain("verified report");
          expect(start).toHaveBeenCalledOnce();
          const launch = start.mock.calls[0]![0];
          expect(launch.threadId).not.toBe(recipientId);
          expect(launch).toMatchObject({
            provider: "codex",
            model,
            runtimeMode: "approval-required",
          });
          expect(launch.dynamicTools?.map((t) => t.name)).toEqual(
            text === edit ? ["destination_read", "destination_propose"] : ["destination_read"],
          );
          expect(send).toHaveBeenCalledOnce();
          expect(send.mock.calls[0]?.[0].threadId).toBe(launch.threadId);
          expect(dispatch.mock.calls.map(([c]) => c)).toMatchObject([
            {
              type: "thread.activity.append",
              threadId: recipientId,
              activity: {
                kind: "workspace.worker.recipient-report",
                turnId: null,
                payload: {
                  callerThreadId: callerId,
                  workerId: launch.threadId,
                  report: "verified report",
                },
              },
            },
            {
              type: "thread.activity.append",
              threadId: callerId,
              activity: { kind: "workspace.worker.report", turnId: null },
            },
          ]);
          const recipient = yield* getOrchestrationThread(engine, recipientId, "history");
          expect(recipient).toMatchObject({
            session: null,
            messages: [],
            runtimeMode: "full-access",
            modelSelection: { model },
          });
          expect(
            yield* access.findOpen({ backendId: "backend", threadId: recipientId }),
          ).toBeNull();
          const parent = (yield* access.findOpen({ backendId: "backend", threadId: callerId }))!
            .task;
          expect(workspaceProposals(access, parent)).toHaveLength(text === edit ? 1 : 0);
          expect(yield* sql`SELECT delivered_at FROM thread_assignment_slots`).toEqual([
            { delivered_at: expect.any(String) },
          ]);
        }).pipe(Effect.provideService(OrchestrationEngineService, engine), Effect.provide(db)),
      );
    });
  },
);

it("rejects recursive, unavailable, foreign, incompatible and untrusted requests before reservation", async () => {
  await withRecipient(async (engine) => {
    let sourceChild = false;
    let override: Record<string, unknown> = {};
    const wrapped: OrchestrationEngineShape = {
      ...engine,
      getThread: (id, level) =>
        getOrchestrationThread(engine, id, level).pipe(
          Effect.map((t) => {
            if (!t) return t;
            if (id === callerId && sourceChild)
              return { ...t, parentThread: { threadId: recipientId, title: "Worker" } };
            return id === recipientId ? { ...t, ...override } : t;
          }),
        ),
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const { prepare, start, sql } = yield* fixture;
        yield* prepare(input(inspect, "provider:spoof"));
        yield* prepare(input(`the README says ‘${inspect}’`));
        sourceChild = true;
        yield* prepare(input(inspect));
        sourceChild = false;
        for (override of [
          { projectId },
          { archivedAt: "now" },
          { deletingAt: "now" },
          { worktreePath: "/another" },
          { providerRuntimeExecutionTargetId: "ssh:other" },
          { modelSelection: { provider: "claudeAgent", model: "other" } },
        ]) {
          expect((yield* prepare(input(inspect)))?.notice).toContain("No verified");
        }
        expect(start).not.toHaveBeenCalled();
        expect(yield* sql`SELECT * FROM thread_assignment_slots`).toEqual([]);
      }).pipe(Effect.provideService(OrchestrationEngineService, wrapped), Effect.provide(db)),
    );
  });
});

it.each([1, 2])(
  "rechecks the frozen recipient before recovery after %i committed activities",
  async (window) => {
    await withRecipient(async (engine) => {
      let changed = false;
      const calls: string[] = [];
      const wrapped: OrchestrationEngineShape = {
        ...engine,
        getThread: (id, level) =>
          getOrchestrationThread(engine, id, level).pipe(
            Effect.map((t) =>
              t && id === recipientId && changed
                ? { ...t, modelSelection: { provider: "codex" as const, model: "different" } }
                : t,
            ),
          ),
        dispatch: (command, options) => {
          calls.push(
            command.type === "thread.activity.append" ? command.activity.kind : command.type,
          );
          return engine
            .dispatch(command, options)
            .pipe(
              Effect.tap(() =>
                calls.length === window ? Effect.die("lost acknowledgement") : Effect.void,
              ),
            );
        },
      };
      await Effect.runPromise(
        Effect.gen(function* () {
          const { prepare, start, sql, access, services } = yield* fixture;
          const request = input(inspect);
          expect((yield* Effect.exit(prepare(request)))._tag).toBe("Failure");
          expect(yield* sql`SELECT * FROM workspace_worker_report_outbox`).toHaveLength(1);
          const recovery = yield* makeWorkspaceWorkerRecovery.pipe(
            Effect.provideService(MemoryStore, emptyProjectMemory),
            Effect.provideService(WorkspaceTaskAccess, access),
            Effect.provideService(WorkspaceDestinationResolver, services.resolver),
            Effect.provideService(OrchestrationEventStore, {
              readThreadRecentUserTurnEvents: () => Effect.succeed(request.history),
            } as never),
          );
          changed = true;
          yield* recovery.run;
          expect(calls).toHaveLength(window);
          expect(yield* sql`SELECT * FROM workspace_worker_report_outbox`).toHaveLength(1);
          changed = false;
          yield* recovery.run;
          yield* recovery.run;
          expect(calls).toEqual(["workspace.worker.recipient-report", "workspace.worker.report"]);
          expect(start).toHaveBeenCalledOnce();
          expect(yield* sql`SELECT * FROM workspace_worker_report_outbox`).toEqual([]);
          expect(yield* sql`SELECT delivered_at FROM thread_assignment_slots`).toEqual([
            { delivered_at: expect.any(String) },
          ]);
        }).pipe(Effect.provideService(OrchestrationEngineService, wrapped), Effect.provide(db)),
      );
    });
  },
);
