import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";
import type { SshProxyApprovalChallenge } from "@bigbud/contracts/server/server.sshProxyApproval";

import { describeSshProxyApprovalKind } from "../../lib/ssh.proxyApproval";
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
import { SshTargetLine } from "./SshTargetLine";
import type { SshTargetDescriptor } from "./SshTargetLine.logic";

interface SshProxyCommandApprovalDialogProps {
  open: boolean;
  /** The SSH target whose config runs the command; shown under the title. */
  target: SshTargetDescriptor | null;
  challenge: SshProxyApprovalChallenge;
  /** The prompt's structured details (target, raw SSH output), under a collapsed "Details". */
  details?: SshErrorDetails | null;
  executionTargetId?: string | null;
  error: string | null;
  isSubmitting: boolean;
  onOpenChange: (open: boolean) => void;
  onApprove: () => void;
}

/**
 * U27 step 4: the exact command an SSH alias's config runs (ProxyCommand or Match exec), the
 * executable the SSH owner resolved and its SHA-256. Nothing runs until approved; Cancel leaves
 * the target refused, and any later change of text, path or digest asks again.
 */
export function SshProxyCommandApprovalDialog({
  open,
  target,
  challenge,
  details = null,
  executionTargetId = null,
  error,
  isSubmitting,
  onOpenChange,
  onApprove,
}: SshProxyCommandApprovalDialogProps) {
  const kind = describeSshProxyApprovalKind(challenge);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {challenge.changed ? `${kind} changed. Allow it again?` : `Allow this ${kind}?`}
          </DialogTitle>
          <SshTargetLine target={target} />
          <DialogDescription>
            {challenge.changed
              ? "This command was approved before with a different executable. Approve it only if you made this change."
              : "Your SSH config runs this command for this host. bigbud runs it only after you approve it."}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="space-y-3 text-sm">
          <dl className="space-y-2">
            <div>
              <dt className="text-xs text-muted-foreground">Command</dt>
              <dd className="break-all font-mono text-xs">{challenge.commandText}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Executable</dt>
              <dd className="break-all font-mono text-xs">{challenge.executablePath}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">SHA-256</dt>
              <dd className="break-all font-mono text-xs">{challenge.executableSha256}</dd>
            </div>
          </dl>
          <p className="text-xs text-muted-foreground">
            The approval is saved by the SSH owner for this host. A change to the command or the
            executable asks again.
          </p>
          {error ? (
            <p role="alert" className="text-xs leading-4 wrap-break-word text-destructive">
              {error}
            </p>
          ) : null}
          <SshErrorDetailsDisclosure
            details={details}
            executionTargetId={executionTargetId}
            hideTargetOnly
          />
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
          <Button size="sm" disabled={isSubmitting} onClick={onApprove}>
            {isSubmitting ? "Connecting..." : "Approve and connect"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
