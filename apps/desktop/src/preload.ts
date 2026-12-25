import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { DesktopBridge } from "@bigbud/contracts";
import type { DesktopCertificateChallengeEvent } from "@bigbud/contracts/server/ipc.desktopCertificate.ts";
import { isBackendStartupState } from "./backend/backendStartupDiagnostics.validation";
import { isDesktopConnectivitySignal } from "./connectivity/connectivitySignals.validation";
import {
  CERTIFICATE_CHALLENGE_EVENT_CHANNEL,
  RESOLVE_CERTIFICATE_CHALLENGE_CHANNEL,
} from "./window/certificateChallenge.channels";
import { isDesktopMenuAction } from "./window/menuAction.validation";
import { desktopIpcChannels } from "./main.channels";
import { isCommandLineToolOffered } from "./commandLine/commandLineTool.gate";
import { isRemoteBackendWindowOffered } from "./window/remoteBackendWindow.gate";
import { createMarkdownFormattingBridge } from "./window/markdownFormatting.preload";
import { createWindowZoomObserver } from "./window/windowZoom.preload";
import { windowMaterialBridge } from "./window/windowMaterial.preload";
import { transferIpcChannels } from "./transfer/transferChannels";
import { createNativeDropCapture } from "./transfer/dropCapture.preload";
import { createFinderPromisePreload } from "./transfer/finderPromise.preload";

const PICK_FOLDER_CHANNEL = "desktop:pick-folder";
const CONFIRM_CHANNEL = "desktop:confirm";
const SET_THEME_CHANNEL = "desktop:set-theme";
const SET_WINDOW_MATERIAL_CHANNEL = "desktop:set-window-material";
const CONTEXT_MENU_CHANNEL = "desktop:context-menu";
const OPEN_EXTERNAL_CHANNEL = "desktop:open-external";
const MENU_ACTION_CHANNEL = "desktop:menu-action";
const UPDATE_STATE_CHANNEL = "desktop:update-state";
const UPDATE_GET_STATE_CHANNEL = "desktop:update-get-state";
const UPDATE_CHECK_CHANNEL = "desktop:update-check";
const UPDATE_DOWNLOAD_CHANNEL = "desktop:update-download";
const UPDATE_INSTALL_CHANNEL = "desktop:update-install";
const GET_WS_URL_CHANNEL = "desktop:get-ws-url";
const GET_MOBILE_BACKEND_BASE_URL_CHANNEL = "desktop:get-mobile-backend-base-url";
const GET_COMPUTER_USE_RUNTIME_STATUS_CHANNEL = "desktop:get-computer-use-runtime-status";
const GET_COMPUTER_USE_PERMISSIONS_STATUS_CHANNEL = "desktop:get-computer-use-permissions-status";
const REQUEST_COMPUTER_USE_PERMISSIONS_CHANNEL = "desktop:request-computer-use-permissions";
const INSTALL_COMPUTER_USE_RUNTIME_CHANNEL = "desktop:install-computer-use-runtime";
const RUN_COMPUTER_USE_DOCTOR_CHANNEL = "desktop:run-computer-use-doctor";
const GET_TAILSCALE_REMOTE_ACCESS_STATUS_CHANNEL = "desktop:get-tailscale-remote-access-status";
const ENABLE_TAILSCALE_REMOTE_ACCESS_CHANNEL = "desktop:enable-tailscale-remote-access";
const DISABLE_TAILSCALE_REMOTE_ACCESS_CHANNEL = "desktop:disable-tailscale-remote-access";
const NOTIFICATIONS_IS_SUPPORTED_CHANNEL = "desktop:notifications-is-supported";
const NOTIFICATIONS_SHOW_CHANNEL = "desktop:notifications-show";
const COPY_TO_CLIPBOARD_CHANNEL = "desktop:copy-to-clipboard";
const REQUEST_FILE_ACCESS_CHANNEL = "desktop:request-file-access";
const BACKEND_STARTUP_STATE_CHANNEL = "desktop:backend-startup-state";
const BACKEND_STARTUP_GET_STATE_CHANNEL = "desktop:backend-startup-get-state";
const GET_WINDOW_ROLE_CHANNEL = "desktop:get-window-role";
const GET_LAUNCH_ID_CHANNEL = "desktop:get-launch-id";
const OPEN_MAIN_WINDOW_CHANNEL = "desktop:open-main-window";
const OPEN_COMPACT_CHAT_CHANNEL = "desktop:open-compact-chat";
const BEGIN_MASCOT_DRAG_CHANNEL = "desktop:begin-mascot-drag";
const MOVE_MASCOT_CHANNEL = "desktop:move-mascot";
const HIDE_COMPACT_CHAT_CHANNEL = "desktop:hide-compact-chat";
const HIDE_MASCOT_CHANNEL = "desktop:hide-mascot";
const DISABLE_FLOATING_ASSISTANT_CHANNEL = "desktop:disable-floating-assistant";
const QUIT_APPLICATION_CHANNEL = "desktop:quit-application";
const RESTART_APPLICATION_CHANNEL = "desktop:restart-application";
const GET_FLOATING_ASSISTANT_ENABLED_CHANNEL = "desktop:get-floating-assistant-enabled";
const SET_FLOATING_ASSISTANT_ENABLED_CHANNEL = "desktop:set-floating-assistant-enabled";
const GET_FLOATING_ASSISTANT_CALLER_CHANNEL = "desktop:get-floating-assistant-caller";
const SET_FLOATING_ASSISTANT_CALLER_CHANNEL = "desktop:set-floating-assistant-caller";
const FLOATING_ASSISTANT_CALLER_CHANGED_CHANNEL = "desktop:floating-assistant-caller-changed";
const emptyBackendStartupState = { generation: 0, startedAt: 0, status: "idle" } as const;
// This is evaluated inside the isolated preload, not supplied by the renderer.
const allowDevelopmentDiagnostics = process.defaultApp === true;

const windowZoom = createWindowZoomObserver(desktopIpcChannels.windowZoomChanged);
const nativeDropCapture = createNativeDropCapture((file) => webUtils.getPathForFile(file as File));
document.addEventListener("drop", (event) => nativeDropCapture.capture(event), true);
const transferBridge = {
  ...createFinderPromisePreload(),
  transferGrantDroppedSources: (targetId: string) => {
    const paths = nativeDropCapture.consume();
    return paths
      ? ipcRenderer.invoke(transferIpcChannels.grantDroppedSources, paths, targetId)
      : Promise.resolve(null);
  },
  transferRegisterPublishedFile: (destinationGrantId: string, assertion: unknown) =>
    ipcRenderer.invoke(transferIpcChannels.registerPublishedFile, destinationGrantId, assertion),
  transferStartDrag: (dragId: string) => {
    const result = ipcRenderer.sendSync(transferIpcChannels.startDrag, dragId);
    return result === true;
  },
  transferGrantSources: (targetId: string) =>
    ipcRenderer.invoke(transferIpcChannels.grantSources, targetId),
  transferPickDestination: (targetId: string) =>
    ipcRenderer.invoke(transferIpcChannels.pickDestination, targetId),
  transferGrantDownloadsPath: (targetId: string) =>
    ipcRenderer.invoke(transferIpcChannels.grantDownloadsPath, targetId),
  transferGrantRemoveHostFiles: (targetId: string) =>
    ipcRenderer.invoke(transferIpcChannels.grantRemoveHostFiles, targetId),
};

let voiceToken: Promise<string> | undefined;
function readVoiceState() {
  const response = ipcRenderer.invoke("voice:state");
  voiceToken ??= response.then((value) => value?.token).catch(() => undefined);
  return response.then((value) => value?.state ?? null);
}
contextBridge.exposeInMainWorld("desktopBridge", {
  voice: {
    getState: readVoiceState,
    command: async (command) => {
      if (!voiceToken) await readVoiceState();
      return ipcRenderer.invoke("voice:command", command, await voiceToken);
    },
    subscribe: (listener) => {
      const handle = (
        _event: Electron.IpcRendererEvent,
        value: import("@bigbud/contracts/voice").VoiceEvent,
      ) => listener(value);
      ipcRenderer.on("voice:event", handle);
      return () => ipcRenderer.removeListener("voice:event", handle);
    },
  },
  externalUsage: {
    getEnabled: () => ipcRenderer.invoke(desktopIpcChannels.externalUsageGetEnabled),
    getSummary: (range, refresh) =>
      ipcRenderer.invoke(desktopIpcChannels.externalUsageGetSummary, range, refresh),
    setScanLease: (leaseId, range) =>
      ipcRenderer.invoke(desktopIpcChannels.externalUsageSetScanLease, leaseId, range),
    onProgress: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, range: unknown, summary: unknown) => {
        if (
          (range === "24h" || range === "7d" || range === "30d" || range === "all") &&
          summary &&
          typeof summary === "object"
        ) {
          listener(range, summary as Parameters<typeof listener>[1]);
        }
      };
      ipcRenderer.on(desktopIpcChannels.externalUsageProgress, handler);
      return () => ipcRenderer.removeListener(desktopIpcChannels.externalUsageProgress, handler);
    },
    setEnabled: (enabled: boolean) =>
      ipcRenderer.invoke(desktopIpcChannels.externalUsageSetEnabled, enabled),
  },
  ...windowMaterialBridge,
  ...transferBridge,
  resourceAwarenessGet: () => ipcRenderer.invoke(desktopIpcChannels.resourceAwarenessGet),
  resourceAwarenessAcknowledge: (ids) =>
    ipcRenderer.invoke(desktopIpcChannels.resourceAwarenessAcknowledge, ids),
  resourceAwarenessMutate: (mutation) =>
    ipcRenderer.invoke(desktopIpcChannels.resourceAwarenessMutate, mutation),
  onResourceAwarenessState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: Parameters<typeof listener>[0]) =>
      listener(state);
    ipcRenderer.on(desktopIpcChannels.resourceAwarenessState, handler);
    return () => ipcRenderer.removeListener(desktopIpcChannels.resourceAwarenessState, handler);
  },
  checkBackendOwnership: (generation) =>
    ipcRenderer.invoke(desktopIpcChannels.checkBackendOwnership, generation),
  recoverBackendOwnership: (generation) =>
    ipcRenderer.invoke(desktopIpcChannels.recoverBackendOwnership, generation),
  getTerminalRenderingPolicy: () =>
    ipcRenderer.invoke(desktopIpcChannels.getTerminalRenderingPolicy),
  systemMonitorSubscribe: (demand) =>
    ipcRenderer.invoke(desktopIpcChannels.systemMonitorSubscribe, demand),
  systemMonitorUpdate: (id, demand) =>
    ipcRenderer.invoke(desktopIpcChannels.systemMonitorUpdate, id, demand),
  systemMonitorUnsubscribe: (id) =>
    ipcRenderer.invoke(desktopIpcChannels.systemMonitorUnsubscribe, id),
  systemMonitorAck: (id, epoch, sequence) =>
    ipcRenderer.invoke(desktopIpcChannels.systemMonitorAck, id, epoch, sequence),
  systemMonitorQuery: (query) => ipcRenderer.invoke(desktopIpcChannels.systemMonitorQuery, query),
  systemMonitorRetry: () => ipcRenderer.invoke(desktopIpcChannels.systemMonitorRetry),
  onSystemMonitorEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
      if (value && typeof value === "object") listener(value as Parameters<typeof listener>[0]);
    };
    ipcRenderer.on(desktopIpcChannels.systemMonitorEvent, handler);
    return () => ipcRenderer.removeListener(desktopIpcChannels.systemMonitorEvent, handler);
  },
  getWindowZoomFactor: windowZoom.getWindowZoomFactor,
  onWindowZoomFactorChange: windowZoom.onWindowZoomFactorChange,
  getWindowRole: () => {
    const result = ipcRenderer.sendSync(GET_WINDOW_ROLE_CHANNEL);
    return result === "main" ||
      result === "mascot" ||
      result === "compact-chat" ||
      result === "remote-backend"
      ? result
      : null;
  },
  getLaunchId: () => {
    const result = ipcRenderer.sendSync(GET_LAUNCH_ID_CHANNEL);
    return typeof result === "string" && result.length > 0 ? result : null;
  },
  openMainWindow: (threadId) => ipcRenderer.invoke(OPEN_MAIN_WINDOW_CHANNEL, threadId),
  openCompactChat: () => ipcRenderer.invoke(OPEN_COMPACT_CHAT_CHANNEL),
  // Decision 2026-11-27: omitted on Windows so the renderer hides its "open" entries.
  ...(isRemoteBackendWindowOffered(process.platform)
    ? {
        openRemoteBackendWindow: (
          profileId: string,
          options?: { readonly workspacePath?: string },
        ) =>
          ipcRenderer.invoke(
            desktopIpcChannels.openRemoteBackendWindow,
            profileId,
            options?.workspacePath === undefined
              ? undefined
              : { workspacePath: options.workspacePath },
          ),
      }
    : {}),
  onRemoteBackendWorkspaceRequest: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, workspacePath: unknown) => {
      if (typeof workspacePath === "string") listener(workspacePath);
    };
    ipcRenderer.on(desktopIpcChannels.remoteBackendWorkspaceRequest, handler);
    return () =>
      ipcRenderer.removeListener(desktopIpcChannels.remoteBackendWorkspaceRequest, handler);
  },
  bindRemoteBackendAssets: (binding) =>
    ipcRenderer.invoke(desktopIpcChannels.bindRemoteBackendAssets, binding),
  compactChatScreenshot: {
    getPending: (threadId) =>
      ipcRenderer.invoke(desktopIpcChannels.getPendingCompactScreenshot, threadId),
    acknowledge: (captureId) =>
      ipcRenderer.invoke(desktopIpcChannels.acknowledgeCompactScreenshot, captureId),
    onAvailable: (listener) => {
      const wrappedListener = () => listener();
      ipcRenderer.on(desktopIpcChannels.compactScreenshotAvailable, wrappedListener);
      return () =>
        ipcRenderer.removeListener(desktopIpcChannels.compactScreenshotAvailable, wrappedListener);
    },
  },
  beginMascotDrag: (point) => ipcRenderer.invoke(BEGIN_MASCOT_DRAG_CHANNEL, point),
  moveMascot: (point) => ipcRenderer.invoke(MOVE_MASCOT_CHANNEL, point),
  hideCompactChat: () => ipcRenderer.invoke(HIDE_COMPACT_CHAT_CHANNEL),
  hideMascot: () => ipcRenderer.invoke(HIDE_MASCOT_CHANNEL),
  disableFloatingAssistant: () => ipcRenderer.invoke(DISABLE_FLOATING_ASSISTANT_CHANNEL),
  quitApplication: () => ipcRenderer.invoke(QUIT_APPLICATION_CHANNEL),
  restartApplication: () => ipcRenderer.invoke(RESTART_APPLICATION_CHANNEL),
  getFloatingAssistantEnabled: () => ipcRenderer.invoke(GET_FLOATING_ASSISTANT_ENABLED_CHANNEL),
  setFloatingAssistantEnabled: (enabled) =>
    ipcRenderer.invoke(SET_FLOATING_ASSISTANT_ENABLED_CHANNEL, enabled),
  getFloatingAssistantCaller: () => ipcRenderer.invoke(GET_FLOATING_ASSISTANT_CALLER_CHANNEL),
  setFloatingAssistantCaller: (caller) =>
    ipcRenderer.invoke(SET_FLOATING_ASSISTANT_CALLER_CHANNEL, caller),
  onFloatingAssistantCallerChange: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, caller: unknown) => {
      if (caller === "chrome" || caller === "logo" || caller === "matte") listener(caller);
    };
    ipcRenderer.on(FLOATING_ASSISTANT_CALLER_CHANGED_CHANNEL, wrappedListener);
    return () =>
      ipcRenderer.removeListener(FLOATING_ASSISTANT_CALLER_CHANGED_CHANNEL, wrappedListener);
  },
  setComputerUseActive: (active) =>
    ipcRenderer.invoke(desktopIpcChannels.setMascotComputerUseActive, active),
  onStopComputerUseRequested: (listener) => {
    const wrappedListener = () => listener();
    ipcRenderer.on(desktopIpcChannels.stopComputerUseRequested, wrappedListener);
    return () =>
      ipcRenderer.removeListener(desktopIpcChannels.stopComputerUseRequested, wrappedListener);
  },
  getWsUrl: () => {
    const result = ipcRenderer.sendSync(GET_WS_URL_CHANNEL);
    return typeof result === "string" ? result : null;
  },
  getMobileBackendBaseUrl: () => {
    const result = ipcRenderer.sendSync(GET_MOBILE_BACKEND_BASE_URL_CHANNEL);
    return typeof result === "string" ? result : null;
  },
  getBackendStartupState: () =>
    ipcRenderer
      .invoke(BACKEND_STARTUP_GET_STATE_CHANNEL)
      .then((state: unknown) =>
        isBackendStartupState(state, allowDevelopmentDiagnostics)
          ? state
          : emptyBackendStartupState,
      ),
  onBackendStartupState: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (isBackendStartupState(state, allowDevelopmentDiagnostics)) listener(state);
    };
    ipcRenderer.on(BACKEND_STARTUP_STATE_CHANNEL, wrappedListener);
    return () => ipcRenderer.removeListener(BACKEND_STARTUP_STATE_CHANNEL, wrappedListener);
  },
  onConnectivitySignal: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, signal: unknown) => {
      if (isDesktopConnectivitySignal(signal)) listener(signal);
    };
    ipcRenderer.on(desktopIpcChannels.connectivitySignal, wrappedListener);
    return () => ipcRenderer.removeListener(desktopIpcChannels.connectivitySignal, wrappedListener);
  },
  getComputerUseRuntimeStatus: () => ipcRenderer.invoke(GET_COMPUTER_USE_RUNTIME_STATUS_CHANNEL),
  getComputerUsePermissionsStatus: () =>
    ipcRenderer.invoke(GET_COMPUTER_USE_PERMISSIONS_STATUS_CHANNEL),
  requestComputerUsePermissions: () => ipcRenderer.invoke(REQUEST_COMPUTER_USE_PERMISSIONS_CHANNEL),
  // Forwards only the optional guarded request; the desktop parses and rechecks it.
  installComputerUseRuntime: (request?: unknown) =>
    ipcRenderer.invoke(INSTALL_COMPUTER_USE_RUNTIME_CHANNEL, request),
  ...(isCommandLineToolOffered(process.platform)
    ? {
        installCommandLineTool: () => ipcRenderer.invoke(desktopIpcChannels.installCommandLineTool),
      }
    : {}),
  ...(process.platform === "darwin"
    ? {
        getSystemPermissions: () => ipcRenderer.invoke(desktopIpcChannels.getSystemPermissions),
        openSystemPermission: (permission: unknown) =>
          ipcRenderer.invoke(desktopIpcChannels.openSystemPermission, permission),
      }
    : {}),
  runComputerUseDoctor: () => ipcRenderer.invoke(RUN_COMPUTER_USE_DOCTOR_CHANNEL),
  getTailscaleRemoteAccessStatus: () =>
    ipcRenderer.invoke(GET_TAILSCALE_REMOTE_ACCESS_STATUS_CHANNEL),
  enableTailscaleRemoteAccess: () => ipcRenderer.invoke(ENABLE_TAILSCALE_REMOTE_ACCESS_CHANNEL),
  disableTailscaleRemoteAccess: () => ipcRenderer.invoke(DISABLE_TAILSCALE_REMOTE_ACCESS_CHANNEL),
  takeOverTailscaleRemoteAccess: () =>
    ipcRenderer.invoke(desktopIpcChannels.takeOverTailscaleRemoteAccess),
  getFilePath: (file: File) => webUtils.getPathForFile(file),
  pickFolder: () => ipcRenderer.invoke(PICK_FOLDER_CHANNEL),
  confirm: (message) => ipcRenderer.invoke(CONFIRM_CHANNEL, message),
  onCertificateChallenge: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, value: unknown) => {
      if (typeof value !== "object" || value === null) return;
      listener(value as DesktopCertificateChallengeEvent);
    };
    ipcRenderer.on(CERTIFICATE_CHALLENGE_EVENT_CHANNEL, wrappedListener);
    return () => ipcRenderer.removeListener(CERTIFICATE_CHALLENGE_EVENT_CHANNEL, wrappedListener);
  },
  resolveCertificateChallenge: (resolution) =>
    ipcRenderer.invoke(RESOLVE_CERTIFICATE_CHALLENGE_CHANNEL, resolution),
  getAppIcon: () => ipcRenderer.sendSync("desktop:get-app-icon"),
  setAppIcon: (preference) => ipcRenderer.invoke("desktop:set-app-icon", preference),
  onAppIcon: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, value: unknown) => listener(value);
    ipcRenderer.on("desktop:app-icon", receive);
    return () => {
      ipcRenderer.off("desktop:app-icon", receive);
    };
  },
  setTheme: (theme) => ipcRenderer.invoke(SET_THEME_CHANNEL, theme),
  setWindowMaterial: (windowMaterial, requestId) =>
    ipcRenderer.invoke(SET_WINDOW_MATERIAL_CHANNEL, windowMaterial, requestId),
  markdownFormatting: createMarkdownFormattingBridge(),
  showContextMenu: (items, position) => ipcRenderer.invoke(CONTEXT_MENU_CHANNEL, items, position),
  openExternal: (url: string) => ipcRenderer.invoke(OPEN_EXTERNAL_CHANNEL, url),
  openPath: (path: string) => ipcRenderer.invoke(desktopIpcChannels.openPath, path),
  showItemInFolder: (path: string) => ipcRenderer.invoke(desktopIpcChannels.showItemInFolder, path),
  onMenuAction: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, action: unknown) => {
      if (!isDesktopMenuAction(action)) return;
      listener(action);
    };

    ipcRenderer.on(MENU_ACTION_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(MENU_ACTION_CHANNEL, wrappedListener);
    };
  },
  sendMenuAction: (action) => {
    ipcRenderer.send(MENU_ACTION_CHANNEL, action);
  },
  maintenance: (input) => ipcRenderer.invoke("desktop:maintenance", input),
  getUpdateState: () => ipcRenderer.invoke(UPDATE_GET_STATE_CHANNEL),
  checkForUpdate: () => ipcRenderer.invoke(UPDATE_CHECK_CHANNEL),
  downloadUpdate: () => ipcRenderer.invoke(UPDATE_DOWNLOAD_CHANNEL),
  installUpdate: () => ipcRenderer.invoke(UPDATE_INSTALL_CHANNEL),
  onUpdateState: (listener) => {
    const wrappedListener = (_event: Electron.IpcRendererEvent, state: unknown) => {
      if (typeof state !== "object" || state === null) return;
      listener(state as Parameters<typeof listener>[0]);
    };

    ipcRenderer.on(UPDATE_STATE_CHANNEL, wrappedListener);
    return () => {
      ipcRenderer.removeListener(UPDATE_STATE_CHANNEL, wrappedListener);
    };
  },
  notifications: {
    isSupported: () => ipcRenderer.invoke(NOTIFICATIONS_IS_SUPPORTED_CHANNEL) as Promise<boolean>,
    show: (input) => ipcRenderer.invoke(NOTIFICATIONS_SHOW_CHANNEL, input) as Promise<boolean>,
  },
  copyToClipboard: (text: string) => ipcRenderer.invoke(COPY_TO_CLIPBOARD_CHANNEL, text),
  requestFileAccess: (level) => ipcRenderer.invoke(REQUEST_FILE_ACCESS_CHANNEL, level),
} satisfies DesktopBridge);
