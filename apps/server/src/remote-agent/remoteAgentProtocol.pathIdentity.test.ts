import { expect, it } from "vitest";
import { decodeDelimitedFrame, encodeDelimitedFrame } from "./remoteAgentProtocol.codec.ts";
import type { RemoteAgentFrame } from "./remoteAgentProtocol.ts";

it.each([" leading/file ", "tab\tname", "line\nbreak", " "])(
  "preserves %j in directory entries and watch requests",
  (path) => {
    const frames: RemoteAgentFrame[] = [
      {
        type: "listDirectoryResponse",
        value: {
          requestId: "list",
          operationId: "operation",
          terminal: true,
          entries: [{ path, isDirectory: true, isFile: false, sizeBytes: 0 }],
          errorCode: "",
          errorMessage: "",
        },
      },
      {
        type: "workspaceWatchStartRequest",
        value: {
          requestId: "watch",
          subscriptionId: "subscription",
          workspaceHandle: "workspace",
          path,
        },
      },
    ];
    for (const frame of frames) {
      expect(decodeDelimitedFrame(encodeDelimitedFrame(frame))).toEqual(frame);
    }
  },
);

it("round-trips an escaped non-UTF-8 entry and a preview's host write verdict (E4a)", () => {
  const frames: RemoteAgentFrame[] = [
    {
      type: "listDirectoryResponse",
      value: {
        requestId: "list",
        operationId: "operation",
        terminal: true,
        entries: [
          {
            path: "docs/caf\\xE9.txt",
            isDirectory: false,
            isFile: true,
            sizeBytes: 3,
            nameNotUtf8: true,
          },
        ],
        errorCode: "",
        errorMessage: "",
      },
    },
    {
      type: "readFileResponse",
      value: {
        requestId: "read",
        operationId: "operation",
        terminal: true,
        bytes: new Uint8Array([104, 105]),
        totalBytes: 2,
        truncated: false,
        errorCode: "",
        errorMessage: "",
        fileWritable: false,
        folderWritable: true,
      },
    },
  ];
  for (const frame of frames) {
    expect(decodeDelimitedFrame(encodeDelimitedFrame(frame))).toEqual(frame);
  }
  // An older agent's reply carries neither field, so nothing is claimed.
  const legacy = decodeDelimitedFrame(
    encodeDelimitedFrame({
      type: "readFileResponse",
      value: {
        requestId: "read",
        operationId: "operation",
        terminal: true,
        bytes: new Uint8Array(),
        totalBytes: 0,
        truncated: false,
        errorCode: "",
        errorMessage: "",
      },
    }),
  );
  expect(legacy.type === "readFileResponse" && legacy.value.fileWritable).toBe(undefined);
});
