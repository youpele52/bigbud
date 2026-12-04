import { describe, expect, it } from "vitest";

import type { RemoteBackendDetails } from "@bigbud/contracts/server/remoteBackendManagement.ts";
import type { RemoteBackendRelayProfile } from "@bigbud/contracts/server/remoteBackendRelay.ts";

import {
  findRemoteBackendDetails,
  findRemoteBackendProfile,
  isFinalSetupError,
  remoteBackendInstallFailureNotice,
  remoteBackendProfileLabel,
  resolveRemoteBackendAvailability,
} from "./RemoteBackendInstall.logic";

const profile = (profileId: string, label: string) =>
  ({ profileId, label }) as unknown as RemoteBackendRelayProfile;

describe("remote backend availability", () => {
  it("says Windows first, then bound window, then needs desktop", () => {
    const base = { platform: "MacIntel", isBoundWindow: false, canOpenWindow: true };
    expect(resolveRemoteBackendAvailability(base)).toBe("available");
    expect(resolveRemoteBackendAvailability({ ...base, platform: "Win32" })).toBe("windows");
    expect(
      resolveRemoteBackendAvailability({ ...base, platform: "Win32", isBoundWindow: true }),
    ).toBe("windows");
    expect(resolveRemoteBackendAvailability({ ...base, isBoundWindow: true })).toBe("bound-window");
    expect(resolveRemoteBackendAvailability({ ...base, canOpenWindow: false })).toBe("not-desktop");
  });
});

describe("remote backend profile matching", () => {
  it("uses the user@host label the local backend gives a profile", () => {
    const agent = "ssh:host=vps.example&user=deploy&transport=agent";
    const direct = "ssh:host=vps.example&user=deploy&auth=ssh-key&transport=direct-ssh";
    expect(remoteBackendProfileLabel(agent)).toBe("deploy@vps.example");
    expect(remoteBackendProfileLabel("ssh:host=dev-1&transport=agent")).toBe("dev-1");
    expect(remoteBackendProfileLabel("local")).toBeNull();
    const profiles = [profile("rb-1", "deploy@vps.example")];
    expect(findRemoteBackendProfile(profiles, null, direct)?.profileId).toBe("rb-1");
    expect(findRemoteBackendProfile(profiles, null, "ssh:host=other&transport=agent")).toBeNull();
  });

  it("matches by host identity including the port when details are known", () => {
    const detail = (profileId: string, host: RemoteBackendDetails["host"]) =>
      ({ profileId, host }) as unknown as RemoteBackendDetails;
    // Same user@host label, different ports: the label alone could not tell them apart.
    const profiles = [profile("rb-22", "me@box"), profile("rb-2222", "me@box")];
    const details = [
      detail("rb-22", { host: "box", user: "me" }),
      detail("rb-2222", { host: "box", user: "me", port: "2222" }),
    ];
    const on = (target: string) => findRemoteBackendProfile(profiles, details, target)?.profileId;
    expect(on("ssh:host=box&user=me&port=2222&transport=agent")).toBe("rb-2222");
    expect(on("ssh:host=box&user=me&transport=direct-ssh")).toBe("rb-22");
    expect(on("ssh:host=box&user=me&port=22&transport=agent")).toBe("rb-22");
    expect(on("ssh:host=box&user=other&transport=agent")).toBeUndefined();
    expect(on("ssh:host=box&user=me&port=2200&transport=agent")).toBeUndefined();
    expect(findRemoteBackendDetails(details, "ssh:box-alias")).toBeNull();
  });
});

describe("remote backend install errors", () => {
  it("keeps the request id only when the deployment may still be running", () => {
    expect(isFinalSetupError({ code: "setup-failed" })).toBe(true);
    expect(isFinalSetupError({ code: "approval-required" })).toBe(true);
    expect(isFinalSetupError({ code: "busy" })).toBe(false);
    expect(isFinalSetupError({ code: "unavailable" })).toBe(false);
    expect(isFinalSetupError(new Error("socket closed"))).toBe(false);
  });

  it("shows the server's message, or a fallback", () => {
    expect(remoteBackendInstallFailureNotice("vps", { message: "Install the agent." })).toEqual({
      hostLabel: "vps",
      tone: "error",
      message: "Install the agent.",
    });
    expect(remoteBackendInstallFailureNotice("vps", null).message).toBe(
      "The remote backend could not be installed. Try again.",
    );
  });
});
