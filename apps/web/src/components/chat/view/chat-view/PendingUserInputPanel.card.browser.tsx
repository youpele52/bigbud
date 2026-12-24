import "../../../../index.css";
import { ApprovalRequestId } from "@bigbud/contracts/core/baseSchemas";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { PendingUserInput } from "../../../../logic/session/session.logic";
import { resetWsConnectionStateForTests } from "../../../../rpc/wsConnectionState";
import { resetComposerDraftStore } from "../../../../stores/composer/composer.store.test.utils";
import { createSendControl, installSendApi } from "../ChatView.sendTurn.browser-helpers";
import { recentId, resetProjectGateStore } from "../ThreadProjectGate.test-helpers";
import { PendingAnswerFlowHarness } from "./PendingUserInputPanel.browser-helpers";

const request: PendingUserInput = {
  requestId: ApprovalRequestId.make("card-request"),
  createdAt: "2026-12-19T00:00:00.000Z",
  questions: [
    {
      id: "delegation",
      header: "Delegation",
      question: "Should the reviewer run as a subagent here or as a separate thread?",
      options: [
        { label: "Subagents here", description: "Findings are relayed in this thread" },
        { label: "Separate threads", description: "Watch each thread directly" },
      ],
      multiSelect: false,
    },
    {
      id: "areas",
      header: "Areas",
      question: "Which areas should change?",
      options: [
        { label: "Server", description: "Backend" },
        { label: "Web", description: "Frontend" },
      ],
      multiSelect: true,
    },
  ],
};

let mounted: Awaited<ReturnType<typeof render>> | undefined;
beforeEach(() => {
  localStorage.clear();
  resetProjectGateStore();
  resetComposerDraftStore();
  resetWsConnectionStateForTests();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

it("titles the card Question with composer curves, hides the agent heading, and answers every question", async () => {
  await installSendApi();
  const respond = vi.fn();
  mounted = await render(
    <PendingAnswerFlowHarness
      threadId={recentId}
      input={request}
      control={createSendControl()}
      onRespond={respond}
      overrides={{}}
    />,
  );
  const title = page.getByText("Question", { exact: true });
  await expect.element(title).toBeVisible();
  const headingLabel = title.element();
  const card = headingLabel.closest<HTMLElement>("[data-pending-user-input-panel]")!;
  expect(headingLabel.parentElement?.textContent).not.toContain("Needs you");
  expect(headingLabel.nextElementSibling?.matches('svg.text-warning[aria-hidden="true"]')).toBe(
    true,
  );
  expect(card.className).toContain("rounded-(--card-surface-radius)");
  expect(card.classList.contains("rounded-lg")).toBe(false);
  // The heading stays in the DOM for citation offsets but is never shown.
  const heading = () => card.querySelector<HTMLElement>('[data-chat-cite-region="header"]')!;
  expect(heading().textContent).toBe("1. Delegation");
  expect(heading().hidden).toBe(true);
  await expect.element(page.getByText(request.questions[0]!.question)).toBeVisible();
  await expect.element(page.getByText("1 of 2")).toBeVisible();
  // Options stack as full-width rows with the description underneath.
  const first = page.getByRole("radio", { name: /Subagents here/ });
  await expect.element(first).toBeInTheDocument();
  await page.getByText("Subagents here", { exact: true }).click();
  await expect.element(first).toBeChecked();
  // The screen-reader-only input must stay inside its row, or focusing it scrolls an outer
  // overflow-hidden app container and shifts the whole window.
  const input = first.element() as HTMLInputElement;
  expect(input.offsetParent).toBe(input.closest("label"));
  await page.getByRole("textbox", { name: "Answer text" }).fill("two rounds");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect.element(page.getByText("2 of 2")).toBeVisible();
  expect(heading().textContent).toBe("2. Areas");
  expect(heading().hidden).toBe(true);
  await page.getByText("Web", { exact: true }).click();
  await page.getByRole("button", { name: "Submit answer" }).click();
  expect(respond).toHaveBeenCalledExactlyOnceWith(request.requestId, {
    delegation: "Subagents here\ntwo rounds",
    areas: "Web",
  });
});
