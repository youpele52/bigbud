import { AlertTriangleIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import type { SshOwnerAdmissionSnapshot } from "@bigbud/contracts/server/sshOwnerAdmission.ts";
import { cn } from "../../lib/utils";
import { readNativeApi } from "../../rpc/nativeApi";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { SOLID_FLOATING_SURFACE_CLASS_NAME } from "../ui/solidSurface";
import { SshLegacyDrainDialog } from "./SshLegacyDrainDialog";
import type { SshLegacyDrainFlow } from "./SshLegacyDrainDialog.types";

const POLL_MS = 5_000;

type Fenced = Extract<SshOwnerAdmissionSnapshot, { readonly state: "fenced" }>;

/**
 * W3.6 / U8: when an activated backend fences SSH with `legacyEntryFenced`, an
 * amber notice offers the explicit drain. Reading never drains; only "Drain
 * identified panes" calls the server, and Cancel just closes the dialog.
 */
export function SshOwnerFenceNotice() {
  const [fenced, setFenced] = useState<Fenced | null>(null);
  const [phase, setPhase] = useState<SshLegacyDrainFlow["phase"]>("closed");
  const [error, setError] = useState<string>();

  const refresh = useCallback(async () => {
    const api = readNativeApi();
    if (!api) return;
    try {
      const next = await api.server.getSshOwnerAdmission();
      setFenced(next.state === "fenced" ? next : null);
    } catch {
      // A transient read failure keeps the last known state; the poll retries.
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [refresh]);

  if (!fenced) return null;

  const drain = () => {
    const api = readNativeApi();
    if (!api) return;
    setPhase("submitting");
    void api.server
      .drainSshOwnerIdentifiedPanes()
      .then((next) => {
        setFenced(next.state === "fenced" ? next : null);
        setPhase("closed");
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : "The drain was refused.");
        setPhase("error");
      });
  };

  const flow: SshLegacyDrainFlow = {
    reason: "startup-refusal",
    phase,
    panes: fenced.panes.map((pane) => ({
      paneId: pane.identity,
      threadId: pane.threadId,
      threadTitle: pane.threadId,
      paneTitle: pane.paneId,
      route: "SSH terminal on the previous terminal host",
    })),
    error: error ?? fenced.listError,
    saveAndClose: drain,
    drainNow: drain,
    cancel: () => setPhase("closed"),
    retry: () => {
      setError(undefined);
      setPhase("review");
      void refresh();
    },
  };

  return (
    <>
      <div className="fixed right-3 bottom-3 z-40 w-[min(24rem,calc(100vw-1.5rem))]">
        <Alert
          variant="warning"
          role="status"
          data-testid="ssh-owner-fence-notice"
          className={cn("shadow-lg/5", SOLID_FLOATING_SURFACE_CLASS_NAME)}
        >
          <AlertTriangleIcon className="text-warning!" aria-hidden />
          <AlertTitle>Previous SSH terminals need review</AlertTitle>
          <AlertDescription className="text-xs">
            Opening a fresh SSH shell does not require closing previous terminals.
          </AlertDescription>
          <AlertAction className="col-span-full col-start-1! row-auto! row-span-1! mt-2 justify-end">
            <Button size="sm" variant="outline" onClick={() => setPhase("review")}>
              Review drain
            </Button>
          </AlertAction>
        </Alert>
      </div>
      <SshLegacyDrainDialog flow={flow} />
    </>
  );
}
