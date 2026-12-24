import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import {
  TERMINAL_COMMAND_AI_SUFFIX_MAX_CHARS,
  TERMINAL_COMMAND_HISTORY_LIST_MAX,
  TERMINAL_COMMAND_MAX_CHARS,
  TerminalCommandHistoryListInput,
  TerminalCommandHistoryListResult,
  TerminalCommandHistoryRecordInput,
  TerminalCommandSuggestionAiInput,
  TerminalCommandSuggestionAiResult,
} from "./terminal.commandSuggestions";

const pane = { threadId: "thread-1", terminalId: "default" };
const ok = <S extends Schema.Top>(schema: S, value: unknown) =>
  Schema.decodeUnknownExit(schema as never)(value)._tag === "Success";

describe("terminal command suggestion contracts", () => {
  it("round-trips list inputs and results", () => {
    expect(ok(TerminalCommandHistoryListInput, pane)).toBe(true);
    expect(ok(TerminalCommandHistoryListInput, { ...pane, knownRevision: "g:3" })).toBe(true);
    expect(ok(TerminalCommandHistoryListResult, { scopeKey: "k", revision: "g:3" })).toBe(true);
    const changed = { scopeKey: "k", revision: "g:4", changed: ["git status"] };
    expect(ok(TerminalCommandHistoryListResult, changed)).toBe(true);
    expect(ok(TerminalCommandHistoryListResult, { ...changed, full: [] })).toBe(false);
  });

  it("bounds commands and lists", () => {
    const long = "x".repeat(TERMINAL_COMMAND_MAX_CHARS);
    expect(ok(TerminalCommandHistoryRecordInput, { ...pane, command: long })).toBe(true);
    expect(ok(TerminalCommandHistoryRecordInput, { ...pane, command: `${long}x` })).toBe(false);
    expect(ok(TerminalCommandHistoryRecordInput, { ...pane, command: "" })).toBe(false);
    const full = Array.from({ length: TERMINAL_COMMAND_HISTORY_LIST_MAX + 1 }, (_, i) => `c${i}`);
    expect(ok(TerminalCommandHistoryListResult, { scopeKey: "k", revision: "r", full })).toBe(
      false,
    );
  });

  it("accepts AI requests and a null or bounded suffix", () => {
    expect(ok(TerminalCommandSuggestionAiInput, { ...pane, line: "git ch", requestId: "1" })).toBe(
      true,
    );
    expect(ok(TerminalCommandSuggestionAiResult, { suffix: null })).toBe(true);
    expect(ok(TerminalCommandSuggestionAiResult, { suffix: "eckout main" })).toBe(true);
    const tooLong = "x".repeat(TERMINAL_COMMAND_AI_SUFFIX_MAX_CHARS + 1);
    expect(ok(TerminalCommandSuggestionAiResult, { suffix: tooLong })).toBe(false);
  });
});
