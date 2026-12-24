import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@bigbud/contracts";
import { Effect, FileSystem, Path } from "effect";

import { buildDiscoveryFileDescriptors } from "./DiscoveryRegistry.descriptors.ts";
import { getCatalog, writeFile } from "./DiscoveryRegistry.test.shared";

const skill = (name: string) =>
  ["---", `name: ${name}`, `description: ${name} skill`, "---", "", `# ${name}`].join("\n");

/** Points `os.homedir()` at a scoped temp directory for the duration of one effect. */
const withHome = <A, E, R>(home: string, effect: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.env.HOME;
      process.env.HOME = home;
      return previous;
    }),
    () => effect,
    (previous) =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env.HOME;
        else process.env.HOME = previous;
      }),
  );

describe("DiscoveryRegistry — Antigravity skills", () => {
  it.layer(NodeServices.layer)("discovers agy skill roots", (it) => {
    it.effect("lists exactly the four D7 roots and never ~/.agents/skills", () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const roots = buildDiscoveryFileDescriptors({
          path,
          cwd: "/work",
          settings: DEFAULT_SERVER_SETTINGS,
        })
          .filter((descriptor) => descriptor.provider === "antigravity")
          .map(({ kind, source, path: root }) => ({ kind, source, root }));
        const home = (yield* Effect.sync(() => process.env.HOME)) ?? "";
        assert.deepStrictEqual(
          roots.map(({ kind, source }) => `${kind}:${source}`),
          ["skill:project", "skill:project", "skill:user", "skill:user"],
        );
        const paths = roots.map(({ root }) => root);
        assert.includeMembers(paths, [
          path.join("/work", ".agents/skills"),
          path.join("/work", ".agent/skills"),
        ]);
        assert.notInclude(paths, path.join("/work", ".gemini/skills"));
        assert.notInclude(paths, path.join(home, ".agents/skills"));
        assert.isTrue(
          paths.some((root) => root.endsWith(path.join(".gemini", "config", "skills"))),
        );
        assert.isTrue(
          paths.some((root) => root.endsWith(path.join(".gemini", "antigravity-cli", "skills"))),
        );
      }),
    );

    it.effect("labels project and user skills with the antigravity provider", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "disc-agy-cwd-" });
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "disc-agy-home-" });

        yield* writeFile(
          path.join(cwd, ".agents/skills/agents-root/SKILL.md"),
          skill("agents-root"),
        );
        yield* writeFile(path.join(cwd, ".agent/skills/agent-root/SKILL.md"), skill("agent-root"));
        yield* writeFile(
          path.join(cwd, ".gemini/skills/gemini-root/SKILL.md"),
          skill("gemini-root"),
        );
        yield* writeFile(
          path.join(home, ".gemini/config/skills/config-root/SKILL.md"),
          skill("config-root"),
        );
        yield* writeFile(
          path.join(home, ".gemini/antigravity-cli/skills/cli-root/SKILL.md"),
          skill("cli-root"),
        );
        yield* writeFile(
          path.join(home, ".agents/skills/home-agents/SKILL.md"),
          skill("home-agents"),
        );

        const catalog = yield* withHome(home, getCatalog(cwd));
        const antigravity = catalog.skills.filter((entry) => entry.provider === "antigravity");
        const byName = new Map(antigravity.map((entry) => [entry.name, entry.source]));

        assert.strictEqual(byName.get("agents-root"), "project");
        assert.strictEqual(byName.get("agent-root"), "project");
        assert.strictEqual(byName.get("config-root"), "user");
        assert.strictEqual(byName.get("cli-root"), "user");
        assert.isFalse(byName.has("gemini-root"), "project .gemini/skills is not an agy root");
        assert.isFalse(byName.has("home-agents"), "~/.agents/skills is not an agy root");
      }),
    );

    it.effect("treats empty and missing roots as no skills, not an error", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "disc-agy-empty-" });
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "disc-agy-empty-home-" });
        // agy may leave an empty project skill folder behind; the other roots are missing.
        yield* fs.makeDirectory(path.join(cwd, ".agents/skills"), { recursive: true });
        yield* fs.makeDirectory(path.join(home, ".gemini/config/skills"), { recursive: true });

        const catalog = yield* withHome(home, getCatalog(cwd));

        assert.deepStrictEqual(
          catalog.skills.filter((entry) => entry.provider === "antigravity"),
          [],
        );
      }),
    );
  });
});
