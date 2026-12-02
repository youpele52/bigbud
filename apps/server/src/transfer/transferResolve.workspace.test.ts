import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import type { ProjectionProjectRepositoryShape } from "../persistence/Services/ProjectionProjects.ts";
import { WorkspaceEntriesError } from "../workspace/Services/WorkspaceEntries.ts";
import type { WorkspaceRuntimeShape } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import { resolveRegisteredWorkspacePath } from "./transferResolve.workspace.ts";

const project = {
  projectId: "project-1",
  title: "Project",
  providerRuntimeExecutionTargetId: "ssh:host=box",
  workspaceExecutionTargetId: "ssh:host=box",
  executionTargetId: "ssh:host=box",
  workspaceRoot: "/srv/project",
  workspaceKind: "external" as const,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletingAt: null,
  deletedAt: null,
};
const endpoint = (relativePath: string, workspaceRoot = "/srv/project") => ({
  kind: "workspace" as const,
  executionTargetId: "ssh:host=box",
  workspaceRoot,
  relativePath,
});
type ListDirectory = WorkspaceRuntimeShape["files"]["listDirectory"];
type ListDirectoryInput = Parameters<ListDirectory>[0];
type ListDirectoryEffect = ReturnType<ListDirectory>;

const makeDependencies = (
  list: (path: string) => ReadonlyArray<{ path: string; kind: "file" | "directory" }>,
) => {
  const listDirectory = vi.fn(
    (input: ListDirectoryInput): ListDirectoryEffect =>
      Effect.succeed({ entries: list(input.relativePath ?? ".") }),
  );
  const projects = {
    listAll: () => Effect.succeed([project]),
  } as unknown as ProjectionProjectRepositoryShape;
  const runtime = { files: { listDirectory } } as unknown as WorkspaceRuntimeShape;
  return { projects, runtime, listDirectory };
};
const resolve = (
  relativePath: string,
  purpose: "source" | "destination",
  deps: ReturnType<typeof makeDependencies>,
  workspaceRoot?: string,
) =>
  Effect.runPromise(
    resolveRegisteredWorkspacePath({
      endpoint: endpoint(relativePath, workspaceRoot),
      projects: deps.projects,
      runtime: deps.runtime,
      purpose,
    }),
  );

const failDirectory = (input: { cwd: string; relativePath?: string | undefined }) =>
  Effect.fail(
    new WorkspaceEntriesError({
      cwd: input.cwd,
      operation: "listDirectory",
      detail: "directory not found",
    }),
  );

describe("transfer workspace resolution", () => {
  it("uses live project identity and WorkspaceRuntime for directory and file sources", async () => {
    const deps = makeDependencies((path) =>
      path === "." ? [{ path: "src", kind: "directory" }] : [{ path: "main.ts", kind: "file" }],
    );
    await expect(resolve("src", "source", deps)).resolves.toMatchObject({ relativePath: "src" });
    await expect(resolve("src/main.ts", "source", deps)).resolves.toMatchObject({
      relativePath: "src/main.ts",
    });
    expect(deps.listDirectory).toHaveBeenNthCalledWith(1, {
      executionTargetId: "ssh:host=box",
      cwd: "/srv/project",
    });
    expect(deps.listDirectory).toHaveBeenNthCalledWith(2, {
      executionTargetId: "ssh:host=box",
      cwd: "/srv/project",
      relativePath: "src",
    });
  });

  it("rejects a spoofed project root and missing source leaf", async () => {
    const deps = makeDependencies(() => []);
    await expect(resolve("passwd", "source", deps, "/etc")).rejects.toMatchObject({
      _tag: "TransferWorkspaceResolveError",
    });
    expect(deps.listDirectory).not.toHaveBeenCalled();
    await expect(resolve("missing.txt", "source", deps)).rejects.toMatchObject({
      _tag: "TransferWorkspaceResolveError",
    });
  });

  it("requires destination folder presence and rejects missing destination", async () => {
    const deps = makeDependencies((path) =>
      path === "dest" ? [{ path: "child", kind: "file" }] : [],
    );
    await expect(resolve("dest", "destination", deps)).resolves.toMatchObject({
      relativePath: "dest",
    });
    const missing = makeDependencies(() => []);
    missing.listDirectory.mockImplementation((input) => failDirectory(input));
    await expect(resolve("missing", "destination", missing)).rejects.toMatchObject({
      _tag: "TransferWorkspaceResolveError",
    });
  });

  it("rejects traversal and backslash path spellings", async () => {
    const deps = makeDependencies(() => []);
    for (const path of ["../etc/passwd", "a/../passwd", "a\\..\\passwd"]) {
      await expect(resolve(path, "source", deps)).rejects.toMatchObject({
        _tag: "TransferWorkspaceResolveError",
      });
    }
    expect(deps.listDirectory).not.toHaveBeenCalled();
  });
});
