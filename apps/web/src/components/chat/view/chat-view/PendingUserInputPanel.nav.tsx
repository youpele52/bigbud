import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";

import { Button } from "../../../ui/button";
import type { PendingUserInputPanelModel } from "./PendingUserInputPanel.logic";

/** "2 of 4" with previous/next arrows; renders nothing for single-question requests. */
export function PendingUserInputNav({
  model,
  disabled,
  onSelectQuestion,
}: {
  model: PendingUserInputPanelModel;
  disabled: boolean;
  onSelectQuestion: (questionIndex: number) => void;
}) {
  if (!model.counterLabel) return null;
  const arrowClassName = "rounded-full";
  return (
    <>
      <span className="text-xs font-normal text-muted-foreground" aria-live="polite">
        {model.counterLabel}
      </span>
      <span className="ml-auto flex items-center gap-0.5">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Previous question"
          className={arrowClassName}
          disabled={disabled || !model.canGoPrevious}
          onClick={() => onSelectQuestion(model.questionIndex - 1)}
        >
          <ChevronLeftIcon />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Next question"
          className={arrowClassName}
          disabled={disabled || !model.canGoNext}
          onClick={() => onSelectQuestion(model.questionIndex + 1)}
        >
          <ChevronRightIcon />
        </Button>
      </span>
    </>
  );
}
