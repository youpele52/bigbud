import { ThreadId } from "@bigbud/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { initialize, getDraftThread } = vi.hoisted(() => ({
  initialize: vi.fn(async () => undefined),
  getDraftThread: vi.fn(),
}));
vi.mock("../stores/ownership/ownershipLedger.reconcile", () => ({
  initializeOwnershipFromComposer: initialize,
}));
vi.mock("../stores/composer", () => ({
  useComposerDraftStore: { getState: () => ({ getDraftThread }) },
}));

import {
  resolveRootRestorationCandidates,
  validateStartupRestorationCandidate,
} from "./-__root.startup-restoration";

const threadId = ThreadId.makeUnsafe("draft-1");
const candidate = resolveRootRestorationCandidates({
  bootstrapProjectId: null,
  bootstrapThreadId: null,
  persistedThreadId: threadId,
})[0]!;

beforeEach(() => {
  initialize.mockReset().mockResolvedValue(undefined);
  getDraftThread.mockReset();
});

describe("startup draft restoration", () => {
  it("restores a ledger-confirmed draft with absent canonical ownership", async () => {
    getDraftThread.mockReturnValue({ projectId: "project" });
    const resolveThreadOwnership = vi.fn(async () => ({ status: "absent", threadId }) as never);
    await expect(
      validateStartupRestorationCandidate({
        api: { orchestration: { resolveThreadOwnership } } as never,
        candidate,
      }),
    ).resolves.toBe("valid");
    expect(initialize).toHaveBeenCalledWith({ scope: "main" });
    expect(getDraftThread).toHaveBeenCalledWith(threadId);
  });

  it("treats a missing draft as stale only after ledger reconciliation", async () => {
    getDraftThread.mockReturnValue(null);
    const resolveThreadOwnership = vi.fn(async () => ({ status: "absent", threadId }) as never);
    await expect(
      validateStartupRestorationCandidate({
        api: { orchestration: { resolveThreadOwnership } } as never,
        candidate,
      }),
    ).resolves.toBe("stale");
  });

  it("does not treat unavailable ownership as a reusable draft", async () => {
    getDraftThread.mockReturnValue({ projectId: "project" });
    const resolveThreadOwnership = vi.fn(
      async () => ({ status: "unavailable", threadId }) as never,
    );
    await expect(
      validateStartupRestorationCandidate({
        api: { orchestration: { resolveThreadOwnership } } as never,
        candidate,
      }),
    ).resolves.toBe("unavailable");
    expect(initialize).not.toHaveBeenCalled();
  });

  it("retains the candidate when the ledger cannot be read", async () => {
    initialize.mockRejectedValue(new Error("unavailable"));
    const resolveThreadOwnership = vi.fn(async () => ({ status: "absent", threadId }) as never);
    await expect(
      validateStartupRestorationCandidate({
        api: { orchestration: { resolveThreadOwnership } } as never,
        candidate,
      }),
    ).resolves.toBe("unavailable");
  });
});
