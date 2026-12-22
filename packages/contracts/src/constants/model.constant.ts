/**
 * Reasoning effort levels available for Codex and Copilot models.
 *
 * Higher effort levels use more compute for better quality responses
 * but may take longer to generate.
 *
 * - `xhigh`: Maximum reasoning effort
 * - `high`: High reasoning effort
 * - `medium`: Balanced effort (recommended for most use cases)
 * - `low`: Fast responses with minimal reasoning
 */
export const CODEX_REASONING_EFFORT_OPTIONS = ["xhigh", "high", "medium", "low"] as const;

/**
 * Default model for each provider.
 *
 * These are used when:
 * - Creating a new thread without a model preference
 * - A provider is enabled but no model is selected
 * - Resetting to defaults
 */
export const DEFAULT_MODEL_BY_PROVIDER = {
  // Codex's own model/list default; gpt-5.5 is rejected for ChatGPT-account sign-ins.
  codex: "gpt-6.1-sol",
  claudeAgent: "default",
  cliProxy: "default",
  copilot: "gpt-5",
  opencode: "claude-sonnet-4-6",
  // App sentinel only: V2 requires verified catalog selection before execution.
  opencodeV2: "default",
  ohMyPi: "default",
  pi: "claude-sonnet-4.6",
  cursor: "claude-sonnet-4-5",
  devin: "default",
  // App sentinel only: Muse requires a verified catalog selection before execution.
  muse: "default",
  // App sentinel only: never sent to agy as a native model id.
  antigravity: "default",
} as const;

/**
 * Default models for git text generation (commit messages, PR descriptions, etc.).
 *
 * These are typically smaller/faster models since git operations don't require
 * the full reasoning capabilities of the main models.
 */
export const DEFAULT_GIT_TEXT_GENERATION_MODEL_BY_PROVIDER = {
  codex: "gpt-5.4-mini",
  claudeAgent: "haiku",
  cliProxy: "default",
  copilot: "gpt-5-mini",
  opencode: "claude-haiku-4-5",
  opencodeV2: "default",
  ohMyPi: "default",
  pi: "claude-haiku-4.5",
  cursor: "claude-haiku-4-5",
  devin: "default",
  muse: "default",
  antigravity: "default",
} as const;

/**
 * Model slug aliases for user convenience.
 *
 * Allows users to type shorter versions of model names.
 * For example, "5.4" maps to "gpt-5.4" for Codex.
 */
export const MODEL_SLUG_ALIASES_BY_PROVIDER = {
  codex: {
    "5.5": "gpt-5.5",
    "5.4": "gpt-5.4",
    "5.3": "gpt-5.3-codex",
    "gpt-5.3": "gpt-5.3-codex",
    "5.3-spark": "gpt-5.3-codex-spark",
    "gpt-5.3-spark": "gpt-5.3-codex-spark",
  },
  claudeAgent: {
    default: "default",
    sonnet: "default",
    "sonnet-4.6": "default",
    "claude-sonnet-4.6": "default",
    "claude-sonnet-4-6": "default",
    "claude-sonnet-4-6-20251117": "default",
    opus: "opus",
    "opus-4.6": "opus",
    "claude-opus-4.6": "opus",
    "claude-opus-4-6": "opus",
    "claude-opus-4-6-20251117": "opus",
    "claude-opus-4-5": "opus",
    haiku: "haiku",
    "haiku-4.5": "haiku",
    "claude-haiku-4.5": "haiku",
    "claude-haiku-4-5": "haiku",
    "claude-haiku-4-5-20251001": "haiku",
  },
  cliProxy: {},
  copilot: {
    "gpt-5.5": "gpt-5",
    "gpt-5.4": "gpt-5",
    "gpt-5.4-mini": "gpt-5-mini",
    "gpt-5.3": "gpt-5",
    "gpt-5.3-codex": "gpt-5",
    "gpt-5.3-codex-spark": "gpt-5-mini",
  },
  opencode: {},
  opencodeV2: {},
  pi: {},
  ohMyPi: {},
  cursor: {},
  devin: {},
  muse: {},
  antigravity: {},
} as const;
