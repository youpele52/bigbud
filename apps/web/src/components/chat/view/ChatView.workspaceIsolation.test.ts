import { ThreadId } from "@bigbud/contracts/core/baseSchemas.ts";
import { afterEach, expect, it, vi } from "vitest";
import {
  isolationChoice,
  restoreIsolationChoice,
  isolationMatches,
  lockDraftIsolation,
  markIsolationSaving,
  rememberIsolation,
  verifyIsolationForFirstSend,
} from "./ChatView.workspaceIsolation";

const draft = ThreadId.make("local-draft");
const other = ThreadId.make("different");
const selectIsolation = vi.fn(async () => ({ available: true, selected: true }));
const api = {
  selectIsolation,
  isolation: vi.fn(),
  get: vi.fn(),
  subscribe: vi.fn(),
  revoke: vi.fn(),
  answer: vi.fn(),
};
afterEach(() => {
  rememberIsolation(draft, false);
  markIsolationSaving(draft, false);
  vi.clearAllMocks();
});
it("does not contact the backend for unselected drafts", async () => {
  expect(await verifyIsolationForFirstSend(draft, draft, false, undefined)).toBe(true);
  expect(selectIsolation).not.toHaveBeenCalled();
});
it("blocks a delayed or mismatched first send until the exact draft is confirmed", async () => {
  rememberIsolation(draft, true);
  markIsolationSaving(draft, true);
  expect(await verifyIsolationForFirstSend(draft, draft, true, api)).toBe(false);
  markIsolationSaving(draft, false);
  expect(await verifyIsolationForFirstSend(draft, other, true, api)).toBe(false);
  expect(await verifyIsolationForFirstSend(draft, draft, false, api)).toBe(false);
  expect(await verifyIsolationForFirstSend(draft, draft, true, undefined)).toBe(false);
  expect(selectIsolation).not.toHaveBeenCalled();
  selectIsolation.mockRejectedValueOnce(new Error("disconnected"));
  expect(await verifyIsolationForFirstSend(draft, draft, true, api)).toBe(false);
  expect(await verifyIsolationForFirstSend(draft, draft, true, api)).toBe(true);
  expect(selectIsolation).toHaveBeenLastCalledWith({ threadId: draft, selected: true });
});

it.each(["claudeAgent", "copilot", "pi"] as const)(
  "keeps %s provider identity through reload and fails closed on legacy replies",
  async (provider) => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => provider,
      removeItem: vi.fn(),
      setItem: vi.fn(),
    });
    try {
      expect(isolationChoice(draft)).toEqual({ provider, confirmed: true });
      expect(isolationMatches(draft, "codex", true)).toBe(false);
      expect(isolationMatches(draft, provider, false)).toBe(false);
      expect(await verifyIsolationForFirstSend(draft, draft, true, api, provider)).toBe(false);
      expect(selectIsolation).toHaveBeenLastCalledWith({
        threadId: draft,
        selected: true,
        provider,
      });
      const wrong = {
        ...api,
        selectIsolation: vi.fn(async () => ({
          available: true,
          provider: "codex" as const,
          selected: true,
        })),
      };
      expect(await verifyIsolationForFirstSend(draft, draft, true, wrong, provider)).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
it("does not race an isolation toggle against an in-flight first dispatch", () => {
  const release = lockDraftIsolation(draft);
  expect(release).not.toBeNull();
  expect(markIsolationSaving(draft, true)).toBe(false);
  expect(lockDraftIsolation(draft)).toBeNull();
  release?.();
  expect(markIsolationSaving(draft, true)).toBe(true);
  expect(lockDraftIsolation(draft)).toBeNull();
});

it("restores private Copilot setup only for an exact established session, never a draft or another provider", async () => {
  for (const reply of [
    { provider: "copilot", selected: true },
    { provider: "codex", selected: true, established: true },
    { provider: "copilot", selected: false, established: true },
  ]) {
    api.isolation.mockResolvedValueOnce(reply);
    await restoreIsolationChoice(draft, "copilot", api);
    expect(isolationChoice(draft)).toBeUndefined();
  }
  api.isolation.mockResolvedValueOnce({ provider: "copilot", selected: true, established: true });
  await restoreIsolationChoice(draft, "copilot", api);
  expect(isolationChoice(draft)).toEqual({ provider: "copilot", confirmed: true });
});
