import * as OS from "node:os";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Path } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { buildAcpDiscoveryFileDescriptors } from "./DiscoveryRegistry.descriptors.acp.ts";

const originalGrokHome = process.env.GROK_HOME;

afterEach(() => {
  if (originalGrokHome === undefined) delete process.env.GROK_HOME;
  else process.env.GROK_HOME = originalGrokHome;
});

const cursorSkillRoots = () =>
  Effect.runSync(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      return buildAcpDiscoveryFileDescriptors({ path, cwd: "/repo" })
        .filter((entry) => entry.provider === "cursor" && entry.kind === "skill")
        .map((entry) => `${entry.source}:${entry.path}`);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

describe("buildAcpDiscoveryFileDescriptors", () => {
  it("includes Grok Build's project and user skill folders for the cursor provider", () => {
    delete process.env.GROK_HOME;
    const roots = cursorSkillRoots();
    expect(roots).toContain("project:/repo/.grok/skills");
    expect(roots).toContain(`user:${OS.homedir()}/.grok/skills`);
    expect(roots).toContain("project:/repo/.cursor/skills");
  });

  it("follows GROK_HOME for the user skill folder", () => {
    process.env.GROK_HOME = "/opt/grok-home";
    expect(cursorSkillRoots()).toContain("user:/opt/grok-home/skills");
  });
});
