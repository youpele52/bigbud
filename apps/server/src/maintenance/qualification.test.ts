import { fixture, providers } from "./qualification.fixtures.ts";
import { hostedNpmReceipt } from "./qualification.hosted.ts";
import { join } from "node:path";
import { access, readFile, rm } from "node:fs/promises";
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
      await rm(lock);
      expect(
        await hostedNpmReceipt(request, prefix, provider, "1.0.0", {
          bin: "bin/codex",
          integrity: "fixture",
          manifest: await readFile(join(prefix, "lib/node_modules/@openai/codex/package.json")),
          launcher: Buffer.from("inert fixture"),
        }),
      ).toMatchObject({
        mode: "witnessed-archive",
        productionOwnershipVerified: false,
        liveInstallerQualified: false,
      });
    });
  },
);
