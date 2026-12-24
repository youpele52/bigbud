import type { UserInputQuestion } from "@bigbud/contracts/orchestration/providerRuntime.payloads.ts";
import { PendingUserInputChoice } from "@bigbud/ui/pendingUserInputChoice";

import { cn } from "~/lib/utils";
import { visibleUserInputOptionDescription } from "../../../../logic/user-input/option.logic";
import type { PendingUserInputPanelModel } from "./PendingUserInputPanel.logic";

interface PendingUserInputOptionsProps {
  model: PendingUserInputPanelModel;
  requestId: string;
  disabled: boolean;
  onToggleOption: (
    questionId: string,
    option: UserInputQuestion["options"][number],
    optionIndex: number,
  ) => void;
}

const ROW_CLASS_NAME =
  "relative flex w-full cursor-pointer select-text items-start gap-2.5 rounded-xl border border-border bg-card px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-accent has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring";
const ROW_SELECTED_CLASS_NAME = "border-primary bg-primary/8 hover:bg-primary/12";

/** Radio dot or checkbox square; the native input stays screen-reader only inside the label. */
function ChoiceIndicator({ multiple, selected }: { multiple: boolean; selected: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "mt-0.5 flex size-3.5 shrink-0 items-center justify-center border-[1.5px]",
        multiple ? "rounded-[4px]" : "rounded-full",
        selected ? "border-primary" : "border-muted-foreground",
      )}
    >
      {selected ? (
        <span className={cn("size-1.5 bg-primary", multiple ? "rounded-[1px]" : "rounded-full")} />
      ) : null}
    </span>
  );
}

/** Full-width option rows with the description underneath. */
export function PendingUserInputOptions({
  model,
  requestId,
  disabled,
  onToggleOption,
}: PendingUserInputOptionsProps) {
  const { question } = model;
  return (
    <div
      data-chat-cite-region="options"
      role={model.multiple ? "group" : "radiogroup"}
      aria-label={model.detail || model.title}
      className="mt-2.5 flex flex-col gap-1.5"
    >
      {model.options.map(({ key, option, optionIndex, selected }) => {
        const description = visibleUserInputOptionDescription(option);
        return (
          <PendingUserInputChoice
            key={key}
            type={model.multiple ? "checkbox" : "radio"}
            name={`pending-${requestId}-${question.id}`}
            checked={selected}
            disabled={disabled}
            onToggle={() => onToggleOption(question.id, option, optionIndex)}
            className={cn(
              ROW_CLASS_NAME,
              selected && ROW_SELECTED_CLASS_NAME,
              disabled && "pointer-events-none opacity-64",
            )}
          >
            <ChoiceIndicator multiple={model.multiple} selected={selected} />
            <span className="min-w-0">
              <span className="font-medium">{option.label}</span>
              {description ? (
                <span className="mt-px block text-xs text-muted-foreground">{description}</span>
              ) : null}
            </span>
          </PendingUserInputChoice>
        );
      })}
    </div>
  );
}
