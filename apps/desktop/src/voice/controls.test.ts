import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceControls } from "./controls";
import { defaults } from "./preferences";
const shortcut = vi.hoisted(() => ({ register: vi.fn(() => true), unregister: vi.fn() }));
vi.mock("electron", () => ({ globalShortcut: shortcut }));
afterEach(() => vi.clearAllMocks());
describe("voice tray controls", () => {
  it("leaves global activation exclusively to the native broker", () => {
    const controls = new VoiceControls(() => null, vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    controls.updateTray(defaults);
    controls.updateTray({ ...defaults, enabled: true, global: false });
    controls.updateTray({ ...defaults, enabled: true });
    expect(shortcut.register).not.toHaveBeenCalled();
    controls.recording(true);
    controls.recording(true);
    controls.close();
    expect(shortcut.register).toHaveBeenCalledOnce();
    expect(shortcut.unregister.mock.calls).toEqual([["Escape"]]);
  });
  it("does not unregister Escape when it belongs to another app", () => {
    const controls = new VoiceControls(() => null, vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    shortcut.register.mockReturnValueOnce(false);
    controls.recording(true);
    controls.close();
    expect(shortcut.unregister).not.toHaveBeenCalled();
  });
});
