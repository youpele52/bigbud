import "../../index.css";

import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

const mocks = vi.hoisted(() => ({ whatsNew: vi.fn(async () => undefined), openLink: vi.fn() }));
vi.mock("../whats-new/WhatsNewDialog.actions", async (original) => ({
  ...(await original<typeof import("../whats-new/WhatsNewDialog.actions")>()),
  openWhatsNewFromHelp: mocks.whatsNew,
}));
vi.mock("../../lib/openLink", async (original) => ({
  ...(await original<typeof import("../../lib/openLink")>()),
  openLinkFromClick: mocks.openLink,
}));
vi.mock("@bigbud/shared/moments/local", async (original) => ({
  ...(await original<typeof import("@bigbud/shared/moments/local")>()),
  buildLocalMoments: () => [],
}));

import { resetServerStateForTests } from "../../rpc/serverState";
import { useComposerDraftStore } from "../../stores/composer";
import { resetComposerDraftStore } from "../../stores/composer/composer.store.test.utils";
import { useStore } from "../../stores/main/main.store";
import { ChatGreeting } from "../chat/common/ChatGreeting";
import { ChatGreetingHarness } from "../chat/common/ChatGreeting.browser.harness";
import { ChatViewEmptyState } from "../chat/common/ChatViewEmptyState";
import { SidebarProvider } from "../ui/sidebar";
import {
  banner,
  installMomentsPool,
  liveMoment,
  MOMENT_THREAD_ID,
  poolSubscriptions,
  renderMomentHost,
  setMomentsMode,
  updatePool,
} from "./ChatGreetingMoment.browser.harness";
import { MomentsSuppressedContext } from "./MomentsSuppressedContext";

const greeting = () => <ChatGreeting greeting="What's on your mind, Youpele?" />;

describe("desktop home moments", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    resetServerStateForTests();
    resetComposerDraftStore();
    setMomentsMode("on");
    installMomentsPool([liveMoment("one")]);
  });

  afterEach(() => {
    document.body.innerHTML = "";
    resetComposerDraftStore();
    resetServerStateForTests();
    useStore.setState(useStore.getInitialState());
  });

  it("shows the picked moment with the eligible greeting", async () => {
    const { screen } = await renderMomentHost(greeting);
    await vi.waitFor(() => expect(banner()?.textContent).toContain("Moment one"));
    expect(poolSubscriptions).toBe(1);
    await screen.unmount();
  });

  it("never shows a moment on a thread with history that is still loading", async () => {
    useStore.setState({
      bootstrapComplete: true,
      threadHydrationById: { [MOMENT_THREAD_ID]: { status: "loading" } },
    });
    const { screen } = await renderMomentHost(() => (
      <ChatGreetingHarness identity={MOMENT_THREAD_ID} isLocalDraftThread={false} />
    ));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.querySelector("svg")).not.toBeNull();
    expect(banner()).toBeNull();
    expect(poolSubscriptions).toBe(0);
    await screen.unmount();
  });

  it("never shows a moment on the no-active-thread screen", async () => {
    const { screen } = await renderMomentHost(() => (
      <SidebarProvider>
        <ChatViewEmptyState />
      </SidebarProvider>
    ));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(banner()).toBeNull();
    expect(poolSubscriptions).toBe(0);
    await screen.unmount();
  });

  it("never shows a moment in the side chat", async () => {
    const { screen } = await renderMomentHost(() => (
      <MomentsSuppressedContext value>{greeting()}</MomentsSuppressedContext>
    ));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(banner()).toBeNull();
    await screen.unmount();
  });

  it("shows nothing and does not subscribe while the setting is off", async () => {
    setMomentsMode("off");
    const { screen } = await renderMomentHost(greeting);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(banner()).toBeNull();
    expect(poolSubscriptions).toBe(0);
    await screen.unmount();
  });

  it("offers no dismiss button and shows the moment again after remounting", async () => {
    let { screen } = await renderMomentHost(greeting);
    await vi.waitFor(() => expect(banner()).not.toBeNull());
    expect(page.getByRole("button", { name: "Dismiss" }).elements()).toHaveLength(0);
    expect(localStorage.getItem("bigbud:moments:v1")).toContain('"one"');
    await screen.unmount();
    ({ screen } = await renderMomentHost(greeting));
    await vi.waitFor(() => expect(banner()?.dataset.momentBanner).toBe("one"));
    await screen.unmount();
  });

  it("hides the shown moment when a pool update removes it, without a replacement", async () => {
    installMomentsPool([liveMoment("one"), liveMoment("two")]);
    const { screen } = await renderMomentHost(greeting);
    await vi.waitFor(() => expect(banner()).not.toBeNull());
    const shown = banner()!.dataset.momentBanner!;
    updatePool([liveMoment(shown === "one" ? "two" : "one"), liveMoment("three")]);
    await vi.waitFor(() => expect(banner()).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(banner()).toBeNull();
    await screen.unmount();
  });

  it("runs each CTA per the desktop matrix", async () => {
    const cta = (
      label: string,
      action: NonNullable<ReturnType<typeof liveMoment>["cta"]>["action"],
    ) => liveMoment(label, { cta: { label, action } });

    installMomentsPool([cta("news", { type: "whatsNew" })]);
    let { screen } = await renderMomentHost(greeting);
    await page.getByRole("button", { name: "news" }).click();
    expect(mocks.whatsNew).toHaveBeenCalledWith("https://bigbud.app/changelog/#whats-new");
    await screen.unmount();

    installMomentsPool([cta("site", { type: "url", href: "https://bigbud.app/docs" })]);
    ({ screen } = await renderMomentHost(greeting));
    await page.getByRole("button", { name: "site" }).click();
    expect(mocks.openLink).toHaveBeenCalledWith("https://bigbud.app/docs");
    await screen.unmount();

    installMomentsPool([cta("look", { type: "settings", route: "/settings/appearance" })]);
    const settings = await renderMomentHost(greeting);
    await page.getByRole("button", { name: "look" }).click();
    await vi.waitFor(() =>
      expect(settings.router.state.location.pathname).toBe("/settings/appearance"),
    );
    await settings.screen.unmount();

    installMomentsPool([cta("try", { type: "prefill", text: "Plan my week" })]);
    ({ screen } = await renderMomentHost(greeting));
    await page.getByRole("button", { name: "try" }).click();
    expect(useComposerDraftStore.getState().draftsByThreadId[MOMENT_THREAD_ID]?.prompt).toBe(
      "Plan my week",
    );
    // A draft now exists, so prefill hides; an off-allowlist link never shows.
    await vi.waitFor(() => expect(document.querySelector(".bigbud-moment-actions")).toBeNull());
    await screen.unmount();

    installMomentsPool([cta("evil", { type: "url", href: "https://example.com" })]);
    ({ screen } = await renderMomentHost(greeting));
    await vi.waitFor(() => expect(banner()).not.toBeNull());
    expect(document.querySelector(".bigbud-moment-actions")).toBeNull();
    await screen.unmount();

    // A well-formed settings route the app does not have hides the CTA.
    installMomentsPool([cta("gone", { type: "settings", route: "/settings/nope" })]);
    ({ screen } = await renderMomentHost(greeting));
    await vi.waitFor(() => expect(banner()).not.toBeNull());
    expect(document.querySelector(".bigbud-moment-actions")).toBeNull();
    await screen.unmount();
  });

  it("hides prefill while the route thread already has a draft", async () => {
    useComposerDraftStore.getState().setPrompt(ThreadId.make(MOMENT_THREAD_ID), "Draft");
    installMomentsPool([
      liveMoment("try", { cta: { label: "try", action: { type: "prefill", text: "x" } } }),
    ]);
    const { screen } = await renderMomentHost(greeting);
    await vi.waitFor(() => expect(banner()).not.toBeNull());
    expect(document.querySelector(".bigbud-moment-actions")).toBeNull();
    await screen.unmount();
  });
});
