import { fixture, providers } from "./qualification.fixtures.ts";
import { hostedNpmReceipt } from "./qualification.hosted.ts";
import { join } from "node:path";
import { access, readFile, rm, writeFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { localAssets, runQualification, withSandbox } from "./qualification.ts";

const native = it.skipIf(
  process.platform !== "darwin" || process.env.BIGBUD_MAINTENANCE_NATIVE_TEST !== "1",
);
native(
  "keeps all four provider/manager pairs advisory-only inside the disposable sandbox",
  async () => {
    const report = await runQualification();
    expect(report.liveInstallerQualified).toBe(false);
    expect(report.siblingPrefixDenied).toBe(true);
    expect(report.cases.map((item) => `${item.tool}/${item.manager}`)).toEqual([
      "codex/npm",
      "codex/cask",
      "claude_code/npm",
      "claude_code/cask",
    ]);
  },
);
native("discards its private prefix when an installer scenario fails", async () => {
  let directory = "";
  await expect(
    withSandbox(localAssets, null, async (_, root) => {
      directory = root;
      await access(root);
      throw new Error("injected failure");
    }),
  ).rejects.toThrow("injected failure");
  expect(directory).toContain("bigbud-qualification-");
  await expect(access(directory)).rejects.toMatchObject({ code: "ENOENT" });
});

native(
  "keeps a witnessed global npm installation without a lock unverified in production",
  async () => {
    await withSandbox(localAssets, null, async (request, root) => {
      const provider = providers[0];
      const prefix = join(root, "prefix");
      const lock = await fixture(prefix, provider, "npm");
      const archive = {
        bin: "bin/codex",
        integrity: `sha512-${"A".repeat(86)}==`,
        manifest: await readFile(join(prefix, "lib/node_modules/@openai/codex/package.json")),
        launcher: Buffer.from("inert fixture"),
      };
      const check = () => hostedNpmReceipt(request, prefix, provider, "1.0.0", archive);
      expect(await check()).toMatchObject({
        lockIntegrityMatched: true,
        fullInstallationVerified: false,
        comparedFiles: ["package.json", "bin/codex"],
      });
      const original = await readFile(lock, "utf8");
      await writeFile(lock, original.replace("sha512-A", "sha512-B"));
      await expect(check()).rejects.toThrow(/lock integrity differs/);
      await rm(lock);
      expect(await check()).toMatchObject({
        lockIntegrityMatched: null,
        mode: "witnessed-archive",
        productionOwnershipVerified: false,
        liveInstallerQualified: false,
      });
    });
  },
);
