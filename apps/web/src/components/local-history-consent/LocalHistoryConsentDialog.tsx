import { DialogDescription, DialogForm } from "../ui/dialog";

export function LocalHistoryConsentDialog({
  onDecision,
}: {
  onDecision: (accepted: boolean) => void;
}) {
  return (
    <DialogForm
      title="Show local history?"
      actionLabel="Show local history"
      onCancel={() => onDecision(false)}
      onSubmit={() => onDecision(true)}
      bottomStickOnMobile={false}
    >
      <DialogDescription>
        Read token counts from session files on this device. These files may contain conversations.
        Message text isn’t saved or uploaded.
      </DialogDescription>
    </DialogForm>
  );
}
