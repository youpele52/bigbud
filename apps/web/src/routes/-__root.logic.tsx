import { createOrganizationNotifications } from "../lib/organizationNotifications.delivery";
import {
  type ThreadId,
  type ServerLifecycleWelcomePayload,
  type ThinkingActivityDeltaEvent,
} from "@bigbud/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useNavigate, useLocation } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";

import { readNativeApi } from "../rpc/nativeApi";
import { setOrchestrationDeliveryLifecycle } from "../rpc/orchestrationDeliveryState";
import { handleDeliveryApplicationFailure } from "./-__root.delivery-failure";
import {
  recoverAndAcknowledgeDeliveryBaseline,
  routeOrchestrationDeliveryBatch,
} from "./-__root.delivery-routing";
import {
  getServerConfig,
  useServerConfig,
  useServerSettings,
  useServerWelcomeSubscription,
} from "../rpc/serverState";
import { useDisconnectedExecutionTargetsSync } from "../hooks/useDisconnectedExecutionTargetsSync";
import { useSshConnectionStatesSync } from "../hooks/useSshConnectionStatesSync";
import { useStore } from "../stores/main";
import { useThreadSelectionStore } from "../stores/thread";
import { useThinkingStreamStore } from "../stores/thinkingStream/thinkingStream.store";
import { useUiStateStore } from "../stores/ui";
import { useTerminalStateStore } from "../stores/terminal";
import { migrateLocalSettingsToServer, persistServerSettings } from "../hooks/useSettings";
import { mirrorFileAccessLevelToServer } from "../hooks/useSettings.fileAccessMirror";
import { probeFileAccessOnStartup } from "../hooks/useSettings.fileAccessProbe";
import { migrateHiddenComposerProvidersToServer } from "../hooks/useSettings.storage";
import { createEventRouterRecovery } from "./-__root.recovery";
import { resolveSelectedThreadIdFromPath } from "./-__root.bounded-bootstrap";
import { createAsyncOperationQueue } from "./-__root.recovery.serial";
import { subscribeAppTerminalState, trackTerminalServerRun } from "./-__root.terminal-events";
import { TerminalLimitDialog } from "../components/terminal/TerminalLimitDialog";
import { emitTerminalWorkActivity } from "../notifications/terminalWorkEvents";
import { createVoiceReadbackDelivery } from "./-__root.logic.voiceReadback";
import { stopVoiceReadback } from "../components/voice/voiceReadback";
import {
  resolveStartupRouteIntent,
  requireStartupBootstrap,
  restoreStartupContext,
  runCoalescedStartupFreshChat,
  validateStartupRestorationCandidate,
} from "./-__root.startup-restoration";
import { markRestoredThreadRoute } from "../stores/remoteAccess/threadNavigationIntent";
import { useNavigationRevision } from "./-__root.navigation-revision";
import { startIndependentStartupDraft } from "./-__root.startup-fresh-draft";
import { useServerConfigNotifications } from "./-__root.config-notifications";
import {
  runStartupRestoration,
  isStartupRetryCurrent,
  StartupRetryNotice,
  type StartupRetry,
} from "./-__root.startup-retry";

/** Subscribes to orchestration/terminal events and applies them to the client store; renders only the terminal limit dialog. */
export function EventRouter({ ownedThreadId }: { ownedThreadId?: ThreadId } = {}) {
  const applyOrchestrationEvents = useStore((store) => store.applyOrchestrationEvents);
  const syncProjects = useUiStateStore((store) => store.syncProjects);
  const syncThreads = useUiStateStore((store) => store.syncThreads);
  const clearThreadUi = useUiStateStore((store) => store.clearThreadUi);
  const removeFromSelection = useThreadSelectionStore((store) => store.removeFromSelection);
  const applyThinkingDelta = useThinkingStreamStore((store) => store.applyThinkingDelta);
  const clearAllThinkingDeltas = useThinkingStreamStore((store) => store.clearAll);
  const reconcileThinkingActivities = useThinkingStreamStore(
    (store) => store.reconcilePersistedActivities,
  );
  const removeTerminalState = useTerminalStateStore((store) => store.removeTerminalState);
  const removeOrphanedTerminalStates = useTerminalStateStore(
    (store) => store.removeOrphanedTerminalStates,
  );
  const applyTerminalEvents = useTerminalStateStore((store) => store.applyTerminalEvents);
  const reconcileTerminalInventory = useTerminalStateStore(
    (store) => store.reconcileTerminalInventory,
  );
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const pathname = useLocation({ select: (loc) => loc.pathname });
  const readPathname = useEffectEvent(() => pathname);
  const restorationRunIdRef = useRef(0);
  const [startupFailure, setStartupFailure] = useState<StartupRetry | null>(null);
  const navigationRevision = useNavigationRevision();
  const freshChatInFlightRef = useRef<{ promise: Promise<void>; runId: number } | null>(null);
  const disposedRef = useRef(false);
  const bootstrapBoundedRef = useRef<(threadId: ThreadId | null) => Promise<void>>(
    async () => undefined,
  );
  const serverConfig = useServerConfig();
  const serverSettings = useServerSettings();
  const readThinkingStreamingEnabled = useEffectEvent(() => serverSettings.enableThinkingStreaming);
  const readOwnedThreadId = useEffectEvent(() => ownedThreadId ?? null);
  const ownsThread = ownedThreadId !== undefined;

  useEffect(() => {
    stopVoiceReadback();
  }, [ownedThreadId, pathname]);

  const handleWelcome = useEffectEvent((payload: ServerLifecycleWelcomePayload | null) => {
    if (!payload) return;
    const runRestoration = async () => {
      if (ownsThread) {
        await bootstrapBoundedRef.current(readOwnedThreadId());
        return;
      }

      const runId = ++restorationRunIdRef.current;
      const launchPathname = readPathname();
      const launchRevision = navigationRevision.current;
      const isCurrent = () =>
        !disposedRef.current &&
        navigationRevision.current === launchRevision &&
        restorationRunIdRef.current === runId &&
        readPathname() === launchPathname;
      migrateLocalSettingsToServer();
      mirrorFileAccessLevelToServer();
      probeFileAccessOnStartup();
      const api = readNativeApi();
      if (!api) return;
      // Startup opens threads without a user action: the remote gate never auto-reconnects them.
      const launchIntent = resolveStartupRouteIntent(launchPathname);
      if (launchIntent.kind === "explicit-thread") markRestoredThreadRoute(launchIntent.threadId);
      await runStartupRestoration({
        isCurrent,
        onFailure: () =>
          setStartupFailure({
            pathname: launchPathname,
            revision: launchRevision,
            runId,
            retry: () => {
              if (isCurrent()) void run();
            },
          }),
        start: () =>
          restoreStartupContext({
            pathname: launchPathname,
            bootstrapProjectId: payload.bootstrapProjectId ?? null,
            bootstrapThreadId: payload.bootstrapThreadId ?? null,
            persistedThreadId: useUiStateStore.getState().lastActiveThreadId,
            bootstrap: (threadId) => bootstrapBoundedRef.current(threadId),
            validate: (candidate) => validateStartupRestorationCandidate({ api, candidate }),
            clearPersistedThread: () => useUiStateStore.getState().setLastActiveThreadId(null),
            isCurrent,
            navigateToThread: async (threadId) => {
              if (!isCurrent()) return;
              markRestoredThreadRoute(threadId);
              await navigate({ to: "/$threadId", params: { threadId }, replace: true });
            },
            startFreshChat: () =>
              runCoalescedStartupFreshChat({
                inFlight: freshChatInFlightRef,
                isCurrent,
                runId,
                start: () =>
                  startIndependentStartupDraft({
                    isCurrent,
                    navigate: (threadId) =>
                      navigate({ to: "/$threadId", params: { threadId }, replace: true }),
                  }),
              }),
          }),
      });
    };
    const run = () => {
      setStartupFailure(null);
      return runRestoration().catch(() => undefined);
    };
    void run();
  });

  const handleThinkingDelta = useEffectEvent((event: ThinkingActivityDeltaEvent) => {
    if (!readThinkingStreamingEnabled()) {
      return;
    }
    applyThinkingDelta(event);
  });

  useEffect(() => {
    if (!serverSettings.enableThinkingStreaming) {
      clearAllThinkingDeltas();
    }
  }, [clearAllThinkingDeltas, serverSettings.enableThinkingStreaming]);

  const serverConfigLoaded = serverConfig !== null;
  useEffect(() => {
    const loaded = getServerConfig();
    if (!serverConfigLoaded || !loaded || !readNativeApi()) return;
    // Awaited: the local list is dropped only after the server accepted it (retried next start).
    void migrateHiddenComposerProvidersToServer({
      serverHiddenComposerProviders: loaded.settings.hiddenComposerProviders,
      patchServer: (hiddenComposerProviders) => persistServerSettings({ hiddenComposerProviders }),
    });
  }, [serverConfigLoaded]);

  useEffect(() => {
    const api = readNativeApi();
    if (!api || !serverSettings.enableThinkingStreaming) {
      return;
    }

    return api.orchestration.onThinkingDelta(handleThinkingDelta, {
      onResubscribe: () => {
        clearAllThinkingDeltas();
      },
    });
  }, [clearAllThinkingDeltas, serverSettings.enableThinkingStreaming]);

  useEffect(() => {
    const api = readNativeApi();
    if (!api) return;
    let disposed = false;
    disposedRef.current = false;
    const eventRecovery = createEventRouterRecovery({
      api,
      ownershipScope: ownsThread ? "compact" : "main",
      queryClient,
      clearAllThinkingDeltas,
      reconcileThinkingActivities,
      applyOrchestrationEvents,
      syncProjects,
      syncThreads,
      clearThreadUi,
      removeFromSelection,
      removeTerminalState,
      removeOrphanedTerminalStates,
      applyTerminalEvent: (event) => applyTerminalEvents([event]),
    });
    const deliveryApplicationQueue = createAsyncOperationQueue();
    const organizationNotifications = createOrganizationNotifications();
    const voiceDelivery = createVoiceReadbackDelivery();

    let selectedThreadId: ThreadId | null = readOwnedThreadId();
    const deliveryBaselineAbort = new AbortController();
    const bootstrapBounded = async (nextSelectedThreadId: ThreadId | null): Promise<void> => {
      selectedThreadId = nextSelectedThreadId;
      await requireStartupBootstrap(
        eventRecovery.runBoundedRecovery("bootstrap", selectedThreadId, () => disposed),
      );
    };
    bootstrapBoundedRef.current = bootstrapBounded;

    const fallbackToBoundedRecovery = async (): Promise<void> => {
      selectedThreadId = ownsThread
        ? readOwnedThreadId()
        : resolveSelectedThreadIdFromPath(readPathname(), selectedThreadId);
      await eventRecovery.runBoundedRecovery("replay-failed", selectedThreadId, () => disposed);
    };
    const unsubDomainEvent = api.orchestration.onDomainEvent(
      (item) =>
        deliveryApplicationQueue
          .enqueue(async () => {
            if (disposed) return;
            if (item.type === "lifecycle") {
              setOrchestrationDeliveryLifecycle(item);
              voiceDelivery.setLive(item.state === "live");
              // Toasts are armed only once replay has finished on this connection.
              if (item.state === "live")
                organizationNotifications.arm(eventRecovery.getAppliedSequence());
              else organizationNotifications.disarm();
              if (item.state === "fallback" && item.reasonCode === "replay_gap") {
                await fallbackToBoundedRecovery();
              }
              return;
            }
            if (item.type === "recovery") {
              voiceDelivery.setLive(false);
              organizationNotifications.disarm();
              selectedThreadId = ownsThread
                ? readOwnedThreadId()
                : resolveSelectedThreadIdFromPath(readPathname(), selectedThreadId);
              await recoverAndAcknowledgeDeliveryBaseline({
                recovery: item,
                recover: () =>
                  eventRecovery.runDeliveryBaselineRecovery(
                    selectedThreadId,
                    () => disposed,
                    item.serverEpoch,
                  ),
                acknowledge: api.orchestration.acknowledgeDeliveryBaseline,
                signal: deliveryBaselineAbort.signal,
                shouldAbort: () => disposed,
              });
              return;
            }
            const liveDelivery = voiceDelivery.isLive(
              item.events[0]?.sequence,
              eventRecovery.classifyDomainEvent,
            );
            await routeOrchestrationDeliveryBatch({
              batch: item,
              classify: eventRecovery.classifyDomainEvent,
              recover: () => voiceDelivery.recover(fallbackToBoundedRecovery),
              apply: async (events) => {
                const previousSequence = eventRecovery.getAppliedSequence();
                await eventRecovery.applyEventBatch(events, { disposed: () => disposed });
                voiceDelivery.publish({
                  events,
                  previousSequence,
                  appliedThrough: eventRecovery.getAppliedSequence(),
                  live: liveDelivery && !disposed,
                  ownsThread,
                  ownedThreadId: readOwnedThreadId(),
                  pathname: readPathname(),
                });
                if (!disposed && !ownsThread) {
                  organizationNotifications.add(
                    events.filter((event) => event.sequence > previousSequence),
                  );
                }
              },
              getAppliedSequence: eventRecovery.getAppliedSequence,
              acknowledge: api.orchestration.acknowledgeDelivery,
            });
          })
          .catch((error: unknown) =>
            handleDeliveryApplicationFailure({
              itemType: item.type,
              error,
              fallbackToBoundedRecovery,
            }),
          ),
      {
        onResubscribe: () => undefined,
      },
    );
    const unsubTerminalEvent = subscribeAppTerminalState({
      terminal: api.terminal,
      showLifecycleNotices: !ownsThread,
      isArchived: (threadId) => {
        const thread = useStore.getState().threads.find((entry) => entry.id === threadId);
        return thread !== undefined && thread.archivedAt !== null;
      },
      applyEvents: applyTerminalEvents,
      reconcileInventory: reconcileTerminalInventory,
      removeEndedTerminal: (threadId, terminalId) =>
        useTerminalStateStore.getState().removeEndedTerminal(threadId as ThreadId, terminalId),
      applyWork: (item) => {
        useStore.getState().applyTerminalWorkActivity(item);
        emitTerminalWorkActivity(item);
      },
    });
    return () => {
      disposed = true;
      voiceDelivery.stop();
      organizationNotifications.dispose();
      deliveryBaselineAbort.abort();
      disposedRef.current = true;
      eventRecovery.cancel();
      setOrchestrationDeliveryLifecycle(null);
      unsubDomainEvent();
      unsubTerminalEvent();
    };
  }, [
    applyOrchestrationEvents,
    clearAllThinkingDeltas,
    queryClient,
    reconcileThinkingActivities,
    removeFromSelection,
    removeTerminalState,
    removeOrphanedTerminalStates,
    applyTerminalEvents,
    reconcileTerminalInventory,
    clearThreadUi,
    ownsThread,
    syncProjects,
    syncThreads,
  ]);

  useDisconnectedExecutionTargetsSync();
  useSshConnectionStatesSync();
  useServerWelcomeSubscription(handleWelcome);
  // A backend restart without a reload: panes reattach only, never respawn (§14).
  useEffect(trackTerminalServerRun, []);
  useServerConfigNotifications(serverConfig);

  // Hosts `promptTerminalLimit` for this renderer.
  return (
    <>
      <TerminalLimitDialog />
      <StartupRetryNotice
        failure={
          isStartupRetryCurrent(
            startupFailure,
            pathname,
            navigationRevision.current,
            restorationRunIdRef.current,
          )
            ? startupFailure
            : null
        }
      />
    </>
  );
}
