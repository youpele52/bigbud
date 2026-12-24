import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { expect, it, vi } from "vitest";
import type { DesktopWindowRegistry } from "../window/DesktopWindowRegistry";
import { registerVoice } from "./desktop";

const handlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>());
const os = vi.hoisted(() => ({
  status: "not-determined",
  directory: "",
  focus: vi.fn(),
  request: vi.fn(),
  open: vi.fn(),
}));
vi.mock("../window/ipcAuthorization", () => ({
  authorizedHandle: (channel: string, _roles: unknown, fn: (...args: unknown[]) => unknown) =>
    handlers.set(channel, fn),
}));
vi.mock("../window/menuManager", () => ({ updateMenuBindings: vi.fn() }));
vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getLocale: () => "en",
    getPath: () => os.directory,
    on: (name: string, fn: () => void) => {
      if (name === "browser-window-focus") os.focus = fn as typeof os.focus;
    },
  },
  BrowserWindow: { fromWebContents: () => ({ isFocused: () => true }) },
  powerMonitor: { on: vi.fn() },
  systemPreferences: {
    getMediaAccessStatus: () => os.status,
    askForMediaAccess: os.request,
    isTrustedAccessibilityClient: () => false,
  },
  shell: { openExternal: os.open },
}));

it.runIf(process.platform === "darwin")(
  "publishes the new microphone status after the system prompt and when returning from Settings",
  async () => {
    os.directory = await mkdtemp(join(tmpdir(), "voice-permission-"));
    const published: string[] = [];
    const sender = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      isFocused: () => true,
      send: (_channel: string, event: { type: string; state?: { microphone: string } }) => {
        if (event.state) published.push(event.state.microphone);
      },
    });
    const win = { webContents: sender } as unknown as BrowserWindow;
    const registry = {
      getRole: () => "main",
      get: (role: string) => (role === "main" ? win : null),
    } as unknown as DesktopWindowRegistry;
    const voice = registerVoice(
      registry,
      os.directory,
      () => win,
      () => null,
    );
    try {
      const { token, state } = handlers.get("voice:state")!({ sender }) as {
        token: string;
        state: { microphone: string };
      };
      expect(state.microphone).toBe("not-determined");
      const permission = () =>
        handlers.get("voice:command")!({ sender }, { type: "permission" }, token);
      os.request.mockImplementationOnce(async () => {
        os.status = "denied";
        return false;
      });
      await permission();
      expect(published.at(-1)).toBe("denied");
      await permission();
      expect(os.request).toHaveBeenCalledOnce();
      expect(os.open).toHaveBeenCalledOnce();
      os.status = "granted";
      os.focus();
      expect(published.at(-1)).toBe("granted");
    } finally {
      voice.close();
      await rm(os.directory, { recursive: true, force: true });
    }
  },
);
