import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PendingUserInputPanel } from "~/components/chat/view/chat-view/PendingUserInputPanel";
import { derivePendingUserInputProgress } from "~/logic/user-input/pending.logic";

import { parityQuestion } from "../../../../test-fixtures/MobileParityReference.data";
import { MobileComposerPendingUserInput } from "./MobileComposerPendingUserInput";

function renderQuestion(request = parityQuestion) {
  const progress = derivePendingUserInputProgress(request.questions, {}, 0);
  return {
    desktop: renderToStaticMarkup(
      <PendingUserInputPanel
        pendingUserInput={request}
        progress={progress}
        onToggleOption={() => {}}
        onSelectQuestion={() => {}}
      />,
    ),
    mobile: renderToStaticMarkup(
      <MobileComposerPendingUserInput
        pendingUserInput={request}
        answers={{}}
        questionIndex={0}
        isResponding={false}
        onToggleOption={() => {}}
      />,
    ),
  };
}

describe("current desktop/mobile pending question presentation", () => {
  it("marks the question for attention and shares its title and truthful composer guidance", () => {
    const { desktop, mobile } = renderQuestion();
    for (const text of ["Branch", "Which branch should be used?"]) {
      expect(desktop).toContain(text);
      expect(mobile).toContain(text);
    }
    // The desktop card header uses the sidebar's amber question icon; mobile keeps the label.
    expect(desktop).toContain("text-warning");
    expect(mobile).toContain("Needs you");
    // Desktop answers in the question card's own box; mobile answers in the message box.
    expect(desktop).toContain("Add context in the answer box, or just submit your selection.");
    expect(mobile).toContain("Add context in the message box, or just send your selection.");
    expect(mobile).not.toContain("uppercase");
    expect(mobile).toContain("min-h-11");
    expect(mobile).toContain('role="radiogroup"');
  });

  it("shares free-text instructions without implying an option is required", () => {
    const request = {
      ...parityQuestion,
      questions: [{ ...parityQuestion.questions[0]!, options: [] }],
    };
    const { desktop, mobile } = renderQuestion(request);
    expect(desktop).toContain("Type your answer in the answer box.");
    expect(mobile).toContain("Type your answer in the message box and send.");
    expect(mobile).not.toContain('role="radiogroup"');
  });
});
