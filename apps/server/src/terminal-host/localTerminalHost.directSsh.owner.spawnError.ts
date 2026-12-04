/**
 * Maps a native SSH terminal start failure to the adapter error. Typed failures keep
 * their own message; anything else gets one fixed, neutral message so transport detail
 * never leaks and executable errors never trigger the manager's shell retries. Only a
 * failure of bigbud's own terminal records is reported as a problem inside bigbud.
 *
 * @module localTerminalHost.directSsh.owner.spawnError
 */
import { SSH_HOST_PHRASE } from "@bigbud/contracts/constants/sshHost.constant.ts";

import {
  NativeSshPtyHostLostError,
  PtySpawnError,
  UnsafeSshTerminalReattachError,
} from "../terminal/Services/PTY.ts";
import { NativeDirectSshTerminalRefusedError } from "./localTerminalHost.directSsh.owner.port.ts";

/** A pane or shell choice the native SSH terminal policy refuses. */
export class NativeTerminalPolicyError extends Error {}

/**
 * bigbud's own durable terminal records could not be read or written. Nothing reached
 * the host, so the message says so instead of blaming it (found live: a too-long
 * synthetic runtime path failed every terminal with a host-blaming message).
 */
export class NativeTerminalLocalStateError extends Error {
  constructor(cause: unknown) {
    super(
      "The terminal could not be started because of a problem inside bigbud, not the SSH host. Try again, or restart bigbud if this persists.",
      { cause },
    );
  }
}

/** Runs one durable-store step; its failure is a local defect, never a host answer. */
export async function localTerminalState<A>(step: () => Promise<A>): Promise<A> {
  try {
    return await step();
  } catch (cause) {
    throw new NativeTerminalLocalStateError(cause);
  }
}

const isTyped = (cause: unknown): cause is Error =>
  cause instanceof NativeTerminalPolicyError ||
  cause instanceof NativeTerminalLocalStateError ||
  cause instanceof NativeSshPtyHostLostError ||
  cause instanceof NativeDirectSshTerminalRefusedError ||
  cause instanceof UnsafeSshTerminalReattachError;

export interface NativeSpawnFailureFacts {
  readonly name?: string;
  readonly code?: string;
  readonly at?: string;
}

const TOKEN = /^[A-Za-z0-9_]{1,64}$/u;
const FRAME_LOCATION = /([\w.-]+:\d+:\d+)\)?$/u;

/**
 * Value-free facts for the log about a failure the fixed user message hides: an
 * identifier-shaped name and code, and the file:line of the first stack frame. Anything
 * that does not match those shapes is dropped, never logged.
 */
export function nativeSpawnFailureFacts(cause: unknown): NativeSpawnFailureFacts | undefined {
  const local = cause instanceof NativeTerminalLocalStateError;
  if (isTyped(cause) && !local) return undefined;
  const source = local ? cause.cause : cause;
  if (!(source instanceof Error)) return {};
  const code = (source as { code?: unknown }).code;
  // Frames follow the header, which may itself span lines: skip `name: message` first.
  const header = `${source.name}: ${source.message}`;
  const stack = source.stack ?? "";
  const frames = stack.startsWith(header) ? stack.slice(header.length) : "";
  const frame = frames.split("\n").find((line) => line.trimStart().startsWith("at "));
  const at = frame ? FRAME_LOCATION.exec(frame.trim())?.[1] : undefined;
  return {
    ...(TOKEN.test(source.name) ? { name: source.name } : {}),
    ...(typeof code === "string" && TOKEN.test(code) ? { code } : {}),
    ...(at ? { at } : {}),
  };
}

const facts = new WeakMap<PtySpawnError, NativeSpawnFailureFacts>();

/** The log facts recorded for an adapter error, when its cause was not a typed refusal. */
export const nativeSpawnLogFacts = (error: PtySpawnError) => facts.get(error);

export function nativeSpawnError(cause: unknown): PtySpawnError {
  const error = new PtySpawnError({
    adapter: "native-ssh-owner",
    // Preserve typed refusals for limits and definitive attach-only fallback policy.
    ...(cause instanceof NativeDirectSshTerminalRefusedError ||
    cause instanceof UnsafeSshTerminalReattachError
      ? { cause }
      : {}),
    message: isTyped(cause)
      ? cause.message
      : `The terminal on ${SSH_HOST_PHRASE} could not be confirmed, so no second terminal was started. Try again.`,
  });
  const failure = nativeSpawnFailureFacts(cause);
  if (failure) facts.set(error, failure);
  return error;
}
