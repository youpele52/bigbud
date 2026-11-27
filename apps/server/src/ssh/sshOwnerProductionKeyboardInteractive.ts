import { randomBytes } from "node:crypto";

import type {
  ServerSshKeyboardInteractiveInput,
  ServerSshKeyboardInteractiveResult,
} from "@bigbud/contracts/server/server.sshKeyboardInteractive";

import type { KeyboardInteractiveStep } from "./sshOwnerPickerProof.client.productionCredential.ts";
import type { PickerProofBoundTarget } from "./sshOwnerPickerProof.client.session.types.ts";
import type { KeyboardInteractivePrompt } from "./sshOwnerPickerProof.codec.keyboardInteractive.ts";
import { PickerProofOwnerError } from "./sshOwnerPickerProof.codec.wire.ts";
import { writeSecret } from "./sshOwnerProductionCredential.ts";

/**
 * U26 keyboard-interactive login through the production owner (v1.keyboard_interactive.proto).
 * The server keeps only the login lease and the current prompt per target. Each answer goes from
 * the WebSocket request straight to that prompt's private owner socket, is zeroed after the
 * write, and is never an owner operand, logged, or placed on any argv or environment.
 *
 * @module sshOwnerProductionKeyboardInteractive
 */
type LoginTarget = Pick<
  PickerProofBoundTarget,
  | "inspectCredential"
  | "beginKeyboardInteractive"
  | "answerKeyboardInteractive"
  | "cancelKeyboardInteractive"
>;

interface Login {
  readonly lease: Uint8Array;
  readonly prompt: KeyboardInteractivePrompt;
}

const MAX_ANSWER_BYTES = 511;
const MAX_LOGINS = 64;
/** Logins in progress, keyed by execution target id. */
const logins = new Map<string, Login>();

const view = (prompt: KeyboardInteractivePrompt): ServerSshKeyboardInteractiveResult => ({
  status: "prompt",
  prompt: {
    round: prompt.round,
    name: prompt.name,
    instruction: prompt.instruction,
    // OpenSSH prompts end in a space ("…'s password: "); the trimmed contract
    // field would otherwise fail to encode and the reply never reach the app.
    prompt: prompt.prompt.trim(),
    echo: prompt.echo,
    attemptsRemaining: prompt.attemptsRemaining,
    answerDeadlineMs: prompt.answerDeadlineMs,
  },
});

function settle(
  targetId: string,
  lease: Uint8Array,
  step: KeyboardInteractiveStep,
): ServerSshKeyboardInteractiveResult {
  if (step.kind === "unlocked") {
    logins.delete(targetId);
    return { status: "unlocked", message: "SSH login accepted." };
  }
  if (logins.size >= MAX_LOGINS && !logins.has(targetId)) logins.clear();
  logins.set(targetId, { lease, prompt: step.value });
  return view(step.value);
}

async function begin(targetId: string, target: LoginTarget) {
  logins.delete(targetId);
  const state = await target.inspectCredential();
  if (state.unlocked) return { status: "unlocked", message: "SSH login accepted." } as const;
  if (state.credential !== "password") throw new PickerProofOwnerError("operationDenied");
  const lease = randomBytes(32);
  return settle(targetId, lease, await target.beginKeyboardInteractive(lease));
}

async function answer(targetId: string, target: LoginTarget, round: number, secret: Buffer) {
  const login = logins.get(targetId);
  if (!login || login.prompt.round !== round) throw new PickerProofOwnerError("operationDenied");
  if (
    secret.length > MAX_ANSWER_BYTES ||
    secret.some((byte) => byte === 0 || byte === 10 || byte === 13)
  )
    throw new PickerProofOwnerError("invalidOperands");
  // The prompt is consumed: a refused or expired login must begin again.
  logins.delete(targetId);
  const channel = await writeSecret(login.prompt.socketPath, secret);
  try {
    return settle(
      targetId,
      login.lease,
      await target.answerKeyboardInteractive(login.lease, round),
    );
  } finally {
    channel.destroy();
  }
}

/** One step of a target's keyboard-interactive login. The answer buffer is zeroed on every path. */
export async function stepKeyboardInteractiveLogin(
  target: LoginTarget,
  input: ServerSshKeyboardInteractiveInput,
): Promise<ServerSshKeyboardInteractiveResult> {
  const targetId = input.executionTargetId;
  if (input.action === "begin") return begin(targetId, target);
  if (input.action === "answer") {
    const secret = Buffer.from(input.answer, "utf8");
    try {
      return await answer(targetId, target, input.round, secret);
    } finally {
      secret.fill(0);
    }
  }
  const login = logins.get(targetId);
  logins.delete(targetId);
  if (login) await target.cancelKeyboardInteractive(login.lease);
  return { status: "cancelled" };
}

/** Test-only reset of the in-progress logins. */
export function resetKeyboardInteractiveLoginsForTest(): void {
  logins.clear();
}
