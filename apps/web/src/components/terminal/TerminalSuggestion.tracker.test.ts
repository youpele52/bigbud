import { describe, expect, it } from "vitest";
import { classifySuggestionKey } from "./TerminalSuggestion.keys";
import { FakeSuggestionScreen } from "./TerminalSuggestion.test.helpers";
import { SuggestionTracker } from "./TerminalSuggestion.tracker";

const key = classifySuggestionKey;

/** Sends a key and echoes it, as a shell would. */
function type(tracker: SuggestionTracker, screen: FakeSuggestionScreen, text: string, at = 0) {
  for (const char of text) {
    tracker.input(key(char), screen, at);
    screen.write(char);
    tracker.output(screen, at);
  }
}

describe("SuggestionTracker in marked mode", () => {
  it("anchors at the first key after a tagged prompt and reads the echoed line", () => {
    const screen = new FakeSuggestionScreen().write("$ ");
    const tracker = new SuggestionTracker();
    expect(tracker.mark({ kind: "prompt", native: "none" }, 0)).toBe("prompt");
    expect(tracker.mode).toBe("marked");
    expect(tracker.line(screen)).toBeNull();
    type(tracker, screen, "git st");
    expect(tracker.line(screen)?.text).toBe("git st");
    expect(tracker.input(key("\r"), screen, 0)).toBe("closed");
    expect(tracker.line(screen)).toBeNull();
    tracker.mark({ kind: "running", command: "git st" }, 0);
    expect(tracker.promptOpen).toBe(false);
  });

  it("joins echoed type-ahead to the line, and refuses edited or unmatched type-ahead", () => {
    const tracker = new SuggestionTracker();
    tracker.mark({ kind: "running" }, 0);
    const screen = new FakeSuggestionScreen().write("$ ");
    tracker.input(key("l"), screen, 0);
    tracker.input(key("s"), screen, 0);
    screen.write("ls");
    tracker.mark({ kind: "prompt" }, 0);
    type(tracker, screen, " -");
    expect(tracker.line(screen)?.text).toBe("ls -");

    tracker.mark({ kind: "running" }, 0);
    tracker.input(key("x"), screen.newline().write("$ "), 0);
    tracker.input(key("\u007f"), screen, 0);
    tracker.mark({ kind: "prompt" }, 0);
    type(tracker, screen, "a");
    expect(tracker.line(screen)).toBeNull();

    tracker.mark({ kind: "running" }, 0);
    tracker.input(key("y"), screen.newline().write("$ "), 0);
    tracker.mark({ kind: "prompt" }, 0);
    type(tracker, screen, "b");
    expect(tracker.line(screen)).toBeNull();
  });

  it("does not count signals or alternate-screen input as type-ahead", () => {
    const tracker = new SuggestionTracker();
    tracker.mark({ kind: "running" }, 0);
    const screen = new FakeSuggestionScreen();
    tracker.input(key("\u0003"), screen, 0);
    screen.alternate = true;
    tracker.input(key("q"), screen, 0);
    screen.alternate = false;
    screen.write("$ ");
    tracker.mark({ kind: "prompt" }, 0);
    type(tracker, screen, "ls");
    expect(tracker.line(screen)?.text).toBe("ls");
  });

  it("marks the pane from a restored prompt but waits for a live one to anchor", () => {
    const tracker = new SuggestionTracker();
    const screen = new FakeSuggestionScreen().write("$ ");
    tracker.mark({ kind: "prompt", restored: true }, 0);
    expect(tracker.mode).toBe("marked");
    expect(tracker.promptOpen).toBe(false);
    type(tracker, screen, "ls");
    expect(tracker.line(screen)).toBeNull();
    expect(tracker.tick(screen, 5000, true)).toBeNull();
    tracker.input(key("\r"), screen, 0);
    tracker.mark({ kind: "running", command: "ls" }, 0);
    tracker.mark({ kind: "prompt", native: "none" }, 0);
    type(tracker, screen.newline().write("$ "), "git");
    expect(tracker.line(screen)?.text).toBe("git");
  });

  it("treats a D with no prompt within a second as a prompt", () => {
    const tracker = new SuggestionTracker();
    const screen = new FakeSuggestionScreen();
    tracker.mark({ kind: "running" }, 0);
    tracker.mark({ kind: "finished" }, 100);
    expect(tracker.dueAt()).toBe(1100);
    expect(tracker.tick(screen, 1099, true)).toBeNull();
    expect(tracker.tick(screen, 1100, true)).toBe("prompt");
    expect(tracker.promptOpen).toBe(true);
  });

  it("keeps the next prompt's suggestions after a full-screen program exits", () => {
    const tracker = new SuggestionTracker();
    const screen = new FakeSuggestionScreen();
    tracker.mark({ kind: "running", command: "less notes" }, 0);
    screen.alternate = true;
    tracker.bufferSwitched(0);
    tracker.output(screen, 0);
    // less reads `q` and answers it by leaving the alternate screen.
    tracker.input(key("q"), screen, 0);
    screen.alternate = false;
    tracker.bufferSwitched(0);
    tracker.mark({ kind: "prompt", native: "none" }, 0);
    type(tracker, screen.write("$ "), "git");
    expect(tracker.line(screen)?.text).toBe("git");
  });

  it("skips that prompt when keys the program never answered may have reached the shell", () => {
    const tracker = new SuggestionTracker();
    const screen = new FakeSuggestionScreen();
    tracker.mark({ kind: "running", command: "less notes" }, 0);
    screen.alternate = true;
    tracker.bufferSwitched(0);
    tracker.output(screen, 0);
    for (const char of "qls") tracker.input(key(char), screen, 0);
    screen.alternate = false;
    tracker.bufferSwitched(0);
    tracker.mark({ kind: "prompt", native: "none" }, 0);
    type(tracker, screen.write("$ ls"), " -");
    expect(tracker.line(screen)).toBeNull();
  });

  it("skips that prompt when a deferred paste went out on the alternate screen", () => {
    const tracker = new SuggestionTracker();
    const screen = new FakeSuggestionScreen();
    tracker.mark({ kind: "running", command: "vim notes" }, 0);
    screen.alternate = true;
    tracker.bufferSwitched(0);
    tracker.interrupt();
    tracker.output(screen, 0);
    screen.alternate = false;
    tracker.bufferSwitched(0);
    tracker.mark({ kind: "prompt", native: "none" }, 0);
    type(tracker, screen.write("$ pasted"), " -");
    expect(tracker.line(screen)).toBeNull();
  });

  it("holds the D fallback while the shell still has a child (a remote shell over ssh)", () => {
    const tracker = new SuggestionTracker();
    const screen = new FakeSuggestionScreen();
    tracker.mark({ kind: "running", command: "ssh host" }, 0);
    tracker.mark({ kind: "finished" }, 100);
    expect(tracker.tick(screen, 5000, false)).toBeNull();
    expect(tracker.promptOpen).toBe(false);
    expect(tracker.tick(screen, 5001, true)).toBe("prompt");
  });

  it("re-anchors after Ctrl-C but waits for the next prompt when the cursor leaves the line", () => {
    const tracker = new SuggestionTracker();
    const screen = new FakeSuggestionScreen().write("$ ");
    tracker.mark({ kind: "prompt" }, 0);
    type(tracker, screen, "abc");
    expect(tracker.input(key("\u0003"), screen, 0)).toBe("closed");
    screen.newline().write("$ ");
    type(tracker, screen, "ls");
    expect(tracker.line(screen)?.text).toBe("ls");
    screen.newline().write("bck-i-search: ");
    expect(tracker.output(screen, 0)).toBe("closed");
    expect(tracker.promptOpen).toBe(false);
  });

  it("reads lines across wrapped rows and stops at a shell-drawn suggestion", () => {
    const tracker = new SuggestionTracker();
    const screen = new FakeSuggestionScreen(10).write("$ ");
    tracker.mark({ kind: "prompt" }, 0);
    type(tracker, screen, "echo hello");
    expect(screen.row).toBe(1);
    expect(tracker.line(screen)?.text).toBe("echo hello");
    screen.write(" world", { grey: true, moveCursor: false });
    expect(tracker.line(screen)).toBeNull();
  });
});

function ready(screen: FakeSuggestionScreen, tracker = new SuggestionTracker()) {
  tracker.reset(0);
  return { tracker, event: tracker.tick(screen, 150, true) };
}

describe("SuggestionTracker in screen mode", () => {
  it("opens a prompt after 150 ms of quiet with the cursor after a prompt mark", () => {
    const screen = new FakeSuggestionScreen().write("me@host:~$ ");
    const tracker = new SuggestionTracker();
    tracker.reset(0);
    expect(tracker.tick(screen, 149, true)).toBeNull();
    expect(tracker.tick(screen, 150, false)).toBeNull();
    expect(tracker.tick(screen, 150, true)).toBe("prompt");
    type(tracker, screen, "ls");
    expect(tracker.line(screen)?.text).toBe("ls");
  });

  it("is never ready at password prompts, alternate screens, scrolled views or busy rows", () => {
    expect(ready(new FakeSuggestionScreen().write("Password: ")).event).toBeNull();
    const alternate = new FakeSuggestionScreen().write("$ ");
    alternate.alternate = true;
    expect(ready(alternate).event).toBeNull();
    const scrolled = new FakeSuggestionScreen().write("$ ");
    scrolled.atBottom = false;
    expect(ready(scrolled).event).toBeNull();
    const busy = new FakeSuggestionScreen().write("$ ");
    busy.write("x", { moveCursor: false });
    expect(ready(busy).event).toBeNull();
    const rightPrompt = new FakeSuggestionScreen().write("$ ");
    rightPrompt.write("      12:00", { grey: true, moveCursor: false });
    expect(ready(rightPrompt).event).toBe("prompt");
  });

  it("learns the prompt mark once and refuses prompts that end differently", () => {
    const screen = new FakeSuggestionScreen().write("$ ");
    const { tracker } = ready(screen);
    tracker.input(key("\r"), screen, 0);
    screen.newline().write("postgres=# ");
    tracker.reset(1000);
    expect(tracker.tick(screen, 1150, true)).toBeNull();
    screen.newline().write("~ $ ");
    expect(tracker.tick(screen, 1150, true)).toBe("prompt");
  });

  it("stays off when the first ready line has no prompt mark", () => {
    const screen = new FakeSuggestionScreen().write("Continue? ");
    const { tracker, event } = ready(screen);
    expect(event).toBeNull();
    screen.newline().write("$ ");
    tracker.reset(1000);
    expect(tracker.tick(screen, 1150, true)).toBeNull();
  });

  it("skips a prompt whose first key finds unexpected text, and re-arms after Ctrl-C", () => {
    const screen = new FakeSuggestionScreen().write("$ ");
    const { tracker } = ready(screen);
    screen.write("late output");
    expect(tracker.input(key("a"), screen, 200)).toBe("closed");
    expect(tracker.tick(screen, 1000, true)).toBeNull();
    tracker.input(key("\u0003"), screen.newline().write("$ "), 1000);
    expect(tracker.tick(screen, 1150, true)).toBe("prompt");
    expect(tracker.input(key("\u0003"), screen, 1200)).toBe("closed");
    expect(tracker.tick(screen, 1349, true)).toBeNull();
    expect(tracker.tick(screen, 1350, true)).toBe("prompt");
  });

  it("forgets markers and the prompt mark for a new shell", () => {
    const screen = new FakeSuggestionScreen().write("% ");
    const tracker = new SuggestionTracker();
    tracker.mark({ kind: "prompt" }, 0);
    tracker.reset(0, true);
    expect(tracker.mode).toBe("screen");
    expect(tracker.tick(screen, 150, true)).toBe("prompt");
  });
});

describe("SuggestionTracker anchors, pastes and edits", () => {
  it("keeps a wrapped line's anchor when the full scrollback trims rows", () => {
    const tracker = new SuggestionTracker();
    const screen = new FakeSuggestionScreen(10);
    screen.rows[0] = [..."old output"];
    screen.newline().write("$ ");
    tracker.mark({ kind: "prompt" }, 0);
    type(tracker, screen, "echo her");
    // The echo wraps at the bottom of the screen: the oldest row is trimmed, row numbers stay.
    tracker.input(key("e"), screen, 0);
    screen.write("e").trim(1);
    tracker.output(screen, 0);
    expect(screen.row).toBe(1);
    expect(tracker.line(screen)?.text).toBe("echo here");
    expect(tracker.line(screen)?.anchor).toEqual({ x: 2, row: 0 });
  });

  it("closes the line when the anchor's row leaves the scrollback", () => {
    const tracker = new SuggestionTracker();
    const screen = new FakeSuggestionScreen().write("$ ");
    tracker.mark({ kind: "prompt" }, 0);
    type(tracker, screen, "ls");
    screen.newline().trim(1);
    expect(tracker.lineText(screen)).toBeNull();
    expect(tracker.output(screen, 0)).toBe("closed");
    expect(screen.markers.every((marker) => marker.line === -1)).toBe(true);
  });

  it("gives the next prompt nothing after a paste or a reset while a command runs", () => {
    const tracker = new SuggestionTracker();
    const screen = new FakeSuggestionScreen().write("$ ");
    tracker.mark({ kind: "running" }, 0);
    tracker.interrupt();
    tracker.mark({ kind: "prompt" }, 0);
    type(tracker, screen, "git");
    expect(tracker.line(screen)).toBeNull();

    tracker.mark({ kind: "running" }, 0);
    tracker.reset(0);
    tracker.mark({ kind: "prompt" }, 0);
    type(tracker, screen.newline().write("$ "), "git");
    expect(tracker.line(screen)).toBeNull();

    // Enter during the next command starts clean type-ahead again.
    tracker.mark({ kind: "running" }, 0);
    tracker.input(key("\r"), screen, 0);
    tracker.mark({ kind: "prompt" }, 0);
    type(tracker, screen.newline().write("$ "), "git");
    expect(tracker.line(screen)?.text).toBe("git");
  });

  it("notes search, Home and paste edits and ←, fresh for every line", () => {
    const tracker = new SuggestionTracker();
    const screen = new FakeSuggestionScreen().write("$ ");
    tracker.mark({ kind: "prompt" }, 0);
    expect(tracker.onPromptLine(screen)).toBe(true);
    type(tracker, screen, "ls");
    tracker.input(key("\u007f"), screen, 0);
    tracker.input(key("\u001b[A"), screen, 0);
    tracker.input(key("\t"), screen, 0);
    expect(tracker.lineEdits).toEqual({ movedLeft: false, other: false });
    tracker.input(key("\u001b[D"), screen, 0);
    expect(tracker.lineEdits).toEqual({ movedLeft: true, other: false });
    tracker.input(key("\u0012"), screen, 0);
    expect(tracker.lineEdits.other).toBe(true);
    tracker.input(key("\r"), screen, 0);
    tracker.mark({ kind: "prompt" }, 0);
    type(tracker, screen.newline().write("$ "), "ls");
    expect(tracker.lineEdits).toEqual({ movedLeft: false, other: false });
    tracker.interrupt();
    expect(tracker.lineEdits.other).toBe(true);
  });
});
