import { describe, expect, it } from "vitest";

import { createDefaultRemoteWorkspaceDraft } from "./Sidebar.remoteWorkspaces.logic";
import {
  findSelectedSshConfigHost,
  prefilledSshConfigDisplayName,
  remoteWorkspaceAdvancedForcedOpen,
  remoteWorkspaceAdvancedInitiallyOpen,
  sshConfigInheritedValues,
  sshConfigOverrideValue,
} from "./SidebarRemoteWorkspaceDialog.sshConfigInherited";

const caesar = {
  alias: "CAESAR",
  sourcePath: "~/.ssh/config",
  line: 4,
  hostName: "10.0.0.9",
  user: "y-michael",
  port: "2200",
  identityFiles: ["~/.ssh/id_caesar", "~/.ssh/id_backup"],
};

describe("prefilledSshConfigDisplayName", () => {
  it("prefills a blank name with the alias", () => {
    expect(
      prefilledSshConfigDisplayName({ displayName: "", lastPrefill: null, alias: "CAESAR" }),
    ).toBe("CAESAR");
  });

  it("follows the alias while the name is still the last prefill", () => {
    expect(
      prefilledSshConfigDisplayName({ displayName: "CAESAR", lastPrefill: "CAESAR", alias: "lab" }),
    ).toBe("lab");
  });

  it("keeps a typed or saved name", () => {
    expect(
      prefilledSshConfigDisplayName({ displayName: "My box", lastPrefill: "CAESAR", alias: "lab" }),
    ).toBeNull();
    expect(
      prefilledSshConfigDisplayName({ displayName: "Saved", lastPrefill: null, alias: "lab" }),
    ).toBeNull();
  });
});

describe("sshConfigInheritedValues", () => {
  it("reads User, Port and IdentityFile from the chosen host", () => {
    expect(sshConfigInheritedValues(caesar)).toEqual({
      username: "y-michael",
      port: "2200",
      identityFiles: ["~/.ssh/id_caesar", "~/.ssh/id_backup"],
    });
  });

  it("is empty when the host sets nothing or is unknown", () => {
    expect(
      sshConfigInheritedValues({ alias: "bare", sourcePath: "~/.ssh/config", line: 1 }),
    ).toEqual({ identityFiles: [] });
    expect(sshConfigInheritedValues(undefined)).toEqual({ identityFiles: [] });
  });

  it("finds the listed host for the draft alias only once hosts are ready", () => {
    const ready = {
      status: "ready" as const,
      result: { machineName: "mac", hosts: [caesar], sources: [] },
    };
    expect(findSelectedSshConfigHost(ready, " CAESAR ")).toBe(caesar);
    expect(findSelectedSshConfigHost(ready, "other")).toBeUndefined();
    expect(findSelectedSshConfigHost({ status: "loading" }, "CAESAR")).toBeUndefined();
  });
});

describe("sshConfigOverrideValue", () => {
  it("saves nothing when the typed value equals the config value", () => {
    expect(sshConfigOverrideValue("y-michael", "y-michael")).toBe("");
    expect(sshConfigOverrideValue("root", "y-michael")).toBe("root");
    expect(sshConfigOverrideValue("root", undefined)).toBe("root");
  });
});

describe("Advanced auto-expand", () => {
  const configDraft = createDefaultRemoteWorkspaceDraft("ssh-config");

  it("stays collapsed for a new or default workspace", () => {
    expect(remoteWorkspaceAdvancedInitiallyOpen({ draft: configDraft, isEditing: false })).toBe(
      false,
    );
    expect(remoteWorkspaceAdvancedInitiallyOpen({ draft: configDraft, isEditing: true })).toBe(
      false,
    );
  });

  it("opens when editing non-default runtimes or config overrides", () => {
    expect(
      remoteWorkspaceAdvancedInitiallyOpen({
        draft: { ...configDraft, providerRuntimeLocation: "remote" },
        isEditing: true,
      }),
    ).toBe(true);
    expect(
      remoteWorkspaceAdvancedInitiallyOpen({
        draft: { ...configDraft, port: "2222" },
        isEditing: true,
      }),
    ).toBe(true);
  });

  it("is held open by config overrides only in SSH config mode", () => {
    expect(remoteWorkspaceAdvancedForcedOpen({ ...configDraft, username: "root" })).toBe(true);
    expect(
      remoteWorkspaceAdvancedForcedOpen({
        ...createDefaultRemoteWorkspaceDraft("manual"),
        username: "root",
      }),
    ).toBe(false);
  });
});
