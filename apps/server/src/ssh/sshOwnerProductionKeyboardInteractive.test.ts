import { createServer, type Server } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ServerSshKeyboardInteractiveResult } from "@bigbud/contracts/server/server.sshKeyboardInteractive";
import { Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  resetKeyboardInteractiveLoginsForTest,
  stepKeyboardInteractiveLogin,
} from "./sshOwnerProductionKeyboardInteractive.ts";

const SSH = "ssh:host=vm&user=u&auth=password";
const servers: Server[] = [];
const dirs: string[] = [];

/** A stand-in for the owner's per-prompt answer socket that records what it receives. */
async function answerSocket(received: Buffer[]) {
  const dir = await mkdtemp(join(tmpdir(), "u26-"));
  dirs.push(dir);
  const path = join(dir, "s");
  const server = createServer((socket) => {
    const chunks: Buffer[] = [];
    socket.on("data", (chunk) => chunks.push(chunk));
    socket.on("end", () => received.push(Buffer.concat(chunks)));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return path;
}

const prompt = (round: number, socketPath: string) => ({
  kind: "prompt" as const,
  value: {
    lease: new Uint8Array(32),
    round,
    name: "",
    instruction: "",
    prompt: round === 1 ? "Password: " : "Verification code: ",
    echo: false,
    attemptsRemaining: 3,
    socketPath,
    answerDeadlineMs: 120_000,
  },
});

afterEach(async () => {
  resetKeyboardInteractiveLoginsForTest();
  for (const server of servers.splice(0)) server.close();
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("keyboard-interactive login through the production owner", () => {
  it("relays two prompts, writes each answer only to its socket and unlocks", async () => {
    const received: Buffer[] = [];
    const first = await answerSocket(received);
    const second = await answerSocket(received);
    const unlocked = { credential: "password", unlocked: true, attemptsRemaining: 3 } as const;
    const target = {
      inspectCredential: vi.fn(async () => ({ ...unlocked, unlocked: false })),
      beginKeyboardInteractive: vi.fn(async () => prompt(1, first)),
      answerKeyboardInteractive: vi
        .fn()
        .mockResolvedValueOnce(prompt(2, second))
        .mockResolvedValueOnce({ kind: "unlocked", value: unlocked }),
      cancelKeyboardInteractive: vi.fn(),
    };
    const begun = await stepKeyboardInteractiveLogin(target, {
      executionTargetId: SSH,
      action: "begin",
    });
    // OpenSSH's trailing space is trimmed so the RPC reply encodes (it used to fail silently).
    expect(begun).toMatchObject({ status: "prompt", prompt: { round: 1, prompt: "Password:" } });
    expect(() => Schema.encodeUnknownSync(ServerSshKeyboardInteractiveResult)(begun)).not.toThrow();
    expect(JSON.stringify(begun)).not.toContain(first);
    const next = await stepKeyboardInteractiveLogin(target, {
      executionTargetId: SSH,
      action: "answer",
      round: 1,
      answer: "pw",
    });
    expect(next).toMatchObject({ status: "prompt", prompt: { round: 2 } });
    // A stale round is refused before anything is written.
    await expect(
      stepKeyboardInteractiveLogin(target, {
        executionTargetId: SSH,
        action: "answer",
        round: 1,
        answer: "x",
      }),
    ).rejects.toMatchObject({ code: "operationDenied" });
    expect(
      await stepKeyboardInteractiveLogin(target, {
        executionTargetId: SSH,
        action: "answer",
        round: 2,
        answer: "123456",
      }),
    ).toEqual({ status: "unlocked", message: "SSH login accepted." });
    await vi.waitFor(() => expect(received.map(String)).toEqual(["pw", "123456"]));
    expect(target.answerKeyboardInteractive.mock.calls.map(([, round]) => round)).toEqual([1, 2]);
  });

  it("cancels an unfinished login and refuses a non-password target", async () => {
    const socket = await answerSocket([]);
    const target = {
      inspectCredential: vi.fn(async () => ({
        credential: "password" as const,
        unlocked: false,
        attemptsRemaining: 3,
      })),
      beginKeyboardInteractive: vi.fn(async () => prompt(1, socket)),
      answerKeyboardInteractive: vi.fn(),
      cancelKeyboardInteractive: vi.fn(async () => ({
        credential: "password" as const,
        unlocked: false,
        attemptsRemaining: 3,
      })),
    };
    await stepKeyboardInteractiveLogin(target, { executionTargetId: SSH, action: "begin" });
    expect(
      await stepKeyboardInteractiveLogin(target, { executionTargetId: SSH, action: "cancel" }),
    ).toEqual({ status: "cancelled" });
    expect(target.cancelKeyboardInteractive).toHaveBeenCalledOnce();
    target.inspectCredential.mockResolvedValueOnce({
      credential: "keyPassphrase" as never,
      unlocked: false,
      attemptsRemaining: 3,
    });
    await expect(
      stepKeyboardInteractiveLogin(target, { executionTargetId: SSH, action: "begin" }),
    ).rejects.toMatchObject({ code: "operationDenied" });
  });
});
