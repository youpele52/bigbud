import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";
import { create } from "zustand";

import { readSshErrorInfo } from "../../../lib/ssh.errorInfo";

/**
 * The structured SSH details of a thread's last request failure (a refused send), keyed by thread
 * and bound to the error text it explains, so the banner shows them under "Details" only while
 * that error is the one on screen. Kept in memory only.
 */
interface ThreadErrorSshDetailsState {
  readonly byThread: Readonly<
    Record<string, { readonly message: string; readonly details: SshErrorDetails }>
  >;
}

const MAX_THREADS = 64;

export const useThreadErrorSshDetailsStore = create<ThreadErrorSshDetailsState>()(() => ({
  byThread: {},
}));

/** Remembers `error`'s SSH details for the thread's error text `message`, if it has any. */
export function recordThreadErrorSshDetails(threadId: string, message: string, error: unknown) {
  const details = readSshErrorInfo(error)?.details;
  useThreadErrorSshDetailsStore.setState((state) => {
    const { [threadId]: _previous, ...rest } = state.byThread;
    if (!details) return { byThread: rest };
    const kept = Object.entries(rest).slice(-(MAX_THREADS - 1));
    return { byThread: { ...Object.fromEntries(kept), [threadId]: { message, details } } };
  });
}

/** The details recorded for the thread's error `message`, or `null`. */
export function useThreadErrorSshDetails(
  threadId: string,
  message: string | null,
): SshErrorDetails | null {
  return useThreadErrorSshDetailsStore((state) => {
    const entry = state.byThread[threadId];
    return entry && message !== null && entry.message === message ? entry.details : null;
  });
}
