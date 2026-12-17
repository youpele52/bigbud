import { useParams } from "@tanstack/react-router";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { useEffect, useRef, useState } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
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
import { useMaintenanceSnapshot } from "./useMaintenanceSnapshot";

const REFRESH_INTERVAL_MS = 5_000;

function useCurrentThreadId(): ThreadId | null {
  return useParams({
    strict: false,
    select: (params) =>
      typeof params.threadId === "string" ? ThreadId.makeUnsafe(params.threadId) : null,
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
  const [busyIncident, setBusyIncident] = useState<string | null>(null);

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

  if (!incident || incident.state !== "presented") return null;

  const runIncidentAction = async (action: "dismiss" | "resolve") => {
    if (busyIncident) return;
    setBusyIncident(incident.id);
    try {
      const next = await callMaintenance({ action, incidentId: incident.id });
      if (!next) throw new Error("Unconfirmed maintenance action");
      if (action === "resolve") {
        const state = next.incidents.find((item) => item.id === incident.id)?.state;
        toastManager.add(
          state === "repairing"
            ? {
                type: "info",
                title: "Repair started",
                description: "bigbud is working on this in the background.",
              }
            : {
                type: "warning",
                title: "Repair needs attention",
                description: "Check Maintenance for the next step.",
              },
        );
      }
    } catch {
      toastManager.add({
        type: "error",
        title: "Maintenance action could not be completed",
        description: "Check the incident status in Maintenance and try again.",
      });
    } finally {
      setBusyIncident(null);
    }
  };

  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-3 z-40 mx-auto max-w-2xl sm:inset-x-6 sm:top-3 sm:bottom-auto">
      <Alert
        role="alert"
        variant="error"
        className="pointer-events-auto bg-card shadow-lg"
        aria-live="assertive"
      >
        <AlertTitle>{incident.title}</AlertTitle>
        <AlertDescription>
          {incident.suggestion} Resolve now lets your recent model review filtered diagnostics and
          fix this issue.
        </AlertDescription>
        <AlertAction className="col-span-full col-start-1! row-auto! row-span-1! mt-2 flex-wrap">
          <Button
            size="xs"
            variant="outline"
            disabled={busyIncident === incident.id}
            onClick={() => void runIncidentAction("dismiss")}
          >
            Never mind
          </Button>
          <Button
            size="xs"
            disabled={busyIncident === incident.id}
            onClick={() => void runIncidentAction("resolve")}
          >
            Resolve now
          </Button>
        </AlertAction>
      </Alert>
    </div>
  );
}
