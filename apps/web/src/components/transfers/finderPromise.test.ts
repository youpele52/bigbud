import { afterEach, expect, it, vi } from "vitest";
import { canStartFinderDrag, dragRemoteItemToFinder, finderDragRowRect } from "./finderPromise";
const m = vi.hoisted(() => ({
  start: vi.fn(),
  subscribe: vi.fn(),
  stop: vi.fn(),
  grant: vi.fn(),
  record: vi.fn(),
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
      recordFinderDelivery: m.record,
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
  // The in-app entry rides on the same drag, so a drop on the composer attaches the remote path.
  expect(begin).toHaveBeenCalledWith("ssh:fixture", "note.txt", "file", {
    path: "/workspace/docs/note.txt",
    workspaceRoot: "/workspace",
  });
  expect(m.start).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
});
it("sends where the dragged row is, so the native drag shows that row", async () => {
  const begin = vi.fn(async () => null);
  vi.stubGlobal("window", {
    desktopBridge: { transferBeginFinderDrop: begin, transferFinishFinderDrop: vi.fn() },
  });
  const row = {
    getBoundingClientRect: () => ({ x: 12, y: 340.5, width: 248, height: 24, top: 340.5 }),
  } as unknown as Element;
  const rowRect = finderDragRowRect(row);
  expect(rowRect).toEqual({ x: 12, y: 340.5, width: 248, height: 24 });
  await dragRemoteItemToFinder(
    "ssh:fixture",
    "/workspace",
    "note.txt",
    "note.txt",
    "file",
    rowRect,
  );
  expect(begin).toHaveBeenCalledExactlyOnceWith("ssh:fixture", "note.txt", "file", {
    path: "/workspace/note.txt",
    workspaceRoot: "/workspace",
    rowRect,
  });
});
it.each(["file", "directory"] as const)(
  "hands only a signed complete %s to the local Finder promise",
  async (kind) => {
    const prepared = { id: "one-drop", path: "/fixture/stage", grant: { operation: "download" } };
    const delivery = { destinationPath: "/Desktop/item" };
    const finish = vi.fn(async () => delivery);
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
    expect(m.record).toHaveBeenCalledExactlyOnceWith(delivery);
    expect(finish).toHaveBeenCalledBefore(m.record);
    expect(m.stop).toHaveBeenCalledOnce();
    expect(m.toast).not.toHaveBeenCalled();
  },
);
it("keeps the HTML drag while a Finder drop from this window is still downloading", async () => {
  const prepared = { id: "one-drop", path: "/fixture/stage", grant: { operation: "download" } };
  vi.stubGlobal("window", {
    desktopBridge: {
      transferBeginFinderDrop: async () => prepared,
      transferFinishFinderDrop: vi.fn(async () => ({ destinationPath: "/Desktop/item" })),
    },
  });
  const id = "22".repeat(16);
  let inspect: ((snapshot: object) => void) | undefined;
  m.start.mockResolvedValue(id);
  m.grant.mockResolvedValue({ transferId: id });
  m.subscribe.mockImplementation((listen) => ((inspect = listen), m.stop));
  expect(canStartFinderDrag("item")).toBe(true);
  const drop = dragRemoteItemToFinder("ssh:fixture", "/workspace", "item", "item", "file");
  await vi.waitFor(() => expect(inspect).toBeDefined());
  expect(canStartFinderDrag("other.txt")).toBe(false);
  inspect!({
    transferId: id,
    state: "done",
    published: [{ destinationPath: `${prepared.path}/item` }],
  });
  await drop;
  expect(canStartFinderDrag("other.txt")).toBe(true);
});
it("allows the next Finder drag once a drop has failed", async () => {
  vi.stubGlobal("window", {
    desktopBridge: {
      transferBeginFinderDrop: async () => ({ id: "one-drop", path: "/fixture/stage", grant: {} }),
      transferFinishFinderDrop: vi.fn(async () => null),
    },
  });
  m.start.mockRejectedValue(new Error("The host refused the download."));
  await dragRemoteItemToFinder("ssh:fixture", "/workspace", "item", "item", "file");
  expect(m.toast).toHaveBeenCalledOnce();
  expect(m.record).not.toHaveBeenCalled();
  expect(canStartFinderDrag("item")).toBe(true);
});
it("retries a failed history update without repeating or cancelling successful delivery", async () => {
  const id = "33".repeat(16);
  const prepared = { id: "one-drop", path: "/fixture/stage", grant: {} };
  const delivery = { transferId: id, destinationPath: "/Desktop/item 2" };
  const finish = vi.fn(async () => delivery);
  vi.stubGlobal("window", {
    desktopBridge: {
      transferBeginFinderDrop: async () => prepared,
      transferFinishFinderDrop: finish,
    },
  });
  m.start.mockResolvedValue(id);
  m.grant.mockResolvedValue({ transferId: id });
  m.subscribe.mockImplementation((inspect) => {
    inspect({
      transferId: id,
      state: "done",
      published: [{ destinationPath: `${prepared.path}/item` }],
    });
    return m.stop;
  });
  m.record.mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce({});
  await dragRemoteItemToFinder("ssh:fixture", "/workspace", "item", "item", "file");
  const notice = m.toast.mock.calls[0]?.[0];
  expect(notice).toMatchObject({ type: "warning", actionProps: { children: "Retry" } });
  notice.actionProps.onClick();
  await vi.waitFor(() => expect(m.record.mock.calls).toEqual([[delivery], [delivery]]));
  expect(finish).toHaveBeenCalledOnce();
  expect(m.cancel).not.toHaveBeenCalled();
});
it.each(["a:b.txt", "a\\b.txt", "a".repeat(256), "..", ""])(
  "keeps the HTML drag for %j, a name macOS cannot store",
  (name) => {
    expect(canStartFinderDrag(name)).toBe(false);
  },
);
it("stops cancelling the HTML drag once the desktop app says the Finder drag is unavailable", async () => {
  vi.resetModules();
  const fresh = await import("./finderPromise");
  vi.stubGlobal("window", {
    desktopBridge: {
      transferBeginFinderDrop: async () => {
        throw new Error('Finder drag is unavailable. Use "Save to" instead.');
      },
      transferFinishFinderDrop: vi.fn(),
    },
  });
  expect(fresh.canStartFinderDrag("note.txt")).toBe(true);
  await fresh.dragRemoteItemToFinder("ssh:fixture", "/workspace", "note.txt", "note.txt", "file");
  expect(m.toast).toHaveBeenCalledOnce();
  expect(fresh.canStartFinderDrag("note.txt")).toBe(false);
});
it.each([
  'A Finder download from this window is still starting. Try again in a moment, or use "Save to".',
  'This item cannot be dragged to Finder. Use "Save to" instead.',
])("keeps the Finder drag for later items after the refusal %j", async (message) => {
  vi.resetModules();
  const fresh = await import("./finderPromise");
  let refuse: ((error: Error) => void) | undefined;
  vi.stubGlobal("window", {
    desktopBridge: {
      transferBeginFinderDrop: () => new Promise((_resolve, reject) => (refuse = reject)),
      transferFinishFinderDrop: vi.fn(),
    },
  });
  const drag = fresh.dragRemoteItemToFinder("ssh:fixture", "/workspace", "a.txt", "a.txt", "file");
  // While the desktop app is still deciding, a second drag keeps its HTML drag.
  expect(fresh.canStartFinderDrag("b.txt")).toBe(false);
  refuse!(new Error(message));
  await drag;
  expect(m.toast).toHaveBeenCalledOnce();
  expect(fresh.canStartFinderDrag("b.txt")).toBe(true);
});
it("allows the next Finder drag once a drag ended without a drop", async () => {
  vi.resetModules();
  const fresh = await import("./finderPromise");
  vi.stubGlobal("window", {
    desktopBridge: { transferBeginFinderDrop: async () => null, transferFinishFinderDrop: vi.fn() },
  });
  await fresh.dragRemoteItemToFinder("ssh:fixture", "/workspace", "a.txt", "a.txt", "file");
  expect(m.toast).not.toHaveBeenCalled();
  expect(fresh.canStartFinderDrag("a.txt")).toBe(true);
});
