import { DEFAULT_UNIFIED_SETTINGS } from "@bigbud/contracts/settings";
import {
  TERMINAL_COMMAND_SUGGESTIONS_WITH_SHELL_MODES,
  type TerminalCommandSuggestionsWithShellSuggestions,
} from "@bigbud/contracts/core/settings.terminalSuggestions.ts";
import { useRef, useState } from "react";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { getProviderModels } from "../../models/provider";
import { readNativeApi } from "../../rpc/nativeApi";
import { useServerProviders } from "../../rpc/serverState";
import { formatSlugAsDisplayName } from "../chat/provider/ProviderModelPicker.models";
import { isTerminalCommandAiProvider } from "../terminal/TerminalSuggestion.ai";
import { terminalSuggestionHistory } from "../terminal/TerminalSuggestion.history";
import { ConfirmationPanel } from "../common/ConfirmationPanel";
import { AlertDialog, AlertDialogPopup } from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsAnchorLink } from "./settingsAnchor";
import { SETTINGS_ANCHORS } from "./settingsAnchor.ids";
import { SettingResetButton, SettingsRow } from "./settingsLayout";

export const COMMAND_HISTORY_SUGGESTIONS_TITLE = "Command suggestions from history";
export const WITH_SHELL_SUGGESTIONS_TITLE = "When your shell shows its own suggestions";
export const CLEAR_COMMAND_HISTORY_TITLE = "Clear command history";
export const AI_COMMAND_SUGGESTIONS_TITLE = "AI command suggestions";

const WITH_SHELL_LABELS: Record<TerminalCommandSuggestionsWithShellSuggestions, string> = {
  shell: "Use the shell's (recommended)",
  "fill-gaps": "Show bigbud's when the shell has none",
};

function isWithShellMode(value: unknown): value is TerminalCommandSuggestionsWithShellSuggestions {
  return (TERMINAL_COMMAND_SUGGESTIONS_WITH_SHELL_MODES as ReadonlyArray<unknown>).includes(value);
}

/** The success toast for a finished clear; `deleted` is the server's row count. */
export function describeClearedCommandHistory(deleted: number): string {
  if (deleted === 0) return "Command history is already empty";
  return deleted === 1 ? "Cleared 1 command" : `Cleared ${deleted} commands`;
}

/** What the AI row tells the user is sent, naming the chosen model. */
export function describeAiCommandSuggestions(modelName: string): string {
  return `When history has no match and you pause, bigbud sends the current line, the working folder, your shell type and operating system and, if history suggestions are on, your last 5 commands to ${modelName}, with secrets removed. Terminal output is never sent. Each suggestion is one model request on your account.`;
}

/** Settings › Terminal › Command suggestions: history and AI ghost text, the shell coexistence mode. */
export function TerminalSuggestionSettings() {
  const historyOn = useSettings((settings) => settings.terminalCommandHistorySuggestions);
  const withShell = useSettings(
    (settings) => settings.terminalCommandSuggestionsWithShellSuggestions,
  );
  const { updateSettings } = useUpdateSettings();
  return (
    <>
      <SettingsRow
        title={COMMAND_HISTORY_SUGGESTIONS_TITLE}
        description="Shows the rest of a command you ran before as faded text. Press → or Tab to insert it. Nothing runs until you press Enter. Your command history is kept by bigbud on the computer running it and is never sent anywhere."
        searchTerms={["autosuggest", "autocomplete", "ghost text", "history", "suggestion"]}
        control={
          <Switch
            tone="success"
            checked={historyOn}
            onCheckedChange={(checked) =>
              updateSettings({ terminalCommandHistorySuggestions: Boolean(checked) })
            }
            aria-label={COMMAND_HISTORY_SUGGESTIONS_TITLE}
          />
        }
      />
      <SettingsRow
        title={WITH_SHELL_SUGGESTIONS_TITLE}
        description="zsh-autosuggestions, fish and PowerShell can show their own suggestions. By default bigbud stays out of the way in those terminals."
        searchTerms={["zsh-autosuggestions", "fish", "powershell", "psreadline", "suggestion"]}
        resetAction={
          withShell !== DEFAULT_UNIFIED_SETTINGS.terminalCommandSuggestionsWithShellSuggestions ? (
            <SettingResetButton
              label="shell suggestions mode"
              onClick={() =>
                updateSettings({
                  terminalCommandSuggestionsWithShellSuggestions:
                    DEFAULT_UNIFIED_SETTINGS.terminalCommandSuggestionsWithShellSuggestions,
                })
              }
            />
          ) : null
        }
        control={
          <Select
            value={withShell}
            onValueChange={(value) => {
              if (isWithShellMode(value))
                updateSettings({ terminalCommandSuggestionsWithShellSuggestions: value });
            }}
          >
            <SelectTrigger
              aria-label={WITH_SHELL_SUGGESTIONS_TITLE}
              variant="muted-outline"
              className="w-full sm:w-72"
            >
              <SelectValue>{WITH_SHELL_LABELS[withShell]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {TERMINAL_COMMAND_SUGGESTIONS_WITH_SHELL_MODES.map((mode) => (
                <SelectItem hideIndicator key={mode} value={mode}>
                  {WITH_SHELL_LABELS[mode]}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <AiCommandSuggestionsRow />
      <ClearCommandHistoryRow />
    </>
  );
}

/** Automatic recent chat model in place of an unset or unsupported text generation model. */
const RECENT_CHAT_MODEL = "the model most recently successful in a chat";

/** Off by default. Uses the text generation model, or the recent chat model like the server. */
function AiCommandSuggestionsRow() {
  const aiOn = useSettings((settings) => settings.terminalCommandAiSuggestions);
  const selection = useSettings((settings) => settings.textGenerationModelSelection);
  const providers = useServerProviders();
  const { updateSettings } = useUpdateSettings();
  const supported = selection !== null && isTerminalCommandAiProvider(selection.provider);
  const setName = selection
    ? (getProviderModels(providers, selection.provider).find(
        (model) => model.slug === selection.model,
      )?.name ?? formatSlugAsDisplayName(selection.model))
    : null;
  const modelName = supported && setName ? setName : RECENT_CHAT_MODEL;
  return (
    <SettingsRow
      title={AI_COMMAND_SUGGESTIONS_TITLE}
      description={describeAiCommandSuggestions(modelName)}
      searchTerms={["ai", "autocomplete", "ghost text", "model", "suggestion"]}
      status={
        <span className="text-xs">
          {selection === null
            ? "Automatic"
            : supported
              ? `Uses ${setName}`
              : `${setName} can't do this, so the recent chat model is used`}
          {" · "}
          <SettingsAnchorLink anchorId={SETTINGS_ANCHORS.textGenerationModel}>
            {supported ? "Change model" : "Choose a model"}
          </SettingsAnchorLink>
        </span>
      }
      control={
        <Switch
          tone="success"
          checked={aiOn}
          onCheckedChange={(checked) =>
            updateSettings({ terminalCommandAiSuggestions: Boolean(checked) })
          }
          aria-label={AI_COMMAND_SUGGESTIONS_TITLE}
        />
      }
    />
  );
}

/** Hidden until the native API is ready. */
function ClearCommandHistoryRow() {
  const clear = readNativeApi()?.terminal.commandHistoryClear;
  const actionButtonRef = useRef<HTMLButtonElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!clear) return null;

  const confirm = async () => {
    setBusy(true);
    try {
      const { deleted } = await clear();
      // This window's cached suggestions too, so cleared commands stop showing at once.
      terminalSuggestionHistory.clear();
      setOpen(false);
      toastManager.add({ type: "success", title: describeClearedCommandHistory(deleted) });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Could not clear command history",
        description: error instanceof Error ? error.message : "An error occurred.",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SettingsRow
        title={CLEAR_COMMAND_HISTORY_TITLE}
        description="Removes every command bigbud has kept for suggestions. Your shell's own history is not changed."
        searchTerms={["delete history", "forget commands", "privacy"]}
        control={
          <Button
            ref={actionButtonRef}
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => setOpen(true)}
          >
            Clear
          </Button>
        }
      />
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !busy) setOpen(false);
        }}
      >
        <AlertDialogPopup
          className="max-w-md p-0"
          bottomStickOnMobile={false}
          initialFocus={cancelButtonRef}
          finalFocus={actionButtonRef}
        >
          <ConfirmationPanel
            title="Clear command history?"
            description="bigbud forgets every command it kept for suggestions. This cannot be undone."
            cancelLabel="Cancel"
            confirmLabel="Clear history"
            confirmVariant="destructive"
            busy={busy}
            cancelDisabled={busy}
            cancelButtonRef={cancelButtonRef}
            onCancel={() => setOpen(false)}
            onConfirm={() => void confirm()}
          />
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
