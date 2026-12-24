import { describe, expect, it, vi } from "vitest";
import { DEFAULT_BINDINGS, event } from "../../models/keybindings/keybindings.models.test.helpers";
import {
  dispatchRegisteredWindowShortcutHandlers,
  registerWindowShortcutHandler,
  resolveShortcutCommandForEvent,
} from "./shortcutDispatchCoordinator";

describe("shortcut dispatch coordinator", () => {
  it("is a no-op without a browser window", () => {
    expect(dispatchRegisteredWindowShortcutHandlers(new Event("keydown") as KeyboardEvent)).toBe(
      false,
    );
  });

  it("invokes at most one handler and shares the result with xterm", () => {
    const target = new EventTarget() as Window;
    const keyboardEvent = new Event("keydown", { cancelable: true }) as KeyboardEvent;
    const firstHandler = vi.fn((event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
    });
    const secondHandler = vi.fn();
    const unregisterFirst = registerWindowShortcutHandler(firstHandler, target);
    const unregisterSecond = registerWindowShortcutHandler(secondHandler, target);

    target.dispatchEvent(keyboardEvent);
    expect(dispatchRegisteredWindowShortcutHandlers(keyboardEvent, target)).toBe(true);
    expect(firstHandler).toHaveBeenCalledOnce();
    expect(secondHandler).not.toHaveBeenCalled();

    unregisterFirst();
    unregisterSecond();
  });

  it("ignores non-keydown events and keybinding recorder targets", () => {
    const target = new EventTarget() as Window;
    const handler = vi.fn();
    const unregister = registerWindowShortcutHandler(handler, target);
    target.dispatchEvent(new Event("keyup"));

    const recorderEvent = new Event("keydown") as KeyboardEvent;
    Object.defineProperty(recorderEvent, "target", {
      value: { closest: vi.fn().mockReturnValue({}) },
    });
    expect(dispatchRegisteredWindowShortcutHandlers(recorderEvent, target)).toBe(false);
    expect(handler).not.toHaveBeenCalled();
    unregister();
  });

  it("unregisters handlers on unmount and releases the shared listener", () => {
    const target = new EventTarget() as Window;
    const addListener = vi.spyOn(target, "addEventListener");
    const removeListener = vi.spyOn(target, "removeEventListener");
    const firstHandler = vi.fn();
    const remountedHandler = vi.fn();

    const unregisterFirst = registerWindowShortcutHandler(firstHandler, target);
    unregisterFirst();
    const unregisterRemounted = registerWindowShortcutHandler(remountedHandler, target);
    target.dispatchEvent(new Event("keydown", { cancelable: true }));
    unregisterRemounted();

    expect(firstHandler).not.toHaveBeenCalled();
    expect(remountedHandler).toHaveBeenCalledOnce();
    expect(addListener).toHaveBeenCalledTimes(2);
    expect(removeListener).toHaveBeenCalledTimes(2);
  });
});

describe("resolveShortcutCommandForEvent", () => {
  it("reuses a resolution for the same event, bindings, and context snapshot", () => {
    const keyboardEvent = event({ key: "b", ctrlKey: true }) as KeyboardEvent;
    const options = { platform: "Linux", context: { terminalFocus: false } };

    expect(resolveShortcutCommandForEvent(keyboardEvent, DEFAULT_BINDINGS, options)).toBe(
      "sidebar.toggle",
    );
    expect(resolveShortcutCommandForEvent(keyboardEvent, DEFAULT_BINDINGS, options)).toBe(
      "sidebar.toggle",
    );
  });

  it("resolves distinct contexts and configuration revisions independently", () => {
    const keyboardEvent = event({ key: "b", ctrlKey: true }) as KeyboardEvent;
    const terminalContext = {
      platform: "Linux",
      context: { terminalFocus: true },
    };

    expect(
      resolveShortcutCommandForEvent(keyboardEvent, DEFAULT_BINDINGS, {
        platform: "Linux",
        context: { terminalFocus: false },
      }),
    ).toBe("sidebar.toggle");
    expect(resolveShortcutCommandForEvent(keyboardEvent, DEFAULT_BINDINGS, terminalContext)).toBe(
      null,
    );

    const revisedBindings = DEFAULT_BINDINGS.filter(
      (binding) => binding.command !== "sidebar.toggle",
    );
    expect(
      resolveShortcutCommandForEvent(keyboardEvent, revisedBindings, {
        platform: "Linux",
        context: { terminalFocus: false },
      }),
    ).toBe(null);
  });
});
