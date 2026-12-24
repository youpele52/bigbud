import type { ReadbackPreferences } from "@bigbud/contracts/voice";

const noticeKey = "bigbud:voice:chat-model-fallback-notice:v1";
const notice = {
  type: "info",
  title: "Spoken summaries can now use your chat model",
  description:
    "If local summarization is unavailable, the original provider may receive the reply and charge for usage. Turn off ‘Use chat model as fallback’ in Settings → Voice to keep summaries local.",
  timeout: 12000,
} as const;

let shown = false;

// Existing Summary users may never reopen Settings after updating.
export function notifySummaryFallback(
  readback: Pick<ReadbackPreferences, "mode" | "useChatModelFallback"> | undefined,
  show: (message: typeof notice) => void,
) {
  if (shown || readback?.mode !== "summary" || readback.useChatModelFallback === false) return;
  shown = true;
  try {
    if (window.localStorage.getItem(noticeKey)) return;
    window.localStorage.setItem(noticeKey, "1");
  } catch {
    // Restricted storage: show once for this window.
  }
  show(notice);
}
