import { join } from "node:path";
import { expect, it } from "vitest";
import { siblingVoiceDirectories } from "./channelRoots";

const base = join("/", "Users", "me", "Library", "Application Support");

it("lists every other bigbud build's voice folder and never its own", () => {
  const dirs = siblingVoiceDirectories(join(base, "bigbud"));
  expect(dirs).toEqual([
    join(base, "bigbud-beta", "voice"),
    join(base, "bigbud-preview", "voice"),
    join(base, "bigbud-nightly", "voice"),
    join(base, "bigbud-dev", "voice"),
    join(base, "T3 Code (Alpha)", "voice"),
    join(base, "T3 Code (Dev)", "voice"),
  ]);
});

it("lets the development build find the installed app's models", () => {
  const dirs = siblingVoiceDirectories(join(base, "bigbud-dev"));
  expect(dirs).toContain(join(base, "bigbud", "voice"));
  expect(dirs).not.toContain(join(base, "bigbud-dev", "voice"));
});
