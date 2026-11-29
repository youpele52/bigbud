import type {
  ProviderKind,
  ServerProvider,
  ServerProviderModel,
  ThreadId,
} from "@bigbud/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@bigbud/contracts/settings";
import { describe, expect, it, vi } from "vitest";
import { renderHook } from "vitest-browser-react";

import type { ChatViewBaseState } from "./chat-view-base-state.hooks";
import type { ChatViewComposerDerivedState } from "./chat-view-composer-derived.hooks";
import type { ChatViewRuntimeState } from "./chat-view-runtime.hooks";
import { useChatViewProviderSwitch } from "./chat-view-provider-switch.hooks";

vi.mock("~/hooks/useThreadActions", () => ({
  useThreadActions: () => ({ branchThread: vi.fn(async () => null) }),
}));

const models: ServerProviderModel[] = [
  { slug: "proxy-alpha", name: "Proxy Alpha", isCustom: false, capabilities: null },
  { slug: "proxy-beta", name: "Proxy Beta", isCustom: false, capabilities: null },
];

function status(provider: ProviderKind): ServerProvider {
  return {
    provider,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-28T10:00:00.000Z",
    initialProbeComplete: true,
    models: provider === "cliProxy" ? models : [],
    slashCommands: [],
    skills: [],
    sessionModelSwitch: provider === "cliProxy" ? "unsupported" : "in-session",
  };
}

async function renderSwitch(modelSelectionLocked: boolean) {
  const setComposerDraftModelSelection = vi.fn();
  const setStickyComposerModelSelection = vi.fn();
  const base = {
    activeThread: { id: "thread-1" as ThreadId },
    isServerThread: true,
    isLocalDraftThread: false,
    runtimeMode: "full-access",
    settings: DEFAULT_UNIFIED_SETTINGS,
    setComposerDraftModelSelection,
    setStickyComposerModelSelection,
    setComposerDraftRuntimeMode: vi.fn(),
    setDraftThreadContext: vi.fn(),
  } as unknown as ChatViewBaseState;
  const composer = {
    providerStatuses: [status("cliProxy"), status("codex")],
    modelOptionsByProvider: { cliProxy: models, codex: [] },
    sessionProvider: "cliProxy",
    threadProvider: "cliProxy",
    hasThreadStarted: true,
    lockedProvider: "cliProxy",
    modelSelectionLocked,
  } as unknown as ChatViewComposerDerivedState;
  const runtime = { scheduleComposerFocus: vi.fn() } as unknown as ChatViewRuntimeState;
  const hook = await renderHook(() => useChatViewProviderSwitch({ base, composer, runtime }));
  return { hook, setComposerDraftModelSelection, setStickyComposerModelSelection };
}

describe("useChatViewProviderSwitch session model lock", () => {
  it("rejects a locked same-provider model update before any draft or sticky mutation", async () => {
    const { hook, setComposerDraftModelSelection, setStickyComposerModelSelection } =
      await renderSwitch(true);
    try {
      await hook.result.current.onProviderModelSelect("cliProxy", "proxy-beta");
      expect(setComposerDraftModelSelection).not.toHaveBeenCalled();
      expect(setStickyComposerModelSelection).not.toHaveBeenCalled();
      expect(hook.result.current.pendingProviderSwitchConfirmation).toBeNull();
    } finally {
      await hook.unmount();
    }
  });

  it("keeps the existing different-provider branch confirmation while locked", async () => {
    const { hook, setComposerDraftModelSelection } = await renderSwitch(true);
    try {
      await hook.act(() => hook.result.current.onProviderModelSelect("codex", "gpt-5.5"));
      expect(setComposerDraftModelSelection).not.toHaveBeenCalled();
      expect(hook.result.current.pendingProviderSwitchConfirmation?.nextModelSelection).toEqual(
        expect.objectContaining({ provider: "codex" }),
      );
    } finally {
      await hook.unmount();
    }
  });

  it("records same-provider model updates when the session is not locked", async () => {
    const { hook, setComposerDraftModelSelection, setStickyComposerModelSelection } =
      await renderSwitch(false);
    try {
      await hook.act(() => hook.result.current.onProviderModelSelect("cliProxy", "proxy-beta"));
      const expected = expect.objectContaining({ provider: "cliProxy", model: "proxy-beta" });
      expect(setComposerDraftModelSelection).toHaveBeenCalledWith("thread-1", expected);
      expect(setStickyComposerModelSelection).toHaveBeenCalledWith(expected);
    } finally {
      await hook.unmount();
    }
  });
});
