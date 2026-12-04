import { describe, expect, it } from "vitest";

import {
  resolveSshHostDisplayName,
  type SshHostDisplayNameProject,
} from "./SshHostDisplayName.logic";

const DIRECT = "ssh:host=46.225.127.53&user=root&auth=ssh-key&transport=direct-ssh";
const AGENT = "ssh:host=46.225.127.53&user=root&auth=password&transport=agent";
const OTHER_PORT = "ssh:host=46.225.127.53&user=root&port=2222&auth=ssh-key&transport=agent";

const workspace = (
  name: string,
  target: string,
  overrides: Partial<SshHostDisplayNameProject> = {},
): SshHostDisplayNameProject => ({
  name,
  cwd: "/srv/app",
  workspaceExecutionTargetId: target,
  executionTargetId: "local",
  ...overrides,
});

describe("resolveSshHostDisplayName", () => {
  it("uses the Display name of the host's workspace, across transports and auth", () => {
    expect(resolveSshHostDisplayName(AGENT, [workspace("dev 1", DIRECT)])).toBe("dev 1");
  });

  it("ignores the title bigbud generates when Display name is blank", () => {
    expect(
      resolveSshHostDisplayName(DIRECT, [workspace("app (root@46.225.127.53)", DIRECT)]),
    ).toBeNull();
    expect(
      resolveSshHostDisplayName(OTHER_PORT, [
        workspace("app (root@46.225.127.53:2222)", OTHER_PORT),
      ]),
    ).toBeNull();
  });

  it("keeps one shared name and drops conflicting ones", () => {
    expect(
      resolveSshHostDisplayName(DIRECT, [workspace("dev 1", DIRECT), workspace("dev 1", AGENT)]),
    ).toBe("dev 1");
    expect(
      resolveSshHostDisplayName(DIRECT, [workspace("dev 1", DIRECT), workspace("api", AGENT)]),
    ).toBeNull();
    expect(
      resolveSshHostDisplayName(DIRECT, [
        workspace("dev 1", DIRECT),
        workspace("app (root@46.225.127.53)", AGENT),
      ]),
    ).toBe("dev 1");
  });

  it("matches only the same user, host and port, and skips deleting workspaces", () => {
    expect(resolveSshHostDisplayName(OTHER_PORT, [workspace("dev 1", DIRECT)])).toBeNull();
    expect(
      resolveSshHostDisplayName(DIRECT, [workspace("dev 1", DIRECT, { deletingAt: "now" })]),
    ).toBeNull();
    expect(resolveSshHostDisplayName("local", [workspace("dev 1", DIRECT)])).toBeNull();
  });
});
