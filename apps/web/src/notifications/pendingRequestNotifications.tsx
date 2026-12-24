import type { ThreadId } from "@bigbud/contracts";
import type {
  PermissionRequestTimeoutAction,
  PermissionRequestToastLifetimeSeconds,
} from "@bigbud/contracts/settings";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";

import { toastManager } from "../components/ui/toast";
import { useActiveThreadIdFromRoute } from "../hooks/useActiveThreadIdFromRoute";
import { useSettings } from "../hooks/useSettings";
import type { Thread } from "../models/types";
import { useStore } from "../stores/main";
import type { ThreadHydration } from "../stores/main/main.store";
import {
  buildPendingRequestNotificationCopy,
  buildPermissionTimeoutNotice,
  collectHydratedThreads,
  collectNewPendingRequestCandidates,
  collectPendingRequestIds,
} from "./pendingRequest.logic";
import { createPermissionTimeouts } from "./pendingRequestNotifications.timeout";
import { showSystemThreadNotification } from "./systemNotification";

const MAX_NOTIFIED_REQUESTS = 512;

interface PendingRequestNotifierContext {
  threadHydrationById: Readonly<Record<string, ThreadHydration>>;
  navigate: ReturnType<typeof useNavigate>;
  systemNotificationsEnabled: boolean;
  activeThreadId: ThreadId | null;
  /** Only the main window may answer a request on timeout. */
  ownsTimeoutAction: boolean;
  toastLifetimeSeconds: PermissionRequestToastLifetimeSeconds;
  timeoutAction: PermissionRequestTimeoutAction;
  setThreadError: (threadId: ThreadId, error: string) => void;
}

/** Snapshot-to-snapshot state behind `PendingRequestNotifications`. */
export function createPendingRequestNotifier() {
  const notified = new Set<string>();
  const toastIds = new Map<string, string>();
  const timeouts = createPermissionTimeouts();
  let previousThreads: ReadonlyArray<Thread> = [];
  let previousHydration: Readonly<Record<string, ThreadHydration>> = {};

  return function update(
    threads: ReadonlyArray<Thread>,
    {
      threadHydrationById,
      navigate,
      systemNotificationsEnabled,
      activeThreadId,
      ownsTimeoutAction,
      toastLifetimeSeconds,
      timeoutAction,
      setThreadError,
    }: PendingRequestNotifierContext,
  ): void {
    const previous = previousThreads;
    previousThreads = threads;
    const hydratedThreads = collectHydratedThreads(previousHydration, threadHydrationById);
    previousHydration = threadHydrationById;

    if (toastIds.size > 0) {
      const pendingIds = collectPendingRequestIds(threads);
      for (const [requestId, toastId] of toastIds) {
        if (pendingIds.has(requestId)) continue;
        toastIds.delete(requestId);
        timeouts.forget(requestId);
        toastManager.close(toastId);
      }
    }

    timeouts.cancelStale(activeThreadId, timeoutAction);

    // The first snapshot holds requests from before this window; skip it.
    if (previous.length === 0) return;

    for (const candidate of collectNewPendingRequestCandidates(previous, threads, {
      hydratedThreads,
    })) {
      const { requestId, threadId } = candidate;
      if (candidate.autoApproves || notified.has(requestId)) continue;
      notified.add(requestId);
      if (notified.size > MAX_NOTIFIED_REQUESTS) notified.delete(notified.values().next().value!);

      const { title, body } = buildPendingRequestNotificationCopy(candidate);
      // A request on the thread being viewed raises no visible toast, so it never times out.
      const action =
        candidate.kind === "approval" &&
        // Skill patches change provider-owned files; they always wait for an explicit answer.
        !requestId.startsWith("learning-skill:") &&
        ownsTimeoutAction &&
        threadId !== activeThreadId &&
        timeoutAction !== "wait"
          ? timeoutAction
          : null;
      const toastId = toastManager.add({
        type: "warning",
        title,
        // The notice leads: toast descriptions clamp, and it is the line that must survive.
        description: action
          ? `${buildPermissionTimeoutNotice(action, toastLifetimeSeconds)} · ${body}`
          : body,
        // Neither kind uses Base UI's timer: questions stay, permissions count visible time.
        timeout: 0,
        data: {
          threadId,
          hideOnActiveThread: true,
          ...(candidate.kind === "question"
            ? { persistUntilClosed: true }
            : { dismissAfterVisibleMs: toastLifetimeSeconds * 1_000 }),
          ...(action
            ? {
                onAutoDismiss: () =>
                  timeouts.fire(requestId, {
                    isPending: collectPendingRequestIds(previousThreads).has(requestId),
                    setThreadError,
                  }),
              }
            : {}),
        },
        actionProps: {
          children: "Open",
          onClick: () => {
            void navigate({ to: "/$threadId", params: { threadId } });
          },
        },
        ...(action ? { onClose: () => timeouts.forget(requestId) } : {}),
      });
      if (action) timeouts.arm(requestId, { threadId, toastId, action, body });
      toastIds.set(requestId, toastId);

      if (document.hidden && systemNotificationsEnabled) {
        void showSystemThreadNotification({ title, body, threadId }, navigate);
      }
    }
  };
}

/**
 * Headless "needs you" signal for new permission requests and questions: an amber
 * toast (hidden on the requesting thread) and, while the app is hidden, an OS
 * notification. Question toasts stay until answered or closed. Permission toasts
 * time out, and may then decline or approve once, per the notification settings.
 *
 * Must be rendered inside both the ToastProvider and a React Router context.
 */
export function PendingRequestNotifications() {
  const threads = useStore((state) => state.threads);
  const threadHydrationById = useStore((state) => state.threadHydrationById);
  const settings = useSettings();
  const navigate = useNavigate();
  const activeThreadId = useActiveThreadIdFromRoute();
  const { permissionRequestTimeoutAction } = settings;

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const notifierRef = useRef<ReturnType<typeof createPendingRequestNotifier> | null>(null);
  notifierRef.current ??= createPendingRequestNotifier();

  useEffect(() => {
    notifierRef.current!(threads, {
      threadHydrationById,
      navigate: navigateRef.current,
      systemNotificationsEnabled: settingsRef.current.enableSystemTaskCompletionNotifications,
      activeThreadId,
      ownsTimeoutAction: (window.desktopBridge?.getWindowRole?.() ?? "main") === "main",
      toastLifetimeSeconds: settingsRef.current.permissionRequestToastLifetimeSeconds,
      timeoutAction: permissionRequestTimeoutAction,
      setThreadError: useStore.getState().setError,
    });
  }, [threads, threadHydrationById, activeThreadId, permissionRequestTimeoutAction]);

  return null;
}
