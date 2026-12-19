import type { ThreadId } from "@bigbud/contracts";
import type { ChatMessage } from "~/models/types";
import { readNativeApi } from "~/rpc/nativeApi";
import { isBoundBackendWindow, readBoundBackendHandshake } from "~/rpc/backendScope.state";

import { canUseLocalVoiceInRenderer } from "./voiceAvailability";

export function foregroundOwner() {
  return (
    canUseLocalVoiceInRenderer() &&
    window.top === window.self &&
    !document.hidden &&
    document.hasFocus()
  );
}

export const WINDOW_BYTES = 64 * 1024;
const PAGE_CHARACTERS = 8192;
const encoder = new TextEncoder();
export const bytes = (text: string) => encoder.encode(text).length;

export function backendId(): string | null {
  if (!isBoundBackendWindow()) return "local";
  const handshake = readBoundBackendHandshake();
  return handshake
    ? JSON.stringify([handshake.authority.authorityId, handshake.installationFingerprint])
    : null;
}

// A request and even its opening delimiter can arrive across separate deltas or pages.
function filterRequest() {
  let hidden = false;
  let pending = "";
  return (input: string, final: boolean) => {
    let source = pending + input;
    pending = "";
    let result = "";
    for (;;) {
      const marker = hidden ? "</automation_request>" : "<automation_request>";
      const index = source.search(hidden ? /<\/automation_request>/i : /<automation_request>/i);
      if (index < 0) {
        const last = source.lastIndexOf("<");
        if (!final && last >= 0 && marker.startsWith(source.slice(last).toLowerCase())) {
          pending = source.slice(last);
          source = source.slice(0, last);
        }
        return result + (hidden ? "" : source);
      }
      if (!hidden) result += source.slice(0, index);
      source = source.slice(index + marker.length);
      hidden = !hidden;
    }
  };
}

export function visibleAssistantText(text: string, final = true): string {
  const end = text.charCodeAt(text.length - 1);
  return filterRequest()(
    !final && end >= 0xd800 && end <= 0xdbff ? text.slice(0, -1) : text,
    final,
  );
}

/** Never combine server character offsets with store UTF-16 lengths or playback bytes. */
async function* pages(threadId: ThreadId, message: ChatMessage, current: () => boolean) {
  const api = readNativeApi()?.orchestration;
  if (!api) throw new Error("Unavailable message source");
  let offset = 0;
  let length: number | undefined;
  let preview = message.text;
  let units = 0;
  while (current()) {
    const page = await api.getMessageTextChunk({
      threadId,
      messageId: message.id,
      offset,
      limit: PAGE_CHARACTERS,
    });
    if (!current()) return;
    const count = Array.from(page.text).length;
    const end = offset + count;
    units += page.text.length;
    length ??= page.textLength;
    const overlap = Math.min(page.text.length, preview.length);
    if (
      page.threadId !== threadId ||
      page.messageId !== message.id ||
      page.offset !== offset ||
      !Number.isSafeInteger(length) ||
      page.textLength !== length ||
      count > PAGE_CHARACTERS ||
      !count ||
      end > length ||
      page.nextOffset !== (end === length ? null : end) ||
      preview.slice(0, overlap) !== page.text.slice(0, overlap) ||
      (!message.textTruncated && page.text.length !== overlap) ||
      (end === length &&
        (preview.length > overlap ||
          (message.textLength !== undefined &&
            message.textLength !== units &&
            message.textLength !== length)))
    ) {
      throw new Error("Unverified message page");
    }
    preview = preview.slice(overlap);
    yield { text: page.text, final: end === length };
    if (end === length) return;
    offset = end;
  }
}

export async function* replySource(
  threadId: ThreadId,
  messages: readonly ChatMessage[],
  current: () => boolean,
) {
  for (const [index, message] of messages.entries()) {
    if (!current()) return;
    if (index) yield { id: message.id, text: "\n\n" };
    if (
      message.textTruncated ||
      message.text.length > WINDOW_BYTES ||
      bytes(message.text) > WINDOW_BYTES
    ) {
      const filter = filterRequest();
      for await (const page of pages(threadId, message, current)) {
        const text = filter(page.text, page.final);
        if (text) yield { id: message.id, text };
      }
    } else {
      // A later in-memory message can fill the entire rolling window on its own.
      // Leave space for an unfinished clause from the preceding message.
      const text = visibleAssistantText(message.text);
      let start = 0;
      while (start < text.length && current()) {
        let end = Math.min(start + PAGE_CHARACTERS, text.length);
        if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--;
        yield { id: message.id, text: text.slice(start, end) };
        start = end;
      }
    }
  }
}
