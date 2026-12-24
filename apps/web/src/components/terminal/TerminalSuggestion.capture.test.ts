import { describe, expect, it } from "vitest";
import { capturedCommand } from "./TerminalSuggestion.capture";
import { FakeSuggestionScreen } from "./TerminalSuggestion.test.helpers";

const clean = { movedLeft: false, other: false };

describe("capturedCommand", () => {
  it("records the line up to the cursor with trailing blanks trimmed", () => {
    const screen = new FakeSuggestionScreen().write("$ make test  ");
    expect(capturedCommand(screen, "make test  ", false, clean)).toBe("make test");
  });

  it("captures nothing when the cursor moved back into the input of a plain pane", () => {
    const screen = new FakeSuggestionScreen().write("$ make test");
    screen.cursorX = 6;
    expect(capturedCommand(screen, "make", false, clean)).toBeNull();
  });

  it("ignores the shell's own suggestion in a native pane, whatever its colour", () => {
    const screen = new FakeSuggestionScreen().write("$ git ");
    screen.write("status", { moveCursor: false });
    expect(capturedCommand(screen, "git ", true, clean)).toBe("git");
    expect(capturedCommand(screen, "git ", false, clean)).toBeNull();
  });

  it("keeps a right-hand prompt after a gap out of the command", () => {
    const screen = new FakeSuggestionScreen().write("$ ls");
    screen.write("        main", { moveCursor: false });
    expect(capturedCommand(screen, "ls", false, clean)).toBe("ls");
  });

  it("never records ineligible lines or alternate-screen text", () => {
    const screen = new FakeSuggestionScreen().write("$  secret");
    expect(capturedCommand(screen, " secret", false, clean)).toBeNull();
    expect(capturedCommand(screen, null, false, clean)).toBeNull();
    screen.alternate = true;
    expect(capturedCommand(screen, "ls", false, clean)).toBeNull();
  });

  it("never records a line edited with a search, Home or a paste, nor a native line after ←", () => {
    const screen = new FakeSuggestionScreen().write("$ make test");
    expect(
      capturedCommand(screen, "make test", false, { movedLeft: false, other: true }),
    ).toBeNull();
    expect(
      capturedCommand(screen, "make test", true, { movedLeft: false, other: true }),
    ).toBeNull();
    expect(
      capturedCommand(screen, "make test", true, { movedLeft: true, other: false }),
    ).toBeNull();
    // ← then back to the end in a plain pane: the cells after the cursor decide.
    expect(capturedCommand(screen, "make test", false, { movedLeft: true, other: false })).toBe(
      "make test",
    );
  });
});
