import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";
import type { SshHostTrustChallenge } from "@bigbud/contracts/server/server.sshHostTrust";

import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { SshErrorDetailsDisclosure } from "./SshErrorDetails";
import { formatSshTrustTitle, presentSshErrorMessage } from "./SshSignIn.logic";
import { SshTargetLine } from "./SshTargetLine";
import {
  formatSshDestination,
  formatSshJumpLeg,
  parseKnownHostName,
  type SshTargetDescriptor,
} from "./SshTargetLine.logic";

interface SshHostTrustDialogProps {
  open: boolean;
  executionTargetId: string | null;
  target: SshTargetDescriptor | null;
  challenge: SshHostTrustChallenge;
  /** The prompt's structured details (target, raw SSH output), under a collapsed "Details". */
  details?: SshErrorDetails | null;
  error: string | null;
  isSubmitting: boolean;
  onOpenChange: (open: boolean) => void;
  onTrust: () => void;
}

/**
 * The destination this key belongs to: the prompt's target with the host (and port) the owner
 * presented the key for, plus the route's jump hosts. A jump leg keeps the destination line.
 */
function trustTarget(
  target: SshTargetDescriptor | null,
  challenge: SshHostTrustChallenge,
): { target: SshTargetDescriptor; jumpLeg: string | null } {
  const { jumpLeg, jumpLegs } = challenge;
  const jumpHosts = jumpLegs === undefined ? 0 : jumpLegs - 1;
  const presented = parseKnownHostName(challenge.host);
  const base: SshTargetDescriptor = target ?? {
    displayName: null,
    alias: null,
    user: null,
    host: presented.host,
    port: presented.port,
    jumps: [],
    jumpCount: 0,
  };
  const withRoute = { ...base, jumpCount: Math.max(base.jumpCount, jumpHosts) };
  if (jumpLeg !== undefined && jumpLeg < jumpHosts + 1)
    return {
      target: withRoute,
      jumpLeg: formatSshJumpLeg(
        jumpLeg,
        jumpHosts,
        formatSshDestination({ ...presented, user: null }),
      ),
    };
  return { target: { ...withRoute, host: presented.host, port: presented.port }, jumpLeg: null };
}

/** A host-key decision before connecting: who the key is for, its fingerprint, Trust or Cancel. */
export function SshHostTrustDialog({
  open,
  executionTargetId,
  target,
  challenge,
  details = null,
  error,
  isSubmitting,
  onOpenChange,
  onTrust,
}: SshHostTrustDialogProps) {
  const shown = trustTarget(target, challenge);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{formatSshTrustTitle(target ?? shown.target)}</DialogTitle>
          <SshTargetLine target={shown.target} jumpLeg={shown.jumpLeg} />
          <DialogDescription>
            This server is not yet trusted. Verify its fingerprint with your VPS provider or
            administrator before connecting.
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="space-y-3 text-sm">
          <dl>
            <dt className="text-xs text-muted-foreground">{challenge.keyType} fingerprint</dt>
            <dd className="break-all font-mono text-xs">{challenge.fingerprint}</dd>
          </dl>
          <p className="text-xs text-muted-foreground">
            {challenge.challengeId.startsWith("rust-dev:") ||
            challenge.challengeId.startsWith("rust-dev-jump:")
              ? "Trust is saved only in the disposable Rust SSH owner profile."
              : "Trust will be saved in your SSH known_hosts file, shared with Terminal and VS Code."}
          </p>
          {error ? (
            <p role="alert" className="text-xs leading-4 wrap-break-word text-destructive">
              {presentSshErrorMessage(error, shown.target, executionTargetId)}
            </p>
          ) : null}
          <SshErrorDetailsDisclosure details={details} executionTargetId={executionTargetId} />
        </DialogPanel>

        <DialogFooter>
          <Button
            variant="outline"
            size="sm"
            disabled={isSubmitting}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button size="sm" disabled={isSubmitting} onClick={onTrust}>
            {isSubmitting ? "Connecting..." : "Trust and connect"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
