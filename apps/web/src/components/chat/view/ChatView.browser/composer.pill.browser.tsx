import { MessageId } from "@bigbud/contracts";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useStore } from "~/stores/main";
import { createChatViewBrowserTestContext } from "./context";
import { findComposerProviderModelPicker, waitForComposerEditor } from "./dom";
import { DEFAULT_VIEWPORT, THREAD_ID, createSnapshotForTargetUser } from "./fixtures";

const ctx = createChatViewBrowserTestContext();
ctx.registerLifecycleHooks();

it("sends a single line from the pill and restores the empty pill after dispatch", async () => {
  const dispatch = vi.fn(() => ({ sequence: 2 }));
  const mounted = await ctx.mountChatView({
    viewport: DEFAULT_VIEWPORT,
    snapshot: createSnapshotForTargetUser({
      targetMessageId: MessageId.make("pill-target"),
      targetText: "Explain the changes",
    }),
    resolveRpc: (body) => (body._tag === "orchestration.dispatchCommand" ? dispatch() : undefined),
  });
  try {
    const editor = await waitForComposerEditor();
    const form = editor.closest("form")!;
    const pill = () => form.querySelector("[data-chat-composer-collapsed-provider]");
    await vi.waitFor(() => expect(pill()).not.toBeNull());
    await userEvent.click(editor);
    await userEvent.keyboard("Ship it");
    const send = page.getByRole("button", { name: "Send message" });
    await expect.element(send).toBeEnabled();
    expect(pill()).not.toBeNull();
    expect(editor.getBoundingClientRect().right).toBeLessThan(
      send.element().getBoundingClientRect().left,
    );
    await send.click();
    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalled();
      expect(editor.textContent).toBe("");
      expect(pill()).toBeNull();
    });
    // The local send stays busy until a new session snapshot acknowledges it.
    useStore.setState(({ threads }) => ({
      threads: threads.map((thread) =>
        thread.id === THREAD_ID && thread.session
          ? { ...thread, session: { ...thread.session, updatedAt: new Date().toISOString() } }
          : thread,
      ),
    }));
    await vi.waitFor(() => {
      expect(pill()).not.toBeNull();
      expect(form.querySelector("[data-chat-composer-expand]")).not.toBeNull();
    });
  } finally {
    await mounted.cleanup();
  }
});

it.each(["click", "keyboard"])(
  "opens provider controls from a compact draft by %s without moving the caret",
  async (activation) => {
    const mounted = await ctx.mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.make("provider-controls"),
        targetText: "Explain the changes",
      }),
    });
    try {
      const editor = await waitForComposerEditor();
      await userEvent.click(editor);
      await userEvent.keyboard("one line{ArrowLeft}");
      const expand = page.getByRole("button", {
        name: "Expand composer for provider and model controls",
      });
      await expect.element(expand).toBeVisible();
      const button = expand.element();
      expect(button.querySelector("svg")).not.toBeNull();
      expect(button.getBoundingClientRect().right).toBeLessThanOrEqual(
        editor.getBoundingClientRect().left,
      );
      if (activation === "keyboard") {
        await userEvent.tab();
        await expect.element(expand).toHaveFocus();
        await userEvent.keyboard("{Enter}");
      } else {
        await expand.click();
      }
      await expect.element(expand).not.toBeInTheDocument();
      await vi.waitFor(() => {
        const picker = findComposerProviderModelPicker();
        expect(picker).not.toBeNull();
        expect(picker?.closest("[inert]")).toBeNull();
        expect(document.activeElement).toBe(editor);
      });
      await userEvent.keyboard("X");
      expect(editor.textContent).toBe("one linXe");
    } finally {
      await mounted.cleanup();
    }
  },
);
