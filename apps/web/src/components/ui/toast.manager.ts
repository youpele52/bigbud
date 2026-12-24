import { Toast } from "@base-ui/react/toast";
import type { ThreadId } from "@bigbud/contracts";
import { announceMascotAttention } from "../floating-assistant/mascotAttention.logic";
import { withToastPolicy } from "./toast.policyManager";

export type ThreadToastData = {
  threadId?: ThreadId | null;
  tooltipStyle?: boolean;
  dismissAfterVisibleMs?: number;
  /** Never closes on its own; see the policy in `toast.policy.ts`. */
  persistUntilClosed?: boolean;
  /** Runs only when the visible-time countdown dismisses the toast. */
  onAutoDismiss?: () => void;
  hideOnActiveThread?: boolean;
  hideCopyButton?: boolean;
  /** Grow to fit a long actionable message (viewport-capped) instead of scrolling inside the card. */
  fitContent?: boolean;
  icon?: "wifi";
  /** Marks an ongoing condition so a dismissed notice is not immediately re-shown. */
  conditionKey?: string;
  /** A secondary button beside the action, e.g. "Show details" opening more content. */
  secondaryAction?: { readonly label: string; readonly onClick: () => void };
};

const toastPolicy = withToastPolicy(Toast.createToastManager<ThreadToastData>(), {
  // Promise toasts never announced attention; suppressed condition re-shows do not show at all.
  onShow: (reason) => {
    if (reason !== "promise") announceMascotAttention();
  },
});

export const toastManager = toastPolicy.manager;
// Legacy callers keep the same API, but all app notifications share one stack.
export const anchoredToastManager = toastManager;
/** Close as a user/auto dismissal (unlike `toastManager.close`, the owner's own close). */
export const dismissToast = toastPolicy.dismiss;
