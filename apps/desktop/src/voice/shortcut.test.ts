import { it, expect } from "vitest";
import { matchesVoiceShortcut } from "./shortcut";
const input = {
  type: "keyDown",
  alt: true,
  control: false,
  shift: false,
  meta: false,
  code: "KeyV",
  key: "√",
  isAutoRepeat: false,
  isComposing: false,
} as const;
it("recognizes physical Option V without consuming repeats or unrelated modifiers", () => {
  expect(matchesVoiceShortcut(input, "Alt+V", true)).toBe(true);
  expect(matchesVoiceShortcut(input, "Option+V", true)).toBe(true);
  for (const field of ["control", "shift", "meta", "isAutoRepeat", "isComposing"])
    expect(matchesVoiceShortcut({ ...input, [field]: true }, "Alt+V")).toBe(false);
  expect(matchesVoiceShortcut({ ...input, type: "keyUp" }, "Alt+V")).toBe(false);
});
