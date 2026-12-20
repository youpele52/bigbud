import type * as Darwin from "./WorkspaceNativeSandbox.darwin.ts";

/**
 * Test-only qualification seam for a macOS architecture that is pinned but not yet qualified.
 *
 * The product refuses such an architecture until `qualifiedDarwinArches` names it, so its
 * qualification run could never exercise the real Seatbelt runtimes. The macOS workflow names
 * the runner's own architecture in `BIGBUD_QUALIFY_DARWIN_ARCH`; the private-runtime suites
 * then mock the darwin module through this function, which gives that architecture exactly the
 * route and parser rules of the qualified arm64 reference. Without the variable, or for any
 * other architecture, the module is returned unchanged. Product code never imports this file.
 */
export function qualifyingDarwinSandbox(
  original: typeof Darwin,
  env: NodeJS.ProcessEnv = process.env,
  hostArch: string = process.arch,
): typeof Darwin {
  const arch = env.BIGBUD_QUALIFY_DARWIN_ARCH;
  if (!arch || arch !== hostArch || !original.darwinPinnedArch(arch)) return original;
  const sandbox = original.darwinNativeSandbox;
  const asQualified = (candidate: string) => (candidate === arch ? "arm64" : candidate);
  return {
    ...original,
    darwinNativeSandbox: {
      ...sandbox,
      isolationSupport: (candidate, provider) =>
        sandbox.isolationSupport(asQualified(candidate), provider),
      verificationParser: (runtime) =>
        sandbox.verificationParser({ ...runtime, arch: asQualified(runtime.arch) }),
    },
  };
}
