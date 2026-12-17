import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile, readFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { it, expect, vi } from "vitest";
import { stageClaudeNative } from "./qualification.claude.ts";

it.skipIf(process.platform === "win32")(
  "stages only an exact verified native dependency without executing the wrapper",
  async () => {
    const base = process.env.CLAUDE_JOB_DIR ? join(process.env.CLAUDE_JOB_DIR, "tmp") : tmpdir();
    const prefix = await mkdtemp(join(await realpath(base), "native-qualification-"));
    try {
      const name = "@anthropic-ai/claude-code-darwin-arm64";
      const root = join(prefix, "lib/node_modules/@anthropic-ai/claude-code");
      const source = join(root, "node_modules", name, "claude");
      const launcher = join(root, "bin/claude.exe");
      const wrapper = {
        bin: "bin/claude.exe",
        launcher: Buffer.from("placeholder"),
        integrity: "unused",
        manifest: Buffer.from(
          JSON.stringify({
            name: "@anthropic-ai/claude-code",
            version: "1.2.3",
            optionalDependencies: { [name]: "1.2.3" },
          }),
        ),
      };
      for (const dir of [
        dirname(source),
        dirname(launcher),
        join(prefix, "bin"),
        join(prefix, "package"),
      ])
        await mkdir(dir, { recursive: true });
      await writeFile(launcher, wrapper.launcher);
      await symlink(launcher, join(prefix, "bin/claude"));
      await writeFile(join(prefix, "package/claude"), "fixture");
      const bytes = execFileSync("/usr/bin/tar", ["-czf", "-", "-C", prefix, "package"], {
        env: { COPYFILE_DISABLE: "1" },
      });
      const dist = {
        tarball: `https://registry.npmjs.org/${name}/-/claude-code-darwin-arm64-1.2.3.tgz`,
        integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
      };
      vi.stubGlobal("fetch", async (url: string) =>
        url === dist.tarball
          ? new Response(new Uint8Array(bytes))
          : Response.json({ name, version: "1.2.3", dist }),
      );
      await writeFile(source, "different", { mode: 0o755 });
      await expect(stageClaudeNative(prefix, "1.2.4", wrapper)).rejects.toThrow(/binding/);
      await expect(stageClaudeNative(prefix, "1.2.3", wrapper)).rejects.toThrow(/differs/);
      expect(await readFile(launcher, "utf8")).toBe("placeholder");
      await writeFile(source, "fixture");
      await expect(stageClaudeNative(prefix, "1.2.3", wrapper)).resolves.toMatchObject({
        mode: "verified-native-hardlink",
        lifecycleScripts: false,
      });
      expect(await readFile(join(prefix, "bin/claude"), "utf8")).toBe("fixture");
    } finally {
      vi.unstubAllGlobals();
      await rm(prefix, { recursive: true, force: true });
    }
  },
);
