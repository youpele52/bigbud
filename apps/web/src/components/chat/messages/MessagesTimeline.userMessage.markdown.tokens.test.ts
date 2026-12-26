import { describe, expect, it } from "vitest";

import {
  maskUserMessageTokens,
  restoreUserMessageTokens,
} from "./MessagesTimeline.userMessage.markdown.tokens";

const rawTokens = (text: string) =>
  maskUserMessageTokens(text, []).tokens.map((token) => token.raw);

describe("maskUserMessageTokens", () => {
  it.each([
    "plain text",
    "see @src/__init__.py and @skill::my_skill",
    "`git show @src/a.ts`, then **ask @agent::review**",
    "@one @two\n@three",
    "@`",
  ])("round-trips %j", (text) => {
    const masked = maskUserMessageTokens(text, []);
    expect(restoreUserMessageTokens(masked.text, masked.tokens)).toBe(text);
  });

  it("hides whole mentions, including Markdown characters in paths", () => {
    expect(rawTokens("see @src/__init__.py and @src/**/x.ts")).toEqual([
      "@src/__init__.py",
      "@src/**/x.ts",
    ]);
  });

  it("leaves closing markers to Markdown", () => {
    expect(rawTokens("`git show @src/a.ts`, then **ask @agent::review**.")).toEqual([
      "@src/a.ts",
      "@agent::review",
    ]);
  });

  it("keeps a trailing glob that closes nothing", () => {
    expect(rawTokens("check @src/*")).toEqual(["@src/*"]);
  });

  it("keeps a trailing glob after formatting that is already closed", () => {
    expect(rawTokens("use **glob** @src/** please")).toEqual(["@src/**"]);
  });

  it("does not mistake a list bullet for open formatting", () => {
    expect(rawTokens("* *see @src/a.ts*")).toEqual(["@src/a.ts"]);
    expect(rawTokens("* check @src/*")).toEqual(["@src/*"]);
  });

  it("hides embedded terminal labels", () => {
    const context = { header: "Terminal 1 lines 1-5", body: "output" };
    const { tokens } = maskUserMessageTokens("why @terminal-1:1-5 @src/a.ts", [context]);
    expect(tokens).toMatchObject([{ kind: "terminal", context }, { kind: "mention" }]);
  });

  it("ignores token characters that do not match a token", () => {
    const text = "\uFDD0\uFDD9\uFDD1 @src/a.ts";
    const masked = maskUserMessageTokens(text, []);
    expect(restoreUserMessageTokens(masked.text, masked.tokens)).toBe(text);
  });
});
