import { setTimeout as delay } from "node:timers/promises";

import { expect, it } from "vitest";

import { isUnsentOwnerError } from "./sshOwnerPickerProof.client.session.queue.ts";
import { makeTargetGate } from "./sshOwnerPickerProof.client.session.targetGate.ts";
import { GATE_PROMPT_REARM_MS } from "./sshOwnerPickerProof.client.session.targetGate.types.ts";
import type { HandshakeAttempt } from "./sshOwnerPickerProof.client.session.targetGate.wait.ts";
import { SshTargetAuthRequiredError } from "./sshTargetUnavailable.ts";

/** Verification review, item 1: a stale prompt is re-delivered to the user only. */
it("a background caller after the prompt went stale never keeps it from the waiting user", async () => {
  let clock = 0;
  const error = new SshTargetAuthRequiredError("ssh:box", "password", "SSH password required");
  const gate = makeTargetGate({
    now: () => clock,
    sleep: async () => undefined,
    credentialWaitMs: 60,
    handshake: async ({ onDispatch }: HandshakeAttempt) => {
      onDispatch();
      throw error;
    },
  });
  // The user's first action carries the prompt; nobody signs in.
  expect(await gate.run("listFolders", async () => "x").catch((failure) => failure)).toBe(error);
  // Another user action waits for the sign-in.
  const user = gate.run("listFolders", async () => "x").catch((failure: unknown) => failure);
  await delay(5);
  // The prompt went stale (it may have been dismissed); an automatic poll arrives first.
  clock += GATE_PROMPT_REARM_MS + 1;
  const poll = await gate
    .run("listFolders", async () => "x", { carriesPrompt: false })
    .catch((failure: unknown) => failure);
  expect((poll as { code?: string }).code).toBe("credentialRequired");
  expect(isUnsentOwnerError(poll)).toBe(true);
  // The poll took nothing: the waiting user re-opens the prompt.
  expect(await user).toBe(error);
});
