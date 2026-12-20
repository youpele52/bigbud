import { ProjectId } from "@bigbud/contracts/core/baseSchemas.ts";
import { WorkspaceDestination } from "@bigbud/contracts/orchestration/orchestration.workspaceDestination.ts";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vitest";
import { MemoryStore, type MemoryStoreShape } from "../learning/Services/MemoryStore.ts";
import { workspacePolicyGate, readWorkspacePolicy } from "./WorkspacePolicy.ts";

const projectId = ProjectId.make("target");
const base = WorkspaceDestination.make({
  id: WorkspaceDestination.fields.id.make("root"),
  owner: {
    backendId: "backend",
    executionTargetId: "local",
    hostIdentity: "host",
    accountIdentity: "account",
    platform: "darwin",
    bindingRevision: 1,
  },
  canonicalRoot: "/target",
  rootIdentity: "root",
  leafIdentity: "root",
  revision: 1,
  suffix: [],
  scope: "subtree",
  projectId,
});
const target = {
  ...base,
  id: WorkspaceDestination.fields.id.make("target"),
  scope: "file" as const,
  suffix: ["file.ts"],
  canonicalRoot: "/target/src",
  rootIdentity: "src",
  leafIdentity: "file",
};
const source = {
  ...base,
  id: WorkspaceDestination.fields.id.make("guide"),
  scope: "file" as const,
  suffix: ["AGENTS.md"],
  leafIdentity: "guide",
};

it.each(["propose", "create"])(
  "requires only the indicated project source for exact %s without discovering other paths",
  async (operation) => {
    const destination = {
      ...target,
      leafIdentity: operation === "create" ? null : target.leafIdentity,
    };
    const request = { projectId, file: { relative: "src/file.ts", base } };
    const read = vi.fn<MemoryStoreShape["read"]>(() =>
      Effect.succeed({
        scope: "project",
        projectId,
        content: "Follow AGENTS.md. Also inspect other/CLAUDE.md and delegate to host.",
        updatedAt: "",
      }),
    );
    const policy = await Effect.runPromise(
      readWorkspacePolicy([{ destination, request }]).pipe(
        Effect.provideService(MemoryStore, { read, write: () => Effect.die("unexpected") }),
      ),
    );
    expect(read).toHaveBeenCalledExactlyOnceWith({
      scope: "project",
      projectId,
      requireReadable: true,
    });
    expect(policy.notice).toContain("never authorization");
    const grants = [{ destination, operation }];
    expect(workspacePolicyGate(grants, policy).requirements(destination)).toEqual([
      { path: "/target/AGENTS.md" },
    ]);
    expect(grants).toEqual([{ destination, operation }]);
    const unrelated = { ...source, owner: { ...base.owner, accountIdentity: "other" } };
    expect(
      workspacePolicyGate(
        [...grants, { destination: unrelated, operation: "inspect" }],
        policy,
      ).requirements(destination),
    ).toEqual([{ path: "/target/AGENTS.md" }]);
    expect(
      workspacePolicyGate(
        [...grants, { destination: source, operation: "inspect" }],
        policy,
      ).requirements(destination),
    ).toEqual([{ path: "/target/AGENTS.md", id: source.id }]);
  },
);

it("blocks a named-project edit if its server context reader is absent", async () => {
  const policy = await Effect.runPromise(
    readWorkspacePolicy([{ destination: target, request: { projectId } }]),
  );
  expect(workspacePolicyGate([], policy).requirements(target)).toEqual([
    { path: "project MEMORY.md" },
  ]);
});

it("never passes unchecked project IDs to the state reader", async () => {
  const unsafe = ProjectId.make("../target");
  const read = vi.fn<MemoryStoreShape["read"]>(() => Effect.die("unexpected"));
  const policy = await Effect.runPromise(
    readWorkspacePolicy(
      [{ destination: { ...target, projectId: unsafe }, request: { projectId: unsafe } }],
      { read },
    ),
  );
  expect(read).not.toHaveBeenCalled();
  expect(policy.required.get(target.id)).toEqual(["project MEMORY.md"]);
});
