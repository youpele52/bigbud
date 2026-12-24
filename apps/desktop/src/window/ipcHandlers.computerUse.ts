import { authorizedHandle, BROAD_RENDERER_ROLES } from "./ipcAuthorization";
import type {
  DesktopComputerUseInstallResult,
  DesktopComputerUsePermissionsStatus,
  DesktopComputerUseRuntimeStatus,
} from "@bigbud/contracts";

export interface ComputerUseIpcHandlerDeps {
  readonly GET_COMPUTER_USE_RUNTIME_STATUS_CHANNEL: string;
  readonly GET_COMPUTER_USE_PERMISSIONS_STATUS_CHANNEL: string;
  readonly REQUEST_COMPUTER_USE_PERMISSIONS_CHANNEL: string;
  readonly INSTALL_COMPUTER_USE_RUNTIME_CHANNEL: string;
  readonly RUN_COMPUTER_USE_DOCTOR_CHANNEL: string;
  readonly getComputerUseRuntimeStatus: () => Promise<DesktopComputerUseRuntimeStatus>;
  readonly getComputerUsePermissionsStatus: () => Promise<DesktopComputerUsePermissionsStatus>;
  readonly requestHostAccessibilityPermission: () => boolean | null;
  readonly requestComputerUsePermissions: (
    hostAccessibilityTrusted: boolean | null,
  ) => Promise<DesktopComputerUsePermissionsStatus>;
  /** Receives the raw renderer argument; the install service parses and guards it. */
  readonly installComputerUseRuntime: (
    request: unknown,
  ) => Promise<DesktopComputerUseInstallResult>;
  /**
   * Whether a valid installed runtime may ask for consent now. Checked before the host
   * Accessibility prompt, so an ineligible request has no side effect. Absent means eligible.
   */
  readonly isComputerUseAccessRequestEligible?: () => Promise<boolean>;
  readonly runComputerUseDoctor: () => Promise<DesktopComputerUseRuntimeStatus>;
}

export function registerComputerUseIpcHandlers(deps: ComputerUseIpcHandlerDeps): void {
  authorizedHandle(deps.GET_COMPUTER_USE_RUNTIME_STATUS_CHANNEL, BROAD_RENDERER_ROLES, () =>
    deps.getComputerUseRuntimeStatus(),
  );

  authorizedHandle(deps.GET_COMPUTER_USE_PERMISSIONS_STATUS_CHANNEL, BROAD_RENDERER_ROLES, () =>
    deps.getComputerUsePermissionsStatus(),
  );

  authorizedHandle(
    deps.REQUEST_COMPUTER_USE_PERMISSIONS_CHANNEL,
    BROAD_RENDERER_ROLES,
    async () => {
      const eligible = (await deps.isComputerUseAccessRequestEligible?.()) ?? true;
      if (!eligible) return deps.getComputerUsePermissionsStatus();
      return deps.requestComputerUsePermissions(deps.requestHostAccessibilityPermission());
    },
  );

  authorizedHandle(
    deps.INSTALL_COMPUTER_USE_RUNTIME_CHANNEL,
    BROAD_RENDERER_ROLES,
    (_event, request: unknown) => deps.installComputerUseRuntime(request),
  );

  authorizedHandle(deps.RUN_COMPUTER_USE_DOCTOR_CHANNEL, BROAD_RENDERER_ROLES, () =>
    deps.runComputerUseDoctor(),
  );
}
