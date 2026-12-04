import { afterEach, expect, it, vi } from "vitest";
import { dragRemoteItemToFinder } from "./finderPromise";
const m = vi.hoisted(() => ({
  start: vi.fn(),
  subscribe: vi.fn(),
  stop: vi.fn(),
  grant: vi.fn(),
  cancel: vi.fn(),
  list: vi.fn(),
  toast: vi.fn(),
}));
vi.mock("../../rpc/wsRpcClient", () => ({
  getWsRpcClient: () => ({
    transfers: {
      start: m.start,
      subscribe: m.subscribe,
      getPublishedGrant: m.grant,
      list: m.list,
      cancel: m.cancel,
    },
  }),
}));
vi.mock("../ui/toast", () => ({ toastManager: { add: m.toast } }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
it("never requests remote bytes before Finder accepts the drop", async () => {
  const begin = vi.fn(async () => null),
    finish = vi.fn();
  vi.stubGlobal("window", {
    desktopBridge: { transferBeginFinderDrop: begin, transferFinishFinderDrop: finish },
  });
  await dragRemoteItemToFinder("ssh:fixture", "/workspace", "docs/note.txt", "note.txt", "file");
  expect(begin).toHaveBeenCalledWith("ssh:fixture", "note.txt", "file");
  expect(m.start).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
});
it.each(["file", "directory"] as const)(
  "hands only a signed complete %s to the local Finder promise",
  async (kind) => {
    const prepared = { id: "one-drop", path: "/fixture/stage", grant: { operation: "download" } };
    const finish = vi.fn(async () => true);
    vi.stubGlobal("window", {
      desktopBridge: {
        transferBeginFinderDrop: async () => prepared,
        transferFinishFinderDrop: finish,
      },
    });
    const id = "11".repeat(16),
      path = `${prepared.path}/item`,
      receipt = { transferId: id };
    m.start.mockResolvedValue(id);
    m.grant.mockResolvedValue(receipt);
    m.subscribe.mockImplementation((listen) => {
      listen({ transferId: "other", state: "done" });
      listen({ transferId: id, state: "running" });
      listen({ transferId: id, state: "done", published: [{ destinationPath: path }] });
      return m.stop;
    });
    await dragRemoteItemToFinder("ssh:fixture", "/workspace", "docs/item", "item", kind);
    expect(m.start).toHaveBeenCalledWith({
      sources: [
        {
          kind: "workspace",
          executionTargetId: "ssh:fixture",
          workspaceRoot: "/workspace",
          relativePath: "docs/item",
        },
      ],
      destination: { kind: "local", path: prepared.path },
      destinationGrant: prepared.grant,
      sourceGrants: [],
      placement: "tree",
    });
    expect(m.grant).toHaveBeenCalledWith({ transferId: id, destinationPath: path });
    expect(finish).toHaveBeenCalledWith(prepared.id, receipt);
    expect(m.stop).toHaveBeenCalledOnce();
    expect(m.toast).not.toHaveBeenCalled();
  },
);
