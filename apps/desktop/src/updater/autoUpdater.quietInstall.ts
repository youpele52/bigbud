import { app } from "electron";
import type { DesktopUpdateState } from "@bigbud/contracts";

import { formatErrorMessage } from "../logging/logging";
import { reduceDesktopUpdateStateOnInstallFailure } from "./updateMachine";
import {
  createDesktopUpdateLaunchReceiptStore,
  type DesktopUpdateLaunchReceipt,
  type DesktopUpdateLaunchReceiptStore,
} from "./updateLaunchReceipt";
import type { UpdateInstallCoordinator } from "./autoUpdater.install";
import { resolveDesktopUpdaterChannelPolicy } from "./updaterChannelPolicy";

export interface QuietUpdateInstallDeps {
  readonly isWithinWindow: () => boolean;
  /** Current Rust-maintenance authorization for unattended activation. */
  readonly isAuthorized: () => boolean;
  readonly getReceiptContext: () => {
    readonly operationId: string;
    readonly channel: string;
  } | null;
  /**
   * Atomically reserves the complete idle set. The callback releases refusal/failure; on an
   * accepted handoff, the fence stays held until the owner exits and reconciles the job.
   */
  readonly reserveIdle: () => Promise<(() => void) | null>;
  readonly receiptPath: string;
  /** Test seam; Windows quiet activation remains disabled pending platform qualification. */
  readonly platform?: NodeJS.Platform;
  readonly reportReceipt?: (receipt: DesktopUpdateLaunchReceipt) => Promise<void>;
  /** Resumes the user-requested quit if the updater fails after preparation starts. */
  readonly continueQuit: () => void;
}

export interface QuietUpdateInstallContext {
  readonly getCoordinator: () => UpdateInstallCoordinator | null;
  readonly getState: () => DesktopUpdateState | null;
  readonly getIsQuitting: () => boolean;
  readonly onReceiptState: (receipt: DesktopUpdateLaunchReceipt) => void;
}

let dependencies: QuietUpdateInstallDeps | null = null;
let context: QuietUpdateInstallContext | null = null;
let receiptStore: DesktopUpdateLaunchReceiptStore | null = null;
let reservationRelease: (() => void) | null = null;
let pendingReceipt: DesktopUpdateLaunchReceipt | null = null;
let receiptReportInFlight: Promise<DesktopUpdateLaunchReceipt | null> | null = null;

export function configureQuietUpdateInstall(
  deps: QuietUpdateInstallDeps | undefined,
  runtime: QuietUpdateInstallContext,
): void {
  dependencies = deps ?? null;
  context = runtime;
  receiptStore = deps ? createDesktopUpdateLaunchReceiptStore(deps.receiptPath) : null;
  reservationRelease = null;
  pendingReceipt = null;
  receiptReportInFlight = null;
}

function releaseReservation(release: (() => void) | null): void {
  if (!release) return;
  try {
    release();
  } catch (error: unknown) {
    console.warn("[desktop-updater] Could not release the quiet-update idle fence.", error);
  }
}

export function releaseQuietUpdateReservation(): void {
  const release = reservationRelease;
  reservationRelease = null;
  releaseReservation(release);
}

export function canQuietlyInstallDownloadedUpdate(): boolean {
  const state = context?.getState();
  return Boolean(
    dependencies?.isAuthorized() &&
    dependencies.isWithinWindow() &&
    reservationRelease &&
    state?.status === "downloaded" &&
    state.downloadedVersion,
  );
}

export async function beginQuietUpdateReceipt(): Promise<void> {
  const store = receiptStore;
  const state = context?.getState();
  if (
    !store ||
    !state?.downloadedVersion ||
    !dependencies?.isAuthorized() ||
    !dependencies.isWithinWindow()
  ) {
    throw new Error("Quiet update activation is no longer permitted.");
  }
  const correlation = dependencies.getReceiptContext();
  if (!correlation) throw new Error("Quiet update receipt correlation is unavailable.");
  const releaseChannel = resolveDesktopUpdaterChannelPolicy(app.getVersion()).releaseChannel;
  if (correlation.channel !== releaseChannel) {
    throw new Error("Quiet update receipt channel does not match the configured release channel.");
  }
  const receipt = await store.begin(
    app.getVersion(),
    state.downloadedVersion,
    correlation.operationId,
    correlation.channel,
  );
  pendingReceipt = receipt;
}

export async function installDownloadedUpdateOnQuit(): Promise<boolean> {
  const deps = dependencies;
  // electron-updater has no qualified Windows quiet handoff that guarantees safe relaunch.
  if ((deps?.platform ?? process.platform) === "win32") return false;
  const runtime = context;
  const state = runtime?.getState();
  const receiptContext = deps?.getReceiptContext();
  const coordinator = runtime?.getCoordinator();
  if (
    !deps ||
    !runtime ||
    !coordinator ||
    state?.status !== "downloaded" ||
    !state.downloadedVersion ||
    !state.enabled ||
    !deps.isAuthorized() ||
    !receiptContext ||
    !receiptStore ||
    runtime.getIsQuitting() ||
    !deps.isWithinWindow()
  ) {
    return false;
  }

  let release: (() => void) | null = null;
  try {
    release = await deps.reserveIdle();
    const currentState = runtime.getState();
    const currentReceiptContext = deps.getReceiptContext();
    if (
      !release ||
      runtime.getIsQuitting() ||
      !deps.isAuthorized() ||
      !currentReceiptContext ||
      currentReceiptContext.operationId !== receiptContext.operationId ||
      currentReceiptContext.channel !== receiptContext.channel ||
      !deps.isWithinWindow() ||
      currentState?.status !== "downloaded" ||
      currentState.downloadedVersion !== state.downloadedVersion ||
      !currentState.enabled
    ) {
      releaseReservation(release);
      return false;
    }
    reservationRelease = release;
    const result = await coordinator.installQuietly();
    if (!result.accepted) {
      releaseQuietUpdateReservation();
      return false;
    }
    return true;
  } catch (error: unknown) {
    if (reservationRelease === release) releaseQuietUpdateReservation();
    else releaseReservation(release);
    console.error(
      `[desktop-updater] Quiet update activation was deferred: ${formatErrorMessage(error)}`,
    );
    return false;
  }
}

export async function reconcileDesktopUpdateLaunchReceipt(
  currentVersion: string,
): Promise<DesktopUpdateLaunchReceipt | null> {
  const currentChannel = resolveDesktopUpdaterChannelPolicy(currentVersion).releaseChannel;
  const receipt = await receiptStore?.reconcile(currentVersion, currentChannel);
  if (!receipt) return null;
  context?.onReceiptState(receipt);
  return receipt;
}

export function reportDesktopUpdateLaunchReceipt(
  report:
    | ((receipt: DesktopUpdateLaunchReceipt) => Promise<void>)
    | undefined = dependencies?.reportReceipt,
): Promise<DesktopUpdateLaunchReceipt | null> {
  if (receiptReportInFlight) return receiptReportInFlight;
  const store = receiptStore;
  if (!store || !report) return Promise.resolve(null);

  const request = (async () => {
    let receipt = await store.read();
    if (!receipt) return null;
    if (receipt.outcome === "pending") {
      receipt = (await reconcileDesktopUpdateLaunchReceipt(app.getVersion())) ?? receipt;
    }
    if (receipt.outcome === "pending" || receipt.reportedAt) return receipt;
    await report(receipt);
    await store.acknowledge(receipt.id);
    return store.read();
  })();
  receiptReportInFlight = request;
  const clearRequest = () => {
    if (receiptReportInFlight === request) receiptReportInFlight = null;
  };
  void request.then(clearRequest, clearRequest);
  return request;
}

export function applyDesktopUpdateReceiptState(
  state: DesktopUpdateState,
  receipt: DesktopUpdateLaunchReceipt,
): DesktopUpdateState {
  if (receipt.outcome === "pending") return state;
  if (receipt.outcome === "installed") {
    return {
      ...state,
      status: "up-to-date",
      currentVersion: state.currentVersion,
      availableVersion: null,
      downloadedVersion: null,
      downloadPercent: null,
      message: null,
      errorContext: null,
      canRetry: false,
    };
  }
  return reduceDesktopUpdateStateOnInstallFailure(
    state,
    receipt.error ?? "The desktop update did not install successfully.",
  );
}

export async function quietUpdateContinueQuit(resumeQuit: boolean): Promise<void> {
  const receiptId = pendingReceipt?.id;
  let receipt: DesktopUpdateLaunchReceipt | null = null;
  if (receiptId) {
    try {
      receipt = (await receiptStore?.fail(receiptId)) ?? null;
      if (receipt) context?.onReceiptState(receipt);
    } catch (error: unknown) {
      console.error("[desktop-updater] Could not persist failed update receipt.", error);
    }
  }
  releaseQuietUpdateReservation();
  if (resumeQuit && receiptId) dependencies?.continueQuit();
  if (receipt && dependencies?.reportReceipt) {
    void reportDesktopUpdateLaunchReceipt().catch((error: unknown) =>
      console.warn("[desktop-updater] Failed receipt report remains queued locally.", error),
    );
  }
}
