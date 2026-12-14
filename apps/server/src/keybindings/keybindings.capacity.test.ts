import { assert, it } from "@effect/vitest";
import type { ResolvedKeybindingRule } from "@bigbud/contracts";

import { increasesOmittedInheritedDefaults } from "./keybindings.compiler";

const resolvedRule = (command: string): ResolvedKeybindingRule => ({
  command: command as ResolvedKeybindingRule["command"],
  shortcut: {
    key: "x",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    modKey: false,
  },
});

const defaults = [resolvedRule("terminal.toggle"), resolvedRule("sidebar.toggle")];
const customRules = (count: number) =>
  Array.from({ length: count }, (_, index) => resolvedRule(`script.rule-${index}.run`));

it("allows merged keybinding counts of 255 and 256", () => {
  const prior = customRules(252);

  assert.isFalse(increasesOmittedInheritedDefaults(defaults, prior, customRules(253)));
  assert.isFalse(increasesOmittedInheritedDefaults(defaults, customRules(253), customRules(254)));
});

it("rejects increasing inherited-default omission at merged count 257", () => {
  assert.isTrue(increasesOmittedInheritedDefaults(defaults, customRules(254), customRules(255)));
});

it("preserves an existing merged count of 257 when omission does not increase", () => {
  const existingFullRules = customRules(255);

  assert.isFalse(
    increasesOmittedInheritedDefaults(defaults, existingFullRules, [...existingFullRules]),
  );
});
