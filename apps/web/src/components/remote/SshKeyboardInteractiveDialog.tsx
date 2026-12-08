import type { SshErrorDetails } from "@bigbud/contracts/server/server.sshErrorDetails";
import { useEffect, useRef } from "react";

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
import { SshErrorDetailsDisclosure } from "./SshErrorDetails";
import { useSshKeyboardInteractiveLogin } from "./SshKeyboardInteractiveDialog.logic";
import { presentSshKeyboardInteractiveStep } from "./SshKeyboardInteractiveDialog.present";
import { SSH_SIGN_IN_NOTE_SHORT } from "./SshSignIn.logic";
import { SshTargetLine } from "./SshTargetLine";
import { useSshTargetDescriptor } from "./SshTargetLine.target";

interface SshKeyboardInteractiveDialogProps {
  open: boolean;
  /** The SSH target being signed in to; named in the prompt, never shown as an id. */
  executionTargetId: string | null;
  /** An error from continuing the pending action after the login, if any. */
  externalError: string | null;
  /** The prompt's structured details (target, destination), under a collapsed "Details". */
  details?: SshErrorDetails | null;
  onClose: () => void;
  onUnlocked: () => Promise<void>;
  /** The login needs the host key confirmed first: switch to the host-trust prompt. */
  onHostTrustRequired?: (error: unknown) => boolean;
}

const answerInputClassName =
  "mt-1.5 flex border-border bg-card font-sans has-focus-visible:border-ring/45 has-focus-visible:ring-0";

/**
 * U26: the SSH server's own login prompts (password, one-time code, ...), one at a time, as a
 * `Sign in to …` step. The answer is masked unless the server allows echo, is sent once to the
 * SSH owner and is never saved.
 */
export function SshKeyboardInteractiveDialog({
  open,
  executionTargetId,
  externalError,
  details = null,
  onClose,
  onUnlocked,
  onHostTrustRequired,
}: SshKeyboardInteractiveDialogProps) {
  const target = useSshTargetDescriptor(executionTargetId, open);
  const login = useSshKeyboardInteractiveLogin({
    open,
    executionTargetId,
    onUnlocked,
    ...(onHostTrustRequired ? { onHostTrustRequired } : {}),
  });
  const { prompt } = login;
  const answerRef = useRef<HTMLInputElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const hasPrompt = prompt !== null;
  useEffect(() => {
    if (!open || !hasPrompt) return;
    // The dialog's initial focus resolves to Cancel while the prompt loads and lands a frame later;
    // a prompt that arrives within that frame would lose its autoFocus to it, so refocus after it.
    const frame = requestAnimationFrame(() => answerRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, hasPrompt]);
  const view = presentSshKeyboardInteractiveStep({
    target,
    executionTargetId,
    prompt,
    knownSteps: login.knownSteps,
    refusedKind: login.refusedKind,
    failureReason: login.error === null ? undefined : login.failureReason,
    error: login.error ?? externalError,
  });
  const close = () => {
    if (login.busy && prompt === null) return;
    login.cancel();
    onClose();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      {/* Focus starts on the answer (else Cancel while the prompt loads), never on Details. */}
      <DialogPopup
        className="max-w-md"
        initialFocus={() => answerRef.current ?? cancelRef.current ?? true}
      >
        <DialogHeader>
          <DialogTitle>{view.title}</DialogTitle>
          <SshTargetLine target={target} />
          {view.description ? <DialogDescription>{view.description}</DialogDescription> : null}
        </DialogHeader>

        <DialogPanel className="space-y-3">
          {prompt?.name ? (
            <p className="text-sm font-medium wrap-break-word">{prompt.name}</p>
          ) : null}
          {prompt?.instruction ? (
            <p className="text-xs wrap-break-word whitespace-pre-line text-muted-foreground">
              {prompt.instruction}
            </p>
          ) : null}
          {prompt ? (
            <div>
              <div className="flex flex-wrap items-baseline gap-x-1">
                <Label
                  htmlFor="ssh-keyboard-interactive-answer"
                  className="text-xs wrap-break-word sm:text-xs"
                >
                  {view.fieldLabel}
                </Label>
                <span className="text-xs text-muted-foreground">({SSH_SIGN_IN_NOTE_SHORT})</span>
              </div>
              <Input
                id="ssh-keyboard-interactive-answer"
                ref={answerRef}
                autoFocus
                autoComplete="off"
                type={prompt.echo ? "text" : "password"}
                className={answerInputClassName}
                aria-invalid={view.error ? true : undefined}
                spellCheck={false}
                value={login.answer}
                onChange={(event) => login.setAnswer(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !login.busy) {
                    event.preventDefault();
                    login.submit();
                  }
                }}
              />
            </div>
          ) : login.finished ? null : (
            <p className="text-xs text-muted-foreground">Waiting for the server...</p>
          )}
          {view.error ? (
            <p role="alert" className="text-xs leading-4 wrap-break-word text-destructive">
              {view.error}
            </p>
          ) : login.finished && !prompt ? (
            <p className="text-xs text-muted-foreground">The sign-in stopped.</p>
          ) : null}
          <SshErrorDetailsDisclosure
            details={details}
            executionTargetId={executionTargetId}
            hideTargetOnly
          />
        </DialogPanel>

        <DialogFooter>
          <Button ref={cancelRef} variant="outline" size="sm" onClick={close}>
            Cancel
          </Button>
          <Button size="sm" disabled={login.busy || prompt === null} onClick={login.submit}>
            {login.busy ? "Connecting..." : view.submitLabel}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
