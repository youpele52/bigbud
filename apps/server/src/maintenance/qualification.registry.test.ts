import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi } from "vitest";
import { fixture, providers } from "./qualification.fixtures.ts";
import {
  registryArchive,
  verifyInstalledBytes,
  verifyPackageMetadata,
} from "./qualification.registry.ts";
const provider = providers[0];
const integrity = `sha512-${"A".repeat(86)}==`;
it("rejects unexpected registry source, version, launcher and digest", () => {
  const dist = { tarball: "https://registry.npmjs.org/@openai/codex/-/codex-1.0.0.tgz", integrity };
  const data = { name: provider.package, version: "1.0.0", bin: { codex: "bin/codex.js" }, dist };
  const verify = (change: Record<string, unknown>) =>
    verifyPackageMetadata(provider, "1.0.0", { ...data, ...change });
  expect(verify({}).bin).toBe("bin/codex.js");
  for (const change of [
    { name: "other" },
    { version: "2.0.0" },
    { bin: { codex: "../other" } },
    { dist: { ...dist, tarball: "https://example.invalid/pkg" } },
    { dist: { ...dist, integrity: "invalid" } },
  ])
    expect(() => verify(change)).toThrow();
});
it.skipIf(process.platform === "win32")(
  "compares installed bytes without manufacturing lock evidence",
  async () => {
    const base = process.env.CLAUDE_JOB_DIR ? join(process.env.CLAUDE_JOB_DIR, "tmp") : tmpdir();
    const prefix = await mkdtemp(join(await realpath(base), "maintenance-bytes-"));
    try {
      const lock = await fixture(prefix, provider, "npm");
      await rm(lock);
      const root = join(prefix, "lib/node_modules", provider.package);
      const bin = "bin/codex";
      const archive = {
        bin,
        integrity,
        manifest: await readFile(join(root, "package.json")),
        launcher: await readFile(join(root, bin)),
      };
      await verifyInstalledBytes(prefix, provider, archive);
      await writeFile(join(root, bin), "tampered");
      await expect(verifyInstalledBytes(prefix, provider, archive)).rejects.toThrow(
        /launcher differs/,
      );
      await expect(readFile(lock)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(prefix, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform !== "darwin")(
  "checks the SHA-512 before reading the exact tar members",
  async () => {
    const base = process.env.CLAUDE_JOB_DIR ? join(process.env.CLAUDE_JOB_DIR, "tmp") : tmpdir();
    const root = await mkdtemp(join(base, "maintenance-tar-"));
    try {
      await mkdir(join(root, "package/bin"), { recursive: true });
      await writeFile(join(root, "package/package.json"), "{}");
      await writeFile(join(root, "package/bin/codex.js"), "fixture");
      const bytes = execFileSync("/usr/bin/tar", ["-czf", "-", "-C", root, "package"], {
        env: { COPYFILE_DISABLE: "1" },
      });
      const dist = {
        tarball: "https://registry.npmjs.org/@openai/codex/-/codex-1.0.0.tgz",
        integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
      };
      const data = {
        name: provider.package,
        version: "1.0.0",
        bin: { codex: "bin/codex.js" },
        dist,
      };
      vi.stubGlobal("fetch", async (url: string) =>
        url === dist.tarball ? new Response(new Uint8Array(bytes)) : Response.json(data),
      );
      const result = await registryArchive(provider, "1.0.0");
      expect(result.launcher.toString()).toBe("fixture");
      expect(result.manifest.toString()).toBe("{}");
      dist.integrity = integrity;
      await expect(registryArchive(provider, "1.0.0")).rejects.toThrow(/integrity mismatch/);
    } finally {
      vi.unstubAllGlobals();
      await rm(root, { recursive: true, force: true });
    }
  },
);
