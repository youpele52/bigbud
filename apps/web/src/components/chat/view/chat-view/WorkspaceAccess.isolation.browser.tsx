import "../../../../index.css";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import type { WorkspaceIsolationState } from "@bigbud/contracts/server/rpc.workspaceAccess.ts";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import {
  ComposerAttachmentMenu,
  WorkspaceReferenceContext,
} from "../../composer/ComposerAttachmentMenu";
import { deferred } from "../ChatView.sendTurn.browser-helpers";
import type { ChatViewBaseState } from "./chat-view-base-state.hooks";
import {
  rememberIsolation,
  isolationChoice,
  verifyIsolationForFirstSend,
} from "../ChatView.workspaceIsolation";
import { codexIsolationItem } from "./WorkspaceAccess.isolation";

const mocks = vi.hoisted(() => ({ read: vi.fn(), toast: vi.fn() }));
vi.mock("./WorkspaceAccess.hooks", () => ({ readWorkspaceAccessApi: mocks.read }));
vi.mock("../../../ui/toast", () => ({ toastManager: { add: mocks.toast } }));

const threadId = ThreadId.make("local-draft");
const base = {
  threadId,
  isLocalDraftThread: true,
  runtimeMode: "approval-required",
  activeProject: { id: "local" },
  activeThread: { id: threadId, projectId: "local", messages: [] },
  composerDraft: { shellMode: false, bootstrapSourceThreadId: null },
} as unknown as ChatViewBaseState;
const button = page.getByRole("button", { name: "Add attachments, agents, or skills" });
const toggle = page.getByRole("menuitemcheckbox", { name: /Isolated Codex session/ });
const available: WorkspaceIsolationState = { available: true, selected: false };

const referenceContext = { draft: true, entries: [], attach: vi.fn(), openCatalog: vi.fn() };

async function openMenu(provider: "codex" | "claudeAgent" | "copilot" = "codex") {
  await render(
    <WorkspaceReferenceContext.Provider value={referenceContext}>
      <ComposerAttachmentMenu
        isolationItem={codexIsolationItem(base, provider)}
        onAttachFiles={vi.fn()}
        onOpenReadDialog={vi.fn()}
        onCallAgent={vi.fn()}
        onUseSkill={vi.fn()}
      />
    </WorkspaceReferenceContext.Provider>,
  );
  expect(mocks.read).not.toHaveBeenCalled();
  await button.click();
  await expect.element(page.getByRole("menuitem", { name: "Add photos and files" })).toBeVisible();
}

afterEach(async () => {
  await cleanup();
  rememberIsolation(threadId, false);
  vi.resetAllMocks();
});

it("excludes unqualified providers, full access, remote, started and continued threads without querying the backend", () => {
  expect(codexIsolationItem(base, "cliProxy")).toBeNull();
  for (const changes of [
    { runtimeMode: "full-access" },
    { isLocalDraftThread: false },
    { activeProject: { ...base.activeProject, workspaceExecutionTargetId: "ssh:remote" } },
    { activeProject: { ...base.activeProject, providerRuntimeExecutionTargetId: "ssh:remote" } },
    { activeThread: { ...base.activeThread, executionTargetId: "ssh:remote" } },
    { activeThread: { ...base.activeThread, messages: [{}] } },
    { activeThread: { ...base.activeThread, session: {} } },
    { composerDraft: { ...base.composerDraft, bootstrapSourceThreadId: "source" } },
    { composerDraft: { ...base.composerDraft, shellMode: true } },
  ]) {
    expect(codexIsolationItem({ ...base, ...changes } as ChatViewBaseState, "codex")).toBeNull();
  }
  expect(mocks.read).not.toHaveBeenCalled();
});

it("leaves the existing menu alone without isolation capability", async () => {
  mocks.read.mockReturnValue({});
  await openMenu();
  await expect.element(toggle).not.toBeInTheDocument();
});

it("does not offer isolation when unavailable on the backend", async () => {
  const isolation = vi.fn(async () => ({ available: false, selected: false }));
  mocks.read.mockReturnValue({ isolation, selectIsolation: vi.fn() });
  await openMenu();
  expect(isolation).toHaveBeenCalledWith({ threadId });
  await expect.element(toggle).not.toBeInTheDocument();
});

it("waits for confirmation and sends only draft identity and explicit on/off selection", async () => {
  const selection = deferred<WorkspaceIsolationState>();
  const isolation = vi.fn(async () => available);
  const selectIsolation = vi
    .fn()
    .mockReturnValueOnce(selection.promise)
    .mockResolvedValue(available);
  mocks.read.mockReturnValue({ isolation, selectIsolation });
  await openMenu();
  expect(isolation).toHaveBeenCalledWith({ threadId });
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  expect(selectIsolation).toHaveBeenCalledWith({ threadId, selected: true });
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
  await expect.element(toggle).toHaveAttribute("aria-disabled", "true");
  selection.resolve({ ...available, selected: true });
  await expect.element(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  expect(selectIsolation).toHaveBeenLastCalledWith({ threadId, selected: false });
  await expect.element(toggle).toHaveAttribute("aria-checked", "false");
});

it("shows the previously selected state and warns when the server does not confirm a change", async () => {
  const selected = { ...available, selected: true };
  mocks.read.mockReturnValue({
    isolation: async () => selected,
    selectIsolation: async () => selected,
  });
  await openMenu();
  await expect.element(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect.element(toggle).not.toBeInTheDocument();
  expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ type: "warning" }));
});

for (const provider of ["claudeAgent", "copilot"] as const) {
  const name = provider === "copilot" ? "Copilot" : "Claude";
  it(`opts into ${name} only after exact provider confirmation and restores its draft fence`, async () => {
    const isolation = vi.fn(async () => ({ ...available, provider }));
    const selectIsolation = vi.fn(async () => ({ ...available, provider, selected: true }));
    const api = {
      isolation,
      selectIsolation,
      get: vi.fn(),
      subscribe: vi.fn(),
      revoke: vi.fn(),
      answer: vi.fn(),
    };
    mocks.read.mockReturnValue(api);
    await openMenu(provider);
    const item = page.getByRole("menuitemcheckbox", {
      name: new RegExp(`Isolated ${name} session`),
    });
    await expect.element(item).toHaveAttribute("aria-checked", "false");
    expect(isolation).toHaveBeenCalledWith({ threadId, provider });
    const catalog = page.getByRole("menuitem", { name: /Reference a project/ });
    await expect.element(catalog).not.toBeInTheDocument();
    await item.click();
    await expect.element(catalog).toBeVisible();
    await expect.element(item).toHaveAttribute("aria-checked", "true");
    expect(selectIsolation).toHaveBeenCalledWith({ threadId, provider, selected: true });
    expect(sessionStorage.getItem(`bigbud:workspace-isolation:${threadId}`)).toBe(provider);
    expect(await verifyIsolationForFirstSend(threadId, threadId, true, api, "codex")).toBe(false);
    expect(await verifyIsolationForFirstSend(threadId, threadId, true, api, provider)).toBe(true);
    expect(selectIsolation).toHaveBeenCalledTimes(2);
  });
  it(`keeps ${name} sends blocked after a lost toggle reply`, async () => {
    const api = {
      isolation: vi.fn(async () => ({ ...available, provider })),
      selectIsolation: vi.fn().mockRejectedValue(new Error("disconnected")),
      get: vi.fn(),
      subscribe: vi.fn(),
      revoke: vi.fn(),
      answer: vi.fn(),
    };
    mocks.read.mockReturnValue(api);
    await openMenu(provider);
    await page
      .getByRole("menuitemcheckbox", { name: new RegExp(`Isolated ${name} session`) })
      .click();
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalled());
    expect(isolationChoice(threadId)).toEqual({ provider, confirmed: false });
    expect(await verifyIsolationForFirstSend(threadId, threadId, true, api, provider)).toBe(false);
    expect(api.selectIsolation).toHaveBeenCalledOnce();
  });
}
it("never treats a legacy Codex-only reply as private provider capability", async () => {
  const selectIsolation = vi.fn();
  mocks.read.mockReturnValue({
    isolation: async () => ({ ...available, selected: true }),
    selectIsolation,
  });
  await openMenu("claudeAgent");
  await expect
    .element(page.getByRole("menuitemcheckbox", { name: /Isolated Claude/ }))
    .not.toBeInTheDocument();
  expect(selectIsolation).not.toHaveBeenCalled();
});

it("does not offer to replace a different provider's existing choice", async () => {
  rememberIsolation(threadId, true, "claudeAgent");
  const selectIsolation = vi.fn();
  mocks.read.mockReturnValue({
    isolation: async () => ({ available: false, selected: false, provider: "claudeAgent" }),
    selectIsolation,
  });
  await openMenu("copilot");
  await expect.element(page.getByText("Switch back to Claude to change isolation")).toBeVisible();
  await expect
    .element(page.getByRole("menuitemcheckbox", { name: /Isolated Copilot/ }))
    .not.toBeInTheDocument();
  expect(selectIsolation).not.toHaveBeenCalled();
});
