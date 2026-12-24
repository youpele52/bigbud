export interface UpdateInstallResult {
  readonly accepted: boolean;
  readonly completed: boolean;
}

export class RestartRequiredUpdatePreparationError extends Error {
  override readonly name = "RestartRequiredUpdatePreparationError";
}

/**
 * Outcome of the U5/U8 upgrade drain that runs before any install preparation.
 * `cancelled` and `failed` abort the upgrade and leave the running app intact.
 */
export type UpdateInstallDrainOutcome =
  | { readonly kind: "drained" }
  | { readonly kind: "skipped"; readonly reason: string }
  | { readonly kind: "cancelled" | "failed"; readonly message: string };

export interface UpdateInstallCoordinatorDeps {
  readonly beginUpdatePreparation: () => void;
  /** Drain-with-consent; runs before `beginUpdatePreparation` so Cancel changes nothing. */
  readonly drainBeforeInstall?: (() => Promise<UpdateInstallDrainOutcome>) | undefined;
  readonly onInstallBlocked?: (message: string) => void;
  readonly canInstall: () => boolean;
  readonly clearUpdateTimers: () => void;
  readonly formatError: (error: unknown) => string;
  readonly getIsQuitting: () => boolean;
  readonly onHandoffFailure: (message: string) => void;
  readonly onInstallStart: () => void;
  readonly onRestartRequiredPreparationFailure: (message: string) => void;
  readonly platform: NodeJS.Platform;
  readonly prepareForUpdateInstall: () => Promise<void>;
  readonly quitAndInstall: (isSilent?: boolean, isForceRunAfter?: boolean) => void;
  readonly setIsQuitting: (value: boolean) => void;
  readonly beforeQuietInstall?: () => Promise<void>;
  readonly canQuietInstall?: () => boolean;
  readonly onQuietInstallFailure?: (resumeQuit: boolean) => void | Promise<void>;
}

export interface UpdateInstallCoordinator {
  readonly handleUpdaterError: (error: unknown) => boolean;
  readonly install: () => Promise<UpdateInstallResult>;
  readonly installQuietly: () => Promise<UpdateInstallResult>;
  readonly isInFlight: () => boolean;
  readonly markHandoffAccepted: () => void;
}

const INSTALL_HANDOFF_TIMEOUT_MS = 5_000;
const INSTALL_HANDOFF_FAILURE_MESSAGE =
  "The updater did not complete the restart. Restart bigbud before trying to install again.";
const RESTART_AFTER_HANDOFF_FAILURE = "Restart bigbud before trying to install again.";

export function handleUpdateHandoffAccepted(
  coordinator: Pick<UpdateInstallCoordinator, "markHandoffAccepted">,
  onBeforeQuitForUpdate: () => void,
): void {
  coordinator.markHandoffAccepted();
  onBeforeQuitForUpdate();
}

export function createUpdateInstallCoordinator(
  deps: UpdateInstallCoordinatorDeps,
): UpdateInstallCoordinator {
  let installPromise: Promise<UpdateInstallResult> | null = null;
  let handoffPending = false;
  let handoffInvoked = false;
  let handoffAccepted = false;
  let preparationError: string | null = null;
  let preparing = false;
  let restartRequired = false;
  let quietInstallInFlight = false;
  let handoffTimeout: ReturnType<typeof setTimeout> | null = null;

  const clearHandoffTimeout = () => {
    if (!handoffTimeout) return;
    clearTimeout(handoffTimeout);
    handoffTimeout = null;
  };

  const failHandoff = (message: string, resumeQuit = true) => {
    clearHandoffTimeout();
    handoffPending = false;
    restartRequired = true;
    const finalMessage = message.includes(RESTART_AFTER_HANDOFF_FAILURE)
      ? message
      : `${message} ${RESTART_AFTER_HANDOFF_FAILURE}`;
    deps.onHandoffFailure(finalMessage);
    if (quietInstallInFlight) {
      quietInstallInFlight = false;
      deps.setIsQuitting(false);
      if (resumeQuit) {
        void Promise.resolve(deps.onQuietInstallFailure?.(true)).catch((error: unknown) =>
          console.error("[desktop-updater] Could not resume the pending quit.", error),
        );
      }
    }
    console.error(`[desktop-updater] Failed to install update: ${finalMessage}`);
  };

  const runInstall = async (quietly: boolean): Promise<UpdateInstallResult> => {
    try {
      if (quietly) {
        if (!deps.beforeQuietInstall) throw new Error("Quiet update admission is not configured.");
        await deps.beforeQuietInstall();
        if (deps.getIsQuitting() || !deps.canInstall()) {
          throw new Error("Quiet update activation is no longer permitted.");
        }
      }
      restartRequired = true;
      deps.beginUpdatePreparation();
      preparing = true;
      handoffInvoked = false;
      preparationError = null;
      console.info("[desktop-updater] Preparing processes for update installation...");
      await deps.prepareForUpdateInstall();
      preparing = false;
      if (preparationError) throw new Error(preparationError);
      if (deps.getIsQuitting()) {
        console.info("[desktop-updater] Skipping updater handoff because app quit is in progress.");
        if (quietly) {
          quietInstallInFlight = false;
          await deps.onQuietInstallFailure?.(false);
        }
        return { accepted: !quietly, completed: false };
      }
      if (!deps.canInstall()) {
        throw new Error("The downloaded update is no longer eligible for installation.");
      }
      if (quietly && (!deps.canQuietInstall || !deps.canQuietInstall())) {
        throw new Error("Quiet update authorization or idle reservation expired before handoff.");
      }

      deps.clearUpdateTimers();
      deps.setIsQuitting(true);
      deps.onInstallStart();
      handoffPending = true;
      handoffInvoked = true;
      console.info(
        `[desktop-updater] Process cleanup complete; handing off to ${deps.platform} updater.`,
      );
      if (quietly) deps.quitAndInstall(true, false);
      else if (deps.platform === "win32") deps.quitAndInstall(true, true);
      else deps.quitAndInstall();

      if (deps.platform !== "darwin" && handoffPending) {
        handoffTimeout = setTimeout(() => {
          handoffTimeout = null;
          if (handoffPending) failHandoff(INSTALL_HANDOFF_FAILURE_MESSAGE);
        }, INSTALL_HANDOFF_TIMEOUT_MS);
        handoffTimeout.unref();
      }
      return { accepted: true, completed: false };
    } catch (error: unknown) {
      preparing = false;
      clearHandoffTimeout();
      handoffPending = false;
      const message = deps.formatError(error);
      const finalMessage = message.includes(RESTART_AFTER_HANDOFF_FAILURE)
        ? message
        : `${message} ${RESTART_AFTER_HANDOFF_FAILURE}`;
      if (handoffInvoked) {
        if (quietly) {
          failHandoff(message, false);
          await deps.onQuietInstallFailure?.(false);
        } else {
          failHandoff(message);
        }
      } else if (quietly) {
        quietInstallInFlight = false;
        await deps.onQuietInstallFailure?.(false);
      } else {
        deps.onRestartRequiredPreparationFailure(finalMessage);
      }
      console.error(`[desktop-updater] Update preparation requires restart: ${finalMessage}`);
      return { accepted: !quietly, completed: false };
    }
  };

  const drainThenInstall = async (): Promise<UpdateInstallResult> => {
    if (deps.drainBeforeInstall) {
      const drain = await deps.drainBeforeInstall().catch(
        (error: unknown): UpdateInstallDrainOutcome => ({
          kind: "failed",
          message: deps.formatError(error),
        }),
      );
      if (drain.kind === "cancelled" || drain.kind === "failed") {
        console.warn(`[desktop-updater] Upgrade blocked by the drain (${drain.kind}).`);
        deps.onInstallBlocked?.(drain.message);
        return { accepted: true, completed: false };
      }
      if (drain.kind === "skipped")
        console.info(`[desktop-updater] Upgrade drain skipped: ${drain.reason}`);
    }
    return runInstall(false);
  };

  const installQuietly = (): Promise<UpdateInstallResult> => {
    if (
      installPromise ||
      handoffPending ||
      handoffAccepted ||
      restartRequired ||
      deps.getIsQuitting() ||
      !deps.canInstall()
    ) {
      return Promise.resolve({ accepted: false, completed: false });
    }
    quietInstallInFlight = true;
    const request = runInstall(true);
    installPromise = request;
    const clearRequest = () => {
      if (installPromise === request) installPromise = null;
    };
    void request.then(clearRequest, clearRequest);
    return request;
  };

  return {
    install: () => {
      if (
        installPromise ||
        handoffPending ||
        handoffAccepted ||
        restartRequired ||
        deps.getIsQuitting() ||
        !deps.canInstall()
      ) {
        return Promise.resolve({ accepted: false, completed: false });
      }
      const request = drainThenInstall();
      installPromise = request;
      const clearRequest = () => {
        if (installPromise === request) installPromise = null;
      };
      void request.then(clearRequest, clearRequest);
      return request;
    },
    installQuietly,
    isInFlight: () => installPromise !== null || handoffPending,
    markHandoffAccepted: () => {
      if (!handoffInvoked) return;
      clearHandoffTimeout();
      handoffPending = false;
      quietInstallInFlight = false;
      handoffAccepted = true;
    },
    handleUpdaterError: (error) => {
      const message = deps.formatError(error);
      if (preparing) {
        preparationError = message;
        return true;
      }
      if (handoffPending) {
        failHandoff(message);
        return true;
      }
      if (handoffInvoked) return true;
      return false;
    },
  };
}
