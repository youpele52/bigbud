import { DEFAULT_UNIFIED_SETTINGS } from "@bigbud/contracts/settings";
import { useLocation } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { Equal } from "effect";
import { FULL_TEXT_GENERATION_PROVIDERS } from "@bigbud/shared/internalTextGeneration";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import {
  getCustomModelOptionsByProvider,
  resolveAppModelSelectionState,
} from "../../models/provider";
import { useServerProviders } from "../../rpc/serverState";
import { ProviderModelPicker } from "../chat/provider/ProviderModelPicker";
import { TraitsPicker } from "../chat/provider/TraitsPicker";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { PromptSuggestionSettingsRows } from "./AiSettingsSection.promptSuggestions";
import {
  selectTextGenerationModel,
  updateTextGenerationModelOptions,
} from "./AiSettingsSection.models";
import { useAutomaticTextGenerationLabel } from "./AiSettingsSection.automaticModel";

export function AiSettingsSection() {
  const settings = useSettings();
  const { updateSettings } = useUpdateSettings();
  const serverProviders = useServerProviders();
  const location = useLocation();
  const modelControl = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (location.hash !== "text-generation-model") return;
    modelControl.current?.scrollIntoView({ block: "center" });
    modelControl.current
      ?.querySelector<HTMLButtonElement>("button")
      ?.focus({ preventScroll: true });
  }, [location]);

  const textGenerationModelSelection = resolveAppModelSelectionState(settings, serverProviders);
  const textGenProvider = textGenerationModelSelection.provider;
  const textGenModel = textGenerationModelSelection.model;
  const textGenModelOptions = textGenerationModelSelection.options;
  const textGenSubProvider =
    "subProviderID" in textGenerationModelSelection
      ? textGenerationModelSelection.subProviderID
      : undefined;
  const gitModelOptionsByProvider = getCustomModelOptionsByProvider(
    settings,
    serverProviders,
    textGenProvider,
    textGenModel,
  );
  const isAutomatic = !settings.textGenerationModelSelection;
  const automaticLabel = useAutomaticTextGenerationLabel(isAutomatic, settings, serverProviders);
  const isGitWritingModelDirty = !Equal.equals(
    settings.textGenerationModelSelection ?? null,
    DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection ?? null,
  );

  return (
    <SettingsSection title="Text generation">
      <SettingsRow
        title="Stream replies"
        description="Display replies live as they arrive."
        resetAction={
          settings.enableAssistantStreaming !==
          DEFAULT_UNIFIED_SETTINGS.enableAssistantStreaming ? (
            <SettingResetButton
              label="stream replies"
              onClick={() =>
                updateSettings({
                  enableAssistantStreaming: DEFAULT_UNIFIED_SETTINGS.enableAssistantStreaming,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            tone="success"
            checked={settings.enableAssistantStreaming}
            onCheckedChange={(checked) =>
              updateSettings({ enableAssistantStreaming: Boolean(checked) })
            }
            aria-label="Stream replies"
          />
        }
      />

      <SettingsRow
        title="Stream thinking"
        description="Display provider thinking live as it arrives."
        resetAction={
          settings.enableThinkingStreaming !== DEFAULT_UNIFIED_SETTINGS.enableThinkingStreaming ? (
            <SettingResetButton
              label="stream thinking"
              onClick={() =>
                updateSettings({
                  enableThinkingStreaming: DEFAULT_UNIFIED_SETTINGS.enableThinkingStreaming,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            tone="success"
            checked={settings.enableThinkingStreaming}
            onCheckedChange={(checked) =>
              updateSettings({ enableThinkingStreaming: Boolean(checked) })
            }
            aria-label="Stream thinking"
          />
        }
      />

      <PromptSuggestionSettingsRows />

      <SettingsRow
        title="Text generation model"
        forceVisible={location.hash === "text-generation-model"}
        description={
          !isAutomatic
            ? "Used first for titles, summaries, Git text, suggestions and voice. If it fails, bigbud uses the model most recently successful in any chat, then the thread’s own, and lets you know."
            : "Automatic: uses the model most recently successful in any chat, then the thread’s own."
        }
        resetAction={
          isGitWritingModelDirty ? (
            <SettingResetButton
              label="text generation model"
              onClick={() =>
                updateSettings({
                  textGenerationModelSelection:
                    DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection,
                })
              }
            />
          ) : null
        }
        control={
          <div
            id="text-generation-model"
            ref={modelControl}
            className="flex flex-wrap items-center justify-end gap-1.5"
          >
            <ProviderModelPicker
              provider={textGenProvider}
              model={textGenSubProvider ? `${textGenModel}::${textGenSubProvider}` : textGenModel}
              allowedProviders={FULL_TEXT_GENERATION_PROVIDERS}
              lockedProvider={null}
              providers={serverProviders}
              modelOptionsByProvider={gitModelOptionsByProvider}
              triggerVariant="outline"
              triggerLabel={isAutomatic ? automaticLabel : undefined}
              triggerClassName="min-w-0 max-w-none shrink-0 text-foreground/90 hover:text-foreground"
              onProviderModelChange={(provider, model, subProviderID) => {
                updateSettings({
                  textGenerationModelSelection: resolveAppModelSelectionState(
                    {
                      ...settings,
                      textGenerationModelSelection: selectTextGenerationModel(
                        provider,
                        model,
                        subProviderID,
                      ),
                    },
                    serverProviders,
                  ),
                });
              }}
            />
            {isAutomatic ? (
              // Traits would have to save a model, which would silently end Automatic.
              <span className="text-xs text-muted-foreground">
                Reasoning options apply once a model is chosen.
              </span>
            ) : (
              <TraitsPicker
                provider={textGenProvider}
                models={
                  serverProviders.find((provider) => provider.provider === textGenProvider)
                    ?.models ?? []
                }
                model={textGenModel}
                subProviderID={textGenSubProvider}
                prompt=""
                onPromptChange={() => {}}
                modelOptions={textGenModelOptions}
                allowPromptInjectedEffort={false}
                triggerVariant="outline"
                triggerClassName="min-w-0 max-w-none shrink-0 text-foreground/90 hover:text-foreground"
                onModelOptionsChange={(nextOptions) => {
                  updateSettings({
                    textGenerationModelSelection: resolveAppModelSelectionState(
                      {
                        ...settings,
                        textGenerationModelSelection: updateTextGenerationModelOptions(
                          textGenerationModelSelection,
                          nextOptions,
                        ),
                      },
                      serverProviders,
                    ),
                  });
                }}
              />
            )}
          </div>
        }
      />
    </SettingsSection>
  );
}
