import { spawnSync } from "node:child_process";
import { userInfo } from "node:os";
import { describe, expect, it } from "vitest";
import { REMOTE_SHELL_PROBE_SCRIPT } from "./ShellProfiles.remote.protocol";

/** Runs the real probe script under this host's POSIX shell with a cleared environment. */
function probe(...args: string[]) {
  return spawnSync(
    "/usr/bin/env",
    [
      "-i",
      "PATH=/usr/bin:/bin",
      "LC_ALL=C",
      "/bin/sh",
      "-c",
      REMOTE_SHELL_PROBE_SCRIPT,
      "sh",
      ...args,
    ],
    { encoding: "utf8" },
  );
}

describe.skipIf(process.platform === "win32")("remote shell probe script modes", () => {
  it("lists shells for an SSH config alias without comparing an account", () => {
    const run = probe("ssh-config");
    expect(run.status).toBe(0);
    expect(run.stdout.startsWith("bigbud-shell-inventory-v1\0")).toBe(true);
    expect(run.stdout.endsWith("end-shell-inventory\0")).toBe(true);
  });

  it("still verifies an explicit account and refuses extra alias operands", () => {
    expect(probe("ssh", userInfo().username).status).toBe(0);
    expect(probe("ssh", `${userInfo().username}-not-this-account`).status).toBe(79);
    expect(probe("ssh-config", userInfo().username).status).toBe(79);
    expect(probe("ssh").status).toBe(79);
  });
});
