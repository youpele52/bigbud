import { expect, it } from "vitest";

import { findStaleDevElectronPids } from "./dev-electron-process.mjs";

const marker = "--t3code-dev-root=/Users/test/checkout (work)";
const entryPoint = "/Users/test/checkout (work)/scripts/dev-mac-entry.cjs";
const electronPath =
  "/Users/test/checkout (work)/.electron-runtime/bigbud-dev.app/Contents/MacOS/Electron";

function processLine(pid, args) {
  return `${pid} ${args}`;
}

it("selects only the exact macOS Electron invocation", () => {
  const listing = [
    processLine(101, `${electronPath} --no-deprecation ${marker} ${entryPoint}`),
    processLine(102, `${electronPath} --no-deprecation ${marker}-backup ${entryPoint}`),
    processLine(
      103,
      `${electronPath} --no-deprecation --t3code-dev-root=/Users/test/checkout-old ${entryPoint}`,
    ),
    processLine(
      104,
      `/Users/test/checkout/.electron-runtime/dev-launch ${electronPath} --no-deprecation ${marker} ${entryPoint}`,
    ),
    processLine(105, `/bin/zsh -c '${electronPath} --no-deprecation ${marker} ${entryPoint}'`),
    processLine(106, `${electronPath} --no-deprecation ${marker} other-entry.cjs`),
    processLine(
      107,
      `/Users/test/other checkout/Electron --no-deprecation ${marker} ${entryPoint}`,
    ),
  ].join("\n");

  expect(findStaleDevElectronPids(listing, electronPath, marker, entryPoint, 999)).toEqual([101]);
});

it("matches the non-macOS Electron entry point using its exact executable", () => {
  const linuxElectronPath = "/checkout/electron";
  const listing = processLine(
    201,
    `${linuxElectronPath} --no-deprecation ${marker} dist-electron/main.js`,
  );

  expect(
    findStaleDevElectronPids(listing, linuxElectronPath, marker, "dist-electron/main.js", 999),
  ).toEqual([201]);
});

it("does not select the current process", () => {
  const listing = processLine(101, `${electronPath} --no-deprecation ${marker} ${entryPoint}`);

  expect(findStaleDevElectronPids(listing, electronPath, marker, entryPoint, 101)).toEqual([]);
});
