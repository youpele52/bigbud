import { expect, it, vi } from "vitest";
import { win32 } from "node:path";
import { fakeHostHello } from "./localTerminalHost.testUtils.ts";
import { localTerminalHostStagedBinaryPath } from "./localTerminalHost.paths.ts";
import type { LocalTerminalHostRecord } from "./localTerminalHost.registry.ts";
import {
  retainedWindowsProxy,
  closeWindowsGeneration,
} from "./localTerminalHost.windowsRetention.ts";
import type { RemoteAgentFrame } from "../remote-agent/remoteAgentProtocol.ts";

const root = String.raw`C:\Users\fixture\terminal-host`;
const paths = {
  root,
  runtimesDir: win32.join(root, "runtimes"),
  hostsFile: win32.join(root, "hosts.json"),
};
const binaryPath = localTerminalHostStagedBinaryPath(paths, "digest-a", "win32");
const record: LocalTerminalHostRecord = {
  generation: 1,
  state: "draining",
  binaryPath,
  binarySha256: "a".repeat(64),
  buildDigest: "digest-a",
  pid: 22,
  pidStartTime: 1234,
  epoch: "epoch-1",
  capabilities: [],
  launchedAt: 1,
};
it("reopens only the hash-verified retained image, never an arbitrary registry path", async () => {
  const check = vi.fn(async () => undefined);
  const hash = vi.fn(async () => "a".repeat(64));
  expect(await retainedWindowsProxy(paths, record, check, hash)).toBe(binaryPath);
  expect(check).toHaveBeenCalledTimes(2);
  await expect(
    retainedWindowsProxy(paths, { ...record, binaryPath: "C:\\elsewhere.exe" }, check, hash),
  ).rejects.toThrow();
  expect(hash).toHaveBeenCalledOnce();
  hash.mockResolvedValue("b".repeat(64));
  await expect(retainedWindowsProxy(paths, record, check, hash)).rejects.toThrow();
});
it.each(["ok", "pid", "start", "epoch", "build", "running", "refused"])(
  "fences explicit Windows host shutdown: %s",
  async (reason) => {
    const close = vi.fn();
    const request = vi.fn(async (frame: RemoteAgentFrame) => ({
      type:
        frame.type === "ptyCloseAllRequest" ? "ptyCloseAllResponse" : "supervisorShutdownResponse",
      value: { accepted: reason !== "refused", closedCount: 1 },
    }));
    const connection = {
      close,
      request,
      supportsCapability: () => true,
      handshake: async () =>
        fakeHostHello({
          os: "windows",
          processId: reason === "pid" ? 23 : 22,
          processStartTimeMs: reason === "start" ? 1235 : 1234,
          agentEpoch: reason === "epoch" ? "other" : "epoch-1",
          buildDigest: reason === "build" ? "other" : "digest-a",
        }),
    };
    const operation = closeWindowsGeneration(
      reason === "running" ? { ...record, state: "running" } : record,
      connection as never,
    );
    if (reason === "ok") {
      await operation;
      expect(request.mock.calls.map(([frame]) => frame.type)).toEqual([
        "ptyCloseAllRequest",
        "supervisorShutdownRequest",
      ]);
    } else {
      await expect(operation).rejects.toThrow();
      expect(request).toHaveBeenCalledTimes(reason === "refused" ? 1 : 0);
    }
    expect(close).toHaveBeenCalledOnce();
  },
);
