import { setTimeout as delay } from "node:timers/promises";

import { describe, expect, it } from "vitest";

import {
  isUnsentOwnerError,
  makeSessionQueue,
  markUnsent,
} from "./sshOwnerPickerProof.client.session.queue.ts";
import {
  makeTargetGate,
  type TargetGateChange,
} from "./sshOwnerPickerProof.client.session.targetGate.ts";
import type { HandshakeAttempt } from "./sshOwnerPickerProof.client.session.targetGate.wait.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";
import { SshTargetAuthRequiredError } from "./sshTargetUnavailable.ts";

/** Phase 7 review round 3: the gate's prompt, publication, wait and deadline findings. */
const prompt = () =>
  new SshTargetAuthRequiredError("ssh:box", "password", "SSH password required for ssh:box");
const codeOf = (error: unknown) => (error as { code?: string; name?: string }).code;

function gate(options: Parameters<typeof makeTargetGate>[0] = {}) {
  const changes: TargetGateChange[] = [];
  const instance = makeTargetGate({
    sleep: async () => undefined,
    ...options,
    onChange: (change) => changes.push(change),
  });
  return { gate: instance, changes };
}

describe("background work never takes the sign-in prompt (finding 1)", () => {
  it("a background caller that meets the requirement leaves the prompt for the user", async () => {
    const error = prompt();
    const { gate: g, changes } = gate({
      handshake: async ({ onDispatch }: HandshakeAttempt) => onDispatch(),
    });
    await g.run("listFolders", async () => "warm");
    const background = await g
      .run(
        "proofTerminalReplay",
        async () => {
          throw error;
        },
        { carriesPrompt: false },
      )
      .catch((failure: unknown) => failure);
    expect(codeOf(background)).toBe("credentialRequired");
    expect(isUnsentOwnerError(background)).toBe(true);
    expect(g.state()).toBe("needsCredential");
    // The prompt (with its message for the web) goes to the user's next action.
    expect(changes.at(-1)).toMatchObject({ phase: "needsCredential", prompt: error.message });
    const user = await g.run("listFolders", async () => "never").catch((failure) => failure);
    expect(user).toBe(error);
  });

  it("a background caller arriving first while the prompt is undelivered fails unsent", async () => {
    const error = prompt();
    const { gate: g } = gate({
      handshake: async ({ onDispatch }: HandshakeAttempt) => {
        onDispatch();
        throw error;
      },
    });
    const background = await g
      .run("listTerminalShells", async () => "never", { carriesPrompt: false })
      .catch((failure: unknown) => failure);
    expect(codeOf(background)).toBe("credentialRequired");
    const user = await g.run("listFolders", async () => "never").catch((failure) => failure);
    expect(user).toBe(error);
  });
});

it("an attempt that never reached the owner settles the shown state (finding 3)", async () => {
  const { gate: g, changes } = gate({
    handshake: async () => {
      throw markUnsent(new PickerProofOwnerError("ownerBusy"));
    },
  });
  await g.run("listFolders", async () => "x").catch(() => undefined);
  expect(changes.at(-1)).toMatchObject({ phase: "disconnected", reason: "ownerBusy" });
  expect(g.state()).toBe("idle");
});

it("when nobody signs in, only the first waiter re-opens the prompt (finding 6)", async () => {
  const error = prompt();
  const { gate: g } = gate({
    credentialWaitMs: 30,
    handshake: async ({ onDispatch }: HandshakeAttempt) => {
      onDispatch();
      throw error;
    },
  });
  expect(await g.run("listFolders", async () => "x").catch((failure) => failure)).toBe(error);
  const waiters = await Promise.all([
    ...Array.from({ length: 4 }, () =>
      g.run("listFolders", async () => "x").catch((failure: unknown) => failure),
    ),
    g
      .run("proofTerminalReplay", async () => "x", { carriesPrompt: false })
      .catch((failure: unknown) => failure),
  ]);
  expect(waiters.filter((failure) => failure === error)).toHaveLength(1);
  // The others fail with the real cause (a missing sign-in), never "did not become ready".
  const waiting = waiters.filter((failure) => codeOf(failure) === "credentialRequired");
  expect(waiting).toHaveLength(4);
  expect(waiting.every((failure) => isUnsentOwnerError(failure))).toBe(true);
});

it("a capacity pause ends at once when the caller gives up (finding 7)", async () => {
  const { gate: g } = gate({
    handshake: async ({ onDispatch }: HandshakeAttempt) => onDispatch(),
    sleep: (ms) => delay(ms * 100),
  });
  await g.run("listFolders", async () => "warm");
  const controller = new AbortController();
  const started = Date.now();
  const run = g
    .run(
      "runThreadShell",
      async () => {
        throw new PickerProofOwnerError("sessionQuota");
      },
      { signal: controller.signal },
    )
    .catch((failure: unknown) => failure);
  await delay(20);
  controller.abort(new Error("caller gave up"));
  expect(await run).toMatchObject({ message: "caller gave up" });
  expect(Date.now() - started).toBeLessThan(1_000);
});

it("a lost unsafe request waits a bounded time, not the whole reconnect (finding 8)", async () => {
  let reachable = true;
  const { gate: g } = gate({
    unsafeLossWaitMs: 50,
    sleep: (ms) => delay(ms),
    reconnectDelaysMs: [5_000],
    handshake: async ({ onDispatch }: HandshakeAttempt) => {
      onDispatch();
      if (!reachable) throw new PickerProofOwnerError("transportLost");
    },
  });
  await g.run("listFolders", async () => "warm");
  reachable = false;
  const started = Date.now();
  const lost = await g
    .run("runThreadShell", async () => {
      throw new PickerProofOwnerError("transportLost");
    })
    .catch((failure: unknown) => failure);
  expect(codeOf(lost)).toBe("connectionLostNotRetried");
  expect(Date.now() - started).toBeLessThan(2_000);
  g.connectionLost("stop");
});

it("the single request deadline follows the gate's own clock (finding 15)", async () => {
  let clock = 0;
  const { gate: g } = gate({
    now: () => clock,
    requestDeadlineMs: 1_000,
    handshake: async ({ onDispatch }: HandshakeAttempt) => onDispatch(),
  });
  await g.run("listFolders", async () => "warm");
  let calls = 0;
  const refused = await g
    .run("runThreadShell", async () => {
      calls += 1;
      clock += 2_000;
      throw new PickerProofOwnerError("sessionQuota");
    })
    .catch((failure: unknown) => failure);
  // The injected clock is past the deadline after the first refusal: no second try.
  expect(codeOf(refused)).toBe("sessionQuota");
  expect(calls).toBe(1);
});

it("a request taken back from the queue for a lost host waits at the gate and runs once (finding 5)", async () => {
  const queue = makeSessionQueue();
  let release!: () => void;
  void queue.run(() => new Promise<void>((resolve) => (release = resolve)));
  const taken = queue.run(async () => "x", { group: "ssh:box" }).catch((error: unknown) => error);
  queue.withdraw("ssh:box");
  const withdrawnError = await taken;
  release();
  const { gate: g } = gate({ handshake: async ({ onDispatch }: HandshakeAttempt) => onDispatch() });
  await g.run("listFolders", async () => "warm");
  let calls = 0;
  const result = await g.run("runThreadShell", async () => {
    calls += 1;
    if (calls === 1) throw withdrawnError;
    return "ran";
  });
  expect(result).toBe("ran");
  expect(calls).toBe(2);
});
