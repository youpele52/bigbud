import type { WebContents } from "electron";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VoiceEvent } from "@bigbud/contracts/voice";
import { captureAppTarget } from "./appTarget";

const focus = vi.hoisted(() => ({ focused: true }));
vi.mock("electron", () => ({
  BrowserWindow: { fromWebContents: () => ({ isFocused: () => focus.focused }) },
}));

function fixture(registered: string | null = "terminal-a") {
  const contents = { isDestroyed: () => false } as unknown as WebContents;
  const sent: VoiceEvent[] = [];
  const target = captureAppTarget(
    contents,
    "terminal-a",
    () => registered ?? undefined,
    (_contents, event) => sent.push(event),
  );
  return { contents, sent, target };
}

function insertId(sent: VoiceEvent[]) {
  const event = sent.at(-1);
  if (event?.type !== "insert") throw new Error("expected an insert event");
  return event.id;
}

describe("in-app voice target", () => {
  afterEach(() => {
    focus.focused = true;
    vi.useRealTimers();
  });

  it("asks the focused terminal to insert and reports its acknowledgement", async () => {
    const { contents, sent, target } = fixture();
    await expect(target.captured).resolves.toBe("ready");
    const result = target.insert("hello there");
    expect(sent).toEqual([
      { type: "insert", id: expect.any(String), target: "terminal-a", text: "hello there" },
    ]);
    target.acknowledge(contents, insertId(sent), true);
    await expect(result).resolves.toBe("posted");
  });

  it("falls back to recovery when the terminal declines the text", async () => {
    const { contents, sent, target } = fixture();
    const result = target.insert("hello");
    target.acknowledge(contents, insertId(sent), false);
    await expect(result).resolves.toBe("blocked");
  });

  it("ignores acknowledgements from another window or for another insert", async () => {
    vi.useFakeTimers();
    const { sent, target } = fixture();
    const result = target.insert("hello");
    const other = { isDestroyed: () => false } as unknown as WebContents;
    target.acknowledge(other, insertId(sent), true);
    target.acknowledge(other, "unknown", true);
    await vi.advanceTimersByTimeAsync(3000);
    await expect(result).resolves.toBe("uncertain");
  });

  it("never sends when focus moved away from the registered terminal", async () => {
    const moved = fixture(null);
    await expect(moved.target.insert("hello")).resolves.toBe("lost");
    expect(moved.sent).toEqual([]);
    focus.focused = false;
    const blurred = fixture();
    expect(blurred.target.ready()).toBe(false);
    await expect(blurred.target.insert("hello")).resolves.toBe("lost");
    expect(blurred.sent).toEqual([]);
  });

  it("settles a pending insert as lost when the session closes", async () => {
    const { target } = fixture();
    const result = target.insert("hello");
    target.close();
    await expect(result).resolves.toBe("lost");
    expect(target.ready()).toBe(false);
  });

  it("refuses transcripts beyond the paste limit", async () => {
    const { sent, target } = fixture();
    await expect(target.insert("a".repeat(64 * 1024 + 1))).resolves.toBe("too-long");
    expect(sent).toEqual([]);
  });
});
