import { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

export const LAUNCH_ID = "a".repeat(32);
export const LAUNCH_ENDPOINT = "/tmp/bigbud-501/cua-0123456789ab-AbC123/cua.sock";
export const nextEndpoint = (incarnation: number) =>
  `/tmp/bigbud-501/cua-0123456789ab-Next${String(incarnation).padStart(2, "0")}/cua.sock`;
/** Captured 0.76.3 darwin-arm64 `tools/list`, so the strict candidate handshake passes. */
export const TOOLS_FIXTURE = fileURLToPath(
  new URL(
    "../../../../../scripts/fixtures/cua-driver/0.76.3/darwin-arm64/tools-list.json",
    import.meta.url,
  ),
);

/** Backend env of a desktop launch with a verified 0.76.3 daemon. */
export const CANDIDATE_ENV = {
  BIGBUD_CUA_ENDPOINT: LAUNCH_ENDPOINT,
  BIGBUD_CUA_HOST_BUNDLE_ID: "ai.bigbud.test",
  BIGBUD_CUA_RELEASE_PROFILE: "0.76.3",
  BIGBUD_CUA_RUNTIME_GENERATION: "1",
} as const;

type RecoveryRecord = Record<string, unknown>;

/** Electron's end of the recovery pipe, driven by the test. */
export function makeFakeDesktop() {
  const received: RecoveryRecord[] = [];
  const listeners = new Set<(record: RecoveryRecord) => void>();
  const stream = new Duplex({
    read() {},
    write(chunk, _encoding, callback) {
      for (const line of String(chunk).split("\n").filter(Boolean)) {
        const record = JSON.parse(line) as RecoveryRecord;
        received.push(record);
        for (const listener of listeners) listener(record);
      }
      callback();
    },
  });
  const send = (record: RecoveryRecord) => stream.push(`${JSON.stringify(record)}\n`);
  const base = (type: string, incarnation: number) => ({
    v: 1,
    type,
    launch: LAUNCH_ID,
    incarnation,
  });
  const retired = (incarnation: number) => send(base("retired", incarnation));
  const ready = (
    incarnation: number,
    endpoint = nextEndpoint(incarnation),
    generation = String(incarnation + 1),
  ) => send({ ...base("ready", incarnation), endpoint, generation, profile: "0.76.3" });
  const activate = (incarnation: number) => send(base("activate", incarnation));
  const onAck = (incarnation: number, run: () => void) => {
    const listener = (record: RecoveryRecord) => {
      if (record.type !== "ack" || record.incarnation !== incarnation) return;
      listeners.delete(listener);
      run();
    };
    listeners.add(listener);
  };
  let incarnation = 0;
  return {
    stream,
    send,
    retired,
    ready,
    activate,
    onAck,
    acks: () => received.filter((record) => record.type === "ack"),
    /** Plays Electron after a daemon loss: retired, ready, then activate once acknowledged. */
    replaceDaemon: (options: { readonly endpoint?: string; readonly activate?: boolean } = {}) => {
      incarnation += 1;
      const current = incarnation;
      retired(current);
      ready(current, options.endpoint ?? nextEndpoint(current));
      if (options.activate !== false) onAck(current, () => activate(current));
      return current;
    },
  };
}
