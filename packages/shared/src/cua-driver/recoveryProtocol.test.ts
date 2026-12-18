import { describe, expect, it, vi } from "vitest";

import {
  CUA_RECOVERY_MAX_LINE_BYTES,
  createCuaRecoveryLineReader,
  encodeCuaRecoveryRecord,
  isCuaRecoveryEndpointAllowed,
  parseCuaRecoveryRecord,
} from "./recoveryProtocol.ts";

const LAUNCH = "0123456789abcdef0123456789abcdef";
const LAUNCH_ENDPOINT = "/tmp/bigbud-501/cua-0123456789ab-AbC123/cua.sock";
const ready = {
  v: 1,
  type: "ready",
  launch: LAUNCH,
  incarnation: 2,
  endpoint: "/tmp/bigbud-501/cua-0123456789ab-Zz9999/cua.sock",
  generation: "7",
  profile: "0.76.3",
} as const;

describe("cua recovery records", () => {
  it("round-trips each record type", () => {
    for (const record of [
      { v: 1, type: "retired", launch: LAUNCH, incarnation: 1 },
      { v: 1, type: "activate", launch: LAUNCH, incarnation: 3 },
      { v: 1, type: "ack", launch: LAUNCH, incarnation: 3 },
      ready,
    ] as const) {
      const line = encodeCuaRecoveryRecord(record);
      expect(line.endsWith("\n")).toBe(true);
      expect(parseCuaRecoveryRecord(line.trimEnd())).toEqual(record);
    }
  });

  it.each([
    ["not json", "{"],
    ["an array", "[]"],
    ["an unknown version", JSON.stringify({ ...ready, v: 2 })],
    ["an unknown type", JSON.stringify({ v: 1, type: "hello", launch: LAUNCH, incarnation: 1 })],
    ["an extra field", JSON.stringify({ ...ready, binary: "/evil" })],
    ["a missing field", JSON.stringify({ v: 1, type: "ready", launch: LAUNCH, incarnation: 1 })],
    ["a short launch id", JSON.stringify({ ...ready, launch: "abc" })],
    ["a zero incarnation", JSON.stringify({ ...ready, incarnation: 0 })],
    ["a fractional incarnation", JSON.stringify({ ...ready, incarnation: 1.5 })],
    ["a non-numeric generation", JSON.stringify({ ...ready, generation: "x" })],
    ["a non-version profile", JSON.stringify({ ...ready, profile: "latest" })],
    ["a control character endpoint", JSON.stringify({ ...ready, endpoint: "/tmp/a\nb" })],
    ["an empty endpoint", JSON.stringify({ ...ready, endpoint: "" })],
  ])("rejects %s", (_label, line) => {
    expect(parseCuaRecoveryRecord(line)).toBeNull();
  });

  it("refuses to encode an oversized record", () => {
    expect(() => encodeCuaRecoveryRecord({ ...ready, endpoint: `/${"a".repeat(600)}` })).toThrow(
      "invalid or too large",
    );
  });
});

describe("createCuaRecoveryLineReader", () => {
  it("delivers split records in order", () => {
    const onRecord = vi.fn();
    const onFailure = vi.fn();
    const read = createCuaRecoveryLineReader(onRecord, onFailure);
    const line = encodeCuaRecoveryRecord({ v: 1, type: "ack", launch: LAUNCH, incarnation: 1 });
    read(line.slice(0, 10));
    read(Buffer.from(line.slice(10) + line.replace('"incarnation":1', '"incarnation":2')));
    expect(onRecord.mock.calls.map(([record]) => record.incarnation)).toEqual([1, 2]);
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("fails closed once on a malformed line and ignores everything after it", () => {
    const onRecord = vi.fn();
    const onFailure = vi.fn();
    const read = createCuaRecoveryLineReader(onRecord, onFailure);
    read(
      `garbage\n${encodeCuaRecoveryRecord({ v: 1, type: "ack", launch: LAUNCH, incarnation: 1 })}`,
    );
    read("more garbage\n");
    expect(onRecord).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it("fails closed on an oversized unterminated line", () => {
    const onFailure = vi.fn();
    const read = createCuaRecoveryLineReader(vi.fn(), onFailure);
    read("x".repeat(CUA_RECOVERY_MAX_LINE_BYTES + 1));
    expect(onFailure).toHaveBeenCalledTimes(1);
  });
});

describe("isCuaRecoveryEndpointAllowed", () => {
  it("accepts a fresh run directory in the same root and scope", () => {
    expect(isCuaRecoveryEndpointAllowed(ready.endpoint, LAUNCH_ENDPOINT, "darwin")).toBe(true);
  });

  it.each([
    ["the launch endpoint itself", LAUNCH_ENDPOINT],
    ["another scope", "/tmp/bigbud-501/cua-ffffffffffff-Zz9999/cua.sock"],
    ["another root", "/tmp/bigbud-502/cua-0123456789ab-Zz9999/cua.sock"],
    ["another socket name", "/tmp/bigbud-501/cua-0123456789ab-Zz9999/other.sock"],
    ["a relative path", "bigbud-501/cua-0123456789ab-Zz9999/cua.sock"],
    ["a traversal", "/tmp/bigbud-501/../cua-0123456789ab-Zz9999/cua.sock"],
    ["a malformed suffix", "/tmp/bigbud-501/cua-0123456789ab-Zz99/cua.sock"],
  ])("rejects %s", (_label, candidate) => {
    expect(isCuaRecoveryEndpointAllowed(candidate, LAUNCH_ENDPOINT, "darwin")).toBe(false);
  });

  it("accepts only bigbud Cua named pipes on Windows", () => {
    const launch = "\\\\.\\pipe\\bigbud-cua-00000000-0000-4000-8000-000000000000";
    const next = "\\\\.\\pipe\\bigbud-cua-11111111-1111-4111-8111-111111111111";
    expect(isCuaRecoveryEndpointAllowed(next, launch, "win32")).toBe(true);
    expect(isCuaRecoveryEndpointAllowed("\\\\.\\pipe\\other", launch, "win32")).toBe(false);
  });
});
