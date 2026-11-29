import { BUILT_IN_CHATS_PROJECT_ID, ThreadId } from "@bigbud/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  initialize: vi.fn(async () => {}),
  register: vi.fn(async (_input: { assertCurrent: () => void }) => {}),
  reconcile: vi.fn(),
  applyStickyState: vi.fn(),
}));
vi.mock("../lib/utils", () => ({ newThreadId: () => ThreadId.makeUnsafe("independent") }));
vi.mock("../stores/composer", () => ({
  useComposerDraftStore: { getState: () => ({ applyStickyState: mocks.applyStickyState }) },
}));
vi.mock("../stores/ownership/ownershipLedger", () => ({ registerDraftOwnership: mocks.register }));
vi.mock("../stores/ownership/ownershipLedger.reconcile", () => ({
  initializeOwnershipFromComposer: mocks.initialize,
  reconcileComposerFromOwnershipLedger: mocks.reconcile,
}));
import { startIndependentStartupDraft } from "./-__root.startup-fresh-draft";

beforeEach(() => vi.clearAllMocks());

describe("independent startup fallback", () => {
  it("adds an unbound Chats draft without replacing the existing project draft", async () => {
    const navigate = vi.fn(async () => {});
    await startIndependentStartupDraft({ isCurrent: () => true, navigate });
    expect(mocks.register).toHaveBeenCalledWith(
      expect.objectContaining({
        bindProject: false,
        threadId: "independent",
        draft: expect.objectContaining({
          projectId: BUILT_IN_CHATS_PROJECT_ID,
          worktreePath: null,
        }),
      }),
    );
    expect(navigate).toHaveBeenCalledWith("independent");
  });

  it("does not create a draft after navigation invalidates the run", async () => {
    const navigate = vi.fn(async () => {});
    await startIndependentStartupDraft({ isCurrent: () => false, navigate });
    expect(mocks.register).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });
});
