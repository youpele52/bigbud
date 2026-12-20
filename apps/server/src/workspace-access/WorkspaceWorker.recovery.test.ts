import { Effect } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import {
  unrelatedId as threadId,
  withDormantThreads,
} from "../orchestration-tools/ThreadOrchestrationTools.restart.fixture.ts";
import {
  OrchestrationEngineService,
  ensureOrchestrationProjectState,
  getOrchestrationThread,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import { CodexDestinationRuntime } from "../provider/Layers/Codex/Adapter.destination.ts";
import { db, destination, endpoint, fixture, input } from "./WorkspaceWorker.test.helpers.ts";

const request = input("create a thread to inspect main.ts in Target");
afterEach(() => vi.restoreAllMocks());

it("reclaims a pre-start claim but not an uncertain native dispatch", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { sql, prepare, start, setup } = yield* fixture;
      yield* sql`CREATE TRIGGER crash BEFORE UPDATE OF started_at ON thread_assignment_slots BEGIN SELECT RAISE(ABORT,'before spawn'); END`;
      yield* prepare();
      const [claimed] = yield* sql`SELECT * FROM thread_assignment_slots`;
      expect(claimed).toMatchObject({
        claimed_at: expect.any(String),
        started_at: null,
        report_ready_at: null,
        delivered_at: null,
      });
      expect(start).not.toHaveBeenCalled();
      yield* sql`DROP TRIGGER crash`;
      start.mockRejectedValueOnce(new Error("lost native acknowledgement"));
      const restarted = yield* setup;
      const run = restarted
        .prepare(input())
        .pipe(Effect.provideService(CodexDestinationRuntime, { threadId, endpoint }));
      yield* run;
      expect((yield* run)?.notice).toContain("already dispatched");
      const [uncertain] = yield* sql`SELECT * FROM thread_assignment_slots`;
      expect(uncertain).toMatchObject({
        assignment_id: claimed!.assignment_id,
        started_at: expect.any(String),
        report_ready_at: null,
        delivered_at: null,
      });
      expect(start).toHaveBeenCalledOnce();
    }).pipe(Effect.provide(db)),
  );
});

it.each([0, 1, 2, 3])(
  "recovers after %i committed delivery commands without repeating a worker, report or link",
  async (window) => {
    await withDormantThreads({ provider: "codex", foreign: true }, async ({ engine }) => {
      const calls: string[] = [];
      let interrupted = false;
      const wrapped: OrchestrationEngineShape = {
        ...engine,
        dispatch: (command, options) => {
          if (!interrupted && !window) {
            interrupted = true;
            return Effect.die("crash before thread creation");
          }
          calls.push(
            command.type === "thread.activity.append" ? command.activity.kind : command.type,
          );
          return engine.dispatch(command, options).pipe(
            Effect.tap(() => {
              if (!interrupted && calls.length === window) {
                interrupted = true;
                return Effect.die("lost commit acknowledgement");
              }
              return Effect.void;
            }),
          );
        },
      };
      await Effect.runPromise(
        Effect.gen(function* () {
          const { sql, start, setup, prepare, revalidate } = yield* fixture;
          const failed = yield* Effect.exit(prepare(request));
          expect(failed._tag).toBe("Failure");
          expect(start.mock.calls[0]?.[0].model).toBe("gpt-5-codex");
          const [receipt] = yield* sql`SELECT * FROM thread_assignment_slots`;
          expect(receipt).toMatchObject({
            claimed_at: expect.any(String),
            started_at: expect.any(String),
            report_ready_at: expect.any(String),
            delivered_at: null,
          });
          expect(JSON.stringify(receipt)).not.toMatch(
            /verified report|test-data|create a thread to inspect/u,
          );
          const restarted = yield* setup;
          const run = restarted
            .prepare(request)
            .pipe(Effect.provideService(CodexDestinationRuntime, { threadId, endpoint }));
          revalidate.mockImplementationOnce(() =>
            Effect.succeed({ status: "unavailable", destination }),
          );
          expect((yield* run)?.notice).toContain("No verified");
          expect(calls).toHaveLength(window);
          expect((yield* run)?.notice).toContain("verified report");
          expect((yield* run)?.notice).toContain("verified report");
          expect(start).toHaveBeenCalledOnce();
          expect(calls).toEqual([
            "thread.create",
            "workspace.worker.report",
            "delegation.child-linked",
          ]);
          expect(yield* sql`SELECT * FROM workspace_worker_report_outbox`).toEqual([]);
          expect(yield* sql`SELECT delivered_at FROM thread_assignment_slots`).toEqual([
            { delivered_at: expect.any(String) },
          ]);
          const worker = yield* getOrchestrationThread(
            engine,
            start.mock.calls[0]![0].threadId,
            "history",
          );
          expect(
            worker?.activities.filter((a) => a.kind === "workspace.worker.report"),
          ).toHaveLength(1);
          const parent = yield* getOrchestrationThread(engine, threadId, "history");
          expect(
            parent?.activities.filter((a) => a.kind === "delegation.child-linked"),
          ).toHaveLength(1);
        }).pipe(Effect.provideService(OrchestrationEngineService, wrapped), Effect.provide(db)),
      );
    });
  },
);

it("rejects incompatible target provider before reserving or starting", async () => {
  await withDormantThreads({ provider: "codex", foreign: true }, async ({ engine }) => {
    const incompatible: OrchestrationEngineShape = {
      ...engine,
      ensureProjectState: (id) =>
        ensureOrchestrationProjectState(engine, id).pipe(
          Effect.map(
            (project) =>
              project && {
                ...project,
                defaultModelSelection: { provider: "claudeAgent" as const, model: "other" },
              },
          ),
        ),
    };
    await Effect.runPromise(
      Effect.gen(function* () {
        const { sql, start, prepare } = yield* fixture;
        expect((yield* prepare(request))?.notice).toContain("No verified");
        expect(start).not.toHaveBeenCalled();
        expect(yield* sql`SELECT * FROM thread_assignment_slots`).toEqual([]);
      }).pipe(Effect.provideService(OrchestrationEngineService, incompatible), Effect.provide(db)),
    );
  });
});
