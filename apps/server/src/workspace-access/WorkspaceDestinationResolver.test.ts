import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import {
  WorkspaceDestinationResult,
  type WorkspaceDestinationOwner,
} from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import { Effect, Option, Schema } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  destinationPath,
  isWorkspaceDestinationEntry,
  sameWorkspaceDestination,
} from "./WorkspaceDestination.paths.ts";
import {
  makeWorkspaceDestinationResolver,
  type WorkspaceDestinationOwners,
} from "./WorkspaceDestinationResolver.ts";

const local: WorkspaceDestinationOwner = {
  backendId: "backend",
  executionTargetId: "local",
  hostIdentity: "host",
  accountIdentity: "account",
  platform:
    process.platform === "win32" || process.platform === "darwin" ? process.platform : "linux",
  bindingRevision: 1,
};
const remote: WorkspaceDestinationOwner = {
  ...local,
  executionTargetId: "ssh:dev",
  hostIdentity: "dev",
  platform: "win32",
};
const target = { executionTargetId: "local" };
const projectId = ProjectId.make("cold");
let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "destination-")));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function resolver(overrides: Partial<WorkspaceDestinationOwners> = {}) {
  const project = {
    projectId,
    title: "same",
    workspaceRoot: root,
    workspaceExecutionTargetId: "local",
    executionTargetId: "local",
    providerRuntimeExecutionTargetId: "ssh:dev",
    defaultModelSelection: null,
    scripts: [],
    createdAt: "",
    updatedAt: "",
    deletedAt: null,
    deletingAt: null,
  };
  return makeWorkspaceDestinationResolver({
    local,
    lookupRemote: () => Effect.succeed([remote]),
    inspectRemote: ({ owner, path, scope }) =>
      Effect.succeed({
        owner,
        scope,
        canonicalRoot: path,
        rootIdentity: "directory",
        suffix: [],
        leafIdentity: "directory",
      }),
    ...overrides,
    projects: {
      getById: ({ projectId: id }) =>
        Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
    },
    catalog: {
      getStartupProjectCatalog: () =>
        Effect.succeed({ projectionSequence: 1, remainingCount: 0, projects: [] }),
      getProjectWorktreePaths: () =>
        Effect.succeed({
          projectId,
          truncated: false,
          worktreePaths: [join(root, "one"), join(root, "two")],
        }),
    },
  });
}

function resolved(result: WorkspaceDestinationResult) {
  expect(Schema.is(WorkspaceDestinationResult)(result)).toBe(true);
  if (result.status !== "resolved") throw new Error(result.status);
  return result.destination;
}

it("binds one exact local file without a home and detects parent replacement", async () => {
  const service = resolver();
  const parent = join(root, "dir");
  await mkdir(parent);
  const path = join(parent, "leaf");
  await writeFile(path, "original");
  const request = { target, path, scope: "file" } as const;
  const destination = resolved(await Effect.runPromise(service.resolve(request)));
  expect(destination.canonicalRoot).toBe(parent);
  expect(isWorkspaceDestinationEntry(destination, "leaf")).toBe(true);
  for (const entry of ["", "sibling", "../leaf", "leaf/child", path])
    expect(isWorkspaceDestinationEntry(destination, entry)).toBe(false);
  expect(resolved(await Effect.runPromise(service.revalidate(request, destination))).id).toBe(
    destination.id,
  );
  await rename(parent, join(root, "old"));
  await mkdir(parent);
  await writeFile(path, "original");
  expect(await Effect.runPromise(service.revalidate(request, destination))).toEqual({
    status: "unavailable",
  });
});

it("retains a missing suffix without creating or widening it", async () => {
  const service = resolver();
  const path = join(root, "new", "leaf");
  const destination = resolved(
    await Effect.runPromise(service.resolve({ target, path, scope: "file" })),
  );
  expect(destination).toMatchObject({
    canonicalRoot: root,
    suffix: ["new", "leaf"],
    leafIdentity: null,
  });
  expect(isWorkspaceDestinationEntry(destination, "new/leaf")).toBe(true);
  expect(isWorkspaceDestinationEntry(destination, "new")).toBe(false);
  expect(await readdir(root)).toEqual([]);
});

it("rejects symlink escapes, hard links and scope mismatches", async () => {
  const service = resolver();
  await mkdir(join(root, "child"));
  await symlink(root, join(root, "child", "escape"), "junction");
  await writeFile(join(root, "file"), "original");
  await link(join(root, "file"), join(root, "alias"));
  for (const path of [join(root, "child", "escape", "next"), join(root, "alias"), root]) {
    expect(await Effect.runPromise(service.resolve({ target, path, scope: "file" }))).toEqual({
      status: "unavailable",
    });
  }
});

it("distinguishes existing checkouts and refuses missing or unrelated worktrees", async () => {
  const service = resolver();
  const one = join(root, "one");
  const two = join(root, "two");
  await mkdir(one);
  const lookup = (worktreePath: string) =>
    Effect.runPromise(service.resolve({ projectId, worktreePath }));
  expect(await lookup(two)).toEqual({ status: "unavailable" });
  expect(await lookup(root)).toEqual({ status: "unavailable" });
  await mkdir(two);
  const a = resolved(await lookup(one));
  const b = resolved(await lookup(two));
  expect(a.owner).toEqual(local);
  expect(sameWorkspaceDestination(a, b)).toBe(false);
  expect(
    sameWorkspaceDestination(
      a,
      resolved(await Effect.runPromise(service.resolve({ target, path: one, scope: "subtree" }))),
    ),
  ).toBe(true);
});

it("uses owner syntax and rejects device paths, streams, traversal and ambiguous Windows names", () => {
  for (const path of [
    "/posix",
    "C:relative",
    "C:/../x",
    "C:/foo:stream",
    "C:/NUL.txt",
    "C:/x. ",
    "C:/x//y",
    "\\\\host\\share",
    "\\\\?\\C:\\x",
  ])
    expect(destinationPath(path, "win32")).toBeNull();
  for (const platform of ["darwin", "linux"] as const) {
    expect(destinationPath("C:/x", platform)).toBeNull();
    expect(destinationPath("/x/../y", platform)).toBeNull();
    expect(destinationPath("/x", platform)).toBe("/x");
  }
});

const request = { target: { alias: "dev" }, path: "C:/src", scope: "subtree" } as const;
it("rejects alias collisions, stale bindings and incorrect remote attestations without local fallback", async () => {
  const inspectRemote = vi.fn(() => Effect.fail("offline" as const));
  for (const matches of [[], [local], [remote, remote], [{ ...remote, backendId: "different" }]]) {
    const service = resolver({ lookupRemote: () => Effect.succeed(matches), inspectRemote });
    expect(await Effect.runPromise(service.resolve(request))).toEqual({
      status: "unavailable",
    });
  }
  expect(inspectRemote).not.toHaveBeenCalled();
  const invalid = resolver({
    inspectRemote: ({ path, scope }) =>
      Effect.succeed({
        owner: local,
        scope,
        canonicalRoot: path,
        rootIdentity: "root",
        suffix: [],
        leafIdentity: "root",
      }),
  });
  expect(await Effect.runPromise(invalid.resolve(request))).toEqual({ status: "unavailable" });
  let owner = remote;
  const service = resolver({ lookupRemote: () => Effect.succeed([owner]) });
  const original = resolved(await Effect.runPromise(service.resolve(request)));
  expect(original.canonicalRoot).toBe("C:\\src");
  for (const changed of [
    { bindingRevision: 2 },
    { hostIdentity: "other" },
    { accountIdentity: "other" },
  ]) {
    owner = { ...remote, ...changed };
    expect(await Effect.runPromise(service.revalidate(request, original))).toEqual({
      status: "unavailable",
    });
  }
  expect(
    sameWorkspaceDestination(original, resolved(await Effect.runPromise(service.resolve(request)))),
  ).toBe(false);
});

it("does not probe a changed host or allow a mixed project and exact-file selector", async () => {
  const previous = resolved(await Effect.runPromise(resolver().resolve(request)));
  const inspectRemote = vi.fn(() => Effect.fail("offline" as const));
  const service = resolver({
    lookupRemote: () => Effect.succeed([{ ...remote, hostIdentity: "changed" }]),
    inspectRemote,
  });
  expect(await Effect.runPromise(service.revalidate(request, previous))).toEqual({
    status: "unavailable",
  });
  expect(inspectRemote).not.toHaveBeenCalled();
  const mixed = { projectId, target, path: join(root, "leaf"), scope: "file" } as const;
  expect(await Effect.runPromise(service.resolve(mixed))).toEqual({ status: "unavailable" });
});

it("revalidates only the server-held exact file, rejecting changed hints or replaced leaves", async () => {
  const path = join(root, "leaf");
  await writeFile(path, "original");
  const request = { target, path, scope: "file" } as const;
  const destination = resolved(await Effect.runPromise(resolver().resolve(request)));
  const workspace = {
    destinationId: destination.id,
    hostId: local.hostIdentity,
    hostLabel: "display only",
    kind: "path",
  } as const;
  const hint = { workspace, path, entryKind: "file" } as const;
  const service = resolver({ lookupReference: () => Effect.succeed({ request, destination }) });
  const verified = await Effect.runPromise(service.resolveReference(hint));
  expect(verified).toEqual({ request, destination });
  expect(verified?.destination.scope).toBe("file");
  for (const changed of [
    { destinationId: "unknown" },
    { hostId: "other" },
    { kind: "project" as const },
    { kind: "worktree" as const },
  ]) {
    expect(
      await Effect.runPromise(
        service.resolveReference({ ...hint, workspace: { ...workspace, ...changed } }),
      ),
    ).toBeNull();
  }
  expect(
    await Effect.runPromise(service.resolveReference({ ...hint, entryKind: "directory" })),
  ).toBeNull();
  expect(
    await Effect.runPromise(service.resolveReference({ ...hint, path: join(root, "other") })),
  ).toBeNull();
  expect(await Effect.runPromise(service.resolveReference({ path, entryKind: "file" }))).toBeNull();
  expect(await Effect.runPromise(resolver().resolveReference(hint))).toBeNull();
  await rename(path, join(root, "old"));
  await writeFile(path, "new");
  expect(await Effect.runPromise(service.resolveReference(hint))).toBeNull();
});

it("binds project and worktree references to their original kind and directory", async () => {
  const worktreePath = join(root, "one");
  await mkdir(worktreePath);
  for (const kind of ["project", "worktree"] as const) {
    const request = kind === "project" ? { projectId } : { projectId, worktreePath };
    const destination = resolved(await Effect.runPromise(resolver().resolve(request)));
    const service = resolver({ lookupReference: () => Effect.succeed({ request, destination }) });
    const workspace = {
      destinationId: destination.id,
      hostId: local.hostIdentity,
      hostLabel: "label",
      kind,
    };
    const hint = { workspace, path: destination.canonicalRoot, entryKind: "directory" } as const;
    expect(await Effect.runPromise(service.resolveReference(hint))).toEqual({
      request,
      destination,
    });
    expect(
      await Effect.runPromise(
        service.resolveReference({ ...hint, workspace: { ...workspace, kind: "path" } }),
      ),
    ).toBeNull();
  }
});

it("resolves explicit saved aliases only when unique and on the requested host", async () => {
  const service = resolver({
    lookupProjectAliases: (alias) => Effect.succeed(alias === "pinned" ? [projectId] : []),
  });
  const match = await Effect.runPromise(service.resolveProjectAlias("pinned"));
  expect(match?.request).toEqual({ projectId });
  expect(match?.destination.canonicalRoot).toBe(root);
  expect(await Effect.runPromise(service.resolveProjectAlias("pin"))).toBeNull();
  expect(await Effect.runPromise(service.resolveProjectAlias("pinned", "dev"))).toBeNull();
  const ambiguous = resolver({
    lookupProjectAliases: () => Effect.succeed([projectId, ProjectId.make("other")]),
  });
  expect(await Effect.runPromise(ambiguous.resolveProjectAlias("pinned"))).toBeNull();
});

it("propagates offline and untrusted outcomes", async () => {
  const offline = resolver({ inspectRemote: () => Effect.fail("offline") });
  expect(await Effect.runPromise(offline.resolve(request))).toEqual({ status: "offline" });
  const untrusted = resolver({ lookupRemote: () => Effect.fail("untrusted") });
  expect(await Effect.runPromise(untrusted.resolve(request))).toEqual({ status: "untrusted" });
});
