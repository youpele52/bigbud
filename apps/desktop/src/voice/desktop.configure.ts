import type { VoicePreferences, VoiceState } from "@bigbud/contracts/voice";
import {
  activatedPreferences,
  configuredPreferences,
  readbackAfterActivation,
} from "./preferences.activation";
import { parsePreferences, type VoiceSettings } from "./preferences";
import type { VoiceCleanup } from "./cleanup";
import type { VoiceLibrary } from "./library";
import type { VoiceReadback } from "./readback";
import type { VoiceSessions } from "./session";
import type { ShortcutCoordinator } from "./shortcutCoordinator";
import type { VoiceWorker } from "./worker";

interface Dependencies {
  state: VoiceState;
  settings: VoiceSettings;
  sessions: VoiceSessions;
  cleanup: VoiceCleanup;
  shortcuts: ShortcutCoordinator;
  controls: { updateTray(preferences: VoicePreferences): void };
  playback: VoiceReadback;
  worker: VoiceWorker;
  library: VoiceLibrary;
  publish(): void;
  closing(): boolean;
  checkWriteBarrier(): void;
}

export function createVoiceConfigurator(deps: Dependencies) {
  return async function configure(
    patch: Partial<VoicePreferences>,
    current = () => !deps.closing(),
    activate = false,
  ) {
    const { state, settings } = deps;
    const before = state.preferences;
    const parsed = parsePreferences(patch);
    const next = activate
      ? activatedPreferences(before, parsed)
      : configuredPreferences(before, parsed);
    if (
      next.model === "speech-detector" ||
      (next.model !== before.model &&
        next.model !== null &&
        !state.models.some((m) => m.id === next.model && m.installed && m.compatible !== false))
    )
      throw new Error("Install the model first.");
    if (!next.enabled || next.paused || !next.dictationEnabled) deps.sessions.cancel();
    if (patch.cleanup === "off") {
      deps.cleanup.original();
      void deps.cleanup.consent("chat", false);
    }
    if (state.status !== "idle")
      throw new Error("Finish recording before changing voice settings.");
    const save = () => {
      if (!current() || deps.closing() || before !== state.preferences)
        throw new Error("Voice settings changed. Retry.");
      settings.save(
        next,
        undefined,
        undefined,
        activate ? readbackAfterActivation(settings.readback, before.enabled) : settings.readback,
      );
      state.preferences = settings.preferences;
      deps.playback.sync();
    };
    try {
      if (
        activate ||
        [
          "global",
          "paused",
          "enabled",
          "dictationEnabled",
          "shortcut",
          "activation",
          "activationAcknowledged",
        ].some((key) => Object.hasOwn(patch, key))
      )
        await deps.shortcuts.configure(next, save, current);
      else save();
    } finally {
      deps.checkWriteBarrier();
    }
    deps.controls.updateTray(state.preferences);
    if (
      !next.enabled ||
      next.paused ||
      next.dictationEnabled === false ||
      next.model !== before.model ||
      next.language !== before.language ||
      (before.preloadModel && !next.preloadModel)
    )
      deps.worker.unload();
    state.error = null;
    if (next.language !== before.language || next.preferLive !== before.preferLive) {
      if (next.language !== before.language) {
        state.models = state.models.map((model) => Object.assign({}, model, { compatible: false }));
        state.recommended = null;
      }
      void deps.library.scan().catch(() => undefined);
    } else {
      if (next.model !== before.model) deps.library.recommend();
      if (
        next.model !== before.model ||
        next.enabled !== before.enabled ||
        next.paused !== before.paused ||
        next.dictationEnabled !== before.dictationEnabled ||
        next.preloadModel !== before.preloadModel
      ) {
        deps.library.preload();
      }
    }
    deps.publish();
  };
}
