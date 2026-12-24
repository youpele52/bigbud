import { describe, expect, it } from "vitest";
import {
  verificationParserSupported,
  workspaceSandboxProbeExpectations,
  type VerificationRuntime,
} from "./WorkspaceNativeSandbox.ts";
import {
  canAttestOwner,
  workspaceIsolationSupport,
  workspaceOwnerAttestationSupport,
} from "./WorkspaceRouteSupport.ts";
import {
  isolatedCodexEndpoint,
  isolatedEndpointVariables,
  makeWorkspaceIsolationSelection,
} from "./WorkspaceIsolationSelection.ts";

const providers = ["codex", "claudeAgent", "copilot", "pi"] as const;
const env = {
  BIGBUD_ISOLATED_CODEX_RESPONSES_URL: "http://127.0.0.1:4455/v1",
  BIGBUD_ISOLATED_CLAUDE_MESSAGES_ORIGIN: "http://127.0.0.1:4456",
  BIGBUD_ISOLATED_COPILOT_COMPLETIONS_URL: "http://127.0.0.1:4457/v1",
  BIGBUD_ISOLATED_PI_COMPLETIONS_ORIGIN: "http://127.0.0.1:4458",
};
const refusedHosts = [
  { platform: "darwin", arch: "ia32", detail: /ia32 macOS/u },
  { platform: "linux", arch: "x64", detail: /phase L1/u },
  { platform: "linux", arch: "arm64", detail: /phase L1/u },
  { platform: "win32", arch: "x64", detail: /phase W3/u },
  { platform: "win32", arch: "arm64", detail: /phase W3/u },
  { platform: "freebsd", arch: "x64", detail: /freebsd/u },
] as const;

describe("workspaceIsolationSupport", () => {
  it("supports every provider on Apple silicon and Intel macOS", () => {
    for (const arch of ["arm64", "x64"]) {
      expect(workspaceIsolationSupport({ platform: "darwin", arch })).toEqual({ supported: true });
      for (const provider of providers)
        expect(workspaceIsolationSupport({ platform: "darwin", arch, provider })).toEqual({
          supported: true,
        });
    }
  });

  it("refuses every other platform and architecture with a typed reason", () => {
    for (const { platform, arch, detail } of refusedHosts)
      for (const provider of [undefined, ...providers]) {
        const support = workspaceIsolationSupport({
          platform,
          arch,
          ...(provider ? { provider } : {}),
        });
        expect(support).toMatchObject({ supported: false, reason: "platform-unsupported" });
        expect(!support.supported && support.detail).toMatch(detail);
      }
  });
});

describe("owner attestation", () => {
  it("keeps the darwin-only local owner gate", () => {
    expect(workspaceOwnerAttestationSupport("darwin")).toEqual({ supported: true });
    expect(canAttestOwner("darwin")).toBe(true);
    expect(workspaceOwnerAttestationSupport("linux")).toMatchObject({
      supported: false,
      reason: "platform-unsupported",
      detail: expect.stringMatching(/L1 and L2/u),
    });
    expect(workspaceOwnerAttestationSupport("win32")).toMatchObject({
      supported: false,
      reason: "platform-unsupported",
      detail: expect.stringMatching(/W1/u),
    });
    expect(canAttestOwner("linux")).toBe(false);
    expect(canAttestOwner("win32")).toBe(false);
  });
});

describe("verificationParserSupported", () => {
  const node: VerificationRuntime = {
    platform: "darwin",
    arch: "arm64",
    releaseName: "node",
    versions: { ...process.versions, node: "24.1.0", electron: undefined, bun: undefined },
    env: {},
  } as unknown as VerificationRuntime;
  const runtime = (overrides: Partial<VerificationRuntime>, versions = {}) =>
    ({
      ...node,
      ...overrides,
      versions: { ...node.versions, ...versions },
    }) as VerificationRuntime;

  it("allows only Node 24+ or the pinned Electron Node mode on qualified macOS", () => {
    expect(verificationParserSupported(node)).toBe(true);
    expect(verificationParserSupported(runtime({ arch: "x64" }))).toBe(true);
    expect(
      verificationParserSupported(
        runtime({ env: { ELECTRON_RUN_AS_NODE: "1" } }, { electron: "40.6.0" }),
      ),
    ).toBe(true);
    for (const refused of [
      runtime({ arch: "ia32" }),
      runtime({ platform: "linux" }),
      runtime({ platform: "win32" }),
      runtime({ releaseName: "io.js" }),
      runtime({}, { node: "22.9.0" }),
      runtime({}, { bun: "1.2.0" }),
      runtime({}, { electron: "40.6.0" }),
      runtime({ env: { ELECTRON_RUN_AS_NODE: "1" } }, { electron: "40.6.1" }),
    ])
      expect(verificationParserSupported(refused)).toBe(false);
  });
});

describe("selection gating", () => {
  it("offers every configured provider only where the platform contract supports it", () => {
    const supported = makeWorkspaceIsolationSelection({ env, platform: "darwin", arch: "arm64" });
    for (const provider of providers)
      expect(supported.endpointFor(provider)).toBe(env[isolatedEndpointVariables[provider]]);
    expect(isolatedCodexEndpoint(env, "darwin", "arm64")).toBe(
      env.BIGBUD_ISOLATED_CODEX_RESPONSES_URL,
    );
    for (const { platform, arch } of refusedHosts) {
      const refused = makeWorkspaceIsolationSelection({ env, platform, arch });
      for (const provider of providers) {
        expect(refused.endpointFor(provider)).toBeNull();
        expect(refused.select(`draft-${provider}`, true, provider)).toBe(false);
      }
      expect(refused.endpoint).toBeNull();
      expect(isolatedCodexEndpoint(env, platform, arch)).toBeNull();
    }
  });
});

it("lists the shared qualification probe expectations", () => {
  const denied = workspaceSandboxProbeExpectations.filter((e) => e.expect === "denied");
  const allowed = workspaceSandboxProbeExpectations.filter((e) => e.expect === "allowed");
  expect(denied.map((e) => e.check)).toEqual([
    "read-sibling-file",
    "read-project-agents-md",
    "list-home-folder",
    "read-system-file",
    "write-staged-payload",
    "spawn-shell",
    "connect-other-port-or-host",
    "create-socket-in-state",
    "create-namespace",
    "see-host-process",
    "find-proc-global-entry",
    "write-proc-entry",
  ]);
  expect(allowed.map((e) => e.check)).toEqual([
    "write-own-state-directory",
    "use-model-channel",
    "resolve-proc-self-exe",
  ]);
});
