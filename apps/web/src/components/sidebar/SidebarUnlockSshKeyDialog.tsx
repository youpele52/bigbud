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
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";

import { getSshHostTrustChallenge, getSshPromptKeyPath } from "../../lib/ssh";
import { getSshProxyApprovalChallenge } from "../../lib/ssh.proxyApproval";
import { SshErrorDetailsDisclosure } from "../remote/SshErrorDetails";
import { SshHostTrustDialog } from "../remote/SshHostTrustDialog";
import { SshProxyCommandApprovalDialog } from "../remote/SshProxyCommandApprovalDialog";
import {
  formatSshSignInTitle,
  presentSshErrorMessage,
  SSH_SIGN_IN_NOTE_SHORT,
} from "../remote/SshSignIn.logic";
import { SshTargetLine } from "../remote/SshTargetLine";
import { abbreviateHomePath } from "../remote/SshTargetLine.logic";
import { useSshTargetDescriptor } from "../remote/SshTargetLine.target";

interface SidebarUnlockSshKeyDialogProps {
  open: boolean;
  /** The SSH target being signed in to; named in the prompt, never shown as an id. */
  executionTargetId: string | null;
  /** The key path, or the host-trust / command-approval prompt text (older servers: challenge). */
  keyPath: string;
  /** The prompt's structured details (key path, challenge, target), shown under "Details". */
  details?: SshErrorDetails | null;
  secret: string;
  error: string | null;
  isSubmitting: boolean;
  onOpenChange: (open: boolean) => void;
  onSecretChange: (value: string) => void;
  onSubmit: () => void;
}

const passphraseInputClassName =
  "mt-1.5 flex border-border bg-card font-sans has-focus-visible:border-ring/45 has-focus-visible:ring-0";

/**
 * The SSH prompt that is not a server login: a key passphrase (`Sign in to …`), or, when the
 * label carries one, a host-trust decision or an SSH config command approval.
 */
export function SidebarUnlockSshKeyDialog({
  open,
  executionTargetId,
  keyPath,
  details = null,
  secret,
  error,
  isSubmitting,
  onOpenChange,
  onSecretChange,
  onSubmit,
}: SidebarUnlockSshKeyDialogProps) {
  const target = useSshTargetDescriptor(executionTargetId, open);
  const hostTrust = getSshHostTrustChallenge(keyPath, details);
  // U27 step 4: an SSH config command awaiting approval has its own prompt.
  const proxyApproval = getSshProxyApprovalChallenge(keyPath, details);
  const shownKeyPath = getSshPromptKeyPath(keyPath, details);
  if (proxyApproval)
    return (
      <SshProxyCommandApprovalDialog
        open={open}
        target={target}
        challenge={proxyApproval}
        details={details}
        executionTargetId={executionTargetId}
        error={error === null ? null : presentSshErrorMessage(error, target, executionTargetId)}
        isSubmitting={isSubmitting}
        onOpenChange={onOpenChange}
        onApprove={onSubmit}
      />
    );
  if (hostTrust)
    return (
      <SshHostTrustDialog
        open={open}
        executionTargetId={executionTargetId}
        target={target}
        challenge={hostTrust}
        details={details}
        error={error}
        isSubmitting={isSubmitting}
        onOpenChange={onOpenChange}
        onTrust={onSubmit}
      />
    );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{formatSshSignInTitle(target)}</DialogTitle>
          <SshTargetLine target={target} />
          <DialogDescription>
            {shownKeyPath ? (
              <>
                Unlock your key{" "}
                <span className="break-all font-mono text-xs">
                  {abbreviateHomePath(shownKeyPath)}
                </span>{" "}
                to continue.
              </>
            ) : (
              "Unlock your SSH key to continue."
            )}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="space-y-3">
          <div>
            <div className="flex flex-wrap items-baseline gap-x-1">
              <Label htmlFor="remote-workspace-key-passphrase" className="text-xs sm:text-xs">
                Key passphrase
              </Label>
              <span className="text-xs text-muted-foreground">({SSH_SIGN_IN_NOTE_SHORT})</span>
            </div>
            <Input
              id="remote-workspace-key-passphrase"
              autoFocus
              type="password"
              className={passphraseInputClassName}
              aria-invalid={error ? true : undefined}
              placeholder="Enter the SSH key passphrase"
              spellCheck={false}
              value={secret}
              onChange={(event) => onSecretChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isSubmitting) {
                  event.preventDefault();
                  onSubmit();
                }
              }}
            />
            {error ? (
              <p role="alert" className="mt-1.5 text-xs leading-4 wrap-break-word text-destructive">
                {presentSshErrorMessage(error, target, executionTargetId)}
              </p>
            ) : null}
          </div>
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
          <Button
            size="sm"
            disabled={isSubmitting || secret.trim().length === 0}
            onClick={onSubmit}
          >
            {isSubmitting ? "Connecting..." : "Sign in"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
