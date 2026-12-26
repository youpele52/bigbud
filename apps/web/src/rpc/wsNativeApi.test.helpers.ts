import {
  type KanbanCard,
  type KanbanDeleteResult,
  type KanbanListResult,
  type Note,
  type NotesDeleteResult,
  type NotesListResult,
  type OrchestrationDeliveryStreamItem,
  type ProjectDirectoryWatchEvent,
  type TerminalEvent,
} from "@bigbud/contracts";
import type { ContextMenuItem } from "@bigbud/contracts";
import { afterEach, beforeAll, beforeEach, vi, type Mock } from "vitest";

import type { WsRpcClient } from "./wsRpcClient";
export { baseServerConfig, defaultProviders } from "./wsNativeApi.test.fixtures";
export { makeDesktopBridge } from "./wsNativeApi.test.desktopBridge";
type DeepMock<T> = {
  [P in keyof T]: T[P] extends (...args: any[]) => any
    ? Mock
    : T[P] extends object
      ? DeepMock<T[P]>
      : T[P];
};

export const showContextMenuFallbackMock =
  vi.fn<
    <T extends string>(
      items: readonly ContextMenuItem<T>[],
      position?: { x: number; y: number },
    ) => Promise<T | null>
  >();

function registerListener<T>(listeners: Set<(event: T) => void>, listener: (event: T) => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const terminalEventListeners = new Set<(event: TerminalEvent) => void>();
export const orchestrationEventListeners = new Set<
  (event: OrchestrationDeliveryStreamItem) => void
>();
export const projectDirectoryEventListeners = new Set<
  (event: ProjectDirectoryWatchEvent) => void
>();

export const rpcClientMock: DeepMock<WsRpcClient> = {
  organization: { status: vi.fn(), engagement: vi.fn() },
  worktrees: {
    list: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    select: vi.fn(),
    operations: vi.fn(),
    recover: vi.fn(),
  },
  transfers: {
    start: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    cancel: vi.fn(),
    clearHistory: vi.fn(),
    list: vi.fn(),
    subscribe: vi.fn(),
    getPublishedGrant: vi.fn(),
    recordFinderDelivery: vi.fn(),
    removeTransferFiles: vi.fn(),
    beginBrowserUpload: vi.fn(),
    uploadBrowserPart: vi.fn(),
  },
  dispose: vi.fn(),
  reconnect: vi.fn(),
  reconnectNow: vi.fn(() => false),
  computerUse: { subscribeActivity: vi.fn(), stop: vi.fn() },
  search: { query: vi.fn() },
  terminal: {
    remoteInventory: vi.fn(),
    remoteAttach: vi.fn(),
    remoteDetach: vi.fn(),
    remoteStop: vi.fn(),
    retainedShellOwners: vi.fn(),
    forgetRetainedShellOwners: vi.fn(),
    projectRetainedShellOwners: vi.fn(),
    forgetProjectRetainedShellOwners: vi.fn(),
    shellProfiles: vi.fn(),
    wslDistributions: vi.fn(),
    agentHookInstall: vi.fn(),
    agentHookRelays: vi.fn(),
    snapshot: vi.fn(),
    recovery: vi.fn(),
    open: vi.fn(),
    write: vi.fn(),
    resize: vi.fn(),
    clear: vi.fn(),
    restart: vi.fn(),
    close: vi.fn(),
    onEvent: vi.fn((listener: (event: TerminalEvent) => void) =>
      registerListener(terminalEventListeners, listener),
    ),
    subscribeSession: vi.fn(() => () => undefined),
    ackOutput: vi.fn(),
    search: vi.fn(),
    view: vi.fn(),
    stagePasteFile: vi.fn(),
    keepOpen: vi.fn(),
    retrySetup: vi.fn(),
    closeDrainingHosts: vi.fn(),
    commandHistoryList: vi.fn(),
    commandHistoryRecord: vi.fn(),
    commandHistoryClear: vi.fn(),
    commandSuggestionAi: vi.fn(),
  },
  browser: {
    completeCommand: vi.fn(),
    revokeLease: vi.fn(),
    getLeases: vi.fn(),
    onCommand: vi.fn(),
  },
  projects: {
    listDirectory: vi.fn(),
    onDirectoryChange: vi.fn((_, listener: (event: ProjectDirectoryWatchEvent) => void) =>
      registerListener(projectDirectoryEventListeners, listener),
    ),
    readFilePreview: vi.fn(),
    searchFileContents: vi.fn(),
    searchEntries: vi.fn(),
    writeFile: vi.fn(),
    writeFileProgress: vi.fn(),
    writeFileUpload: vi.fn(),
    readFilePreviewPart: vi.fn(),
    authorizeFilePreview: vi.fn(),
    statFile: vi.fn(),
    entryActions: vi.fn(),
    createDirectory: vi.fn(),
    deleteEntry: vi.fn(),
  },
  notes: {
    list: vi.fn<(...args: any[]) => Promise<NotesListResult>>(),
    get: vi.fn<(...args: any[]) => Promise<Note>>(),
    create: vi.fn<(...args: any[]) => Promise<Note>>(),
    update: vi.fn<(...args: any[]) => Promise<Note>>(),
    delete: vi.fn<(...args: any[]) => Promise<NotesDeleteResult>>(),
  },
  kanban: {
    list: vi.fn<(...args: any[]) => Promise<KanbanListResult>>(),
    get: vi.fn<(...args: any[]) => Promise<KanbanCard>>(),
    create: vi.fn<(...args: any[]) => Promise<KanbanCard>>(),
    update: vi.fn<(...args: any[]) => Promise<KanbanCard>>(),
    delete: vi.fn<(...args: any[]) => Promise<KanbanDeleteResult>>(),
    move: vi.fn<(...args: any[]) => Promise<KanbanCard>>(),
    reorder: vi.fn<(...args: any[]) => Promise<KanbanCard>>(),
  },
  teach: {
    listProjects: vi.fn(),
  },
  shell: {
    openInEditor: vi.fn(),
    openInTerminal: vi.fn(),
    openPath: vi.fn(),
  },
  git: {
    pull: vi.fn(),
    fetch: vi.fn(),
    discardChanges: vi.fn(),
    refreshStatus: vi.fn(),
    listCommits: vi.fn(),
    getCommitDetails: vi.fn(),
    getCommitFileDiff: vi.fn(),
    readWorkingTreeDiff: vi.fn(),
    runStackedAction: vi.fn(),
    listBranches: vi.fn(),
    createWorktree: vi.fn(),
    removeWorktree: vi.fn(),
    createBranch: vi.fn(),
    renameBranch: vi.fn(),
    deleteBranch: vi.fn(),
    checkout: vi.fn(),
    init: vi.fn(),
    resolvePullRequest: vi.fn(),
    preparePullRequestThread: vi.fn(),
    onStatus: vi.fn(),
  },
  server: {
    listRemoteBackendRelayProfiles: vi.fn(),
    openRemoteBackendRelay: vi.fn(),
    closeRemoteBackendRelay: vi.fn(),
    setupRemoteBackend: vi.fn(),
    getRemoteBackendDetails: vi.fn(),
    stopRemoteBackend: vi.fn(),
    convertWorkspaceMode: vi.fn(),
    requestRemoteRuntimeUpdate: vi.fn(),
    getRemoteRuntimeUpdateStatus: vi.fn(),
    consentRemoteRuntimeUpdateInterruption: vi.fn(),
    cancelRemoteRuntimeUpdate: vi.fn(),
    ping: vi.fn(),
    getConfig: vi.fn(),
    refreshProviders: vi.fn(),
    refreshUsageLimits: vi.fn(),
    activateCliProxy: vi.fn(),
    verifyExecutionTarget: vi.fn(),
    sampleSshMonitor: vi.fn(),
    listConnectedSshMonitors: vi.fn(),
    listSshConfigHosts: vi.fn(),
    listRemoteFolders: vi.fn(),
    probeRemoteHostProviders: vi.fn(),
    setupTerminalHelper: vi.fn(),
    installRemoteAgent: vi.fn(),
    getRemoteAgentManualInstall: vi.fn(),
    removeRemoteAgent: vi.fn(),
    connectRemoteAgent: vi.fn(),
    restartRemoteAgent: vi.fn(),
    getRemoteAgentRestartStatus: vi.fn(),
    disconnectExecutionTarget: vi.fn(),
    connectExecutionTarget: vi.fn(),
    listDisconnectedExecutionTargets: vi.fn(),
    getRemoteAgentUpdateStatus: vi.fn(),
    unlockSshKey: vi.fn(),
    unlockSshPassword: vi.fn(),
    trustSshHost: vi.fn(),
    sshKeyboardInteractive: vi.fn(),
    approveSshProxyCommand: vi.fn(),
    upsertKeybinding: vi.fn(),
    getEditableKeybindings: vi.fn(),
    editKeybindings: vi.fn(),
    getSettings: vi.fn(),
    updateSettings: vi.fn(),
    getDatabaseCompactionStatus: vi.fn(),
    previewDatabaseCompaction: vi.fn(),
    startDatabaseCompaction: vi.fn(),
    previewThreadRetention: vi.fn(),
    startThreadRetention: vi.fn(),
    getThreadRetentionRun: vi.fn(),
    listThreadRetentionRuns: vi.fn(),
    setThreadRetentionPolicy: vi.fn(),
    setThreadPinned: vi.fn(),
    readDocumentUrl: vi.fn(),
    writeHandoffDocument: vi.fn(),
    retryTextGeneration: vi.fn(),
    getBackendDrainConsent: vi.fn(),
    decideBackendDrainConsent: vi.fn(),
    getSshOwnerAdmission: vi.fn(),
    drainSshOwnerIdentifiedPanes: vi.fn(),
    subscribeSshConnectionStates: vi.fn(() => () => undefined),
    subscribeMoments: vi.fn(() => () => undefined),
    claimMetadataWarnings: vi.fn(),
    acknowledgeMetadataWarning: vi.fn(),
    claimTextGenerationFallbacks: vi.fn(),
    getRecentSuccessfulModel: vi.fn(),
    startHandoffJob: vi.fn(),
    getHandoffJob: vi.fn(),
    getOpencodeV2ThreadToolsSetup: vi.fn(),
    copilotRuntime: vi.fn(),
    peerPairing: vi.fn(),
    createMobileRemotePairing: vi.fn(),
    listMobileRemoteSessions: vi.fn(),
    revokeMobileRemoteSession: vi.fn(),
    exportThreadContext: vi.fn(),
    getAutomation: vi.fn(),
    listAutomations: vi.fn(),
    listAllAutomations: vi.fn(),
    createAutomation: vi.fn(),
    createOwnedAutomation: vi.fn(),
    updateAutomation: vi.fn(),
    pauseAutomation: vi.fn(),
    resumeAutomation: vi.fn(),
    deleteAutomation: vi.fn(),
    triggerAutomation: vi.fn(),
    listAutomationRuns: vi.fn(),
    getUsageSummary: vi.fn(),
    getWsConnectionDiagnostics: vi.fn(),
    stopSubagent: vi.fn(),
    providerControls: vi.fn(),
    subscribeConfig: vi.fn(),
    subscribeLifecycle: vi.fn(),
  },
  orchestration: {
    getSidebarThreadCatalog: vi.fn(),
    getStartupProjectCatalog: vi.fn(),
    searchConversationMessages: vi.fn(),
    getProjectThreadSummaries: vi.fn(),
    getOrganizationThreadSummaries: vi.fn(),
    getSelectedThreadDetail: vi.fn(),
    getThreadOwnership: vi.fn(),
    getCommandOutcome: vi.fn(),
    getTurnActivities: vi.fn(),
    getMessageTextChunk: vi.fn(),
    getProjectWorktreePaths: vi.fn(),
    startThreadBranch: vi.fn(),
    getThreadBranchCopy: vi.fn(),
    dispatchCommand: vi.fn(),
    getTurnDiff: vi.fn(),
    getFullThreadDiff: vi.fn(),
    replayEvents: vi.fn(),
    acknowledgeDelivery: vi.fn(),
    acknowledgeDeliveryBaseline: vi.fn(),
    onDomainEvent: vi.fn(
      (_input: unknown, listener: (event: OrchestrationDeliveryStreamItem) => void) =>
        registerListener(orchestrationEventListeners, listener),
    ),
    onThinkingDelta: vi.fn(),
  },
};

vi.mock("./wsRpcClient", () => {
  return {
    getWsRpcClient: () => rpcClientMock,
    __resetWsRpcClientForTests: vi.fn(),
  };
});

vi.mock("../utils/context-menu", () => ({
  showContextMenuFallback: showContextMenuFallbackMock,
}));

export function emitEvent<T>(listeners: Set<(event: T) => void>, event: T) {
  for (const listener of listeners) {
    listener(event);
  }
}

function getWindowForTest(): Window & typeof globalThis & { desktopBridge?: unknown } {
  const testGlobal = globalThis as typeof globalThis & {
    window?: Window & typeof globalThis & { desktopBridge?: unknown };
  };
  if (!testGlobal.window) {
    testGlobal.window = {} as Window & typeof globalThis & { desktopBridge?: unknown };
  }
  return testGlobal.window;
}

beforeAll(async () => {
  getWindowForTest();
  await import("./wsNativeApi");
}, 60_000);

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  showContextMenuFallbackMock.mockReset();
  terminalEventListeners.clear();
  orchestrationEventListeners.clear();
  projectDirectoryEventListeners.clear();
  Reflect.deleteProperty(getWindowForTest(), "desktopBridge");
});

afterEach(() => {
  vi.restoreAllMocks();
});
