/** Opens (or focuses) the one renderer window bound to a remote backend profile. The desktop
 * shell validates the profile ID shape only; the window itself resolves the relay profile. */
export type DesktopOpenRemoteBackendWindowResult =
  | { readonly status: "opened" }
  | {
      readonly status: "unavailable";
      readonly reason: "invalid-profile" | "invalid-workspace-path" | "not-supported";
      /** Value-free, user-readable refusal, e.g. on a Windows client (decision 2026-11-27). */
      readonly message?: string;
    };

export interface DesktopRemoteBackendAssetBinding {
  /** Loopback relay lease origin (`http://127.0.0.1:<port>`). */
  readonly baseUrl: string;
  /** The lease's local credential; attached only to requests from the bound window. */
  readonly localCredential: string;
}

/** Longest workspace path the shell forwards; matches remote path bounds elsewhere. */
export const DESKTOP_REMOTE_BACKEND_WORKSPACE_PATH_MAX = 4096;

export interface DesktopOpenRemoteBackendWindowOptions {
  /** Absolute POSIX folder on the backend's host. The bound window selects the project that uses
   * it, or opens Add project with it filled in. Passed as data only, never to a shell. */
  readonly workspacePath?: string;
}

export interface DesktopRemoteBackendBridge {
  openRemoteBackendWindow?: (
    profileId: string,
    options?: DesktopOpenRemoteBackendWindowOptions,
  ) => Promise<DesktopOpenRemoteBackendWindowResult>;
  /** Bound windows only: folders requested after the window opened (focus with a new path). */
  onRemoteBackendWorkspaceRequest?: (listener: (workspacePath: string) => void) => () => void;
  /** Bound windows only: tag-loaded assets (img, iframe) cannot set headers, so the shell adds the
   * lease credential and client RPC revision to this window's requests to the lease origin. */
  bindRemoteBackendAssets?: (binding: DesktopRemoteBackendAssetBinding) => Promise<boolean>;
}
