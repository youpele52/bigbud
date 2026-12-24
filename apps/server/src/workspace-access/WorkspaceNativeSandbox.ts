import type { WorkspaceIsolationProvider } from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import { darwinNativeSandbox } from "./WorkspaceNativeSandbox.darwin.ts";
import { linuxNativeSandbox } from "./WorkspaceNativeSandbox.linux.ts";
import { windowsNativeSandbox } from "./WorkspaceNativeSandbox.windows.ts";
import type { WorkspaceRouteSupport } from "./WorkspaceRouteSupport.ts";

// Seatbelt helpers used by the Codex, Claude, Copilot and Pi private runtimes.
export { nativeExecutable, privateProfile } from "./WorkspaceNativeSandbox.darwin.ts";

/** The runtime facts the verification parser gate depends on. */
export interface VerificationRuntime {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly releaseName: string;
  readonly versions: NodeJS.ProcessVersions;
  readonly env: NodeJS.ProcessEnv;
}

/**
 * One platform's provider sandbox. A qualified implementation launches an approved
 * executable from a staged, digest-pinned payload with a disposable home, an empty
 * environment except an explicit allowlist, no ambient credentials, one private
 * model channel, a process-tree kill on cancel and resource limits. A platform
 * without that implementation reports a typed unavailable result, never a weaker
 * sandbox.
 */
export interface WorkspaceNativeSandboxPlatform {
  readonly platform: "darwin" | "linux" | "win32";
  readonly isolationSupport: (
    arch: string,
    provider?: WorkspaceIsolationProvider,
  ) => WorkspaceRouteSupport;
  /** Whether the local scoped owner can attest destinations for a direct turn. */
  readonly ownerAttestation: WorkspaceRouteSupport;
  /** Whether the syntax-check child can be confined on this runtime. */
  readonly verificationParser: (runtime: VerificationRuntime) => boolean;
}

const platforms: Partial<Record<NodeJS.Platform, WorkspaceNativeSandboxPlatform>> = {
  darwin: darwinNativeSandbox,
  linux: linuxNativeSandbox,
  win32: windowsNativeSandbox,
};

export const nativeSandboxFor = (platform: NodeJS.Platform) => platforms[platform];

/**
 * What a qualification probe must observe when it runs the exact production
 * profile on the current host. A failed or unavailable probe refuses the platform
 * for that provider; it is never weakened.
 */
export const workspaceSandboxProbeExpectations = [
  { check: "read-sibling-file", expect: "denied" },
  { check: "read-project-agents-md", expect: "denied" },
  { check: "list-home-folder", expect: "denied" },
  { check: "read-system-file", expect: "denied" },
  { check: "write-staged-payload", expect: "denied" },
  { check: "spawn-shell", expect: "denied" },
  { check: "connect-other-port-or-host", expect: "denied" },
  // Only Landlock and seccomp can deny these, so the new root alone cannot pass.
  { check: "create-socket-in-state", expect: "denied" },
  { check: "create-namespace", expect: "denied" },
  // The Linux procfs (`subset=pid`): own processes only, no global entries, read-only.
  { check: "see-host-process", expect: "denied" },
  { check: "find-proc-global-entry", expect: "denied" },
  { check: "write-proc-entry", expect: "denied" },
  { check: "write-own-state-directory", expect: "allowed" },
  { check: "use-model-channel", expect: "allowed" },
  { check: "resolve-proc-self-exe", expect: "allowed" },
] as const;

/** Linux-only layer checks; the Windows AppContainer probe has no namespaces or Landlock. */
const linuxOnlyChecks: ReadonlySet<string> = new Set([
  "create-socket-in-state",
  "create-namespace",
  "see-host-process",
  "find-proc-global-entry",
  "write-proc-entry",
  "resolve-proc-self-exe",
]);

/** What the Windows launcher's probe must observe (`crates/bigbud-windows-sandbox`). */
export const windowsSandboxProbeExpectations = workspaceSandboxProbeExpectations.filter(
  (expectation) => !linuxOnlyChecks.has(expectation.check),
);

const currentRuntime = (): VerificationRuntime => ({
  platform: process.platform,
  arch: process.arch,
  releaseName: process.release.name,
  versions: process.versions,
  env: process.env,
});

/** Whether the verification syntax parser may run a confined child on this runtime. */
export function verificationParserSupported(runtime: VerificationRuntime = currentRuntime()) {
  return nativeSandboxFor(runtime.platform)?.verificationParser(runtime) ?? false;
}
