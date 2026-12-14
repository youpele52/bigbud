import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceControls } from "./controls";
import { defaults } from "./preferences";
const shortcut = vi.hoisted(() => ({ register: vi.fn(() => true), unregister: vi.fn() }));
vi.mock("electron", () => ({ globalShortcut: shortcut }));
afterEach(() => vi.clearAllMocks());
describe("global voice registration", () => {
  it("never takes a shortcut before enablement or in local-only mode", () => {
    const controls = new VoiceControls(() => null, vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    expect(controls.bind(defaults)).toBe(false);
    expect(controls.bind({ ...defaults, enabled: true, global: false })).toBe(false);
    expect(shortcut.register).not.toHaveBeenCalled();
  });
  it("preserves the working shortcut on rebinding failure and releases only owned keys", () => {
    const controls = new VoiceControls(() => null, vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const enabled = { ...defaults, enabled: true };
    expect(controls.bind(enabled)).toBe(true);
    shortcut.register.mockReturnValueOnce(false);
    expect(() => controls.bind({ ...enabled, shortcut: "Alt+M" })).toThrow("unavailable");
    expect(shortcut.unregister).not.toHaveBeenCalled();
    expect(controls.bind(enabled)).toBe(true);
    expect(shortcut.register).toHaveBeenCalledTimes(2);
    controls.recording(true);
    controls.close();
    expect(shortcut.unregister.mock.calls).toEqual([["Alt+V"], ["Escape"]]);
  });
});
