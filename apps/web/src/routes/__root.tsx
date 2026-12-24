import { TerminalCloseConfirmation } from "../components/terminal/TerminalCloseConfirmation";
import { SshLegacyDrainConsentHost } from "../components/terminal/SshLegacyDrainConsentHost";
import { SshOwnerFenceNotice } from "../components/terminal/SshOwnerFenceNotice";
import { QueryClient } from "@tanstack/react-query";
import { ResourceAwarenessToastCoordinator } from "../components/resource-monitor/ResourceAwarenessToastCoordinator";
import {
  Outlet,
  createRootRouteWithContext,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { APP_BASE_NAME, APP_DISPLAY_NAME } from "../config/branding";
import { CommandPalette } from "../components/layout/CommandPalette";
import { AppSidebarLayout } from "../components/layout/AppSidebarLayout";
import { StartupSplash } from "../components/layout/StartupSplash";
import { Button } from "../components/ui/button";
import { AnchoredToastProvider, ToastProvider } from "../components/ui/toast";
import { WebSocketConnectionSurface } from "../components/WebSocketConnectionSurface";
import { WebSocketConnectionCoordinator } from "../components/WebSocketConnectionSurface.coordinator";
import { SlowRpcAckToastCoordinator } from "../components/SlowRpcAckToastCoordinator";
import { DesktopBackendStartupCoordinator } from "../components/DesktopBackendStartupCoordinator";
import { readNativeApi } from "../rpc/nativeApi";
import { TaskCompletionNotifications } from "../notifications/taskCompletion";
import { PendingRequestNotifications } from "../notifications/pendingRequestNotifications";
import { TerminalFinishedNotifications } from "../notifications/terminalFinished";
import { TerminalAgentStatusNotifications } from "../notifications/terminalAgentStatus";
import { useStore } from "../stores/main";
import { ServerStateBootstrap } from "./-__root.bootstrap";
import { EventRouter } from "./-__root.logic";
import { WelcomeTourDialog } from "../components/welcome-tour/WelcomeTourDialog";
import { WhatsNewCoordinator } from "../components/whats-new/WhatsNewCoordinator";
import { WhatsNewDialog } from "../components/whats-new/WhatsNewDialog";
import { ComputerUseStartupRepairCoordinator } from "../components/computer-use/ComputerUseStartupRepairCoordinator";
import { DatabaseCompactionCoordinator } from "../components/settings/DatabaseCompactionCoordinator";
import { MaintenanceCoordinator } from "../components/maintenance/MaintenanceCoordinator";
import { GamesWorkToastCoordinator } from "../components/games/GamesWorkToastCoordinator";
import { ProviderRecoveryToastCoordinator } from "../components/ProviderRecoveryToastCoordinator";
import { MetadataWarningToastCoordinator } from "../components/MetadataWarningToastCoordinator";
import { useSettings } from "../hooks/useSettings";
import { useWindowMaterial } from "../hooks/useWindowMaterial";
import { useServerConfig } from "../rpc/serverState";
import { useFirstLaunchWelcomeTour } from "../components/welcome-tour/WelcomeTourDialog.firstLaunch";
import {
  CompactChatShell,
  MascotShell,
} from "../components/floating-assistant/FloatingAssistantShell";
import { MascotStateCoordinator } from "../components/floating-assistant/MascotStateCoordinator";
import { MascotComputerUseStopBridge } from "../components/floating-assistant/MascotComputerUseStopBridge";
import { useCompactChatThread } from "../hooks/useCompactChatThread";
import { CompactLinkHandoffCoordinator } from "../components/CompactLinkHandoffCoordinator";
import { DesktopRendererReadyCoordinator } from "../components/DesktopRendererReadyCoordinator";
import { DraftOwnershipCoordinator } from "../components/DraftOwnershipCoordinator";
import { VoiceBridgeCoordinator } from "../components/VoiceBridgeCoordinator";
import { DRAFT_OWNERSHIP_REPAIR_BY_RENDERER } from "../components/DraftOwnershipCoordinator.logic";
import { ChatFocusShortcutCoordinator } from "../components/chat/ChatFocusShortcutCoordinator";
import { TerminalViewParkingHost } from "../components/terminal/view-registry/TerminalViewParkingHost";

const STARTUP_SPLASH_EXIT_DURATION_MS = 220;

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient;
}>()({
  component: RootRouteView,
  errorComponent: RootRouteErrorView,
  head: () => ({
    meta: [{ name: "title", content: APP_BASE_NAME }],
  }),
});

export function RootRouteView() {
  const desktopWindowRole = window.desktopBridge?.getWindowRole?.() ?? "main";
  if (desktopWindowRole === "mascot") {
    return (
      <>
        <MascotStateCoordinator />
        <MascotComputerUseStopBridge />
        <WebSocketConnectionCoordinator />
        <DesktopBackendStartupCoordinator />
        <MascotShell />
      </>
    );
  }
  if (desktopWindowRole === "compact-chat") {
    return <CompactChatRoot />;
  }
  const bootstrapComplete = useStore((store) => store.bootstrapComplete);
  const [showStartupSplash, setShowStartupSplash] = useState(true);
  const [startupSplashVisible, setStartupSplashVisible] = useState(true);
  const settings = useSettings();
  useWindowMaterial();
  const serverConfig = useServerConfig();
  const hasLoadedServerConfig = serverConfig !== null;

  useFirstLaunchWelcomeTour({
    bootstrapComplete,
    hasLoadedServerConfig,
    hasSeenFileAccessPrompt: settings.hasSeenFileAccessPrompt,
    hasSeenWelcomeTour: settings.hasSeenWelcomeTour,
  });

  useEffect(() => {
    const animationFrameId = window.requestAnimationFrame(() => {
      setStartupSplashVisible(false);
    });
    const timeoutId = window.setTimeout(() => {
      setShowStartupSplash(false);
    }, STARTUP_SPLASH_EXIT_DURATION_MS);

    return () => {
      window.cancelAnimationFrame(animationFrameId);
      window.clearTimeout(timeoutId);
    };
  }, []);

  if (!readNativeApi()) {
    return <StartupSplash />;
  }

  return (
    <ToastProvider>
      <AnchoredToastProvider>
        <VoiceBridgeCoordinator />
        <CompactLinkHandoffCoordinator />
        <DesktopRendererReadyCoordinator />
        <DraftOwnershipCoordinator
          repairOnStartup={DRAFT_OWNERSHIP_REPAIR_BY_RENDERER.main}
          scope="main"
        />
        <ServerStateBootstrap />
        <EventRouter />
        <WebSocketConnectionCoordinator />
        <SlowRpcAckToastCoordinator />
        <ResourceAwarenessToastCoordinator />
        <DesktopBackendStartupCoordinator />
        <GamesWorkToastCoordinator />
        <ProviderRecoveryToastCoordinator />
        <MetadataWarningToastCoordinator />
        <TaskCompletionNotifications />
        <PendingRequestNotifications />
        <TerminalFinishedNotifications />
        <TerminalAgentStatusNotifications />
        <TerminalCloseConfirmation />
        <SshLegacyDrainConsentHost />
        <SshOwnerFenceNotice />
        <WebSocketConnectionSurface>
          <>
            <div className="relative h-screen overflow-hidden">
              {/* Before the layout: terminal views live here, above every route and gate. */}
              <TerminalViewParkingHost />
              <MaintenanceCoordinator />
              <CommandPalette>
                <AppSidebarLayout>
                  <Outlet />
                </AppSidebarLayout>
              </CommandPalette>

              {showStartupSplash ? (
                <StartupSplash
                  className={`pointer-events-none absolute inset-0 z-50 transition-opacity duration-[220ms] ease-out ${
                    startupSplashVisible ? "opacity-100" : "opacity-0"
                  }`}
                />
              ) : null}
            </div>

            <WelcomeTourDialog />
            <WhatsNewDialog />
            {hasLoadedServerConfig ? <WhatsNewCoordinator /> : null}
            {hasLoadedServerConfig ? <ComputerUseStartupRepairCoordinator /> : null}
            {hasLoadedServerConfig ? <DatabaseCompactionCoordinator /> : null}
          </>
        </WebSocketConnectionSurface>
      </AnchoredToastProvider>
    </ToastProvider>
  );
}

function CompactChatRoot() {
  const compactChat = useCompactChatThread();
  if (!readNativeApi()) return <StartupSplash />;
  return (
    <ToastProvider>
      <AnchoredToastProvider>
        <VoiceBridgeCoordinator />
        <ServerStateBootstrap />
        <ChatFocusShortcutCoordinator />
        <MetadataWarningToastCoordinator />
        <DraftOwnershipCoordinator
          repairOnStartup={DRAFT_OWNERSHIP_REPAIR_BY_RENDERER.compact}
          scope="compact"
        />
        <EventRouter ownedThreadId={compactChat.threadId} />
        <WebSocketConnectionCoordinator />
        <DesktopBackendStartupCoordinator />
        <WebSocketConnectionSurface>
          <CompactChatShell compactChat={compactChat} />
        </WebSocketConnectionSurface>
        <DatabaseCompactionCoordinator />
      </AnchoredToastProvider>
    </ToastProvider>
  );
}

function RootRouteErrorView({ error, reset }: ErrorComponentProps) {
  const message = errorMessage(error);
  const details = errorDetails(error);

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background px-4 py-10 text-foreground sm:px-6">
      <div className="pointer-events-none absolute inset-0 opacity-80">
        <div className="absolute inset-x-0 top-0 h-44 bg-[radial-gradient(44rem_16rem_at_top,color-mix(in_srgb,var(--color-red-500)_16%,transparent),transparent)]" />
        <div className="absolute inset-0 bg-[linear-gradient(145deg,color-mix(in_srgb,var(--background)_90%,var(--color-black))_0%,var(--background)_55%)]" />
      </div>

      <section className="relative w-full max-w-xl rounded-2xl border border-border/80 bg-card/90 p-6 shadow-2xl shadow-black/20 backdrop-blur-md sm:p-8">
        <p className="text-[11px] font-semibold tracking-[0.18em] text-muted-foreground uppercase">
          {APP_DISPLAY_NAME}
        </p>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">
          Something went wrong.
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{message}</p>

        <div className="mt-5 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => reset()}>
            Try again
          </Button>
          <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
            Reload app
          </Button>
        </div>

        <details className="group mt-5 overflow-hidden rounded-lg border border-border/70 bg-background/55">
          <summary className="cursor-pointer list-none px-3 py-2 text-xs font-medium text-muted-foreground">
            <span className="group-open:hidden">Show error details</span>
            <span className="hidden group-open:inline">Hide error details</span>
          </summary>
          <pre className="max-h-56 overflow-auto border-t border-border/70 bg-background/80 px-3 py-2 text-xs text-foreground/85">
            {details}
          </pre>
        </details>
      </section>
    </div>
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }

  return "An unexpected router error occurred.";
}

function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  try {
    return JSON.stringify(error, null, 2);
  } catch {
    return "No additional error details are available.";
  }
}
