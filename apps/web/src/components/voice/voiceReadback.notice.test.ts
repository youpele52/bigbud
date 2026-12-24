import { expect, it, vi } from "vitest";
import { notifySummaryFallback } from "./voiceReadback.notice";

it("discloses the default-on provider fallback once, never for full or local-only readback", () => {
  const show = vi.fn();
  notifySummaryFallback({ mode: "full" }, show);
  notifySummaryFallback({ mode: "summary", useChatModelFallback: false }, show);
  expect(show).not.toHaveBeenCalled();
  notifySummaryFallback({ mode: "summary" }, show);
  notifySummaryFallback({ mode: "summary", useChatModelFallback: true }, show);
  expect(show).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      description: expect.stringMatching(/provider.*charge.*Settings → Voice/),
    }),
  );
});
