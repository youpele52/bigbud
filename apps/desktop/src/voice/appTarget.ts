import { randomUUID } from "node:crypto";
import { BrowserWindow, type WebContents } from "electron";
import type { VoiceEvent } from "@bigbud/contracts/voice";
import { MAX_TARGET_INSERT_BYTES, type VoiceDelivery, type VoiceTarget } from "./target";

/** How long the renderer has to confirm that a terminal took the dictated text. */
const APP_TARGET_ACK_MS = 3000;

export interface AppVoiceTarget extends VoiceTarget {
  acknowledge(sender: WebContents, id: string, delivered: boolean): void;
}

/**
 * The bigbud surface (a terminal pane) that held focus when dictation started. The native helper
 * never pastes into bigbud itself, so in-app text targets receive the transcript over IPC instead.
 */
export function captureAppTarget(
  contents: WebContents,
  target: string,
  registered: () => string | undefined,
  send: (contents: WebContents, event: VoiceEvent) => void,
): AppVoiceTarget {
  let closed = false;
  let pending: { id: string; resolve: (result: VoiceDelivery) => void } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ready = () => {
    if (closed || contents.isDestroyed() || registered() !== target) return false;
    return BrowserWindow.fromWebContents(contents)?.isFocused() === true;
  };
  const settle = (result: VoiceDelivery) => {
    clearTimeout(timer);
    const current = pending;
    pending = undefined;
    current?.resolve(result);
  };
  return {
    captured: Promise.resolve("ready"),
    ready,
    close: () => {
      closed = true;
      settle("lost");
    },
    insert: (text) =>
      new Promise<VoiceDelivery>((resolve) => {
        if (!text || pending || !ready()) {
          resolve("lost");
          return;
        }
        if (Buffer.byteLength(text, "utf8") > MAX_TARGET_INSERT_BYTES) {
          resolve("too-long");
          return;
        }
        const id = randomUUID();
        pending = { id, resolve };
        timer = setTimeout(() => settle("uncertain"), APP_TARGET_ACK_MS);
        send(contents, { type: "insert", id, target, text });
      }),
    acknowledge: (sender, id, delivered) => {
      if (sender !== contents || pending?.id !== id) return;
      settle(delivered ? "posted" : "blocked");
    },
  };
}
