import type { BrowserWindow, WebContents } from "electron";

/**
 * Broad app renderers (full preload). `isTrusted`, `all()` and
 * `broadRendererWindows()` (connectivity/update/backend-startup broadcasts,
 * menu actions) cover only these.
 */
export const desktopWindowRoles = ["main", "mascot", "compact-chat", "remote-backend"] as const;
/** One window per remote backend profile, so this role has many live windows; `get` skips it. */
export const REMOTE_BACKEND_WINDOW_ROLE = "remote-backend" as const;
/**
 * Restricted computer-use safety surface (Stop/status/notice). It never loads
 * the broad preload and is authorized only for its own channels.
 */
export const COMPUTER_USE_SAFETY_ROLE = "computer-use-stop" as const;
export type DesktopWindowRole =
  | (typeof desktopWindowRoles)[number]
  | typeof COMPUTER_USE_SAFETY_ROLE;

/** Tracks trusted desktop renderers; URLs are presentation, never authorization. */
export class DesktopWindowRegistry {
  readonly #windows = new Map<DesktopWindowRole, BrowserWindow>();
  readonly #rolesByWebContentsId = new Map<number, DesktopWindowRole>();
  readonly #open = new Set<number>();
  #checking = false;

  constructor(private readonly onEmpty?: () => void) {}

  // Dismissed floating windows are cached. Minimizing or hiding for a screenshot isn't dismissal.
  setFloatingOpen(role: "mascot" | "compact-chat", open: boolean): void {
    const window = this.get(role);
    if (!window) return;
    if (open) this.#open.add(window.webContents.id);
    else if (this.#open.delete(window.webContents.id)) this.checkForExit();
  }

  isOpen(window: BrowserWindow): boolean {
    return !window.isDestroyed() && this.#open.has(window.webContents.id);
  }

  checkForExit(): void {
    if (!this.onEmpty || this.#checking || this.#open.size) return;
    this.#checking = true;
    setImmediate(() => {
      this.#checking = false;
      if (!this.#open.size) this.onEmpty?.();
    });
  }

  register(role: DesktopWindowRole, window: BrowserWindow): void {
    const webContentsId = window.webContents.id;
    if (role !== REMOTE_BACKEND_WINDOW_ROLE) this.#windows.set(role, window);
    this.#rolesByWebContentsId.set(webContentsId, role);
    if (role !== COMPUTER_USE_SAFETY_ROLE) this.#open.add(webContentsId);
    window.once("closed", () => {
      if (this.#windows.get(role) === window) this.#windows.delete(role);
      this.#rolesByWebContentsId.delete(webContentsId);
      if (this.#open.delete(webContentsId)) this.checkForExit();
    });
  }

  get(role: DesktopWindowRole): BrowserWindow | null {
    const window = this.#windows.get(role);
    return window && !window.isDestroyed() ? window : null;
  }

  getRole(webContents: WebContents): DesktopWindowRole | null {
    return this.#rolesByWebContentsId.get(webContents.id) ?? null;
  }

  /** A broad app renderer; the restricted safety role is never "trusted" here. */
  isTrusted(webContents: WebContents): boolean {
    const role = this.getRole(webContents);
    return role !== null && role !== COMPUTER_USE_SAFETY_ROLE;
  }

  all(): BrowserWindow[] {
    return desktopWindowRoles.flatMap((role) => {
      const window = this.get(role);
      return window ? [window] : [];
    });
  }
}
