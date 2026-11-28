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
import { useSshErrorDetailsDialogStore } from "./SshErrorDetailsDialog.store";

/** The specifics behind an SSH toast ("Show details"), with the toast's own headline. */
export function SshErrorDetailsDialog() {
  const content = useSshErrorDetailsDialogStore((state) => state.content);
  const close = useSshErrorDetailsDialogStore((state) => state.close);
  return (
    <Dialog
      open={content !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{content?.title ?? "SSH details"}</DialogTitle>
          {content?.message ? (
            <DialogDescription className="whitespace-pre-line">{content.message}</DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogPanel>
          <SshErrorDetailsDisclosure
            details={content?.details}
            executionTargetId={content?.executionTargetId ?? null}
            defaultOpen
          />
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={close}>
            Close
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
