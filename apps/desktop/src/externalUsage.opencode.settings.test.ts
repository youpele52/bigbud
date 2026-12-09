import * as FS from "node:fs/promises";
import * as OS from "node:os";
import * as Path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readOwnedOpenCodeProfileRoot } from "./externalUsage.opencode.settings.ts";

let root: string | null = null;
afterEach(async () => {
  if (root) await FS.rm(root, { recursive: true, force: true });
  root = null;
});

async function settingsFile(value: unknown) {
  root = await FS.mkdtemp(Path.join(OS.tmpdir(), "bigbud-owned-opencode-settings-"));
  const file = Path.join(root, "settings.json");
  await FS.writeFile(file, JSON.stringify(value));
  return file;
}

describe("owned OpenCode profile setting", () => {
  it("includes a configured isolated profile", async () => {
    const file = await settingsFile({
      providers: { opencodeV2: { connectionMode: "isolated", profileRoot: "/owned/profile" } },
    });
    await expect(readOwnedOpenCodeProfileRoot(file)).resolves.toBe("/owned/profile");
  });

  it("retains legacy private profile inference but excludes shared and invalid paths", async () => {
    const legacy = await settingsFile({ providers: { opencodeV2: { profileRoot: "/owned/old" } } });
    await expect(readOwnedOpenCodeProfileRoot(legacy)).resolves.toBe("/owned/old");
    const shared = await settingsFile({
      providers: { opencodeV2: { connectionMode: "shared", profileRoot: "/native" } },
    });
    await expect(readOwnedOpenCodeProfileRoot(shared)).resolves.toBeUndefined();
    const invalid = await settingsFile({ providers: { opencodeV2: { profileRoot: "relative" } } });
    await expect(readOwnedOpenCodeProfileRoot(invalid)).resolves.toBeUndefined();
  });
});
