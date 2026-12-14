import {
  STATIC_KEYBINDING_COMMANDS,
  type KeybindingCommand,
  type KeybindingRule,
} from "@bigbud/contracts/server/keybindings.ts";
import { DEFAULT_KEYBINDINGS } from "./keybindings.defaults";

export type KeybindingScope = "application" | "project";
export type KeybindingActivationType = "press";
export type KeybindingPersistenceOwner = "server";

export interface KeybindingCommandDescriptor {
  readonly id: KeybindingCommand;
  readonly label: string;
  readonly category: string;
  readonly defaults: readonly KeybindingRule[];
  readonly permittedContexts: readonly string[];
  readonly allowedScopes: readonly KeybindingScope[];
  readonly activationTypes: readonly KeybindingActivationType[];
  readonly editable: boolean;
  readonly persistenceOwner: KeybindingPersistenceOwner;
}

const DEFAULTS_BY_COMMAND = new Map<string, KeybindingRule[]>();
for (const rule of DEFAULT_KEYBINDINGS) {
  const defaults = DEFAULTS_BY_COMMAND.get(rule.command) ?? [];
  defaults.push(rule);
  DEFAULTS_BY_COMMAND.set(rule.command, defaults);
}

function commandWords(command: string): string {
  return command
    .split(".")
    .map((part) => part.replace(/([a-z])([A-Z])/g, "$1 $2"))
    .join(" · ")
    .replace(
      /(^| · )(\w)/g,
      (_, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`,
    );
}

function contextsForDefaults(defaults: readonly KeybindingRule[]): readonly string[] {
  return [
    ...new Set(defaults.flatMap((rule) => rule.when?.match(/[A-Za-z_][A-Za-z0-9_.-]*/g) ?? [])),
  ]
    .filter((context) => context !== "true" && context !== "false")
    .toSorted();
}

function categoryForCommand(command: string): string {
  return command.split(".")[0]!.replace(/([a-z])([A-Z])/g, "$1 $2");
}

function createStaticDescriptor(id: string): KeybindingCommandDescriptor {
  const defaults = DEFAULTS_BY_COMMAND.get(id) ?? [];
  return {
    id: id as KeybindingCommand,
    label: commandWords(id),
    category: categoryForCommand(id),
    defaults,
    permittedContexts: contextsForDefaults(defaults),
    allowedScopes: ["application"],
    activationTypes: ["press"],
    editable: true,
    persistenceOwner: "server",
  };
}

export const KEYBINDING_COMMAND_DESCRIPTORS: readonly KeybindingCommandDescriptor[] =
  STATIC_KEYBINDING_COMMANDS.map(createStaticDescriptor);

const DESCRIPTOR_BY_ID = new Map(
  KEYBINDING_COMMAND_DESCRIPTORS.map((descriptor) => [descriptor.id, descriptor]),
);

export function keybindingCommandDescriptor(command: string): KeybindingCommandDescriptor | null {
  const staticDescriptor = DESCRIPTOR_BY_ID.get(command as KeybindingCommand);
  if (staticDescriptor) return staticDescriptor;
  const scriptMatch = /^script\.([a-z0-9][a-z0-9-]{0,23})\.run$/.exec(command);
  if (!scriptMatch) return null;
  const scriptName = scriptMatch[1]!;
  return {
    id: command as KeybindingCommand,
    label: `Project script: ${scriptName}`,
    category: "Project scripts",
    defaults: DEFAULTS_BY_COMMAND.get(command) ?? [],
    permittedContexts: [],
    allowedScopes: ["project"],
    activationTypes: ["press"],
    editable: true,
    persistenceOwner: "server",
  };
}

export function keybindingCommandLabel(command: string): string {
  return keybindingCommandDescriptor(command)?.label ?? commandWords(command);
}

export function keybindingCommandCategory(command: string): string {
  return keybindingCommandDescriptor(command)?.category ?? categoryForCommand(command);
}
