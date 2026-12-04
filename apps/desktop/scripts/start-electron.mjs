import { spawn } from "node:child_process";

import { prepareDevMacFilePromise } from "./dev-mac-file-promise.mjs";
import { desktopDir, resolveElectronPath } from "./electron-launcher.mjs";

// macOS only, and never fatal: main loads the Finder file-promise addon from native/ here too.
prepareDevMacFilePromise(desktopDir);

const childEnv = { ...process.env };
delete childEnv.ELECTRON_RUN_AS_NODE;

const child = spawn(resolveElectronPath(), ["--no-deprecation", "dist-electron/main.js"], {
  stdio: "inherit",
  cwd: desktopDir,
  env: childEnv,
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
