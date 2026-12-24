import { ApprovalRequestId, type ProviderApprovalDecision } from "@bigbud/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect } from "effect";
import type * as EffectAcpSchema from "effect-acp/schema";

import {
  type PendingApproval,
  type PendingUserInput,
  settlePendingApprovalsAsCancelled,
  settlePendingUserInputsAsEmptyAnswers,
} from "./acpPendingRequests.ts";
import {
  selectAcpPermissionOptionId,
  selectAutoApprovedPermissionOption,
} from "./acpPermissionOptions.ts";
import { findModeByAliases, isPlanMode, normalizeModeSearchText } from "./acpSessionModes.ts";

type Options = Pick<EffectAcpSchema.RequestPermissionRequest, "options">;
const request = (options: Options["options"]): Options => ({ options });

const standard = request([
  { optionId: "allow-once", kind: "allow_once", name: "Allow once" },
  { optionId: "allow-always", kind: "allow_always", name: "Always" },
  { optionId: "reject-once", kind: "reject_once", name: "Reject" },
]);
const shortIds = request([
  { optionId: "allow", kind: "allow_once", name: "Allow" },
  { optionId: "deny", kind: "reject_once", name: "Deny" },
]);

describe("acpSessionModes", () => {
  const modes = [
    { id: "chat", name: "Chat" },
    { id: "m2", name: "Architect", description: "Plan first" },
  ];

  it("prefers exact id or name matches over partial ones", () => {
    assert.equal(findModeByAliases(modes, ["architect"])?.id, "m2");
    assert.equal(findModeByAliases(modes, ["chat", "plan"])?.id, "chat");
  });

  it("falls back to a partial match on the normalized description", () => {
    assert.equal(findModeByAliases(modes, ["plan"])?.id, "m2");
    assert.equal(findModeByAliases(modes, ["nothing"]), undefined);
    assert.equal(normalizeModeSearchText(modes[1]!), "m2 architect plan first");
  });

  it("detects plan modes", () => {
    assert.isTrue(isPlanMode({ id: "plan", name: "Plan" }));
    assert.isFalse(isPlanMode({ id: "code", name: "Code" }));
  });
});

describe("selectAcpPermissionOptionId", () => {
  it("selects standard ids by kind", () => {
    assert.deepEqual(selectAcpPermissionOptionId(standard, "allow_once"), {
      _tag: "selected",
      optionId: "allow-once",
    });
    assert.deepEqual(selectAcpPermissionOptionId(standard, "allow_always"), {
      _tag: "selected",
      optionId: "allow-always",
    });
    assert.deepEqual(selectAcpPermissionOptionId(standard, "reject_once"), {
      _tag: "selected",
      optionId: "reject-once",
    });
  });

  it("selects allow/deny ids by kind", () => {
    assert.deepEqual(selectAcpPermissionOptionId(shortIds, "allow_once"), {
      _tag: "selected",
      optionId: "allow",
    });
    assert.deepEqual(selectAcpPermissionOptionId(shortIds, "reject_once"), {
      _tag: "selected",
      optionId: "deny",
    });
  });

  it("reports a missing kind", () => {
    assert.deepEqual(selectAcpPermissionOptionId(shortIds, "allow_always"), {
      _tag: "missing",
      kind: "allow_always",
    });
  });
});

describe("selectAutoApprovedPermissionOption", () => {
  it("prefers allow_always by default", () => {
    assert.equal(selectAutoApprovedPermissionOption(standard), "allow-always");
    assert.equal(selectAutoApprovedPermissionOption(shortIds), "allow");
  });

  it("picks allow_once only when asked", () => {
    assert.equal(selectAutoApprovedPermissionOption(standard, "allow-once-only"), "allow-once");
    const alwaysOnly = request([{ optionId: "always", kind: "allow_always", name: "Always" }]);
    assert.equal(selectAutoApprovedPermissionOption(alwaysOnly, "allow-once-only"), undefined);
  });
});

describe("acpPendingRequests", () => {
  it.effect("settles approvals as cancelled and user inputs as empty answers", () =>
    Effect.gen(function* () {
      const decision = yield* Deferred.make<ProviderApprovalDecision>();
      const approvals = new Map<ApprovalRequestId, PendingApproval>([
        [ApprovalRequestId.make("a"), { decision, kind: "tool" }],
      ]);
      const answers = yield* Deferred.make<Record<string, unknown>>();
      const inputs = new Map<ApprovalRequestId, PendingUserInput>([
        [ApprovalRequestId.make("b"), { answers }],
      ]);

      yield* settlePendingApprovalsAsCancelled(approvals);
      yield* settlePendingUserInputsAsEmptyAnswers(inputs);

      assert.equal(yield* Deferred.await(decision), "cancel");
      assert.deepEqual(yield* Deferred.await(answers), {});
    }),
  );
});
