import type { DesktopWindowMaterial } from "../core/settings";
import type { DesktopBackendStartupState, DesktopConnectivitySignal } from "./ipc.desktop";
import type {
  DesktopRuntimeArch,
  DesktopRuntimeInfo,
  DesktopRuntimePlatform,
  DesktopUpdateActionResult,
  DesktopUpdateCheckResult,
  DesktopUpdateState,
  DesktopUpdateStatus,
} from "./ipc.desktop";
import type { DesktopCertificateChallengeBridge } from "./ipc.desktopCertificate";
import type { DesktopCommandLineBridge } from "./ipc.desktopCommandLine";
import type { DesktopMarkdownFormattingBridge } from "./ipc.desktopMarkdownFormatting";
import type { DesktopComputerUseBridge } from "./ipc.desktopComputerUse";
import type { DesktopSystemMonitorBridge } from "../system-monitor/types";
import type { DesktopScreenshotBridge } from "./ipc.desktopScreenshot";
import type { DesktopShellPathBridge } from "./ipc.desktopShellPath";
import type { DesktopSystemPermissionsBridge } from "./ipc.desktopSystemPermissions";
import type { DesktopRemoteBackendBridge } from "./ipc.desktopRemoteBackend";
import type { DesktopExternalUsageBridge } from "./externalUsage";
import type { TerminalRenderingPolicy } from "./ipc.terminal";
import type { DesktopWindowMaterialState } from "./ipc.windowMaterial";
import type { TransferGrant, TransferPublishedGrant } from "../transfer/transfer.schema";
import type { FinderDropReceipt } from "../transfer/finderDrop.schema";

export type {
  DesktopRuntimeArch,
  DesktopRuntimeInfo,
  DesktopRuntimePlatform,
  DesktopUpdateActionResult,
  DesktopUpdateCheckResult,
  DesktopUpdateState,
  DesktopUpdateStatus,
} from "./ipc.desktop";
export * from "./ipc.desktopComputerUse";
export type * from "./ipc.desktopCommandLine";
export type * from "./ipc.desktopRemoteBackend";
export type * from "./ipc.desktopShellPath";
export type { NativeApi } from "./ipc.nativeApi";

export interface ContextMenuItem<T extends string = string> {
  id: T;
  label: string;
  separator?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  /** Shows a check mark when true; omit for items that are not toggles or choices. */
  checked?: boolean;
  /** One level of submenu items. A parent item is never returned as the clicked id. */
  children?: readonly ContextMenuItem<T>[];
}

export type DesktopTheme = "light" | "dark" | "system";
export type DesktopWindowRole = "main" | "mascot" | "compact-chat" | "remote-backend";
export type FloatingAssistantCaller = "chrome" | "logo" | "matte";

export interface CompactChatLinkHandoff {
  readonly type: "compact-chat-link";
  readonly threadId: string;
  readonly href: string;
  readonly workspaceRoot: string | null;
}

export interface DesktopRendererReadyAction {
  readonly type: "desktop-renderer-ready";
  readonly role: "main";
}

export type DesktopMenuAction = string | CompactChatLinkHandoff | DesktopRendererReadyAction;

export interface DesktopNotificationInput {
  title: string;
  body?: string;
  silent?: boolean;
  threadId?: string;
}

/** A Serve handler on this channel's HTTPS port that this app did not set up. */
export interface DesktopTailscaleServeConflict {
  /** Loopback port the existing "/" handler forwards to; null for other handler kinds. */
  loopbackPort: number | null;
  /** Set only when local evidence ties the handler to another bigbud backend. */
  bigbudOwnerLabel: string | null;
  /** True only for another bigbud backend: the UI may offer an explicit take over. */
  canTakeOver: boolean;
}

export interface DesktopTailscaleRemoteAccessStatus {
  installed: boolean;
  running: boolean;
  online: boolean;
  serving: boolean;
  /** `https://<host>` for port 443, otherwise `https://<host>:<httpsPort>`. */
  remoteBaseUrl: string | null;
  /** This channel's own Tailscale Serve HTTPS port. */
  httpsPort: number;
  conflict: DesktopTailscaleServeConflict | null;
  error: string | null;
}

export interface DesktopBridge
  extends
    DesktopCommandLineBridge,
    DesktopMarkdownFormattingBridge,
    DesktopComputerUseBridge,
    DesktopCertificateChallengeBridge,
    DesktopScreenshotBridge,
    DesktopRemoteBackendBridge,
    DesktopShellPathBridge,
    DesktopSystemMonitorBridge,
    DesktopSystemPermissionsBridge {
  voice?: import("../voice.ts").VoiceBridge;
  externalUsage?: DesktopExternalUsageBridge;
  getWindowRole?: () => DesktopWindowRole | null;
  /** One id per desktop app process: the same across reloads and windows, new on restart. */
  getLaunchId?: () => string | null;
  /** This window's page zoom factor; 1 is actual size. */
  getWindowZoomFactor?: () => number;
  /** Calls `listener` with the new page zoom factor whenever this window is zoomed. */
  onWindowZoomFactorChange?: (listener: (zoomFactor: number) => void) => () => void;
  getTerminalRenderingPolicy?: () => Promise<TerminalRenderingPolicy>;
  openMainWindow?: (threadId?: string) => Promise<boolean>;
  openCompactChat?: () => Promise<boolean>;
  beginMascotDrag?: (point: { x: number; y: number }) => Promise<boolean>;
  moveMascot?: (point: { x: number; y: number }) => Promise<boolean>;
  hideCompactChat?: () => Promise<boolean>;
  hideMascot?: () => Promise<boolean>;
  disableFloatingAssistant?: () => Promise<boolean>;
  quitApplication?: () => Promise<void>;
  restartApplication?: () => Promise<void>;
  getFloatingAssistantEnabled?: () => Promise<boolean>;
  setFloatingAssistantEnabled?: (enabled: boolean) => Promise<boolean>;
  getFloatingAssistantCaller?: () => Promise<FloatingAssistantCaller>;
  setFloatingAssistantCaller?: (caller: FloatingAssistantCaller) => Promise<boolean>;
  onFloatingAssistantCallerChange?: (
    listener: (caller: FloatingAssistantCaller) => void,
  ) => () => void;
  /** Mascot only: whether the mascot menu offers "Stop computer use". */
  setComputerUseActive?: (active: boolean) => Promise<boolean>;
  /** Mascot only: the user chose "Stop computer use" in the mascot menu. */
  onStopComputerUseRequested?: (listener: () => void) => () => void;
  getWsUrl: () => string | null;
  getMobileBackendBaseUrl: () => string | null;
  getBackendStartupState: () => Promise<DesktopBackendStartupState>;
  recoverBackendOwnership?: (generation: number) => Promise<void>;
  checkBackendOwnership?: (generation: number) => Promise<void>;
  onBackendStartupState: (listener: (state: DesktopBackendStartupState) => void) => () => void;
  /** Sleep, wake, lock and network hints; absent on bridges that predate them. */
  onConnectivitySignal?: (listener: (signal: DesktopConnectivitySignal) => void) => () => void;
  getTailscaleRemoteAccessStatus: () => Promise<DesktopTailscaleRemoteAccessStatus>;
  enableTailscaleRemoteAccess: () => Promise<DesktopTailscaleRemoteAccessStatus>;
  disableTailscaleRemoteAccess: () => Promise<DesktopTailscaleRemoteAccessStatus>;
  /** Replaces only another bigbud's handler on this channel's port, after explicit consent. */
  takeOverTailscaleRemoteAccess: () => Promise<DesktopTailscaleRemoteAccessStatus>;
  /** Consumes the latest trusted native drop captured privately by isolated preload. */
  transferGrantDroppedSources: (targetId: string) => Promise<readonly TransferGrant[] | null>;
  transferGrantSources: (targetId: string) => Promise<readonly TransferGrant[] | null>;
  transferPickDestination: (targetId: string) => Promise<{
    readonly path: string;
    readonly grant: TransferGrant;
    readonly grantId: string;
  } | null>;
  transferGrantDownloadsPath: (targetId: string) => Promise<{
    readonly path: string;
    readonly grant: TransferGrant;
    readonly grantId: string;
  } | null>;
  transferGrantRemoveHostFiles: (targetId: string) => Promise<TransferGrant | null>;
  transferRegisterPublishedFile: (
    destinationGrantId: string,
    assertion: TransferPublishedGrant,
  ) => Promise<string | null>;
  transferStartDrag: (dragId: string) => boolean;
  /**
   * Starts the native drag of a remote Files panel entry. `inApp` lets the same drag be dropped
   * inside bigbud (the composer, a terminal) as well as on Finder. `rowRect` is where the dragged
   * row is in the viewport, in CSS pixels; the desktop app snapshots that part of its own window
   * as the drag image, so the drag looks like the Files panel's HTML drag.
   */
  transferBeginFinderDrop?: (
    targetId: string,
    name: string,
    kind: "file" | "directory",
    inApp?: {
      readonly path: string;
      readonly workspaceRoot: string;
      readonly rowRect?: {
        readonly x: number;
        readonly y: number;
        readonly width: number;
        readonly height: number;
      };
    },
  ) => Promise<{
    readonly id: string;
    readonly path: string;
    readonly grant: TransferGrant;
  } | null>;
  transferFinishFinderDrop?: (
    id: string,
    assertion: TransferPublishedGrant | null,
  ) => Promise<FinderDropReceipt | null>;
  getFilePath: (file: File) => string;
  pickFolder: () => Promise<string | null>;
  confirm: (message: string) => Promise<boolean>;
  getAppIcon?: () => unknown;
  setAppIcon?: (preference: {
    icon: string;
    seasonal: boolean;
    isDefault?: true;
  }) => Promise<boolean>;
  onAppIcon?: (listener: (value: unknown) => void) => () => void;
  setTheme: (theme: DesktopTheme) => Promise<void>;
  setWindowMaterial: (windowMaterial: DesktopWindowMaterial, requestId?: string) => Promise<void>;
  getWindowMaterialState?: () => Promise<DesktopWindowMaterialState | null>;
  onWindowMaterialState?: (listener: (state: DesktopWindowMaterialState) => void) => () => void;
  showContextMenu: <T extends string>(
    items: readonly ContextMenuItem<T>[],
    position?: { x: number; y: number },
  ) => Promise<T | null>;
  openExternal: (url: string) => Promise<boolean>;
  onMenuAction: (listener: (action: DesktopMenuAction) => void) => () => void;
  sendMenuAction?: (action: DesktopMenuAction) => void;
  maintenance?: (
    input: import("./maintenance.ts").MaintenanceInput,
  ) => Promise<import("./maintenance.ts").MaintenanceSnapshot | null>;
  getUpdateState: () => Promise<DesktopUpdateState>;
  checkForUpdate: () => Promise<DesktopUpdateCheckResult>;
  downloadUpdate: () => Promise<DesktopUpdateActionResult>;
  installUpdate: () => Promise<DesktopUpdateActionResult>;
  onUpdateState: (listener: (state: DesktopUpdateState) => void) => () => void;
  notifications: {
    isSupported: () => Promise<boolean>;
    show: (input: DesktopNotificationInput) => Promise<boolean>;
  };
  copyToClipboard: (text: string) => Promise<void>;
  requestFileAccess: (
    level: "unrestricted" | "common-folders",
  ) => Promise<{ success: boolean; granted: string[]; denied: string[] }>;
}
