import type { ServerSshConfigHost } from "@bigbud/contracts/server/server.sshConfig";
import { describe, expect, it } from "vitest";

import {
  abbreviateHomePath,
  describeSshTarget,
  formatSshTargetLabel,
  formatSshTargetPhrase,
  formatSshDestination,
  formatSshJumpLeg,
  formatSshJumpRoute,
  formatSshTargetName,
  parseKnownHostName,
  replaceSshTargetIds,
} from "./SshTargetLine.logic";

const configHost = (overrides: Partial<ServerSshConfigHost> = {}) =>
  ({
    alias: "dev-1",
    sourcePath: "~/.ssh/config",
    line: 1,
    hostName: "159.195.252.150",
    user: "root",
    port: "22",
    route: "direct",
    ...overrides,
  }) as ServerSshConfigHost;

const nameDev1 = (id: string) => (id === "ssh:dev-1" ? "dev-1" : null);

describe("describeSshTarget", () => {
  it("describes a manual target without an alias", () => {
    const target = describeSshTarget("ssh:host=vm.example.test&user=ops&port=2222&auth=password");
    expect(target).toEqual({
      displayName: null,
      alias: null,
      user: "ops",
      host: "vm.example.test",
      port: "2222",
      jumps: [],
      jumpCount: 0,
    });
    expect(formatSshTargetName(target!)).toBe("ops@vm.example.test:2222");
  });

  it("resolves an SSH config alias to its login, host and route", () => {
    const hosts = [configHost({ route: "via 2 hops" })];
    const target = describeSshTarget("ssh:dev-1", hosts)!;
    expect(target).toMatchObject({ alias: "dev-1", user: "root", host: "159.195.252.150" });
    expect(formatSshTargetName(target)).toBe("dev-1");
    expect(formatSshDestination(target)).toBe("root@159.195.252.150");
    expect(formatSshJumpRoute(target)).toBe("via 2 jump hosts");
  });

  it("keeps the target's own login and port over the alias hints", () => {
    const target = describeSshTarget("ssh:host=dev-1&user=me&port=2200&auth=ssh-key", [
      configHost(),
    ])!;
    expect(formatSshDestination(target)).toBe("me@159.195.252.150:2200");
  });

  it("falls back to the alias itself when the listing does not know it", () => {
    const target = describeSshTarget("ssh:dev-1", [])!;
    expect(target.alias).toBeNull();
    expect(formatSshTargetName(target)).toBe("dev-1");
  });

  it("names the host by its Display name first, with the address in the label", () => {
    const target = describeSshTarget("ssh:dev-1", [configHost()], "dev 1")!;
    expect(formatSshTargetName(target)).toBe("dev 1");
    expect(formatSshTargetLabel(target)).toBe("dev 1 (root@159.195.252.150)");
    const plain = describeSshTarget("ssh:host=vm&user=ops&auth=password")!;
    expect(formatSshTargetLabel(plain)).toBe("ops@vm");
  });

  it("phrases a host as `<display name> (<host>)`, without the login or a repeat", () => {
    const named = describeSshTarget(
      "ssh:host=46.225.127.53&user=root&auth=password",
      [],
      "clawded",
    )!;
    expect(formatSshTargetPhrase(named)).toBe("clawded (46.225.127.53)");
    expect(formatSshTargetPhrase(describeSshTarget("ssh:dev-1", [configHost()])!)).toBe(
      "dev-1 (159.195.252.150)",
    );
    expect(formatSshTargetPhrase(describeSshTarget("ssh:host=vm&user=ops&auth=password")!)).toBe(
      "vm",
    );
    expect(
      formatSshTargetPhrase(describeSshTarget("ssh:host=vm&user=ops&auth=password", [], "vm")!),
    ).toBe("vm");
  });

  it("returns null for local or malformed targets", () => {
    expect(describeSshTarget("local")).toBeNull();
    expect(describeSshTarget("ssh:")).toBeNull();
    expect(describeSshTarget(null)).toBeNull();
  });
});

describe("formatters", () => {
  it("shows the port only when it is not 22 and brackets IPv6 hosts then", () => {
    expect(formatSshDestination({ user: "root", host: "h", port: "22" })).toBe("root@h");
    expect(formatSshDestination({ user: null, host: "h", port: null })).toBe("h");
    expect(formatSshDestination({ user: "a", host: "fe80::1", port: "2222" })).toBe(
      "a@[fe80::1]:2222",
    );
  });

  it("names jump hosts, a jump count, or a direct route", () => {
    expect(formatSshJumpRoute({ jumps: ["admin@edge"], jumpCount: 0 })).toBe("via admin@edge");
    expect(formatSshJumpRoute({ jumps: [], jumpCount: 1 })).toBe("via 1 jump host");
    expect(formatSshJumpRoute({ jumps: [], jumpCount: 0 })).toBeNull();
    expect(formatSshJumpLeg(1, 2, "admin@edge")).toBe("Jump host 1 of 2 · admin@edge");
  });

  it("reads known_hosts names", () => {
    expect(parseKnownHostName("[edge.example.test]:22")).toEqual({
      host: "edge.example.test",
      port: null,
    });
    expect(parseKnownHostName("[inner]:2222")).toEqual({ host: "inner", port: "2222" });
    expect(parseKnownHostName("box")).toEqual({ host: "box", port: null });
  });

  it("abbreviates the home folder to ~", () => {
    expect(abbreviateHomePath("/Users/me/.ssh/open_stack")).toBe("~/.ssh/open_stack");
    expect(abbreviateHomePath("/home/me/.ssh/id")).toBe("~/.ssh/id");
    expect(abbreviateHomePath("/root/.ssh/id")).toBe("~/.ssh/id");
    expect(abbreviateHomePath("C:\\Users\\me\\.ssh\\id")).toBe("~\\.ssh\\id");
    expect(abbreviateHomePath("~/.ssh/id")).toBe("~/.ssh/id");
    expect(abbreviateHomePath("/opt/keys/id")).toBe("/opt/keys/id");
  });

  it("replaces internal target ids, keeping sentence punctuation", () => {
    expect(replaceSshTargetIds("The SSH login for ssh:dev-1 was not accepted.", nameDev1)).toBe(
      "The SSH login for dev-1 was not accepted.",
    );
    expect(replaceSshTargetIds("Incorrect password for ssh:host=x&auth=password.", nameDev1)).toBe(
      "Incorrect password for this server.",
    );
    expect(replaceSshTargetIds("ssh: connect to host h port 22", nameDev1)).toBe(
      "ssh: connect to host h port 22",
    );
  });
});
