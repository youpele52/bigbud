import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { describe, expect, it, vi } from "vitest";

import type { SshOwnerClientOwner } from "../ssh/sshOwnerClient.client.ts";
import { SshOwnerClientOwnerError } from "../ssh/sshOwnerClient.codec.wire.ts";
import type { WorkspaceRuntimeShape } from "../workspace-runtime/Services/WorkspaceRuntime.ts";
import { WorkspacePathsLive } from "../workspace/Layers/WorkspacePaths.ts";
import { failure } from "./wsSshOwnerDev.workspace.fixture.ts";
import { WHOLE_MACHINE_SEARCH_TIMEOUT_DETAIL } from "./wsSshOwner.workspace.search.ts";
import { withWsSshOwnerWorkspace } from "./wsSshOwner.workspace.ts";

const executionTargetId = "ssh:host=box&transport=direct-ssh";
const pathsLayer = WorkspacePathsLive.pipe(Layer.provide(NodeServices.layer));

async function setup() {
  const fallback = vi.fn(() => Effect.die("unexpected default workspace operation"));
  const index = vi.fn<SshOwnerClientOwner["indexSshOwnerWorkspace"]>();
  const owner = { indexSshOwnerWorkspace: index } as unknown as SshOwnerClientOwner;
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
  // Like production: every request is served at its own root, `/` included.
  const runtime = await Effect.runPromise(
    withWsSshOwnerWorkspace(original, (input) => ({
      targetId: executionTargetId,
      workspaceRoot: input.cwd,
      withOwner: async (_targetId, use) => use(owner),
    })).pipe(Effect.provide(pathsLayer)),
  );
  const search = (cwd: string) =>
    runtime.search.searchEntries({ executionTargetId, cwd, query: "hosts", limit: 10 });
  return { index, search };
}

describe("Direct SSH file-name search at the remote root", () => {
  it("returns a whole-machine walk's partial index as truncated results", async () => {
    const { index, search } = await setup();
    index.mockResolvedValue({
      entries: [
        { path: "etc", directory: true },
        { path: "etc/hosts", directory: false },
      ],
      truncated: true,
    });
    expect(await Effect.runPromise(search("/"))).toEqual({
      entries: [expect.objectContaining({ path: "etc/hosts", kind: "file" })],
      truncated: true,
    });
    expect(index).toHaveBeenCalledWith({ executionTargetId, workspaceRoot: "/" });
  });

  it("explains an index the owner gave up on at / as a timeout, not an unreadable file", async () => {
    const { index, search } = await setup();
    index.mockRejectedValue(new SshOwnerClientOwnerError("workspaceReadFailed"));
    const error = await failure(search("/"));
    expect(error).toMatchObject({ cwd: "/", detail: WHOLE_MACHINE_SEARCH_TIMEOUT_DETAIL });
  });

  it("keeps the owner's own message for other roots and other failures", async () => {
    const { index, search } = await setup();
    index.mockRejectedValue(new SshOwnerClientOwnerError("workspaceReadFailed"));
    const project = await failure(search("/srv/app"));
    expect(project.detail).toBe(new SshOwnerClientOwnerError("workspaceReadFailed").message);
    index.mockRejectedValue(new SshOwnerClientOwnerError("workspacePathDenied"));
    const denied = await failure(search("/"));
    expect(denied.detail).toBe(new SshOwnerClientOwnerError("workspacePathDenied").message);
  });
});
