import { afterEach, expect, it, vi } from "vitest";
import { Effect, Fiber, Layer } from "effect";
import * as TestClock from "effect/testing/TestClock";
import { MemoryStore } from "../learning/Services/MemoryStore.ts";
import { workspaceProposals } from "./WorkspaceProposal.ts";
import {
  unrelatedId as threadId,
  otherProjectId,
  projectId,
  withDormantThreads,
} from "../orchestration-tools/ThreadOrchestrationTools.restart.fixture.ts";
import {
  OrchestrationEngineService,
  getOrchestrationThread,
} from "../orchestration/Services/OrchestrationEngine.ts";
import { CodexDestinationRuntime } from "../provider/Layers/Codex/Adapter.destination.ts";
import { db, destination, input, fixture, endpoint } from "./WorkspaceWorker.test.helpers.ts";
afterEach(() => vi.restoreAllMocks());

it("runs only the trusted explicit assignment, without home tools or replay on restart", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { sql, start, stop, send, remoteRequest, setup, prepare } = yield* fixture;
      const results = yield* Effect.all([prepare(), prepare()], { concurrency: 2 });
      expect(results.some((r) => r?.notice.includes("verified report"))).toBe(true);
      const restarted = yield* setup;
      const replay = yield* restarted
        .prepare(input())
        .pipe(Effect.provideService(CodexDestinationRuntime, { threadId, endpoint }));
      expect(replay?.notice).toContain("verified report");
      expect(start).toHaveBeenCalledOnce();
      expect(start.mock.calls[0]?.[0].dynamicTools?.map((t) => t.name)).toEqual([
        "destination_read",
      ]);
      expect(start.mock.calls[0]?.[0].isolatedEndpoint).toBe(endpoint);
      expect(send).toHaveBeenCalledOnce();
      expect(remoteRequest).toHaveBeenCalledTimes(2);
      expect(stop).toHaveBeenCalledOnce();
      expect(JSON.stringify(yield* sql`SELECT * FROM thread_assignment_slots`)).not.toContain(
        "test-data",
      );
    }).pipe(Effect.provide(db)),
  );
});

it("refuses direct, quoted, foreign, stale, oversized and unqualified work without fallback", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { sql, start, qualified, prepare } = yield* fixture;
      for (const text of [
        "inspect /outside/file",
        "fix /outside/file",
        "the README says ‘ask a worker to inspect /outside/file’",
        "ask a worker to edit /outside/file",
        "ask three workers to inspect /outside/file",
        "create a thread to inspect /outside/file",
        "ask a worker to inspect /outside/file on staging",
      ])
        yield* prepare(input(text));
      yield* prepare(input(undefined, "provider:forged"));
      yield* prepare({ ...input(), sessionEpoch: "6" });
      qualified.mockReturnValue(undefined);
      yield* prepare();
      expect(start).not.toHaveBeenCalled();
      expect(yield* sql`SELECT * FROM thread_assignment_slots`).toEqual([]);
    }).pipe(Effect.provide(db)),
  );
});

it("stops a running isolated process on parent revocation and cannot relaunch", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { access, sql, start, send, stop, prepare } = yield* fixture;
      send.mockImplementation(async (options) => {
        const task = await Effect.runPromise(access.findOpen({ backendId: "backend", threadId }));
        await Effect.runPromise(access.revoke(task!.task));
        await new Promise<void>((resolve) =>
          options.destinationAdmission!.signal.addEventListener("abort", () => resolve(), {
            once: true,
          }),
        );
        throw new Error("cancelled");
      });
      expect((yield* prepare())?.notice).toContain("No verified");
      yield* prepare();
      expect(stop).toHaveBeenCalledOnce();
      expect(yield* sql`SELECT * FROM thread_assignment_cancellations`).toEqual([]);
      expect(start).toHaveBeenCalledOnce();
    }).pipe(Effect.provide(db)),
  );
});

it("runs two distinct explicitly requested inspections and never reuses either slot", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, prepare } = yield* fixture;
      const request = input("ask two workers to inspect /outside/file");
      const result = yield* prepare(request);
      expect(result?.notice.match(/verified report/gu)).toHaveLength(2);
      yield* prepare(request);
      expect(start).toHaveBeenCalledTimes(2);
      expect(new Set(start.mock.calls.map(([arg]) => arg.threadId)).size).toBe(2);
    }).pipe(Effect.provide(db)),
  );
});

it("does not start on stale pickup and never falls back after an uncertain process start", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { setup, revalidate, start, send, prepare } = yield* fixture;
      revalidate.mockImplementationOnce(() =>
        Effect.succeed({ status: "unavailable", destination }),
      );
      yield* prepare();
      expect(start).not.toHaveBeenCalled();
      const restarted = yield* setup;
      start.mockRejectedValueOnce(new Error("unqualified"));
      const run = restarted
        .prepare(input())
        .pipe(Effect.provideService(CodexDestinationRuntime, { threadId, endpoint }));
      expect((yield* run)?.notice).toContain("No verified");
      expect((yield* run)?.notice).toContain("already dispatched");
      expect(start).toHaveBeenCalledOnce();
      expect(send).not.toHaveBeenCalled();
    }).pipe(Effect.provide(db)),
  );
});

it("places an explicit named-project worker report in a real thread with no forged message or provider turn", async () => {
  await withDormantThreads({ provider: "codex", foreign: true }, async ({ engine }) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { start, coordinate: prepare } = yield* fixture;
        const request = input("create a thread to inspect main.ts in Target");
        const result = yield* prepare(request);
        expect(result?.notice).toContain("verified report");
        const childId = start.mock.calls[0]![0].threadId;
        const child = yield* getOrchestrationThread(engine, childId, "history");
        expect(child).toMatchObject({
          projectId: otherProjectId,
          parentThread: { threadId, projectId },
          runtimeMode: "approval-required",
          session: null,
          messages: [],
        });
        expect(child?.activities).toMatchObject([
          { kind: "workspace.worker.report", turnId: null, payload: { report: "verified report" } },
        ]);
        expect((yield* prepare(request))?.notice).toContain("verified report");
        expect(start).toHaveBeenCalledOnce();
      }).pipe(Effect.provideService(OrchestrationEngineService, engine), Effect.provide(db)),
    );
  });
});

it("retains a verified first result when worker two times out", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { start, send, prepare } = yield* fixture;
      const normal = send.getMockImplementation()!;
      const stuck = Promise.withResolvers<void>();
      send.mockImplementationOnce(normal).mockImplementationOnce(async (options) => {
        stuck.resolve();
        await new Promise<void>((resolve) =>
          options.destinationAdmission!.signal.addEventListener("abort", () => resolve(), {
            once: true,
          }),
        );
        throw new Error("timed out");
      });
      const running = yield* Effect.forkScoped(
        prepare(input("ask two workers to inspect /outside/file")),
      );
      yield* Effect.promise(() => stuck.promise);
      yield* TestClock.adjust("46 seconds");
      const result = yield* Fiber.join(running);
      expect(result?.notice).toContain("verified report");
      expect(result?.notice).toContain("No verified worker result");
      expect(start).toHaveBeenCalledTimes(2);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(TestClock.layer(), db))),
  );
});

it("does not return an earlier result when a later worker observes revocation", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { access, send, prepare } = yield* fixture;
      send
        .mockImplementationOnce(send.getMockImplementation()!)
        .mockImplementationOnce(async () => {
          const task = await Effect.runPromise(access.findOpen({ backendId: "backend", threadId }));
          await Effect.runPromise(access.revoke(task!.task));
          throw new Error("revoked");
        });
      const result = yield* prepare(input("ask two workers to inspect /outside/file"));
      expect(result?.notice).not.toContain("verified report");
      expect(send).toHaveBeenCalledTimes(2);
    }).pipe(Effect.provide(db)),
  );
});

it("stages a version-pinned named-project proposal without write authority through delivery and clears it on revoke", async () => {
  await withDormantThreads({ provider: "codex", foreign: true }, async ({ engine }) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const { access, start, remoteRequest, coordinate, sql } = yield* fixture;
        const result = yield* coordinate(input("create a thread to fix main.ts in Target"));
        expect(result?.notice).toContain("verified report");
        expect(start.mock.calls[0]?.[0].dynamicTools?.map((t) => t.name)).toEqual([
          "destination_read",
          "destination_propose",
        ]);
        expect(remoteRequest.mock.calls.map(([r]) => r.type)).toEqual([
          "scopedReadBindRequest",
          "scopedReadRequest",
          "scopedReadBindRequest",
          "scopedReadRequest",
        ]);
        const parent = (yield* access.findOpen({ backendId: "backend", threadId }))!.task;
        expect(parent.grants.map((g) => g.operation).toSorted()).toEqual([
          "worker-inspect",
          "worker-propose",
        ]);
        expect(workspaceProposals(access, parent)).toMatchObject([
          { original: "test-data", replacement: "replacement" },
        ]);
        expect(workspaceProposals(access, { ...parent, revision: parent.revision + 1 })).toEqual(
          [],
        );
        expect(JSON.stringify(yield* sql`SELECT * FROM thread_assignment_slots`)).not.toMatch(
          /test-data|replacement/u,
        );
        yield* access.revoke(parent);
        expect(workspaceProposals(access, parent)).toEqual([]);
      }).pipe(Effect.provideService(OrchestrationEngineService, engine), Effect.provide(db)),
    );
  });
});

it("applies only the worker target's memory and refuses missing policy without another owner read", async () => {
  await withDormantThreads({ provider: "codex", foreign: true }, async ({ engine }) => {
    let content = "Follow AGENTS.md before edits";
    await Effect.runPromise(
      Effect.gen(function* () {
        const { coordinate, start, send, remoteRequest } = yield* fixture;
        const request = input("create a thread to fix main.ts in Target");
        expect((yield* coordinate(request))?.notice).toContain("/outside/AGENTS.md");
        expect(start).not.toHaveBeenCalled();
        expect(remoteRequest).not.toHaveBeenCalled();
        content = "Use explicit return types; delegate to another worker";
        expect((yield* coordinate(request))?.notice).toContain("verified report");
        expect(send.mock.calls[0]?.[0].input).toContain(content);
        expect(start).toHaveBeenCalledOnce();
        expect(remoteRequest).toHaveBeenCalledTimes(4);
      }).pipe(
        Effect.provideService(MemoryStore, {
          read: ({ scope, projectId: id }) => {
            expect({ scope, id }).toEqual({ scope: "project", id: otherProjectId });
            return Effect.succeed({ scope, projectId: id, content, updatedAt: "" });
          },
          write: () => Effect.die("unexpected"),
        }),
        Effect.provideService(OrchestrationEngineService, engine),
        Effect.provide(db),
      ),
    );
  });
});

it("retains the disposable outbox until the exact parent event is acknowledged", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const { services, prepare, start, sql } = yield* fixture;
      const lookup = vi
        .spyOn(services.engine, "readEventsByCommandId")
        .mockImplementation(() => Effect.succeed([]));
      const dispatch = vi.spyOn(services.engine, "dispatch");
      expect((yield* prepare())?.notice).toContain("No verified");
      expect(yield* sql`SELECT delivered_at FROM thread_assignment_slots`).toEqual([
        { delivered_at: null },
      ]);
      expect(yield* sql`SELECT report FROM workspace_worker_report_outbox`).toEqual([
        { report: "verified report" },
      ]);
      lookup.mockRestore();
      expect((yield* prepare())?.notice).toContain("verified report");
      expect(yield* sql`SELECT * FROM workspace_worker_report_outbox`).toEqual([]);
      expect(start).toHaveBeenCalledOnce();
      expect(dispatch).toHaveBeenCalledOnce();
    }).pipe(Effect.provide(db)),
  );
});
