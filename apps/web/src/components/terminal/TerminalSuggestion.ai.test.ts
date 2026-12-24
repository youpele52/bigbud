import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isAiSuggestionLine,
  isTerminalCommandAiEnabled,
  SUGGESTION_AI_CACHE_SIZE,
  SUGGESTION_AI_PAUSE_MS,
  SUGGESTION_AI_SPACING_MS,
  TerminalSuggestionAi,
} from "./TerminalSuggestion.ai";

interface Call {
  readonly line: string;
  readonly signal: AbortSignal;
  readonly settle: (suffix: string | null) => void;
  readonly fail: () => void;
}

function fixture(options: { enabled?: boolean } = {}) {
  const calls: Call[] = [];
  const request = vi.fn(
    (input: { line: string }, init?: { readonly signal?: AbortSignal }) =>
      new Promise<{ suffix: string | null }>((resolve, reject) =>
        calls.push({
          line: input.line,
          signal: init!.signal!,
          settle: (suffix) => resolve({ suffix }),
          fail: () => reject(new Error("unavailable")),
        }),
      ),
  );
  const state = { line: null as string | null };
  const changed = vi.fn();
  const ai = new TerminalSuggestionAi({
    threadId: "thread-1",
    terminalId: "term-1",
    request: () => request,
    currentLine: () => state.line,
    changed,
    now: () => Date.now(),
  });
  ai.setEnabled(options.enabled ?? true);
  /** Types `line` (one key) and paints, as the view does after the echo. */
  const type = (line: string) => {
    ai.input();
    state.line = line;
    return ai.resolve(line, null);
  };
  /** Lets the pause end; the view repaints when told. */
  const pause = async (ms = SUGGESTION_AI_PAUSE_MS) => {
    await vi.advanceTimersByTimeAsync(ms);
    return ai.resolve(state.line, null);
  };
  const flush = () => vi.advanceTimersByTimeAsync(0);
  return { ai, calls, request, state, changed, type, pause, flush };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("AI command suggestions", () => {
  it("asks only after a 300 ms pause since the last key", async () => {
    const f = fixture();
    f.type("git che");
    await vi.advanceTimersByTimeAsync(SUGGESTION_AI_PAUSE_MS - 50);
    f.type("git chec");
    await vi.advanceTimersByTimeAsync(SUGGESTION_AI_PAUSE_MS - 1);
    expect(f.ai.resolve("git chec", null)).toBeNull();
    expect(f.request).not.toHaveBeenCalled();
    await f.pause(1);
    expect(f.request).toHaveBeenCalledOnce();
    expect(f.request.mock.calls[0]![0]).toMatchObject({
      threadId: "thread-1",
      terminalId: "term-1",
      line: "git chec",
    });
    f.calls[0]!.settle("kout main");
    await f.flush();
    expect(f.changed).toHaveBeenCalled();
    expect(f.ai.resolve("git chec", null)).toBe("kout main");
  });

  it("aborts the request in flight on the next key, reset or dispose", async () => {
    const f = fixture();
    f.type("npm run");
    await f.pause();
    expect(f.calls[0]!.signal.aborted).toBe(false);
    f.type("npm run ");
    expect(f.calls[0]!.signal.aborted).toBe(true);
    f.calls[0]!.settle("build");
    await f.flush();
    expect(f.ai.resolve("npm run", null)).toBeNull();

    await f.pause(SUGGESTION_AI_SPACING_MS);
    expect(f.calls).toHaveLength(2);
    f.ai.cancel();
    expect(f.calls[1]!.signal.aborted).toBe(true);
    f.type("npm test");
    await f.pause(SUGGESTION_AI_SPACING_MS);
    f.ai.dispose();
    expect(f.calls[2]!.signal.aborted).toBe(true);
  });

  it("keeps the request in flight through repaints where the line is briefly unreadable", async () => {
    const f = fixture();
    f.type("kubectl ge");
    await f.pause();
    expect(f.request).toHaveBeenCalledOnce();
    // Periodic output (a clock prompt, an async redraw): the quiet window hides the line, then
    // the same line is readable again, over several seconds.
    for (let second = 0; second < 3; second++) {
      expect(f.ai.resolve(null, null)).toBeNull();
      await vi.advanceTimersByTimeAsync(SUGGESTION_AI_SPACING_MS);
      expect(f.ai.resolve("kubectl ge", null)).toBeNull();
    }
    expect(f.calls[0]!.signal.aborted).toBe(false);
    expect(f.request).toHaveBeenCalledOnce();
    f.calls[0]!.settle("t pods");
    await f.flush();
    expect(f.ai.resolve("kubectl ge", null)).toBe("t pods");

    // Typing still cancels.
    f.type("kubectl des");
    await f.pause(SUGGESTION_AI_SPACING_MS);
    expect(f.request).toHaveBeenCalledTimes(2);
    f.ai.resolve(null, null);
    f.type("kubectl desc");
    expect(f.calls[1]!.signal.aborted).toBe(true);
  });

  it("drops a result when the line changed without a key", async () => {
    const f = fixture();
    f.type("cargo bu");
    await f.pause();
    // The shell redrew the line (output, not input).
    f.state.line = "cargo b";
    f.calls[0]!.settle("ild --release");
    await f.flush();
    expect(f.ai.resolve("cargo bu", null)).toBeNull();
    expect(f.request).toHaveBeenCalledOnce();
  });

  it("drops empty, control-carrying or oversized suffixes and stays silent on failure", async () => {
    const f = fixture();
    const results: Array<(call: Call) => void> = [
      (call) => call.settle(""),
      (call) => call.settle("ild\r"),
      (call) => call.settle("x".repeat(513)),
      (call) => call.fail(),
    ];
    for (const [index, finish] of results.entries()) {
      const line = `make ${index}`;
      f.type(line);
      await f.pause(SUGGESTION_AI_SPACING_MS);
      finish(f.calls[index]!);
      await f.flush();
      expect(f.ai.resolve(line, null)).toBeNull();
    }
    // A settled line is not asked again on later repaints.
    await vi.advanceTimersByTimeAsync(SUGGESTION_AI_SPACING_MS * 2);
    f.ai.resolve("make 3", null);
    expect(f.request).toHaveBeenCalledTimes(results.length);
  });

  it("serves a repeated line from the cache without a second call", async () => {
    const f = fixture();
    f.type("docker co");
    await f.pause();
    f.calls[0]!.settle("mpose up");
    await f.flush();
    f.type("docker c");
    await f.pause(SUGGESTION_AI_SPACING_MS);
    f.calls[1]!.settle("p");
    await f.flush();
    expect(f.type("docker co")).toBe("mpose up");
    await f.pause(SUGGESTION_AI_SPACING_MS);
    expect(f.request).toHaveBeenCalledTimes(2);
  });

  it("forgets cached suggestions when the model changes", async () => {
    const f = fixture();
    f.ai.setEnabled(true, "claudeAgent/haiku");
    f.type("docker co");
    await f.pause();
    f.calls[0]!.settle("mpose up");
    await f.flush();
    expect(f.type("docker co")).toBe("mpose up");
    f.ai.setEnabled(true, "codex/gpt-6.2");
    expect(f.type("docker co")).toBeNull();
    await f.pause(SUGGESTION_AI_SPACING_MS);
    expect(f.request).toHaveBeenCalledTimes(2);
  });

  it("keeps at most 16 cached lines, evicting the least recently used", async () => {
    const f = fixture();
    for (let index = 0; index <= SUGGESTION_AI_CACHE_SIZE; index++) {
      f.type(`echo ${index}`);
      await f.pause(SUGGESTION_AI_SPACING_MS);
      f.calls[index]!.settle("!");
      await f.flush();
    }
    expect(f.type("echo 1")).toBe("!");
    expect(f.type("echo 0")).toBeNull();
  });

  it("dispatches at most once per second", async () => {
    const f = fixture();
    f.type("ls -l");
    await f.pause();
    f.calls[0]!.settle("a");
    await f.flush();
    f.type("ls -la");
    await f.pause();
    expect(f.request).toHaveBeenCalledOnce();
    await f.pause(SUGGESTION_AI_SPACING_MS - SUGGESTION_AI_PAUSE_MS - 1);
    expect(f.request).toHaveBeenCalledOnce();
    // The view is told when the spacing ends, and asks then.
    f.changed.mockClear();
    await vi.advanceTimersByTimeAsync(1);
    expect(f.changed).toHaveBeenCalledOnce();
    f.ai.resolve("ls -la", null);
    expect(f.request).toHaveBeenCalledTimes(2);
  });

  it("skips lines redaction would change and lines that are too short", async () => {
    const f = fixture();
    for (const line of [
      "export GITHUB_TOKEN=ghp_abc",
      "curl -u admin:hunter2 h",
      "g s",
      "  ls  ",
    ]) {
      f.type(line);
      await f.pause(SUGGESTION_AI_SPACING_MS);
    }
    expect(f.request).not.toHaveBeenCalled();
    expect(isAiSuggestionLine("git")).toBe(true);
    expect(isAiSuggestionLine("export PATH=/usr/bin")).toBe(false);
  });

  it("lets a history match win and never asks the model", async () => {
    const f = fixture();
    f.ai.input();
    expect(f.ai.resolve("git pu", "sh")).toBe("sh");
    await vi.advanceTimersByTimeAsync(SUGGESTION_AI_SPACING_MS);
    expect(f.ai.resolve("git pu", "sh")).toBe("sh");
    expect(f.request).not.toHaveBeenCalled();
  });

  it("makes no call with the setting off or an excluded provider", async () => {
    const off = { terminalCommandAiSuggestions: false, textGenerationProvider: "codex" as const };
    expect(isTerminalCommandAiEnabled(off)).toBe(false);
    for (const textGenerationProvider of ["opencodeV2", "cursor", null] as const)
      expect(
        isTerminalCommandAiEnabled({ terminalCommandAiSuggestions: true, textGenerationProvider }),
      ).toBe(false);
    for (const textGenerationProvider of ["codex", "claudeAgent", "ohMyPi"] as const)
      expect(
        isTerminalCommandAiEnabled({ terminalCommandAiSuggestions: true, textGenerationProvider }),
      ).toBe(true);

    const f = fixture({ enabled: false });
    f.type("git che");
    await f.pause(SUGGESTION_AI_SPACING_MS);
    expect(f.request).not.toHaveBeenCalled();
  });
});
