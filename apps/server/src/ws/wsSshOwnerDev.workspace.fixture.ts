import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { expect, vi } from "vitest";

import type { SshOwnerClientOwner } from "../ssh/sshOwnerClient.client.ts";
import type { WorkspaceRuntimeShape } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import { WorkspacePathsLive } from "../workspace/Layers/WorkspacePaths.ts";
import type { SelectedGuardedWorkspaceWrite } from "./wsSshOwner.workspace.guarded.ts";
import { withWsSshOwnerDevWorkspace } from "./wsSshOwner.workspace.ts";

/** Shared setup for the selected normal-dev SSH workspace tests. */
export const executionTargetId = "ssh:host=rust-ssh-owner-dev&auth=ssh-key&transport=direct-ssh";
export const cwd = "/fixture/picker's folders; literal";
export const fixture = { executionTargetId, cwd };
const pathsLayer = WorkspacePathsLive.pipe(Layer.provide(NodeServices.layer));

export async function setup(guardedWrite?: SelectedGuardedWorkspaceWrite) {
  const fallback = vi.fn(() => Effect.die("unexpected default workspace operation"));
  const listDirectory = vi.fn<SshOwnerClientOwner["listSshOwnerWorkspaceDirectory"]>();
  const readFile = vi.fn<SshOwnerClientOwner["readSshOwnerWorkspaceFile"]>();
  const snapshotDirectory = vi.fn<SshOwnerClientOwner["snapshotSshOwnerWorkspaceDirectory"]>();
  const index = vi.fn<SshOwnerClientOwner["indexSshOwnerWorkspace"]>();
  const search = vi.fn<SshOwnerClientOwner["searchSshOwnerWorkspaceContents"]>();
  const write = vi.fn<SshOwnerClientOwner["writeSshOwnerWorkspaceFile"]>();
  const owner = {
    writeSshOwnerWorkspaceFile: write,
    indexSshOwnerWorkspace: index,
    searchSshOwnerWorkspaceContents: search,
    listSshOwnerWorkspaceDirectory: listDirectory,
    readSshOwnerWorkspaceFile: readFile,
    snapshotSshOwnerWorkspaceDirectory: snapshotDirectory,
  } as unknown as SshOwnerClientOwner;
  const acquireOwner = vi.fn(async (targetId: string) => {
    expect(targetId).toBe(executionTargetId);
    return owner;
  });
  const original: WorkspaceRuntimeShape = {
    files: {
      listDirectory: fallback,
      readFilePreview: fallback,
      readFileRange: fallback,
      writeFile: fallback,
    },
    search: { searchEntries: fallback, searchFileContents: fallback },
    watch: { watchDirectory: fallback },
  };
  const runtime = await Effect.runPromise(
    withWsSshOwnerDevWorkspace(original, {
      targetId: executionTargetId,
      workspaceRoot: cwd,
      ...(guardedWrite ? { guardedWrite } : {}),
      withOwner: async (targetId, use) => use(await acquireOwner(targetId)),
    }).pipe(Effect.provide(pathsLayer)),
  );
  return {
    runtime,
    withOwner: acquireOwner,
    fallback,
    listDirectory,
    readFile,
    snapshotDirectory,
    index,
    search,
    write,
  };
}

export const failure = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.flip(effect));
