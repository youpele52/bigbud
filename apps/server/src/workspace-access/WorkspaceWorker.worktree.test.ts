import { CommandId, ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { mkdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect, Option } from "effect";
import * as SqlClient from "effect/sql/SqlClient";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryStore } from "../learning/Services/MemoryStore.ts";
import {
  ensureOrchestrationProjectState,
  getOrchestrationThread,
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../orchestration/Services/OrchestrationEngine.ts";
import {
  otherProjectId as projectId,
  unrelatedId as callerId,
  withDormantThreads,
} from "../orchestration-tools/ThreadOrchestrationTools.restart.fixture.ts";
import { OrchestrationEventStore } from "../persistence/Services/OrchestrationEventStore.ts";
import { CodexDestinationRuntime } from "../provider/Layers/Codex/Adapter.destination.ts";
import {
  makeWorkspaceDestinationResolver,
  WorkspaceDestinationResolver,
} from "./WorkspaceDestinationResolver.ts";
import { workspaceProposals } from "./WorkspaceProposal.ts";
import { fixture as transport, target } from "./WorkspaceRemote.fixture.ts";
import { WorkspaceTaskAccess } from "./WorkspaceTaskAccess.ts";
import { makeWorkspaceWorkerRecovery } from "./WorkspaceWorker.recovery.ts";
import {
  db,
  destination,
  emptyProjectMemory,
  endpoint,
  fixture,
  input,
} from "./WorkspaceWorker.test.helpers.ts";
import { makeWorkspaceWorker } from "./WorkspaceWorker.ts";

const recipientId = ThreadId.make("12345678-9abc-4def-8123-456789abcdef");
const assignmentFor = (tree: string) =>
  `ask thread ${recipientId} to inspect src/main.ts in worktree ${tree} in Target on fixture`;
afterEach(() => vi.restoreAllMocks());

// Real recipient projection, inventory, slots, report outbox and policy. Only the
// remote filesystem and disposable Codex session use in-memory transports.
async function scenario(run: (f: Effect.Success<ReturnType<typeof setup>>) => Promise<void>) {
  await withDormantThreads({ provider: "codex", foreign: true }, async (services) => {
    // Projection persistence captures the saved path's device/inode at creation.
    const tree = join(await realpath(dirname(services.dbPath)), "checkout");
    await mkdir(tree);
    await services.runtime.runPromise(
      services.engine.dispatch({
        type: "thread.create",
        threadId: recipientId,
        commandId: CommandId.make("existing-tree-recipient"),
        projectId,
        title: "Existing",
        purpose: "standard",
        interactionMode: "default",
        runtimeMode: "full-access",
        modelSelection: { provider: "codex", model: "gpt-recipient" },
        branch: "feature",
        worktreePath: tree,
        workspaceExecutionTargetId: target,
        providerRuntimeExecutionTargetId: "local",
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    const inventory = await services.services.runPromise(
      services.catalog.getProjectWorktreePaths({ projectId }),
    );
    expect(inventory.worktreePaths).toContain(tree);
    await Effect.runPromise(
      Effect.flatMap(setup(services, tree), (f) => Effect.promise(() => run(f))).pipe(
        Effect.provide(db),
      ),
    );
  });
}

function setup(
  { engine, catalog }: Parameters<Parameters<typeof withDormantThreads>[1]>[0],
  tree: string,
) {
  const assignment = assignmentFor(tree);
  return Effect.gen(function* () {
    const { services, sql, start, access } = yield* fixture;
    const remote = transport();
    yield* Effect.promise(() => remote.pool.get(target));
    const state = {
      worktree: tree as string | null,
      inventory: true,
      branch: "feature",
      treeIdentity: "tree-1",
      parentIdentity: "parent-1",
      leafIdentity: "file-1",
      registeredRoot: "/main",
      crash: false,
    };
    const events: string[] = [];
    const wrapped: OrchestrationEngineShape = {
      ...engine,
      getThread: (id, level) =>
        getOrchestrationThread(engine, id, level).pipe(
          Effect.map((t) => {
            if (!t) return t;
            if (id === callerId) return { ...t, runtimeMode: "approval-required" as const };
            return id === recipientId
              ? { ...t, worktreePath: state.worktree, branch: state.branch }
              : t;
          }),
        ),
      ensureProjectState: (id) =>
        ensureOrchestrationProjectState(engine, id).pipe(
          Effect.map((p) =>
            p && id === projectId
              ? {
                  ...p,
                  workspaceExecutionTargetId: target,
                  providerRuntimeExecutionTargetId: "local",
                  workspaceRoot: state.registeredRoot,
                }
              : p,
          ),
        ),
      dispatch: (command, options) => {
        if (command.type !== "thread.activity.append")
          return Effect.die("Unexpected thread creation or switch");
        if (state.crash) return Effect.die("delivery interrupted");
        events.push(command.threadId);
        return engine.dispatch(command, options);
      },
    };
    const project = {
      projectId,
      id: projectId,
      title: "Target",
      workspaceExecutionTargetId: target,
      workspaceRoot: state.registeredRoot,
    };
    const metadata = vi.spyOn(remote.metadata, "inspect").mockImplementation((_, probe) => {
      const folder = probe.scope === "subtree";
      if (probe.path !== (folder ? tree : `${tree}/src/main.ts`))
        return Effect.fail("unavailable" as const);
      return Effect.succeed({
        owner: probe.owner,
        scope: probe.scope,
        canonicalRoot: folder ? tree : `${tree}/src`,
        rootIdentity: folder ? state.treeIdentity : state.parentIdentity,
        suffix: folder ? [] : ["main.ts"],
        leafIdentity: folder ? state.treeIdentity : state.leafIdentity,
      });
    });
    const resolver = makeWorkspaceDestinationResolver({
      ...remote.channel,
      local: destination.owner,
      projects: {
        getById: ({ projectId: id }) =>
          Effect.succeed(id === projectId ? Option.some(project as never) : Option.none()),
      },
      catalog: {
        getStartupProjectCatalog: ({ scope }) =>
          Effect.succeed({
            projectionSequence: 1,
            remainingCount: 0,
            projects: scope === "remote" ? [project as never] : [],
          }),
        getProjectWorktreePaths: (input) =>
          state.inventory
            ? catalog.getProjectWorktreePaths(input)
            : Effect.succeed({ ...input, worktreePaths: [], truncated: false }),
      },
    });
    const worker = yield* makeWorkspaceWorker({
      ...services,
      engine: wrapped,
      resolver,
      agent: undefined,
    });
    const prepare = (text = assignment) =>
      Effect.runPromise(
        worker
          .prepare(input(text))
          .pipe(Effect.provideService(CodexDestinationRuntime, { threadId: callerId, endpoint })),
      );
    const recover = makeWorkspaceWorkerRecovery.pipe(
      Effect.provideService(WorkspaceTaskAccess, access),
      Effect.provideService(WorkspaceDestinationResolver, resolver),
      Effect.provideService(MemoryStore, emptyProjectMemory),
      Effect.provideService(OrchestrationEngineService, wrapped),
      Effect.provideService(OrchestrationEventStore, {
        readThreadRecentUserTurnEvents: () => Effect.succeed(input(assignment).history),
      } as never),
    );
    const recovery = () =>
      Effect.runPromise(recover.pipe(Effect.provideService(SqlClient.SqlClient, sql)));
    return {
      tree,
      assignment,
      start,
      state,
      events,
      remote,
      metadata,
      prepare,
      access,
      recovery,
      sql,
    };
  });
}

it.each(["inspect", "fix"])("pins the selected existing worktree and dispatches once: %s", (verb) =>
  scenario(async (f) => {
    const { tree, assignment } = f;
    const text = assignment.replace("inspect", verb);
    expect((await f.prepare(text))?.notice).toContain("verified report");
    expect((await f.prepare(text))?.notice).toContain("verified report");
    expect(f.start).toHaveBeenCalledOnce();
    const launch = f.start.mock.calls[0]![0];
    expect(launch.threadId).not.toBe(recipientId);
    expect(launch).toMatchObject({
      model: "gpt-recipient",
      cwd: tree,
      workspaceExecutionTargetId: target,
      providerRuntimeExecutionTargetId: "local",
    });
    expect(launch.dynamicTools?.map((item) => item.name)).toEqual(
      verb === "fix" ? ["destination_read", "destination_propose"] : ["destination_read"],
    );
    expect(f.events).toEqual([recipientId, callerId]);
    const active = await Effect.runPromise(
      f.access.findOpen({ backendId: "backend", threadId: callerId }),
    );
    expect(active?.task.grants[0]?.destination).toMatchObject({
      projectId,
      worktreePath: tree,
      canonicalRoot: `${tree}/src`,
      suffix: ["main.ts"],
      leafIdentity: "file-1",
    });
    if (verb === "fix")
      expect(workspaceProposals(f.access, active!.task)).toMatchObject([
        { path: `${tree}/src/main.ts`, replacement: "replacement" },
      ]);
  }),
);

it("refuses unavailable inventory, different recipient checkout, missing owner and non-recipient assignments before reservation", () =>
  scenario(async (f) => {
    const { assignment, tree } = f;
    for (const text of [
      assignment.replace(tree, "/trees/absent"),
      assignment.replace(`thread ${recipientId}`, "a worker"),
      assignment.replace(`ask thread ${recipientId}`, "create a thread"),
      assignment.replace("src/main.ts in ", ""),
      assignment.replace("src/main.ts", "../main.ts"),
    ])
      await f.prepare(text);
    f.state.inventory = false;
    await f.prepare();
    expect(f.metadata).not.toHaveBeenCalled();
    f.state.inventory = true;
    for (const worktree of [null, "/trees/other"]) {
      f.state.worktree = worktree;
      expect((await f.prepare())?.notice).toContain("No verified");
    }
    f.state.worktree = tree;
    f.remote.pool.close(target);
    await f.prepare();
    expect(f.start).not.toHaveBeenCalled();
    expect(f.remote.calls).toEqual([]);
    expect(f.events).toEqual([]);
    expect(await Effect.runPromise(f.sql`SELECT * FROM thread_assignment_slots`)).toEqual([]);
  }));

it.each(["inventory", "recipient", "checkout"])(
  "revalidates %s at pickup before allowing a read",
  (change) =>
    scenario(async (f) => {
      const launch = f.start.getMockImplementation();
      if (!launch) throw new Error("missing fixture worker");
      f.start.mockImplementationOnce(async (options) => {
        const session = await launch(options);
        if (change === "inventory") f.state.inventory = false;
        if (change === "recipient") f.state.worktree = "/another";
        if (change === "checkout") f.state.treeIdentity = "other";
        return session;
      });
      expect((await f.prepare())?.notice).toContain("No verified");
      expect(f.start).toHaveBeenCalledOnce();
      expect(f.remote.calls).toEqual([]);
      expect(f.events).toEqual([]);
    }),
);

it("compares the nested file, independent worktree root and recipient pins before recovering a staged report", () =>
  scenario(async (f) => {
    f.state.crash = true;
    await expect(f.prepare()).rejects.toThrow();
    f.state.crash = false;
    const recovery = await f.recovery();
    const original = { ...f.state };
    for (const change of [
      { worktree: "/trees/other" },
      { branch: "other" },
      { treeIdentity: "replaced" },
      { parentIdentity: "replaced" },
      { leafIdentity: "replaced" },
      { registeredRoot: "/other" },
      { inventory: false },
    ]) {
      Object.assign(f.state, original, change);
      await Effect.runPromise(recovery.run);
      expect(f.events).toEqual([]);
    }
    Object.assign(f.state, original);
    await Effect.runPromise(recovery.run);
    await Effect.runPromise(recovery.run);
    expect(f.events).toEqual([recipientId, callerId]);
    expect(f.start).toHaveBeenCalledOnce();
  }));
