import type {
  DesktopComputerUsePermissionsStatus,
  DesktopComputerUseRuntimeStatus,
} from "@bigbud/contracts";
import { decideComputerUseDriver } from "@bigbud/shared/cua-driver/settingsDecision";
import { useQueryClient } from "@tanstack/react-query";

import {
  ComputerUseOperationBusyError,
  computerUseInstallOutcomeToast,
  computerUseInstallRequest,
  invalidateDesktopComputerUseQueries,
  runComputerUseOperation,
  useComputerUseOperationPending,
} from "../../lib/desktopComputerUseOperations";
import { setDesktopComputerUseStatusQueryData } from "../../lib/desktopComputerUseReactQuery";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import {
  COMPUTER_USE_TONE_CLASS,
  computerUseDriverDetails,
  computerUseDriverReasonCopy,
} from "./ComputerUseDriverSettingsRow.logic";
import { SettingsRow } from "./settingsLayout";

/** Never surfaces a raw IPC error, which can carry driver output or private paths. */
function reportError(title: string, error: unknown): void {
  toastManager.add(
    error instanceof ComputerUseOperationBusyError
      ? {
          type: "info",
          title: "Computer Use is busy",
          description: "Another Computer Use operation is running.",
        }
      : {
          type: "error",
          title,
          description: "Try again, or restart bigbud if this keeps happening.",
        },
  );
}

export function ComputerUseDriverSettingsRow(props: {
  readonly status: DesktopComputerUseRuntimeStatus | null;
  readonly permissions: DesktopComputerUsePermissionsStatus | null;
  readonly loading: boolean;
  readonly enabled: boolean;
}) {
  const queryClient = useQueryClient();
  const pending = useComputerUseOperationPending();
  const decision = decideComputerUseDriver({
    status: props.status,
    permissions: props.permissions,
    enabled: props.enabled,
    loading: props.loading,
    operationPending: pending !== null,
  });
  const request = computerUseInstallRequest(props.status, decision.action);

  const runInstall = () => {
    const bridge = window.desktopBridge;
    if (!bridge || !request) return;
    void runComputerUseOperation(request.intent, () => bridge.installComputerUseRuntime(request))
      .then((result) => {
        setDesktopComputerUseStatusQueryData(queryClient, result.status);
        const toast = computerUseInstallOutcomeToast(result, (status) =>
          computerUseDriverReasonCopy(status.reasonCode),
        );
        if (toast) toastManager.add(toast);
      })
      .catch((error: unknown) => reportError("Computer Use driver setup failed", error))
      .finally(() => invalidateDesktopComputerUseQueries(queryClient));
  };

  const runHealthCheck = () => {
    const bridge = window.desktopBridge;
    if (!bridge) return;
    void runComputerUseOperation("health", () => bridge.runComputerUseDoctor())
      .then((next) => {
        setDesktopComputerUseStatusQueryData(queryClient, next);
        toastManager.add({
          type: next.ready ? "success" : next.repairRequired ? "error" : "warning",
          title: next.ready
            ? "Computer Use driver is healthy"
            : "Computer Use driver needs attention",
        });
      })
      .catch((error: unknown) => reportError("Computer Use health check failed", error))
      .finally(() => invalidateDesktopComputerUseQueries(queryClient));
  };

  const nextStep = computerUseDriverReasonCopy(props.status?.reasonCode);
  return (
    <SettingsRow
      title="Driver"
      description="Desktop computer-use actions rely on the Cua driver."
      status={
        <div className="space-y-1" role="status">
          <div className={COMPUTER_USE_TONE_CLASS[decision.tone]}>
            {decision.headline}
            {pending ? " (working…)" : ""}
          </div>
          {props.status ? <div>{decision.sourceLabel}.</div> : null}
          {nextStep ? <div>{nextStep}</div> : null}
          {props.status ? (
            <details className="pt-1">
              <summary className="cursor-pointer text-xs text-muted-foreground">Details</summary>
              <dl className="mt-1 space-y-0.5 text-xs">
                {computerUseDriverDetails(props.status, props.permissions?.source).map(
                  ([label, value]) => (
                    <div key={label} className="flex gap-1.5">
                      <dt className="text-muted-foreground">{label}:</dt>
                      <dd className="text-foreground">{value}</dd>
                    </div>
                  ),
                )}
              </dl>
            </details>
          ) : null}
        </div>
      }
      control={
        <>
          {props.status ? (
            <Button
              size="xs"
              variant="outline"
              disabled={pending !== null}
              onClick={runHealthCheck}
            >
              Check health
            </Button>
          ) : null}
          {request ? (
            <Button size="xs" disabled={pending !== null} onClick={runInstall}>
              {decision.action.label}
            </Button>
          ) : null}
        </>
      }
    />
  );
}
