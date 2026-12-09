import { describe, expect, it, vi } from "vitest";
import type { NextTurnWorkspace } from "@bigbud/contracts/workspace/nextTurnWorkspace.ts";
import type { WorktreeInventory } from "@bigbud/contracts/workspace/worktrees.ts";
import { resolveNextTurnWorkspaceForSend } from "./ChatView.sendTurn.workspace.ts";

const selected: NextTurnWorkspace = {
  cwd: "/repo/worktrees/feature",
  name: "feature",
  branch: "feature",
  repository: "/repo/.git",
  identity: "1:2",
  executionTargetId: "local",
};
const main = {
  cwd: "/repo",
  name: "repo",
  branch: "main",
  repository: selected.repository,
  identity: "1:1",
  executionTargetId: "local" as const,
};
const inventory: WorktreeInventory = {
  repository: selected.repository,
  checkoutPath: "/repo",
  local: true,
  linkedCount: 1,
  entries: [
    {
      ...main,
      path: main.cwd,
      head: "abc",
      main: true,
      bare: false,
      locked: null,
      prunable: null,
    },
    {
      ...selected,
      path: selected.cwd,
      head: "def",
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
  selection?: NextTurnWorkspace | undefined;
  inventory?: WorktreeInventory;
  messages?: Array<{ role: string }>;
  target?: string;
  worktreePath?: string | null;
  listInventory?: () => Promise<WorktreeInventory>;
}) =>
  resolveNextTurnWorkspaceForSend({
    ...(options && "selection" in options
      ? options.selection
        ? { selected: options.selection }
        : {}
      : { selected }),
    thread: {
      worktreePath:
        options && "worktreePath" in options ? (options.worktreePath ?? null) : thread.worktreePath,
      messages: options?.messages ?? thread.messages,
      ...(options?.target ? { workspaceExecutionTargetId: options.target } : {}),
    },
    project,
    listInventory: options?.listInventory ?? vi.fn(async () => options?.inventory ?? inventory),
  });

describe("next-turn workspace send resolution", () => {
  it("allows a live, verified local worktree", async () => {
    await expect(check()).resolves.toEqual({ issue: null, workspace: selected, recovered: false });
  });

  it("uses the current branch for the same verified worktree identity", async () => {
    const renamed = {
      ...inventory,
      entries: [inventory.entries[0]!, { ...inventory.entries[1]!, branch: "renamed" }],
    };
    await expect(check({ inventory: renamed })).resolves.toMatchObject({
      issue: null,
      workspace: { ...selected, branch: "renamed" },
    });
  });

  it("refuses a replaced path identity without discarding the desired selection", async () => {
    await expect(
      check({ selection: { ...selected, identity: "reused-directory" } }),
    ).resolves.toMatchObject({
      issue: expect.stringContaining("selected worktree identity changed"),
    });
  });

  it("recovers a removed selected worktree to the verified live main checkout", async () => {
    const removed = {
      ...inventory,
      selectedPath: selected.cwd,
      selectedPathMissing: true,
      entries: [inventory.entries[0]!],
    } as WorktreeInventory;
    await expect(check({ inventory: removed })).resolves.toEqual({
      issue: null,
      workspace: main,
      recovered: true,
    });
  });

  it("resolves main independently of the project's current linked checkout", async () => {
    const removed = {
      ...inventory,
      checkoutPath: "/repo/worktrees/current",
      selectedPath: selected.cwd,
      selectedPathMissing: true,
      entries: [inventory.entries[0]!],
    } as WorktreeInventory;
    await expect(check({ inventory: removed })).resolves.toMatchObject({
      issue: null,
      workspace: main,
      recovered: true,
    });
  });

  it("recovers confirmed missing paths that remain as prunable inventory rows", async () => {
    const missingRow = {
      ...inventory.entries[1]!,
      identity: undefined,
      prunable: "working tree not found",
    };
    const confirmedMissing = {
      ...inventory,
      selectedPath: selected.cwd,
      selectedPathMissing: true,
      entries: [inventory.entries[0]!, missingRow],
    } as WorktreeInventory;
    await expect(check({ inventory: confirmedMissing })).resolves.toMatchObject({
      issue: null,
      workspace: main,
      recovered: true,
    });
  });

  it("does not fall back for an unlisted path without confirmed missing evidence", async () => {
    const unlisted = { ...inventory, entries: [inventory.entries[0]!] };
    await expect(check({ inventory: unlisted })).resolves.toMatchObject({
      issue: expect.stringContaining("could not be verified as missing"),
      recovered: false,
    });
  });

  it("accepts a verified detached main checkout", async () => {
    const detachedMain = { ...main, branch: null };
    const detachedInventory = {
      ...inventory,
      selectedPath: selected.cwd,
      selectedPathMissing: true,
      entries: [
        {
          ...inventory.entries[0]!,
          ...detachedMain,
          path: detachedMain.cwd,
        },
      ],
    } as WorktreeInventory;
    await expect(check({ inventory: detachedInventory })).resolves.toMatchObject({
      issue: null,
      workspace: detachedMain,
      recovered: true,
    });
  });

  it("preserves remote legacy worktree sends without local inventory checks", async () => {
    const listInventory = vi.fn(async () => inventory);
    await expect(
      check({
        selection: undefined,
        worktreePath: selected.cwd,
        target: "ssh:host=test",
        listInventory,
      }),
    ).resolves.toMatchObject({ issue: null, workspace: undefined, recovered: false });
    expect(listInventory).not.toHaveBeenCalled();
  });

  it("recovers a removed legacy thread workspace without letting its path override main", async () => {
    const removed = {
      ...inventory,
      selectedPath: selected.cwd,
      selectedPathMissing: true,
      entries: [inventory.entries[0]!],
    } as WorktreeInventory;
    await expect(
      check({ selection: undefined, worktreePath: selected.cwd, inventory: removed }),
    ).resolves.toMatchObject({ issue: null, workspace: main, recovered: true });
  });

  it("does not fall back on transient errors, another repository, or a replaced path identity", async () => {
    await expect(
      check({ listInventory: async () => Promise.reject(new Error("offline")) }),
    ).resolves.toMatchObject({ issue: expect.stringContaining("Could not refresh") });
    await expect(
      check({
        selection: { ...selected, repository: "/other/.git" },
        inventory: { ...inventory, entries: [inventory.entries[0]!] },
      }),
    ).resolves.toMatchObject({ issue: expect.stringContaining("different repository") });
    const replaced = {
      ...inventory,
      entries: [inventory.entries[0]!, { ...inventory.entries[1]!, identity: "new-identity" }],
    };
    await expect(check({ inventory: replaced })).resolves.toMatchObject({
      issue: expect.stringContaining("selected worktree identity changed"),
    });
  });

  it("refuses unsupported remote workspaces without local fallback", async () => {
    await expect(
      check({ selection: { ...selected, executionTargetId: "ssh:host=test" } as never }),
    ).resolves.toMatchObject({ issue: expect.stringContaining("Nothing was run locally") });
    await expect(check({ target: "ssh:host=test" })).resolves.toMatchObject({
      issue: expect.stringContaining("remote execution target"),
    });
  });

  it("does not gate a verified workspace switch on prior chat history", async () => {
    await expect(check({ messages: [{ role: "user" }] })).resolves.toMatchObject({ issue: null });
    await expect(
      check({ messages: [{ role: "user" }, { role: "assistant" }] }),
    ).resolves.toMatchObject({ issue: null });
  });
});
