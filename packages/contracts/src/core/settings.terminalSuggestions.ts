import { Effect, Schema } from "effect";

/** What bigbud does in a terminal whose shell draws its own suggestions (zsh-autosuggestions, fish, PSReadLine). */
export const TERMINAL_COMMAND_SUGGESTIONS_WITH_SHELL_MODES = ["shell", "fill-gaps"] as const;
export const TerminalCommandSuggestionsWithShellSuggestions = Schema.Literals(
  TERMINAL_COMMAND_SUGGESTIONS_WITH_SHELL_MODES,
);
export type TerminalCommandSuggestionsWithShellSuggestions =
  typeof TerminalCommandSuggestionsWithShellSuggestions.Type;

/**
 * Server-owned: the server records history and calls the model, so it enforces the first two.
 * The coexistence mode is enforced by the client, which alone can see a shell's own suggestion.
 */
export const TerminalCommandSuggestionSettingsFields = {
  terminalCommandHistorySuggestions: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.sync(() => true)),
  ),
  terminalCommandAiSuggestions: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.sync(() => false)),
  ),
  terminalCommandSuggestionsWithShellSuggestions:
    TerminalCommandSuggestionsWithShellSuggestions.pipe(
      Schema.withDecodingDefault(
        Effect.sync(
          () => "shell" as const satisfies TerminalCommandSuggestionsWithShellSuggestions,
        ),
      ),
    ),
};

export const TerminalCommandSuggestionSettingsPatchFields = {
  terminalCommandHistorySuggestions: Schema.optionalKey(Schema.Boolean),
  terminalCommandAiSuggestions: Schema.optionalKey(Schema.Boolean),
  terminalCommandSuggestionsWithShellSuggestions: Schema.optionalKey(
    TerminalCommandSuggestionsWithShellSuggestions,
  ),
};
