import * as Context from "effect/Context";
import type { WorkspaceTurnValue } from "../../../workspace-access/WorkspaceTurn.ts";

export interface IsolatedPiRuntime {
  readonly threadId: string;
  readonly endpoint: string;
  readonly bind: (
    admission: WorkspaceTurnValue["admission"],
    native: { readonly nativeThreadId: string; readonly nativeTurnId: string },
  ) => boolean;
}

export const PiDestinationRuntime = Context.Reference<IsolatedPiRuntime | null>(
  "@bigbud/server/PiDestinationRuntime",
  { defaultValue: () => null },
);

interface Registration {
  readonly epoch: number;
  readonly endpoint: string;
  readonly idle: () => boolean;
}
const sessions = new Map<string, Registration>();
export function registerIsolatedPi(threadId: string, registration: Registration) {
  if (sessions.has(threadId)) throw new Error("Duplicate private Pi session.");
  sessions.set(threadId, registration);
  return () => {
    if (sessions.get(threadId) === registration) sessions.delete(threadId);
  };
}
export function isPiDestinationSessionQualified(threadId: string, epoch: number) {
  const entry = sessions.get(threadId);
  return !!entry && entry.epoch === epoch;
}
export function pinPiWorkerParent(threadId: string, epoch: number, endpoint: string) {
  const entry = sessions.get(threadId);
  return () =>
    !!entry &&
    sessions.get(threadId) === entry &&
    entry.endpoint === endpoint &&
    entry.epoch === epoch &&
    entry.idle();
}
export function isIsolatedPiCursor(value: unknown) {
  return !!value && typeof value === "object" && "isolatedPi" in value && value.isolatedPi === true;
}
