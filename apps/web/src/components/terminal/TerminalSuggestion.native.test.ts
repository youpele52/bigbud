import { describe, expect, it } from "vitest";
import { SUGGESTION_QUIET_MS, SuggestionNative } from "./TerminalSuggestion.native";
import { FakeSuggestionScreen } from "./TerminalSuggestion.test.helpers";

/** A printable key and its echo, optionally followed by the shell drawing something. */
function burst(
  native: SuggestionNative,
  screen: FakeSuggestionScreen,
  char: string,
  draw?: (screen: FakeSuggestionScreen) => void,
  at = 0,
) {
  native.printableKey(screen, at);
  screen.write(char);
  native.output(at + 1);
  draw?.(screen);
  native.settle(screen, at + 1 + SUGGESTION_QUIET_MS);
}

describe("SuggestionNative", () => {
  it("follows the shell's report: a feature latches, native=none clears it", () => {
    const native = new SuggestionNative();
    native.prompt("zsh-autosuggestions");
    expect(native.native).toBe(true);
    native.prompt("none");
    expect(native.native).toBe(false);
    native.prompt(undefined);
    expect(native.native).toBe(false);
  });

  it.each([
    ["grey", { grey: true }],
    ["a custom colour", {}],
  ])("latches when the shell draws text right after the cursor in %s", (_name, style) => {
    const native = new SuggestionNative();
    const screen = new FakeSuggestionScreen().write("$ g");
    burst(native, screen, "i", (s) => s.write("t status", { ...style, moveCursor: false }));
    expect(native.native).toBe(true);
    // An observation is not cleared by a later native=none report.
    native.prompt("none");
    expect(native.native).toBe(true);
  });

  it("latches on a suggestion that starts with a space", () => {
    const native = new SuggestionNative();
    const screen = new FakeSuggestionScreen().write("$ gi");
    burst(native, screen, "t", (s) => s.write(" status", { grey: true, moveCursor: false }));
    expect(native.native).toBe(true);
  });

  it("latches on a suggestion list drawn on the rows below after a printable key", () => {
    const native = new SuggestionNative();
    const screen = new FakeSuggestionScreen().write("PS> g");
    burst(native, screen, "i", (s) => {
      s.rows[1] = [..."> git status   [History]"];
    });
    expect(native.native).toBe(true);
  });

  it("never observes Tab, so completion lists and pagers do not latch", () => {
    const native = new SuggestionNative();
    const screen = new FakeSuggestionScreen().write("$ git ch");
    native.otherKey();
    screen.rows[1] = [..."checkout  cherry  cherry-pick"];
    screen.rows[2] = [..."Display all 120 possibilities? (y or n)"];
    native.output(1);
    native.settle(screen, 1 + SUGGESTION_QUIET_MS);
    expect(native.native).toBe(false);
  });

  it("keeps the quiet window until one clean prompt cycle with native=none", () => {
    const native = new SuggestionNative();
    const screen = new FakeSuggestionScreen().write("$ ");
    expect(native.quietRequired).toBe(true);
    native.prompt("none");
    native.commandStarted();
    expect(native.quietRequired).toBe(true);
    native.prompt("none");
    burst(native, screen, "l");
    native.commandStarted();
    expect(native.quietRequired).toBe(false);
    native.forget();
    expect(native.quietRequired).toBe(true);
  });

  it("reports when a burst is still open and when output went quiet", () => {
    const native = new SuggestionNative();
    const screen = new FakeSuggestionScreen().write("$ ");
    native.printableKey(screen, 10);
    expect(native.burstEndsAt()).toBe(10 + SUGGESTION_QUIET_MS);
    expect(native.quietAt(10 + SUGGESTION_QUIET_MS - 1)).toBe(false);
    native.settle(screen, 10 + SUGGESTION_QUIET_MS);
    expect(native.burstEndsAt()).toBeNull();
  });

  it("latches on a late suggestion drawn where bigbud's ghost is", () => {
    const native = new SuggestionNative();
    const screen = new FakeSuggestionScreen().write("$ git");
    const ghost = { x: 5, row: 0, text: " status" };
    expect(native.lateSuggestion(screen, ghost)).toBe(false);
    screen.write(" status", { moveCursor: false });
    expect(native.lateSuggestion(screen, ghost)).toBe(true);
    expect(native.native).toBe(true);
  });

  it("latches on a styled suggestion redrawn after a key typed before the previous one", () => {
    const native = new SuggestionNative();
    const screen = new FakeSuggestionScreen().write("$ gi");
    screen.write("t status", { grey: true, moveCursor: false });
    burst(native, screen, "t", (s) => s.write(" status", { grey: true, moveCursor: false }));
    expect(native.native).toBe(true);
  });

  it("never latches on the user's own unstyled text after the cursor, nor counts it clean", () => {
    const native = new SuggestionNative();
    const screen = new FakeSuggestionScreen().write("$ gt status");
    screen.cursorX = 3;
    native.prompt("none");
    burst(native, screen, "i", (s) => s.write("t status", { moveCursor: false }));
    native.commandStarted();
    expect(native.native).toBe(false);
    expect(native.quietRequired).toBe(true);
  });
});
