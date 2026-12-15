import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { verifyReceipt, runQualification, withSandbox } from "./qualification.ts";
import { providers } from "./qualification.fixtures.ts";

const dir = fileURLToPath(new URL(".", import.meta.url));
const assets = { worker: join(dir, "worker"), profile: join(dir, "profile.sb") };
async function main(args: string[]) {
  if (args.length === 1 && args[0] === "--self-test") return runQualification(assets);
  const [tool, manager, prefix, version] = args;
  const provider = providers.find((p) => p.bin === tool);
  if (
    args.length !== 4 ||
    !provider ||
    (manager !== "npm" && manager !== "cask") ||
    (prefix !== "/opt/homebrew" && prefix !== "/usr/local") ||
    !version ||
    !/^\d+\.\d+\.\d+$/.test(version)
  )
    throw new Error("Expected: codex|claude npm|cask /opt/homebrew|/usr/local X.Y.Z");
  if (
    process.platform !== "darwin" ||
    process.getuid?.() === 0 ||
    !/^VirtualMac\d+,\d+$/.test(
      execFileSync("/usr/sbin/sysctl", ["-n", "hw.model"], {
        encoding: "utf8",
        timeout: 3000,
      }).trim(),
    )
  )
    throw new Error(
      "Receipt checks require a non-root account in a disposable Apple Virtualization macOS guest.",
    );
  return withSandbox(assets, prefix, async (request) => {
    return verifyReceipt(request, prefix, provider, manager, version);
  });
}
console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2));
