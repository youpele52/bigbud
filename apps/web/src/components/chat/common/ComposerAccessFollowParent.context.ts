import { createContext } from "react";

/** A child thread's link to its parent's access, shown beside the composer's access options. */
export interface ComposerAccessFollowState {
  /** True while the child's access follows its parent; false once the user changed it. */
  readonly following: boolean;
  /** A following child's draft holds another level, which applies on the next send. */
  readonly appliesOnNextSend?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  /** Re-links the child to its parent's access. */
  readonly onFollowParent: () => void;
}

/** Null (the default) hides the row: the thread has no parent or is not a server thread yet. */
export const ComposerAccessFollowContext = createContext<ComposerAccessFollowState | null>(null);
