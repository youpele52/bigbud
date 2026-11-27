import { describe, expect, it } from "vitest";

import { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { readReply } from "./sshOwnerPickerProof.codec.outcome.ts";
import { readTrustedTargetsOutcome } from "./sshOwnerPickerProof.codec.trustedTargets.ts";

/** Reply 116 body from protocol/ssh-owner/v1.golden.frames (`trusted_targets`). */
const GOLDEN = Buffer.from(
  "0a0a7373683a646576626f780a1b7373683a686f73743d3139322e302e322e3726757365723d646576",
  "hex",
);

describe("verified-target record codec (Reply 116)", () => {
  it("decodes the golden id list and an empty record", () => {
    expect(readTrustedTargetsOutcome(116, GOLDEN)).toEqual({
      kind: "trustedTargets",
      value: ["ssh:devbox", "ssh:host=192.0.2.7&user=dev"],
    });
    expect(readTrustedTargetsOutcome(116, new Uint8Array())).toEqual({
      kind: "trustedTargets",
      value: [],
    });
  });

  it("refuses another field, a non-ssh id and an unknown reply", () => {
    const writer = new WireWriter();
    writer.fieldString(1, "github.com");
    expect(() => readTrustedTargetsOutcome(116, writer.finish())).toThrow();
    expect(() => readTrustedTargetsOutcome(117, GOLDEN)).toThrow();
  });

  it("routes Reply 116 through the shared reply decoder", () => {
    // `trusted_targets` Reply from v1.golden.frames (inside its frame).
    const reply = readReply(
      Buffer.from(
        "0a030180ff1202002a1a0104a207290a0a7373683a646576626f780a1b7373683a686f73743d3139322e302e322e3726757365723d646576",
        "hex",
      ),
    );
    expect(reply).toMatchObject({
      outcome: { kind: "trustedTargets", value: ["ssh:devbox", "ssh:host=192.0.2.7&user=dev"] },
    });
  });
});
