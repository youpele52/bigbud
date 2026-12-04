import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";
import { create } from "zustand";

import { readSshErrorDetails } from "../../lib/ssh.errorInfo";
import type { ThreadToastData } from "../ui/toast.manager";
import { sshErrorDetailRows } from "./SshErrorDetails.logic";

/** What the "SSH details" dialog shows: the toast's headline and the structured specifics. */
export interface SshErrorDetailsContent {
  readonly title: string;
  readonly message: string;
  readonly details: SshErrorDetails | null | undefined;
  readonly executionTargetId?: string | null;
}

interface SshErrorDetailsDialogState {
  readonly content: SshErrorDetailsContent | null;
  readonly show: (content: SshErrorDetailsContent) => void;
  readonly close: () => void;
}

/** The one "SSH details" dialog, opened from a toast that has no room for an expandable body. */
export const useSshErrorDetailsDialogStore = create<SshErrorDetailsDialogState>()((set) => ({
  content: null,
  show: (content) => set({ content }),
  close: () => set({ content: null }),
}));

/**
 * The toast's "Show details" button for an SSH failure with specifics, opening the same Details
 * the dialogs show; `undefined` when there is nothing beyond the headline.
 */
export function sshErrorDetailsToastAction(
  content: SshErrorDetailsContent,
): ThreadToastData["secondaryAction"] | undefined {
  if (sshErrorDetailRows(content.details, content.executionTargetId).length === 0) return undefined;
  return {
    label: "Show details",
    onClick: () => useSshErrorDetailsDialogStore.getState().show(content),
  };
}

/**
 * Toast `data` for any failed request: "Show details" when the RPC error carries the server's
 * structured SSH payload, else nothing (the toast stays text only).
 */
export function sshErrorToastData(
  error: unknown,
  content: Omit<SshErrorDetailsContent, "details">,
): Pick<ThreadToastData, "secondaryAction"> {
  const action = sshErrorDetailsToastAction({
    ...content,
    details: readSshErrorDetails(error),
  });
  return action ? { secondaryAction: action } : {};
}
