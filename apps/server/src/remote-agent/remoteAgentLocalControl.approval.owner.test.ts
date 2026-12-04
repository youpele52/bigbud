import { afterEach, expect, it, vi } from "vitest";

const ownerExec = vi.hoisted(() => ({
  calls: [] as Array<{ readonly target: string; readonly op: unknown }>,
  stdout: "absent",
  fail: undefined as Error | undefined,
}));

// The production approval read (no injected runner) must reach the live SSH owner's fixed
// `readOnlyStatus` template; there is no TypeScript SSH fallback (FL D4 / U25).
vi.mock("./remoteAgentControl.owner.ts", () => ({
  makeRemoteAgentOwnerExec: (_dependencies: unknown, target: string) => async (op: unknown) => {
    ownerExec.calls.push({ target, op });
    if (ownerExec.fail) throw ownerExec.fail;
    return { stdout: ownerExec.stdout, stderr: "", code: 0 };
  },
}));

const { readRemoteAgentApprovalEvidence } = await import("./remoteAgentLocalControl.approval.ts");

afterEach(() => {
  ownerExec.calls.length = 0;
  ownerExec.stdout = "absent";
  ownerExec.fail = undefined;
});

it("reads approval evidence through the SSH owner's read-only status template", async () => {
  await expect(readRemoteAgentApprovalEvidence("ssh:fixture")).resolves.toEqual({
    approved: false,
    unreadable: false,
  });
  expect(ownerExec.calls).toEqual([{ target: "ssh:fixture", op: { kind: "readOnlyStatus" } }]);
});

it("reports an owner refusal as unreadable evidence instead of falling back", async () => {
  ownerExec.fail = new Error("The SSH owner is not running. Nothing was sent to the host.");
  await expect(readRemoteAgentApprovalEvidence("ssh:fixture")).resolves.toEqual({
    approved: false,
    unreadable: true,
  });
  expect(ownerExec.calls).toHaveLength(1);
});
