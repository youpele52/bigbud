import { describe, expect, it } from "vitest";

import { RemoteAgentConnectionError } from "./remoteAgentConnection.ts";
import type { RemoteAgentFrame } from "./remoteAgentProtocol.ts";
import { makeRemoteAgentPatchPort } from "./remoteAgentWorkspaceClient.patch.ts";
import type { RemoteAgentWorkspaceClient } from "./remoteAgentWorkspaceClient.ts";

function client(answer: (frame: RemoteAgentFrame) => Promise<RemoteAgentFrame>) {
  return {
    connection: {
      supportsCapability: () => true,
      request: (frame: RemoteAgentFrame) => answer(frame),
    },
  } as unknown as RemoteAgentWorkspaceClient;
}

const response = (requestId: string, fields: Record<string, unknown>): RemoteAgentFrame =>
  ({
    type: "writePatchResponse",
    value: {
      requestId,
      operationId: "save-1",
      uploadId: "u1",
      state: 1,
      received: 0,
      composed: 0,
      errorCode: "",
      errorMessage: "",
      currentSha256: "",
      resultSha256: "",
      inPlace: false,
      ...fields,
    },
  }) as RemoteAgentFrame;

describe("remote agent patch port (E4c)", () => {
  it("maps agent error codes to the driver's refusals", async () => {
    const codes: Record<string, string> = {
      WRITE_CONFLICT: "conflict",
      UPLOAD_OUT_OF_ORDER: "outOfOrder",
      INSUFFICIENT_SPACE: "insufficientSpace",
      FILE_NOT_WRITABLE: "fileNotWritable",
      UNKNOWN_OUTCOME: "outcomeUnknown",
      PATCH_INVALID: "invalid",
    };
    for (const [errorCode, refusal] of Object.entries(codes)) {
      const port = makeRemoteAgentPatchPort({
        resolve: async () =>
          client(async (frame) =>
            response((frame.value as { requestId: string }).requestId, {
              errorCode,
              received: 7,
              currentSha256: "c".repeat(64),
            }),
          ),
        open: async () => "workspace-1",
        path: "notes.txt",
        operationId: "save-1",
        binding: {
          baseSha256: "a".repeat(64),
          baseSize: 1,
          resultSha256: "b".repeat(64),
          resultSize: 2,
          edits: [],
        },
      });
      expect(await port.compose("u1")).toMatchObject({ refusal, received: 7 });
    }
  });

  it("reconnects and reopens the workspace after a lost connection", async () => {
    let connections = 0;
    let opens = 0;
    const port = makeRemoteAgentPatchPort({
      resolve: async () => {
        connections += 1;
        const first = connections === 1;
        return client(async (frame) => {
          if (first) throw new RemoteAgentConnectionError("closed");
          return response((frame.value as { requestId: string }).requestId, {
            state: 3,
            composed: 2,
          });
        });
      },
      open: async () => {
        opens += 1;
        return `workspace-${opens}`;
      },
      path: "notes.txt",
      operationId: "save-1",
      binding: {
        baseSha256: "a".repeat(64),
        baseSize: 1,
        resultSha256: "b".repeat(64),
        resultSize: 2,
        edits: [],
      },
    });
    const lost = await port.compose("u1").catch((error: unknown) => error);
    expect(port.isTransient(lost)).toBe(true);
    expect(await port.compose("u1")).toMatchObject({ state: "composed", composed: 2 });
    expect([connections, opens]).toEqual([2, 2]);
  });
});
