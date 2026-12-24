import { useEffect, useRef } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { ServerProvider } from "@bigbud/contracts";

import { useServerProviders } from "../rpc/serverState";
import { toastManager } from "./ui/toast";
import {
  getProviderToastDecision,
  isIncompatibleCopilotFailure,
} from "./ProviderRecoveryToastCoordinator.logic";
import { showIncompatibleCopilotToast } from "./chat/provider/copilotRuntime.incompatible";
import { useOpenCopilotSettings } from "./chat/provider/copilotRuntime.settingsNavigation";
import { useModelDiscoveryToasts } from "./useModelDiscoveryToasts";
import { useOpencodeRetainedHistoryToast } from "./useOpencodeRetainedHistoryToast";

export function ProviderRecoveryToastCoordinator() {
  const providers = useServerProviders();
  useModelDiscoveryToasts(providers);
  useOpencodeRetainedHistoryToast(providers);
  const navigate = useNavigate();
  const openCopilotSettings = useOpenCopilotSettings();
  const toastIdRef = useRef<ReturnType<typeof toastManager.add> | null>(null);
  const sawRecoveryRef = useRef(false);
  const notifiedInitialFailureRef = useRef(false);
  const notifiedIncompatibleCopilotRef = useRef(false);

  // Same toast slot, title and copy as the chat send guard, so one cause shows one toast.
  useEffect(() => {
    if (!providers.some(isIncompatibleCopilotFailure)) {
      notifiedIncompatibleCopilotRef.current = false;
      return;
    }
    if (notifiedIncompatibleCopilotRef.current) return;
    notifiedIncompatibleCopilotRef.current = true;
    showIncompatibleCopilotToast(openCopilotSettings);
  }, [openCopilotSettings, providers]);

  useEffect(() => {
    const decision = getProviderToastDecision(providers, {
      sawRecovery: sawRecoveryRef.current,
      notifiedInitialFailure: notifiedInitialFailureRef.current,
    });
    sawRecoveryRef.current = decision.state.sawRecovery;
    notifiedInitialFailureRef.current = decision.state.notifiedInitialFailure;
    if (decision.kind === "none") return;
    const show = (toast: Parameters<typeof toastManager.add>[0]) => {
      if (toastIdRef.current) toastManager.update(toastIdRef.current, toast);
      else toastIdRef.current = toastManager.add(toast);
    };
    const openProviders = (affected: ReadonlyArray<ServerProvider>) =>
      void navigate({
        to: "/settings/providers",
        search: { providers: affected.map((provider) => provider.provider) },
      });

    if (decision.kind === "recovery" || decision.kind === "attention") {
      show({
        type: decision.kind === "recovery" ? "loading" : "warning",
        title: decision.title!,
        description: decision.description!,
        timeout: 0,
        data: { hideCopyButton: true },
        actionProps: {
          children: decision.kind === "recovery" ? "View providers" : "Review providers",
          onClick: () => openProviders(decision.affected),
        },
      });
      return;
    }
    if (decision.kind === "success") {
      show({
        type: "success",
        title: decision.title!,
        description: decision.description!,
        data: { hideCopyButton: true },
      });
      toastIdRef.current = null;
    }
  }, [navigate, providers]);

  return null;
}
