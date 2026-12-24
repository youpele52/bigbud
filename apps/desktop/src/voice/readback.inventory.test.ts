import { expect, it, vi } from "vitest";
import { fixture, tick } from "./readback.fixture";
import { ReadbackInventory } from "./readback.inventory";

it("coalesces device changes during enumeration and publishes only the current locale", async () => {
  const { state, worker } = fixture();
  const view = state.readback!;
  const publish = vi.fn();
  let language = "en";
  const inventory = new ReadbackInventory(view, worker, publish, () => language);
  let finish!: () => void;
  worker.voices
    .mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      throw new Error("device gone");
    })
    .mockImplementationOnce(async (locale, resolve) => {
      expect(locale).toBe("fr");
      resolve?.("two");
      return ["one", "two"].map((id) => ({ id, name: id, language: "fr-FR" }));
    });
  const barrier = Promise.resolve();
  const scan = inventory.scan(barrier);
  await tick();
  language = "fr";
  expect(inventory.refresh(barrier)).toBe(scan);
  expect(inventory.refresh(barrier)).toBe(scan);
  finish();
  await scan;
  expect(worker.voices).toHaveBeenCalledTimes(2);
  expect(publish).toHaveBeenCalledOnce();
  expect(view.defaultVoiceId).toBe("two");
});

it("keeps installed pack speakers on native inventory failure and restores native defaults", async () => {
  const { state, worker, send } = fixture();
  const view = state.readback!;
  view.packs = [
    {
      id: "kitten",
      name: "Kitten",
      bytes: 1,
      installed: true,
      recommended: false,
      speakers: 1,
      license: "test",
    },
  ];
  view.voice = "neural:kitten:0";
  worker.voices.mockRejectedValueOnce(new Error("unavailable"));
  await send({ type: "readback-scan" });
  expect(view.error).toBeNull();
  expect(view.voices.map((v) => v.id)).toEqual([view.voice]);
  await send({ type: "readback-scan" });
  expect(view.defaultVoiceId).toBe("sys");
  expect(view.voices.map((v) => v.id)).toEqual(["sys", view.voice]);
  view.voice = null;
  worker.voices.mockImplementationOnce(async (_, resolved) => {
    resolved?.(null);
    return [{ id: "sys", name: "System", language: "en-US" }];
  });
  await send({ type: "readback-scan" });
  expect(view.defaultVoiceId).toBeUndefined();
  expect(view.error).toContain("Choose");
});

it("uses the device language when automatic recognition is selected without changing dictation", async () => {
  const { state, send, worker } = fixture();
  state.preferences.language = "auto";
  await send({ type: "readback-scan" });
  expect(worker.voices.mock.calls[0]?.[0]).toBe(Intl.DateTimeFormat().resolvedOptions().locale);
  expect(state.preferences.language).toBe("auto");
});
