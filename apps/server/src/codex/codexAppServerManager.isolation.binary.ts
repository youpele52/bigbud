import { realpathSync } from "node:fs";
import { pinPrivateExecutable } from "../workspace-access/WorkspaceNativeSandbox.launch.ts";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { resolveCommandPath } from "../utils/commandPath.ts";

// The npm CLI is a Node launcher. Never run that launcher, load its JS, or grant
// the sandbox access to Node or a package tree. Resolve only known native layouts.
interface NativeLayout {
  /** Native paths inside the platform package, current npm layout first. */
  readonly vendor: readonly string[];
  readonly platformPackage: string;
  readonly refusal: string;
}

const layouts: Partial<Record<string, NativeLayout>> = {
  "darwin-arm64": {
    // Current npm packages ship `bin/codex`; older ones used `codex/codex`.
    vendor: ["vendor/aarch64-apple-darwin/bin/codex", "vendor/aarch64-apple-darwin/codex/codex"],
    platformPackage: "codex-darwin-arm64",
    refusal:
      "Isolated Codex requires a trusted native macOS arm64 Codex executable outside the project. Configure its absolute path.",
  },
  "darwin-x64": {
    vendor: ["vendor/x86_64-apple-darwin/bin/codex", "vendor/x86_64-apple-darwin/codex/codex"],
    platformPackage: "codex-darwin-x64",
    refusal:
      "Isolated Codex requires a trusted native macOS x64 Codex executable outside the project. Configure its absolute path.",
  },
  // The Linux packages ship static musl executables under `bin/`.
  "linux-arm64": {
    vendor: ["vendor/aarch64-unknown-linux-musl/bin/codex"],
    platformPackage: "codex-linux-arm64",
    refusal:
      "Isolated Codex requires a trusted native Linux Codex executable outside the project. Configure its absolute path.",
  },
  "linux-x64": {
    vendor: ["vendor/x86_64-unknown-linux-musl/bin/codex"],
    platformPackage: "codex-linux-x64",
    refusal:
      "Isolated Codex requires a trusted native Linux Codex executable outside the project. Configure its absolute path.",
  },
};

export function resolveIsolatedCodexBinary(
  configured: string,
  project: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  // Intel macOS resolves its own layout; the route still refuses it until qualified.
  const layout = layouts[`${platform}-${arch}`];
  const path = configured === "codex" ? resolveCommandPath(configured) : configured;
  if (layout && path && isAbsolute(path)) {
    const entry = realpathSync(path);
    const native = pinPrivateExecutable(entry, project, platform);
    if (native) return native;
    if (
      entry.endsWith("/node_modules/@openai/codex/bin/codex.js") &&
      relative(project, entry).startsWith(`..${sep}`)
    ) {
      const module = dirname(dirname(entry));
      for (const root of [
        join(module, `node_modules/@openai/${layout.platformPackage}`),
        join(dirname(module), layout.platformPackage),
        module,
      ]) {
        for (const vendor of layout.vendor) {
          const candidate = pinPrivateExecutable(join(root, vendor), project, platform);
          if (candidate) return candidate;
        }
      }
    }
  }
  throw new Error((layout ?? layouts["darwin-arm64"]!).refusal);
}
