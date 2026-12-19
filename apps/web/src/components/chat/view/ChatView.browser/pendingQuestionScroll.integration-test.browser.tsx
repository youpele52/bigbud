import { expect, it } from "vitest";

import { createChatViewBrowserTestContext } from "./context";
import { nextFrame, waitForElement } from "./dom";
import { WIDE_FOOTER_VIEWPORT } from "./fixtures";
import { createSnapshotWithPendingUserInput } from "./scenarioFixtures";

const ctx = createChatViewBrowserTestContext();
ctx.registerLifecycleHooks();

async function mountPendingQuestion() {
  const mounted = await ctx.mountChatView({
    viewport: WIDE_FOOTER_VIEWPORT,
    snapshot: createSnapshotWithPendingUserInput(),
  });
  const card = await waitForElement(
    () => document.querySelector<HTMLElement>("[data-pending-question-card]"),
    "Expected the pending-question card",
  );
  const scroller = await waitForElement(
    () => document.querySelector<HTMLElement>("div.overflow-y-auto.overscroll-y-contain"),
    "Unable to find ChatView message scroll container.",
  );
  const distanceFromBottom = () =>
    scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
  // DOM clicks (not page clicks) so the browser never scrolls the card into view for us.
  const advance = (label: string) => {
    [...card.querySelectorAll<HTMLLabelElement>("label")]
      .find((option) => option.textContent?.includes(label))!
      .querySelector("input")!
      .click();
    [...card.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent?.trim() === "Continue")!
      .click();
  };
  const questionVisible = (text: string) =>
    [...card.querySelectorAll("p, div, span")].some((node) => node.textContent === text);
  return { mounted, card, scroller, distanceFromBottom, advance, questionVisible };
}

it("keeps the view at the bottom when the card appears and when it advances", async () => {
  const { mounted, distanceFromBottom, advance, questionVisible } = await mountPendingQuestion();
  try {
    await expect.poll(distanceFromBottom).toBeLessThan(2);
    advance("Tight");
    await expect
      .poll(() => questionVisible("How aggressive should the imaginary plan be?"))
      .toBe(true);
    await nextFrame();
    await expect.poll(distanceFromBottom).toBeLessThan(2);
  } finally {
    await mounted.cleanup();
  }
});

it("does not pull a scrolled-up reader to the bottom when the next question shows", async () => {
  const { mounted, scroller, distanceFromBottom, advance, questionVisible } =
    await mountPendingQuestion();
  try {
    await expect.poll(distanceFromBottom).toBeLessThan(2);
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event("scroll"));
    await nextFrame();
    expect(scroller.scrollTop).toBe(0);
    advance("Tight");
    await expect
      .poll(() => questionVisible("How aggressive should the imaginary plan be?"))
      .toBe(true);
    await nextFrame();
    await nextFrame();
    expect(scroller.scrollTop).toBeLessThan(scroller.clientHeight);
    expect(distanceFromBottom()).toBeGreaterThan(scroller.clientHeight);
  } finally {
    await mounted.cleanup();
  }
});
