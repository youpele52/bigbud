/**
 * Constants shared by the Antigravity provider snapshot modules.
 *
 * @module AntigravityProvider.shared
 */
import type { ModelCapabilities } from "@bigbud/contracts";

export const PROVIDER = "antigravity" as const;

export const EMPTY_CAPABILITIES: ModelCapabilities = {
  reasoningEffortLevels: [],
  supportsFastMode: false,
  supportsThinkingToggle: false,
  contextWindowOptions: [],
  promptInjectedEffortLevels: [],
};

/** Each probe step (`agy --version`, `agy acp --help`) is bounded like Devin's. */
export const ANTIGRAVITY_PROBE_STEP_TIMEOUT_MS = 8_000;
/** One `set_config_option("model")` per model fits upstream's `refreshModels` bound. */
export const ANTIGRAVITY_DISCOVERY_TIMEOUT_MS = 90_000;
/**
 * The periodic refresh reruns only the cheap probe. Discovery runs on enable, on a settings
 * change and on a manual refresh, never periodically, including after a failed attempt.
 */
export const ANTIGRAVITY_REFRESH_INTERVAL = "1 hour";

export const ANTIGRAVITY_DISABLED_MESSAGE = "Antigravity is disabled in bigbud settings.";
export const ANTIGRAVITY_AUTH_UNCHECKED_MESSAGE =
  "Antigravity is installed. Google sign-in is checked when a session starts.";
