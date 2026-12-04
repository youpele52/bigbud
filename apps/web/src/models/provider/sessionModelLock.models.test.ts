import type { ProviderKind, ServerProvider } from "@bigbud/contracts";
import { describe, expect, it } from "vitest";

import {
  isLockedSessionModelChange,
  isSessionModelSelectionLocked,
  SESSION_MODEL_LOCKED_REASON,
} from "./sessionModelLock.models";

function status(
  provider: ProviderKind,
  sessionModelSwitch?: ServerProvider["sessionModelSwitch"],
): ServerProvider {
  return {
    provider,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-28T10:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...(sessionModelSwitch ? { sessionModelSwitch } : {}),
  };
}

const providers: ReadonlyArray<ServerProvider> = [
  status("cliProxy", "unsupported"),
  status("claudeAgent", "in-session"),
  status("codex", "in-session"),
  status("opencode", "in-session"),
  status("copilot", "restart-session"),
  status("pi"),
];

describe("isSessionModelSelectionLocked", () => {
  it("locks a started thread bound to an unsupported-switch provider", () => {
    expect(
      isSessionModelSelectionLocked({
        hasThreadStarted: true,
        lockedProvider: "cliProxy",
        providers,
      }),
    ).toBe(true);
  });

  it("keeps new and unstarted chats selectable", () => {
    expect(
      isSessionModelSelectionLocked({ hasThreadStarted: false, lockedProvider: null, providers }),
    ).toBe(false);
    expect(
      isSessionModelSelectionLocked({
        hasThreadStarted: false,
        lockedProvider: "cliProxy",
        providers,
      }),
    ).toBe(false);
  });

  it("does not lock when the provider is not bound to the session", () => {
    expect(
      isSessionModelSelectionLocked({ hasThreadStarted: true, lockedProvider: null, providers }),
    ).toBe(false);
  });

  it("leaves in-session, restart-session and capability-less providers unchanged", () => {
    for (const lockedProvider of ["claudeAgent", "codex", "opencode", "copilot", "pi"] as const) {
      expect(
        isSessionModelSelectionLocked({ hasThreadStarted: true, lockedProvider, providers }),
        lockedProvider,
      ).toBe(false);
    }
    expect(
      isSessionModelSelectionLocked({
        hasThreadStarted: true,
        lockedProvider: "cliProxy",
        providers: [status("cliProxy")],
      }),
    ).toBe(false);
  });
});

describe("isLockedSessionModelChange", () => {
  it("rejects only same-provider changes while locked", () => {
    expect(
      isLockedSessionModelChange({
        modelSelectionLocked: true,
        lockedProvider: "cliProxy",
        provider: "cliProxy",
      }),
    ).toBe(true);
    expect(
      isLockedSessionModelChange({
        modelSelectionLocked: true,
        lockedProvider: "cliProxy",
        provider: "codex",
      }),
    ).toBe(false);
    expect(
      isLockedSessionModelChange({
        modelSelectionLocked: false,
        lockedProvider: "cliProxy",
        provider: "cliProxy",
      }),
    ).toBe(false);
  });

  it("explains the restriction with the planned wording", () => {
    expect(SESSION_MODEL_LOCKED_REASON).toBe(
      "This provider's model is fixed after the session starts. Start a new thread to choose another model.",
    );
  });
});
