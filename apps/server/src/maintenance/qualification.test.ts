import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { disposableHome } from "./qualification.ts";

it("refuses a real home folder and anything outside the disposable one", async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "bigbud-qualify-")));
  try {
    await mkdir(join(home, "bin"));
    expect(await disposableHome(home, [join(home, "bin/tool"), join(home, ".rc")])).toBe(home);
    for (const real of [homedir(), dirname(homedir()), "/"])
      await expect(disposableHome(real, [])).rejects.toThrow(/real home folder/);
    await expect(disposableHome("relative", [])).rejects.toThrow(/absolute/);
    await expect(disposableHome(home, ["/usr/bin/true"])).rejects.toThrow(/inside/);
    await symlink("/usr/bin", join(home, "linked"));
    await expect(disposableHome(home, [join(home, "linked/true")])).rejects.toThrow(/inside/);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
