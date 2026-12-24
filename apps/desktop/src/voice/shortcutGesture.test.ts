import { expect, it, vi } from "vitest";
import type { WebContents } from "electron";
import { ShortcutGestures } from "./shortcutGesture";
import { defaults, initialState } from "./preferences";
import type { VoiceSessions } from "./session";
const send = vi.hoisted(() => vi.fn());
vi.mock("./session.types", () => ({ sendVoice: send }));
vi.mock("electron", () => ({ BrowserWindow: { getFocusedWindow: () => null } }));
function fixture() {
  const state = initialState({ ...defaults, enabled: true, model: "whisper" });
  state.models = ["speech-detector", "whisper"].map((id) => ({
    id,
    name: id,
    bytes: 5,
    languages: ["en"],
    live: false,
    installed: true,
    external: false,
    license: "test",
    repository: "",
  }));
  const sender = { id: 3, isFocused: () => true } as WebContents;
  const sessions = {
    focus: new Map([[3, "editor"]]),
    textTargets: new Map<number, string>(),
    start: vi.fn(async (..._args: unknown[]) => {}),
    endGesture: vi.fn(),
    stop: vi.fn(),
    keyboardToggleActive: vi.fn(() => false),
  };
  const gestures = new ShortcutGestures(state, sessions as unknown as VoiceSessions, vi.fn());
  const press = (id: string) => {
    gestures.down(id, sender);
    return send.mock.calls.at(-1)?.[1].activationId as string;
  };
  return { state, sender, sessions, gestures, press };
}
it("invalidates an unanswered renderer start and never applies an old release to the next hold", () => {
  const { sender, gestures, sessions, press } = fixture();
  const first = press("a");
  gestures.event("released", "a");
  const second = press("b");
  expect(second).not.toBe(first);
  expect(gestures.accept(sender, first)).toBeNull();
  const current = gestures.accept(sender, second)!;
  expect(gestures.accept(sender, second)).toBeNull();
  gestures.event("released", "a");
  expect(current.valid()).toBe(true);
  const renew = vi.fn();
  current.confirm(renew);
  gestures.event("held", "a");
  expect(renew).not.toHaveBeenCalled();
  gestures.event("held", "b");
  gestures.event("held", "b");
  expect(renew).toHaveBeenCalledOnce();
  gestures.event("released", "b");
  expect(current.valid()).toBe(false);
  expect(sessions.endGesture).toHaveBeenLastCalledWith(second, false);
});
it("does not transfer the pending activation to another editor or window", () => {
  const { sessions, sender, press, gestures } = fixture();
  const id = press("a");
  expect(gestures.accept({ ...sender } as WebContents, id)).toBeNull();
  sessions.focus.set(3, "other");
  expect(gestures.accept(sender, id)).toBeNull();
  gestures.cancel();
});
it("a keyboard release cannot finish a click session; a toggle press stops only a keyboard toggle", () => {
  const { state, sessions, press, gestures } = fixture();
  state.status = "listening";
  state.preferences.activation = "toggle";
  press("a");
  gestures.event("released", "a");
  expect(sessions.stop).not.toHaveBeenCalled();
  expect(sessions.endGesture).not.toHaveBeenCalled();
  sessions.keyboardToggleActive.mockReturnValue(true);
  press("b");
  expect(sessions.stop).toHaveBeenCalledOnce();
});
it("local blur cancels rather than finalizing", () => {
  const { state, sessions, sender, press, gestures } = fixture();
  state.preferences.global = false;
  const id = press("a");
  const gesture = gestures.accept(sender, id)!;
  gestures.blur(sender);
  expect(gesture.valid()).toBe(false);
  expect(sessions.endGesture).toHaveBeenCalledWith(id, true);
});
it("a local press from a focused terminal starts dictation and is cancelled by blur", () => {
  const { state, sessions, sender, gestures } = fixture();
  state.preferences.global = false;
  sessions.focus.clear();
  gestures.down("t", sender);
  expect(sessions.start).not.toHaveBeenCalled();
  sessions.textTargets.set(3, "terminal-a");
  gestures.down("u", sender);
  expect(sessions.start).toHaveBeenCalledOnce();
  const gesture = sessions.start.mock.calls[0]?.[4] as { token: string } | undefined;
  const token = gesture?.token;
  gestures.blur(sender);
  expect(sessions.endGesture).toHaveBeenCalledWith(token, true);
});
