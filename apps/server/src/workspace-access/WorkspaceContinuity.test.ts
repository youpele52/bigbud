import { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  WorkspaceDestination,
  type WorkspaceDestinationOwner,
} from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { Effect, Option } from "effect";
import { expect, it, vi } from "vitest";
import {
  activeReferences,
  restoreWorkspaceScope,
  sameRenewableGrant,
} from "./WorkspaceContinuity.ts";
import { makeWorkspaceDestinationResolver } from "./WorkspaceDestinationResolver.ts";
import type { Grant, Task } from "./WorkspaceTaskAccess.types.ts";
import type { WorkspaceDestinationProbe } from "./WorkspaceDestination.local.ts";

const projectId = ProjectId.make("one");
const owner: WorkspaceDestinationOwner = {
  backendId: "backend",
  executionTargetId: "ssh:original",
  hostIdentity: "original",
  accountIdentity: "uid:1000",
  platform: "linux",
  bindingRevision: 1,
};
const directory = WorkspaceDestination.make({
  owner,
  id: WorkspaceDestination.fields.id.make("folder"),
  revision: 1,
  projectId,
  scope: "subtree",
  canonicalRoot: "/project",
  rootIdentity: "directory",
  leafIdentity: "directory",
  suffix: [],
});
const file = WorkspaceDestination.make({
  ...directory,
  id: WorkspaceDestination.fields.id.make("file"),
  scope: "file",
  canonicalRoot: "/project/src",
  rootIdentity: "parent",
  leafIdentity: "leaf",
  suffix: ["file.ts"],
});
const inspect: Grant = { destination: file, operation: "inspect" };
const propose: Grant = { destination: file, operation: "propose" };
const browse: Grant = { destination: directory, operation: "browse" };
const review: Grant = { destination: directory, operation: "review" };
function task(grants: readonly Grant[] = [inspect, propose]): Task {
  return {
    backendId: owner.backendId,
    threadId: "thread",
    taskId: "task",
    revision: 8,
    status: "suspended",
    grants,
    assignmentId: null,
    challengeId: null,
  };
}
function fixture() {
  const state = {
    owner: { ...owner, bindingRevision: 9 },
    target: owner.executionTargetId,
    offline: false,
    root: "/project",
    rootIdentity: "directory",
    leafIdentity: "leaf",
    parentIdentity: "parent",
    offlineDuringProbe: false,
  };
  const project = () => ({
    projectId,
    title: "One",
    workspaceRoot: state.root,
    workspaceExecutionTargetId: state.target,
    executionTargetId: state.target,
    providerRuntimeExecutionTargetId: "local",
    defaultModelSelection: null,
    scripts: [],
    createdAt: "",
    updatedAt: "",
    deletedAt: null,
    deletingAt: null,
  });
  const inspectRemote = vi.fn(({ owner, scope, path }: WorkspaceDestinationProbe) => {
    if (state.offlineDuringProbe) return Effect.fail("offline" as const);
    if (scope === "subtree")
      return Effect.succeed({
        owner,
        scope,
        canonicalRoot: path,
        rootIdentity: state.rootIdentity,
        leafIdentity: state.rootIdentity,
        suffix: [],
      });
    return Effect.succeed({
      owner,
      scope,
      canonicalRoot: "/project/src",
      rootIdentity: state.parentIdentity,
      leafIdentity: state.leafIdentity,
      suffix: ["file.ts"],
    });
  });
  const lookup = (): Effect.Effect<WorkspaceDestinationOwner, "offline"> =>
    state.offline ? Effect.fail("offline" as const) : Effect.succeed(state.owner);
  const resolver = makeWorkspaceDestinationResolver({
    local: { ...owner, executionTargetId: "local", hostIdentity: "local" },
    lookupRemote: () => lookup().pipe(Effect.map((value) => [value])),
    inspectRemote,
    projects: {
      getById: ({ projectId: id }) =>
        Effect.succeed(id === projectId ? Option.some(project()) : Option.none()),
    },
    catalog: {
      getStartupProjectCatalog: ({ scope }) =>
        Effect.succeed({
          projectionSequence: 1,
          remainingCount: 0,
          projects:
            scope === "local"
              ? []
              : [
                  {
                    ...project(),
                    id: projectId,
                    lastUsedAt: "",
                    threadCount: 0,
                    exceptionalThreadCount: 0,
                    hasExceptionalThreads: false,
                  },
                ],
        }),
      getProjectWorktreePaths: () =>
        Effect.succeed({ projectId, truncated: false, worktreePaths: ["/project"] }),
    },
  });
  const service = { ...resolver, resolveOwner: lookup };
  return {
    state,
    inspectRemote,
    service,
    restore: (previous: Task) => Effect.runPromise(restoreWorkspaceScope(service, previous)),
  };
}

it("distinguishes an offline identity or metadata owner from an invalidated grant", async () => {
  const { state, inspectRemote, restore } = fixture();
  const previous = task();
  state.offline = true;
  expect(await restore(previous)).toEqual({ status: "offline" });
  expect(inspectRemote).not.toHaveBeenCalled();
  state.offline = false;
  state.offlineDuringProbe = true;
  expect(await restore(previous)).toEqual({ status: "offline" });
  expect(previous).toEqual(task());
});

it("renews only the transport revision and reconstructs one exact project-relative selection for read and proposal", async () => {
  const { state, restore, service } = fixture();
  const previous = task();
  const result = await restore(previous);
  if (result.status !== "ok") throw new Error(result.status);
  expect(result.selected).toHaveLength(1);
  const [selection] = result.selected;
  if (!selection) throw new Error("missing selection");
  expect(selection.request).toMatchObject({
    projectId,
    file: { relative: "src/file.ts", base: { owner: state.owner, rootIdentity: "directory" } },
  });
  expect(selection.destination).toEqual({ ...file, owner: state.owner, revision: 9 });
  expect(result.task).toEqual({
    ...previous,
    grants: previous.grants.map(({ operation }) => ({
      operation,
      destination: selection.destination,
    })),
  });
  expect(previous).toEqual(task());
  expect(
    (await Effect.runPromise(service.revalidate(selection.request, selection.destination))).status,
  ).toBe("resolved");
});

it.each(["browse", "review", "list", "metadata"])(
  "keeps %s on its original project and refuses a changed root",
  async (operation) => {
    const { state, restore, inspectRemote } = fixture();
    const previous = task([{ destination: directory, operation }]);
    const result = await restore(previous);
    expect(result).toMatchObject({
      status: "ok",
      task: { grants: [{ operation, destination: { id: directory.id, revision: 9 } }] },
      selected: [{ request: { projectId } }],
    });
    state.rootIdentity = "replacement";
    expect(await restore(previous)).toEqual({ status: "changed" });
    inspectRemote.mockClear();
    state.root = "/different";
    expect(await restore(previous)).toEqual({ status: "changed" });
    expect(inspectRemote).not.toHaveBeenCalled();
  },
);

it("does not send a frozen path to a changed backend, host, account, target or platform", async () => {
  for (const patch of [
    { backendId: "other" },
    { hostIdentity: "elsewhere" },
    { accountIdentity: "uid:0" },
    { executionTargetId: "local" },
    { platform: "win32" as const },
  ]) {
    const { state, restore, inspectRemote } = fixture();
    state.owner = { ...state.owner, ...patch };
    expect(await restore(task())).toEqual({ status: "changed" });
    expect(inspectRemote).not.toHaveBeenCalled();
  }
});

it("denies project retargeting before any filesystem observation, and file or parent substitution", async () => {
  const { state, restore, inspectRemote } = fixture();
  state.target = "ssh:other";
  expect(await restore(task())).toEqual({ status: "changed" });
  expect(inspectRemote).not.toHaveBeenCalled();
  state.target = owner.executionTargetId;
  state.parentIdentity = "replaced";
  expect(await restore(task())).toEqual({ status: "changed" });
  state.parentIdentity = "parent";
  state.leafIdentity = "replaced";
  expect(await restore(task())).toEqual({ status: "changed" });
});

it("does not widen the selection when a pinned project grant accompanies a file", async () => {
  const { state, restore, inspectRemote } = fixture();
  const previous = task([inspect, propose, browse]);
  const result = await restore(previous);
  if (result.status !== "ok") throw new Error(result.status);
  expect(result.selected.map((s) => s.destination.scope)).toEqual(["file", "subtree"]);
  state.rootIdentity = "changed";
  inspectRemote.mockClear();
  expect(await restore(previous)).toEqual({ status: "changed" });
  expect(inspectRemote.mock.calls.map(([probe]) => probe.scope)).toEqual(["subtree"]);
});

it("restores an unregistered path only by its frozen target, never a project title or alias", async () => {
  const { restore, service } = fixture();
  const search = vi.spyOn(service, "search");
  const plain = WorkspaceDestination.make({
    owner,
    id: file.id,
    revision: file.revision,
    canonicalRoot: file.canonicalRoot,
    rootIdentity: file.rootIdentity,
    scope: "file",
    leafIdentity: file.leafIdentity,
    suffix: file.suffix,
  });
  const result = await restore(task([{ operation: "inspect", destination: plain }]));
  expect(result).toMatchObject({
    status: "ok",
    selected: [
      {
        request: {
          target: { executionTargetId: owner.executionTargetId },
          path: "/project/src/file.ts",
          scope: "file",
        },
      },
    ],
  });
  expect(search).not.toHaveBeenCalled();
});

it("retains an existing worktree and rejects mismatched worktree or project identities", async () => {
  const { restore } = fixture();
  const worktreePath = "/project";
  const previous = task([
    { operation: "review", destination: { ...directory, worktreePath } },
    { operation: "inspect", destination: { ...file, worktreePath } },
  ]);
  const result = await restore(previous);
  expect(result).toMatchObject({
    status: "ok",
    selected: [
      { request: { projectId, worktreePath } },
      { request: { projectId, worktreePath, file: { relative: "src/file.ts" } } },
    ],
  });
  expect(sameRenewableGrant(inspect, { ...inspect, destination: { ...file, worktreePath } })).toBe(
    false,
  );
  expect(
    sameRenewableGrant(inspect, {
      ...inspect,
      destination: { ...file, projectId: ProjectId.make("other") },
    }),
  ).toBe(false);
});

it("never renews closed, assigned, pending, destructive or incomplete tasks", async () => {
  const { restore, inspectRemote } = fixture();
  const previous = task();
  for (const status of ["completed", "abandoned", "superseded", "revoked", "pending"] as const)
    expect(await restore({ ...previous, status })).toEqual({ status: "missing" });
  expect(await restore({ ...previous, assignmentId: "worker" })).toEqual({ status: "missing" });
  expect(await restore(task([]))).toEqual({ status: "missing" });
  for (const operation of ["create", "edit", "copy", "move", "delegate"])
    expect(await restore(task([{ operation, destination: file }]))).toEqual({ status: "missing" });
  expect(
    await restore(task([inspect, { ...propose, destination: { ...file, rootIdentity: "other" } }])),
  ).toEqual({ status: "changed" });
  expect(inspectRemote).not.toHaveBeenCalled();
});

it("retains distinct active references without granting a proposal or scope change", () => {
  const previous = task([browse, review, inspect, propose]);
  expect(activeReferences(previous)).toEqual([]);
  expect(activeReferences({ ...previous, status: "active" }).map((ref) => ref.path)).toEqual([
    "/project",
    "/project/src/file.ts",
  ]);
  expect(sameRenewableGrant(browse, review)).toBe(false);
  expect(sameRenewableGrant(inspect, propose)).toBe(false);
  expect(sameRenewableGrant(review, { ...review, destination: file })).toBe(false);
  expect(sameRenewableGrant(inspect, { ...inspect, destination: { ...file, revision: 3 } })).toBe(
    false,
  );
});
