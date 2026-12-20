import { makeThreadAssignmentSlots } from "../orchestration-tools/ThreadAssignmentSlots.ts";
import { Effect, Fiber, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { afterEach, expect, it, vi } from "vitest";
import {
  otherProjectId,
  unrelatedId as threadId,
  withDormantThreads,
} from "../orchestration-tools/ThreadOrchestrationTools.restart.fixture.ts";
import { withDatabase } from "../orchestration/Layers/OrchestrationEngine.test.runtime.ts";
import {
  getOrchestrationThread,
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import { OrchestrationEventStore } from "../persistence/Services/OrchestrationEventStore.ts";
import * as NodeSqliteClient from "../persistence/NodeSqliteClient.ts";
import transfers from "../persistence/Migrations/202_WorkspaceTransfers.ts";
import { ProviderSessionDirectory } from "../provider/Services/ProviderSessionDirectory.ts";
import { LocalWorkspaceAgent } from "../workspace-runtime/Services/LocalWorkspaceAgent.ts";
import { ServerSettingsService } from "../ws/serverSettings.ts";
import { WorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import { WorkspaceIsolationSelection } from "./WorkspaceIsolationSelection.ts";
import { makeWorkspaceTaskAccess, WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { workspaceRecoveryPasses } from "./WorkspaceRecovery.ts";
import { makeWorkspaceWorkerRecovery } from "./WorkspaceWorker.recovery.ts";
import { MemoryStore } from "../learning/Services/MemoryStore.ts";
import {
  destination,
  endpoint,
  fixture,
  input,
  emptyProjectMemory,
} from "./WorkspaceWorker.test.helpers.ts";

afterEach(() => vi.restoreAllMocks());

// The projection/engine fixture is independent of the worker journal. Close and reopen the
// journal between crash and startup, with a different process generation and owner nonce.
it.each([
  "reserved",
  "uncertain",
  "report-ready",
  "thread",
  "report",
  "link",
  "revoked",
  "before-parent",
  "parent-committed",
  "finished",
  "first-of-two",
])("reconciles %s via startup without replaying the parent turn", async (window) => {
  const disposable = ["before-parent", "parent-committed", "finished", "first-of-two"].includes(
    window,
  );
  const request = input(
    disposable
      ? window === "first-of-two"
        ? "ask two workers to inspect main.ts in Target"
        : "ask a worker to inspect main.ts in Target"
      : "create a thread to inspect main.ts in Target and explain it",
  );
  await withDormantThreads({ provider: "codex", foreign: true }, async ({ engine }) =>
    withDatabase("worker-restart-", async (filename) => {
      const db = () => NodeSqliteClient.layer({ filename });
      const calls: string[] = [];
      const live: OrchestrationEngineShape = {
        ...engine,
        getThread: (id, level) =>
          getOrchestrationThread(engine, id, level).pipe(
            Effect.map((t) =>
              t && id === threadId ? { ...t, runtimeMode: "approval-required" as const } : t,
            ),
          ),
        dispatch: (command, options) => {
          calls.push(
            command.type === "thread.activity.append" ? command.activity.kind : command.type,
          );
          return engine.dispatch(command, options);
        },
      };
      const crash: OrchestrationEngineShape = {
        ...live,
        dispatch: (command, options) => {
          if (window === "report-ready" || window === "revoked" || window === "before-parent")
            return Effect.die("before create");
          return live
            .dispatch(command, options)
            .pipe(
              Effect.tap(() =>
                window === "parent-committed" ||
                ["thread", "report", "link"][calls.length - 1] === window
                  ? Effect.die("lost acknowledgement")
                  : Effect.void,
              ),
            );
        },
      };
      const { start, agent, stop, send } = await Effect.runPromise(
        Effect.gen(function* () {
          const { sql, prepare, start, stop, send, services, access } = yield* fixture;
          yield* transfers;
          if (window === "reserved")
            yield* sql`CREATE TRIGGER pause BEFORE UPDATE OF started_at ON thread_assignment_slots BEGIN SELECT RAISE(ABORT,'pause'); END`;
          if (window === "uncertain") start.mockRejectedValueOnce(new Error("unknown start"));
          if (window === "first-of-two") {
            const second = Promise.withResolvers<void>();
            send
              .mockImplementationOnce(send.getMockImplementation()!)
              .mockImplementationOnce(async (options) => {
                second.resolve();
                await new Promise<void>((resolve) =>
                  options.destinationAdmission!.signal.addEventListener("abort", () => resolve(), {
                    once: true,
                  }),
                );
                throw new Error("Parent stopped before sending its notice");
              });
            const preparing = yield* Effect.forkChild(prepare(request));
            yield* Effect.promise(() => second.promise);
            yield* Fiber.interrupt(preparing);
          } else {
            // Discard the returned notice: the parent has not sent any turn.
            yield* Effect.exit(prepare(request));
          }
          if (disposable) {
            const [first] =
              yield* sql`SELECT delivered_at,report_ready_at FROM thread_assignment_slots WHERE ordinal=0`;
            expect(first).toMatchObject({
              report_ready_at: expect.any(String),
              delivered_at:
                window === "finished" || window === "first-of-two" ? expect.any(String) : null,
            });
            expect(yield* sql`SELECT * FROM workspace_worker_report_outbox`).toHaveLength(
              first!.delivered_at ? 0 : 1,
            );
          }
          if (window === "reserved") yield* sql`DROP TRIGGER pause`;
          if (window === "revoked") {
            const task = yield* access.findOpen({ backendId: "backend", threadId });
            yield* access.revoke(task!.task);
          }
          yield* sql`UPDATE projection_threads SET pending_turn_start_json=NULL`;
          return { start, stop, send, agent: services.agent };
        }).pipe(Effect.provideService(OrchestrationEngineService, crash), Effect.provide(db())),
      );
      expect(start).toHaveBeenCalledTimes(
        window === "reserved" ? 0 : window === "first-of-two" ? 2 : 1,
      );
      const fresh = {
        ...destination,
        id: "new-id",
        projectId: otherProjectId,
        suffix: ["main.ts"],
        owner: { ...destination.owner, bindingRevision: 42 },
        revision: 42,
      };
      let changed = true;
      const resolver = {
        localOwner: fresh.owner,
        resolveProjectAlias: () =>
          Effect.succeed({
            request: { projectId: otherProjectId },
            destination: { ...fresh, scope: "subtree", suffix: [] },
          }),
        resolve: () =>
          Effect.succeed({
            status: "resolved",
            destination: changed ? { ...fresh, leafIdentity: "other" } : fresh,
          }),
        revalidate: () => Effect.succeed({ status: "resolved", destination: fresh }),
      };
      const events = { readThreadRecentUserTurnEvents: () => Effect.succeed(request.history) };
      const directory = {
        getBinding: () =>
          Effect.succeed(
            Option.some({
              threadId,
              provider: "codex",
              runtimeMode: "approval-required",
              resumeCursor: { isolatedCodex: true },
            }),
          ),
      };
      await Effect.runPromise(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const recovery = yield* makeWorkspaceWorkerRecovery.pipe(
            Effect.provideService(MemoryStore, emptyProjectMemory),
            Effect.provideService(WorkspaceTaskAccess, makeWorkspaceTaskAccess(sql)),
            Effect.provideService(OrchestrationEngineService, live),
            Effect.provideService(OrchestrationEventStore, events as never),
            Effect.provideService(WorkspaceDestinationResolver, resolver as never),
            Effect.provideService(WorkspaceIsolationSelection, { endpoint } as never),
            Effect.provideService(ProviderSessionDirectory, directory as never),
            Effect.provideService(ServerSettingsService, {
              getSettings: Effect.succeed({
                providers: { codex: { binaryPath: "/fixture/codex" } },
              }),
            } as never),
            Effect.provideService(LocalWorkspaceAgent, agent),
          );
          const before = calls.length;
          yield* recovery.run;
          expect(calls).toHaveLength(before);
          changed = false;
          const completed = Promise.withResolvers<void>();
          const passes = workspaceRecoveryPasses(sql, {
            run: recovery.run.pipe(Effect.ensuring(Effect.sync(() => completed.resolve()))),
          });
          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* passes.start;
              yield* Effect.promise(() => completed.promise);
            }),
          );
          yield* recovery.run;
          expect(start).toHaveBeenCalledTimes(window === "first-of-two" ? 2 : 1);
          if (window === "reserved")
            expect(send.mock.calls[0]?.[0].input).toContain("and explain it");
          if (disposable) {
            expect(calls).toEqual(["workspace.worker.report"]);
            const parent = yield* getOrchestrationThread(engine, threadId, "history");
            expect(
              parent?.activities.filter((a) => a.kind === "workspace.worker.report"),
            ).toMatchObject([{ payload: { report: "verified report" } }]);
            expect(
              yield* sql`SELECT ordinal FROM thread_assignment_slots WHERE delivered_at IS NOT NULL`,
            ).toEqual([{ ordinal: 0 }]);
            expect(yield* sql`SELECT * FROM workspace_worker_report_outbox`).toEqual([]);
            return;
          }
          expect(yield* sql`SELECT * FROM thread_assignment_cancellations`).toEqual([]);
          if (window === "uncertain" || window === "revoked") {
            expect(calls).toEqual([]);
            expect(yield* sql`SELECT delivered_at FROM thread_assignment_slots`).toEqual([
              { delivered_at: null },
            ]);
            return;
          }
          expect(calls).toEqual([
            "thread.create",
            "workspace.worker.report",
            "delegation.child-linked",
          ]);
          expect(yield* sql`SELECT delivered_at FROM thread_assignment_slots`).toEqual([
            { delivered_at: expect.any(String) },
          ]);
          expect(yield* sql`SELECT * FROM workspace_worker_report_outbox`).toEqual([]);
          const stops = stop.mock.calls.length;
          yield* sql`UPDATE workspace_tasks SET revision=revision+1,status='revoked'`;
          yield* recovery.run;
          expect(yield* sql`SELECT * FROM thread_assignment_cancellations`).toEqual([]);
          expect(stop).toHaveBeenCalledTimes(stops);
        }).pipe(Effect.provide(db())),
      );
    }),
  );
});

it("limits each cancellation batch and acknowledges each assignment once", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { sql } = yield* fixture;
      const slots = yield* makeThreadAssignmentSlots;
      yield* sql`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<101)
      INSERT INTO thread_assignment_cancellations SELECT 'assignment:'||i, 'backend', 'worker:'||i FROM n`;
      const calls = new Set<string>();
      const drain = slots.drainCancellations("backend", ({ assignmentId }) =>
        Effect.sync(() => {
          expect(calls.has(assignmentId)).toBe(false);
          calls.add(assignmentId);
        }),
      );
      expect(yield* drain).toBe(100);
      expect(yield* drain).toBe(1);
      expect(yield* drain).toBe(0);
      expect(calls.size).toBe(101);
    }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
  );
});
