import { afterEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("electron", () => ({
  ipcRenderer: { invoke: (...args: unknown[]) => invoke(...args) },
}));

import { createFinderPromisePreload, withoutIpcInvokePrefix } from "./finderPromise.preload";

const PREFIXED =
  "Error invoking remote method 'transfer:begin-finder-drop': Error: Finder drag is unavailable. " +
  'Use "Save to" instead.';

describe("Finder drag preload errors", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    invoke.mockReset();
  });

  it("drops Electron's invoke prefix and keeps other errors as they are", () => {
    expect((withoutIpcInvokePrefix(new Error(PREFIXED)) as Error).message).toBe(
      'Finder drag is unavailable. Use "Save to" instead.',
    );
    const plain = new Error("Drag a remote file or folder from the Files panel.");
    expect(withoutIpcInvokePrefix(plain)).toBe(plain);
    expect(withoutIpcInvokePrefix("text")).toBe("text");
  });

  it.skipIf(process.platform !== "darwin")(
    "rejects with only the main process's message",
    async () => {
      vi.stubGlobal("document", new EventTarget());
      invoke.mockRejectedValue(new Error(PREFIXED));
      const bridge = createFinderPromisePreload();
      await expect(bridge.transferFinishFinderDrop!("id", null)).rejects.toThrow(
        /^Finder drag is unavailable\. Use "Save to" instead\.$/u,
      );
    },
  );
});
