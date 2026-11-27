import { describe, expect, it } from "vitest";

import {
  SSH_WORKSPACE_ROOT_NOT_NORMAL,
  SSH_WORKSPACE_ROOT_REFUSAL,
  normalizeSshWorkspaceRoot,
  sshWorkspaceRootRefusal,
} from "./remoteWorkspaceRoot.ts";

describe("SSH workspace root admission", () => {
  it("refuses the remote root however it is written", () => {
    for (const root of ["/", " / ", "//", "///"])
      expect(sshWorkspaceRootRefusal(root)).toBe(SSH_WORKSPACE_ROOT_REFUSAL);
  });

  it("refuses non-normalized absolute paths", () => {
    for (const root of ["/home//me", "/home/./me", "/home/me/../other"])
      expect(sshWorkspaceRootRefusal(root)).toBe(SSH_WORKSPACE_ROOT_NOT_NORMAL);
  });

  it("admits project folders and home-relative paths", () => {
    for (const root of ["/home/me/app", "/srv/app", "~/projects/app", "~"])
      expect(sshWorkspaceRootRefusal(root)).toBeNull();
  });

  it("refuses a trailing slash as stored (an empty segment), and normalizes it away", () => {
    expect(sshWorkspaceRootRefusal("/srv/app/")).toBe(SSH_WORKSPACE_ROOT_NOT_NORMAL);
    expect(normalizeSshWorkspaceRoot(" /srv/app// ")).toBe("/srv/app");
    expect(normalizeSshWorkspaceRoot("///")).toBe("/");
    expect(sshWorkspaceRootRefusal(normalizeSshWorkspaceRoot("/srv/app/"))).toBeNull();
  });
});
