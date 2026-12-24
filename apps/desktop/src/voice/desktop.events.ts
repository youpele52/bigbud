import { app } from "electron";
import type { DesktopWindowRegistry } from "../window/DesktopWindowRegistry";
import { updateMenuBindings } from "../window/menuManager";
import type { VoiceReadback } from "./readback";
import type { VoiceSessions } from "./session";
import type { ShortcutCoordinator } from "./shortcutCoordinator";

export function observeVoiceWindows(
  registry: DesktopWindowRegistry,
  sessions: VoiceSessions,
  shortcuts: ShortcutCoordinator,
  playback: VoiceReadback,
  closing: () => boolean,
) {
  app.on("browser-window-created", (_, win) => {
    const contents = win.webContents;
    const id = contents.id;
    const revoke = () => {
      sessions.focus.delete(id);
      sessions.textTargets.delete(id);
      void playback.stop(contents);
    };
    contents.once("destroyed", revoke);
    contents.on("render-process-gone", revoke);
    contents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
      if (mainFrame && !inPlace) revoke();
    });
    contents.on("did-navigate", () => {
      revoke();
      if (registry.getRole(contents) === "main") {
        shortcuts.navigate();
        updateMenuBindings(contents, []);
      }
    });
    win.on("blur", () => {
      void playback.stop(contents);
      if (registry.getRole(contents) === "main" || registry.getRole(contents) === "compact-chat")
        shortcuts.blur(contents);
    });
    contents.on("before-input-event", (event, input) => {
      const role = registry.getRole(contents);
      if (closing() || !win.isFocused() || (role !== "main" && role !== "compact-chat")) return;
      const target = sessions.focus.has(id) || sessions.textTargets.has(id);
      if (shortcuts.input(contents, input, target)) event.preventDefault();
    });
  });
}
