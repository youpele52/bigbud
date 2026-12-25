import { toastManager } from "../ui/toast.manager";
import { defaultIcon, saveIcon, useAppIcon } from "../../hooks/useAppIcon";
import { isCustomIcon } from "@bigbud/shared/appIcon";
import { PROVIDER_KINDS } from "@bigbud/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@bigbud/contracts/settings";
import { Equal } from "effect";
import { useCallback, useMemo } from "react";
import { useTheme } from "../../hooks/useTheme";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { ensureNativeApi, readNativeApi } from "../../rpc/nativeApi";

export function useSettingsRestore(onRestored?: () => void) {
  const { preference } = useAppIcon();
  const customIcon = isCustomIcon(preference);
  const { theme, setTheme } = useTheme();
  const settings = useSettings();
  const { resetSettings } = useUpdateSettings();

  const isGitWritingModelDirty = !Equal.equals(
    settings.textGenerationModelSelection ?? null,
    DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection ?? null,
  );
  const areProviderSettingsDirty = PROVIDER_KINDS.some((provider) => {
    const currentSettings = settings.providers[provider];
    const defaultSettings = DEFAULT_UNIFIED_SETTINGS.providers[provider];
    return !Equal.equals(currentSettings, defaultSettings);
  });

  const changedSettingLabels = useMemo(
    () => [
      ...(customIcon ? ["App icon"] : []),
      ...(theme !== "system" ? ["Theme"] : []),
      ...(settings.windowMaterial !== DEFAULT_UNIFIED_SETTINGS.windowMaterial
        ? ["Window Material"]
        : []),
      ...(settings.timestampFormat !== DEFAULT_UNIFIED_SETTINGS.timestampFormat
        ? ["Time format"]
        : []),
      ...(settings.diffWordWrap !== DEFAULT_UNIFIED_SETTINGS.diffWordWrap
        ? ["Diff line wrapping"]
        : []),
      ...(settings.enableAssistantStreaming !== DEFAULT_UNIFIED_SETTINGS.enableAssistantStreaming
        ? ["Stream replies"]
        : []),
      ...(settings.enableThinkingStreaming !== DEFAULT_UNIFIED_SETTINGS.enableThinkingStreaming
        ? ["Stream thinking"]
        : []),
      ...(settings.promptSuggestions !== DEFAULT_UNIFIED_SETTINGS.promptSuggestions
        ? ["Prompt suggestions"]
        : []),
      ...(settings.generatedPromptSuggestions !==
      DEFAULT_UNIFIED_SETTINGS.generatedPromptSuggestions
        ? ["Generate suggestions"]
        : []),
      ...(settings.workspaceFallbackThreads !== DEFAULT_UNIFIED_SETTINGS.workspaceFallbackThreads
        ? ["Project fallback threads"]
        : []),
      ...(settings.defaultThreadEnvMode !== DEFAULT_UNIFIED_SETTINGS.defaultThreadEnvMode
        ? ["New thread mode"]
        : []),
      ...(settings.confirmThreadArchive !== DEFAULT_UNIFIED_SETTINGS.confirmThreadArchive
        ? ["Archive confirmation"]
        : []),
      ...(settings.confirmThreadDelete !== DEFAULT_UNIFIED_SETTINGS.confirmThreadDelete
        ? ["Delete confirmation"]
        : []),
      ...(isGitWritingModelDirty ? ["Git writing model"] : []),
      ...(areProviderSettingsDirty ? ["Providers"] : []),
      ...(settings.enableTaskCompletionToasts !==
      DEFAULT_UNIFIED_SETTINGS.enableTaskCompletionToasts
        ? ["Task completion toasts"]
        : []),
      ...(settings.enableSystemTaskCompletionNotifications !==
      DEFAULT_UNIFIED_SETTINGS.enableSystemTaskCompletionNotifications
        ? ["System notifications"]
        : []),
      ...(settings.permissionRequestToastLifetimeSeconds !==
      DEFAULT_UNIFIED_SETTINGS.permissionRequestToastLifetimeSeconds
        ? ["Permission toast duration"]
        : []),
      ...(settings.permissionRequestTimeoutAction !==
      DEFAULT_UNIFIED_SETTINGS.permissionRequestTimeoutAction
        ? ["Permission timeout action"]
        : []),
      ...(settings.contextWindowWarningThresholdTokens !==
      DEFAULT_UNIFIED_SETTINGS.contextWindowWarningThresholdTokens
        ? ["Context window warning threshold"]
        : []),
    ],
    [
      areProviderSettingsDirty,
      isGitWritingModelDirty,
      settings.confirmThreadArchive,
      settings.confirmThreadDelete,
      settings.defaultThreadEnvMode,
      settings.diffWordWrap,
      settings.enableAssistantStreaming,
      settings.enableThinkingStreaming,
      settings.promptSuggestions,
      settings.generatedPromptSuggestions,
      settings.workspaceFallbackThreads,
      settings.contextWindowWarningThresholdTokens,
      settings.enableTaskCompletionToasts,
      settings.enableSystemTaskCompletionNotifications,
      settings.permissionRequestToastLifetimeSeconds,
      settings.permissionRequestTimeoutAction,
      settings.timestampFormat,
      settings.windowMaterial,
      customIcon,
      theme,
    ],
  );

  const restoreDefaults = useCallback(async () => {
    if (changedSettingLabels.length === 0) return;
    const api = readNativeApi();
    const confirmed = await (api ?? ensureNativeApi()).dialogs.confirm(
      ["Restore default settings?", `This will reset: ${changedSettingLabels.join(", ")}.`].join(
        "\n",
      ),
    );
    if (!confirmed) return;

    const iconRestored = !customIcon || (await saveIcon(defaultIcon));
    setTheme("system");
    resetSettings();
    if (!iconRestored) {
      toastManager.add({
        type: "error",
        title: "Could not restore the app icon",
        description: "Other settings were reset. Try resetting the icon again in Appearance.",
      });
      return;
    }
    onRestored?.();
  }, [customIcon, changedSettingLabels, onRestored, resetSettings, setTheme]);

  return {
    changedSettingLabels,
    restoreDefaults,
  };
}
