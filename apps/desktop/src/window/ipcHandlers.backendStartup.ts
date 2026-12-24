import { authorizedHandle, authorizedOn, BROAD_RENDERER_ROLES } from "./ipcAuthorization";
import type { IpcHandlerDeps } from "./ipcHandlers";

type BackendStartupIpc = Pick<
  IpcHandlerDeps,
  | "GET_WS_URL_CHANNEL"
  | "BACKEND_STARTUP_GET_STATE_CHANNEL"
  | "isTrustedRenderer"
  | "getMainWindow"
  | "getBackendStartupState"
  | "getBackendWsUrl"
>;

export function registerBackendStartupIpc(deps: BackendStartupIpc) {
  authorizedHandle(deps.BACKEND_STARTUP_GET_STATE_CHANNEL, BROAD_RENDERER_ROLES, (event) => {
    if (
      !deps.isTrustedRenderer?.(event.sender) &&
      event.sender !== deps.getMainWindow()?.webContents
    ) {
      throw new Error("Backend startup state is only available to trusted desktop renderers.");
    }
    return deps.getBackendStartupState();
  });

  authorizedOn(deps.GET_WS_URL_CHANNEL, BROAD_RENDERER_ROLES, (event) => {
    event.returnValue = deps.getBackendWsUrl();
  });
}
