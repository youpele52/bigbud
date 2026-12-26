import {
  LEGACY_OPENCODE_READ_ONLY_MESSAGE,
  KILOCODE_READ_ONLY_MESSAGE,
} from "@bigbud/shared/providerLifecycle";
import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { ChatViewChatBody } from "./ChatViewChatBody";
import { ChatViewMainComposer } from "./ChatViewMainComposer";

const retained = vi.hoisted(() => ({ message: null as string | null }));
vi.mock("./useOpencodeV2RetainedHistory", () => ({
  useOpencodeV2RetainedHistory: () => retained.message,
}));
vi.mock("../../common/OpencodeV2RetainedHistoryNotice", () => ({
  OpencodeV2RetainedHistoryNotice: () => null,
}));
vi.mock("~/hooks/useThreadActions", () => ({ useThreadActions: () => ({}) }));
vi.mock("./ChatViewContent.handlers", () => ({ useChatViewContentHandlers: () => ({}) }));
vi.mock("~/components/git/BranchToolbar", () => ({ default: () => "branch-toolbar" }));
vi.mock("../../common/ContextWindowWarningBanner", () => ({
  ContextWindowWarningBanner: () => null,
}));
vi.mock("../../provider/ProviderStatusBanner", () => ({ ProviderStatusBanner: () => null }));
vi.mock("../../common/ThreadErrorBanner", () => ({ ThreadErrorBanner: () => null }));
vi.mock("../../common/AccessModeInfoBanner", () => ({ AccessModeInfoBanner: () => null }));
vi.mock("../../messages/MessagesTimeline", () => ({ MessagesTimeline: () => "transcript" }));
vi.mock("../../agents/DelegatedChildrenCard", () => ({ DelegatedChildrenCard: () => null }));
vi.mock("../../agents/ChatAgentActivityFeed", () => ({ ChatAgentActivityFeed: () => null }));
vi.mock("../../scroller/ThreadReaderOutline", () => ({ ThreadReaderOutline: () => null }));
vi.mock("./ChatViewComposer", () => ({ ChatViewComposer: () => "composer-controls" }));
vi.mock("../../side-chat/SideChatHost", () => ({ SideChatHost: () => null }));
vi.mock("../../side-chat/sideChat.actions", () => ({ openSideChat: vi.fn() }));
// Router-bound recovery and fork notices are covered by their own tests.
vi.mock("../ThreadRecoveryNotices", () => ({ ThreadRecoveryNotices: () => null }));

function makeProps(provider: "opencode" | "opencodeV2" | "kilocode") {
  return {
    base: {
      activeThread: { id: "thread-1", modelSelection: { provider }, error: null, activities: [] },
      isServerThread: true,
      settings: { providers: { opencodeV2: {} } },
    },
    composer: {},
    interactions: {},
    runtime: { scrollBehavior: { readerPosition: {} } },
    thread: {},
    timeline: {},
    onOpenOrchestra: vi.fn(),
  } as unknown as ComponentProps<typeof ChatViewChatBody>;
}

/** Only the invisible anchor for stopping read aloud with Escape may remain without a composer. */
function renderMainComposerText(props: ReturnType<typeof makeProps>) {
  const markup = renderToStaticMarkup(
    <ChatViewMainComposer {...props} isEmptyChat={false} onOpenReplySource={vi.fn()} />,
  );
  return markup.replace(/<\/?div[^>]*>/g, "");
}

describe("legacy OpenCode warning placement", () => {
  it("renders the warning once above the transcript and never in the bottom composer", () => {
    const props = makeProps("opencode");
    const markup = renderToStaticMarkup(<ChatViewChatBody {...props} />);

    expect(markup.split(LEGACY_OPENCODE_READ_ONLY_MESSAGE)).toHaveLength(2);
    expect(markup.indexOf(LEGACY_OPENCODE_READ_ONLY_MESSAGE)).toBeLessThan(
      markup.indexOf("transcript"),
    );
    expect(markup).toContain("branch-toolbar");
    expect(markup).not.toContain("composer-controls");
    expect(renderMainComposerText(props)).toBe("");
  });

  it("keeps KiloCode history readable with its own notice and no composer", () => {
    const props = makeProps("kilocode");
    const markup = renderToStaticMarkup(<ChatViewChatBody {...props} />);
    expect(markup).toContain(KILOCODE_READ_ONLY_MESSAGE);
    expect(markup).not.toContain(LEGACY_OPENCODE_READ_ONLY_MESSAGE);
    expect(markup).toContain("transcript");
    expect(renderMainComposerText(props)).toBe("");
  });

  it("keeps V2 chats editable without the legacy warning", () => {
    const markup = renderToStaticMarkup(<ChatViewChatBody {...makeProps("opencodeV2")} />);

    expect(markup).not.toContain(LEGACY_OPENCODE_READ_ONLY_MESSAGE);
    expect(markup).toContain("composer-controls");
  });

  it("keeps the Escape scope for read aloud when a V2 chat shows only retained history", () => {
    retained.message = "Older history";
    try {
      const markup = renderToStaticMarkup(<ChatViewChatBody {...makeProps("opencodeV2")} />);

      expect(markup).not.toContain("composer-controls");
      expect(markup).toContain('data-default-chat-focus-scope="true"');
    } finally {
      retained.message = null;
    }
  });
});
