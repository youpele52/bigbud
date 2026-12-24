import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { constants } from "node:os";
import { expect, it, vi } from "vitest";
import { launchMacDevApp } from "./dev-mac-launch.mjs";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn, spawnSync: vi.fn() }));

function fixture() {
  const monitor = Object.assign(new EventEmitter(), { pid: 123, stdout: new PassThrough() });
  spawn.mockReturnValueOnce(monitor);
  const bundle = resolve("dev work/bigbud-dev.app");
  const args = [
    "--no-deprecation",
    "--t3code-dev-root=dev work",
    resolve("scripts/dev-mac-entry.cjs"),
  ];
  const env = { VITE_DEV_SERVER_URL: "http://localhost:5733" };
  const app = launchMacDevApp("dev-launch", resolve(bundle, "Contents/MacOS/Electron"), args, {
    env,
  });
  expect(spawn).toHaveBeenLastCalledWith(
    "dev-launch",
    [bundle, ...args],
    expect.objectContaining({ env }),
  );
  const exit = vi.fn();
  app.onExit(exit);
  return { app, monitor, exit };
}

it.each([0, 69, 70, 75])("tracks the actual Electron PID and propagates exit %i", (code) => {
  const { app, monitor, exit } = fixture();
  expect(app.pid).toBe(123);
  monitor.stdout.write("45");
  monitor.stdout.write("6\n");
  expect(app.pid).toBe(456);
  monitor.stdout.end();
  monitor.emit("close", code, null);
  expect(exit).toHaveBeenCalledWith(code, null);
});

it("reports a signal instead of normal quit after an Electron crash", () => {
  const { monitor, exit } = fixture();
  monitor.stdout.end(`456\nsignal:${constants.signals.SIGKILL}\n`);
  monitor.emit("close", 1, null);
  expect(exit).toHaveBeenCalledWith(null, "SIGKILL");
});
