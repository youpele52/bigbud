import { MessageId, ThreadId } from "@bigbud/contracts";
import { expect, it, vi } from "vitest";
import { bytes, replySource, WINDOW_BYTES } from "./voiceReadback.source";

vi.mock("~/rpc/nativeApi", () => ({ readNativeApi: () => undefined }));

const threadId = ThreadId.make("thread");
const message = (id: string, text: string) => ({
  id: MessageId.make(id),
  role: "assistant" as const,
  text,
  streaming: false,
  createdAt: "2026-12-19T00:00:00Z",
});

it("leaves room for an unfinished clause before a window-sized second message", async () => {
  const first = message("one", "unfinished");
  const second = message("two", "x".repeat(8191) + "🐾" + "y".repeat(WINDOW_BYTES - 8195));
  const parts: string[] = [];
  for await (const part of replySource(threadId, [first, second], () => true)) {
    expect(bytes(part.text)).toBeLessThanOrEqual(WINDOW_BYTES / 2);
    expect(part.text).not.toMatch(/\p{Cs}/u);
    parts.push(part.text);
  }
  expect(parts.join("")).toBe(`${first.text}\n\n${second.text}`);
});

it("stops yielding buffered text once ownership is lost", async () => {
  let current = true;
  const source = replySource(threadId, [message("one", "x".repeat(WINDOW_BYTES))], () => current);
  expect((await source.next()).done).toBe(false);
  current = false;
  expect((await source.next()).done).toBe(true);
});
