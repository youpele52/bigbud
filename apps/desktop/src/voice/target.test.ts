import { join } from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { captureTarget, getVoiceTargetAvailability, getVoiceTargetPath } from "./target";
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
it("refuses legacy helpers before activating capture", async () => {
  const { target, stdout, child } = probe();
  stdout.write("ready\n");
  expect(await target.captured).toBe("unavailable");
  expect(target.ready()).toBe(false);
  expect(child.kill).toHaveBeenCalledOnce();
});
it("accepts the versioned helper readiness token", async () => {
  const { target, stdout } = probe();
  stdout.write("ready-v1\n");
  expect(await target.captured).toBe("ready");
  expect(target.ready()).toBe(true);
  target.close();
});
it("does not clear the delivery timeout on duplicate readiness", async () => {
  vi.useFakeTimers();
  try {
    const { target, stdout, child } = probe();
    stdout.write("ready-v1\n");
    expect(await target.captured).toBe("ready");
    const result = target.insert("text");
    expect(vi.getTimerCount()).toBe(1);
    stdout.write("ready-v1\n");
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await result).toBe(false);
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
it("cancels the owner on secure target loss even during final delivery", async () => {
  const { target, stdout, secure, child } = probe();
  stdout.write("ready-v1\n");
  expect(await target.captured).toBe("ready");
  const result = target.insert("test");
  stdout.write("secure\n");
  expect(secure).toHaveBeenCalledOnce();
  expect(await result).toBe(false);
  expect(child.kill).toHaveBeenCalledOnce();
});
it("writes a length-prefixed UTF-8 frame and rejects oversized payloads", async () => {
  const { target, stdout, child } = probe();
  stdout.write("ready-v1\n");
  expect(await target.captured).toBe("ready");
  const chunks: Buffer[] = [];
  child.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
  expect(await target.insert("x".repeat(64 * 1024 + 1))).toBe(false);
  expect(Buffer.concat(chunks)).toHaveLength(0);
  const result = target.insert("café");
  expect(Buffer.concat(chunks).toString("hex")).toBe("00000005636166c3a9");
  stdout.write("inserted\n");
  expect(await result).toBe(true);
});
it("ordinary target loss does not trigger secure-field cancellation", async () => {
  const { target, stdout, secure, lost } = probe();
  stdout.write("ready-v1\nlost\n");
  expect(await target.insert("test")).toBe(false);
  expect(lost).toHaveBeenCalledOnce();
  expect(secure).not.toHaveBeenCalled();
});
