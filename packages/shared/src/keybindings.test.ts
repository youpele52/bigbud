import { describe, expect, it } from "vitest";
import { STATIC_KEYBINDING_COMMANDS } from "@bigbud/contracts/server/keybindings.ts";
import { DEFAULT_KEYBINDINGS } from "./keybindings.defaults";
import {
  KEYBINDING_COMMAND_DESCRIPTORS,
  keybindingCommandCategory,
  keybindingCommandDescriptor,
  keybindingCommandLabel,
} from "./keybindings.commands";
import {
  formatShortcutLabel,
  hasOverlappingShortcutContext,
  parseKeybindingShortcut,
  parseKeybindingWhenExpression,
  resolveShortcutCommand,
  shortcutConflictKey,
} from "./keybindings";

const rule = (key: string, command: "chat.new" | "terminal.new", when?: string) => ({
  key,
  command,
  ...(when ? { when } : {}),
});

const shortcut = (key: string) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  modKey: true,
});

const event = (
  overrides: Partial<{
    key: string;
    code: string;
    metaKey: boolean;
    ctrlKey: boolean;
    shiftKey: boolean;
    altKey: boolean;
    isComposing: boolean;
    keyCode: number;
    getModifierState: (key: string) => boolean;
  }> = {},
) => ({
  key: "b",
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  ...overrides,
});

describe("shared keybinding rules", () => {
  it("parses symbolic modifiers and aliases without rewriting the stored form", () => {
    expect(parseKeybindingShortcut("option+esc")).toEqual({
      key: "escape",
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: true,
      modKey: false,
    });
    expect(parseKeybindingShortcut("mod++")?.key).toBe("+");
  });

  it("finds platform-specific modifier aliases while retaining disjoint conditions", () => {
    expect(
      hasOverlappingShortcutContext(rule("mod+b", "chat.new"), rule("ctrl+b", "terminal.new")),
    ).toBe(true);
    expect(
      hasOverlappingShortcutContext(rule("mod+b", "chat.new"), rule("cmd+b", "terminal.new")),
    ).toBe(true);
    expect(
      hasOverlappingShortcutContext(
        rule("mod+f", "chat.new", "!terminalFocus"),
        rule("ctrl+f", "terminal.new", "terminalFocus"),
      ),
    ).toBe(false);
  });

  it("normalizes modifier aliases for the requested client platform", () => {
    const mod = parseKeybindingShortcut("mod+b");
    const control = parseKeybindingShortcut("ctrl+b");
    const command = parseKeybindingShortcut("cmd+b");
    expect(shortcutConflictKey(mod!, "Linux")).toBe(shortcutConflictKey(control!, "Linux"));
    expect(shortcutConflictKey(mod!, "MacIntel")).not.toBe(
      shortcutConflictKey(control!, "MacIntel"),
    );
    expect(shortcutConflictKey(mod!, "MacIntel")).toBe(shortcutConflictKey(command!, "MacIntel"));
    expect(shortcutConflictKey(mod!, "Linux")).not.toBe(shortcutConflictKey(command!, "Linux"));
  });

  it("treats unknown and prototype-property conditions as false", () => {
    const parsed = (name: string) => parseKeybindingWhenExpression(name);
    const binding = (when: string) => [
      {
        command: "chat.new" as const,
        shortcut: shortcut("b"),
        whenAst: parsed(when) ?? undefined,
      },
    ];
    expect(
      resolveShortcutCommand(event({ ctrlKey: true }), binding("unknownContext"), {
        platform: "Linux",
      }),
    ).toBeNull();
    for (const name of ["constructor", "toString", "__proto__"]) {
      expect(
        resolveShortcutCommand(event({ ctrlKey: true }), binding(name), { platform: "Linux" }),
      ).toBeNull();
      expect(
        resolveShortcutCommand(event({ ctrlKey: true }), binding(`!${name}`), {
          platform: "Linux",
        }),
      ).toBe("chat.new");
    }
  });

  it("normalizes layout-derived keys, but ignores composition and AltGraph input", () => {
    const bindings = [
      { command: "chat.new" as const, shortcut: { ...shortcut("v"), modKey: false, altKey: true } },
    ];
    expect(
      resolveShortcutCommand(event({ key: "√", code: "KeyV", altKey: true }), bindings, {
        platform: "MacIntel",
      }),
    ).toBe("chat.new");
    expect(
      resolveShortcutCommand(
        event({ key: "v", code: "KeyV", altKey: true, isComposing: true }),
        bindings,
        { platform: "MacIntel" },
      ),
    ).toBeNull();
    expect(
      resolveShortcutCommand(
        event({ key: "Process", code: "KeyV", keyCode: 229, altKey: true }),
        bindings,
        { platform: "MacIntel" },
      ),
    ).toBeNull();
    expect(
      resolveShortcutCommand(
        event({
          key: "v",
          code: "KeyV",
          ctrlKey: true,
          altKey: true,
          getModifierState: (key) => key === "AltGraph",
        }),
        bindings,
        { platform: "Linux" },
      ),
    ).toBeNull();
  });

  it("formats labels with the client platform", () => {
    expect(formatShortcutLabel(shortcut("b"), "MacIntel")).toBe("⌘B");
    expect(formatShortcutLabel(shortcut("b"), "Linux")).toBe("Ctrl+B");
  });

  it("describes every schema command with labels, defaults, contexts, and ownership", () => {
    expect(KEYBINDING_COMMAND_DESCRIPTORS.map((descriptor) => descriptor.id)).toEqual(
      STATIC_KEYBINDING_COMMANDS,
    );
    expect(new Set(KEYBINDING_COMMAND_DESCRIPTORS.map((descriptor) => descriptor.id)).size).toBe(
      STATIC_KEYBINDING_COMMANDS.length,
    );
    for (const descriptor of KEYBINDING_COMMAND_DESCRIPTORS) {
      expect(descriptor.label.length).toBeGreaterThan(0);
      expect(descriptor.category.length).toBeGreaterThan(0);
      expect(descriptor.defaults).toEqual(
        DEFAULT_KEYBINDINGS.filter((rule) => rule.command === descriptor.id),
      );
      expect(descriptor.allowedScopes).toEqual(["application"]);
      expect(descriptor.activationTypes).toEqual(["press"]);
      expect(descriptor.editable).toBe(true);
      expect(descriptor.persistenceOwner).toBe("server");
    }
    expect(keybindingCommandDescriptor("terminal.toggle")?.permittedContexts).toEqual([
      "isMac",
      "terminalFocus",
    ]);
    expect(keybindingCommandDescriptor("settings.toggle")?.permittedContexts).toEqual([]);
  });

  it("resolves project scripts dynamically for shared labels and categories", () => {
    const descriptor = keybindingCommandDescriptor("script.build-app.run");
    expect(descriptor).toMatchObject({
      id: "script.build-app.run",
      label: "Project script: build-app",
      category: "Project scripts",
      defaults: [],
      permittedContexts: [],
      allowedScopes: ["project"],
      activationTypes: ["press"],
      editable: true,
      persistenceOwner: "server",
    });
    expect(keybindingCommandLabel("script.build-app.run")).toBe("Project script: build-app");
    expect(keybindingCommandCategory("script.build-app.run")).toBe("Project scripts");
    expect(keybindingCommandDescriptor("script.INVALID.run")).toBeNull();
  });
});
