import { MessageId, type OrchestrationThreadActivity } from "@bigbud/contracts";
import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { makeActivity } from "../../../../logic/session/session.logic.test.helpers";
import { createChatViewBrowserTestContext } from "./context";
import { nextFrame, waitForComposerEditor, waitForElement } from "./dom";
import { BASE_TIME_MS, DEFAULT_VIEWPORT, createSnapshotForTargetUser } from "./fixtures";

const PILL_HEIGHT = 56;
const ctx = createChatViewBrowserTestContext();
ctx.registerLifecycleHooks();

/** A finished work log after the last message, so opening it only adds content below its header. */
const WORK_LOG = Array.from({ length: 10 }, (_, index) =>
  makeActivity({
    id: `collapse-layout-tool-${index}`,
    createdAt: new Date(BASE_TIME_MS + (600 + index) * 1_000).toISOString(),
    kind: "tool.completed",
    summary: `Tool ${index}`,
    tone: "tool",
    payload: { itemType: "command_execution", detail: `echo step ${index}` },
  }),
);

async function mountCollapsedComposer({
  empty,
  activities = [],
}: {
  empty: boolean;
  activities?: OrchestrationThreadActivity[];
}) {
  const snapshot = createSnapshotForTargetUser({
    targetMessageId: MessageId.make("collapse-layout-target"),
    targetText: "Explain the changes",
  });
  const mounted = await ctx.mountChatView({
    viewport: DEFAULT_VIEWPORT,
    snapshot: {
      ...snapshot,
      threads: [{ ...snapshot.threads[0]!, activities, ...(empty ? { messages: [] } : {}) }],
    },
  });
  const form = (await waitForComposerEditor()).closest("form")!;
  const scroller = await waitForElement(
    () => document.querySelector<HTMLElement>("[data-chat-cite-scope]"),
    "Expected the message scroll container",
  );
  const expandTarget = () => form.querySelector<HTMLElement>("[data-chat-composer-expand]");
  await vi.waitFor(() => expect(expandTarget()).not.toBeNull());
  const distanceFromBottom = () =>
    scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
  return {
    mounted,
    form,
    scroller,
    expandTarget,
    formHeight: () => form.getBoundingClientRect().height,
    distanceFromBottom,
    /** Starts from a reader at the bottom, however the first layout settled. */
    settleAtBottom: async () => {
      await vi.waitFor(() => expect(form.getBoundingClientRect().height).toBe(PILL_HEIGHT));
      await nextFrame();
      await nextFrame();
      scroller.scrollTop = scroller.scrollHeight;
      scroller.dispatchEvent(new Event("scroll"));
      await expect.poll(distanceFromBottom).toBeLessThan(2);
    },
    expand: async () => {
      await userEvent.click(expandTarget()!, { position: { x: 10, y: 10 } });
      await vi.waitFor(() => expect(expandTarget()).toBeNull());
    },
    blur: () => (document.activeElement as HTMLElement).blur(),
  };
}

it("keeps the empty-chat logo still when the composer expands and collapses", async () => {
  const view = await mountCollapsedComposer({ empty: true });
  try {
    const logo = await waitForElement(
      () => view.scroller.querySelector<SVGElement>("svg"),
      "Expected the empty-chat logo",
    );
    const top = logo.getBoundingClientRect().top;
    const height = view.formHeight();
    expect(height).toBeGreaterThan(PILL_HEIGHT);

    await view.expand();
    await nextFrame();
    expect(logo.getBoundingClientRect().top).toBe(top);
    expect(view.formHeight()).toBe(height);

    view.blur();
    await vi.waitFor(() => expect(view.expandTarget()).not.toBeNull());
    await nextFrame();
    expect(logo.getBoundingClientRect().top).toBe(top);
  } finally {
    await view.mounted.cleanup();
  }
});

it("fits the pill in a conversation and follows the bottom before each paint", async () => {
  const view = await mountCollapsedComposer({ empty: false });
  try {
    await view.settleAtBottom();
    const bottom = view.form.getBoundingClientRect().bottom;

    // Created after the app's observer, so it sees what that observer left for this frame's paint.
    const distances: number[] = [];
    const observer = new ResizeObserver(() => distances.push(view.distanceFromBottom()));
    observer.observe(view.form);
    await vi.waitFor(() => expect(distances).toHaveLength(1));

    await view.expand();
    await vi.waitFor(() => expect(distances).toHaveLength(2));
    expect(view.formHeight()).toBeGreaterThan(PILL_HEIGHT);
    expect(view.form.getBoundingClientRect().bottom).toBe(bottom);

    view.blur();
    await vi.waitFor(() => expect(distances).toHaveLength(3));
    observer.disconnect();
    expect(view.formHeight()).toBe(PILL_HEIGHT);
    expect(Math.max(...distances)).toBeLessThan(2);
  } finally {
    await view.mounted.cleanup();
  }
});

it("does not move a scrolled-up reader when the composer changes height", async () => {
  const view = await mountCollapsedComposer({ empty: false });
  try {
    await view.settleAtBottom();
    view.scroller.scrollTop = 0;
    view.scroller.dispatchEvent(new Event("scroll"));
    await nextFrame();
    await view.expand();
    await nextFrame();
    expect(view.scroller.scrollTop).toBe(0);
    view.blur();
    await vi.waitFor(() => expect(view.formHeight()).toBe(PILL_HEIGHT));
    await nextFrame();
    expect(view.scroller.scrollTop).toBe(0);
  } finally {
    await view.mounted.cleanup();
  }
});

it("waits for an outside press to end before collapsing", async () => {
  const view = await mountCollapsedComposer({ empty: false });
  try {
    await view.expand();
    const height = view.formHeight();
    view.scroller.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    view.blur();
    await new Promise((resolve) => window.setTimeout(resolve, 100));
    expect(view.expandTarget()).toBeNull();
    expect(view.formHeight()).toBe(height);

    view.scroller.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    await vi.waitFor(() => expect(view.formHeight()).toBe(PILL_HEIGHT));
  } finally {
    await view.mounted.cleanup();
  }
});

async function mountWithWorkLog() {
  const view = await mountCollapsedComposer({ empty: false, activities: WORK_LOG });
  const accordion = await waitForElement(
    () => view.scroller.querySelector<HTMLDetailsElement>('[data-slot="activity-accordion"]'),
    "Expected the work log",
  );
  await view.settleAtBottom();
  return {
    ...view,
    headerTop: () => accordion.getBoundingClientRect().top,
    /** Real clicks, so the press also blurs the composer. */
    openWorkLog: async () => {
      await userEvent.click(accordion.querySelector("summary")!, { position: { x: 10, y: 8 } });
      await vi.waitFor(() => expect(accordion.open).toBe(true));
    },
    showAllEntries: async () => {
      // The toggle is pinned over the header, outside the disclosure itself.
      const toggle = [...accordion.parentElement!.querySelectorAll("button")].find((button) =>
        button.textContent?.startsWith("Show "),
      );
      await userEvent.click(toggle!);
      await vi.waitFor(() => expect(accordion.textContent).toContain("Tool 0"));
    },
  };
}

const settle = async () => {
  for (let frame = 0; frame < 4; frame += 1) await nextFrame();
};

it("keeps a clicked work log in place when that click collapses the composer", async () => {
  const view = await mountWithWorkLog();
  try {
    await view.openWorkLog();
    await view.settleAtBottom();
    await view.expand();
    await settle();
    expect(view.distanceFromBottom()).toBeLessThan(2);

    const top = view.headerTop();
    await view.showAllEntries();
    await vi.waitFor(() => expect(view.formHeight()).toBe(PILL_HEIGHT));
    await settle();
    expect(view.headerTop()).toBeCloseTo(top, 0);
  } finally {
    await view.mounted.cleanup();
  }
});

it("keeps an opened work log in place when the composer then expands and collapses", async () => {
  const view = await mountWithWorkLog();
  try {
    await view.openWorkLog();
    // Opening re-measures the rows above; only what the composer does afterwards matters here.
    await settle();
    const top = view.headerTop();
    // One entry is less growth than the near-bottom threshold, and must hold just the same.
    expect(view.distanceFromBottom()).toBeGreaterThan(2);
    expect(view.distanceFromBottom()).toBeLessThan(64);
    await view.expand();
    await settle();
    expect(view.headerTop()).toBeCloseTo(top, 0);

    view.blur();
    await vi.waitFor(() => expect(view.formHeight()).toBe(PILL_HEIGHT));
    await settle();
    expect(view.headerTop()).toBeCloseTo(top, 0);

    // Returning to the bottom resumes following.
    await view.settleAtBottom();
    await view.expand();
    await settle();
    expect(view.distanceFromBottom()).toBeLessThan(2);
  } finally {
    await view.mounted.cleanup();
  }
});
