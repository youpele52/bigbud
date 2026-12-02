import { describe, expect, it } from "vitest";
import {
  openTransferWorkspace,
  resolveEndpoint,
  transferReceiverRoot,
} from "./transferLane.session.ts";
import { makeResolvedTransferSpec } from "./transferResolvedSpec.ts";
import type { TransferAgentLane } from "./transferLane.ts";

it("binds the private staging root to the registered workspace scope and the exact transfer ID", async () => {
  const transferId = "1a".repeat(16);
  const destination = {
    kind: "workspace" as const,
    workspaceRoot: "/workspace A",
    executionTargetId: "ssh:target",
    relativePaths: ["."],
  };
  const session = await openTransferWorkspace(
    {} as TransferAgentLane,
    destination,
    transferId,
    "receiver",
    undefined,
    true,
  );
  const [scope] = session.relativePaths;
  expect(scope).toMatch(/^[a-f0-9]{32}$/u);
  const spec = makeResolvedTransferSpec({
    transferId,
    kind: "agent",
    sources: [{ kind: "local", paths: ["/source"] }],
    destination,
    direction: "upload",
    placement: "terminalStaging",
  });
  const root = `/remote/home/.bigbud/transfers/${scope}/${transferId}`;
  const receiverRoot = (path: string) =>
    transferReceiverRoot(session, spec, {
      type: "transferOpenResponse",
      value: {
        requestId: "open",
        transferId: Buffer.from(transferId, "hex"),
        errorCode: "",
        errorMessage: "",
        stagingRoot: Buffer.from(path),
      },
    });
  expect(receiverRoot(root)).toBe(root);
  for (const path of [
    "",
    "/workspace A",
    root.replace(transferId, "00".repeat(16)),
    root.replace(scope!, "other"),
    root.slice(1),
    `/../ignored${root}`,
    `/\n${root}`,
  ])
    expect(() => receiverRoot(path)).toThrow("private terminal staging");
});

describe("local transfer endpoint paths", () => {
  it("uses the exact granted local folder as a root receiver path", () => {
    expect(
      resolveEndpoint({ kind: "local", paths: ["/Users/test/Downloads"] }, "receiver"),
    ).toEqual({ root: "/Users/test/Downloads", relativePaths: [""] });
  });

  it("keeps local source paths relative to their common parent", () => {
    expect(
      resolveEndpoint(
        { kind: "local", paths: ["/Users/test/Downloads/a.txt", "/Users/test/Downloads/b.txt"] },
        "sender",
      ),
    ).toEqual({ root: "/Users/test/Downloads", relativePaths: ["a.txt", "b.txt"] });
  });
});
