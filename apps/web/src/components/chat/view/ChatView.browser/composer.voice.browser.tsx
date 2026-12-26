import { MessageId } from "@bigbud/contracts";
import type { ReadbackState, VoiceState } from "@bigbud/contracts/voice";
import { expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { useVoiceStore } from "~/stores/voice/voice.store";
import { useComposerDraftStore } from "~/stores/composer";
import { createChatViewBrowserTestContext } from "./context";
import { waitForComposerEditor } from "./dom";
import { DEFAULT_VIEWPORT, THREAD_ID, createSnapshotForTargetUser } from "./fixtures";

const ctx = createChatViewBrowserTestContext();
ctx.registerLifecycleHooks();

it.each(["main", "compact-chat"] as const)(
  "replaces the %s composer at compact widths and restores the same draft and controls",
  async (role) => {
    const draft = "Keep this draft";
    useComposerDraftStore.getState().setPrompt(THREAD_ID, draft);
    const bridge = window.desktopBridge;
    const command = vi.fn(async (_command: unknown) => undefined);
    const mounted = await ctx.mountChatView({
      viewport: DEFAULT_VIEWPORT,
      snapshot: createSnapshotForTargetUser({
        targetMessageId: MessageId.make("voice-target"),
        targetText: "Explain the changes",
      }),
    });
    const other = document.createElement("button");
    document.body.append(other);
    try {
      const editor = await waitForComposerEditor();
      const form = editor.closest("form")!;
      const footer = form.querySelector<HTMLElement>("[data-chat-composer-footer]")!;
      const pill = () => form.querySelector<HTMLElement>("[data-composer-voice-pill]");
      window.desktopBridge = {
        ...bridge,
        getWindowRole: () => role,
        voice: { command },
      } as never;
      const playback = (
        status: ReadbackState["status"],
        threadId: string = THREAD_ID,
        voice: string | null = null,
      ) => {
        useVoiceStore.setState({
          available: true,
          state: {
            preferences: { enabled: true, waveform: true },
            status: "idle",
            readback: {
              enabled: true,
              acknowledged: true,
              mode: "full",
              threadId,
              job: "reply",
              rate: 1.2,
              voice,
              packs: [{ id: "pocket", fixedRate: true }],
              status,
            },
          } as VoiceState,
        });
      };
      playback("speaking", "another-thread");
      await vi.waitFor(() => expect(footer.offsetHeight).toBeGreaterThan(0));
      expect(pill()).toBeNull();
      editor.focus();
      const width = form.getBoundingClientRect().width;
      playback("speaking");
      await vi.waitFor(() => expect(pill()?.dataset.composerVoicePill).toBe("speaking"));
      expect(pill()!.getBoundingClientRect().width).toBeCloseTo(width, 0);
      expect(footer.offsetHeight).toBe(0);
      expect(editor.getClientRects().length).toBe(0);
      expect(editor.isConnected).toBe(true);
      const button = (name: string) => page.getByRole("button", { name, exact: true });
      await button("Speaking rate: 1.2×").click();
      const slider = page.getByRole("slider", { name: "Speaking rate" });
      await expect.element(slider).toHaveAttribute("aria-valuetext", "1.2×");
      (slider.element() as HTMLInputElement).focus();
      await userEvent.keyboard("{End}");
      await vi.waitFor(() =>
        expect(command).toHaveBeenCalledWith({ type: "readback-rate", job: "reply", rate: 2 }),
      );
      await userEvent.keyboard("{Escape}");
      await expect.element(slider).not.toBeInTheDocument();
      await button("Pause assistant playback").click();
      expect(command).toHaveBeenCalledWith({ type: "readback-pause", job: "reply" });
      playback("paused");
      await button("Resume assistant playback").click();
      expect(command).toHaveBeenCalledWith({ type: "readback-resume", job: "reply" });
      playback("speaking");
      await userEvent.keyboard("{Escape}");
      const hint = page.getByTestId("composer-escape-stop-hint");
      await expect.element(hint).toBeVisible();
      expect(hint.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
        pill()!.getBoundingClientRect().top,
      );
      await userEvent.keyboard("{Escape}");
      await vi.waitFor(() =>
        expect(command).toHaveBeenCalledWith({ type: "readback-stop", job: "reply" }),
      );
      command.mockClear();
      await button("Stop assistant playback").click();
      expect(command).toHaveBeenCalledWith({ type: "readback-stop", job: "reply" });
      playback("idle");
      await vi.waitFor(() => expect(pill()).toBeNull());
      expect(await waitForComposerEditor()).toBe(editor);
      expect(footer.offsetHeight).toBeGreaterThan(0);
      expect(document.activeElement).toBe(editor);
      expect(editor.textContent).toContain(draft);
      playback("speaking");
      await vi.waitFor(() => expect(pill()).not.toBeNull());
      await mounted.setViewport({ ...DEFAULT_VIEWPORT, width: 390, height: 740 });
      expect(pill()!.scrollWidth).toBeLessThanOrEqual(pill()!.clientWidth);
      other.focus();
      playback("idle");
      await vi.waitFor(() => expect(pill()).toBeNull());
      expect(document.activeElement).toBe(other);
      playback("speaking", THREAD_ID, "neural:pocket:1");
      await expect.element(button("Pause assistant playback")).toBeVisible();
      await expect.element(button("Speaking rate: 1.2×")).not.toBeInTheDocument();
      playback("idle");
    } finally {
      other.remove();
      useVoiceStore.setState({ available: false, state: null, error: null });
      if (bridge) window.desktopBridge = bridge;
      else delete window.desktopBridge;
      await mounted.cleanup();
    }
  },
);
