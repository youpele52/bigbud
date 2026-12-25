import { currentVoiceTargetAvailability, getVoiceTargetPath } from "./target";
import { homedir } from "node:os";
import { join, parse } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  powerMonitor,
  systemPreferences,
  type WebContents,
} from "electron";
import type { VoiceCommand } from "@bigbud/contracts/voice";
import type { DesktopWindowRegistry } from "../window/DesktopWindowRegistry";
import { registerVoiceIpc, voiceRoles } from "./ipc";
import { initialState, validId, VoiceSettings } from "./preferences";
import { createVoiceConfigurator } from "./desktop.configure";
import { VoiceWorker } from "./worker";
import { microphoneStatus, requestMicrophoneAccess } from "./microphone";
import { createDesktopReadback } from "./desktop.readback";
import { siblingVoiceDirectories } from "./channelRoots";
import { isReadbackCommand } from "./readback.input";
import { observeVoiceWindows } from "./desktop.events";
import { VoiceLibrary } from "./library";
import { updateStorage } from "./storage";
import { VoiceSessions } from "./session";
import { sendVoice } from "./session.types";
import { VoiceControls } from "./controls";
import { VoiceCleanup } from "./cleanup";
import { ShortcutCoordinator } from "./shortcutCoordinator";
import { ShortcutGestures } from "./shortcutGesture";
import { ShortcutBroker } from "./shortcutBroker";
import { updateMenuBindings } from "../window/menuManager";

export function registerVoice(
  registry: DesktopWindowRegistry,
  rootDir: string,
  main: () => BrowserWindow,
  icon: () => string | null,
) {
  const directory = join(app.getPath("userData"), "voice");
  // Other bigbud builds' voice folders, searched read-only for models and packs.
  const siblings = siblingVoiceDirectories(app.getPath("userData"));
  const root = join(directory, "models");
  const bin = app.isPackaged
    ? join(process.resourcesPath, "server", "voice", "bin")
    : join(rootDir, "target", "release");
  const target = getVoiceTargetPath(bin);
  const settings = new VoiceSettings(directory, app.getLocale(), undefined, siblings);
  const state = initialState(settings.preferences);
  let closing = false;
  let pendingSetup = false;
  const roles = voiceRoles;
  function refreshPermission() {
    state.microphone = microphoneStatus();
    state.externalDelivery = currentVoiceTargetAvailability(target);
  }
  function publish() {
    if (closing) return;
    for (const role of roles) {
      const win = registry.get(role);
      if (win)
        sendVoice(win.webContents, { type: "state", state: playback.stateFor(win.webContents) });
    }
    controls.refresh(state);
  }
  function setup() {
    const win = main();
    if (win.webContents.isLoadingMainFrame()) pendingSetup = true;
    else sendVoice(win.webContents, { type: "setup" });
  }
  function receive(event: Record<string, unknown>) {
    if (closing) return;
    switch (event.type) {
      case "preloaded":
        break;
      case "catalog":
        library.catalog(event.models, event.ranked, event.measured, event.language);
        break;
      case "devices":
        if (Array.isArray(event.devices) && event.devices.every((d) => typeof d === "string"))
          state.devices = event.devices;
        publish();
        break;
      case "verified":
        library.verified(event.model);
        break;
      case "removed":
        void library.scan().catch(() => undefined);
        break;
      case "error":
        if (!event.id) {
          library.fail(
            typeof event.message === "string" ? event.message : "Voice operation failed.",
          );
          break;
        }
      default:
        sessions.handle(event);
    }
  }
  const binary = join(bin, process.platform === "win32" ? "bigbud-voice.exe" : "bigbud-voice");
  const { playback, packs, handleReadback } = createDesktopReadback({
    binary,
    root,
    directory,
    state,
    settings,
    publish,
    siblings,
  });
  const worker = new VoiceWorker(binary, root, receive, (message) => {
    state.models = [];
    library.fail(message);
    sessions.fail(message);
  });
  const library = new VoiceLibrary(
    root,
    settings,
    state,
    worker,
    publish,
    join(bin, "bigbud-voice-speech"),
  );
  const controls = new VoiceControls(
    icon,
    () => sessions.toggle(),
    () => sessions.cancel(),
    (patch) => {
      void configure(patch).catch(() => {
        state.error = "Unable to change voice settings.";
        publish();
      });
    },
    setup,
    () => app.quit(),
  );
  const cleanup = new VoiceCleanup(state, worker, publish);
  const sessions = new VoiceSessions(
    state,
    worker,
    target,
    publish,
    (on) => controls.recording(on),
    setup,
    cleanup,
    () => playback.stop(),
  );
  const gestures = new ShortcutGestures(state, sessions, setup);
  const shortcuts = new ShortcutCoordinator(
    state,
    gestures,
    publish,
    (event, failed) => new ShortcutBroker(binary, root, event, failed),
  );
  state.shortcutHoldSupported = process.platform === "darwin" || process.platform === "win32";
  state.settingsReadOnly = settings.settingsReadOnly;
  function checkWriteBarrier() {
    if (!settings.settingsReadOnly || state.settingsReadOnly) return;
    state.settingsReadOnly = true;
    void playback.stop();
    shortcuts.disarm();
    publish();
  }
  const configure = createVoiceConfigurator({
    state,
    settings,
    sessions,
    cleanup,
    shortcuts,
    controls,
    playback,
    worker,
    library,
    publish,
    closing: () => closing,
    checkWriteBarrier,
  });
  async function command(sender: WebContents, cmd: VoiceCommand, valid: () => boolean) {
    if (!cmd || typeof cmd !== "object" || closing) throw new Error("Voice unavailable");
    const compact = registry.getRole(sender) === "compact-chat";
    const current = () =>
      !closing && valid() && registry.getRole(sender) === "main" && sender.isFocused();
    if (cmd.type === "shortcut-context" && !compact) {
      const bindings = shortcuts.context(cmd.bindings, cmd.revision);
      if (bindings) updateMenuBindings(sender, bindings);
      return;
    }
    if (cmd.type === "export-recovery" && current() && state.settingsReadOnly)
      return settings.exportRecovery();
    if (state.settingsReadOnly && cmd.type !== "setup")
      throw new Error("Voice settings are read-only.");
    if (isReadbackCommand(cmd)) return handleReadback(sender, cmd, valid, current, compact);
    if (cmd.type === "focus") {
      if (cmd.owner === null) sessions.focus.delete(sender.id);
      else if (typeof cmd.owner === "string" && cmd.owner.length <= 150)
        sessions.focus.set(sender.id, cmd.owner);
      return;
    }
    if (cmd.type === "text-target") {
      if (cmd.target === null) sessions.textTargets.delete(sender.id);
      else if (typeof cmd.target === "string" && cmd.target.length <= 150)
        sessions.textTargets.set(sender.id, cmd.target);
      return;
    }
    if (cmd.type === "inserted") {
      if (typeof cmd.id === "string") sessions.acknowledge(sender, cmd.id, cmd.delivered === true);
      return;
    }
    if (cmd.type === "use-original") {
      sessions.useOriginal(sender, cmd.id);
      return;
    }
    if (cmd.type === "stop" || cmd.type === "cancel") {
      sessions.control(sender, cmd.id, cmd.type === "stop");
      return;
    }
    const win = BrowserWindow.fromWebContents(sender);
    if (!win || !win.isFocused()) throw new Error("Focus this window to use voice.");
    if (cmd.type === "setup") {
      setup();
      return;
    }
    if (cmd.type === "start" && validId(cmd.id)) {
      if (compact && cmd.practice) throw new Error("Practice is available in the main window.");
      if (shortcuts.updating) throw new Error("Wait for the shortcut update to finish.");
      const gesture =
        cmd.activationId === undefined ? undefined : gestures.accept(sender, cmd.activationId);
      if (gesture === null || (gesture && cmd.practice)) {
        sendVoice(sender, { type: "cancelled", id: cmd.id });
        return;
      }
      refreshPermission();
      return sessions.start(sender, cmd.id, cmd.practice === true, compact, gesture);
    }
    if (compact) throw new Error("Manage voice from the main window.");
    if (cmd.type === "cleanup-consent" && !cmd.enabled) return cleanup.consent(cmd.scope, false);
    if (state.status !== "idle" && cmd.type !== "configure" && cmd.type !== "cancelDownload")
      throw new Error("Finish dictation before changing the voice library.");
    switch (cmd.type) {
      case "cleanup-status":
        return cleanup.refresh();
      case "cleanup-consent":
        return cleanup.consent(cmd.scope, cmd.enabled);
      case "configure":
        return configure(cmd.preferences, current);
      case "activate-voice":
        return configure(cmd.preferences, current, true);
      case "shortcut-recording":
      case "shortcut-practice":
        return shortcuts.interact(cmd.type, cmd.active, current);
      case "export-disabled-v1":
        if (!current()) throw new Error("Focus voice settings before exporting.");
        await playback.stop();
        if (!current()) throw new Error("Focus voice settings before exporting.");
        return settings.exportDisabledV1();
      case "shortcut-retry":
        return shortcuts.configure(state.preferences, () => {}, current, true);
      case "permission":
        try {
          await requestMicrophoneAccess();
        } finally {
          refreshPermission();
          publish();
        }
        return;
      case "accessibility":
        if (process.platform === "darwin") systemPreferences.isTrustedAccessibilityClient(true);
        refreshPermission();
        publish();
        return;
      case "scan":
        void packs?.ready();
        refreshPermission();
        return library.scan();
      case "devices":
        return worker.send({ type: "devices" });
      case "chooseFolder": {
        const result = await dialog.showOpenDialog(win, {
          properties: ["openDirectory"],
          title: "Choose a local speech model folder",
        });
        const path = result.filePaths[0];
        if (result.canceled || !path) return;
        if (path === parse(path).root || path === homedir() || path.startsWith("\\\\"))
          throw new Error("Choose a dedicated local model folder.");
        const roots = [...new Set([...settings.roots, path])];
        if (roots.length > 16) throw new Error("Too many model folders.");
        if (!current()) throw new Error("Focus voice settings.");
        const save = () => {
          if (!current()) throw new Error("Focus voice settings.");
          settings.save(state.preferences, roots);
        };
        if (packs) await packs.rescan(save);
        else save();
        return library.scan();
      }
      case "storage": {
        if (
          !["forget", "restore", "discard", "forget-folder"].includes(cmd.action) ||
          typeof cmd.key !== "string"
        )
          throw new Error("Invalid storage request");
        const change = () => updateStorage(root, settings, state, cmd.action, cmd.key);
        if (cmd.action === "forget-folder" && packs) await packs.rescan(change);
        else await change();
        worker.unload();
        return library.scan();
      }
      case "install":
        return library.install(cmd.model);
      case "cancelDownload":
        library.cancel();
        return;
      case "remove": {
        if (
          state.download ||
          state.status !== "idle" ||
          !state.models.some((a) => a.id === cmd.model && a.installed && !a.external) ||
          cmd.model === state.preferences.model ||
          cmd.model === "speech-detector"
        )
          throw new Error("This model is external, shared or in use.");
        return worker.send({ type: "remove", model: cmd.model });
      }
      default:
        throw new Error("Unknown voice command");
    }
  }
  registerVoiceIpc(
    (sender) => {
      refreshPermission();
      if (pendingSetup && registry.getRole(sender) === "main") {
        pendingSetup = false;
        sendVoice(sender, { type: "setup" });
      }
      return playback.stateFor(sender);
    },
    async (sender, cmd, valid) => {
      try {
        await command(sender, cmd, valid);
      } finally {
        checkWriteBarrier();
      }
    },
  );
  observeVoiceWindows(registry, sessions, shortcuts, playback, () => closing);
  const suspend = (reason: "sleep" | "lock") => {
    playback.suspend(true, reason);
    library.suspend(true);
    gestures.cancel();
    sessions.cancel();
    shortcuts.suspend();
  };
  const resume = (reason: "sleep" | "lock" = "sleep") => {
    playback.suspend(false, reason);
    library.suspend(false);
    if (!closing && !state.settingsReadOnly) void shortcuts.resume().catch(() => undefined);
  };
  powerMonitor.on("suspend", () => suspend("sleep"));
  powerMonitor.on("lock-screen", () => suspend("lock"));
  powerMonitor.on("resume", () => resume());
  powerMonitor.on("unlock-screen", () => resume("lock"));
  app.on("browser-window-focus", () => {
    refreshPermission();
    if (!packs?.mutating) void playback.refreshVoices();
    publish();
  });
  refreshPermission();
  controls.updateTray(state.preferences);
  controls.refresh(state);
  resume();
  if (state.preferences.enabled && state.preferences.model)
    void library.scan().catch(() => undefined);
  return {
    close() {
      if (closing) return;
      closing = true;
      packs?.close();
      playback.close();
      shortcuts.close();
      sessions.cancel();
      library.close();
      worker.close();
      controls.close();
    },
  };
}
