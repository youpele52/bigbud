import type { ModelSelection, OrchestrationThread } from "@bigbud/contracts";
import type { ServerConfig } from "@bigbud/contracts/server/server";
import type { ProviderModeSelection } from "@bigbud/contracts/orchestration/orchestration.providerModes.ts";
import {
  applyModeOptionChange,
  displayedModeSelection,
  displayModeGroups,
  displayModeSelection,
} from "~/components/chat/common/ComposerModeGroups.logic";
import type { MobileDraftThread } from "../../../../lib/mobileDraftThread";
import { mobileDraftModes } from "../../../../screens/MobileThread.modes";

export interface MobileModesProps {
  thread: OrchestrationThread | null;
  draft: MobileDraftThread | null;
  config: ServerConfig | null;
  provider: ModelSelection["provider"];
  onChange: (selection: ProviderModeSelection) => void;
}

export function mobileModeBlocksSend(props?: MobileModesProps) {
  if (!props) return false;
  // A send triggers recovery after a server restart. The server verifies
  // the saved request before submitting the prompt.
  if (props.thread) return false;
  return !!props.draft && !mobileDraftModes(props.draft, props.provider, props.config);
}

export function MobileComposerModes({
  thread,
  draft,
  config,
  provider,
  onChange,
  disabled,
}: MobileModesProps & { disabled: boolean }) {
  const groups = config?.providers.find((entry) => entry.provider === provider)?.modeGroups;
  if (!groups?.length || (thread && thread.modelSelection.provider !== provider)) return null;
  const modes = thread ?? (draft && mobileDraftModes(draft, provider, config));
  if (!thread && !draft) return null;
  const selection =
    thread?.pendingSelection ??
    displayedModeSelection(
      groups,
      modes?.providerModeSelection,
      modes?.runtimeMode ?? "approval-required",
      modes?.interactionMode ?? "default",
    );
  const shown = displayModeSelection(groups, selection);
  return (
    <>
      {thread?.pendingSelection && (
        <p role="status" className="px-2 text-xs text-blue-500">
          Pending mode change. Sending will verify it before your message runs.
        </p>
      )}
      {!modes && (
        <p role="status" className="px-2 text-xs text-amber-600">
          The saved mode is unavailable. Choose a mode before sending.
        </p>
      )}
      <div className="flex shrink-0 gap-2 px-2">
        {displayModeGroups(groups).map((group) => (
          <label
            key={group.id}
            className="flex min-w-0 flex-1 items-center gap-1 text-xs text-muted-foreground"
          >
            {group.label}
            <select
              aria-label={group.label}
              className="min-h-11 min-w-0 flex-1 truncate rounded-md bg-background px-1 text-sm text-foreground"
              disabled={disabled || !!thread?.pendingSelection}
              value={modes ? (shown[group.id]?.option ?? "") : ""}
              onChange={(event) =>
                onChange(
                  applyModeOptionChange(groups, selection, group.id, event.currentTarget.value),
                )
              }
            >
              <option value="" disabled>
                Choose
              </option>
              {group.options.map((option) => (
                <option key={option.id} value={option.id} disabled={option.available === false}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
    </>
  );
}
