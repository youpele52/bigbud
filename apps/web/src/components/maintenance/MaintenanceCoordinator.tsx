import { useParams } from "@tanstack/react-router";
import { ThreadId } from "@bigbud/contracts/core/baseSchemas";
import { useEffect, useRef, useState } from "react";

import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast.manager";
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
function showMaintenanceNotice(notice: MaintenanceNotice, active: Map<string, ToastId>) {
  const start = notice.id.endsWith(":start");
  const key = start ? notice.id.slice(0, -6) : notice.id;
  const content = { type: notice.type, title: notice.title, description: notice.description };
  const existing = active.get(key);
  if (existing) {
    toastManager.update(existing, content);
    active.delete(key);
    return;
  }
  const toast = toastManager.add(content);
  if (start) {
    if (active.size >= 32) {
      const first = active.keys().next().value;
      if (first) active.delete(first);
    }
    active.set(key, toast);
  }
}

export function MaintenanceCoordinator() {
  const threadId = useCurrentThreadId();
  const snapshot = useMaintenanceSnapshot();
  const activeNotices = useRef(new Map<string, ToastId>());
  const notifiedIds = useRef(new Set<string>());
  const pendingAcks = useRef(new Set<string>());
  const presentationPending = useRef(false);
  const presentationRequested = useRef<string | null>(null);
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
        pendingAcks.current.clear();
        for (const notice of next.notifications) {
          pendingAcks.current.add(notice.id);
          if (notifiedIds.current.has(notice.id)) continue;
          if (notifiedIds.current.size >= 256) {
            const oldest = notifiedIds.current.values().next().value;
            if (oldest) notifiedIds.current.delete(oldest);
          }
          notifiedIds.current.add(notice.id);
          showMaintenanceNotice(notice, activeNotices.current);
        }
        for (const eventId of pendingAcks.current) {
          try {
            if (!(await callMaintenance({ action: "ack", eventId }))) break;
            pendingAcks.current.delete(eventId);
          } catch {
            // Keep the receipt pending; the next poll retries the same event ID.
          }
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
        if (next) presentationRequested.current = incident.id;
      })
      .catch(() => undefined)
      .finally(() => {
        presentationPending.current = false;
      });
  }, [incident, threadId]);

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
    <div className="pointer-events-none absolute inset-x-3 top-3 z-40 mx-auto max-w-2xl sm:inset-x-6">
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
