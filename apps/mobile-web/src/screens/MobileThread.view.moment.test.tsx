import type { Moment } from "@bigbud/contracts/moments/feed";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { initialMobileConnectionState } from "../logic/mobileConnection.logic";
import { initialMobileRecoveryState } from "../logic/mobileRecovery.types";

const moment: Moment = {
  id: "hello",
  slot: "home",
  window: { from: "2027-01-01T00:00:00Z", timezone: "utc" },
  message: { title: "Hello from bigbud" },
  effect: { preset: "glow", intensity: "low" },
};

// The real hook subscribes over the RPC client; here it shows `moment` whenever it is eligible.
const useMobileMoments = vi.hoisted(() => vi.fn());
vi.mock("../hooks/useMobileMoments", () => ({ useMobileMoments }));
// The real selector shows no greeting 10% of the time; pin one so eligibility is deterministic.
vi.mock("@bigbud/shared/greeting", async (original) => {
  const actual = await original<typeof import("@bigbud/shared/greeting")>();
  return {
    ...actual,
    greetingForChat: () => ({ id: "test", nameless: "What shall we build?" }),
  };
});
vi.mock("../components/threads/thread/composer/MobileScopedComposer", () => ({
  MobileScopedComposer: () => <div data-composer-stub />,
}));

import { MobileThreadView } from "./MobileThread.view";

type ViewProps = ComponentProps<typeof MobileThreadView>;

const render = (overrides: Partial<ViewProps> = {}, prompt = "") =>
  renderToStaticMarkup(
    <MobileThreadView
      activeWorkStartedAt={null}
      composerProps={{ value: prompt } as ViewProps["composerProps"]}
      greetingContext={{ identity: "thread", name: "Ada", settingsReady: true, momentsMode: "on" }}
      messages={[]}
      messagesScrollRef={{ current: null }}
      recoveryState={initialMobileRecoveryState("current")}
      connection={{ ...initialMobileConnectionState(), transport: "open" }}
      onRetryRecovery={() => undefined}
      isFollowing
      onScrollToLatest={() => undefined}
      nowIso="2027-01-01T00:00:00.000Z"
      readerOutlineProps={{ anchors: [], currentAnchorMessageId: null, onJumpToMessage: () => {} }}
      showWorkingIndicator={false}
      workingVerb="Working"
      workLogEntries={[]}
      workspaceRoot={undefined}
      {...overrides}
    />,
  );

const eligibility = () => useMobileMoments.mock.calls.map(([, eligible]) => eligible);

describe("mobile thread view moment", () => {
  beforeEach(() => {
    useMobileMoments.mockReset();
    useMobileMoments.mockImplementation((mode: string | undefined, eligible: boolean) =>
      eligible && mode !== undefined && mode !== "off" ? moment : null,
    );
  });

  it("shows the moment on a current empty thread, faded while the composer has text", () => {
    const html = render();
    expect(eligibility()).toEqual([true]);
    expect(html).toContain("Hello from bigbud");
    expect(html).not.toContain("data-moment-faded");
    expect(render({}, "Draft")).toContain('data-moment-faded="true"');
  });

  it("never shows a moment on a thread with older history", () => {
    const html = render({ hasOlderHistory: true });
    expect(eligibility()).toEqual([false]);
    expect(html).not.toContain("Hello from bigbud");
  });

  it.each(["stale", "refreshing", "unavailable", "legacy"] as const)(
    "never shows a moment while recovery freshness is %s",
    (freshness) => {
      const html = render({ recoveryState: initialMobileRecoveryState(freshness) });
      expect(eligibility()).toEqual([false]);
      expect(html).not.toContain("Hello from bigbud");
    },
  );
});
