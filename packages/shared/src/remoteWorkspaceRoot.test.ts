import { describe, expect, it } from "vitest";

import {
  SSH_WORKSPACE_ROOT_NOT_NORMAL,
  isWithinRemoteWorkspaceRoot,
  normalizeSshWorkspaceRoot,
  relativeToRemoteWorkspaceRoot,
  sshWorkspaceRootRefusal,
} from "./remoteWorkspaceRoot.ts";

describe("SSH workspace root admission", () => {
  it("admits the remote root, leaving host-side refusals to the host", () => {
    for (const root of ["/", " / "]) expect(sshWorkspaceRootRefusal(root)).toBeNull();
  });

  it("refuses non-normalized absolute paths", () => {
    for (const root of ["//", "/home//me", "/home/./me", "/home/me/../other", "/.."])
      expect(sshWorkspaceRootRefusal(root)).toBe(SSH_WORKSPACE_ROOT_NOT_NORMAL);
  });

  it("admits project folders and home-relative paths", () => {
    for (const root of ["/home/me/app", "/srv/app", "~/projects/app", "~"])
      expect(sshWorkspaceRootRefusal(root)).toBeNull();
  });

  it("refuses a trailing slash as stored (an empty segment), and normalizes it away", () => {
    expect(sshWorkspaceRootRefusal("/srv/app/")).toBe(SSH_WORKSPACE_ROOT_NOT_NORMAL);
    expect(normalizeSshWorkspaceRoot(" /srv/app// ")).toBe("/srv/app");
    expect(sshWorkspaceRootRefusal(normalizeSshWorkspaceRoot("/srv/app/"))).toBeNull();
  });

  it("keeps the remote root as `/` when normalizing, so it stays admitted", () => {
    for (const root of ["/", "//", "///", " / "]) {
      expect(normalizeSshWorkspaceRoot(root)).toBe("/");
      expect(sshWorkspaceRootRefusal(normalizeSshWorkspaceRoot(root))).toBeNull();
    }
  });
});

describe("remote workspace containment", () => {
  it("puts every absolute path inside the remote root", () => {
    expect(relativeToRemoteWorkspaceRoot("/", "/")).toBe("");
    expect(relativeToRemoteWorkspaceRoot("/", "/etc/ssh")).toBe("etc/ssh");
    expect(isWithinRemoteWorkspaceRoot("/", "/home/me")).toBe(true);
    expect(isWithinRemoteWorkspaceRoot("/", "relative")).toBe(false);
  });

  it("contains paths below a folder by whole segments only", () => {
    expect(relativeToRemoteWorkspaceRoot("/srv/app", "/srv/app")).toBe("");
    expect(relativeToRemoteWorkspaceRoot("/srv/app", "/srv/app/src/a.ts")).toBe("src/a.ts");
    for (const outside of ["/srv/apple", "/srv", "/srv/app/", "/other"])
      expect(isWithinRemoteWorkspaceRoot("/srv/app", outside)).toBe(false);
  });
});
