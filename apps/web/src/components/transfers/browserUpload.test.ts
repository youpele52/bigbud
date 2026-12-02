import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  begin: vi.fn(),
  uploadPart: vi.fn(),
  snapshots: [] as Array<Record<string, unknown>>,
  toast: vi.fn(),
}));

vi.mock("../../rpc/wsRpcClient", () => ({
  getWsRpcClient: () => ({
    transfers: {
      beginBrowserUpload: mocks.begin,
      uploadBrowserPart: mocks.uploadPart,
    },
  }),
}));
vi.mock("./transferStore", () => ({
  upsertTransferSnapshot: (snapshot: Record<string, unknown>) => mocks.snapshots.push(snapshot),
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toast } }));

import { uploadBrowserFiles } from "./browserUpload";
import { abortBrowserUpload } from "./browserUpload.sessions";

const transferId = "0123456789abcdef0123456789abcdef";
const destination = {
  executionTargetId: "remote-a",
  workspaceRoot: "/workspace/project",
  relativePath: "docs",
};

function fakeFile(name: string, size: number) {
  const slice = vi.fn((start: number, end: number) => ({
    arrayBuffer: async () => new ArrayBuffer(end - start),
  }));
  return { file: { name, size, slice } as unknown as File, slice };
}

describe("browser file uploads", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.snapshots = [];
    mocks.begin.mockResolvedValue(transferId);
    mocks.uploadPart.mockImplementation(async (input: { offset?: number; abort?: boolean }) => {
      if (input.abort) {
        return { transferId, nextOffset: input.offset ?? 0, complete: false, aborted: true };
      }
      const bytes = atob((input as { data: string }).data).length;
      const nextOffset = (input.offset ?? 0) + bytes;
      return {
        transferId,
        nextOffset,
        complete: nextOffset === 4 * 1024 * 1024 + 1,
        aborted: false,
      };
    });
    vi.stubGlobal("window", {
      location: { hostname: "127.0.0.1", origin: "http://127.0.0.1" },
      desktopBridge: undefined,
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("streams only <=4 MiB slices and records acknowledged progress", async () => {
    const size = 4 * 1024 * 1024 + 1;
    const { file, slice } = fakeFile("large.txt", size);
    await uploadBrowserFiles({ files: [file], destination });

    expect(mocks.begin).toHaveBeenCalledWith({
      filename: "large.txt",
      size,
      destination: { ...destination },
      placement: "tree",
    });
    expect(slice).toHaveBeenNthCalledWith(1, 0, 4 * 1024 * 1024);
    expect(slice).toHaveBeenNthCalledWith(2, 4 * 1024 * 1024, size);
    expect(mocks.uploadPart).toHaveBeenCalledTimes(2);
    const firstChunk = mocks.uploadPart.mock.calls[0]![0] as { data: string };
    const secondChunk = mocks.uploadPart.mock.calls[1]![0] as { data: string };
    expect(atob(firstChunk.data)).toHaveLength(4 * 1024 * 1024);
    expect(atob(secondChunk.data)).toHaveLength(1);
    expect(mocks.snapshots.at(-1)).toMatchObject({
      transferId,
      state: "done",
      bytesDone: size,
      bytesTotal: size,
      direction: "upload",
      activeFiles: [expect.objectContaining({ relativePath: "large.txt", bytesDone: size })],
    });
  });

  it("lets begin finalize an empty file without sending a part", async () => {
    const { file } = fakeFile("empty.txt", 0);
    await uploadBrowserFiles({ files: [file], destination });
    expect(mocks.begin).toHaveBeenCalledTimes(1);
    expect(mocks.uploadPart).not.toHaveBeenCalled();
    expect(mocks.snapshots.at(-1)).toMatchObject({ state: "done", bytesDone: 0, bytesTotal: 0 });
  });

  it("aborts an unfinished browser session when the user cancels", async () => {
    let releasePart!: (result: {
      transferId: string;
      nextOffset: number;
      complete: boolean;
      aborted: boolean;
    }) => void;
    mocks.uploadPart.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releasePart = resolve;
        }),
    );
    const { file } = fakeFile("large.txt", 4 * 1024 * 1024 + 1);
    const uploading = uploadBrowserFiles({ files: [file], destination });
    await vi.waitFor(() => expect(mocks.uploadPart).toHaveBeenCalledTimes(1));
    expect(abortBrowserUpload(transferId)).toBe(1);
    releasePart({
      transferId,
      nextOffset: 4 * 1024 * 1024,
      complete: false,
      aborted: false,
    });
    await uploading;
    expect(mocks.uploadPart).toHaveBeenLastCalledWith({ transferId, abort: true });
    expect(mocks.snapshots.at(-1)).toMatchObject({
      state: "cancelled",
      reason: "Upload cancelled",
    });
  });

  it("does not start browser uploads outside a local loopback web session", async () => {
    vi.stubGlobal("window", {
      location: { hostname: "remote.example", origin: "https://remote.example" },
      desktopBridge: undefined,
    });
    const { file } = fakeFile("file.txt", 1);
    await uploadBrowserFiles({ files: [file], destination });
    expect(mocks.begin).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        description: "No authenticated remote upload route is available; use the desktop app.",
      }),
    );
  });
});
