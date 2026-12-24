import type { ModelSelection, OrchestrationThread } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import { resolveExactDelegatedAcpEffort } from "./ProviderCommandReactorSessionOps.send.acpEffort.ts";

const resolution = (used: ModelSelection, configured: string, cancelled = false) => ({
  id: "choice:resolved",
  kind: "delegation.model-choice-resolved",
  createdAt: "2026-12-21T10:00:00.000Z",
  payload: {
    choiceId: "choice",
    requested: used,
    fallback: used,
    reason: null,
    used,
    outcome: "requested",
    resolvedBy: "server",
    effort: { requested: configured, reason: null, configured },
    ...(cancelled ? { cancelled: true } : {}),
  },
});

const thread = (
  used: ModelSelection,
  configured: string,
  options: { verified?: boolean; parent?: boolean; cancelled?: boolean } = {},
) =>
  ({
    parentThread: options.parent === false ? undefined : { threadId: "parent" },
    messages: [
      {
        id: "message-1",
        originSegments: [{ kind: "initialDelegation", verified: options.verified !== false }],
      },
    ],
    activities: [resolution(used, configured, options.cancelled)],
  }) as unknown as OrchestrationThread;

const resolve = (selection: ModelSelection, value: OrchestrationThread) =>
  resolveExactDelegatedAcpEffort({ thread: value, selection, requestMessageId: "message-1" });

describe("resolveExactDelegatedAcpEffort", () => {
  it.each(["antigravity", "cursor", "devin"] as const)(
    "returns the exact verified reasoning level for %s",
    (provider) => {
      const selection = { provider, model: "m", options: { reasoning: "high" } } as ModelSelection;
      expect(resolve(selection, thread(selection, "high"))).toBe("high");
    },
  );

  it("ignores non-ACP providers, mismatched levels and unverified or cancelled choices", () => {
    const antigravity = {
      provider: "antigravity",
      model: "m",
      options: { reasoning: "high" },
    } as ModelSelection;
    const codex = { provider: "codex", model: "m", options: { reasoningEffort: "high" } };
    expect(resolve(codex as ModelSelection, thread(codex as ModelSelection, "high"))).toBe(
      undefined,
    );
    expect(resolve(antigravity, thread(antigravity, "low"))).toBeUndefined();
    expect(resolve(antigravity, thread(antigravity, "high", { verified: false }))).toBeUndefined();
    expect(resolve(antigravity, thread(antigravity, "high", { parent: false }))).toBeUndefined();
    expect(resolve(antigravity, thread(antigravity, "high", { cancelled: true }))).toBeUndefined();
    expect(
      resolve(antigravity, thread({ ...antigravity, model: "other" } as ModelSelection, "high")),
    ).toBeUndefined();
  });
});
