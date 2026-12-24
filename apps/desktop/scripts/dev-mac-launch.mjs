import { spawn, spawnSync } from "node:child_process";
import { renameSync, rmSync, statSync } from "node:fs";
import { constants } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

export function buildMacDevLauncher(desktopDir, runtimeDir) {
  const source = join(desktopDir, "native", "devLaunch.m");
  const binary = join(runtimeDir, "dev-launch");
  if (statSync(binary, { throwIfNoEntry: false })?.mtimeMs >= statSync(source).mtimeMs)
    return binary;
  const staged = `${binary}.${process.pid}.tmp`;
  try {
    const result = spawnSync(
      "/usr/bin/xcrun",
      ["clang", "-fobjc-arc", "-framework", "AppKit", source, "-o", staged],
      { stdio: "inherit", timeout: 30000 },
    );
    if (result.error) throw result.error;
    if (result.status !== 0)
      throw new Error("Failed to build the macOS dev launcher. Check Xcode Command Line Tools.");
    renameSync(staged, binary);
    return binary;
  } finally {
    rmSync(staged, { force: true });
  }
}

export function launchMacDevApp(binary, electron, args, options) {
  const bundle = resolve(electron, "../../..");
  const monitor = spawn(binary, [bundle, ...args], {
    ...options,
    stdio: ["ignore", "pipe", "inherit"],
  });
  let pid;
  let signal;
  createInterface({ input: monitor.stdout }).on("line", (line) => {
    if (!pid && /^[1-9]\d*$/.test(line)) pid = Number(line);
    if (line.startsWith("signal:")) {
      const number = Number(line.slice(7));
      signal = Object.keys(constants.signals).find((key) => constants.signals[key] === number);
    }
  });
  return {
    // Before Launch Services replies, the monitor handles early shutdown itself.
    get pid() {
      return pid ?? monitor.pid;
    },
    onExit: (listener) =>
      monitor.once("close", (code, reason) => {
        const cause = signal ?? reason;
        listener(cause ? null : code, cause);
      }),
    onError: (listener) => monitor.once("error", listener),
  };
}
