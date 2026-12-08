import type { SshHostTrustChallenge } from "@bigbud/contracts/server/server.sshHostTrust";
import { describe, expect, it } from "vitest";

import { trustTarget } from "./SshHostTrustDialog.logic";
import { describeSshTarget, formatSshDestination, formatSshJumpRoute } from "./SshTargetLine.logic";

const TARGET_ID = "ssh:host=1.2.3.4&user=deck&port=2222";
const challenge = (host: string, legs: Partial<SshHostTrustChallenge> = {}) =>
  ({
    challengeId: "rust-owner:abc",
    host,
    keyType: "ssh-ed25519",
    fingerprint: "SHA256:abc",
    ...legs,
  }) as SshHostTrustChallenge;

describe("trustTarget", () => {
  it("keeps a direct target readable when the challenge host is the execution target id", () => {
    for (const target of [describeSshTarget(TARGET_ID), null]) {
      const shown = trustTarget(target, challenge(TARGET_ID));
      expect(formatSshDestination(shown.target)).toBe("deck@1.2.3.4:2222");
      expect(shown.jumpLeg).toBeNull();
    }
    const alias = trustTarget(describeSshTarget("ssh:dev-1"), challenge("ssh:dev-1"));
    expect(formatSshDestination(alias.target)).toBe("dev-1");
    expect(JSON.stringify(alias)).not.toContain("ssh:");
  });

  it("names the known_hosts host and port the key was presented for", () => {
    const shown = trustTarget(describeSshTarget(TARGET_ID), challenge("[h]:2222"));
    expect(formatSshDestination(shown.target)).toBe("deck@h:2222");
    expect(shown.jumpLeg).toBeNull();
  });

  it("keeps the destination and adds the jump leg for a jump host's key", () => {
    const shown = trustTarget(
      describeSshTarget(TARGET_ID),
      challenge("[edge]:2222", { jumpLeg: 1, jumpLegs: 3 }),
    );
    expect(formatSshDestination(shown.target)).toBe("deck@1.2.3.4:2222");
    expect(formatSshJumpRoute(shown.target)).toBe("via 2 jump hosts");
    expect(shown.jumpLeg).toBe("Jump host 1 of 2 · edge:2222");
  });
});
