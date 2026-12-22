import type { UserInputQuestion } from "@bigbud/contracts/orchestration/providerRuntime.payloads.ts";
import { pendingUserInputPresentationStyles } from "@bigbud/ui/pendingUserInputPresentation";
import { BubbleChatQuestionIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useMemo, useRef, type RefObject } from "react";

import type { PendingUserInput } from "../../../../logic/session/session.logic";
import type { PendingUserInputProgress } from "../../../../logic/user-input/pending.logic";
import { Button } from "../../../ui/button";
import { ChatInlineCard } from "../../common/ChatInlineCard";
import { useChatCitationActions } from "../../common/ChatCitation.context";
import { UserInputFieldHint } from "../../messages/UserInputFieldHint";
import {
  derivePendingUserInputPanelModel,
  pendingUserInputAnswerPlaceholder,
} from "./PendingUserInputPanel.logic";
import { PendingUserInputNav } from "./PendingUserInputPanel.nav";
import { PendingUserInputOptions } from "./PendingUserInputPanel.options";

interface PendingUserInputPanelProps {
  pendingUserInput: Pick<PendingUserInput, "requestId" | "questions">;
  progress: PendingUserInputProgress;
  disabled?: boolean;
  canSubmit?: boolean;
  onSubmit?: (() => void) | undefined;
  onChangeCustomAnswer?: (questionId: string, value: string) => void;
  onToggleOption: (
    questionId: string,
    option: UserInputQuestion["options"][number],
    optionIndex: number,
  ) => void;
  onSelectQuestion: (questionIndex: number) => void;
}

/**
 * Brings a cited pending question on screen, then lets the citation highlight run. The card is its
 * own cite scope, so the highlight cannot scroll the chat to it. The reveal is instant: a smooth
 * scroll across the virtualized timeline is cancelled by the virtualizer's measurement scrolls.
 */
function useQuestionCitationFocus(
  cardRef: RefObject<HTMLElement | null>,
  requestId: string,
  questions: PendingUserInputPanelProps["pendingUserInput"]["questions"],
  activeQuestionId: string | undefined,
  onSelectQuestion: (questionIndex: number) => void,
) {
  const actions = useChatCitationActions();
  const focus = actions?.questionFocus;
  const handled = useRef<number | null>(null);
  useEffect(() => {
    if (!actions || !focus || focus.requestId !== requestId || handled.current === focus.token)
      return;
    const index = questions.findIndex((question) => question.id === focus.questionId);
    if (index >= 0 && questions[index]!.id !== activeQuestionId) {
      onSelectQuestion(index);
      return;
    }
    handled.current = focus.token;
    cardRef.current?.scrollIntoView({ block: "nearest" });
    actions.onQuestionFocused(focus.token);
  }, [actions, activeQuestionId, cardRef, focus, onSelectQuestion, questions, requestId]);
}

const QUESTION_TEXT = "whitespace-pre-wrap break-words text-sm text-foreground";

const CARD_HEADER_CLASS_NAME =
  "flex min-h-6 items-center gap-2 border-border/65 bg-muted/20 py-2.5";

/**
 * A pending question as a chat card titled "Question", with the composer's curves. The agent's
 * own heading is never shown; answer text is separate from chat.
 */
export function PendingUserInputPanel({
  pendingUserInput,
  progress,
  disabled = false,
  canSubmit = false,
  onSubmit,
  onChangeCustomAnswer,
  onToggleOption,
  onSelectQuestion,
}: PendingUserInputPanelProps) {
  const { requestId, questions } = pendingUserInput;
  const model = useMemo(
    () => derivePendingUserInputPanelModel({ questions, progress }),
    [questions, progress],
  );
  const cardRef = useRef<HTMLElement>(null);
  useQuestionCitationFocus(cardRef, requestId, questions, model?.question.id, onSelectQuestion);
  if (!model) return null;
  const { question } = model;
  return (
    <ChatInlineCard
      ref={cardRef}
      data-chat-cite-scope
      data-pending-user-input-panel
      aria-label="Question from the agent"
      className="min-w-0 rounded-(--card-surface-radius)"
      headerClassName={CARD_HEADER_CLASS_NAME}
      header={
        <>
          <span>Question</span>
          <HugeiconsIcon
            aria-hidden="true"
            icon={BubbleChatQuestionIcon}
            size={14}
            className="shrink-0 text-warning"
          />
          <span className="ml-auto flex items-center gap-2">
            <PendingUserInputNav
              model={model}
              disabled={disabled}
              onSelectQuestion={onSelectQuestion}
            />
          </span>
        </>
      }
    >
      <div data-chat-cite-request-id={requestId} className="px-4 pt-3 pb-3.5">
        <div key={question.id} data-chat-cite-question-id={question.id}>
          <UserInputFieldHint question={question} />
          <div data-chat-cite-content data-chat-cite-region="prompt">
            {/* Hidden, not removed, so citation offsets match answered history. Without a
                distinct detail it is the question itself, so it reads like one. */}
            <p
              data-chat-cite-region="header"
              hidden={Boolean(model.detail)}
              className={model.detail ? pendingUserInputPresentationStyles.title : QUESTION_TEXT}
            >
              {model.title}
            </p>
            {model.detail ? (
              <p data-chat-cite-region="question" className={QUESTION_TEXT}>
                {model.detail}
              </p>
            ) : null}
            {model.options.length > 0 ? (
              <PendingUserInputOptions
                model={model}
                requestId={requestId}
                disabled={disabled}
                onToggleOption={onToggleOption}
              />
            ) : null}
          </div>
        </div>
        {onChangeCustomAnswer ? (
          <textarea
            aria-label="Answer text"
            placeholder={pendingUserInputAnswerPlaceholder(question)}
            rows={2}
            className="mt-2.5 w-full rounded-xl border border-border bg-card px-3 py-2 text-sm"
            value={progress.customAnswer}
            disabled={disabled}
            onChange={(event) => onChangeCustomAnswer(question.id, event.target.value)}
          />
        ) : null}
        {onSubmit ? (
          <div className="mt-2.5 flex justify-end">
            <Button
              type="button"
              size="sm"
              className="rounded-full px-3.5"
              disabled={disabled || (progress.isLastQuestion ? !canSubmit : !progress.canAdvance)}
              onClick={
                progress.isLastQuestion ? onSubmit : () => onSelectQuestion(model.questionIndex + 1)
              }
            >
              {progress.isLastQuestion ? "Submit answer" : "Continue"}
            </Button>
          </div>
        ) : null}
        {model.hint ? (
          <p className={pendingUserInputPresentationStyles.hint}>{model.hint}</p>
        ) : null}
        {model.textIgnored ? (
          <p role="status" className="mt-2 text-xs text-amber-600 dark:text-amber-400">
            This question sends only the chosen option; your typed text will not be included.
          </p>
        ) : null}
      </div>
    </ChatInlineCard>
  );
}
