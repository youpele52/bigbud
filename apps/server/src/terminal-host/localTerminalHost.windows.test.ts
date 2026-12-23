import { parseRemoteAgentOwner } from "../remote-agent/remoteAgentOwners.ts";
import { profileOwner } from "../remote-agent/remoteAgentOwnedPty.profile.testUtils.ts";
import { remoteAgentPtyRequestDigest } from "../remote-agent/remoteAgentShellLaunch.ts";
import { join, resolve } from "node:path";
import { LOCAL_SHELL_HOST, shellProfileId } from "../terminal/Layers/ShellProfiles.identity.ts";
import {
  POWERSHELL_INTEGRATION_FILE,
  powershellIntegrationArgs,
} from "../terminal/shellIntegration/shellIntegration.powershell.ts";
import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  RemoteAgentConnection,
  RemoteAgentLocalProcessInput,
} from "../remote-agent/remoteAgentConnection.ts";
import { validateRemoteAgentRuntime } from "../remote-agent/remoteAgentRuntime.ts";
import { assertLocalTerminalHostCheck } from "./localTerminalHost.binary.ts";
import {
  launchWindowsTerminalHost,
  localTerminalHostEnvironment,
} from "./localTerminalHost.launch.ts";
import { planLocalTerminalHostLaunch } from "./localTerminalHost.launchSpec.ts";
import { localTerminalHostSelection } from "./localTerminalHost.layer.ts";
import {
  LOCAL_TERMINAL_HOST_TARGET_ID,
  localTerminalHostGenerationPaths,
  localTerminalHostStagedBinaryPath,
  windowsTerminalHostPipe,
} from "./localTerminalHost.paths.ts";
import { fakeHostHello } from "./localTerminalHost.testUtils.ts";
import {
  localTerminalHostBinding,
  makeLocalTerminalHostTransportFactory,
  normalizeLocalTerminalHostHello,
} from "./localTerminalHost.transport.ts";

const stateDir = String.raw`C:\Users\A & B`;
const root = `${stateDir}\\terminal-host`;
const preview = { BIGBUD_WINDOWS_TERMINAL_HOST_PREVIEW: "1" };
const hello = fakeHostHello({ os: "windows", architecture: "x86_64" });
const generation = localTerminalHostGenerationPaths(root, 3, "win32");
const binary = localTerminalHostStagedBinaryPath(
  { root, hostsFile: `${root}\\hosts.json`, runtimesDir: `${root}\\runtimes` },
  hello.buildDigest,
  "win32",
);

afterEach(() => vi.unstubAllEnvs());

describe("Windows local terminal host preview", () => {
  it("requires both opt-ins even when a host root exists", () => {
    const select = (environment: NodeJS.ProcessEnv, preferenceEnabled = false) =>
      localTerminalHostSelection({
        stateDir,
        platform: "win32",
        environment,
        preferenceEnabled,
        rootExists: () => true,
      });
    expect(select({}, true)).toBeUndefined();
    expect(
      select({ BIGBUD_TERMINAL_HOST: "1", BIGBUD_WINDOWS_TERMINAL_HOST_PREVIEW: "true" }),
    ).toBeUndefined();
    expect(select(preview)).toBe("adopt-only");
    expect(select({ ...preview, BIGBUD_TERMINAL_HOST: "0" }, true)).toBe("adopt-only");
    expect(select(preview, true)).toBe("enabled");
    expect(select({ ...preview, BIGBUD_TERMINAL_HOST: "1" })).toBe("enabled");
  });

  it("matches the native canonical state path hash and stages an exe", () => {
    expect(generation.socketPath).toBe(
      String.raw`\\.\pipe\bigbud-terminal-b997773de487d949d4549073dc6322c4c92937fc1a8c2ab0753d4f44b9b98a04`,
    );
    expect(windowsTerminalHostPipe(`\\\\?\\${generation.statePath}`)).toBe(generation.socketPath);
    expect(() => windowsTerminalHostPipe(String.raw`\\?\UNC\server\share\state-1`)).toThrow();
    expect(binary).toBe(`${root}\\runtimes\\digest-a\\bigbud-remote-agent.exe`);
    const check = { ...hello, version: hello.agentVersion };
    expect(assertLocalTerminalHostCheck(check, binary, "win32", "x64")).toBe(check);
    expect(() => assertLocalTerminalHostCheck(check, binary, "win32", "arm64")).toThrow();
    expect(normalizeLocalTerminalHostHello(hello, "win32", "x64").os).toBe("linux");
  });

  it("runs only the detached native launcher and waits for its generation pipe", async () => {
    const input = {
      binaryPath: binary,
      generation,
      environment: { SECRET: "not forwarded" },
      pollMs: 1,
    };
    const ready = vi.fn(async (_path: string) => true).mockResolvedValueOnce(false);
    const result = await launchWindowsTerminalHost(
      input,
      async (file, args, options) => {
        expect(file).toBe(binary);
        expect(args).toEqual(["--launch-desktop-host"]);
        expect(options.windowsHide).toBe(true);
        expect(options.env.BIGBUD_AGENT_STATE_DIR).toBe(generation.statePath);
        expect(options.env.SECRET).toBeUndefined();
        return { stdout: "4242\r\n" };
      },
      ready,
    );
    expect(result.pid).toBe(4242);
    expect(ready.mock.calls).toEqual([[generation.socketPath], [generation.socketPath]]);
    for (const stdout of ["", "1\n", "0\n", "2 3\n", "123\n456\n", "4294967296\n"]) {
      await expect(
        launchWindowsTerminalHost(input, async () => ({ stdout }), ready),
      ).rejects.toThrow("PID");
    }
    await expect(
      launchWindowsTerminalHost(
        { ...input, socketWaitMs: 1 },
        async () => ({ stdout: "4242\n" }),
        async () => false,
      ),
    ).rejects.toThrow("pipe");
  });

  it("reconstructs the real proxy endpoint from a virtual durable binding, never a stored path", async () => {
    const binding = localTerminalHostBinding(generation, hello, binary);
    expect(validateRemoteAgentRuntime(binding.runtime)).toEqual(binding.runtime);
    expect(binding.runtime.statePath).toMatch(/^\/win\/[a-f0-9]{64}$/);
    const calls: RemoteAgentLocalProcessInput[] = [];
    const factory = makeLocalTerminalHostTransportFactory({
      stateDir,
      platform: "win32",
      architecture: "x64",
      resolveBinding: async () => binding,
      proxyBinary: async () => binary,
      assertSocket: async (path) => {
        expect(path).toBe(generation.socketPath);
      },
      connect: (input) => {
        calls.push(input);
        return {} as RemoteAgentConnection;
      },
    });
    await factory.create(LOCAL_TERMINAL_HOST_TARGET_ID, binding);
    expect(calls).toMatchObject([
      { binaryPath: binary, mode: "proxy", env: { BIGBUD_AGENT_STATE_DIR: generation.statePath } },
    ]);
    await expect(
      factory.create(LOCAL_TERMINAL_HOST_TARGET_ID, {
        ...binding,
        runtime: { ...binding.runtime, statePath: "/another" },
      }),
    ).rejects.toThrow("differs");
    expect(calls).toHaveLength(1);
  });

  it("accepts only the manager's exact PowerShell integration tuple under the server state root", () => {
    vi.stubEnv("ProgramFiles", String.raw`C:\Program Files`);
    const shell = String.raw`C:\Program Files\PowerShell\7\pwsh.exe`;
    const server = resolve("user's state");
    const dir = join(server, "shell-integration", "abcd01234567");
    const file = join(dir, POWERSHELL_INTEGRATION_FILE);
    const profileId = shellProfileId(LOCAL_SHELL_HOST, shell, [], "win32");
    const plan = (path: string, args = powershellIntegrationArgs(shell, [], path)!) =>
      planLocalTerminalHostLaunch(
        {
          shell,
          args: [...args],
          cwd: stateDir,
          shellProfile: {
            host: LOCAL_SHELL_HOST,
            selection: { kind: "profile", profileId },
            profileId,
            kind: "pwsh",
            integration: { status: "unknown" },
          },
          env: { BIGBUD_SHELL_INTEGRATION_DIR: dir, BIGBUD_POWERSHELL_INTEGRATION: path },
        },
        { stateDir: server, platform: "win32" },
      );
    expect(plan(file)).toMatchObject({
      kind: "host",
      spec: { shellLaunch: { args: powershellIntegrationArgs(shell, [], file) } },
    });
    expect(plan(join(server, "elsewhere.ps1")).kind).toBe("in-process");
    expect(plan(file, ["-NoExit", "-Command", "dir"]).kind).toBe("in-process");
    expect(plan(file, [...powershellIntegrationArgs(shell, [], file)!, "extra"]).kind).toBe(
      "in-process",
    );
  });

  it("keeps the host environment minimal and accepts only trusted shells with empty argv", () => {
    const SystemRoot = String.raw`C:\Windows`;
    const ProgramFiles = String.raw`C:\Program Files`;
    vi.stubEnv("SystemRoot", SystemRoot);
    vi.stubEnv("ProgramFiles", ProgramFiles);
    const identity = {
      SystemDrive: "C:",
      WINDIR: SystemRoot,
      ComSpec: `${SystemRoot}\\System32\\cmd.exe`,
      USERNAME: "user",
      USERDOMAIN: "domain",
      HOMEDRIVE: "C:",
      HOMEPATH: "\\Users\\user",
      USER: "user",
      LOGNAME: "user",
      USERPROFILE: stateDir,
    };
    const env = localTerminalHostEnvironment(
      { ...identity, SystemRoot, ProgramFiles, PATH: "untrusted", SECRET: "x" },
      generation.statePath,
      "win32",
    );
    expect(env).toMatchObject({
      ...identity,
      SystemRoot,
      ProgramFiles,
      PATH: `${SystemRoot}\\System32`,
      BIGBUD_AGENT_STATE_DIR: generation.statePath,
    });
    expect(env.SECRET).toBeUndefined();
    const plan = (shell: string, args: string[] = []) =>
      planLocalTerminalHostLaunch(
        { shell, args, cwd: stateDir, env: {} },
        { stateDir, platform: "win32" },
      );
    const cmd = `${SystemRoot}\\System32\\cmd.exe`;
    for (const shell of [
      cmd,
      `${SystemRoot}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
      `${ProgramFiles}\\PowerShell\\7\\pwsh.exe`,
    ])
      expect(plan(shell)).toMatchObject({
        kind: "host",
        spec: { shellLaunch: { platform: "win32", executable: shell, args: [] } },
      });
    expect(plan(cmd, ["/c", "dir"]).kind).toBe("in-process");
    expect(plan(`${stateDir}\\cmd.exe`).kind).toBe("in-process");
  });
});

it("round trips a durable Windows shell and rejects a different execution target", () => {
  const SystemRoot = String.raw`C:\Windows`;
  vi.stubEnv("SystemRoot", SystemRoot);
  const plan = planLocalTerminalHostLaunch(
    { shell: SystemRoot + String.raw`\System32\cmd.exe`, cwd: stateDir, env: {} },
    { stateDir, platform: "win32" },
  );
  if (plan.kind !== "host") throw new Error(plan.reason);
  const { shellLaunch } = plan.spec;
  const create = (target: string) =>
    JSON.stringify({
      ...profileOwner(),
      target,
      terminalCwd: stateDir,
      shellLaunch,
      digest: Buffer.from(
        remoteAgentPtyRequestDigest({ target, cwd: stateDir, shellLaunch }),
      ).toString("hex"),
    });
  expect(parseRemoteAgentOwner(create(LOCAL_TERMINAL_HOST_TARGET_ID)).shellLaunch).toEqual(
    shellLaunch,
  );
  expect(() => parseRemoteAgentOwner(create("ssh:host=fixture&transport=agent"))).toThrow();
});
