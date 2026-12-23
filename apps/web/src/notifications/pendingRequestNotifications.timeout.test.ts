import { ThreadId } from "@bigbud/contracts";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

import { toastManager } from "../components/ui/toast";
import { makeActivity } from "../logic/session/session.logic.test.helpers";
import { createPendingRequestNotifier } from "./pendingRequestNotifications";
import { makeNotificationThread, now } from "./taskCompletion.test.helpers";

const dispatchCommand = vi.hoisted(() => vi.fn());
vi.mock("../rpc/nativeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../rpc/nativeApi")>()),
  readNativeApi: () => ({ orchestration: { dispatchCommand } }),
}));
vi.mock("./systemNotification", () => ({ showSystemThreadNotification: vi.fn() }));

const resolvedAt = "2026-11-11T10:00:01.000Z";
const idle = [makeNotificationThread()];
const setThreadError = vi.fn();
const context = {
  threadHydrationById: {},
  navigate: vi.fn(),
  systemNotificationsEnabled: false,
  activeThreadId: null as ThreadId | null,
  ownsTimeoutAction: true,
  toastLifetimeSeconds: 30 as const,
  timeoutAction: "decline" as "wait" | "decline" | "accept",
  setThreadError,
};

/** Request IDs differ per test because in-flight responses are shared app-wide. */
let sequence = 0;
function approval(prefix = "timeout") {
  const requestId = `${prefix}-${++sequence}`;
  const requested = makeActivity({
    kind: "approval.requested",
    createdAt: now,
    payload: { requestId, requestKind: "command" },
  });
  const resolution = makeActivity({
    kind: "approval.resolved",
    createdAt: resolvedAt,
    payload: { requestId },
  });
  return {
    requestId,
    pending: [makeNotificationThread({ activities: [requested] })],
    resolved: [makeNotificationThread({ activities: [requested, resolution] })],
  };
}

describe("pending request toast lifetimes", () => {
  let add: MockInstance<typeof toastManager.add>;
  let update: MockInstance<typeof toastManager.update>;

  beforeEach(() => {
    vi.stubGlobal("document", { hidden: false });
    add = vi.spyOn(toastManager, "add").mockReturnValue("toast-1");
    update = vi.spyOn(toastManager, "update").mockImplementation(() => undefined);
    vi.spyOn(toastManager, "close").mockImplementation(() => undefined);
    dispatchCommand.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  function raise(overrides: Partial<typeof context> = {}, prefix?: string) {
    const request = approval(prefix);
    const notify = createPendingRequestNotifier();
    notify(idle, context);
    const current = { ...context, ...overrides };
    notify(request.pending, current);
    return { ...request, notify, current, toast: add.mock.calls.at(-1)![0] };
  }

  it("keeps a question toast until it is closed or answered", () => {
    const question = makeActivity({
      kind: "user-input.requested",
      createdAt: now,
      payload: {
        requestId: "timeout-question",
        questions: [
          {
            id: "scope",
            header: "Scope",
            question: "Which scope?",
            options: [{ label: "All", description: "Everything" }],
          },
        ],
      },
    });
    const notify = createPendingRequestNotifier();
    notify(idle, context);
    notify([makeNotificationThread({ activities: [question] })], context);

    const toast = add.mock.calls[0]![0];
    expect(toast.description).toBe("Current task · Which scope?");
    expect(toast.data).toMatchObject({ persistUntilClosed: true });
    expect(toast.data?.onAutoDismiss).toBeUndefined();
    expect(toast.data?.dismissAfterVisibleMs).toBeUndefined();
  });

  it.each([
    { timeoutAction: "decline" as const, notice: "Declines in 30s unless you respond" },
    { timeoutAction: "accept" as const, notice: "Approves once in 30s unless you respond" },
  ])(
    "sends $timeoutAction exactly once when the toast times out",
    async ({ timeoutAction, notice }) => {
      const { toast, requestId } = raise({ timeoutAction });
      expect(toast.description).toBe(`${notice} · Current task · Command approval requested`);
      expect(toast.data?.dismissAfterVisibleMs).toBe(30_000);
      expect(dispatchCommand).not.toHaveBeenCalled();

      toast.data!.onAutoDismiss!();
      toast.data!.onAutoDismiss!();

      expect(dispatchCommand).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          type: "thread.approval.respond",
          threadId: "thread-1",
          requestId,
          decision: timeoutAction,
        }),
      );
    },
  );

  it("reports a failed response on the thread", async () => {
    dispatchCommand.mockRejectedValueOnce(new Error("offline"));
    raise().toast.data!.onAutoDismiss!();
    await vi.waitFor(() => expect(setThreadError).toHaveBeenCalledWith("thread-1", "offline"));
  });

  it.each([
    { name: "the action is wait", overrides: { timeoutAction: "wait" as const } },
    { name: "this window does not own the action", overrides: { ownsTimeoutAction: false } },
    {
      name: "the thread is already open",
      overrides: { activeThreadId: ThreadId.make("thread-1") },
    },
  ])("arms nothing when $name", ({ overrides }) => {
    const { toast } = raise(overrides);
    expect(toast.description).toBe("Current task · Command approval requested");
    expect(toast.data?.dismissAfterVisibleMs).toBe(30_000);
    expect(toast.data?.onAutoDismiss).toBeUndefined();
  });

  it("never answers a skill patch proposal on timeout", () => {
    const { toast } = raise({ timeoutAction: "accept" }, "learning-skill:proposal");
    expect(toast.data?.onAutoDismiss).toBeUndefined();
    expect(toast.description).not.toContain("unless you respond");
    expect(dispatchCommand).not.toHaveBeenCalled();
  });

  it("sends nothing after the user closes the toast", () => {
    const { toast } = raise();
    toast.onClose!();
    toast.data!.onAutoDismiss!();
    expect(dispatchCommand).not.toHaveBeenCalled();
  });

  it("sends nothing once the request is resolved", () => {
    const { toast, notify, resolved, current } = raise();
    notify(resolved, current);
    toast.data!.onAutoDismiss!();
    expect(dispatchCommand).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "the thread is opened, even after leaving it again",
      change: { activeThreadId: ThreadId.make("thread-1") },
    },
    { name: "the chosen action changes", change: { timeoutAction: "wait" as const } },
  ])("cancels for good when $name", ({ change }) => {
    const { toast, notify, pending, current } = raise();
    notify(pending, { ...current, ...change });
    notify(pending, current);
    toast.data!.onAutoDismiss!();

    expect(dispatchCommand).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledExactlyOnceWith("toast-1", {
      description: "Current task · Command approval requested",
    });
  });
});
