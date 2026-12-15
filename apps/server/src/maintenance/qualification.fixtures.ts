import { mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export const providers = [
  { tool: "codex", bin: "codex", token: "codex", package: "@openai/codex" },
  {
    tool: "claude_code",
    bin: "claude",
    token: "claude-code",
    package: "@anthropic-ai/claude-code",
  },
] as const;
export type Provider = (typeof providers)[number];
export type Manager = "npm" | "cask";
const integrity = `sha512-${"A".repeat(86)}==`;
const tarball = (p: Provider, version: string) =>
  `https://registry.npmjs.org/${p.package}/-/${p.token}-${version}.tgz`;
async function file(path: string, contents: string) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, contents, { flag: "wx", mode: 0o600 });
}
export function discovery(prefix: string, p: Provider, manager: Manager) {
  const launcher_path = join(prefix, "bin", p.bin);
  return manager === "npm"
    ? {
        action: "discover_npm",
        input: { tool: p.tool, launcher_path, manager_path: join(prefix, "bin/npm") },
      }
    : { action: "discover_cask", input: { tool: p.tool, token: p.token, launcher_path, prefix } };
}
export function feed(p: Provider, manager: Manager, version: string) {
  return JSON.stringify(
    manager === "cask"
      ? { token: p.token, tap: "homebrew/cask", version, sha256: "a".repeat(64), disabled: false }
      : {
          name: p.package,
          version,
          dist: { integrity, tarball: tarball(p, version) },
          optionalDependencies: { platform: version },
          scripts: { postinstall: "must-not-run" },
        },
  );
}
export async function fixture(prefix: string, p: Provider, manager: Manager) {
  const version = "1.0.0";
  const bin = join(prefix, "bin");
  await mkdir(bin, { recursive: true, mode: 0o700 });
  const cask = join(prefix, "Caskroom", p.token);
  const modules = join(prefix, "lib/node_modules");
  const relative = `bin/${p.bin}`;
  const target =
    manager === "npm" ? join(modules, p.package, relative) : join(cask, version, relative);
  await file(target, "inert fixture");
  await symlink(target, join(bin, p.bin));
  if (manager === "cask") {
    await file(join(bin, "brew"), "inert manager");
    const receipt = join(cask, ".metadata/INSTALL_RECEIPT.json");
    await file(
      receipt,
      JSON.stringify({
        source: { tap: "homebrew/cask", version },
        installed_on_request: true,
        uninstall_artifacts: [{ binary: [relative] }],
      }),
    );
    return receipt;
  }
  const cli = join(modules, "npm/bin/npm-cli.js");
  await file(cli, "inert manager");
  await symlink(cli, join(bin, "npm"));
  await file(join(modules, "npm/package.json"), JSON.stringify({ name: "npm", version: "10.0.0" }));
  await file(
    join(modules, p.package, "package.json"),
    JSON.stringify({ name: p.package, version, bin: { [p.bin]: relative } }),
  );
  const receipt = join(modules, ".package-lock.json");
  await file(
    receipt,
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        [`node_modules/${p.package}`]: { version, resolved: tarball(p, version), integrity },
      },
    }),
  );
  return receipt;
}
