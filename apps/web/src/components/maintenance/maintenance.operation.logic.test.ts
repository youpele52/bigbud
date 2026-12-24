import { describe, expect, it } from "vitest";

import { describeHeldProvider } from "./maintenance.heldProviders";
import {
  describeOperation,
  forgetUpdateStarted,
  markUpdateStarted,
  takeApprovalAutoOpen,
} from "./maintenance.operation.logic";
import { makeOperation, makeProgram, makeSnapshot } from "./maintenance.operation.test.fixtures";

describe("describeOperation", () => {
  it.each([
    [{ state: "refreshing" }, "Preparing…"],
    [
      { state: "waiting_for_tool", waitingFor: ["Chat A", "Chat B"] },
      "Waiting for Chat A and Chat B",
    ],
    [{ state: "installing", slow: true }, "Installing… Taking longer than usual."],
    [
      { state: "installing", slow: true, stalled: true },
      "Still installing after an hour. bigbud won’t stop it, because that could break the tool. Check your system’s process list for the installer, and close any window where it is waiting for you.",
    ],
    [{ state: "verifying" }, "Checking…"],
    [{ state: "restarting_service" }, "Restarting service…"],
    [{ state: "reconnecting" }, "Reconnecting…"],
    [{ state: "done", slow: true }, null],
    [{ state: "failed" }, null],
  ] as const)("describes %o in plain words", (input, expected) => {
    expect(describeOperation(makeOperation(input))).toBe(expected);
  });
});

describe("takeApprovalAutoOpen", () => {
  const review = (id: string, digest = "a") =>
    makeOperation({ id, digest, state: "needs_approval" });

  it("ignores operations this window did not start", () => {
    expect(takeApprovalAutoOpen("codex", review("automatic"))).toBe(false);
  });

  it("opens once per change list, and again when the list changes", () => {
    markUpdateStarted("codex");
    expect(takeApprovalAutoOpen("codex", makeOperation({ id: "old", state: "failed" }))).toBe(
      false,
    );
    expect(takeApprovalAutoOpen("codex", makeOperation({ id: "mine", state: "previewing" }))).toBe(
      false,
    );
    expect(takeApprovalAutoOpen("codex", review("mine"))).toBe(true);
    expect(takeApprovalAutoOpen("codex", review("mine"))).toBe(false);
    expect(takeApprovalAutoOpen("codex", review("mine", "b"))).toBe(true);
  });

  it("forgets a request the server refused", () => {
    markUpdateStarted("pi");
    forgetUpdateStarted("pi");
    expect(takeApprovalAutoOpen("pi", review("later"))).toBe(false);
  });
});

describe("describeHeldProvider", () => {
  const claude = makeSnapshot(
    makeProgram({
      id: "claudeAgent",
      name: "Claude Code",
      operation: makeOperation({ holds: ["claudeAgent", "cliProxy"] }),
    }),
  );

  it("names the held provider, including CLIProxyAPI during a Claude Code update", () => {
    expect(describeHeldProvider(claude, ["claudeAgent"])).toBe(
      "Claude is updating. Your message will send when it finishes.",
    );
    expect(describeHeldProvider(claude, ["cliProxy"])).toMatch(/^CLIProxyAPI is updating/u);
    expect(describeHeldProvider(claude, ["codex", undefined])).toBeNull();
  });

  it("says nothing while an update waits without holding chats", () => {
    const operation = makeOperation({ state: "waiting_for_tool", waitingFor: ["a connection"] });
    expect(
      describeHeldProvider(makeSnapshot(makeProgram({ operation })), ["opencodeV2"]),
    ).toBeNull();
  });

  it("asks for a restart when bigbud could not reconnect", () => {
    expect(
      describeHeldProvider(makeSnapshot(makeProgram({ needsAppRestart: true })), ["opencodeV2"]),
    ).toMatch(/after you restart bigbud/u);
  });
});
