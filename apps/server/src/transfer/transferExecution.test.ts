import { describe, expect, it, vi } from "vitest";

import type { TransferSnapshot } from "@bigbud/contracts/transfer/transfer.schema.ts";
import type { RemoteAgentFrame } from "../remote-agent/remoteAgentProtocol.ts";
import type { RemoteAgentTransferFrame } from "../remote-agent/remoteAgentProtocol.transfer.ts";
import type { TransferAgentLane } from "./transferLane.ts";
import { preservePublishedMetadata, toPublished } from "./transferExecution.paths.ts";
import { runTransferExecution } from "./transferExecution.ts";
import { cancelExecution, pauseExecution } from "./transferExecution.control.ts";
import { makeResolvedTransferSpec } from "./transferResolvedSpec.ts";

const transferId = "33".repeat(16);
const idBytes = Buffer.from(transferId, "hex");
const transferSnapshot: TransferSnapshot = {
  transferId,
  state: "queued",
  bytesDone: 0,
  bytesTotal: 0,
  filesDone: 0,
  filesTotal: 0,
  savedByDelta: 0,
  warnings: [],
  published: [],
};

function frameFileResult(index = 0): RemoteAgentTransferFrame {
  return {
    type: "transferFileResult",
    value: {
      transferId: idBytes,
      index,
      state: 1,
      errorCode: "",
      literalBytes: 3,
      matchedBytes: 0,
    },
  };
}

function makeLane(
  role: "sender" | "receiver",
  log: string[],
  options: {
    readonly commitAckLost?: boolean;
    readonly statusState?: number;
    readonly commitError?: string;
    readonly manifestKind?: number;
  } = {},
): TransferAgentLane {
  const id = new Uint8Array(16).fill(role === "sender" ? 0x11 : 0x22);
  const manifest: RemoteAgentTransferFrame = {
    type: "transferManifest",
    value: {
      transferId: id,
      seq: 0,
      entries: [
        {
          index: 0,
          relativePath: new TextEncoder().encode("source.txt"),
          kind: options.manifestKind ?? 1,
          size: 3,
          mode: 0,
          mtimeNs: 0n,
          linkTarget: new Uint8Array(),
          skip: 0,
        },
      ],
      last: true,
      manifestDigest: new Uint8Array(32),
    },
  };
  const delta: RemoteAgentTransferFrame = {
    type: "transferDelta",
    value: {
      transferId: id,
      index: 0,
      seq: 0,
      ops: [{ kind: "literal", literal: new Uint8Array([1, 2, 3]) }],
      last: true,
      fileSha256: new Uint8Array(32),
      sourceChanged: false,
    },
  };
  const incomingFrames =
    role === "sender"
      ? [manifest, delta]
      : [
          { type: "transferCredit", value: { transferId: id, bytes: 3 } } as const,
          frameFileResult(),
        ];
  let commitRequests = 0;
  const request = vi.fn(async (frame: RemoteAgentFrame) => {
    let response: RemoteAgentFrame;
    if (frame.type === "workspaceOpenRequest") {
      log.push(`${role}:workspace:${frame.value.root}`);
      response = {
        type: "workspaceOpenResponse",
        value: {
          requestId: frame.value.requestId,
          workspaceHandle: frame.value.workspaceHandle,
          accepted: true,
          errorCode: "",
          errorMessage: "",
        },
      };
    } else if (frame.type === "transferOpenRequest") {
      log.push(`${role}:open:${frame.value.role}`);
      response = {
        type: "transferOpenResponse",
        value: {
          requestId: frame.value.requestId,
          transferId: frame.value.transferId,
          errorCode: "",
          errorMessage: "",
          stagingRoot: new TextEncoder().encode("/workspace/.bigbud-xfer"),
        },
      };
    } else if (frame.type === "transferStatusRequest") {
      log.push(`${role}:status`);
      response = {
        type: "transferStatusResponse",
        value: {
          requestId: frame.value.requestId,
          transferId: frame.value.transferId,
          state: options.statusState ?? 4,
          errorCode: "",
          errorMessage: "",
        },
      };
    } else if (frame.type === "transferControlRequest") {
      log.push(`${role}:control:${frame.value.action}`);
      if (frame.value.action === 3 && options.commitAckLost && commitRequests++ === 0) {
        throw new Error("commit acknowledgement dropped");
      }
      response = {
        type: "transferControlResponse",
        value: {
          requestId: frame.value.requestId,
          transferId: frame.value.transferId,
          state: frame.value.action === 3 ? 4 : 5,
          published:
            frame.value.action === 3
              ? [
                  {
                    index: 0,
                    relativePath: new TextEncoder().encode("file.txt"),
                    renamed: false,
                  },
                ]
              : [],
          errorCode: options.commitError ?? "",
          errorMessage: "",
        },
      };
    } else {
      throw new Error(`Unexpected request ${frame.type}`);
    }
    return response;
  }) as unknown as TransferAgentLane["request"];
  return {
    hello: { capabilities: [] } as unknown as TransferAgentLane["hello"],
    incoming: {
      async *[Symbol.asyncIterator]() {
        yield* incomingFrames;
      },
    },
    request,
    send: async (frame) => {
      if (frame.type === "transferManifest" || frame.type === "transferDelta") {
        log.push(`${role}:relay:${frame.type}`);
      }
    },
    close: async () => {
      log.push(`${role}:close`);
    },
  };
}

const resolvedSpec = (placement: "tree" | "terminalStaging" = "tree") =>
  makeResolvedTransferSpec({
    transferId,
    direction: "upload",
    kind: "agent",
    sources: [{ kind: "local", paths: ["/tmp/source.txt"] }],
    destination: {
      kind: "workspace",
      executionTargetId: "target-a",
      workspaceRoot: "/workspace",
      relativePaths: ["destination"],
    },
    placement,
  });

function callbacks(log: string[], published: unknown[], progress: unknown[]) {
  return {
    transition: async (event: { readonly type: string }) => {
      log.push(`state:${event.type}`);
    },
    progress: async (sample: unknown) => {
      progress.push(sample);
      return transferSnapshot;
    },
    publish: async (entries: unknown) => {
      published.push(...(entries as unknown[]));
    },
    lanes: () => undefined,
  };
}

describe("runTransferExecution", () => {
  it("preserves persisted kinds when reconciling a committed transfer after restart", () => {
    const response = {
      type: "transferControlResponse",
      value: {
        requestId: "request",
        transferId: idBytes,
        state: 4,
        published: [
          {
            index: 0,
            relativePath: new TextEncoder().encode("file.txt"),
            renamed: false,
          },
        ],
        errorCode: "",
        errorMessage: "",
      },
    } as const;
    const published = toPublished(response, "/workspace/destination", new Map());
    expect(
      preservePublishedMetadata(published, [
        {
          sourcePath: "source.txt",
          destinationPath: "/workspace/destination/file.txt",
          renamed: false,
          kind: "file",
        },
      ]),
    ).toEqual([
      {
        sourcePath: "source.txt",
        destinationPath: "/workspace/destination/file.txt",
        renamed: false,
        kind: "file",
      },
    ]);
  });

  it("opens the receiver before the sender, relays the retained manifest, and commits", async () => {
    const log: string[] = [];
    const published: unknown[] = [];
    const progress: unknown[] = [];
    const receiver = makeLane("receiver", log);
    const sender = makeLane("sender", log);
    await runTransferExecution({
      spec: resolvedSpec(),
      resume: false,
      proxy: { openDedicated: vi.fn() },
      laneFactory: {
        local: async () => sender,
        remote: async () => {
          log.push("open:receiver-lane");
          return receiver;
        },
      },
      callbacks: callbacks(log, published, progress),
    });
    expect(log.indexOf("receiver:open:2")).toBeLessThan(log.indexOf("sender:open:1"));
    expect(log).toContain("receiver:relay:transferManifest");
    expect(log).toContain("receiver:relay:transferDelta");
    expect(log).toContain("receiver:control:3");
    expect(log).toContain("state:commitAcknowledged");
    expect(published).toEqual([
      {
        sourcePath: "source.txt",
        destinationPath: "/workspace/destination/file.txt",
        renamed: false,
        kind: "file",
      },
    ]);
    expect(progress.length).toBeGreaterThan(1);
  });

  it("uses the manifest kind when publishing a committed directory", async () => {
    const log: string[] = [];
    const published: unknown[] = [];
    const receiver = makeLane("receiver", log);
    const sender = makeLane("sender", log, { manifestKind: 2 });
    await runTransferExecution({
      spec: resolvedSpec(),
      resume: false,
      proxy: { openDedicated: vi.fn() },
      laneFactory: { local: async () => sender, remote: async () => receiver },
      callbacks: callbacks(log, published, []),
    });
    expect(published).toEqual([
      {
        sourcePath: "source.txt",
        destinationPath: "/workspace/destination/file.txt",
        renamed: false,
        kind: "directory",
      },
    ]);
  });

  it("reconciles a lost COMMIT acknowledgement against committed receiver status", async () => {
    const log: string[] = [];
    const published: unknown[] = [];
    const receiver = makeLane("receiver", log, { commitAckLost: true, statusState: 4 });
    const sender = makeLane("sender", log);
    await runTransferExecution({
      spec: resolvedSpec(),
      resume: false,
      proxy: { openDedicated: vi.fn() },
      laneFactory: { local: async () => sender, remote: async () => receiver },
      callbacks: callbacks(log, published, []),
    });
    expect(log).toContain("receiver:status");
    expect(log.filter((entry) => entry === "receiver:control:3")).toHaveLength(2);
    expect(log).toContain("state:commitOutcomeUnknown");
    expect(log).toContain("state:statusCommitted");
    expect(published).toHaveLength(1);
  });

  it.each([
    [4, "", "statusCommitted"],
    [3, "", "statusCommitted"],
    [1, "", "statusUnknown"],
    [3, "INVALID_ARGUMENT", "statusUnknown"],
    [4, "TRANSFER_UNKNOWN", "statusUnknown"],
  ] as const)(
    "reconciles cold receiver status %i and receipt error '%s' without opening the sender",
    async (statusState, commitError, event) => {
      const log: string[] = [];
      const sender = vi.fn(async () => makeLane("sender", log));
      const warnings = [
        { code: "UNSAFE_SYMLINK", entryPath: "docs/link", message: "Skipped unsafe link." },
      ];
      const publish = vi.fn(async () => {});
      await runTransferExecution({
        initialSnapshot: { ...transferSnapshot, warnings },
        spec: resolvedSpec(),
        resume: true,
        reconcileUnknown: true,
        proxy: { openDedicated: vi.fn() },
        laneFactory: {
          local: sender,
          remote: async () => makeLane("receiver", log, { statusState, commitError }),
        },
        callbacks: { ...callbacks(log, [], []), publish },
      });
      if (event === "statusCommitted")
        expect(publish).toHaveBeenCalledWith(expect.any(Array), true, warnings);
      else expect(publish).not.toHaveBeenCalled();
      expect(log).toContain(`state:${event}`);
      expect(sender).not.toHaveBeenCalled();
    },
  );

  it("pauses both lane sessions and cancels the receiver stage before the sender", async () => {
    const pauseLog: string[] = [];
    const receiver = makeLane("receiver", pauseLog);
    const sender = makeLane("sender", pauseLog);
    const lanes = {
      receiver,
      sender,
      abort: new AbortController(),
      transferId: idBytes,
    };
    await pauseExecution(lanes);
    expect(pauseLog).toContain("receiver:control:1");
    expect(pauseLog).toContain("sender:control:1");
    expect(lanes.abort.signal.aborted).toBe(true);

    const cancelLog: string[] = [];
    const cancelled = await cancelExecution({
      ...lanes,
      receiver: makeLane("receiver", cancelLog),
      sender: makeLane("sender", cancelLog),
      abort: new AbortController(),
    });
    expect(cancelled).toBe(true);
    expect(cancelLog.indexOf("receiver:control:4")).toBeLessThan(
      cancelLog.indexOf("sender:control:4"),
    );
  });
});
