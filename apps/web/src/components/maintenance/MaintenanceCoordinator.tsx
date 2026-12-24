import { useParams } from "@tanstack/react-router";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { useEffect, useRef, useState } from "react";

import { toastManager } from "../ui/toast.manager";
import { toastSeverityDurationMs } from "../ui/toast.policy";
import type {
  MaintenanceIncident,
  MaintenanceNotice,
} from "@bigbud/contracts/server/maintenance.ts";
import {
  callMaintenance,
  publishMaintenanceSnapshot,
  readMaintenanceBridge,
} from "./maintenance.client";
import { MaintenanceIncidentBanner } from "./MaintenanceIncidentBanner";
import { MaintenanceRestartDialog } from "./MaintenanceRestartDialog";
import { useMaintenanceSnapshot } from "./useMaintenanceSnapshot";

const REFRESH_INTERVAL_MS = 5_000;

function useCurrentThreadId(): ThreadId | null {
  return useParams({
    strict: false,
    select: (params) =>
      typeof params.threadId === "string" ? ThreadId.make(params.threadId) : null,
  });
}

function isVisibleIncident(incident: MaintenanceIncident): boolean {
  return incident.state === "new" || incident.state === "presented";
}

type ToastId = ReturnType<typeof toastManager.add>;
function NoticeTitle({ title, confirm }: { title: string; confirm: () => void }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame: number;
    let visible = false;
    const check = () => {
      const element = ref.current;
      if (!element || Date.now() >= deadline) return;
      const shown =
        document.visibilityState === "visible" &&
        element.getClientRects().length > 0 &&
        element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
      if (shown && visible) {
        confirm();
        return;
      }
      visible = shown;
      frame = requestAnimationFrame(check);
    };
    const deadline = Date.now() + 4000;
    frame = requestAnimationFrame(check);
    return () => cancelAnimationFrame(frame);
  }, [confirm]);
  return <span ref={ref}>{title}</span>;
}
function showMaintenanceNotice(notice: MaintenanceNotice, active: Map<string, ToastId>) {
  return new Promise<boolean>((resolve) => {
    const timeout = setTimeout(() => {
      toastManager.close(toast);
      if (active.get(key) === toast) active.delete(key);
      resolve(false);
    }, 4000);
    const confirm = () => {
      clearTimeout(timeout);
      resolve(true);
    };
    const start = notice.id.endsWith(":start");
    const key = start ? notice.id.slice(0, -6) : notice.id;
    const content = {
      type: notice.type,
      title: <NoticeTitle title={notice.title} confirm={confirm} />,
      description: notice.description,
      timeout: start ? 0 : toastSeverityDurationMs(notice.type),
    };
    const existing = active.get(key);
    const toast = existing ?? toastManager.add(content);
    if (existing) {
      toastManager.update(existing, content);
      active.delete(key);
      return;
    }

    if (start) {
      if (active.size >= 32) {
        const first = active.keys().next().value;
        if (first) active.delete(first);
      }
      active.set(key, toast);
    }
  });
}

export function MaintenanceCoordinator() {
  const threadId = useCurrentThreadId();
  const snapshot = useMaintenanceSnapshot();
  const activeNotices = useRef(new Map<string, ToastId>());
  const notifiedIds = useRef(new Set<string>());

  const presentationPending = useRef(false);
  const presentationRequested = useRef<string | null>(null);
  const [presentationAttempt, setPresentationAttempt] = useState(0);

  useEffect(() => {
    const maintenance = readMaintenanceBridge();
    if (!maintenance) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const refresh = async () => {
      try {
        const next = await maintenance({ action: "snapshot" });
        if (disposed || !next) return;
        publishMaintenanceSnapshot(next);
        for (const notice of next.notifications) {
          if (disposed || document.visibilityState !== "visible") break;
          if (!notifiedIds.current.has(notice.id)) {
            if (!(await showMaintenanceNotice(notice, activeNotices.current)) || disposed) break;
            if (notifiedIds.current.size >= 256) {
              const oldest = notifiedIds.current.values().next().value;
              if (oldest) notifiedIds.current.delete(oldest);
            }
            notifiedIds.current.add(notice.id);
          }
          if (!(await maintenance({ action: "ack", eventId: notice.id }))) break;
        }
      } catch {
        // Temporary bridge loss is not a maintenance failure. Reconcile on the next poll.
      } finally {
        if (!disposed) timer = setTimeout(() => void refresh(), REFRESH_INTERVAL_MS);
      }
    };

    void refresh();
    return () => {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, []);

  const incident = snapshot?.incidents.find(isVisibleIncident) ?? null;

  useEffect(() => {
    if (
      !incident ||
      incident.state !== "new" ||
      presentationPending.current ||
      presentationRequested.current === incident.id
    ) {
      return;
    }
    presentationPending.current = true;
    void callMaintenance({ action: "present", incidentId: incident.id, threadId })
      .then((next) => {
        if (next?.incidents.some((item) => item.id === incident.id && item.state === "presented")) {
          presentationRequested.current = incident.id;
        }
      })
      .catch(() => undefined)
      .finally(() => {
        presentationPending.current = false;
        setPresentationAttempt((attempt) => attempt + 1);
      });
  }, [incident, presentationAttempt, threadId]);

  // The repair draft or thread itself needs no banner over it.
  const showIncident =
    incident?.state === "presented" &&
    (threadId === null || (threadId !== incident.draft?.threadId && threadId !== incident.childId));

  return (
    <>
      <MaintenanceRestartDialog programs={snapshot?.programs ?? []} />
      {showIncident ? <MaintenanceIncidentBanner key={incident.id} incident={incident} /> : null}
    </>
  );
}
