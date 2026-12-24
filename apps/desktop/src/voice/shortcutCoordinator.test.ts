import { afterEach, describe, expect, it, vi } from "vitest";
import type { Input, WebContents } from "electron";
import { defaults, initialState } from "./preferences";
import { ShortcutCoordinator } from "./shortcutCoordinator";
import { registrationError } from "./shortcutBroker";
import type { ShortcutGestures } from "./shortcutGesture";
import { shortcutConflict, shortcutIdentity, shortcutSuggestions } from "./shortcut";

const enabled = { ...defaults, enabled: true, activationAcknowledged: true };
const make = (event: (v: Record<string, unknown>) => void, fail: () => void) => ({
  event,
  fail,
  bind: vi.fn(async () => {}),
  commit: vi.fn(async () => {}),
  rollback: vi.fn(async () => {}),
  armLocal: vi.fn(async () => {}),
  observe: vi.fn(async () => {}),
  close: vi.fn(),
});
function fixture(onMake?: (broker: ReturnType<typeof make>) => void) {
  const state = initialState(enabled);
  const gestures = { down: vi.fn(), event: vi.fn(), cancel: vi.fn(), blur: vi.fn() };
  const brokers: ReturnType<typeof make>[] = [];
  const coordinator = new ShortcutCoordinator(
    state,
    gestures as unknown as ShortcutGestures,
    vi.fn(),
    (event, fail) => {
      const broker = make(event, fail);
      onMake?.(broker);
      brokers.push(broker);
      return broker;
    },
  );
  const save = vi.fn();
  return { state, coordinator, brokers, gestures, save };
}
afterEach(() => vi.useRealTimers());
describe("device shortcut registration", () => {
  it("keeps unacknowledged, paused and disabled profiles disarmed", async () => {
    const { coordinator, brokers, save, state } = fixture();
    for (const p of [
      defaults,
      { ...enabled, activationAcknowledged: false },
      { ...enabled, paused: true },
      { ...enabled, dictationEnabled: false },
    ])
      await coordinator.configure(p, save);
    expect(brokers).toHaveLength(0);
    expect(state.shortcutActive).toBe(false);
    expect(save).toHaveBeenCalledTimes(4);
  });
  it("does not write or arm a pending profile on startup or resume", async () => {
    const { coordinator, brokers, state, save } = fixture();
    state.preferences = { ...enabled, activationAcknowledged: false };
    await coordinator.resume();
    await coordinator.configure(state.preferences, save);
    expect(brokers).toHaveLength(0);
    expect(save).not.toHaveBeenCalled();
    expect(state.shortcutStatus).toBe("pending");
    coordinator.close();

    const restarted = fixture();
    restarted.state.preferences = { ...enabled, activationAcknowledged: false };
    await restarted.coordinator.resume();
    expect(restarted.brokers).toHaveLength(0);
    expect(restarted.save).not.toHaveBeenCalled();
    expect(restarted.state.shortcutStatus).toBe("pending");
    restarted.coordinator.close();
  });
  it("keeps the previous shortcut after a rejected reservation or write failure", async () => {
    const { coordinator, brokers, save } = fixture();
    await coordinator.configure(enabled, save);
    const old = brokers[0]!;
    const failing = coordinator.configure({ ...enabled, shortcut: "Alt+K" }, () => {
      throw new Error("disk full");
    });
    await expect(failing).rejects.toThrow("disk full");
    expect(brokers[1]!.close).toHaveBeenCalledOnce();
    expect(old.close).not.toHaveBeenCalled();
    old.bind.mockRejectedValueOnce(registrationError("conflict"));
    await expect(coordinator.configure({ ...enabled, activation: "toggle" }, save)).rejects.toThrow(
      "already in use",
    );
    expect(save).toHaveBeenCalledOnce();
    expect(old.close).not.toHaveBeenCalled();
    coordinator.close();
  });
  it("does not claim its own aliases and rolls back a stale mode change", async () => {
    const { coordinator, brokers, save } = fixture();
    await coordinator.configure(enabled, save);
    await coordinator.configure({ ...enabled, shortcut: "Option+V" }, save);
    expect(brokers).toHaveLength(1);
    await expect(
      coordinator.configure({ ...enabled, activation: "toggle" }, save, () => false),
    ).rejects.toThrow();
    expect(brokers[0]!.rollback).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledTimes(2);
    coordinator.close();
  });
  it("rolls back same-chord mode changes when commit or persistence fails", async () => {
    const { coordinator, brokers, save } = fixture();
    await coordinator.configure(enabled, save);
    const broker = brokers[0]!;
    broker.commit.mockRejectedValueOnce(new Error("commit failed"));
    await expect(coordinator.configure({ ...enabled, activation: "toggle" }, save)).rejects.toThrow(
      "commit failed",
    );
    expect(broker.rollback).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledOnce();

    await expect(
      coordinator.configure({ ...enabled, activation: "toggle" }, () => {
        throw new Error("disk full");
      }),
    ).rejects.toThrow("disk full");
    expect(broker.rollback).toHaveBeenCalledOnce();
    expect(broker.bind).toHaveBeenLastCalledWith(enabled, 5);
    expect(broker.commit).toHaveBeenLastCalledWith(5);
    expect(broker.close).not.toHaveBeenCalled();
    coordinator.close();
  });
  it("does not commit a shortcut update that crossed suspension", async () => {
    let releaseBind!: () => void;
    const binding = new Promise<void>((resolve) => {
      releaseBind = resolve;
    });
    const { coordinator, brokers, save, state } = fixture((broker) => {
      broker.bind.mockImplementation(() => binding);
    });
    const updating = coordinator.configure(enabled, save);
    coordinator.suspend();
    releaseBind();
    await expect(updating).rejects.toThrow("suspension");
    expect(brokers[0]!.commit).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(state.shortcutActive).toBe(false);
    expect(state.shortcutStatus).toBe("inactive");
    coordinator.close();
  });
  it("keeps stock conflicts after an empty context and navigation", async () => {
    const { coordinator, brokers, save } = fixture();
    const stockConflict = { ...enabled, shortcut: "CmdOrCtrl+B" };
    coordinator.context([], 1);
    await expect(coordinator.configure(stockConflict, save)).rejects.toThrow("sidebar.toggle");
    coordinator.navigate();
    await expect(coordinator.configure(stockConflict, save)).rejects.toThrow("sidebar.toggle");
    expect(brokers).toHaveLength(0);
    expect(save).not.toHaveBeenCalled();
    coordinator.close();
  });
  it("rejects app conflicts, ignores old context revisions and suggests different chords", async () => {
    const { coordinator, brokers, save, state } = fixture();
    coordinator.context(
      [
        {
          command: "git.toggle",
          shortcut: {
            key: "v",
            ctrlKey: false,
            metaKey: false,
            modKey: false,
            altKey: true,
            shiftKey: false,
          },
        },
      ],
      2,
    );
    expect(coordinator.context([], 1)).toBeNull();
    await expect(coordinator.configure(enabled, save)).rejects.toThrow("git.toggle");
    expect(state.shortcutStatus).toBe("conflict");
    expect(state.shortcutSuggestions).not.toContain("Alt+V");
    expect(brokers).toHaveLength(0);
    expect(save).not.toHaveBeenCalled();
  });
  it("requires a fresh generation after changing keys and ignores stale releases", async () => {
    const { coordinator, brokers, save, gestures } = fixture();
    await coordinator.configure(enabled, save);
    await coordinator.configure({ ...enabled, shortcut: "Alt+K" }, save);
    const [old, next] = brokers;
    const emit = (type: string, activationId: string) =>
      next!.event({ generation: 2, type, activationId });
    await coordinator.interact("shortcut-practice", true, () => true);
    emit("pressed", "test");
    emit("released", "test");
    emit("pressed", "one");
    emit("pressed", "one");
    emit("released", "one");
    emit("pressed", "two");
    emit("released", "one");
    old!.event({ generation: 1, type: "released", activationId: "two" });
    old!.fail();
    expect(gestures.down).toHaveBeenCalledTimes(2);
    expect(gestures.event).toHaveBeenCalledTimes(1);
    emit("released", "two");
    expect(gestures.event).toHaveBeenLastCalledWith("released", "two");
    coordinator.close();
  });
  it("uses the physical key release even when modifiers are already up", async () => {
    const { coordinator, save, brokers, gestures } = fixture();
    await coordinator.configure({ ...enabled, global: false }, save);
    const sender = {} as WebContents;
    const input = {
      type: "keyDown",
      code: "KeyV",
      key: "√",
      alt: true,
      control: false,
      shift: false,
      meta: false,
      isAutoRepeat: false,
      isComposing: false,
    } as Input;
    expect(coordinator.input(sender, input, true)).toBe(true);
    expect(coordinator.input(sender, { ...input, isAutoRepeat: true }, true)).toBe(true);
    expect(coordinator.input(sender, { ...input, type: "keyUp", alt: false }, false)).toBe(true);
    expect(gestures.down).toHaveBeenCalledOnce();
    expect(gestures.event).toHaveBeenCalledWith("released", gestures.down.mock.calls[0]![0]);
    expect(brokers[0]!.bind).not.toHaveBeenCalled();
    coordinator.close();
  });
  it("does not dictate in temporary practice and releases the temporary reservation", async () => {
    const { coordinator, state, brokers, gestures } = fixture();
    state.preferences = defaults;
    await coordinator.interact("shortcut-practice", true, () => true);
    for (const type of ["pressed", "released"])
      brokers[0]!.event({ type, generation: 1, activationId: "a" });
    expect(state.shortcutPractice).toBe("passed");
    expect(state.shortcutActive).toBe(false);
    expect(gestures.down).not.toHaveBeenCalled();
    expect(brokers[0]!.close).toHaveBeenCalledOnce();
  });
  it("canonicalizes legacy accelerators and avoids reserved options", () => {
    expect(shortcutIdentity("CmdOrCtrl+V", "darwin")).toBe(shortcutIdentity("Command+V", "darwin"));
    expect(shortcutConflict("Alt+F4", [], "win32")).toBe("reserved");
    expect(shortcutSuggestions("Option+V", [], "darwin")).not.toContain("Alt+V");
  });
});
