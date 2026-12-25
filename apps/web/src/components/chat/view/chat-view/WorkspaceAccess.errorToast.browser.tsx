import "../../../../index.css";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "vitest-browser-react";

vi.mock("@tanstack/react-router", () => ({ useParams: () => null }));

import { ToastProvider, toastManager } from "~/components/ui/toast";
import type { WorkspaceAccessApi, WorkspaceAccessSnapshot } from "~/rpc/workspaceAccess";
import { deferred } from "../ChatView.sendTurn.browser-helpers";
import { WorkspaceAccessPanel } from "./WorkspaceAccess";
import { useWorkspaceAccessErrorToast } from "./WorkspaceAccess.errorToast";
import { useWorkspaceAccess } from "./WorkspaceAccess.hooks";

let threadId: ThreadId;
let active: WorkspaceAccessSnapshot;
let empty: WorkspaceAccessSnapshot;
let testCount = 0;
const CHECK_FAILED = "Couldn't check workspace access";
const CHANGE_FAILED = "Workspace access change not confirmed";
const busy = () => Promise.reject(new Error("timed out"));

function Harness({ api }: { api: WorkspaceAccessApi }) {
  const state = useWorkspaceAccess(api, threadId, false);
  useWorkspaceAccessErrorToast(state, threadId);
  return <WorkspaceAccessPanel state={state} connecting={false} />;
}

function adapter(get: WorkspaceAccessApi["get"]): WorkspaceAccessApi {
  return { get, subscribe: () => () => {}, revoke: async () => null, answer: async () => null };
}

const mount = (api: WorkspaceAccessApi) =>
  render(
    <ToastProvider>
      <Harness api={api} />
    </ToastProvider>,
  );
const action = () => page.getByRole("button", { name: "Check again" });
/** DOM click: fake timers freeze the animations Playwright waits on. */
const clickAction = () => (action().element() as HTMLElement).click();

/** Runs timers in small steps with real frames between them, so React renders and re-arms. */
async function pass(ms: number) {
  for (let left = ms; left > 0; left -= 500) {
    await vi.advanceTimersByTimeAsync(Math.min(left, 500));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

beforeEach(() => {
  // The toast policy remembers dismissals per thread, so each test gets its own thread.
  threadId = ThreadId.make(`thread-${++testCount}`);
  empty = { threadId, task: null, activities: [] };
  active = {
    ...empty,
    task: { threadId, taskId: "task", revision: 3, status: "active", grants: [] },
  };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(async () => {
  toastManager.close();
  await cleanup();
  vi.useRealTimers();
});

it("retries a slow check quietly", async () => {
  const get = vi.fn().mockImplementationOnce(busy).mockResolvedValue(active);
  await mount(adapter(get));
  await vi.advanceTimersByTimeAsync(1_000);
  expect(get).toHaveBeenCalledTimes(2);
  await expect.element(page.getByRole("button", { name: /Workspace access/ })).toBeInTheDocument();
  expect(page.getByText(CHECK_FAILED).elements()).toHaveLength(0);
});

it("reports a check that keeps failing as a toast and checks again on request", async () => {
  const get = vi.fn(busy as WorkspaceAccessApi["get"]);
  await mount(adapter(get));
  await vi.advanceTimersByTimeAsync(4_000);
  expect(get).toHaveBeenCalledTimes(3);
  await expect.element(page.getByText(CHECK_FAILED)).toBeInTheDocument();
  expect(document.querySelector('[aria-label="Workspace access"]')).toBeNull();

  get.mockResolvedValue(active);
  clickAction();
  await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(4));
  await expect.element(page.getByRole("button", { name: /Workspace access/ })).toBeInTheDocument();
  await vi.advanceTimersByTimeAsync(1_000);
  await expect.element(page.getByText(CHECK_FAILED)).not.toBeInTheDocument();
});

it("recovers without the user once the server answers", async () => {
  const get = vi.fn(busy as WorkspaceAccessApi["get"]);
  await mount(adapter(get));
  await vi.advanceTimersByTimeAsync(4_000);
  await expect.element(page.getByText(CHECK_FAILED)).toBeInTheDocument();
  get.mockResolvedValue(active);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(get).toHaveBeenCalledTimes(4);
  await expect.element(page.getByRole("button", { name: /Workspace access/ })).toBeInTheDocument();
  await vi.advanceTimersByTimeAsync(1_000);
  await expect.element(page.getByText(CHECK_FAILED)).not.toBeInTheDocument();
});

const revokeButton = () => page.getByRole("button", { name: "Revoke task access" });
const panelCheck = () => page.getByRole("button", { name: "Check access again" });
const click = (target: ReturnType<typeof revokeButton>) =>
  (target.element() as HTMLElement).click();

async function closeToast() {
  click(page.getByRole("button", { name: "Close notification" }));
  await pass(1_000);
}

/** Mounts an active task with its controls open; `invalidate` is a server update. */
async function mountActive(revoke: WorkspaceAccessApi["revoke"]) {
  const get = vi.fn<WorkspaceAccessApi["get"]>(async () => active);
  let invalidate!: () => void;
  await mount({
    ...adapter(get),
    revoke,
    subscribe: (_, notify) => {
      invalidate = notify;
      return () => {};
    },
  });
  const row = page.getByRole("button", { name: /Workspace access/ });
  await expect.element(row).toBeInTheDocument();
  click(row);
  await expect.element(revokeButton()).toBeInTheDocument();
  // Each check subscribes again, so always call the current subscription.
  return { get, invalidate: () => invalidate() };
}

it("reports an unconfirmed change and re-enables access controls after checking", async () => {
  await mountActive(async () => null);
  click(revokeButton());
  await expect.element(page.getByText(CHANGE_FAILED)).toBeInTheDocument();
  await expect.element(revokeButton()).toBeDisabled();
  clickAction();
  await expect.element(revokeButton()).toBeEnabled();
});

it("reports a failed change when a quiet retry was due while it was pending", async () => {
  const response = deferred<WorkspaceAccessSnapshot>();
  const { get, invalidate } = await mountActive(() => response.promise);
  get.mockImplementationOnce(busy);
  invalidate();
  await vi.advanceTimersByTimeAsync(0);
  click(revokeButton());
  await pass(1_000);
  response.reject(new Error("timed out"));
  await expect.element(page.getByText(CHANGE_FAILED)).toBeInTheDocument();
  await expect.element(revokeButton()).toBeDisabled();
});

it("keeps a failed change on screen when a quiet retry was due after it", async () => {
  const { get, invalidate } = await mountActive(busy);
  get.mockImplementationOnce(busy);
  invalidate();
  await vi.advanceTimersByTimeAsync(0);
  click(revokeButton());
  await expect.element(page.getByText(CHANGE_FAILED)).toBeInTheDocument();
  await pass(5_000);
  await expect.element(page.getByText(CHANGE_FAILED)).toBeInTheDocument();
  await expect.element(revokeButton()).toBeDisabled();
});

it.each([
  ["rejected", () => Promise.reject(new Error("timed out"))],
  ["unconfirmed", () => Promise.resolve(null)],
])("reports a change (%s) after an update arrived while it was pending", async (_, outcome) => {
  const response = deferred<void>();
  const { get, invalidate } = await mountActive(() => response.promise.then(outcome));
  const newer = { ...active, task: { ...active.task!, revision: 4, status: "suspended" as const } };
  get.mockResolvedValue(newer);
  click(revokeButton());
  invalidate();
  await expect.element(page.getByText("suspended")).toBeInTheDocument();
  response.resolve();
  await expect.element(page.getByText(CHANGE_FAILED)).toBeInTheDocument();
  // The newer data stays, and an update that still shows the task does not hide the failure.
  await expect.element(page.getByText("suspended")).toBeInTheDocument();
  invalidate();
  await pass(31_000);
  await expect.element(page.getByText(CHANGE_FAILED)).toBeInTheDocument();

  get.mockResolvedValue(empty);
  invalidate();
  await expect.element(revokeButton()).not.toBeInTheDocument();
  await pass(1_000);
  await expect.element(page.getByText(CHANGE_FAILED)).not.toBeInTheDocument();
});

it("keeps one toast open while background checks keep failing", async () => {
  const add = vi.spyOn(toastManager, "add");
  const get = vi.fn(busy as WorkspaceAccessApi["get"]);
  await mount(adapter(get));
  await pass(4_000);
  await pass(70_000);
  // First check plus two background rechecks, each with its two quiet retries.
  expect(get).toHaveBeenCalledTimes(9);
  await expect.element(page.getByText(CHECK_FAILED)).toBeInTheDocument();
  expect(add).toHaveBeenCalledTimes(1);
  add.mockRestore();
});

it("explains disabled controls and can still check after the toast is closed", async () => {
  const { get, invalidate } = await mountActive(async () => null);
  get.mockImplementation(busy);
  invalidate();
  await pass(4_000);
  await expect.element(page.getByText(CHECK_FAILED)).toBeInTheDocument();
  await closeToast();
  await expect.element(page.getByText(CHECK_FAILED)).not.toBeInTheDocument();
  await expect.element(revokeButton()).toBeDisabled();
  expect(document.querySelector('[role="alert"]')).toBeNull();

  // A check the user asked for reports its failure even though the notice was just closed.
  click(panelCheck());
  await expect.element(panelCheck()).toBeDisabled();
  await pass(4_000);
  await expect.element(page.getByText(CHECK_FAILED)).toBeInTheDocument();

  get.mockResolvedValue(active);
  click(panelCheck());
  await expect.element(revokeButton()).toBeEnabled();
  await expect.element(panelCheck()).not.toBeInTheDocument();
});

it("keeps checking without nagging when the first check failed and its toast was closed", async () => {
  const get = vi.fn(busy as WorkspaceAccessApi["get"]);
  await mount(adapter(get));
  await pass(4_000);
  await expect.element(page.getByText(CHECK_FAILED)).toBeInTheDocument();
  await closeToast();
  await pass(35_000);
  await expect.element(page.getByText(CHECK_FAILED)).not.toBeInTheDocument();
  get.mockResolvedValue(active);
  await pass(30_000);
  await expect.element(page.getByRole("button", { name: /Workspace access/ })).toBeInTheDocument();
});
