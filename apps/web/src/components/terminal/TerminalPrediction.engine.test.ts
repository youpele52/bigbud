import { describe, expect, it } from "vitest";
import { PREDICTION_MAX_PENDING } from "./TerminalPrediction.engine";
import { classifyPredictionKey, isPasswordPrompt } from "./TerminalPrediction.engine.logic";
import { predictionHarness } from "./TerminalPrediction.test.helpers";

const LEFT = "\x1b[D";
const RIGHT = "\x1bOC";
const DEL = "\x7f";

/** A line that has already proven it echoes, on a 100 ms link. */
function trusted() {
  const h = predictionHarness();
  h.echo("a");
  return h;
}

describe("echo and trust", () => {
  it("shows nothing before the first echo, then later guesses", () => {
    const h = predictionHarness();
    h.type("l", "s");
    expect(h.engine.view).toBeNull();
    h.receive("l");
    expect(h.shown()).toBe("s");
    expect(h.engine.view?.cursor).toEqual({ x: 4, row: 0 });
    h.receive("s");
    expect(h.engine.view).toBeNull();
    h.type(" ", "-", "l");
    expect(h.shown()).toBe(" -l");
    expect(h.engine.view?.cursor).toEqual({ x: 7, row: 0 });
  });

  it("confirms several guesses echoed in one chunk, including a correction", () => {
    const h = trusted();
    h.type("b", DEL, "c", "d");
    h.receive("b\b \bc");
    expect(h.shown()).toBe("d");
  });

  it("does not count a typed-then-erased pair as echoed before it arrives", () => {
    const h = trusted();
    h.type("b", DEL);
    h.receive("");
    expect(h.engine.pendingCount).toBe(2);
    h.receive("b");
    h.receive("\b \b");
    expect(h.engine.pendingCount).toBe(0);
    h.type("z");
    expect(h.shown()).toBe("z");
  });

  it.each(["*", " "])("does not take an echoed %j as proof", (mask) => {
    const h = predictionHarness("Code> ");
    h.type(mask, "b", "c");
    h.receive(mask);
    expect(h.engine.view).toBeNull();
  });

  it("does not trust a line without a prompt before the typing", () => {
    const h = predictionHarness("");
    h.echo("p");
    h.type("a");
    expect(h.engine.view).toBeNull();
  });

  it("does not trust keys typed less than one round trip after Enter", () => {
    const h = predictionHarness();
    h.type("\r");
    h.receive("\r\n$ ", 20);
    h.type("p", "a");
    h.receive("p");
    expect(h.engine.view).toBeNull();
    h.receive("a");
    h.advance(200);
    h.echo("s");
    h.type("x");
    expect(h.shown()).toBe("x");
  });

  it("drops trust when output moves the cursor with nothing pending", () => {
    const h = trusted();
    h.receive("\r\nContinue> ");
    h.type("y", "z");
    expect(h.engine.view).toBeNull();
  });

  it("drops trust when a new line leaves the cursor at the same position", () => {
    const h = trusted();
    h.receive("\r! ?");
    h.type("y");
    expect(h.engine.view).toBeNull();
  });
});

describe("hidden input", () => {
  const hidden = (h: ReturnType<typeof predictionHarness>, text: string) => {
    for (const char of text) {
      h.type(char);
      expect(h.engine.view).toBeNull();
      h.receive("");
      expect(h.engine.view).toBeNull();
    }
  };

  it.each(["Password: ", "Enter it: ", "> "])(
    "never shows anything after Enter at %j",
    (prompt) => {
      const h = trusted();
      h.type("\r");
      expect(h.engine.view).toBeNull();
      h.receive(`\r\n${prompt}`);
      hidden(h, "hunter2 secret");
      h.advance(5_000);
      hidden(h, "again");
      h.type("\r");
      expect(h.engine.view).toBeNull();
    },
  );

  it.each([30, 400])(
    "shows nothing typed after the prompt when %i ms of typing ahead was echoed",
    (wait) => {
      const h = trusted();
      for (const char of "sudo ls") h.echo(char);
      h.type("\r");
      h.receive("\r\n");
      h.advance(wait);
      h.type("p", "a");
      h.receive("pa");
      h.receive("\r\n[sudo] password for me: ", 5);
      expect(h.engine.view).toBeNull();
      hidden(h, "ssword");
    },
  );

  it("never tracks at a password prompt, including partway through a masked entry", () => {
    const h = predictionHarness("Enter passphrase for key '/x': ");
    h.type("a");
    expect(h.engine.pendingCount).toBe(0);
    h.receive("**");
    h.type("b");
    expect(h.engine.pendingCount).toBe(0);
    expect(h.engine.view).toBeNull();
  });

  it.each([
    "[sudo] password for user: ",
    "Password:",
    "user@host's password: ",
    "Enter passphrase for key '/x':",
    "PIN: ",
    "Verification code: ",
    "Enter your OTP:",
    "API_TOKEN: ",
    "Client secret? ",
    "Password for 'https://me@example.com': ",
  ])("recognises the prompt %j", (prompt) => {
    expect(isPasswordPrompt(prompt)).toBe(true);
  });

  it.each(["$ echo password", "$ ", "~/secrets $ ", "Spin count: ", "$ cat token.txt "])(
    "does not take %j for a password prompt",
    (line) => {
      expect(isPasswordPrompt(line)).toBe(false);
    },
  );

  it("keeps predicting when the user types the word at a shell prompt", () => {
    const h = predictionHarness();
    h.echo("echo password");
    h.type("!");
    expect(h.shown()).toBe("!");
  });
});

describe("giving up", () => {
  it("drops every guess on a mismatch", () => {
    const h = trusted();
    h.type("b", "c");
    h.receive("X");
    expect(h.engine.view).toBeNull();
    expect(h.engine.pendingCount).toBe(0);
    h.type("d");
    expect(h.engine.view).toBeNull();
  });

  it("times out the oldest guess", () => {
    const h = trusted();
    h.type("b");
    h.engine.expire(1_000 + 100 + 499);
    expect(h.shown()).toBe("b");
    expect(h.engine.deadline).toBe(1_100 + 500);
    h.engine.expire(1_600);
    expect(h.engine.view).toBeNull();
    expect(h.engine.deadline).toBeNull();
  });

  it("waits four round trips on a very slow link", () => {
    const h = predictionHarness();
    h.echo("a", 300);
    h.type("b");
    h.advance(1_199);
    h.engine.expire(1_300 + 1_199);
    expect(h.shown()).toBe("b");
  });

  it.each(["pasted text", "\r", "\t", "\x03", "\x1b[A", "\x1b[12;4R", "é́", "漢", "\u00ad"])(
    "treats %j as unmodelled",
    (data) => {
      const h = trusted();
      h.type("b", data);
      expect(h.engine.view).toBeNull();
      expect(h.engine.pendingCount).toBe(0);
    },
  );

  it("models one-column printable characters", () => {
    for (const key of ["a", " ", "~", "é", "ɏ"])
      expect(classifyPredictionKey(key)).toEqual({ op: "char", text: key });
  });

  it("stays out of the alternate screen", () => {
    const h = trusted();
    h.type("b");
    h.screen.alternate = true;
    expect(h.engine.view).toBeNull();
    h.type("c");
    expect(h.engine.pendingCount).toBe(0);
  });

  it("never predicts the last column", () => {
    const h = predictionHarness();
    h.screen.cols = 6;
    h.echo("ab");
    h.type("c");
    expect(h.shown()).toBe("c");
    h.type("d");
    expect(h.engine.view).toBeNull();
  });

  it("does not type into the middle of existing text", () => {
    const h = trusted();
    h.screen.put(5, "z");
    h.type("b");
    expect(h.engine.pendingCount).toBe(0);
  });

  it("covers an autosuggestion to the right, and text beyond a wide gap", () => {
    const h = trusted();
    [..."pt-get"].forEach((char, index) => h.screen.put(3 + index, char, true));
    h.screen.put(20, "R");
    h.type("p", "t");
    expect(h.shown()).toBe("pt");
  });

  it("bounds the pending guesses", () => {
    const h = predictionHarness();
    h.screen.cols = 200;
    h.echo("a");
    for (let index = 0; index < PREDICTION_MAX_PENDING; index++) h.type("x");
    expect(h.engine.pendingCount).toBe(PREDICTION_MAX_PENDING);
    h.type("x");
    expect(h.engine.pendingCount).toBe(0);
  });
});

describe("editing", () => {
  it("erases only characters typed on this line", () => {
    const h = trusted();
    h.type(DEL);
    expect(h.shown()).toBe("_");
    expect(h.engine.view?.cursor?.x).toBe(2);
    h.type(DEL);
    expect(h.engine.view).toBeNull();
    expect(h.engine.pendingCount).toBe(0);
  });

  it("never erases into the prompt before anything was typed", () => {
    const h = predictionHarness();
    h.type(DEL);
    h.type(LEFT);
    expect(h.engine.pendingCount).toBe(0);
  });

  it("moves left and right within the typed text", () => {
    const h = trusted();
    h.echo("bc");
    h.type(LEFT, LEFT);
    expect(h.engine.view?.cursor?.x).toBe(3);
    h.type(RIGHT);
    expect(h.engine.view?.cursor?.x).toBe(4);
    h.receive("\b\b");
    h.receive("b");
    expect(h.engine.pendingCount).toBe(0);
    h.type(RIGHT);
    expect(h.engine.view?.cursor?.x).toBe(5);
    h.type(RIGHT);
    expect(h.engine.view).toBeNull();
  });

  it.each(["x", DEL])("does not model %j while left of the end", (key) => {
    const h = trusted();
    h.echo("b");
    h.type(LEFT, key);
    expect(h.engine.pendingCount).toBe(0);
  });
});

describe("latency", () => {
  it("shows above 30 ms and hides below 20 ms", () => {
    const h = predictionHarness();
    const probe = () => {
      h.type("x");
      const view = h.engine.view;
      h.receive("x", 0);
      return view !== null;
    };
    h.echo("a", 25);
    expect(probe()).toBe(false);
    h.echo("bbbbbbbb", 100);
    expect(probe()).toBe(true);
    // Settling between the thresholds keeps it on.
    for (let index = 0; index < 20; index++) h.echo("c", 25);
    h.type("x");
    expect(h.shown()).toBe("x");
    h.receive("x", 25);
    for (let index = 0; index < 20; index++) h.echo("d", 5);
    expect(probe()).toBe(false);
    // And between them it stays off.
    for (let index = 0; index < 20; index++) h.echo("e", 25);
    h.type("x");
    expect(h.engine.view).toBeNull();
  });
});
