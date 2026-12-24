import "../../../../index.css";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import { ComposerAttachmentMenu } from "../../composer/ComposerAttachmentMenu";
import { rememberIsolation } from "../ChatView.workspaceIsolation";
import type { ChatViewBaseState } from "./chat-view-base-state.hooks";
import { WorkspaceAccess } from "./WorkspaceAccess";
import { codexIsolationItem } from "./WorkspaceAccess.isolation";

const mocks = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("./WorkspaceAccess.hooks", async (original) => ({
  ...(await original<typeof import("./WorkspaceAccess.hooks")>()),
  readWorkspaceAccessApi: mocks.read,
}));
vi.mock("~/rpc/wsConnectionState", async (original) => ({
  ...(await original<typeof import("~/rpc/wsConnectionState")>()),
  useWsConnectionStatus: () => ({ phase: "connected" }),
}));
const threadId = ThreadId.make("new-isolated");
const local = { choiceId: "one", hostLabel: "This computer", name: "Twin", path: "/work/twin" };
const remote = { ...local, choiceId: "two", hostLabel: "SSH · builder" };
const entry = {
  name: remote.name,
  path: remote.path,
  entryKind: "directory",
  workspace: {
    kind: "project",
    destinationId: "catalog:opaque",
    hostId: "machine",
    hostLabel: remote.hostLabel,
  },
};
const button = page.getByRole("button", { name: "Add attachments, agents, or skills" });
const choose = page.getByRole("menuitem", { name: /Reference a project/ });
const remoteButton = page.getByRole("button", { name: /SSH · builder · Twin/ });

async function draft(selected: boolean) {
  const add = vi.fn();
  const base = {
    threadId,
    isLocalDraftThread: true,
    runtimeMode: "approval-required",
    activeProject: { id: "local" },
    activeThread: { id: threadId, projectId: "local", messages: [] },
    composerDraft: { shellMode: false, bootstrapSourceThreadId: null },
    composerFilesRef: { current: [] },
    composerImages: [],
    addComposerFile: add,
  } as unknown as ChatViewBaseState;
  const api = {
    isolation: vi.fn(async () => ({ available: true, selected })),
    selectIsolation: vi.fn(async () => ({ available: true, selected: true })),
    catalog: vi.fn(async ({ query }: { query: string }) => ({
      threadId,
      choices: query === "none" ? [] : [local, remote],
      truncated: !query,
    })),
    selectPath: vi.fn(),
    selectProject: vi.fn(async () => ({ threadId, entry })),
    get: vi.fn(),
    subscribe: vi.fn(),
  };
  mocks.read.mockReturnValue(api);
  const focus = vi.fn();
  await render(
    <WorkspaceAccess base={base} focus={focus}>
      <ComposerAttachmentMenu
        isolationItem={codexIsolationItem(base, "codex")}
        onAttachFiles={vi.fn()}
        onOpenReadDialog={vi.fn()}
        onCallAgent={vi.fn()}
        onUseSkill={vi.fn()}
      />
    </WorkspaceAccess>,
  );
  expect(api.get).not.toHaveBeenCalled();
  expect(api.subscribe).not.toHaveBeenCalled();
  await button.click();
  return { api, add, focus };
}
afterEach(async () => {
  await cleanup();
  rememberIsolation(threadId, false);
  vi.resetAllMocks();
});

it("attaches only a server-selected host-aware project chip on a taskless isolated draft", async () => {
  const { api, add, focus } = await draft(false);
  const toggle = page.getByRole("menuitemcheckbox", { name: /Isolated Codex session/ });
  await expect.element(toggle).toBeVisible();
  await expect.element(choose).not.toBeInTheDocument();
  expect(api.catalog).not.toHaveBeenCalled();
  await toggle.click();
  await choose.click();
  await expect.element(page.getByRole("button", { name: /This computer · Twin/ })).toBeVisible();
  await expect.element(page.getByText(/More projects may match/)).toBeVisible();
  expect(api.catalog).toHaveBeenCalledWith({ threadId, query: "" });
  await remoteButton.click();
  expect(api.selectProject).toHaveBeenCalledWith({ threadId, choiceId: "two" });
  expect(add).toHaveBeenCalledWith(
    expect.objectContaining({
      workspace: entry.workspace,
      filePath: entry.path,
      entryKind: "directory",
      attachmentMode: "path-reference",
      file: null,
      sizeBytes: 0,
    }),
  );
  expect(focus).toHaveBeenCalledOnce();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

it("filters bounded results and refuses a changed selection", async () => {
  const { api, add } = await draft(true);
  await choose.click();
  const search = page.getByRole("textbox", { name: "Search projects" });
  await search.fill("none");
  await expect.element(page.getByText("No available projects match.")).toBeVisible();
  expect(api.catalog).toHaveBeenLastCalledWith({ threadId, query: "none" });
  await search.fill("twin");
  api.selectProject.mockResolvedValueOnce({ threadId, entry: { ...entry, path: "/other" } });
  await remoteButton.click();
  await expect
    .element(
      page.getByText("That project changed or is no longer available. Refresh to choose again."),
    )
    .toBeVisible();
  expect(add).not.toHaveBeenCalled();
});

it.each(["project file", "worktree file", "worktree"])(
  "keeps the selected host on a %s chip",
  async (kind) => {
    const { api, add } = await draft(true);
    const tree = kind !== "project file";
    const file = kind !== "worktree";
    const path = (tree ? "/work/feature" : remote.path) + (file ? "/src/main.ts" : "");
    const workspace = { ...entry.workspace, kind: tree ? "worktree" : "path" };
    api.selectProject.mockResolvedValueOnce({
      threadId,
      entry: {
        ...entry,
        path,
        workspace,
        name: file ? "main.ts" : entry.name,
        entryKind: file ? "file" : "directory",
      },
    });
    await choose.click();
    await page.getByText("Reference a file or existing worktree").click();
    if (tree)
      await page.getByRole("textbox", { name: "Existing worktree path" }).fill("/work/feature");
    if (file)
      await page
        .getByRole("textbox", { name: "File relative to project or worktree" })
        .fill("src/main.ts");
    await remoteButton.click();
    expect(api.selectProject).toHaveBeenCalledWith({
      threadId,
      choiceId: "two",
      ...(tree ? { worktreePath: "/work/feature" } : {}),
      ...(file ? { relativeFile: "src/main.ts" } : {}),
    });
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace,
        filePath: path,
        entryKind: file ? "file" : "directory",
        attachmentMode: "path-reference",
        file: null,
      }),
    );
  },
);

it.each(["file", "directory"])(
  "selects an unregistered remote %s without a local fallback",
  async (entryKind) => {
    const { api, add } = await draft(true);
    const path = "/unregistered/target";
    const result = {
      threadId,
      entry: {
        ...entry,
        name: "target",
        path,
        entryKind,
        workspace: { ...entry.workspace, kind: "path" },
      },
    };
    api.selectPath
      .mockResolvedValueOnce({
        ...result,
        entry: {
          ...result.entry,
          workspace: { ...result.entry.workspace, hostLabel: "This computer" },
        },
      })
      .mockResolvedValueOnce(result);
    await choose.click();
    await page.getByRole("button", { name: "Enter an absolute file or folder path" }).click();
    await page.getByRole("button", { name: "Saved SSH host" }).click();
    if (entryKind === "directory")
      await page.getByRole("button", { name: "Folder", exact: true }).click();
    await page.getByRole("textbox", { name: "Absolute path" }).fill(path);
    const submit = page.getByRole("button", { name: "Verify and attach" });
    await expect.element(submit).toBeDisabled();
    await page.getByRole("textbox", { name: "Saved host alias" }).fill("builder");
    await submit.click();
    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(add).not.toHaveBeenCalled();
    await submit.click();
    expect(api.selectPath).toHaveBeenCalledWith({
      threadId,
      path,
      entryKind,
      target: { type: "remote", alias: "builder" },
    });
    expect(add).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        filePath: path,
        entryKind,
        file: null,
        workspace: result.entry.workspace,
      }),
    );
    expect(api.selectProject).not.toHaveBeenCalled();
  },
);
