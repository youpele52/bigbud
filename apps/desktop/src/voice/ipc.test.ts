import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { registerVoiceIpc } from "./ipc";
import { defaults, initialState } from "./preferences";
const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
vi.mock("../window/ipcAuthorization", () => ({
  authorizedHandle: (channel: string, _roles: unknown, fn: (...args: unknown[]) => unknown) =>
    handlers.set(channel, fn),
}));
it("rejects a previous document token even if Electron reuses the same WebContents", async () => {
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const dispatch = vi.fn(async () => {});
  registerVoiceIpc(() => initialState(defaults), dispatch);
  const token = () => (handlers.get("voice:state")!({ sender }) as { token: string }).token;
  const command = (value: string) =>
    handlers.get("voice:command")!({ sender }, { type: "shortcut-retry" }, value);
  const old = token();
  await command(old);
  sender.emit("did-start-navigation", {}, "same", true, true);
  expect(token()).toBe(old);
  sender.emit("did-start-navigation", {}, "next", false, true);
  const fresh = token();
  expect(fresh).not.toBe(old);
  expect(() => command(old)).toThrow("changed");
  await command(fresh);
  expect(dispatch).toHaveBeenCalledTimes(2);
});
