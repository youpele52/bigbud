import { describe, expect, it } from "vitest";

import { privateProfile } from "./WorkspaceNativeSandbox.darwin.ts";
import {
  pinPrivateExecutable,
  privateDirs,
  privateLaunch,
  privateLaunchSync,
} from "./WorkspaceNativeSandbox.launch.ts";

const request = {
  provider: "codex" as const,
  binary: "/opt/codex/codex",
  state: "/private/tmp/codex-isolated-x/state",
  args: ["app-server", "--stdio"],
  env: { HOME: "/private/tmp/codex-isolated-x/state", LC_ALL: "C" },
  port: "4321",
};

describe("the macOS launch", () => {
  it("is the same sandbox-exec invocation the providers spawned before the contract", () => {
    const launch = privateLaunchSync(request, "darwin");
    expect(launch).toMatchObject({
      command: "/usr/bin/sandbox-exec",
      args: [
        "-D",
        "BIN=/opt/codex/codex",
        "-D",
        "STATE=/private/tmp/codex-isolated-x/state",
        "-p",
        privateProfile("4321"),
        "/opt/codex/codex",
        "app-server",
        "--stdio",
      ],
      env: request.env,
      cwd: request.state,
    });
  });

  it("maps the program's own pages only when asked, and offline without a port", () => {
    const launch = privateLaunchSync(
      { ...request, args: ["--version"], port: undefined, executableMap: true },
      "darwin",
    );
    expect(launch.args.slice(4)).toEqual([
      "-p",
      privateProfile(undefined, true),
      "/opt/codex/codex",
      "--version",
    ]);
  });

  it("matches the async contract", async () => {
    const { release, ...launch } = await privateLaunch(request, "darwin");
    const { release: syncRelease, ...sync } = privateLaunchSync(request, "darwin");
    expect(launch).toEqual(sync);
    await release();
    await syncRelease();
  });
});

describe("privateDirs", () => {
  it("keeps every folder at the host state on macOS", () => {
    expect(privateDirs("/tmp/s", "darwin")).toEqual({
      host: "/tmp/s",
      state: "/tmp/s",
      home: "/tmp/s",
      tmp: "/tmp/s",
    });
  });

  it("maps the host data folder to the launcher's fixed folders on Linux", () => {
    expect(privateDirs("/tmp/s", "linux")).toEqual({
      host: "/tmp/s/data",
      state: "/state",
      home: "/state/home",
      tmp: "/state/tmp",
    });
  });
});

describe("refusals", () => {
  it("has no synchronous launch where a payload must be staged", () => {
    expect(() => privateLaunchSync(request, "linux")).toThrow(/No private provider launcher/);
  });

  it("refuses Windows and other platforms", async () => {
    await expect(privateLaunch(request, "win32")).rejects.toThrow(/win32/);
    await expect(privateLaunch(request, "freebsd")).rejects.toThrow(/freebsd/);
    expect(pinPrivateExecutable("/bin/sh", "/tmp", "win32")).toBeUndefined();
  });

  it("refuses Linux until the launcher is installed and qualified", async () => {
    await expect(privateLaunch(request, "linux")).rejects.toThrow(/not qualified/);
  });
});
