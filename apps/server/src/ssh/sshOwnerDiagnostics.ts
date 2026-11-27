/**
 * Value-free SSH owner diagnostics for the server log. Only fixed kinds, owner or
 * client error codes, exit status and classified stderr reach the sink: never a
 * host, path, key, prompt or the raw text of a line an SSH child might have written.
 *
 * The production boot layer installs the sink; fixture owners report into nothing.
 *
 * @module sshOwnerDiagnostics
 */
export type SshOwnerDiagnostic =
  | { readonly kind: "stderr"; readonly line: string }
  | { readonly kind: "sessionClosed"; readonly reason: string }
  | { readonly kind: "exited"; readonly code: number | null; readonly signal: string | null };

type Sink = (diagnostic: SshOwnerDiagnostic) => void;
let sink: Sink | undefined;

/** Installs the sink; the returned function removes it if it is still current. */
export function setSshOwnerDiagnosticSink(next: Sink): () => void {
  sink = next;
  return () => {
    if (sink === next) sink = undefined;
  };
}

/** Best effort: a failing sink never affects the owner session. */
export function reportSshOwnerDiagnostic(diagnostic: SshOwnerDiagnostic): void {
  try {
    sink?.(diagnostic);
  } catch {
    // Diagnostics are advisory.
  }
}

/** The owner's own fixed stderr messages (`eprintln!` with no arguments). */
const OWNER_MESSAGES = new Set([
  "ssh owner shutdown exceeded its exit deadline; exiting",
  "ssh owner exit watchdog unavailable",
  "retirement recovery refused or failed",
]);
const EVENT = /^[a-z0-9_]{1,64}$/;

/** A fixed owner message, `event:<name>` for an owner JSON record, else `unclassified`. */
export function classifySshOwnerStderrLine(bytes: Uint8Array): string {
  const text = Buffer.from(bytes).toString("utf8");
  if (OWNER_MESSAGES.has(text)) return text;
  try {
    const record: unknown = JSON.parse(text);
    const event = (record as { readonly event?: unknown } | null)?.event;
    if (typeof event === "string" && EVENT.test(event)) return `event:${event}`;
  } catch {
    // Not an owner record.
  }
  return "unclassified";
}
