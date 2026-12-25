import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import {
  captureTarget,
  currentVoiceTargetAvailability,
  getVoiceTargetAvailability,
  getVoiceTargetPath,
  missingTargetDelivery,
} from "./target";
const trusted = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ systemPreferences: { isTrustedAccessibilityClient: trusted } }));
const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
function probe() {
  const stdout = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdout,
    stdin: new PassThrough(),
    kill: vi.fn(),
  });
  spawn.mockReturnValueOnce(child);
  const lost = vi.fn(),
    secure = vi.fn();
  const target = captureTarget("unused", lost, secure);
  return { target, stdout, lost, secure, child };
}
it("resolves the target helper path for Windows and Unix platforms", () => {
  expect(getVoiceTargetPath("/resources/voice", "win32")).toBe(
    join("/resources/voice", "bigbud-voice-target.exe"),
  );
  expect(getVoiceTargetPath("/resources/voice", "linux")).toBe(
    join("/resources/voice", "bigbud-voice-target"),
  );
});
it("reports automatic delivery only when the platform helper exists", () => {
  expect(getVoiceTargetAvailability("win32", "/target.exe", () => true)).toBe("automatic");
  expect(getVoiceTargetAvailability("linux", "/target", () => false)).toBe("copy");
  expect(getVoiceTargetAvailability("freebsd", "/target", () => true)).toBe("copy");
});
it.runIf(process.platform === "darwin")(
  "refreshes Accessibility trust for each external start without prompting",
  () => {
    trusted.mockReturnValueOnce(false).mockReturnValueOnce(true);
    expect(currentVoiceTargetAvailability(process.execPath)).toBe("copy");
    expect(currentVoiceTargetAvailability(process.execPath)).toBe("automatic");
    expect(trusted.mock.calls).toEqual([[false], [false]]);
  },
);

it.runIf(process.platform === "darwin")(
  "allows a cold Chromium accessibility tree to initialize but bounds the wait",
  async () => {
    vi.useFakeTimers();
    try {
      const { target, stdout } = probe();
      await vi.advanceTimersByTimeAsync(2200);
      stdout.write("ready-v2\n");
      expect(await target.captured).toBe("ready");
      target.close();
      const stalled = probe();
      await vi.advanceTimersByTimeAsync(3500);
      expect(await stalled.target.captured).toBe("unavailable");
      expect(stalled.child.kill).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["unavailable", "permission"])("keeps the original capture failure: %s", async (reason) => {
  const { target, stdout, child } = probe();
  stdout.write(`${reason}\n`);
  expect(await target.captured).toBe("unavailable");
  expect(await target.insert("test")).toBe(reason);
  expect(child.stdin.readableLength).toBe(0);
});

it.each(["modifiers", "permission", "clipboard", "blocked", "too-long"])(
  "reports a pre-paste failure without retrying: %s",
  async (reason) => {
    const { target, stdout, child } = probe();
    stdout.write("ready-v2\n");
    await target.captured;
    const result = target.insert("test");
    stdout.write(`${reason}\n`);
    expect(await result).toBe(reason);
    expect(await target.insert("test")).toBe("lost");
    child.emit("close");
  },
);

it("refuses legacy helpers before activating capture", async () => {
  const { target, stdout, child } = probe();
  stdout.write("ready\n");
  expect(await target.captured).toBe("unavailable");
  expect(target.ready()).toBe(false);
  expect(child.kill).toHaveBeenCalledOnce();
});
it("accepts the versioned helper readiness token", async () => {
  const { target, stdout } = probe();
  stdout.write("ready-v2\n");
  expect(await target.captured).toBe("ready");
  expect(target.ready()).toBe(true);
  target.close();
});
it("does not clear the delivery timeout on duplicate readiness", async () => {
  vi.useFakeTimers();
  try {
    const { target, stdout, child } = probe();
    stdout.write("ready-v2\n");
    expect(await target.captured).toBe("ready");
    const result = target.insert("text");
    expect(vi.getTimerCount()).toBe(1);
    stdout.write("ready-v2\n");
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await result).toBe("uncertain");
    expect(child.stdin.writableEnded).toBe(true);
    expect(child.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3500);
    expect(child.kill).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
it("refuses secure fields before activating capture", async () => {
  const { target, stdout } = probe();
  stdout.write("secure\n");
  expect(await target.captured).toBe("secure");
  expect(target.ready()).toBe(false);
});
it("cancels securely and reports restore failure without transcript text", async () => {
  const { target, stdout, secure, child } = probe();
  stdout.write("ready-v2\n");
  expect(await target.captured).toBe("ready");
  const result = target.insert("private transcript");
  stdout.write("secure-restore-failed\n");
  expect(await result).toBe("uncertain");
  expect(secure).toHaveBeenCalledOnce();
  expect(secure).toHaveBeenCalledWith(true);
  expect(child.stdin.writableEnded).toBe(true);
  child.emit("close");
});
it("cancels the owner on secure target loss even during final delivery", async () => {
  const { target, stdout, secure, child } = probe();
  stdout.write("ready-v2\n");
  expect(await target.captured).toBe("ready");
  const result = target.insert("test");
  stdout.write("secure\n");
  expect(secure).toHaveBeenCalledOnce();
  expect(await result).toBe("uncertain");
  expect(child.stdin.writableEnded).toBe(true);
  child.emit("close");
});
it("writes a length-prefixed UTF-8 frame and rejects oversized payloads", async () => {
  const { target, stdout, child } = probe();
  stdout.write("ready-v2\n");
  expect(await target.captured).toBe("ready");
  const chunks: Buffer[] = [];
  child.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
  expect(await target.insert("x".repeat(64 * 1024 + 1))).toBe("too-long");
  expect(Buffer.concat(chunks)).toHaveLength(0);
  const result = target.insert("café");
  expect(Buffer.concat(chunks).toString("hex")).toBe("00000005636166c3a9");
  expect(child.stdin.writableEnded).toBe(false);
  stdout.write("posted\n");
  expect(await result).toBe("posted");
  child.emit("close");
});
it("waits for clipboard cleanup and never retries uncertain delivery", async () => {
  vi.useFakeTimers();
  try {
    const { target, stdout, child } = probe();
    stdout.write("ready-v2\n");
    await target.captured;
    const finished = target.insert("word ".repeat(120));
    await vi.advanceTimersByTimeAsync(1600);
    expect(child.kill).not.toHaveBeenCalled();
    stdout.write("uncertain\n");
    expect(await finished).toBe("uncertain");
    expect(await target.insert("again")).toBe("lost");
    child.emit("close");
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it("ordinary target loss does not trigger secure-field cancellation", async () => {
  const { target, stdout, secure, lost } = probe();
  stdout.write("ready-v2\nlost\n");
  expect(await target.insert("test")).toBe("lost");
  expect(lost).toHaveBeenCalledOnce();
  expect(secure).not.toHaveBeenCalled();
});

it("names the missing macOS permission instead of a generic copy-only reason", () => {
  const platform = vi.spyOn(process, "platform", "get").mockReturnValue("darwin");
  try {
    trusted.mockReturnValue(false);
    expect(missingTargetDelivery("copy")).toBe("permission");
    trusted.mockReturnValue(true);
    expect(missingTargetDelivery("copy")).toBe("copy-only");
    expect(missingTargetDelivery("automatic")).toBe("unavailable");
    trusted.mockReturnValue(false);
    platform.mockReturnValue("linux");
    expect(missingTargetDelivery("copy")).toBe("copy-only");
  } finally {
    platform.mockRestore();
  }
});
