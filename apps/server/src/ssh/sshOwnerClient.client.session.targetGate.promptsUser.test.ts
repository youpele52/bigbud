import { setTimeout as delay } from "node:timers/promises";

import { expect, it } from "vitest";

import { markPromptSignal } from "./sshOwnerBackground.ts";
import { isUnsentOwnerError } from "./sshOwnerClient.client.session.queue.ts";
import { makeSessionTargetConnections } from "./sshOwnerClient.client.session.targetConnection.ts";
import { makeTargetGate } from "./sshOwnerClient.client.session.targetGate.ts";
import type { HandshakeAttempt } from "./sshOwnerClient.client.session.targetGate.wait.ts";
import { SshTargetAuthRequiredError } from "./sshTargetUnavailable.ts";

/**
 * Found live (dev, password host): the sign-in dialog opened 20-60 s late. An automatic
 * foreground read (Git status refresh) took the one prompt and dropped it, so Verify waited
 * for the prompt to go stale before it was handed the prompt again.
 */
it("a sign-in surface gets an open prompt at once, even after another caller took it", async () => {
  const prompt = new SshTargetAuthRequiredError("ssh:box", "password", "sign in");
  const gate = makeTargetGate({
    now: () => 0, // a frozen clock: no prompt ever goes stale
    sleep: async () => undefined,
    handshake: async ({ onDispatch }: HandshakeAttempt) => {
      onDispatch();
      throw prompt;
    },
  });
  // An automatic foreground read arrives first and takes the prompt.
  expect(await gate.run("listFolders", async () => "x").catch((error) => error)).toBe(prompt);
  // Background work never takes it, even when it asks as a sign-in surface.
  const poll = await gate
    .run("listFolders", async () => "x", { carriesPrompt: false, promptsUser: true })
    .catch((error: unknown) => error);
  expect((poll as { code?: string }).code).toBe("credentialRequired");
  expect(isUnsentOwnerError(poll)).toBe(true);
  // Verify is handed the open prompt now (no re-arm wait).
  const verify = await gate
    .run("listFolders", async () => "x", { promptsUser: true })
    .catch((error: unknown) => error);
  expect(verify).toBe(prompt);
  expect(gate.state()).toBe("needsCredential");
});

it("only a request on a marked signal is a sign-in surface; others still wait", async () => {
  const prompt = new SshTargetAuthRequiredError("ssh:box", "password", "sign in");
  const connections = makeSessionTargetConnections({
    production: true,
    closed: () => false,
    send: async (_targetId, _operation, options) => {
      options?.onDispatch?.();
      throw prompt;
    },
  });
  try {
    const run = (signal?: AbortSignal) =>
      connections
        .run("box", { kind: "listFolders" }, async () => "x", signal)
        .catch((error: unknown) => error);
    // The first caller takes the prompt; an unmarked caller then waits for the sign-in.
    expect(await run()).toBe(prompt);
    const waiting = new AbortController();
    let waited: unknown = "pending";
    void run(waiting.signal).then((result) => (waited = result));
    await delay(20);
    expect(waited).toBe("pending");
    // A marked caller is handed the prompt at once while the other one is still waiting.
    const started = Date.now();
    expect(await run(markPromptSignal())).toBe(prompt);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(waited).toBe("pending");
    waiting.abort(new Error("test done"));
  } finally {
    connections.stop();
  }
});
