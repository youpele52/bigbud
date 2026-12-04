import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { WireWriter } from "../remote-agent/remoteAgentProtocol.codec.wire.ts";
import { readLaneOutcome, writeLaneOperation } from "./sshOwnerClient.codec.lane.ts";
import { readSystemStatusOutcome } from "./sshOwnerClient.codec.systemStatus.ts";
import { SshOwnerClientOwnerError } from "./sshOwnerClient.codec.wire.ts";
import { linuxSystemStatusSample } from "./sshMonitor.sample.fixture.ts";

const frames = new Map(
  readFileSync(new URL("../../../../protocol/ssh-owner/v1.golden.frames", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => line.includes("=") && !line.startsWith("#"))
    .map((line) => line.split("=") as [string, string]),
);

const field = (tag: number, value: Uint8Array) => {
  const writer = new WireWriter();
  writer.fieldRepeatedMessage(tag, value);
  return writer.finish();
};

describe("W7 sample_system_status codec", () => {
  it("encodes exactly the golden operand-free request through the lane codec", () => {
    const writer = new WireWriter();
    writeLaneOperation(writer, new WireWriter(), { kind: "sampleSystemStatus" });
    const hex = Buffer.from(writer.finish()).toString("hex");
    expect(hex).toBe("a20b00");
    expect(frames.get("sample_system_status")?.endsWith(hex)).toBe(true);
  });

  it("decodes the golden typed reply", () => {
    const hex = frames.get("system_status_sample")!;
    const body = Buffer.from(hex.slice(hex.indexOf("aa06") + 8), "hex");
    expect(readLaneOutcome(101, body)).toEqual({
      kind: "systemStatusSample",
      value: {
        ...linuxSystemStatusSample(),
        filesystemsTruncated: true,
        processes: [{ ...linuxSystemStatusSample().processes[0], cpuPercent: 0.5 }],
      },
    });
  });

  it("accepts an empty non-Linux sample and a negative temperature", () => {
    expect(readSystemStatusOutcome(new Uint8Array()).value).toMatchObject({
      osName: "",
      cores: [],
      processes: [],
    });
    const cold = new WireWriter();
    cold.fieldRepeatedString(1, "zone");
    cold.bytes.push(16, ...varint(-5000n));
    expect(readSystemStatusOutcome(field(19, cold.finish())).value.temperatures).toEqual([
      { name: "zone", celsius: -5 },
    ]);
  });

  it("refuses an older owner's raw text, repeated scalars and malformed rows", () => {
    const refused = (bytes: Uint8Array) =>
      expect(() => readSystemStatusOutcome(bytes)).toThrow(SshOwnerClientOwnerError);
    refused(text("###OS###\nLinux\n###END###\n", 1));
    refused(Buffer.concat([text("Linux", 2), text("Linux", 2)]));
    refused(text("h".repeat(257), 3));
    refused(text("x", 99));
    refused(field(6, Buffer.from([8, 1, 16, 2])));
    refused(field(7, text("", 1)));
    refused(field(13, text("/dev/vda1", 1)));
    refused(field(15, text("e".repeat(65), 1)));
    refused(field(17, Buffer.concat([Buffer.from([8, 1]), text("init", 3)])));
    refused(field(17, Buffer.concat([Buffer.from([8, 1, 8, 2]), text("init", 3), text("S", 6)])));
    refused(field(17, Buffer.concat([uint(1, 0x1_0000_0000), text("init", 3), text("S", 6)])));
    refused(field(19, Buffer.concat([text("zone", 1), uint(2, 200_000)])));
    refused(field(19, uint(2, 1000)));
  });

  it("refuses lists past the owner's bounds", () => {
    const core = field(7, text("cpu0"));
    expect(readSystemStatusOutcome(repeat(core, 64)).value.cores).toHaveLength(64);
    expect(() => readSystemStatusOutcome(repeat(core, 65))).toThrow(SshOwnerClientOwnerError);
    const row = field(17, Buffer.concat([uint(1, 1), text("init", 3), text("S", 6)]));
    expect(readSystemStatusOutcome(repeat(row, 1000)).value.processes).toHaveLength(1000);
    expect(() => readSystemStatusOutcome(repeat(row, 1001))).toThrow(SshOwnerClientOwnerError);
  });
});

function text(value: string, tag = 1) {
  const writer = new WireWriter();
  writer.fieldRepeatedString(tag, value);
  return writer.finish();
}

function uint(tag: number, value: number) {
  const writer = new WireWriter();
  writer.fieldUint(tag, value);
  return writer.finish();
}

function repeat(bytes: Uint8Array, count: number) {
  return Buffer.concat(Array.from({ length: count }, () => bytes));
}

function varint(value: bigint) {
  const bytes: number[] = [];
  let remaining = BigInt.asUintN(64, value);
  while (remaining >= 128n) {
    bytes.push(Number(remaining & 0x7fn) | 0x80);
    remaining >>= 7n;
  }
  bytes.push(Number(remaining));
  return bytes;
}
