import { decodeMessage, type WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { EMPTY, invalid, stringValue } from "./sshOwnerPickerProof.codec.wire.ts";

/**
 * Owner-private verified-target record (v1.trusted_targets.proto; Request 210, Reply 116).
 * Owner-wide and read-only, no operands: the ids the owner recorded on a verified trust.
 *
 * @module sshOwnerPickerProof.codec.trustedTargets
 */
export type ListTrustedTargetsOperation = { readonly kind: "listTrustedTargets" };

export const isListTrustedTargetsOperation = (operation: {
  readonly kind: string;
}): operation is ListTrustedTargetsOperation => operation.kind === "listTrustedTargets";

export function writeListTrustedTargets(writer: WireWriter): void {
  writer.fieldRepeatedMessage(210, EMPTY);
}

/** Reply 116; every other unrecognised reply field stays invalid. */
export function readTrustedTargetsOutcome(field: number, bytes: Uint8Array) {
  if (field !== 116) return invalid();
  const targetIds: string[] = [];
  decodeMessage(bytes, (number, wire, reader) => {
    if (number !== 1) return invalid();
    const id = stringValue(wire, reader);
    if (!id.startsWith("ssh:")) return invalid();
    targetIds.push(id);
  });
  return { kind: "trustedTargets", value: targetIds } as const;
}
