import { TerminalActivitySettingsFields } from "./settings.terminalActivity";
import { TerminalCommandSuggestionSettingsFields } from "./settings.terminalSuggestions";
import { TerminalLifecycleSettingsFields } from "./settings.terminalLifecycle";
import { TerminalPasteSettingsFields } from "./settings.terminalPaste";

/** Every server-owned terminal settings group, spread into `ServerSettings`. */
export const TerminalServerSettingsFields = {
  ...TerminalActivitySettingsFields,
  ...TerminalPasteSettingsFields,
  ...TerminalLifecycleSettingsFields,
  ...TerminalCommandSuggestionSettingsFields,
};
