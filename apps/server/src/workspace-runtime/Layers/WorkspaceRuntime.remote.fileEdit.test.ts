import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { RemoteAgentReadFileResponse } from "../../remote-agent/remoteAgentProtocol.ts";
import type { RemoteAgentWorkspaceClient } from "../../remote-agent/remoteAgentWorkspaceClient.ts";
import { makeRemoteWorkspaceRuntime } from "./WorkspaceRuntime.remote.ts";

const CHUNK = 512 * 1024;

function client(
  read: (offset: number) => Partial<RemoteAgentReadFileResponse>,
  entries: ReadonlyArray<Record<string, unknown>> = [],
): RemoteAgentWorkspaceClient {
  return {
    connection: { supportsCapability: (name: string) => name === "workspace.write" },
    openWorkspace: async () => ({
      requestId: "open",
      workspaceHandle: "workspace",
      accepted: true,
      errorCode: "",
      errorMessage: "",
    }),
    readFile: async ({ offset }: { offset: number }) => ({
      requestId: "read",
      operationId: "operation",
      terminal: true,
      bytes: new TextEncoder().encode("text"),
      totalBytes: 4,
      truncated: false,
      errorCode: "",
      errorMessage: "",
      ...read(offset),
    }),
    listDirectory: async () => entries,
  } as unknown as RemoteAgentWorkspaceClient;
}

const preview = (agent: RemoteAgentWorkspaceClient, relativePath = "notes/My Notes ü.txt") =>
  Effect.runPromise(
    makeRemoteWorkspaceRuntime({ resolve: async () => agent }).files.readFilePreview({
      executionTargetId: "ssh:host=dev&transport=agent",
      cwd: "/remote/project",
      relativePath,
    }),
  );

describe("remote agent file edit capability (E4a)", () => {
  it("keeps tricky names editable when the host can write them", async () => {
    const read = await preview(client(() => ({ fileWritable: true, folderWritable: true })));
    expect(read.edit).toMatchObject({ mode: "guarded" });
    expect(
      (
        await preview(
          client(() => ({})),
          "a $(x) `id`.txt",
        )
      ).edit,
    ).toMatchObject({
      mode: "guarded",
    });
  });

  it.each([
    [{ fileWritable: false, folderWritable: true }, "fileNotWritable"],
    [{ fileWritable: true, folderWritable: false }, "folderNotWritable"],
  ] as const)("reports the agent's host check %j as %s", async (access, reason) => {
    expect((await preview(client(() => access))).edit).toEqual({
      mode: "readOnly",
      maxBytes: 0,
      reason,
    });
  });

  it("keeps the whole-file verdict across a chunked read", async () => {
    const big = new Uint8Array(CHUNK).fill(97);
    const agent = client((offset) =>
      offset === 0
        ? { bytes: big, totalBytes: CHUNK + 1, truncated: true, fileWritable: false }
        : { bytes: Uint8Array.of(97), totalBytes: CHUNK + 1, truncated: false },
    );
    expect((await preview(agent)).edit).toMatchObject({ reason: "fileNotWritable" });
  });

  it("marks reserved names read only", async () => {
    expect(
      (
        await preview(
          client(() => ({})),
          "docs/.bigbud-lock-1",
        )
      ).edit,
    ).toMatchObject({
      mode: "readOnly",
      reason: "unsupportedTarget",
    });
  });

  it("lists an undecodable name with its flag", async () => {
    const agent = client(
      () => ({}),
      [
        {
          path: "docs/caf\\xE9.txt",
          isDirectory: false,
          isFile: true,
          sizeBytes: 1,
          nameNotUtf8: true,
        },
        { path: "docs/plain.txt", isDirectory: false, isFile: true, sizeBytes: 1 },
      ],
    );
    const listed = await Effect.runPromise(
      makeRemoteWorkspaceRuntime({ resolve: async () => agent }).files.listDirectory({
        executionTargetId: "ssh:host=dev&transport=agent",
        cwd: "/remote/project",
        relativePath: "docs",
      }),
    );
    expect(listed.entries).toEqual([
      { path: "docs/caf\\xE9.txt", kind: "file", parentPath: "docs", nameNotUtf8: true },
      { path: "docs/plain.txt", kind: "file", parentPath: "docs" },
    ]);
  });
});
