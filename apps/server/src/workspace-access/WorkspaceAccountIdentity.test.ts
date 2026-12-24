import { describe, expect, it } from "vitest";

import type { BackendInstanceShape } from "../startup/backendInstance.ts";
import {
  currentWorkspaceAccount,
  isWindowsSid,
  isWorkspaceAccountIdentity,
  parseWhoamiUserSid,
} from "./WorkspaceAccountIdentity.ts";
import { localWorkspaceDestinationOwner } from "./WorkspaceDestinationOwners.ts";
import { canAttestOwner } from "./WorkspaceRouteSupport.ts";

const SID = "S-1-5-21-1004336348-1177238915-682003330-1001";

describe("Windows SID parsing", () => {
  it("reads the single CSV row of whoami /user /fo csv /nh", () => {
    expect(parseWhoamiUserSid(`"desktop-a1\\youpe","${SID}"\r\n`)).toBe(SID);
    expect(parseWhoamiUserSid(`"nt authority\\system","S-1-5-18"\n`)).toBe("S-1-5-18");
    expect(parseWhoamiUserSid(`"wei""rd\\name","${SID}"`)).toBe(SID);
  });

  it("refuses headers, extra rows, malformed CSV and invalid SIDs", () => {
    for (const output of [
      "",
      `"User Name","SID"\r\n"desktop\\a","${SID}"\r\n`,
      `desktop\\a,${SID}`,
      `"desktop\\a","${SID}" & calc`,
      `"desktop\\a","S-1-5"`,
      `"desktop\\a","S-2-5-21-1"`,
      `"desktop\\a","S-1-5-21-12345678901"`,
      `"desktop\\a","S-1-5-${"1-".repeat(15)}1"`,
    ]) {
      expect(parseWhoamiUserSid(output)).toBeUndefined();
    }
    // The widest well-formed SID is exactly the Rust owner's 184-character bound.
    const widest = `S-1-${"9".repeat(15)}${"-4294967295".repeat(15)}`;
    expect(widest).toHaveLength(184);
    expect(isWindowsSid(widest)).toBe(true);
  });
});

describe("account identity per platform", () => {
  it("accepts uid only on POSIX owners and sid only on Windows owners", () => {
    expect(isWorkspaceAccountIdentity("linux", "uid:1002")).toBe(true);
    expect(isWorkspaceAccountIdentity("darwin", "uid:0")).toBe(true);
    expect(isWorkspaceAccountIdentity("win32", `sid:${SID}`)).toBe(true);
    expect(isWorkspaceAccountIdentity("linux", `sid:${SID}`)).toBe(false);
    expect(isWorkspaceAccountIdentity("win32", "uid:1002")).toBe(false);
    expect(isWorkspaceAccountIdentity("win32", `sid:${SID} `)).toBe(false);
    expect(isWorkspaceAccountIdentity("win32", "sid:")).toBe(false);
    expect(isWorkspaceAccountIdentity("linux", "uid:01")).toBe(false);
  });

  it("derives this backend's account for each platform and nothing elsewhere", () => {
    expect(currentWorkspaceAccount({ platform: "linux", geteuid: () => 501 })).toEqual({
      platform: "linux",
      accountIdentity: "uid:501",
    });
    expect(currentWorkspaceAccount({ platform: "darwin", geteuid: () => undefined })).toBeNull();
    expect(currentWorkspaceAccount({ platform: "win32", windowsSid: () => SID })).toEqual({
      platform: "win32",
      accountIdentity: `sid:${SID}`,
    });
    expect(currentWorkspaceAccount({ platform: "win32", windowsSid: () => undefined })).toBeNull();
    expect(currentWorkspaceAccount({ platform: "win32", windowsSid: () => "S-1-x" })).toBeNull();
    expect(currentWorkspaceAccount({ platform: "freebsd", geteuid: () => 1 })).toBeNull();
  });
});

describe("Windows local owner identity", () => {
  const instance: BackendInstanceShape = {
    machineId: `machine-v1:${"c".repeat(64)}`,
    stateDir: "C:\\Users\\a\\.bigbud\\userdata",
    nonce: "private-instance-token",
    assertHeld: async () => {},
    hostname: "desktop-a1",
    lockPath: "C:\\Users\\a\\.bigbud\\userdata\\backend.lock",
    startedAt: null,
    pid: 1,
    classifyOwner: () => "live",
  };

  it("carries the MachineGuid host identity and SID account, and stays unattestable", () => {
    const owner = localWorkspaceDestinationOwner(instance, {
      platform: "win32",
      accountIdentity: `sid:${SID}`,
    });
    expect(owner).toMatchObject({
      executionTargetId: "local",
      hostIdentity: instance.machineId,
      accountIdentity: `sid:${SID}`,
      platform: "win32",
    });
    expect(JSON.stringify(owner)).not.toContain(instance.nonce);
    expect(canAttestOwner("win32")).toBe(false);
  });

  it("has no owner without a machine id or account", () => {
    const account = { platform: "win32", accountIdentity: `sid:${SID}` } as const;
    expect(localWorkspaceDestinationOwner({ ...instance, machineId: null }, account)).toBeNull();
    expect(localWorkspaceDestinationOwner(instance, null)).toBeNull();
  });
});
