import { describe, expect, it, vi } from "vitest";
import type { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import type { WorktreeInventory } from "@bigbud/contracts/workspace/worktrees.ts";
import { nextTurnWorkspaceSendIssue } from "./ChatView.sendTurn.workspace.ts";

const selected: NextTurnWorkspace = {
  cwd: "/repo/worktrees/feature",
  name: "feature",
  branch: "feature",
  repository: "/repo/.git",
  identity: "1:2",
  executionTargetId: "local",
};
const inventory: WorktreeInventory = {
  repository: selected.repository,
  checkoutPath: "/repo",
  local: true,
  linkedCount: 1,
  entries: [
    {
      ...selected,
      path: selected.cwd,
      head: "abc",
      main: false,
      bare: false,
      locked: null,
      prunable: null,
    },
  ],
};
const project = { cwd: "/repo" };
const thread = { worktreePath: null, messages: [] };

const check = (options?: {
  selection?: NextTurnWorkspace;
  inventory?: WorktreeInventory;
  provider?: string;
  messages?: Array<{ role: string }>;
  target?: string;
}) =>
  nextTurnWorkspaceSendIssue({
    selected: options?.selection ?? selected,
    thread: {
      worktreePath: null,
      messages: options?.messages ?? thread.messages,
      ...(options?.target ? { workspaceExecutionTargetId: options.target } : {}),
    },
    project,
    provider: options?.provider ?? "claudeAgent",
    listInventory: vi.fn(async () => options?.inventory ?? inventory),
  });

describe("next-turn workspace send gate", () => {
  it("allows a live, verified local worktree", async () => {
    await expect(check()).resolves.toBeNull();
  });

  it("refuses stale identity or branch snapshots before changing the draft", async () => {
    await expect(check({ selection: { ...selected, branch: "old-branch" } })).resolves.toContain(
      "selected worktree changed",
    );
    await expect(
      check({ selection: { ...selected, identity: "reused-directory" } }),
    ).resolves.toContain("selected worktree changed");
  });

  it("refuses unsupported remote workspaces without local fallback", async () => {
    await expect(
      check({ selection: { ...selected, executionTargetId: "ssh:host=test" } as never }),
    ).resolves.toContain("Nothing was run locally");
    await expect(check({ target: "ssh:host=test" })).resolves.toContain("remote execution target");
  });

  it("keeps native-history chats at their original workspace", async () => {
    await expect(
      check({ provider: "opencodeV2", messages: [{ role: "user" }] }),
    ).resolves.toContain("start a new chat");
  });
});
