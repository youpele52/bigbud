import { beforeEach, describe, expect, it, vi } from "vitest";

import { publishVoiceReadbackEvents, stopVoiceReadback } from "../components/voice/voiceReadback";
import { createVoiceReadbackDelivery } from "./-__root.logic.voiceReadback";

vi.mock("../components/voice/voiceReadback", () => ({
  publishVoiceReadbackEvents: vi.fn(),
  stopVoiceReadback: vi.fn(),
}));

beforeEach(() => vi.clearAllMocks());

function events(...sequences: number[]) {
  return sequences.map((sequence) => ({ sequence }) as never);
}

const classifyDelivery = (sequence: number) => (sequence === 2 ? "replay" : "apply");

describe("createVoiceReadbackDelivery", () => {
  it("stops voice for recovery and leaves delivery non-live", async () => {
    const delivery = createVoiceReadbackDelivery();
    delivery.setLive(true);
    const recover = vi.fn(async () => undefined);

    await delivery.recover(recover);

    expect(stopVoiceReadback).toHaveBeenCalledOnce();
    expect(recover).toHaveBeenCalledOnce();
    expect(delivery.isLive(4, () => "apply")).toBe(false);
  });

  it("does not publish replayed events and publishes only newly applied sequences", () => {
    const delivery = createVoiceReadbackDelivery();
    delivery.setLive(true);
    expect(delivery.isLive(2, classifyDelivery)).toBe(false);
    expect(delivery.isLive(3, classifyDelivery)).toBe(true);
    delivery.publish({
      events: events(1, 2, 3, 4),
      previousSequence: 2,
      appliedThrough: 3,
      live: delivery.isLive(3, classifyDelivery),
      ownsThread: true,
      ownedThreadId: "thread-1" as never,
      pathname: "/",
    });

    expect(publishVoiceReadbackEvents).toHaveBeenCalledWith(events(3), "thread-1");
  });

  it("contains voice publishing failures without escaping into delivery", () => {
    vi.mocked(publishVoiceReadbackEvents).mockImplementationOnce(() => {
      throw new Error("voice unavailable");
    });
    const delivery = createVoiceReadbackDelivery();
    delivery.setLive(true);

    expect(() =>
      delivery.publish({
        events: events(5),
        previousSequence: 4,
        appliedThrough: 5,
        live: true,
        ownsThread: true,
        ownedThreadId: "thread-1" as never,
        pathname: "/",
      }),
    ).not.toThrow();
    expect(stopVoiceReadback).toHaveBeenCalledOnce();
    expect(delivery.isLive(6, () => "apply")).toBe(false);
  });
});
