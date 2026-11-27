import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import {
  isCredentialOperation,
  readCredentialOutcome,
  writeCredential,
  type CredentialOperation,
} from "./sshOwnerPickerProof.codec.credential.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";

const frames = new Map(
  readFileSync(new URL("../../../../protocol/ssh-owner/v1.golden.frames", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => line.includes("=") && !line.startsWith("#"))
    .map((line) => line.split("=") as [string, string]),
);
const lease = new Uint8Array(32).fill(0xd2);
const encode = (operation: CredentialOperation) => {
  const writer = new WireWriter();
  writeCredential(writer, operation);
  return Buffer.from(writer.finish()).toString("hex");
};
/** Reply 113's body, after its two-byte field key (8a07) and one-byte length. */
const promptBody = () => {
  const hex = frames.get("keyboard_interactive_prompt")!;
  return new Uint8Array(Buffer.from(hex.slice(hex.indexOf("8a07") + 6), "hex"));
};

describe("U26 keyboard-interactive codec (v1.keyboard_interactive.proto)", () => {
  it("encodes exactly the golden request operands, with no answer field", () => {
    const cases: ReadonlyArray<readonly [string, CredentialOperation]> = [
      ["keyboard_interactive_begin", { kind: "keyboardInteractiveBegin", lease }],
      ["keyboard_interactive_answer", { kind: "keyboardInteractiveAnswer", lease, round: 2 }],
      ["keyboard_interactive_cancel", { kind: "keyboardInteractiveCancel", lease }],
    ];
    for (const [name, operation] of cases) {
      expect(isCredentialOperation(operation)).toBe(true);
      expect(frames.get(name)?.endsWith(encode(operation))).toBe(true);
    }
    for (const round of [0, 9, 1.5])
      expect(() => encode({ kind: "keyboardInteractiveAnswer", lease, round })).toThrow(
        PickerProofOwnerError,
      );
    expect(() => encode({ kind: "keyboardInteractiveBegin", lease: new Uint8Array(3) })).toThrow(
      PickerProofOwnerError,
    );
  });

  it("decodes the golden prompt reply and refuses unsafe prompts", () => {
    expect(readCredentialOutcome(113, promptBody())).toEqual({
      kind: "keyboardInteractivePrompt",
      value: {
        lease,
        round: 2,
        name: "",
        instruction: "",
        prompt: "(u@h) Verification code: ",
        echo: false,
        attemptsRemaining: 3,
        socketPath: "/tmp/bigbud-oc1-0123456789abcdef/s",
        answerDeadlineMs: 120_000,
      },
    });
    const prompt = (fields: (writer: WireWriter) => void) => {
      const writer = new WireWriter();
      writer.fieldBytes(1, lease);
      writer.fieldUint(2, 1);
      writer.fieldUint(7, 3);
      writer.fieldRepeatedString(8, "/tmp/bigbud-oc1-0123456789abcdef/s");
      writer.fieldUint(9, 120_000);
      fields(writer);
      return writer.finish();
    };
    expect(() =>
      readCredentialOutcome(
        113,
        prompt(() => undefined),
      ),
    ).toThrow();
    expect(() =>
      readCredentialOutcome(
        113,
        prompt((writer) => writer.fieldRepeatedString(5, "Code:\u001b[2J")),
      ),
    ).toThrow();
    expect(
      readCredentialOutcome(
        113,
        prompt((writer) => writer.fieldRepeatedString(5, "Code: ")),
      ).kind,
    ).toBe("keyboardInteractivePrompt");
  });
});
