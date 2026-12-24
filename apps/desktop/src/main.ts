import { installDownloadedUpdateOnQuit } from "./updater/autoUpdater.quietInstall";
import * as Crypto from "node:crypto";
import { registerVoice } from "./voice/desktop";
import { SystemMonitorBridge } from "./system-monitor/bridge";
import { getDesktopMonitorRoots } from "./system-monitor/ownership";
import { stopDesktopResourceAwareness } from "./main.systemMonitor";

import { app, BrowserWindow, dialog, powerMonitor } from "electron";

import {
  clearUpdatePollTimer,
  checkForUpdates,
  emitUpdateState,
  getUpdateState,
} from "./updater/autoUpdater";
import { initBackendManager, stopBackend } from "./backend/backendManager";
import { writeBackendQuitHint } from "./backend/backendLifecycleHintPipe";
import { stopCuaDriverDaemon } from "./backend/cuaDriver.daemon";
import { configureBackendStartupState } from "./backend/backendStartupState";
import { recordMainProcessCrash as recordCrash } from "./main.mainProcessCrash";
import {
  formatErrorMessage,
  formatErrorDiagnostics,
  initializePackagedLogging,
  type QueuedLogSink,
  resolveDesktopLogDir,
  writeDesktopLogHeader,
} from "./logging/logging";
import {
  configureApplicationMenu,
  getSafeExternalUrl,
  makeResolveIconPath,
} from "./window/menuManager";
import { createWindow } from "./window/windowManager";
import { installAppIcon } from "./main.appIcon";
import { configureAppIdentity, resolveUserDataPath } from "./main.appIdentity";
import { createAppQuitActions } from "./main.appQuitActions";
import { registerDesktopProtocol, registerDesktopSchemeAsPrivileged } from "./main.protocol";
import {
  applyLinuxRuntimeSwitches,
  installDesktopSingleInstanceLock,
  registerDesktopRuntimeMonitoring,
} from "./main.runtime";
import { desktopIpcChannels } from "./main.channels";
import { resolveDesktopMainConfig } from "./main.config";
import { DesktopWindowRegistry } from "./window/DesktopWindowRegistry";
import { DesktopPreferencesStore } from "./window/desktopPreferences";
import { FloatingAssistantWindows } from "./window/floatingAssistantWindows";
import { bootstrapDesktop } from "./main.bootstrap";
import { registerFloatingAssistantIpc } from "./main.floatingAssistant";
import { registerDesktopShutdownSignals } from "./main.shutdownSignals";
import { stopDesktopConnectivitySignals } from "./connectivity/connectivitySignals.main";
import {
  createDesktopQuitTeardown,
  registerQuitTeardownAppHandlers,
  registerQuitTeardownPowerMonitor,
  withQuitIntentReason,
} from "./main.quitTeardown";

const channels = desktopIpcChannels;
const mainConfig = resolveDesktopMainConfig(app, __dirname);
const {
  appDisplayName: APP_DISPLAY_NAME,
  appUserModelId: APP_USER_MODEL_ID,
  baseDir: BASE_DIR,
  cuaDriverHostBundleId: CUA_DRIVER_HOST_BUNDLE_ID,
  desktopLinuxRuntimeConfig,
  desktopRuntimeInfo,
  desktopScheme: DESKTOP_SCHEME,
  isDevelopment,
  isDevelopmentDiagnostics,
  legacyUserDataDirName: LEGACY_USER_DATA_DIR_NAME,
  linuxDesktopEntryName: LINUX_DESKTOP_ENTRY_NAME,
  linuxGpuFallbackMarkerPath: LINUX_GPU_FALLBACK_MARKER_PATH,
  linuxWmClass: LINUX_WM_CLASS,
  rootDir: ROOT_DIR,
  serverSettingsPath: SERVER_SETTINGS_PATH,
  userDataDirName: USER_DATA_DIR_NAME,
} = mainConfig;
const LOG_FILE_MAX_BYTES = 10 * 1024 * 1024;
const LOG_FILE_MAX_FILES = 10;
const APP_RUN_ID = Crypto.randomBytes(6).toString("hex");

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
let voice: ReturnType<typeof registerVoice> | undefined;
let desktopProtocolRegistered = false;
let desktopLogSink: QueuedLogSink | null = null;
let backendLogSink: QueuedLogSink | null = null;
let restoreStdIoCapture: (() => void) | null = null;
const windowRegistry = new DesktopWindowRegistry(() => {
  if (!isQuitting) appQuitActions.quit("last-window-closed");
});
const systemMonitor = new SystemMonitorBridge(app.isPackaged, getDesktopMonitorRoots);
let desktopPreferences: DesktopPreferencesStore;
let floatingAssistantWindows: FloatingAssistantWindows;

// Resolved once after logging init.
const resolveIconPath = makeResolveIconPath(__dirname, process.resourcesPath ?? "", isDevelopment);
const desktopAppIdentity = {
  appDisplayName: APP_DISPLAY_NAME,
  appUserModelId: APP_USER_MODEL_ID,
  legacyUserDataDirName: LEGACY_USER_DATA_DIR_NAME,
  linuxDesktopEntryName: LINUX_DESKTOP_ENTRY_NAME,
  resolveIconPath,
  rootDir: ROOT_DIR,
  userDataDirName: USER_DATA_DIR_NAME,
} as const;

// Must happen before logging initialization so packaged crash logs follow the
// Electron user-data location (including legacy-profile migration).
app.setPath(
  "userData",
  resolveUserDataPath({
    legacyUserDataDirName: LEGACY_USER_DATA_DIR_NAME,
    userDataDirName: USER_DATA_DIR_NAME,
  }),
);
desktopPreferences = new DesktopPreferencesStore(app.getPath("userData"), logHeader);
// Quit teardown stops the backend and every main-process service, once (see main.quitTeardown).
const quitTeardown = createDesktopQuitTeardown({
  appInstance: app,
  tryQuietUpdateOnQuit: installDownloadedUpdateOnQuit,
  log: logHeader,
  markQuitting: () => (isQuitting = true),
  stopRuntime: () => {
    voice?.close();
    systemMonitor.stop();
    stopDesktopConnectivitySignals();
    stopDesktopResourceAwareness();
    floatingAssistantWindows.destroyForQuit();
    clearUpdatePollTimer();
    stopBackend();
    stopCuaDriverDaemon();
    restoreStdIoCapture?.();
    flushDiagnosticLogs();
  },
  sendQuitHint: writeBackendQuitHint,
});
const { prepareForAppQuit } = quitTeardown;
// Quit and Restart only begin the quit; the `before-quit` handshake announces it, then tears down.
const appQuitActions = withQuitIntentReason(
  createAppQuitActions({
    appInstance: app,
    isDevelopment,
    prepareForAppQuit: (reason) => logHeader(`${reason} requested`),
  }),
  quitTeardown,
);
floatingAssistantWindows = new FloatingAssistantWindows({
  desktopDir: __dirname,
  desktopScheme: DESKTOP_SCHEME,
  getSafeExternalUrl,
  isDevelopment,
  onOpenMain: () => openMainWindow(),
  onQuit: () => appQuitActions.quit("floating-assistant-menu-quit"),
  onRestart: () => appQuitActions.restart("floating-assistant-menu-restart"),
  preferences: desktopPreferences,
  registry: windowRegistry,
  resolveIconPath,
  spellcheckEnabled: desktopLinuxRuntimeConfig.spellcheckEnabled,
});
const LOG_DIR = resolveDesktopLogDir(app.getPath("userData"));

function logHeader(message: string): void {
  writeDesktopLogHeader(message, desktopLogSink, APP_RUN_ID);
}

function flushDiagnosticLogs(): void {
  desktopLogSink?.flush();
  backendLogSink?.flush();
}

function recordMainProcessCrash(error: unknown): void {
  recordCrash(error, isDevelopmentDiagnostics);
}

installDesktopSingleInstanceLock(app, openMainWindow, appQuitActions.quitDuplicateInstance);

registerDesktopSchemeAsPrivileged(DESKTOP_SCHEME);

function handleFatalStartupError(stage: string, error: unknown): void {
  recordMainProcessCrash(error);
  const message = formatErrorMessage(error);
  const detail =
    error instanceof Error && typeof error.stack === "string" ? `\n${error.stack}` : "";
  logHeader(`fatal startup error stage=${stage} error=${formatErrorDiagnostics(error)}`);
  console.error(`[desktop] fatal startup error (${stage})`, error);
  quitTeardown.skipHandshake("fatal-startup-error");
  if (!isQuitting) {
    isQuitting = true;
    dialog.showErrorBox("bigbud failed to start", `Stage: ${stage}\n${message}${detail}`);
  }
  stopBackend();
  stopCuaDriverDaemon();
  restoreStdIoCapture?.();
  flushDiagnosticLogs();
  appQuitActions.quitAfterFatalError();
}

// Packaged logging initialisation (runs synchronously at module load)

const loggingResult = initializePackagedLogging(
  LOG_DIR,
  LOG_FILE_MAX_BYTES,
  LOG_FILE_MAX_FILES,
  APP_RUN_ID,
);
desktopLogSink = loggingResult.desktopLogSink;
backendLogSink = loggingResult.backendLogSink;
restoreStdIoCapture = loggingResult.restoreStdIoCapture;

// Global safety net: pipe/connection errors from a dying backend child
// must not bring down the main process with a raw crash dialog.
process.on("uncaughtException", (error) => {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ECONNRESET" || code === "EPIPE" || code === "ENOTCONN") {
    logHeader(`swallowed uncaught ${code}: ${formatErrorMessage(error)}`);
    console.error(`[desktop] swallowed uncaught ${code}`, error);
    return;
  }

  logHeader(`uncaughtException: ${formatErrorDiagnostics(error)}`);
  console.error("[desktop] uncaughtException", error);
  recordMainProcessCrash(error);
  if (!isQuitting) {
    isQuitting = true;
    quitTeardown.skipHandshake("uncaught-exception");
    dialog.showErrorBox("bigbud encountered an unexpected error", formatErrorMessage(error));
    stopBackend();
    stopCuaDriverDaemon();
    restoreStdIoCapture?.();
    flushDiagnosticLogs();
    appQuitActions.quitAfterFatalError();
  }
});

process.on("unhandledRejection", (reason) => {
  logHeader(`unhandledRejection: ${formatErrorDiagnostics(reason)}`);
  console.error("[desktop] unhandledRejection", reason);
});

applyLinuxRuntimeSwitches(app, LINUX_WM_CLASS, desktopLinuxRuntimeConfig);

configureAppIdentity({
  ...desktopAppIdentity,
});

// Window factory (thin wrapper that closes over main.ts state)

function makeWindow(searchParams?: Readonly<Record<string, string>>): BrowserWindow {
  const window = createWindow({
    searchParams,
    appDisplayName: APP_DISPLAY_NAME,
    desktopScheme: DESKTOP_SCHEME,
    isDevelopment,
    desktopDir: __dirname,
    menuActionChannel: channels.menuAction,
    spellcheckEnabled: desktopLinuxRuntimeConfig.spellcheckEnabled,
    resolveIconPath,
    getSafeExternalUrl,
    emitUpdateState,
    onWindowClosed: (w) => {
      if (mainWindow === w) mainWindow = null;
    },
  });
  if (!searchParams) windowRegistry.register("main", window);
  return window;
}

function openMainWindow(threadId?: string): BrowserWindow {
  const window = mainWindow ?? makeWindow();
  mainWindow = window;
  const show = () => {
    if (window.isMinimized()) window.restore();
    if (!window.isVisible()) window.show();
    window.focus();
    if (threadId) window.webContents.send(channels.menuAction, `open-thread:${threadId}`);
  };
  if (window.webContents.isLoadingMainFrame()) window.webContents.once("did-finish-load", show);
  else show();
  return window;
}

// Stop listening before the asynchronous update and backend quit handshake.
app.once("before-quit", () => voice?.close());
registerQuitTeardownAppHandlers(app, quitTeardown);

app
  .whenReady()
  .then(() => {
    logHeader("app ready");
    voice = registerVoice(windowRegistry, ROOT_DIR, openMainWindow, () => resolveIconPath("png"));
    registerQuitTeardownPowerMonitor(powerMonitor, quitTeardown);
    registerDesktopRuntimeMonitoring({
      appInstance: app,
      runtimeConfig: desktopLinuxRuntimeConfig,
      linuxGpuFallbackMarkerPath: LINUX_GPU_FALLBACK_MARKER_PATH,
      log: logHeader,
    });
    app.on("render-process-gone", (_event, _webContents, details) => {
      logHeader(`renderer process gone reason=${details.reason} exitCode=${details.exitCode}`);
    });

    initBackendManager({
      rootDir: ROOT_DIR,
      baseDir: BASE_DIR,
      cuaDriverBaseDir: mainConfig.cuaDriverBaseDir,
      backendMaxOldSpaceMb: desktopLinuxRuntimeConfig.backendMaxOldSpaceMb,
      cuaDriverHostBundleId: CUA_DRIVER_HOST_BUNDLE_ID,
      serverSettingsPath: SERVER_SETTINGS_PATH,
      getIsQuitting: () => isQuitting,
      getBackendLogSink: () => backendLogSink,
      isDevelopmentDiagnostics,
      runId: APP_RUN_ID,
    });
    configureBackendStartupState(channels.backendStartupState, isDevelopmentDiagnostics);

    configureAppIdentity(desktopAppIdentity);
    installAppIcon(isDevelopment, desktopPreferences);
    desktopProtocolRegistered = registerDesktopProtocol({
      desktopScheme: DESKTOP_SCHEME,
      isDevelopment,
      isRegistered: desktopProtocolRegistered,
      rootDir: ROOT_DIR,
    });
    configureApplicationMenu({
      menuActionChannel: channels.menuAction,
      getMainWindow: () => mainWindow,
      setMainWindow: (w) => {
        mainWindow = w;
      },
      makeWindow,
      checkForUpdates,
      getUpdateState,
      isDevelopment,
    });
    void bootstrapDesktop({
      baseDir: mainConfig.cuaDriverBaseDir,
      backendStateDir: mainConfig.backendStateDir,
      backendArtifactId: `bigbud-server@${app.getVersion()}`,
      channels,
      cuaDriverHostBundleId: CUA_DRIVER_HOST_BUNDLE_ID,
      computerUseGuard: {
        rootDir: ROOT_DIR,
        desktopDir: __dirname,
        developmentRoot: mainConfig.computerUseDevelopmentRoot,
      },
      desktopPreferences,
      desktopRuntimeInfo,
      floatingAssistantWindows,
      getIsQuitting: () => isQuitting,
      getMainWindow: () => mainWindow,
      openMainWindow,
      isDevelopment,
      isPackaged: app.isPackaged,
      logHeader,
      makeWindow,
      prepareForAppQuit,
      resumeNormalQuit: quitTeardown.resumeNormalQuit,
      runQuitHandshake: quitTeardown.runHandshake,
      systemMonitor,
      registerFloatingAssistantIpc: () =>
        registerFloatingAssistantIpc({
          appQuitActions,
          channels,
          desktopPreferences,
          floatingAssistantWindows,
          openMainWindow,
          windowRegistry,
        }),
      resolveIconPath,
      resourcesPath: process.resourcesPath,
      serverSettingsPath: SERVER_SETTINGS_PATH,
      tailscaleServeHttpsPort: mainConfig.tailscaleServeHttpsPort,
      setIsQuitting: (value) => (isQuitting = value),
      setMainWindow: (window) => {
        mainWindow = window;
      },
      windowRegistry,
    }).catch((error) => {
      handleFatalStartupError("bootstrap", error);
    });

    app.on("activate", () => {
      openMainWindow();
    });
  })
  .catch((error) => {
    handleFatalStartupError("whenReady", error);
  });

app.on("window-all-closed", () => windowRegistry.checkForExit());

// A signal to Electron main (dev launcher, service manager, OS) quits without a quit hint.
registerDesktopShutdownSignals(prepareForAppQuit, () => app.quit());
