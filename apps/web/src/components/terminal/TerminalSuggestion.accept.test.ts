import { describe, expect, it } from "vitest";
import { acceptedSuffix, isAcceptKey, type GhostSnapshot } from "./TerminalSuggestion.accept";
import { FakeSuggestionScreen } from "./TerminalSuggestion.test.helpers";

const key = (overrides: Partial<KeyboardEvent>) =>
  ({
    type: "keydown",
    key: "ArrowRight",
    keyCode: 39,
    isComposing: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...overrides,
  }) as KeyboardEvent;

const ready = { queueIdle: true, predictionPending: false };

function setup() {
  const screen = new FakeSuggestionScreen().write("$ git st");
  const snapshot: GhostSnapshot = {
    ghost: { x: 8, row: 0, text: "atus" },
    lineText: "git st",
    alternate: false,
  };
  return { screen, snapshot };
}

describe("isAcceptKey", () => {
  it("takes only plain → and Tab outside composition", () => {
    expect(isAcceptKey(key({}))).toBe(true);
    expect(isAcceptKey(key({ key: "Tab", keyCode: 9 }))).toBe(true);
    expect(isAcceptKey(key({ shiftKey: true }))).toBe(false);
    expect(isAcceptKey(key({ altKey: true }))).toBe(false);
    expect(isAcceptKey(key({ isComposing: true }))).toBe(false);
    expect(isAcceptKey(key({ keyCode: 229 }))).toBe(false);
    expect(isAcceptKey(key({ key: "End" }))).toBe(false);
  });
});

describe("acceptedSuffix", () => {
  it("returns the shown suffix while the snapshot still matches", () => {
    const { screen, snapshot } = setup();
    expect(acceptedSuffix(snapshot, screen, "git st", ready)).toBe("atus");
  });

  it("refuses stale snapshots, busy queues, pending predictions and a drawn cursor cell", () => {
    const { screen, snapshot } = setup();
    expect(acceptedSuffix(null, screen, "git st", ready)).toBeNull();
    expect(acceptedSuffix(snapshot, screen, "git s", ready)).toBeNull();
    expect(acceptedSuffix(snapshot, screen, "git st", { ...ready, queueIdle: false })).toBeNull();
    expect(
      acceptedSuffix(snapshot, screen, "git st", { ...ready, predictionPending: true }),
    ).toBeNull();
    screen.write("a", { moveCursor: false });
    expect(acceptedSuffix(snapshot, screen, "git st", ready)).toBeNull();
    const moved = setup();
    moved.screen.write("x");
    expect(acceptedSuffix(moved.snapshot, moved.screen, "git st", ready)).toBeNull();
  });

  it("never sends Enter or other controls", () => {
    const { screen, snapshot } = setup();
    const unsafe = { ...snapshot, ghost: { ...snapshot.ghost, text: "atus\r" } };
    expect(acceptedSuffix(unsafe, screen, "git st", ready)).toBeNull();
    const newline = { ...snapshot, ghost: { ...snapshot.ghost, text: "a\nb" } };
    expect(acceptedSuffix(newline, screen, "git st", ready)).toBeNull();
  });
});
