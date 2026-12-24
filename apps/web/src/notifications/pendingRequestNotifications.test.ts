import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

import { toastManager } from "../components/ui/toast";
import { makeActivity } from "../logic/session/session.logic.test.helpers";
import { markSearchDetailQuestionsAlreadyPending } from "./pendingRequest.logic";
import { createPendingRequestNotifier } from "./pendingRequestNotifications";
import { showSystemThreadNotification } from "./systemNotification";
import { makeNotificationThread, now } from "./taskCompletion.test.helpers";

vi.mock("./systemNotification", () => ({ showSystemThreadNotification: vi.fn() }));

const request = makeActivity({
  kind: "approval.requested",
  createdAt: now,
  payload: { requestId: "a-1", requestKind: "command" },
});
const resolution = makeActivity({
  kind: "approval.resolved",
  createdAt: "2026-11-11T10:00:01.000Z",
  payload: { requestId: "a-1" },
});

const idle = [makeNotificationThread()];
const pending = () => [makeNotificationThread({ activities: [request] })];
const resolved = () => [makeNotificationThread({ activities: [request, resolution] })];

const navigate = vi.fn();
const enabled = {
  threadHydrationById: {},
  navigate,
  systemNotificationsEnabled: true,
  activeThreadId: null,
  ownsTimeoutAction: true,
  toastLifetimeSeconds: 15,
  timeoutAction: "wait",
  setThreadError: vi.fn(),
} as const;

function setup({ hidden = false } = {}) {
  vi.stubGlobal("document", { hidden });
  const update = createPendingRequestNotifier();
  update(idle, enabled);
  return update;
}

describe("pending request notifications", () => {
  let add: MockInstance<typeof toastManager.add>;
  let close: MockInstance<typeof toastManager.close>;

  beforeEach(() => {
    add = vi.spyOn(toastManager, "add").mockReturnValue("toast-1");
    close = vi.spyOn(toastManager, "close").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("raises one amber toast per request with an Open action", () => {
    const update = setup();
    update(pending(), enabled);
    update(pending(), enabled);
    update(idle, enabled);
    update(pending(), enabled);

    expect(add).toHaveBeenCalledTimes(1);
    const toast = add.mock.calls[0]![0];
    expect(toast).toMatchObject({
      type: "warning",
      title: "Permission needed",
      description: "Current task · Command approval requested",
      data: { threadId: "thread-1", hideOnActiveThread: true },
      actionProps: { children: "Open" },
    });
    toast.actionProps!.onClick!({} as never);
    expect(navigate).toHaveBeenCalledWith({
      to: "/$threadId",
      params: { threadId: "thread-1" },
    });
  });

  it("skips the initial snapshot and auto-approving requests", () => {
    createPendingRequestNotifier()(pending(), enabled);
    const update = setup();
    const autoApproving = makeActivity({
      kind: "approval.requested",
      createdAt: now,
      payload: { requestId: "a-2", requestKind: "command", autoApproveAfterMs: 5_000 },
    });
    update([makeNotificationThread({ activities: [autoApproving] })], enabled);
    expect(add).not.toHaveBeenCalled();
  });

  it("closes the toast once the request is no longer pending", () => {
    const update = setup();
    update(pending(), enabled);
    expect(close).not.toHaveBeenCalled();
    update(resolved(), enabled);
    update(resolved(), enabled);
    expect(close).toHaveBeenCalledExactlyOnceWith("toast-1");
  });

  it.each([
    { hydration: { status: "loading" as const }, calls: 0 },
    { hydration: { status: "complete" as const }, calls: 1 },
  ])(
    "treats a saved-message jump's question as old only before the thread loads ($hydration.status)",
    ({ hydration, calls }) => {
      const requestId = `q-search-${hydration.status}`;
      const question = makeActivity({
        kind: "user-input.requested",
        createdAt: now,
        payload: {
          requestId,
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
      const update = setup();
      const context = { ...enabled, threadHydrationById: { "thread-1": hydration } };
      update(idle, context);
      markSearchDetailQuestionsAlreadyPending(
        { pendingUserInputs: [{ requestId } as never] },
        hydration,
      );
      update([makeNotificationThread({ activities: [question] })], context);
      expect(add).toHaveBeenCalledTimes(calls);
    },
  );

  it.each([
    { hidden: true, systemNotificationsEnabled: true, calls: 1 },
    { hidden: true, systemNotificationsEnabled: false, calls: 0 },
    { hidden: false, systemNotificationsEnabled: true, calls: 0 },
  ])(
    "shows an OS notification only when hidden=$hidden and enabled=$systemNotificationsEnabled",
    ({ hidden, systemNotificationsEnabled, calls }) => {
      const update = setup({ hidden });
      update(pending(), { ...enabled, systemNotificationsEnabled });
      expect(showSystemThreadNotification).toHaveBeenCalledTimes(calls);
    },
  );
});
