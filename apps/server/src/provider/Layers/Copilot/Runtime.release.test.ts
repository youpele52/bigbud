import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import Path from "node:path";

import { describe, expect, it } from "vitest";

import {
  COPILOT_RUNTIME_SDK_VERSION,
  COPILOT_RUNTIME_VERSION,
  resolveCopilotRuntimeRelease,
} from "./Runtime.release.ts";

describe("pinned Copilot runtime release", () => {
  it.each([
    ["darwin", "arm64", false, 173759084, 235562152],
    ["darwin", "x64", false, 182284795, 246083260],
    ["linux", "arm64", false, 183971318, 247181209],
    ["linux", "x64", false, 190067851, 258302325],
    ["linux", "arm64", true, 177914016, 245548108],
    ["linux", "x64", true, 192930704, 264561264],
    ["win32", "arm64", false, 164491156, 213843118],
    ["win32", "x64", false, 161321978, 217453730],
  ] as const)("pins %s/%s musl=%s", (platform, arch, isMusl, archiveBytes, unpackedBytes) => {
    const release = resolveCopilotRuntimeRelease({ platform, arch, isMusl });
    expect(release.version).toBe(COPILOT_RUNTIME_VERSION);
    expect(release.archiveBytes).toBe(archiveBytes);
    expect(release.unpackedBytes).toBe(unpackedBytes);
    expect(release.archiveBytes).toBeLessThan(release.unpackedBytes);
    expect(release.integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    expect(release.url).toBe(
      `https://registry.npmjs.org/${release.packageName}/-/copilot-${release.target}-${release.version}.tgz`,
    );
    expect(release.binaryName).toBe(platform === "win32" ? "copilot.exe" : "copilot");
    expect(release.memberNames).toEqual([
      `package/${release.binaryName}`,
      "package/package.json",
      "package/LICENSE.md",
      "package/README.md",
      "package/Unicode.LICENSE.txt",
    ]);
  });

  it.each([
    ["freebsd", "x64"],
    ["linux", "ia32"],
    ["darwin", "universal"],
  ] as const)("rejects unsupported %s/%s", (platform, arch) => {
    expect(() => resolveCopilotRuntimeRelease({ platform, arch, isMusl: false })).toThrow(
      "No Copilot runtime release",
    );
  });

  it("matches the installed SDK's declared compatible CLI version", () => {
    const require = createRequire(import.meta.url);
    const sdkRoot = Path.resolve(Path.dirname(require.resolve("@microsoft/copilot-sdk")), "../..");
    const sdk = JSON.parse(readFileSync(Path.join(sdkRoot, "package.json"), "utf8"));
    expect(sdk.version).toBe(COPILOT_RUNTIME_SDK_VERSION);
    expect(sdk.copilotCliVersion).toBe(COPILOT_RUNTIME_VERSION);
    const server = JSON.parse(
      readFileSync(new URL("../../../../package.json", import.meta.url), "utf8"),
    );
    expect(server.dependencies["@microsoft/copilot-sdk"]).toBe(COPILOT_RUNTIME_SDK_VERSION);
    expect(server.dependencies["@github/copilot"]).toBe(COPILOT_RUNTIME_VERSION);
  });
});
