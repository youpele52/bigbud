import type { ReadbackCommand } from "@bigbud/contracts/voice";

export type ReadbackUpdate = Extract<ReadbackCommand, { type: "readback" }>;

export function readbackTurnKey(input: { threadId: string; sessionEpoch: number; turnId: string }) {
  return JSON.stringify([input.threadId, input.sessionEpoch, input.turnId]);
}

export function checkReadbackIdentity(input: {
  job: string;
  threadId: string;
  turnId: string;
  sessionEpoch: number;
}) {
  if (
    !Number.isSafeInteger(input.sessionEpoch) ||
    input.sessionEpoch < 0 ||
    ![input.job, input.threadId, input.turnId].every(
      (value) => typeof value === "string" && value.length > 0 && value.length <= 256,
    )
  )
    throw new Error("Invalid readback request.");
}

export function checkReadbackUpdate(input: ReadbackUpdate) {
  checkReadbackIdentity(input);
  if (
    !Number.isSafeInteger(input.revision) ||
    input.revision < 1 ||
    typeof input.final !== "boolean" ||
    typeof input.text !== "string" ||
    Buffer.byteLength(input.text) > 65536 ||
    (input.mode !== undefined && input.mode !== "full" && input.mode !== "summary") ||
    (input.replay !== undefined && (typeof input.replay !== "boolean" || !input.final))
  )
    throw new Error("Invalid readback request.");
}
