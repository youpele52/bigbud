import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  computeDesktopSupervisorBatchId,
  decodeDesktopSupervisorDelimitedFrame,
  encodeDesktopSupervisorDelimitedFrame,
} from "./desktopSupervisorProtocol.codec.ts";
import {
  DEFAULT_DESKTOP_SUPERVISOR_LIMITS,
  DESKTOP_SUPERVISOR_PROTOCOL_MINOR,
  DESKTOP_SUPERVISOR_REQUIRED_PROTOCOL_MINOR,
} from "./desktopSupervisorProtocol.ts";

const fixturePath = fileURLToPath(
  new URL("../../../../protocol/desktop-supervisor/fixtures/v1.frames", import.meta.url),
);
const fixtures = new Map(
  readFileSync(fixturePath, "utf8")
    .trim()
    .split("\n")
    .map((line) => line.split("=", 2) as [string, string]),
);
const hex = (name: string) => Buffer.from(fixtures.get(name)!, "hex");

describe("desktop supervisor cross-language fixtures", () => {
  it("matches the canonical hello and batch identity vectors", () => {
    expect(
      Buffer.from(
        encodeDesktopSupervisorDelimitedFrame({
          type: "clientHello",
          value: {
            protocolMajor: 1,
            protocolMinor: 3,
            clientInstanceId: "client-fixture",
            requestedLimits: DEFAULT_DESKTOP_SUPERVISOR_LIMITS,
          },
        }),
      ),
    ).toEqual(hex("hello"));
    const identity = {
      serverEpoch: "epoch-fixture",
      subscriptionGeneration: 7,
      consumerId: "consumer-fixture",
      consumerGeneration: 7,
      events: [
        {
          eventId: "event-fixture",
          sequence: 42,
          canonicalPayload: new TextEncoder().encode('{"fixture":true}'),
        },
      ],
    };
    expect(computeDesktopSupervisorBatchId(identity)).toBe(fixtures.get("batch_id"));
    expect(
      Buffer.from(
        encodeDesktopSupervisorDelimitedFrame({
          type: "eventBatch",
          value: { ...identity, batchId: fixtures.get("batch_id")! },
        }),
      ),
    ).toEqual(hex("batch"));
  });

  it.each([
    ["hello", "clientHello"],
    ["attach", "attachConsumer"],
    ["batch", "eventBatch"],
    ["ack", "applicationAck"],
    ["ack_accepted", "applicationAckAccepted"],
    ["recovery", "recoveryRequired"],
    ["error", "protocolError"],
    ["install_baseline", "installBaseline"],
    ["baseline_installed", "baselineInstalled"],
  ])("decodes the %s fixture", (name, type) => {
    expect(decodeDesktopSupervisorDelimitedFrame(hex(name)).type).toBe(type);
  });

  it("preserves the complete installed-baseline identity", () => {
    const frame = {
      type: "baselineInstalled",
      value: {
        recoveryId: "recovery-fixture",
        consumerId: "consumer-fixture",
        consumerGeneration: 7,
        acknowledgedSequence: 42,
        serverEpoch: "epoch-fixture",
        appliedProjectionSequence: 42,
      },
    } as const;
    expect(decodeDesktopSupervisorDelimitedFrame(hex("baseline_installed"))).toEqual(frame);
    expect(Buffer.from(encodeDesktopSupervisorDelimitedFrame(frame))).toEqual(
      hex("baseline_installed"),
    );
  });

  it("decodes the heartbeat echo with and without suspended time (protocol 1.4)", () => {
    expect(decodeDesktopSupervisorDelimitedFrame(hex("heartbeat"))).toEqual({
      type: "heartbeat",
      value: { monotonicMillis: 42 },
    });
    const suspended = {
      type: "heartbeat",
      value: { monotonicMillis: 42, suspendedMillis: 1_800_000 },
    } as const;
    expect(decodeDesktopSupervisorDelimitedFrame(hex("heartbeat_suspended"))).toEqual(suspended);
    expect(Buffer.from(encodeDesktopSupervisorDelimitedFrame(suspended))).toEqual(
      hex("heartbeat_suspended"),
    );
  });

  it("round-trips the owner-link metrics snapshot (protocol 1.5)", () => {
    const suspect = {
      type: "metricsSnapshot",
      value: { linkState: "suspect", linkSilenceMs: 15_000 },
    } as const;
    expect(decodeDesktopSupervisorDelimitedFrame(hex("metrics_link_suspect"))).toEqual(suspect);
    expect(Buffer.from(encodeDesktopSupervisorDelimitedFrame(suspect))).toEqual(
      hex("metrics_link_suspect"),
    );
    // A pre-1.5 snapshot (consumers only, no link fields) still decodes, with no link state.
    expect(decodeDesktopSupervisorDelimitedFrame(Buffer.from("0000000452020a00", "hex"))).toEqual({
      type: "metricsSnapshot",
    });
    // A link state from a newer supervisor reads as unknown instead of failing the connection.
    expect(decodeDesktopSupervisorDelimitedFrame(Buffer.from("0000000452021063", "hex"))).toEqual({
      type: "metricsSnapshot",
      value: { linkState: "unspecified" },
    });
  });

  it("advertises protocol 1.5 while still accepting 1.3 supervisors", () => {
    expect(DESKTOP_SUPERVISOR_PROTOCOL_MINOR).toBe(5);
    expect(DESKTOP_SUPERVISOR_REQUIRED_PROTOCOL_MINOR).toBe(3);
  });

  it("rejects a truncated fixture", () => {
    expect(() => decodeDesktopSupervisorDelimitedFrame(hex("truncated"))).toThrow(
      "frame length does not match prefix",
    );
  });
});
