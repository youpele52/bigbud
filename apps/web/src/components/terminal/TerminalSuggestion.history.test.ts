import { describe, expect, it } from "vitest";
import { TerminalSuggestionHistory } from "./TerminalSuggestion.history";

describe("TerminalSuggestionHistory", () => {
  it("replaces on full, moves changed commands to the front and keeps the revision", () => {
    const history = new TerminalSuggestionHistory();
    history.apply({ scopeKey: "s", revision: "g:2", full: ["git status", "ls"] });
    history.apply({ scopeKey: "s", revision: "g:4", changed: ["make", "ls"] });
    expect(history.revision("s")).toBe("g:4");
    expect(history.match("s", "m")).toBe("ake");
    expect(history.match("s", "l")).toBe("s");
    history.apply({ scopeKey: "s", revision: "g:4" });
    expect(history.match("s", "git")).toBe(" status");
    history.apply({ scopeKey: "s", revision: "h:0", full: [] });
    expect(history.match("s", "git")).toBeNull();
  });

  it("trims to 1,000 commands", () => {
    const history = new TerminalSuggestionHistory();
    history.apply({
      scopeKey: "s",
      revision: "g:1",
      full: Array.from({ length: 1000 }, (_, index) => `cmd-${index}`),
    });
    history.apply({ scopeKey: "s", revision: "g:2", changed: ["newest"] });
    expect(history.match("s", "newe")).toBe("st");
    expect(history.match("s", "cmd-999")).toBeNull();
    expect(history.match("s", "cmd-998")).toBeNull();
    expect(history.match("s", "cmd-99")).toBe("0");
  });

  it("matches case-sensitively, newest first, skipping exact matches and other scopes", () => {
    const history = new TerminalSuggestionHistory();
    history.apply({ scopeKey: "a", revision: "g:1", full: ["git push", "git pull", "Git"] });
    expect(history.match("a", "git p")).toBe("ush");
    expect(history.match("a", "git push")).toBeNull();
    expect(history.match("a", "G")).toBe("it");
    expect(history.match("b", "git")).toBeNull();
    expect(history.match(undefined, "git")).toBeNull();
  });

  it("prepends local commands only when the shared rules accept them", () => {
    const history = new TerminalSuggestionHistory();
    history.prepend("s", "npm run dev");
    history.prepend("s", " hidden command");
    history.prepend("s", "export GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789");
    history.prepend(undefined, "npm test");
    expect(history.match("s", "npm")).toBe(" run dev");
    expect(history.match("s", " ")).toBeNull();
    expect(history.match("s", "export")).toBeNull();
  });
});
