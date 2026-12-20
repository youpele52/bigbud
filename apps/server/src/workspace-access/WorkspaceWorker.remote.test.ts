import { Effect, Option } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import {
  ensureOrchestrationProjectState,
  getOrchestrationThread,
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import {
  otherProjectId,
  unrelatedId as threadId,
  withDormantThreads,
} from "../orchestration-tools/ThreadOrchestrationTools.restart.fixture.ts";
import { OrchestrationEventStore } from "../persistence/Services/OrchestrationEventStore.ts";
import { CodexDestinationRuntime } from "../provider/Layers/Codex/Adapter.destination.ts";
import {
  makeWorkspaceDestinationResolver,
  WorkspaceDestinationResolver,
} from "./WorkspaceDestinationResolver.ts";
import { fixture as remoteFixture, target } from "./WorkspaceRemote.fixture.ts";
import { workspaceProposals } from "./WorkspaceProposal.ts";
import { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { makeWorkspaceWorker } from "./WorkspaceWorker.ts";
import { makeWorkspaceWorkerRecovery } from "./WorkspaceWorker.recovery.ts";
import { db, destination, endpoint, fixture, input } from "./WorkspaceWorker.test.helpers.ts";

const root = "/srv/remote-only-project";
const inspect = "create a thread in Target on fixture to inspect src/index.ts and explain it";
const propose = "create a thread in Target on fixture to fix src/index.ts to correct spelling";
afterEach(() => vi.restoreAllMocks());

// Real authenticated owner/channel and catalog resolution with in-memory transports.
// Neither the shared supervisor nor the desktop may service a file operation.
function remoteProject(engine: OrchestrationEngineShape) {
  const remote = remoteFixture();
  const state = { rootId: "root-one", remoteRuntime: false, alias: true };
  const forbidden = vi.fn(async (): Promise<never> => {
    throw new Error("local fallback");
  });
  const project = {
    projectId: otherProjectId,
    id: otherProjectId,
    title: "Target",
    workspaceExecutionTargetId: target,
    workspaceRoot: root,
  };
  vi.spyOn(remote.metadata, "inspect").mockImplementation((_, probe) => {
    const base = probe.scope === "subtree";
    if (probe.path !== (base ? root : `${root}/src/index.ts`))
      return Effect.fail("unavailable" as const);
    return Effect.succeed({
      owner: probe.owner,
      scope: probe.scope,
      canonicalRoot: base ? root : `${root}/src`,
      rootIdentity: base ? state.rootId : "subdir",
      suffix: base ? [] : ["index.ts"],
      leafIdentity: base ? state.rootId : "file",
    });
  });
  const resolver = makeWorkspaceDestinationResolver({
    ...remote.channel,
    local: destination.owner,
    lookupRemote: (selector) =>
      "alias" in selector && (!state.alias || selector.alias !== "fixture")
        ? Effect.fail("untrusted" as const)
        : remote.channel.lookupRemote(selector),
    projects: { getById: () => Effect.succeed(Option.some(project as never)) },
    catalog: {
      getStartupProjectCatalog: ({ scope }) =>
        Effect.succeed({
          projectionSequence: 1,
          remainingCount: 0,
          projects: scope === "remote" ? [project as never] : [],
        }),
      getProjectWorktreePaths: ({ projectId }) =>
        Effect.succeed({ projectId, truncated: false, worktreePaths: [] }),
    },
  });
  const wrapped: OrchestrationEngineShape = {
    ...engine,
    getThread: (id, level) =>
      getOrchestrationThread(engine, id, level).pipe(
        Effect.map((t) =>
          t && id === threadId ? { ...t, runtimeMode: "approval-required" as const } : t,
        ),
      ),
    ensureProjectState: (id) =>
      ensureOrchestrationProjectState(engine, id).pipe(
        Effect.map((p) =>
          p && id === otherProjectId
            ? {
                ...p,
                workspaceExecutionTargetId: target,
                providerRuntimeExecutionTargetId: state.remoteRuntime ? target : "local",
                workspaceRoot: root,
              }
            : p,
        ),
      ),
  };
  const setup = Effect.gen(function* () {
    const { services, sql, start, send, access } = yield* fixture;
    const worker = yield* makeWorkspaceWorker({
      ...services,
      engine: wrapped,
      resolver,
      agent: { getConnection: forbidden, getWorkspaceClient: forbidden },
    });
    const run = (text: string) =>
      worker
        .prepare(input(text))
        .pipe(Effect.provideService(CodexDestinationRuntime, { threadId, endpoint }));
    const recovery = yield* makeWorkspaceWorkerRecovery.pipe(
      Effect.provideService(WorkspaceTaskAccess, access),
      Effect.provideService(WorkspaceDestinationResolver, resolver),
      Effect.provideService(OrchestrationEngineService, wrapped),
      Effect.provideService(OrchestrationEventStore, {
        readThreadRecentUserTurnEvents: () => Effect.succeed(input(inspect).history),
      } as never),
    );
    return { start, send, access, sql, run, recovery };
  });
  return { remote, state, setup, forbidden, wrapped };
}

it.each([inspect, propose])("executes %s through only the pinned scoped agent", async (text) => {
  await withDormantThreads({ provider: "codex", foreign: true }, async ({ engine }) => {
    const { remote: transport, setup, forbidden } = remoteProject(engine);
    await transport.pool.get(target);
    await Effect.runPromise(
      Effect.gen(function* () {
        const { start, send, access, run } = yield* setup;
        expect((yield* run(text))?.notice).toContain("verified report");
        expect((yield* run(text))?.notice).toContain("verified report");
        expect(start).toHaveBeenCalledOnce();
        const config = start.mock.calls[0]![0];
        expect(config).toMatchObject({
          providerRuntimeExecutionTargetId: "local",
          workspaceExecutionTargetId: target,
          cwd: root,
          runtimeMode: "approval-required",
          model: "gpt-5-codex",
        });
        expect(config.dynamicTools?.map((t) => t.name)).toEqual(
          text === propose ? ["destination_read", "destination_propose"] : ["destination_read"],
        );
        expect(send.mock.calls[0]?.[0].input).toContain(
          text === propose ? "correct spelling" : "and explain it",
        );
        expect(send.mock.calls[0]?.[0].input).not.toContain(root);
        const child = yield* getOrchestrationThread(engine, config.threadId, "history");
        expect(child).toMatchObject({
          projectId: otherProjectId,
          workspaceExecutionTargetId: target,
          providerRuntimeExecutionTargetId: "local",
          session: null,
          messages: [],
        });
        expect(child?.activities).toMatchObject([{ kind: "workspace.worker.report" }]);
        const task = (yield* access.findOpen({ backendId: "backend", threadId }))!.task;
        if (text === propose)
          expect(workspaceProposals(access, task)).toMatchObject([
            { original: "fixture", replacement: "replacement", path: `${root}/src/index.ts` },
          ]);
        const reads = ["scopedReadBindRequest", "scopedReadRequest"];
        expect(transport.calls).toEqual(text === propose ? [...reads, ...reads] : reads);
        expect(forbidden).not.toHaveBeenCalled();
      }).pipe(Effect.provide(db)),
    );
  });
});

it("refuses unavailable owner, changed alias and incompatible runtime before launch", async () => {
  await withDormantThreads({ provider: "codex", foreign: true }, async ({ engine }) => {
    const { remote, setup, state, forbidden } = remoteProject(engine);
    await Effect.runPromise(
      Effect.gen(function* () {
        const { start, run, sql } = yield* setup;
        yield* run(inspect);
        expect(remote.create).not.toHaveBeenCalled();
        yield* Effect.promise(() => remote.pool.get(target));
        state.alias = false;
        yield* run(inspect);
        state.alias = true;
        state.remoteRuntime = true;
        yield* run(inspect);
        expect(start).not.toHaveBeenCalled();
        expect(forbidden).not.toHaveBeenCalled();
        expect(yield* sql`SELECT * FROM thread_assignment_slots`).toEqual([]);
      }).pipe(Effect.provide(db)),
    );
  });
});

it("rechecks the remote home across disconnect and replacement before recovering a staged report", async () => {
  await withDormantThreads({ provider: "codex", foreign: true }, async ({ engine }) => {
    const { remote, setup, state, forbidden, wrapped } = remoteProject(engine);
    await remote.pool.get(target);
    await Effect.runPromise(
      Effect.gen(function* () {
        const { start, send, run, sql, recovery } = yield* setup;
        const sendTurn = send.getMockImplementation()!;
        send.mockImplementationOnce(
          async function (this: ThisParameterType<typeof sendTurn>, options) {
            const result = await sendTurn.call(this, options);
            remote.pool.close(target);
            return result;
          },
        );
        const dispatch = vi.spyOn(wrapped, "dispatch");
        expect((yield* run(inspect))?.notice).toContain("No verified");
        expect(yield* sql`SELECT * FROM workspace_worker_report_outbox`).toHaveLength(1);
        yield* recovery.run;
        yield* Effect.promise(() => remote.pool.get(target));
        state.rootId = "changed-root";
        yield* recovery.run;
        expect(dispatch).not.toHaveBeenCalled();
        state.rootId = "root-one";
        yield* recovery.run;
        yield* recovery.run;
        expect(dispatch.mock.calls.map(([c]) => c.type)).toEqual([
          "thread.create",
          "thread.activity.append",
          "thread.activity.append",
        ]);
        expect(start).toHaveBeenCalledOnce();
        expect(forbidden).not.toHaveBeenCalled();
        expect(yield* sql`SELECT * FROM workspace_worker_report_outbox`).toEqual([]);
      }).pipe(Effect.provide(db)),
    );
  });
});

it("keeps an unregistered remote file inspection on the parent without granting its directory", async () => {
  await withDormantThreads({ provider: "codex", foreign: true }, async ({ engine }) => {
    const { remote, setup, forbidden } = remoteProject(engine);
    await remote.pool.get(target);
    await Effect.runPromise(
      Effect.gen(function* () {
        const { run, start, sql } = yield* setup;
        const result = yield* run(`ask a worker to inspect "${root}/src/index.ts" on fixture`);
        expect(result?.notice).toContain("verified report");
        const config = start.mock.calls[0]![0];
        expect(config).toMatchObject({
          model: "gpt-test",
          workspaceExecutionTargetId: target,
          cwd: `${root}/src`,
        });
        expect(config.dynamicTools?.map((t) => t.name)).toEqual(["destination_read"]);
        expect(yield* sql`SELECT home_id,caller_id FROM thread_assignment_slots`).toEqual([
          { home_id: "dormant-project", caller_id: threadId },
        ]);
        expect(remote.calls).toEqual(["scopedReadBindRequest", "scopedReadRequest"]);
        expect(forbidden).not.toHaveBeenCalled();
      }).pipe(Effect.provide(db)),
    );
  });
});
