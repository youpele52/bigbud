import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { afterAll, describe, expect, it } from "vitest";

import { prepareAntigravityProfile } from "./AntigravityAcpSupport.profile.ts";

const base = NodeFS.realpathSync(
  NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "agy-profile-")),
);
afterAll(() => NodeFS.rmSync(base, { recursive: true, force: true }));

const run = <A, E>(effect: Effect.Effect<A, E, NodeServices.NodeServices>) =>
  Effect.runPromise(effect.pipe(Effect.provide(NodeServices.layer)));

describe("prepareAntigravityProfile", () => {
  it("creates a 0700 profile, oauth settings and skills.json naming only existing roots", async () => {
    const home = NodePath.join(base, "home-a");
    NodeFS.mkdirSync(NodePath.join(home, ".gemini", "config", "skills"), { recursive: true });
    const profileDirectory = NodePath.join(base, "state", "providers", "antigravity", "default");
    const geminiBefore = NodeFS.readdirSync(NodePath.join(home, ".gemini"), { recursive: true });

    const prepared = await run(prepareAntigravityProfile({ profileDirectory, userHome: home }));

    expect(prepared.skillRoots).toEqual([NodePath.join(home, ".gemini", "config", "skills")]);
    const read = (...segments: Array<string>) =>
      JSON.parse(NodeFS.readFileSync(NodePath.join(profileDirectory, ...segments), "utf8"));
    expect(read("antigravity-acp", "settings.json")).toEqual({ auth: { type: "oauth-personal" } });
    expect(read("config", "skills.json")).toEqual({
      entries: [{ path: NodePath.join(home, ".gemini", "config", "skills") }],
    });
    if (process.platform !== "win32") {
      expect(NodeFS.statSync(profileDirectory).mode & 0o777).toBe(0o700);
      expect(NodeFS.statSync(NodePath.join(profileDirectory, "antigravity-acp")).mode & 0o777).toBe(
        0o700,
      );
    }
    // Nothing is written under the user's ~/.gemini.
    expect(NodeFS.readdirSync(NodePath.join(home, ".gemini"), { recursive: true })).toEqual(
      geminiBefore,
    );
  });

  it("rewrites skills.json when the roots change, including to none", async () => {
    const home = NodePath.join(base, "home-b");
    const cli = NodePath.join(home, ".gemini", "antigravity-cli", "skills");
    NodeFS.mkdirSync(cli, { recursive: true });
    const profileDirectory = NodePath.join(base, "profile-b");
    const skills = () =>
      JSON.parse(
        NodeFS.readFileSync(NodePath.join(profileDirectory, "config", "skills.json"), "utf8"),
      );

    await run(prepareAntigravityProfile({ profileDirectory, userHome: home }));
    expect(skills()).toEqual({ entries: [{ path: cli }] });
    NodeFS.rmSync(cli, { recursive: true });
    await run(prepareAntigravityProfile({ profileDirectory, userHome: home }));
    expect(skills()).toEqual({ entries: [] });
  });

  it("refuses a profile inside the user's ~/.gemini", async () => {
    const home = NodePath.join(base, "home-c");
    const exit = await Effect.runPromiseExit(
      prepareAntigravityProfile({
        profileDirectory: NodePath.join(home, ".gemini", "bigbud"),
        userHome: home,
      }).pipe(Effect.provide(NodeServices.layer)),
    );
    expect(exit._tag).toBe("Failure");
    expect(NodeFS.existsSync(NodePath.join(home, ".gemini"))).toBe(false);
  });
});
