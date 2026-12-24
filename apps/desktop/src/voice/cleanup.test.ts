import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VoiceCleanup } from "./cleanup";
import { defaults, initialState } from "./preferences";
import type { VoiceWorker } from "./worker";
const mock = vi.hoisted(() => ({ get: vi.fn(), request: vi.fn(), dialog: vi.fn() }));
vi.mock("electron", () => ({ dialog: { showMessageBox: mock.dialog } }));
vi.mock("./cleanupTransport", () => ({
  getCleanupDestination: mock.get,
  requestCleanup: mock.request,
}));
const fingerprint = "a".repeat(64);
beforeEach(() => {
  vi.useFakeTimers();
  mock.get.mockResolvedValue({ fingerprint, label: "Test · model" });
  mock.dialog.mockResolvedValue({ response: 1 });
  mock.request.mockResolvedValue([0]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});
async function fixture() {
  const send = vi.fn(async () => {});
  const state = initialState({ ...defaults, cleanup: "local" });
  const controller = new VoiceCleanup(state, { send } as unknown as VoiceWorker, vi.fn());
  await controller.refresh();
  const finish = vi.fn();
  const input = {
    id: "one",
    text: "Please check the logs, the logs before we release the update.",
    raw: "Um, please check the logs, the logs before we release the update.",
    candidates: [{ id: 0, start: 21, end: 31 }],
    fingerprint,
    external: false,
    valid: () => true,
    finish,
  };
  return { controller, finish, input, send, state };
}
describe("voice cleanup privacy", () => {
  it("requires independent confirmation for each scope and never dispatches unverified targets", async () => {
    const { controller, input } = await fixture();
    expect(controller.begin(input)).toBe(false);
    await controller.consent("chat", true);
    expect(controller.begin({ ...input, external: true })).toBe(false);
    await controller.consent("external", true);
    expect(controller.begin({ ...input, external: true, valid: () => false })).toBe(false);
    expect(controller.begin({ ...input, candidates: [] })).toBe(false);
    expect(mock.request).not.toHaveBeenCalled();
  });
  it("sends only local final text and spans then applies the returned IDs in Rust once", async () => {
    const { controller, input, send, finish } = await fixture();
    await controller.consent("chat", true);
    expect(controller.begin(input)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(mock.request).toHaveBeenCalledExactlyOnceWith(
      { text: input.text, candidates: input.candidates, fingerprint },
      expect.any(AbortSignal),
    );
    expect(send).toHaveBeenCalledExactlyOnceWith({
      type: "apply-cleanup",
      id: "one",
      ids: [0],
      text: input.text,
    });
    controller.cleaned("stale", "wrong");
    expect(finish).not.toHaveBeenCalled();
    controller.cleaned("one", "result");
    controller.cleaned("one", "duplicate");
    expect(finish).toHaveBeenCalledExactlyOnceWith("result");
  });
  it("revokes on a destination change before dispatch", async () => {
    const { controller, input, finish, state } = await fixture();
    await controller.consent("chat", true);
    mock.get.mockResolvedValue({ fingerprint: "b".repeat(64), label: "Other" });
    controller.begin(input);
    await vi.advanceTimersByTimeAsync(1);
    expect(mock.request).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledExactlyOnceWith(input.text);
    expect(state.cleanupAllowed).toBe(false);
  });
  it.each(["focus loss", "revocation"])(
    "does not dispatch external cleanup after pre-dispatch %s",
    async (action) => {
      const { controller, input, finish } = await fixture();
      await controller.consent("chat", true);
      await controller.consent("external", true);
      let focused = true;
      const externalInput = { ...input, external: true, valid: () => focused };
      let complete!: (destination: { fingerprint: string; label: string }) => void;
      mock.get.mockReturnValue(
        new Promise((resolve) => {
          complete = resolve;
        }),
      );
      expect(controller.begin(externalInput)).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      if (action === "focus loss") focused = false;
      else await controller.consent("external", false);
      complete({ fingerprint, label: "Test · model" });
      await vi.advanceTimersByTimeAsync(5);
      expect(mock.request).not.toHaveBeenCalled();
      expect(finish).toHaveBeenCalledExactlyOnceWith(input.text);
    },
  );
  it.each(["timeout", "cancel", "original", "revoke"])(
    "ignores late replies after %s",
    async (action) => {
      const { controller, input, send, finish } = await fixture();
      await controller.consent("chat", true);
      let complete!: (ids: number[]) => void;
      const deferred = {
        promise: new Promise<number[]>((resolve) => {
          complete = resolve;
        }),
        resolve: (ids: number[]) => complete(ids),
      };
      mock.request.mockReturnValue(deferred.promise);
      controller.begin(input);
      await vi.advanceTimersByTimeAsync(1);
      if (action === "timeout") await vi.advanceTimersByTimeAsync(2000);
      else if (action === "cancel") controller.cancel();
      else if (action === "original") controller.original();
      else await controller.consent("chat", false);
      deferred.resolve([0]);
      await vi.advanceTimersByTimeAsync(5);
      expect(send).not.toHaveBeenCalled();
      if (action === "cancel") expect(finish).not.toHaveBeenCalled();
      else
        expect(finish).toHaveBeenCalledExactlyOnceWith(
          action === "original" ? input.raw : input.text,
        );
    },
  );
  it.each(["target invalidation", "use original", "scope revocation", "timeout"])(
    "rejects a late native result after %s",
    async (action) => {
      const { controller, input, send, finish, state } = await fixture();
      await controller.consent("chat", true);
      await controller.consent("external", true);
      let focused = true;
      const externalInput = { ...input, external: true, valid: () => focused };
      expect(controller.begin(externalInput)).toBe(true);
      expect(controller.begin(externalInput)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(send).toHaveBeenCalledOnce();
      if (action === "target invalidation") focused = false;
      else if (action === "use original") controller.original();
      else if (action === "scope revocation") await controller.consent("external", false);
      else await vi.advanceTimersByTimeAsync(2000);
      controller.cleaned("one", "model-changed text");
      expect(finish).toHaveBeenCalledExactlyOnceWith(
        action === "use original" ? input.raw : input.text,
      );
      if (action === "scope revocation") expect(state.externalCleanupAllowed).toBe(false);
    },
  );
});
