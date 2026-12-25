import "../../index.css";

import type { Moment } from "@bigbud/contracts/moments/feed";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ local: [] as Moment[] }));
vi.mock("@bigbud/shared/moments/local", async (original) => ({
  ...(await original<typeof import("@bigbud/shared/moments/local")>()),
  buildLocalMoments: () => mocks.local,
}));

import { resetServerStateForTests } from "../../rpc/serverState";
import { resetComposerDraftStore } from "../../stores/composer/composer.store.test.utils";
import { ChatGreeting } from "../chat/common/ChatGreeting";
import {
  banner,
  installMomentsPool,
  installUnavailablePool,
  liveMoment,
  renderMomentHost,
  setMomentsMode,
  updatePool,
} from "./ChatGreetingMoment.browser.harness";
import { MOMENTS_LAST_SEEN_VERSION_KEY } from "./momentsClient";

const greeting = () => <ChatGreeting greeting="What's on your mind, Youpele?" />;
const utc = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;

describe("desktop home moment pick", () => {
  beforeEach(() => {
    localStorage.clear();
    resetServerStateForTests();
    resetComposerDraftStore();
    setMomentsMode("on");
    mocks.local = [];
  });

  afterEach(() => {
    document.body.innerHTML = "";
    resetComposerDraftStore();
    resetServerStateForTests();
  });

  it("waits for the server pool, so a local moment never wins by arriving first", async () => {
    mocks.local = [liveMoment("local")];
    installMomentsPool([], { deferred: true });
    const { screen } = await renderMomentHost(greeting);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(banner()).toBeNull();
    // The server's moment comes first in the merged pool, so `random = 0` picks it.
    updatePool([liveMoment("server")]);
    await vi.waitFor(() => expect(banner()?.textContent).toContain("Moment server"));
    await screen.unmount();
  });

  it("records the app version as seen only once a moment is picked", async () => {
    installMomentsPool([], { deferred: true });
    const { screen } = await renderMomentHost(greeting);
    await new Promise((resolve) => setTimeout(resolve, 50));
    // No pick yet (the pool never arrived), so the update moment keeps its chance.
    expect(localStorage.getItem(MOMENTS_LAST_SEEN_VERSION_KEY)).toBeNull();
    updatePool([liveMoment("server")]);
    await vi.waitFor(() => expect(banner()).not.toBeNull());
    expect(localStorage.getItem(MOMENTS_LAST_SEEN_VERSION_KEY)).not.toBeNull();
    await screen.unmount();
  });

  it("still shows local moments when the server cannot serve the pool", async () => {
    mocks.local = [liveMoment("local")];
    installUnavailablePool();
    const { screen } = await renderMomentHost(greeting);
    await vi.waitFor(() => expect(banner()?.textContent).toContain("Moment local"));
    await screen.unmount();
  });

  it("picks once per mount under StrictMode, even with the pool already held", async () => {
    installMomentsPool([liveMoment("one"), liveMoment("two")]);
    const first = await renderMomentHost(greeting);
    await vi.waitFor(() => expect(banner()).not.toBeNull());
    await first.screen.unmount();
    // Within the release grace period the pool is known at mount, when StrictMode repeats effects.
    const random = vi.fn(() => 0);
    const { screen } = await renderMomentHost(greeting, { random, strict: true });
    await vi.waitFor(() => expect(banner()).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(random).toHaveBeenCalledOnce();
    await screen.unmount();
  });

  it("hides the shown moment when its window ends, without a replacement", async () => {
    const now = Date.now();
    const ending = liveMoment("ending", {
      window: { from: utc(now - 60_000), to: utc(now + 2_000), timezone: "utc" },
    });
    installMomentsPool([ending, liveMoment("other")]);
    const { screen } = await renderMomentHost(greeting);
    await vi.waitFor(() => expect(banner()?.textContent).toContain("Moment ending"));
    await vi.waitFor(() => expect(banner()).toBeNull(), { timeout: 5_000 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(banner()).toBeNull();
    await screen.unmount();
  });
});
