import * as ChildProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it } from "vitest";

import {
  attachCuaRecoveryChannelToBackend,
  backendStdio,
  CUA_RECOVERY_STDIO_INDEX,
  wantsCuaRecoveryChannel,
} from "./backendManager.cuaRecovery";
import { BACKEND_LIFECYCLE_HINT_STDIO_INDEX } from "./backendLifecycleHintPipe";
import {
  announceCuaDaemonRetired,
  detachCuaRecoveryChannel,
  isCuaRecoveryChannelAttached,
} from "./cuaDriver.recoveryChannel";

const candidate = {
  BIGBUD_CUA_DESKTOP_MANAGED: "1",
  BIGBUD_CUA_DRIVER_PATH: "/cua/bin/cua-driver",
  BIGBUD_CUA_ENDPOINT: "/tmp/bigbud-501/cua-0123456789ab-AbC123/cua.sock",
  BIGBUD_CUA_RELEASE_PROFILE: "0.76.3",
  BIGBUD_CUA_RUNTIME_GENERATION: "1",
};

afterEach(() => detachCuaRecoveryChannel());

describe("backend Cua recovery descriptor", () => {
  it("is a distinct index after every existing backend descriptor", () => {
    expect(CUA_RECOVERY_STDIO_INDEX).toBe(10);
    expect(new Set([3, 4, BACKEND_LIFECYCLE_HINT_STDIO_INDEX, 6, 7, 8, 9])).not.toContain(
      CUA_RECOVERY_STDIO_INDEX,
    );
    const stdio = backendStdio(true, true) as ReadonlyArray<unknown>;
    expect(stdio).toHaveLength(11);
    expect(stdio[9]).toBe("ipc");
    expect(stdio[CUA_RECOVERY_STDIO_INDEX]).toBe("pipe");
  });

  it("keeps the existing stdio exactly when no recovery pipe is wanted", () => {
    expect(backendStdio(true, false)).toEqual([
      "ignore",
      "pipe",
      "pipe",
      "pipe",
      "pipe",
      "pipe",
      "pipe",
      "pipe",
      "pipe",
      "ipc",
    ]);
    expect((backendStdio(false, false) as ReadonlyArray<unknown>)[1]).toBe("inherit");
  });

  it("is wanted only for a verified candidate daemon on macOS", () => {
    expect(wantsCuaRecoveryChannel(candidate, "darwin")).toBe(true);
    expect(wantsCuaRecoveryChannel(candidate, "linux")).toBe(false);
    expect(wantsCuaRecoveryChannel(candidate, "win32")).toBe(false);
    expect(
      wantsCuaRecoveryChannel({ ...candidate, BIGBUD_CUA_RELEASE_PROFILE: "0.38.0" }, "darwin"),
    ).toBe(false);
    // A failed or retired daemon hands the backend no endpoint, so it gets no pipe.
    expect(wantsCuaRecoveryChannel({ BIGBUD_CUA_DESKTOP_MANAGED: "1" }, "darwin")).toBe(false);
    expect(wantsCuaRecoveryChannel({}, "darwin")).toBe(false);
    expect(wantsCuaRecoveryChannel(undefined, "darwin")).toBe(false);
    expect(
      wantsCuaRecoveryChannel({ ...candidate, BIGBUD_CUA_RELEASE_PROFILE: "9.9.9" }, "darwin"),
    ).toBe(false);
  });

  it("announces the descriptor only when the child has the pipe", () => {
    const withPipe = Object.assign(new EventEmitter(), {
      stdio: [...Array.from({ length: 10 }, () => null), new PassThrough()],
    }) as unknown as ChildProcess.ChildProcess;
    expect(attachCuaRecoveryChannelToBackend(withPipe)).toBe(CUA_RECOVERY_STDIO_INDEX);
    expect(isCuaRecoveryChannelAttached()).toBe(true);
    detachCuaRecoveryChannel();

    const without = Object.assign(new EventEmitter(), {
      stdio: Array.from({ length: 10 }, () => null),
    }) as unknown as ChildProcess.ChildProcess;
    expect(attachCuaRecoveryChannelToBackend(without)).toBeNull();
    expect(isCuaRecoveryChannelAttached()).toBe(false);
  });

  it.skipIf(process.platform !== "darwin")(
    "reaches the backend child through fd 10 and is never inherited by processes it spawns",
    async () => {
      const script = `
        const net = require("node:net");
        const cp = require("node:child_process");
        const socket = new net.Socket({ fd: 10, readable: true, writable: true });
        socket.once("data", (data) => {
          const provider = cp.spawnSync("/bin/sh", ["-c", "ls /dev/fd"], { encoding: "utf8" });
          const shell = cp.spawnSync("ls /dev/fd", { encoding: "utf8", shell: true });
          process.stdout.write(JSON.stringify({
            received: JSON.parse(String(data).trim()).type,
            fds: [provider.stdout, shell.stdout].map((out) => out.trim().split(/\\s+/)),
          }));
          socket.destroy();
          process.exit(0);
        });`;
      const child = ChildProcess.spawn(process.execPath, ["-e", script], {
        stdio: backendStdio(true, true),
      });
      const output = new Promise<string>((resolve) => {
        let text = "";
        child.stdout!.on("data", (chunk) => (text += String(chunk)));
        child.on("close", () => resolve(text));
      });

      expect(attachCuaRecoveryChannelToBackend(child)).toBe(10);
      expect(announceCuaDaemonRetired()).toBe(1);

      const result = JSON.parse(await output) as { received: string; fds: string[][] };
      expect(result.received).toBe("retired");
      for (const fds of result.fds) {
        expect(fds).toContain("0");
        expect(fds).not.toContain(String(CUA_RECOVERY_STDIO_INDEX));
      }
    },
    15_000,
  );
});
