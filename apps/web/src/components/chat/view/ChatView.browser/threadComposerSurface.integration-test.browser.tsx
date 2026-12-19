import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { ThreadComposerSurface } from "../ThreadComposerSurface";
import { createChatViewBrowserTestContext } from "./context";
import { waitForElement } from "./dom";
import { THREAD_ID, WIDE_FOOTER_VIEWPORT } from "./fixtures";
import { createSnapshotWithPendingUserInput } from "./scenarioFixtures";

const ctx = createChatViewBrowserTestContext();
ctx.registerLifecycleHooks();

it("renders the pending question card above the composer when no children are given", async () => {
  const mounted = await ctx.mountChatView({
    viewport: WIDE_FOOTER_VIEWPORT,
    snapshot: createSnapshotWithPendingUserInput(),
  });
  // Automations mount the surface outside the thread route: a bare route over the booted stores.
  const host = document.createElement("div");
  document.body.append(host);
  const surfaceRouter = createRouter({
    routeTree: createRootRoute({
      component: () => <ThreadComposerSurface threadId={THREAD_ID} />,
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    ...(mounted.router.options.Wrap ? { Wrap: mounted.router.options.Wrap } : {}),
  });
  const surface = await render(
    <RouterProvider router={surfaceRouter as unknown as typeof mounted.router} />,
    { container: host },
  );
  try {
    const card = await waitForElement(
      () => host.querySelector<HTMLElement>("[data-pending-question-card]"),
      "Expected the surface to render the pending-question card",
    );
    expect(card.querySelector("[data-pending-user-input-panel]")).not.toBeNull();
    expect(card.textContent).toContain("What should this change cover?");
    const form = await waitForElement(
      () => host.querySelector<HTMLElement>('[data-chat-composer-form="true"]'),
      "Expected the surface to render the composer",
    );
    expect(card.contains(form)).toBe(false);
    expect(card.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  } finally {
    await surface.unmount();
    host.remove();
    await mounted.cleanup();
  }
});
