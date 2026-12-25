import type { Moment } from "@bigbud/contracts/moments/feed";
import type { MomentsPoolEvent } from "@bigbud/contracts/server/rpc.moments";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MobileMomentsController,
  mobileMomentCta,
  mobileMomentHistoryKey,
  shouldSubscribeMobileMoments,
} from "./useMobileMoments.logic";

const moment = (id: string, overrides: Partial<Moment> = {}): Moment => ({
  id,
  slot: "home",
  window: { from: "2027-01-01T00:00:00Z", to: "2027-01-08T00:00:00Z", timezone: "utc" },
  message: { title: id },
  ...overrides,
});

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

function setup(
  historyKey = "bigbud:moments:v1:desk.local:3773",
  now: () => Date = () => new Date("2027-01-02T12:00:00Z"),
) {
  let push: ((event: MomentsPoolEvent) => void) | null = null;
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((listener: (event: MomentsPoolEvent) => void) => {
    push = listener;
    return unsubscribe;
  });
  const storage = memoryStorage();
  const controller = new MobileMomentsController({
    subscribe,
    storage,
    historyKey,
    now,
    random: () => 0,
  });
  return { controller, subscribe, unsubscribe, storage, push: (e: MomentsPoolEvent) => push?.(e) };
}

describe("mobile moments", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("hides a shown moment when its window ends, with one timer cleared on dispose", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2027-01-07T23:59:58Z"));
    const { controller, push } = setup(undefined, () => new Date());
    const listener = vi.fn();
    controller.subscribe(listener);
    controller.setMode("on");
    controller.setEligible(true);
    push({ moments: [moment("a")] });
    expect(controller.current()?.id).toBe("a");
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(2000);
    expect(controller.current()?.id).toBe("a");
    vi.advanceTimersByTime(1);
    expect(controller.current()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    controller.setEligible(false);
    controller.setEligible(true);
    push({
      moments: [
        moment("b", {
          window: { from: "2027-01-01T00:00:00Z", to: "2027-02-01T00:00:00Z", timezone: "utc" },
        }),
      ],
    });
    expect(vi.getTimerCount()).toBe(1);
    controller.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never subscribes while the setting is off or not loaded", () => {
    const { controller, subscribe } = setup();
    controller.setMode(undefined);
    controller.setMode("off");
    expect(subscribe).not.toHaveBeenCalled();
    expect(shouldSubscribeMobileMoments("off")).toBe(false);
    expect(shouldSubscribeMobileMoments("still")).toBe(true);
  });

  it("drops the subscription and the moment when the setting turns off", () => {
    const { controller, subscribe, unsubscribe, push } = setup();
    controller.setMode("on");
    controller.setEligible(true);
    push({ moments: [moment("a")] });
    expect(controller.current()?.id).toBe("a");
    controller.setMode("off");
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(controller.current()).toBeNull();
    expect(subscribe).toHaveBeenCalledOnce();
  });

  it("shows nothing while the thread is not eligible (older history, stale freshness, loading)", () => {
    const { controller, push } = setup();
    controller.setMode("on");
    push({ moments: [moment("a")] });
    expect(controller.current()).toBeNull();
    controller.setEligible(true);
    expect(controller.current()?.id).toBe("a");
    controller.setEligible(false);
    expect(controller.current()).toBeNull();
  });

  it("hides a shown moment that a pool update removes, without a replacement", () => {
    const { controller, push } = setup();
    controller.setMode("on");
    controller.setEligible(true);
    push({ moments: [moment("a"), moment("b")] });
    const shown = controller.current()!.id;
    push({ moments: [moment(shown === "a" ? "b" : "a")] });
    expect(controller.current()).toBeNull();
  });

  it("keeps the last-shown history per server host", () => {
    const first = setup("bigbud:moments:v1:desk-one:3773");
    first.controller.setMode("on");
    first.controller.setEligible(true);
    first.push({ moments: [moment("a")] });
    expect(first.controller.current()?.id).toBe("a");
    expect(first.storage.values.get("bigbud:moments:v1:desk-one:3773")).toContain('"a"');
    expect(first.storage.values.has("bigbud:moments:v1:desk-two:3773")).toBe(false);
    expect(mobileMomentHistoryKey("wss://desk-one:3773/mobile-ws?token=x")).toBe(
      "bigbud:moments:v1:desk-one:3773",
    );
    expect(mobileMomentHistoryKey(null)).toBeNull();
  });

  it("shows only allowlisted url CTAs", () => {
    const url = { label: "Visit", action: { type: "url" as const, href: "https://bigbud.app" } };
    expect(mobileMomentCta(moment("a", { cta: url }))?.label).toBe("Visit");
    for (const action of [
      { type: "whatsNew" as const },
      { type: "settings" as const, route: "/settings/appearance" },
      { type: "prefill" as const, text: "Hi" },
      { type: "url" as const, href: "https://example.com" },
    ]) {
      expect(mobileMomentCta(moment("a", { cta: { label: "Go", action } }))).toBeUndefined();
    }
  });
});
