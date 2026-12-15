import { createHash } from "node:crypto";
import { chmod, copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { localAssets, repo, runQualification } from "./qualification.ts";

async function prepareGuest() {
  if (process.platform !== "darwin") throw new Error("Build the guest kit on macOS.");
  const kit = await mkdtemp(join(repo, "target/maintenance-guest-"));
  try {
    const bundle = await Bun.build({
      entrypoints: [join(repo, "apps/server/src/maintenance/qualification.guest.ts")],
      target: "node",
      format: "esm",
      sourcemap: "none",
    });
    const [output] = bundle.outputs;
    if (!bundle.success || !output || bundle.outputs.length !== 1)
      throw new Error("Failed to bundle the guest receipt checker.");
    await writeFile(join(kit, "check.mjs"), await output.text(), { mode: 0o400, flag: "wx" });
    await copyFile(localAssets.worker, join(kit, "worker"));
    await chmod(join(kit, "worker"), 0o500);
    await copyFile(localAssets.profile, join(kit, "profile.sb"));
    const hashes = [];
    for (const name of ["worker", "profile.sb", "check.mjs"]) {
      const digest = createHash("sha256")
        .update(await readFile(join(kit, name)))
        .digest("hex");
      hashes.push(`${digest}  ${name}`);
    }
    await writeFile(join(kit, "SHA256SUMS"), hashes.join("\n") + "\n", { mode: 0o400, flag: "wx" });
    return { kit, mode: "read-only-guest-kit", arch: process.arch };
  } catch (error) {
    await rm(kit, { recursive: true, force: true });
    throw error;
  }
}
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--prepare-guest"))
  throw new Error("Only --prepare-guest is supported.");
console.log(JSON.stringify(args.length ? await prepareGuest() : await runQualification(), null, 2));
