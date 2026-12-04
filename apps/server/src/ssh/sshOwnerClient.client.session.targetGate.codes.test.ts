import { describe, expect, it } from "vitest";

import {
  isTemplateMutation,
  TEMPLATE_ACTION_TAGS,
} from "../git/Layers/GitCore.ssh.owner.templates.ts";
import {
  gitReadActionsForTest,
  isReplaySafe,
} from "./sshOwnerClient.client.session.targetGate.codes.ts";

describe("replay-safe classification", () => {
  it("lists only Git actions that are reads (never a template mutation or an index change)", () => {
    for (const action of gitReadActionsForTest()) {
      expect(isTemplateMutation(action)).toBe(false);
      expect(["restoreTrackedPaths", "cleanUntrackedPaths", "stagePaths"]).not.toContain(action);
    }
    // Every template mutation is unsafe to resend.
    for (const action of Object.keys(TEMPLATE_ACTION_TAGS).filter(isTemplateMutation))
      expect(isReplaySafe({ kind: "proofWorkspaceGit", action } as never)).toBe(false);
  });

  it("never replays a file stream lease across an ambiguous dispatch", () => {
    for (const kind of ["streamOpen", "streamClose"] as const) {
      expect(
        isReplaySafe({
          kind: "proofWorkspaceRead",
          workspaceRoot: "/project",
          relativePath: "image.png",
          read: { kind, lease: new Uint8Array(32) },
        }),
      ).toBe(false);
    }
  });

  it("classifies the upstream lookup as a replay-safe read, not a mutation", () => {
    expect(isReplaySafe({ kind: "proofWorkspaceGit", action: "upstreamRef" } as never)).toBe(true);
    expect(isTemplateMutation("upstreamRef")).toBe(false);
  });

  it("treats terminal input, writes and unknown verbs as unsafe", () => {
    for (const kind of ["proofTerminalInput", "proofWorkspaceWrite", "openProofTerminal", "nope"])
      expect(isReplaySafe({ kind } as never)).toBe(false);
    expect(isReplaySafe({ kind: "listFolders" })).toBe(true);
  });
});
