import { access } from "node:fs/promises";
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
