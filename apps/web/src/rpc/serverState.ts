import { useAtomSubscribe, useAtomValue } from "@effect/atom-react";
import {
  DEFAULT_SERVER_SETTINGS,
  type EditorId,
  type TerminalApplicationId,
  type ServerConfig,
  type ServerDiscoveryCatalog,
  type ServerDiscoveredAgent,
  type ServerDiscoveredSkill,
  type ServerConfigStreamEvent,
  type ServerConfigUpdatedPayload,
  type ServerLifecycleWelcomePayload,
  type ServerProvider,
  type ServerProviderUpdatedPayload,
  type ServerSettings,
} from "@bigbud/contracts";
import { Atom } from "effect/reactivity";
import { useCallback, useRef } from "react";

import type { WsRpcClient } from "./wsRpcClient";
import { appAtomRegistry, resetAppAtomRegistryForTests } from "./atomRegistry";
import { startServerConfigSync } from "./serverState.configSync";
import {
  applyServerKeybindingsUpdated,
  mergeRefetchedKeybindings,
} from "./serverState.keybindings";
import { recordServerStall } from "./serverStallState";
import { useBannerDismissalStore } from "../stores/ui/bannerDismissal.store";

export type ServerConfigUpdateSource = ServerConfigStreamEvent["type"];

export interface ServerConfigUpdatedNotification {
  readonly id: number;
  readonly payload: ServerConfigUpdatedPayload;
  readonly source: ServerConfigUpdateSource;
  readonly keybindingsRevision?: number;
  readonly warning?: string;
}

type ServerStateClient = Pick<
  WsRpcClient["server"],
  "getConfig" | "subscribeConfig" | "subscribeLifecycle"
>;

function makeStateAtom<A>(label: string, initialValue: A) {
  return Atom.make(initialValue).pipe(Atom.keepAlive, Atom.withLabel(label));
}

function toServerConfigUpdatedPayload(config: ServerConfig): ServerConfigUpdatedPayload {
  return {
    issues: config.issues,
    providers: config.providers,
    discovery: config.discovery,
    settings: config.settings,
  };
}

const EMPTY_AVAILABLE_EDITORS: ReadonlyArray<EditorId> = [];
const EMPTY_AVAILABLE_TERMINALS: ReadonlyArray<TerminalApplicationId> = [];
const EMPTY_KEYBINDINGS: ServerConfig["keybindings"] = [];
const EMPTY_SERVER_PROVIDERS: ReadonlyArray<ServerProvider> = [];
const EMPTY_SERVER_DISCOVERY_AGENTS: ReadonlyArray<ServerDiscoveredAgent> = [];
const EMPTY_SERVER_DISCOVERY_SKILLS: ReadonlyArray<ServerDiscoveredSkill> = [];

const selectAvailableEditors = (config: ServerConfig | null): ReadonlyArray<EditorId> =>
  config?.availableEditors ?? EMPTY_AVAILABLE_EDITORS;
const selectAvailableTerminals = (
  config: ServerConfig | null,
): ReadonlyArray<TerminalApplicationId> => config?.availableTerminals ?? EMPTY_AVAILABLE_TERMINALS;
const selectKeybindings = (config: ServerConfig | null) => config?.keybindings ?? EMPTY_KEYBINDINGS;
const selectKeybindingsConfigPath = (config: ServerConfig | null) =>
  config?.keybindingsConfigPath ?? null;
const selectObservability = (config: ServerConfig | null) => config?.observability ?? null;
const selectProviders = (config: ServerConfig | null) =>
  config?.providers ?? EMPTY_SERVER_PROVIDERS;
const selectDiscoveredAgents = (config: ServerConfig | null) =>
  config?.discovery.agents ?? EMPTY_SERVER_DISCOVERY_AGENTS;
const selectDiscoveredSkills = (config: ServerConfig | null) =>
  config?.discovery.skills ?? EMPTY_SERVER_DISCOVERY_SKILLS;
const selectSettings = (config: ServerConfig | null): ServerSettings =>
  config?.settings ?? DEFAULT_SERVER_SETTINGS;
const selectWindowsPreview = (config: ServerConfig | null) =>
  config?.workspaceCapabilities?.terminalHost?.windowsPreview === true;
export function useWindowsTerminalPreview() {
  return useAtomValue(serverConfigAtom, selectWindowsPreview);
}
const selectTerminalHostEnabled = (config: ServerConfig | null): boolean =>
  config?.workspaceCapabilities?.terminalHost?.enabled === true;
const selectTerminalHostControlledByEnvironment = (config: ServerConfig | null): boolean =>
  config?.workspaceCapabilities?.terminalHost?.controlledByEnvironment === true;

export const welcomeAtom = makeStateAtom<ServerLifecycleWelcomePayload | null>(
  "server-welcome",
  null,
);
export const serverConfigAtom = makeStateAtom<ServerConfig | null>("server-config", null);
export const serverConfigUpdatedAtom = makeStateAtom<ServerConfigUpdatedNotification | null>(
  "server-config-updated",
  null,
);
export const providersUpdatedAtom = makeStateAtom<ServerProviderUpdatedPayload | null>(
  "server-providers-updated",
  null,
);

export function getServerConfig(): ServerConfig | null {
  return appAtomRegistry.get(serverConfigAtom);
}

export function getServerConfigUpdatedNotification(): ServerConfigUpdatedNotification | null {
  return appAtomRegistry.get(serverConfigUpdatedAtom);
}

export function setServerConfigSnapshot(config: ServerConfig): void {
  resolveServerConfig(config);
  emitProvidersUpdated({ providers: config.providers });
  emitServerConfigUpdated(toServerConfigUpdatedPayload(config), "snapshot");
}

export function applyServerConfigEvent(event: ServerConfigStreamEvent): void {
  switch (event.type) {
    case "snapshot": {
      setServerConfigSnapshot(event.config);
      return;
    }
    case "keybindingsUpdated": {
      const nextConfig = applyServerKeybindingsUpdated(getServerConfig(), event.payload);
      if (!nextConfig) return;
      resolveServerConfig(nextConfig);
      emitServerConfigUpdated(
        toServerConfigUpdatedPayload(nextConfig),
        event.type,
        event.payload.keybindingsRevision,
      );
      return;
    }
    case "providerStatuses": {
      applyProvidersUpdated(event.payload);
      return;
    }
    case "discoveryUpdated": {
      applyDiscoveryUpdated(event.payload.discovery);
      return;
    }
    case "settingsUpdated": {
      applySettingsUpdated(event.payload.settings);
      return;
    }
  }
}

function applyKeybindingsRefetch(config: ServerConfig): void {
  const nextConfig = mergeRefetchedKeybindings(getServerConfig(), config);
  if (!nextConfig) return;
  resolveServerConfig(nextConfig);
  emitServerConfigUpdated(
    toServerConfigUpdatedPayload(nextConfig),
    "keybindingsUpdated",
    config.keybindingsRevision,
  );
}

export function applyProvidersUpdated(payload: ServerProviderUpdatedPayload): void {
  const latestServerConfig = getServerConfig();
  emitProvidersUpdated(payload);

  if (!latestServerConfig) {
    return;
  }

  const nextConfig = {
    ...latestServerConfig,
    providers: payload.providers,
  } satisfies ServerConfig;
  resolveServerConfig(nextConfig);
  emitServerConfigUpdated(toServerConfigUpdatedPayload(nextConfig), "providerStatuses");
}

export function applySettingsUpdated(settings: ServerSettings): void {
  const latestServerConfig = getServerConfig();
  if (!latestServerConfig) {
    return;
  }

  const nextConfig = {
    ...latestServerConfig,
    settings,
  } satisfies ServerConfig;
  resolveServerConfig(nextConfig);
  emitServerConfigUpdated(toServerConfigUpdatedPayload(nextConfig), "settingsUpdated");
}

export function applyDiscoveryUpdated(discovery: ServerDiscoveryCatalog): void {
  const latestServerConfig = getServerConfig();
  if (!latestServerConfig) {
    return;
  }

  const nextConfig = {
    ...latestServerConfig,
    discovery,
  } satisfies ServerConfig;
  resolveServerConfig(nextConfig);
  emitServerConfigUpdated(toServerConfigUpdatedPayload(nextConfig), "discoveryUpdated");
}

export function emitWelcome(payload: ServerLifecycleWelcomePayload): void {
  // Reconnects retain the same run; only a new backend/app process resets UI dismissal.
  useBannerDismissalStore.getState().observeRun(payload.serverRunId);
  appAtomRegistry.set(welcomeAtom, payload);
}

export function onWelcome(listener: (payload: ServerLifecycleWelcomePayload) => void): () => void {
  return subscribeLatest(welcomeAtom, listener);
}

export function onServerConfigUpdated(
  listener: (payload: ServerConfigUpdatedPayload, source: ServerConfigUpdateSource) => void,
): () => void {
  return subscribeLatest(serverConfigUpdatedAtom, (notification) => {
    listener(notification.payload, notification.source);
  });
}

export function onProvidersUpdated(
  listener: (payload: ServerProviderUpdatedPayload) => void,
): () => void {
  return subscribeLatest(providersUpdatedAtom, listener);
}

export function startServerStateSync(client: ServerStateClient): () => void {
  return startServerConfigSync(client, {
    getConfig: getServerConfig,
    setSnapshot: setServerConfigSnapshot,
    applyEvent: applyServerConfigEvent,
    applyKeybindingsRefetch,
    emitWelcome,
    emitStalled: recordServerStall,
    emitKeybindingsRefetchWarning,
  });
}

export function resetServerStateForTests() {
  resetAppAtomRegistryForTests();
  nextServerConfigUpdatedNotificationId = 1;
}

let nextServerConfigUpdatedNotificationId = 1;

function resolveServerConfig(config: ServerConfig): void {
  appAtomRegistry.set(serverConfigAtom, config);
}

function emitProvidersUpdated(payload: ServerProviderUpdatedPayload): void {
  appAtomRegistry.set(providersUpdatedAtom, payload);
}

function emitKeybindingsRefetchWarning(warning: string): void {
  const config = getServerConfig();
  if (!config) return;
  appAtomRegistry.set(serverConfigUpdatedAtom, {
    id: nextServerConfigUpdatedNotificationId++,
    payload: toServerConfigUpdatedPayload(config),
    source: "keybindingsUpdated",
    warning,
  });
}

function emitServerConfigUpdated(
  payload: ServerConfigUpdatedPayload,
  source: ServerConfigUpdateSource,
  keybindingsRevision?: number,
): void {
  appAtomRegistry.set(serverConfigUpdatedAtom, {
    id: nextServerConfigUpdatedNotificationId++,
    payload,
    source,
    ...(keybindingsRevision !== undefined ? { keybindingsRevision } : {}),
  });
}

function subscribeLatest<A>(
  atom: Atom.Atom<A | null>,
  listener: (value: NonNullable<A>) => void,
): () => void {
  return appAtomRegistry.subscribe(
    atom,
    (value) => {
      if (value === null) {
        return;
      }
      listener(value as NonNullable<A>);
    },
    { immediate: true },
  );
}

function useLatestAtomSubscription<A>(
  atom: Atom.Atom<A | null>,
  listener: (value: NonNullable<A>) => void,
): void {
  const listenerRef = useRef(listener);
  listenerRef.current = listener;

  const stableListener = useCallback((value: A | null) => {
    if (value === null) {
      return;
    }
    listenerRef.current(value as NonNullable<A>);
  }, []);

  useAtomSubscribe(atom, stableListener, { immediate: true });
}

export function useServerConfig(): ServerConfig | null {
  return useAtomValue(serverConfigAtom);
}

export function useServerSettings(): ServerSettings {
  return useAtomValue(serverConfigAtom, selectSettings);
}

export function useServerProviders(): ReadonlyArray<ServerProvider> {
  return useAtomValue(serverConfigAtom, selectProviders);
}

export function useServerDiscoveredAgents(): ReadonlyArray<ServerDiscoveredAgent> {
  return useAtomValue(serverConfigAtom, selectDiscoveredAgents);
}

export function useServerDiscoveredSkills(): ReadonlyArray<ServerDiscoveredSkill> {
  return useAtomValue(serverConfigAtom, selectDiscoveredSkills);
}

export function useServerKeybindings(): ServerConfig["keybindings"] {
  return useAtomValue(serverConfigAtom, selectKeybindings);
}

export function useServerAvailableEditors(): ReadonlyArray<EditorId> {
  return useAtomValue(serverConfigAtom, selectAvailableEditors);
}

export function useServerAvailableTerminals(): ReadonlyArray<TerminalApplicationId> {
  return useAtomValue(serverConfigAtom, selectAvailableTerminals);
}

export function useServerKeybindingsConfigPath(): string | null {
  return useAtomValue(serverConfigAtom, selectKeybindingsConfigPath);
}

export function useServerObservability(): ServerConfig["observability"] | null {
  return useAtomValue(serverConfigAtom, selectObservability);
}

/** Whether new local terminals run in the background terminal host; false until known. */
export function useServerTerminalHostEnabled(): boolean {
  return useAtomValue(serverConfigAtom, selectTerminalHostEnabled);
}

/** Whether `BIGBUD_TERMINAL_HOST` overrides the Settings toggle on the running server. */
export function useServerTerminalHostControlledByEnvironment(): boolean {
  return useAtomValue(serverConfigAtom, selectTerminalHostControlledByEnvironment);
}

export function useDefaultChatCwd(): string | null {
  const welcome = useAtomValue(welcomeAtom);
  const serverConfig = useAtomValue(serverConfigAtom);
  const configuredCwd = serverConfig?.settings.defaultChatCwd;

  // The lifecycle welcome payload is resolved by the server, including `~` expansion.
  // Settings updates from the folder picker are absolute and should take effect immediately.
  if (configuredCwd && !configuredCwd.startsWith("~")) {
    return configuredCwd;
  }

  return welcome?.defaultChatCwd ?? null;
}

export function useServerWelcomeSubscription(
  listener: (payload: ServerLifecycleWelcomePayload) => void,
): void {
  useLatestAtomSubscription(welcomeAtom, listener);
}

export function useServerConfigUpdatedSubscription(
  listener: (notification: ServerConfigUpdatedNotification) => void,
): void {
  useLatestAtomSubscription(serverConfigUpdatedAtom, listener);
}
