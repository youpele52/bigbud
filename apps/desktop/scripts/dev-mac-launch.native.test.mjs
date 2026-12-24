import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { buildMacDevLauncher, launchMacDevApp } from "./dev-mac-launch.mjs";

const desktop = resolve(import.meta.dirname, "..");
const electron = join(desktop, ".electron-runtime/bigbud-dev.app/Contents/MacOS/Electron");

it.runIf(process.platform === "darwin" && existsSync(electron))(
  "stops only the launched dev instance when it refuses a graceful quit",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "voice-launch-"));
    const ready = join(root, "ready");
    try {
      const entry = join(root, "probe.cjs");
      await writeFile(
        entry,
        `
        const { app } = require("electron");
        app.setActivationPolicy("prohibited");
        app.on("before-quit", event => event.preventDefault());
        app.whenReady().then(() => {
          require("node:fs").writeFileSync(require("node:path").join(__dirname, "ready"), String(process.pid));
          setTimeout(() => app.exit(44), 10000);
        });
      `,
      );
      const binary = buildMacDevLauncher(desktop, root);
      const app = launchMacDevApp(binary, electron, [`--user-data-dir=${root}`, entry], {
        cwd: desktop,
      });
      const monitor = app.pid;
      const done = new Promise((resolveExit, reject) => {
        app.onExit((code, signal) => resolveExit({ code, signal }));
        app.onError(reject);
      });
      await vi.waitFor(
        async () => {
          expect(app.pid).not.toBe(monitor);
          expect(await readFile(ready, "utf8")).toBe(String(app.pid));
        },
        { timeout: 5000 },
      );
      process.kill(monitor, "SIGTERM");
      await expect(done).resolves.toEqual({ code: null, signal: "SIGKILL" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
  25000,
);
