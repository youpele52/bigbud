import { decodeMessage, type WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import {
  bytesValue,
  EMPTY,
  invalid,
  PROOF_TOKEN_BYTES,
  stringValue,
  uintValue,
} from "./sshOwnerClient.codec.wire.ts";

/** At most four hops plus the destination. */
const MAX_LEGS = 5;
const MAX_JUMP_HOST = 1024;

export type SshOwnerClientTrust = {
  readonly keyType: string;
  readonly fingerprint: string;
  /** 1-based route leg (the destination is last); absent for a direct target. */
  readonly jumpLeg?: number;
  /** U27: the route's legs (hops plus destination); absent for a direct target. */
  readonly jumpLegs?: number;
  /** U27: the inspected leg's known-hosts label. */
  readonly jumpHost?: string;
} & (
  | { readonly state: "verified" }
  | { readonly state: "approvalRequired"; readonly challenge: Uint8Array }
);

/** Reply `trust` (field 11). */
export const readTrust = (bytes: Uint8Array): SshOwnerClientTrust => {
  let state = 0,
    challenge = EMPTY,
    keyType = "",
    fingerprint = "",
    jumpHost = "";
  let jumpLeg: number | undefined;
  let jumpLegs: number | undefined;
  decodeMessage(bytes, (number, wire, reader) => {
    if (number === 1) state = uintValue(wire, reader);
    else if (number === 2) challenge = bytesValue(wire, reader);
    else if (number === 3) keyType = stringValue(wire, reader);
    else if (number === 4) fingerprint = stringValue(wire, reader);
    else if (number === 5) {
      if (jumpLeg !== undefined) return invalid();
      jumpLeg = uintValue(wire, reader);
      if (jumpLeg < 1 || jumpLeg > MAX_LEGS) return invalid();
    } else if (number === 6) {
      if (jumpLegs !== undefined) return invalid();
      jumpLegs = uintValue(wire, reader);
      if (jumpLegs < 2 || jumpLegs > MAX_LEGS) return invalid();
    } else if (number === 7) {
      jumpHost = stringValue(wire, reader);
      if (jumpHost.length > MAX_JUMP_HOST) return invalid();
    } else reader.skip(wire);
  });
  if (!keyType || !fingerprint) return invalid();
  // A route reply names its leg within the route and the leg's label.
  if (jumpLegs !== undefined && (jumpLeg === undefined || jumpLeg > jumpLegs || !jumpHost))
    return invalid();
  if (jumpLegs === undefined && jumpHost) return invalid();
  const key = {
    keyType,
    fingerprint,
    ...(jumpLeg === undefined ? {} : { jumpLeg }),
    ...(jumpLegs === undefined ? {} : { jumpLegs, jumpHost }),
  };
  if (state === 1 && challenge.length === 0) return { state: "verified", ...key };
  if (state === 2 && challenge.length === PROOF_TOKEN_BYTES)
    return { state: "approvalRequired", challenge, ...key };
  return invalid();
};

/** U27: `jumpLeg` (1-based, the destination last) selects or confirms one route leg. */
export type TrustOperation =
  | { readonly kind: "inspectTrust"; readonly jumpLeg?: number }
  | { readonly kind: "approveTrust"; readonly challenge: Uint8Array; readonly jumpLeg?: number };

/** Request `inspect_trust` (field 10) or `approve_trust` (field 11). */
export const writeTrustOperation = (
  writer: WireWriter,
  operands: WireWriter,
  operation: TrustOperation,
) => {
  if (operation.jumpLeg !== undefined && !(operation.jumpLeg >= 1 && operation.jumpLeg <= MAX_LEGS))
    throw new RangeError("jumpLeg must name one route leg");
  if (operation.kind === "approveTrust") {
    operands.fieldBytes(1, operation.challenge);
    operands.fieldUint(2, operation.jumpLeg ?? 0);
    writer.fieldRepeatedMessage(11, operands.finish());
  } else {
    operands.fieldUint(1, operation.jumpLeg ?? 0);
    writer.fieldRepeatedMessage(10, operands.finish());
  }
};
