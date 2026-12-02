import { mkdtemp, mkdir, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { sshOwnerClientLaunchArgs } from "./sshOwnerClient.client.args.ts";
import type { SshOwnerClientOwnerOptions } from "./sshOwnerClient.client.types.ts";
import { setSshOwnerDiagnosticSink, type SshOwnerDiagnostic } from "./sshOwnerDiagnostics.ts";
import {
  resolveProductionSshConfigPaths,
  resolveSshOwnerLaunchFacts,
  sshOwnerForwardAgentSocket,
  type SshOwnerProductionProfile,
} from "./sshOwnerProductionClient.launch.ts";
import { MAX_SOCKET_BYTES } from "./sshOwnerProductionClient.attachment.ts";
import { deriveSshOwnerProfileBinding } from "./sshOwnerProductionProfile.ts";

const temporaryRoots: string[] = [];
afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function temporaryDirectory(prefix = "bigbud-ssh-facts-") {
  const directory = await mkdtemp(join(await realpath(tmpdir()), prefix));
  temporaryRoots.push(directory);
  return directory;
}

const captureLaunchFactsFailure = (
  profile: SshOwnerProductionProfile,
  binding?: ReturnType<typeof deriveSshOwnerProfileBinding>,
) => {
  const diagnostics: SshOwnerDiagnostic[] = [];
  const unset = setSshOwnerDiagnosticSink((diagnostic) => diagnostics.push(diagnostic));
  try {
    expect(() => resolveSshOwnerLaunchFacts(profile, binding)).toThrow();
  } finally {
    unset();
  }
  return diagnostics;
};

const base = {
  binary: "/opt/bigbud-ssh-owner",
  lockFile: "/tmp/state/ssh-owner/owner.lock",
  sshBinary: "/usr/bin/ssh",
  keyscanBinary: "/usr/bin/ssh-keyscan",
  profileBinding: Buffer.alloc(32, 1),
  sql: undefined as never,
} satisfies Partial<SshOwnerClientOwnerOptions>;

const production = {
  startupDeadlineMs: 1_000,
  profileBindingText: "bbso1:desktop-dev:01",
  stateDirectory: "/tmp/state",
};

const present = (paths: string[]) => async (path: string) => paths.includes(path);

const argv = (options: Partial<SshOwnerClientOwnerOptions>) =>
  sshOwnerClientLaunchArgs({ ...base, ...options } as SshOwnerClientOwnerOptions, {
    profileBindingHex: "01",
    aliasArgs: [],
    scopedArgs: [],
  });

describe("production owner launch bindings", () => {
  it("reports only fixed validator codes for launch-fact refusals", async () => {
    const stateDirectory = await temporaryDirectory();
    const binding = deriveSshOwnerProfileBinding({
      kind: "desktop-packaged",
      stateDirectory,
    });
    const profile: SshOwnerProductionProfile = { stateDirectory };

    expect(
      captureLaunchFactsFailure(
        { ...profile, stateDirectory: `${stateDirectory}/../bad` },
        binding,
      ),
    ).toEqual([{ kind: "launchFactsFailure", validator: "stateDirectoryPath" }]);
    expect(
      captureLaunchFactsFailure(
        { ...profile, opencodeV2Service: { binaryPath: "relative/opencode" } },
        binding,
      ),
    ).toEqual([{ kind: "launchFactsFailure", validator: "opencodeV2Executable" }]);
    expect(
      captureLaunchFactsFailure({ ...profile, target: { targetId: "" } as never }, binding),
    ).toEqual([{ kind: "launchFactsFailure", validator: "targetDescriptor" }]);

    const otherDirectory = await temporaryDirectory();
    const otherBinding = deriveSshOwnerProfileBinding({
      kind: "desktop-packaged",
      stateDirectory: otherDirectory,
    });
    expect(captureLaunchFactsFailure(profile, otherBinding)).toEqual([
      { kind: "launchFactsFailure", validator: "profileBindingPath" },
    ]);

    const aliasPath = join(stateDirectory, "alias");
    await symlink(stateDirectory, aliasPath);
    expect(captureLaunchFactsFailure({ stateDirectory: aliasPath })).toEqual([
      {
        kind: "launchFactsFailure",
        validator: "profileIdentity",
        profileReason: "owner-profile-not-canonical",
      },
    ]);
  });

  it("classifies a canonical temp directory reached through macOS /var as noncanonical", async () => {
    if (process.platform !== "darwin") return;

    const canonicalRoot = await temporaryDirectory();
    const aliasedRoot = join(tmpdir(), basename(canonicalRoot));
    const canonicalState = join(canonicalRoot, "userdata");
    const aliasedState = join(aliasedRoot, "userdata");
    await mkdir(canonicalState);
    expect(await realpath(aliasedState)).toBe(canonicalState);
    expect(captureLaunchFactsFailure({ stateDirectory: aliasedState })).toEqual([
      {
        kind: "launchFactsFailure",
        validator: "profileIdentity",
        profileReason: "owner-profile-not-canonical",
      },
    ]);
  });

  it("diagnoses a nested temporary Preview profile whose real socket path exceeds the native limit", async () => {
    if (process.platform !== "darwin") return;

    const temporaryPreviewRoot = await temporaryDirectory("bigbud-preview-0.4.1-preview.102-");
    const stateDirectory = join(temporaryPreviewRoot, "isolated-profile", "userdata");
    await mkdir(stateDirectory, { recursive: true });
    const canonicalStateDirectory = await realpath(stateDirectory);
    const socketPath = join(canonicalStateDirectory, "ssh-owner", "owner.sock");
    expect(Buffer.byteLength(socketPath)).toBeGreaterThan(MAX_SOCKET_BYTES);

    const binding = deriveSshOwnerProfileBinding({
      kind: "desktop-packaged",
      stateDirectory: canonicalStateDirectory,
    });
    expect(captureLaunchFactsFailure({ stateDirectory: canonicalStateDirectory }, binding)).toEqual(
      [{ kind: "launchFactsFailure", validator: "socketPathLength" }],
    );
  });

  it("accepts the native Unix socket path boundary and diagnoses the first byte over", async () => {
    if (process.platform !== "darwin" && process.platform !== "linux") return;

    const rootParent = process.platform === "darwin" ? "/private/tmp" : tmpdir();
    const root = await mkdtemp(join(await realpath(rootParent), "bigbud-ssh-socklen-"));
    temporaryRoots.push(root);
    const canonicalRoot = await realpath(root);
    const socketSuffixBytes = Buffer.byteLength("/ssh-owner/owner.sock");
    const stateDirectoryAt = async (socketBytes: number) => {
      const componentBytes = socketBytes - socketSuffixBytes - Buffer.byteLength(canonicalRoot) - 1;
      expect(componentBytes).toBeGreaterThan(0);
      const stateDirectory = join(canonicalRoot, "s".repeat(componentBytes));
      await mkdir(stateDirectory);
      expect(Buffer.byteLength(join(stateDirectory, "ssh-owner", "owner.sock"))).toBe(socketBytes);
      return stateDirectory;
    };

    const atLimit = await stateDirectoryAt(MAX_SOCKET_BYTES);
    const atLimitBinding = deriveSshOwnerProfileBinding({
      kind: "desktop-packaged",
      stateDirectory: atLimit,
    });
    expect(resolveSshOwnerLaunchFacts({ stateDirectory: atLimit }, atLimitBinding).socketPath).toBe(
      join(atLimit, "ssh-owner", "owner.sock"),
    );

    const overLimit = await stateDirectoryAt(MAX_SOCKET_BYTES + 1);
    const overLimitBinding = deriveSshOwnerProfileBinding({
      kind: "desktop-packaged",
      stateDirectory: overLimit,
    });
    expect(captureLaunchFactsFailure({ stateDirectory: overLimit }, overLimitBinding)).toEqual([
      { kind: "launchFactsFailure", validator: "socketPathLength" },
    ]);
  });

  it("asks the owner to discover OpenCode v2 unless a remote override is configured", () => {
    const discover = argv({ productionLaunch: production, opencodeV2Service: {} });
    expect(discover).toContain("--opencode-v2-discover");
    expect(discover).not.toContain("--opencode-v2-service");
    const explicit = argv({
      productionLaunch: production,
      opencodeV2Service: { binaryPath: "/opt/opencode-v2/opencode" },
    });
    expect(explicit[explicit.indexOf("--opencode-v2-service") + 1]).toBe(
      "/opt/opencode-v2/opencode",
    );
    expect(explicit).not.toContain("--opencode-v2-discover");
  });

  it("passes only an absolute POSIX agent socket for ForwardAgent hosts (U28)", () => {
    const withAgent = argv({
      productionLaunch: { ...production, forwardAgentSocket: "/tmp/agent.sock" },
    });
    expect(withAgent[withAgent.indexOf("--forward-agent-socket") + 1]).toBe("/tmp/agent.sock");
    expect(argv({ productionLaunch: production })).not.toContain("--forward-agent-socket");
    const socket = (value: string | undefined, platform: NodeJS.Platform = "darwin") =>
      sshOwnerForwardAgentSocket({ SSH_AUTH_SOCK: value }, platform);
    expect(socket("/private/tmp/launchd/Listeners")).toBe("/private/tmp/launchd/Listeners");
    expect(socket(undefined)).toBeUndefined();
    expect(socket("relative/agent")).toBeUndefined();
    expect(socket("/tmp/a\0b")).toBeUndefined();
    expect(socket("/tmp/agent", "win32")).toBeUndefined();
  });

  it("passes the user's SSH config paths for alias targets, never config text", () => {
    const withConfig = argv({
      productionLaunch: {
        ...production,
        aliasConfig: "/home/u/.ssh/config",
        systemConfig: "/etc/ssh/ssh_config",
      },
    });
    expect(withConfig[withConfig.indexOf("--alias-config") + 1]).toBe("/home/u/.ssh/config");
    expect(withConfig[withConfig.indexOf("--system-config") + 1]).toBe("/etc/ssh/ssh_config");
    expect(argv({ productionLaunch: production })).not.toContain("--alias-config");
  });

  it("resolves only existing SSH config paths, and the system config only beside the user's", async () => {
    await expect(
      resolveProductionSshConfigPaths("/home/u", present(["/home/u/.ssh/config"])),
    ).resolves.toEqual({ aliasConfig: "/home/u/.ssh/config" });
    await expect(
      resolveProductionSshConfigPaths(
        "/home/u",
        present(["/home/u/.ssh/config", "/etc/ssh/ssh_config"]),
      ),
    ).resolves.toEqual({
      aliasConfig: "/home/u/.ssh/config",
      systemConfig: "/etc/ssh/ssh_config",
    });
    await expect(
      resolveProductionSshConfigPaths("/home/u", present(["/etc/ssh/ssh_config"])),
    ).resolves.toEqual({});
  });
});
