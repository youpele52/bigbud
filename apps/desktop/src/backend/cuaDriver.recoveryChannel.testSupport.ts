import { Duplex } from "node:stream";

/** The backend side of the pipe: records the desktop wrote and a way to answer. */
export function makeRecoveryPipe(onRecord?: (record: Record<string, unknown>) => void) {
  const records: Array<Record<string, unknown>> = [];
  const stream = new Duplex({
    read() {},
    write(chunk, _encoding, callback) {
      for (const line of String(chunk).split("\n").filter(Boolean)) {
        const record = JSON.parse(line) as Record<string, unknown>;
        records.push(record);
        onRecord?.(record);
      }
      callback();
    },
  });
  return {
    stream,
    records,
    reply: (line: string) => stream.push(line),
    ack: (record: Record<string, unknown>, incarnation = record.incarnation) =>
      stream.push(`${JSON.stringify({ v: 1, type: "ack", launch: record.launch, incarnation })}\n`),
  };
}
