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
import { useSshKeyboardInteractiveLogin } from "./SshKeyboardInteractiveDialog.logic";

interface SshKeyboardInteractiveDialogProps {
  open: boolean;
  executionTargetId: string | null;
  /** The target shown to the user (its execution target id or label). */
  label: string;
  /** An error from continuing the pending action after the login, if any. */
  externalError: string | null;
  onClose: () => void;
  onUnlocked: () => Promise<void>;
}

const answerInputClassName =
  "mt-1.5 flex border-border bg-card font-sans has-focus-visible:border-ring/45 has-focus-visible:ring-0";

/**
 * U26: the SSH server's own login prompts (password, one-time code, ...), one at a time. Each
 * prompt shows the server's text; the answer is masked unless the server allows echo, is sent
 * once to the SSH owner and is never saved.
 */
export function SshKeyboardInteractiveDialog({
  open,
  executionTargetId,
  label,
  externalError,
  onClose,
  onUnlocked,
}: SshKeyboardInteractiveDialogProps) {
  const login = useSshKeyboardInteractiveLogin({ open, executionTargetId, onUnlocked });
  const { prompt } = login;
  const error = login.error ?? externalError;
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
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>SSH login</DialogTitle>
          <DialogDescription>
            The SSH server for <span className="break-all font-light">&quot;{label}&quot;</span> is
            asking for the answers below. Each answer is used once and never saved.
          </DialogDescription>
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
              <Label
                htmlFor="ssh-keyboard-interactive-answer"
                className="text-xs wrap-break-word sm:text-xs"
              >
                {prompt.prompt}
              </Label>
              <Input
                id="ssh-keyboard-interactive-answer"
                autoFocus
                autoComplete="off"
                type={prompt.echo ? "text" : "password"}
                className={answerInputClassName}
                aria-invalid={error ? true : undefined}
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
              <span className="mt-1.5 block text-xs text-muted-foreground">
                Prompt {prompt.round}. {prompt.attemptsRemaining}{" "}
                {prompt.attemptsRemaining === 1 ? "attempt" : "attempts"} left.
              </span>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              {login.finished ? "The login stopped." : "Waiting for the SSH server..."}
            </p>
          )}
          {error ? (
            <p role="alert" className="text-xs leading-4 wrap-break-word text-destructive">
              {error}
            </p>
          ) : null}
        </DialogPanel>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={close}>
            Cancel
          </Button>
          <Button size="sm" disabled={login.busy || prompt === null} onClick={login.submit}>
            {login.busy ? "Connecting..." : "Continue"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
