import "../../index.css";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cdp } from "vitest/browser";

vi.mock("@bigbud/shared/moments/local", async (original) => ({
  ...(await original<typeof import("@bigbud/shared/moments/local")>()),
  buildLocalMoments: () => [],
}));

import { loadBundledMoments } from "@bigbud/shared/moments/bundled";

import { resetServerStateForTests } from "../../rpc/serverState";
import { useComposerDraftStore } from "../../stores/composer";
import { resetComposerDraftStore } from "../../stores/composer/composer.store.test.utils";
import { ChatGreeting } from "../chat/common/ChatGreeting";
import {
  banner,
  installMomentsPool,
  layer,
  liveMoment,
  MOMENT_THREAD_ID,
  renderMomentHost,
  setMomentsMode,
} from "./ChatGreetingMoment.browser.harness";

const greetingWithComposer = () => (
  <div className="flex h-full min-h-0 flex-col">
    <div data-conversation className="min-h-0 flex-1">
      <ChatGreeting greeting="What's on your mind, Youpele?" />
    </div>
    <div data-composer className="h-20 shrink-0">
      Composer
    </div>
  </div>
);

const particle = () => document.querySelector<HTMLElement>(".bigbud-moment-particle")!;
const runningAnimations = () =>
  document
    .getAnimations()
    .filter((animation) =>
      (animation.effect as KeyframeEffect | null)?.target?.closest?.(".bigbud-moment-layer"),
    );

const layoutBoxes = () =>
  ["svg.row-start-2", "[data-chat-greeting-copy]", "[data-composer]"].map((selector) => {
    const { top, left, width, height } = document.querySelector(selector)!.getBoundingClientRect();
    return { top, left, width, height };
  });

function setHidden(hidden: boolean): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (hidden ? "hidden" : "visible"),
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("desktop home moment motion and layout", () => {
  beforeEach(() => {
    localStorage.clear();
    resetServerStateForTests();
    resetComposerDraftStore();
    setMomentsMode("on");
    installMomentsPool([liveMoment("snowy")]);
  });

  afterEach(async () => {
    document.body.innerHTML = "";
    setHidden(false);
    await cdp().send("Emulation.setEmulatedMedia", { features: [] });
    resetComposerDraftStore();
    resetServerStateForTests();
  });

  it("animates by default", async () => {
    const { screen } = await renderMomentHost(greetingWithComposer);
    await vi.waitFor(() => expect(layer()).not.toBeNull());
    expect(getComputedStyle(particle()).animationName).toBe("bigbud-moment-snow-fall");
    expect(runningAnimations().length).toBeGreaterThan(0);
    await screen.unmount();
  });

  it("renders the still variant for Still only, regardless of OS motion", async () => {
    setMomentsMode("still");
    const { screen } = await renderMomentHost(greetingWithComposer);
    await vi.waitFor(() => expect(layer()).not.toBeNull());
    expect(document.querySelector('[data-moment-still="true"]')).not.toBeNull();
    expect(getComputedStyle(particle()).animationName).toBe("none");
    expect(getComputedStyle(particle()).transform).not.toBe("none");
    expect(runningAnimations()).toEqual([]);
    await screen.unmount();
  });

  it("renders the still variant under prefers-reduced-motion", async () => {
    await cdp().send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    const { screen } = await renderMomentHost(greetingWithComposer);
    await vi.waitFor(() => expect(layer()).not.toBeNull());
    expect(document.querySelector('[data-moment-still="true"]')).toBeNull();
    expect(getComputedStyle(particle()).animationName).toBe("none");
    expect(getComputedStyle(document.querySelector(".bigbud-moment-ornament")!).animationName).toBe(
      "none",
    );
    await screen.unmount();
  });

  it("pauses every animation while the document is hidden", async () => {
    const { screen } = await renderMomentHost(greetingWithComposer);
    await vi.waitFor(() => expect(layer()).not.toBeNull());
    setHidden(true);
    await vi.waitFor(() =>
      expect(document.querySelector('[data-moment-paused="true"]')).not.toBeNull(),
    );
    expect(getComputedStyle(particle()).animationPlayState).toBe("paused");
    setHidden(false);
    await vi.waitFor(() => expect(document.querySelector("[data-moment-paused]")).toBeNull());
    expect(getComputedStyle(particle()).animationPlayState).toBe("running");
    await screen.unmount();
  });

  it("fades the effect and ornament, not the banner, while the user types", async () => {
    const { screen } = await renderMomentHost(greetingWithComposer);
    await vi.waitFor(() => expect(layer()).not.toBeNull());
    expect(layer()!.dataset.momentFaded).toBeUndefined();
    useComposerDraftStore.getState().setPrompt(MOMENT_THREAD_ID, "Hello");
    await vi.waitFor(() => expect(layer()!.dataset.momentFaded).toBe("true"));
    await vi.waitFor(() => expect(getComputedStyle(layer()!).opacity).toBe("0"));
    // A faded layer does no animation work: paused, then hidden once the fade ends.
    expect(getComputedStyle(particle()).animationPlayState).toBe("paused");
    await vi.waitFor(() => expect(getComputedStyle(layer()!).visibility).toBe("hidden"));
    // The banner finishes its entrance and stays fully visible while the layer is faded.
    await vi.waitFor(() => expect(getComputedStyle(banner()!).opacity).toBe("1"));
    expect(layer()!.dataset.momentFaded).toBe("true");
    useComposerDraftStore.getState().setPrompt(MOMENT_THREAD_ID, "");
    await vi.waitFor(() => expect(layer()!.dataset.momentFaded).toBeUndefined());
    expect(getComputedStyle(particle()).animationPlayState).toBe("running");
    expect(getComputedStyle(layer()!).visibility).toBe("visible");
    await screen.unmount();
  });

  it("never shifts the logo, greeting or composer", async () => {
    installMomentsPool([]);
    let { screen } = await renderMomentHost(greetingWithComposer);
    await vi.waitFor(() => expect(document.querySelector("p")).not.toBeNull());
    const without = layoutBoxes();
    await screen.unmount();
    installMomentsPool([liveMoment("snowy")]);
    ({ screen } = await renderMomentHost(greetingWithComposer));
    await vi.waitFor(() => expect(banner()).not.toBeNull());
    expect(layoutBoxes()).toEqual(without);
    // The banner sits above the logo and the layer never takes pointer events.
    expect(banner()!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      document.querySelector("svg.row-start-2")!.getBoundingClientRect().top,
    );
    expect(getComputedStyle(layer()!).pointerEvents).toBe("none");
    await screen.unmount();
  });

  it("renders the built-in New Year 2027 moment end to end on New Year's Day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2027, 0, 1, 10));
    try {
      installMomentsPool(loadBundledMoments().moments);
      const { screen } = await renderMomentHost(greetingWithComposer);
      await vi.waitFor(() => expect(banner()?.textContent).toContain("Happy New Year!"));
      expect(document.querySelector(".bigbud-moment-effect--confetti-burst")).not.toBeNull();
      expect(document.querySelector(".bigbud-moment-ornament--party-hat")).not.toBeNull();
      expect(document.querySelector(".bigbud-moment-actions")?.textContent).toBe("See what's new");
      await screen.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
