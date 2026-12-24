import type * as EffectAcpSchema from "effect-acp/schema";
import { describe, expect, it } from "vitest";

import {
  antigravityApprovalDetail,
  antigravityPermissionQuestion,
  antigravityPermissionQuestionReply,
  antigravityPermissionReply,
  antigravityPolicyReply,
  isAntigravityQuestionPermissionRequest,
} from "./AntigravityProtocol.permissions.ts";

const OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "deny", name: "Deny", kind: "reject_once" },
] as const;

const LONG = `npm run build -- ${"x".repeat(9_000)}`;

const request = (toolCall: Record<string, unknown>, options: ReadonlyArray<unknown> = OPTIONS) =>
  ({ sessionId: "s", toolCall, options }) as unknown as EffectAcpSchema.RequestPermissionRequest;

const runCommand = request({
  toolCallId: "call_1",
  kind: "execute",
  title: "npm run build",
  rawInput: { CommandLine: LONG, toolSummary: "Run build" },
});

describe("Antigravity permission replies (G6)", () => {
  it("returns the agent's opaque option ids, chosen by kind", () => {
    expect(antigravityPermissionReply(runCommand, "accept")).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(antigravityPermissionReply(runCommand, "acceptForSession")).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    expect(antigravityPermissionReply(runCommand, "decline")).toEqual({
      outcome: { outcome: "selected", optionId: "deny" },
    });
    expect(antigravityPermissionReply(runCommand, "cancel")).toEqual({
      outcome: { outcome: "cancelled" },
    });
  });

  it("never sends allow_always, even when offered", () => {
    const withAlways = request({ toolCallId: "c", kind: "edit" }, [
      { optionId: "always", name: "Always", kind: "allow_always" },
      ...OPTIONS,
    ]);
    expect(antigravityPolicyReply(withAlways, "allow")).toEqual({
      outcome: { outcome: "selected", optionId: "allow" },
    });
    const alwaysOnly = request({ toolCallId: "c" }, [
      { optionId: "always", name: "Always", kind: "allow_always" },
    ]);
    expect(antigravityPolicyReply(alwaysOnly, "allow")).toBeUndefined();
    expect(antigravityPermissionReply(alwaysOnly, "accept")).toEqual({
      outcome: { outcome: "cancelled" },
    });
  });

  it("maps policy dispositions", () => {
    expect(antigravityPolicyReply(runCommand, "deny")).toEqual({
      outcome: { outcome: "selected", optionId: "deny" },
    });
    expect(antigravityPolicyReply(runCommand, "ask")).toBeUndefined();
  });
});

describe("Antigravity approval presentation", () => {
  it("shows the full command, untruncated", () => {
    expect(antigravityApprovalDetail(runCommand)).toBe(LONG);
  });

  it("shows the edited or read path", () => {
    expect(
      antigravityApprovalDetail(
        request({ toolCallId: "c", kind: "edit", locations: [{ path: "/w/a.ts" }] }),
      ),
    ).toBe("/w/a.ts");
    expect(
      antigravityApprovalDetail(
        request({ toolCallId: "c", kind: "read", rawInput: { AbsolutePath: "/w/b.ts" } }),
      ),
    ).toBe("Read /w/b.ts");
    expect(antigravityApprovalDetail(request({ toolCallId: "c", kind: "other" }))).toBeUndefined();
  });
});

describe("Antigravity interaction_ requests (defensive)", () => {
  const question = request({ toolCallId: "interaction_7", title: "Proceed?" }, [
    { optionId: "o1", name: "Yes", kind: "allow_once" },
    { optionId: "o2", name: "No", kind: "reject_once" },
  ]);

  it("becomes single-choice input, not an approval", () => {
    expect(isAntigravityQuestionPermissionRequest(question)).toBe(true);
    expect(isAntigravityQuestionPermissionRequest(runCommand)).toBe(false);
    expect(antigravityPermissionQuestion(question)).toMatchObject({
      id: "interaction_7",
      question: "Proceed?",
      multiSelect: false,
      options: [
        { id: "o1", label: "Yes" },
        { id: "o2", label: "No" },
      ],
    });
  });

  it("answers by option id or unique label, else cancels", () => {
    expect(antigravityPermissionQuestionReply(question, { interaction_7: "o2" })).toEqual({
      outcome: { outcome: "selected", optionId: "o2" },
    });
    expect(antigravityPermissionQuestionReply(question, { interaction_7: "Yes" })).toEqual({
      outcome: { outcome: "selected", optionId: "o1" },
    });
    expect(antigravityPermissionQuestionReply(question, {})).toEqual({
      outcome: { outcome: "cancelled" },
    });
  });
});
