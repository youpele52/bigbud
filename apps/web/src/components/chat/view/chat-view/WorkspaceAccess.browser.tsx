import "../../../../index.css";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";
import type { WorkspaceAccessApi, WorkspaceAccessSnapshot } from "~/rpc/workspaceAccess";
import { UserFileReferenceChips } from "../../messages/MessagesTimeline.userAttachments";
import {
  ComposerAttachmentMenu,
  WorkspaceReferenceContext,
} from "../../composer/ComposerAttachmentMenu";
import { deferred } from "../ChatView.sendTurn.browser-helpers";
import { WorkspaceAccessPanel } from "./WorkspaceAccess";
import { useWorkspaceAccess } from "./WorkspaceAccess.hooks";

const copy = vi.hoisted(() => vi.fn(async (_text: string) => {}));
vi.mock("~/lib/clipboard/copyText", () => ({ copyTextToClipboard: copy }));

const threadId = ThreadId.make("thread-a");
const ref = { threadId, taskId: "task", revision: 3 };
const target = { operation: "edit", hostIdentity: "other-host", path: "/external/repo" };
const empty: WorkspaceAccessSnapshot = { threadId, task: null, activities: [] };
const active: WorkspaceAccessSnapshot = {
  threadId,
  task: { ...ref, status: "active", grants: [{ ...target, scope: "subtree" }] },
  activities: [{ ...target, invocationId: "edit-1", status: "unknown" }],
};

function Harness({ api, connecting = false }: { api?: WorkspaceAccessApi; connecting?: boolean }) {
  const state = useWorkspaceAccess(api, threadId, connecting);
  return <WorkspaceAccessPanel state={state} connecting={connecting} />;
}

function adapter(snapshot: WorkspaceAccessSnapshot): WorkspaceAccessApi {
  return {
    get: async () => snapshot,
    subscribe: () => () => {},
    revoke: vi.fn(async () => empty),
    answer: vi.fn(async () => active),
  };
}

it("shows bounded copy progress and revokes the exact active task on cancellation", async () => {
  const api = adapter({
    ...active,
    activities: [
      {
        ...target,
        operation: "Copy to new file",
        invocationId: "copy",
        status: "dispatched",
        progress: { bytes: 120, total: 240 },
      },
    ],
  });
  await render(<Harness api={api} />);
  await expect
    .element(page.getByRole("progressbar", { name: "Copy progress" }))
    .toHaveAttribute("aria-valuenow", "50");
  await page.getByRole("button", { name: "Cancel copy" }).click();
  expect(api.revoke).toHaveBeenCalledWith(ref);
  await expect.element(page.getByRole("progressbar")).not.toBeInTheDocument();
});

afterEach(async () => {
  await cleanup();
  copy.mockClear();
});

const legacyProposal = {
  hostIdentity: "review-host",
  path: "/external/repo/notes.txt",
  version: "source-v1",
  original: "first line\nold content\n",
  replacement: "first line\nnew content <script>  \n",
};

const proposal = { ...legacyProposal, destinationId: "destination-a" };

it("shows a legacy read-only diff and copies only the exact proposed text on request", async () => {
  const api = adapter({ ...active, proposal: legacyProposal });
  const view = await render(<Harness api={api} />);
  await expect.element(page.getByText("The original file has not been modified.")).toBeVisible();
  await expect.element(page.getByText(proposal.hostIdentity)).toBeVisible();
  await expect.element(page.getByText(proposal.path)).toBeVisible();
  await expect.element(page.getByText(/new output path/)).toBeVisible();
  await vi.waitFor(
    () => {
      const root = document.querySelector("diffs-container")?.shadowRoot;
      const lines = Array.from(
        root?.querySelectorAll("[data-content] [data-line]") ?? [],
        (line) => line.textContent,
      );
      expect(lines.join("\n")).toContain("old content");
      expect(lines.join("\n")).toContain("new content <script>");
      expect(root?.querySelector("script")).toBeNull();
    },
    { timeout: 5000 },
  );
  expect(copy).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Copy proposed text" }).click();
  expect(copy).toHaveBeenCalledWith(proposal.replacement);
  expect(api.revoke).not.toHaveBeenCalled();
  expect(api.answer).not.toHaveBeenCalled();
  await view.rerender(<Harness api={api} connecting />);
  await expect
    .element(page.getByRole("region", { name: /^Proposed edit:/ }))
    .not.toBeInTheDocument();
});

const otherProposal = {
  ...proposal,
  destinationId: "destination-b",
  path: "/external/other/notes.txt",
  original: "other original\n",
  replacement: "other replacement\n",
};

function review(entry: typeof proposal) {
  return page.getByRole("region", { name: `Proposed edit: ${entry.hostIdentity} · ${entry.path}` });
}

it("renders and copies same-named files separately and clears both on revoke", async () => {
  const api = adapter({ ...active, proposals: [proposal, otherProposal], proposal });
  await render(<Harness api={api} />);
  for (const entry of [proposal, otherProposal]) {
    const region = review(entry);
    await expect.element(region).toBeInTheDocument();
    await vi.waitFor(
      () => {
        const diff = region.element().querySelector("diffs-container")?.shadowRoot;
        expect(diff?.textContent).toContain(entry.replacement.trimEnd().split("\n").at(-1));
      },
      { timeout: 5000 },
    );
    await region.getByRole("button", { name: "Copy proposed text" }).click();
    expect(copy).toHaveBeenLastCalledWith(entry.replacement);
  }
  expect(copy).toHaveBeenCalledTimes(2);
  await page.getByRole("button", { name: /Workspace access/ }).click();
  await page.getByRole("button", { name: "Revoke task access" }).click();
  await expect.element(review(proposal)).not.toBeInTheDocument();
  await expect.element(review(otherProposal)).not.toBeInTheDocument();
  expect(api.revoke).toHaveBeenCalledWith(ref);
});

it("retains A and its copy action when B conflicts", async () => {
  let snapshot: WorkspaceAccessSnapshot = { ...active, proposals: [otherProposal, proposal] };
  let invalidate!: () => void;
  const api = adapter(snapshot);
  api.get = async () => snapshot;
  api.subscribe = (_, notify) => {
    invalidate = notify;
    return () => {};
  };
  await render(<Harness api={api} />);
  await expect.element(review(otherProposal)).toBeInTheDocument();
  const first = review(proposal).element();
  snapshot = {
    ...active,
    proposals: [proposal],
    activities: [
      { ...target, path: otherProposal.path, invocationId: "edit-b", status: "conflict" },
    ],
  };
  invalidate();
  await expect.element(page.getByText("conflict")).toBeVisible();
  await expect.element(review(otherProposal)).not.toBeInTheDocument();
  expect(review(proposal).element()).toBe(first);
  await review(proposal).getByRole("button", { name: "Copy proposed text" }).click();
  expect(copy).toHaveBeenCalledWith(proposal.replacement);
});

it("does not render a proposal for a suspended task", async () => {
  await render(
    <Harness
      api={adapter({ ...active, task: { ...active.task!, status: "suspended" }, proposal })}
    />,
  );
  await expect.element(page.getByText("suspended")).toBeVisible();
  expect(document.querySelector('[aria-label^="Proposed edit:"]')).toBeNull();
});

it("bounds diff work without silently truncating the proposal", async () => {
  const replacement = "next line\n".repeat(2000);
  await render(<Harness api={adapter({ ...active, proposal: { ...proposal, replacement } })} />);
  await expect.element(page.getByText(/Inline preview unavailable/)).toBeVisible();
  expect(document.querySelector("diffs-container")).toBeNull();
  await page.getByRole("button", { name: "Copy proposed text" }).click();
  expect(copy).toHaveBeenCalledWith(replacement);
});

it("does not show access controls without support or on a home-only turn", async () => {
  const view = await render(<Harness />);
  expect(document.querySelector('[aria-label="Workspace access"]')).toBeNull();
  await view.rerender(<Harness api={adapter(empty)} />);
  expect(document.querySelector('[aria-label="Workspace access"]')).toBeNull();
});

it("shows destination and uncertain outcome and waits for confirmed revocation", async () => {
  const api = adapter(active);
  const response = deferred<WorkspaceAccessSnapshot>();
  api.revoke = vi.fn(() => response.promise);
  await render(<Harness api={api} />);
  await expect.element(page.getByText("Outcome unknown")).toBeVisible();
  await expect.element(page.getByText("other-host")).toBeVisible();
  await expect.element(page.getByText("/external/repo")).toBeVisible();
  await page.getByRole("button", { name: /Workspace access/ }).click();
  const revoke = page.getByRole("button", { name: "Revoke task access" });
  await revoke.click();
  expect(api.revoke).toHaveBeenCalledWith(ref);
  await expect.element(revoke).toBeDisabled();
  response.resolve(empty);
  await expect.element(revoke).not.toBeInTheDocument();
});

it("keeps the task visible when the server does not confirm revocation", async () => {
  const api = adapter(active);
  api.revoke = async () => null;
  await render(<Harness api={api} />);
  await page.getByRole("button", { name: /Workspace access/ }).click();
  await page.getByRole("button", { name: "Revoke task access" }).click();
  await expect.element(page.getByRole("alert")).toBeVisible();
  expect(page.getByRole("alert").element().textContent).toContain("Change not confirmed");
  await expect.element(page.getByRole("button", { name: "Revoke task access" })).toBeDisabled();
});

it("answers only the selected destination using the server's task revision", async () => {
  const api = adapter({
    ...empty,
    task: {
      ...ref,
      status: "pending",
      grants: [],
      question: {
        questionId: "q",
        prompt: "Which host?",
        options: [
          { ...target, optionId: "a" },
          { ...target, hostIdentity: "second-host", optionId: "b" },
        ],
      },
    },
  });
  await render(<Harness api={api} />);
  const submit = page.getByRole("button", { name: "Answer" });
  await expect.element(submit).toBeDisabled();
  await page.getByText("second-host").click();
  await submit.click();
  expect(api.answer).toHaveBeenCalledWith({ ...ref, questionId: "q", optionId: "b" });
  expect(api.revoke).not.toHaveBeenCalled();
  await expect.element(submit).not.toBeInTheDocument();
});

it("attaches a server-provided target without offering to open its path on the home machine", async () => {
  const entry = {
    workspace: {
      hostId: "host-2",
      hostLabel: "second-host",
      kind: "project",
      destinationId: "dest",
    },
    path: "/external/repo",
    name: "repo",
    entryKind: "directory",
  } as const;
  const attach = vi.fn();
  const references = Object.freeze({ entries: [entry], attach });
  await render(
    <WorkspaceReferenceContext.Provider value={references}>
      <ComposerAttachmentMenu
        onAttachFiles={vi.fn()}
        onOpenReadDialog={vi.fn()}
        onCallAgent={vi.fn()}
        onUseSkill={vi.fn()}
      />
      <UserFileReferenceChips
        files={[{ ...entry, type: "path", id: "file", mimeType: "inode/directory", sizeBytes: 0 }]}
        resolvedTheme="light"
        markdownCwd="/home/repo"
      />
    </WorkspaceReferenceContext.Provider>,
  );
  expect(document.querySelector('[title="Double-click to open"]')).toBeNull();
  await page.getByRole("button", { name: "Add attachments, agents, or skills" }).click();
  await page.getByRole("menuitem", { name: "Reference workspace" }).hover();
  await page.getByRole("menuitem", { name: /second-host/ }).click();
  expect(attach).toHaveBeenCalledWith(entry);
});

it("ignores a late access response after a newer server invalidation", async () => {
  const first = deferred<WorkspaceAccessSnapshot>();
  const api = adapter(empty);
  let invalidate!: () => void;
  api.subscribe = (_, notify) => {
    invalidate = notify;
    return () => {};
  };
  api.get = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(active);
  await render(<Harness api={api} />);
  invalidate();
  await expect.element(page.getByText("Outcome unknown")).toBeVisible();
  first.resolve(empty);
  await first.promise;
  await expect.element(page.getByText("Outcome unknown")).toBeVisible();
});
