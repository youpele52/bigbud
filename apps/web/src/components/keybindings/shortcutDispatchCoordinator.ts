import type { ResolvedKeybindingsConfig } from "@bigbud/contracts";
import { resolveShortcutCommand } from "../../models/keybindings";

type ShortcutResolutionOptions = Parameters<typeof resolveShortcutCommand>[2];

interface CachedResolution {
  keybindings: ResolvedKeybindingsConfig;
  platform: string | undefined;
  terminalFocus: boolean | undefined;
  terminalOpen: boolean | undefined;
  command: ReturnType<typeof resolveShortcutCommand>;
}

const eventResolutions = new WeakMap<KeyboardEvent, CachedResolution[]>();

type ShortcutEventHandler = (event: KeyboardEvent) => boolean | void;

interface RegisteredHandler {
  readonly handle: ShortcutEventHandler;
}

interface WindowCoordinator {
  readonly handlers: RegisteredHandler[];
  readonly dispatchResults: WeakMap<KeyboardEvent, boolean>;
  readonly onKeyDown: (event: KeyboardEvent) => void;
}

const windowCoordinators = new WeakMap<Window, WindowCoordinator>();

function isKeybindingRecorderEvent(event: KeyboardEvent): boolean {
  const target = event.target as
    | (EventTarget & { closest?: (selector: string) => Element | null })
    | null;
  return (
    typeof target?.closest === "function" && target.closest("[data-keybinding-recorder]") !== null
  );
}

function dispatchWindowEvent(coordinator: WindowCoordinator, event: KeyboardEvent): boolean {
  const cachedResult = coordinator.dispatchResults.get(event);
  if (cachedResult !== undefined) return cachedResult;

  let handled = false;
  if (
    event.type === "keydown" &&
    !isKeybindingRecorderEvent(event) &&
    !event.defaultPrevented &&
    !event.cancelBubble
  ) {
    for (const registered of coordinator.handlers.slice()) {
      if (!coordinator.handlers.includes(registered)) continue;
      if (event.defaultPrevented || event.cancelBubble) break;
      handled = registered.handle(event) === true || event.defaultPrevented || event.cancelBubble;
      if (handled) break;
    }
  }
  coordinator.dispatchResults.set(event, handled);
  return handled;
}

function getWindowCoordinator(targetWindow: Window): WindowCoordinator {
  const existing = windowCoordinators.get(targetWindow);
  if (existing) return existing;

  const coordinator: WindowCoordinator = {
    handlers: [],
    dispatchResults: new WeakMap(),
    onKeyDown: (event) => {
      dispatchWindowEvent(coordinator, event);
    },
  };
  windowCoordinators.set(targetWindow, coordinator);
  return coordinator;
}

/** Register a stable-order handler on the window's shared capture listener. */
export function registerWindowShortcutHandler(
  handle: ShortcutEventHandler,
  targetWindow?: Window,
): () => void {
  const resolvedWindow = targetWindow ?? (typeof window === "undefined" ? undefined : window);
  if (!resolvedWindow) return () => {};

  const coordinator = getWindowCoordinator(resolvedWindow);
  const wasEmpty = coordinator.handlers.length === 0;
  const registered = { handle };
  coordinator.handlers.push(registered);
  if (wasEmpty)
    resolvedWindow.addEventListener("keydown", coordinator.onKeyDown, { capture: true });

  return () => {
    const index = coordinator.handlers.indexOf(registered);
    if (index === -1) return;
    coordinator.handlers.splice(index, 1);
    if (coordinator.handlers.length === 0) {
      resolvedWindow.removeEventListener("keydown", coordinator.onKeyDown, { capture: true });
      windowCoordinators.delete(resolvedWindow);
    }
  };
}

/** Dispatch synchronously when an adapter such as xterm owns the native callback. */
export function dispatchRegisteredWindowShortcutHandlers(
  event: KeyboardEvent,
  targetWindow?: Window,
): boolean {
  const resolvedWindow = targetWindow ?? (typeof window === "undefined" ? undefined : window);
  if (!resolvedWindow) return false;

  const coordinator = windowCoordinators.get(resolvedWindow);
  return coordinator ? dispatchWindowEvent(coordinator, event) : false;
}

/** Resolve a shortcut once for a physical event and context snapshot. */
export function resolveShortcutCommandForEvent(
  event: KeyboardEvent,
  keybindings: ResolvedKeybindingsConfig,
  options?: ShortcutResolutionOptions,
): ReturnType<typeof resolveShortcutCommand> {
  const platform = options?.platform;
  const terminalFocus = options?.context?.terminalFocus;
  const terminalOpen = options?.context?.terminalOpen;
  const cached = eventResolutions
    .get(event)
    ?.find(
      (entry) =>
        entry.keybindings === keybindings &&
        entry.platform === platform &&
        entry.terminalFocus === terminalFocus &&
        entry.terminalOpen === terminalOpen,
    );
  if (cached) return cached.command;

  const command = resolveShortcutCommand(event, keybindings, options);
  const resolutions = eventResolutions.get(event) ?? [];
  resolutions.push({ keybindings, platform, terminalFocus, terminalOpen, command });
  eventResolutions.set(event, resolutions);
  return command;
}
