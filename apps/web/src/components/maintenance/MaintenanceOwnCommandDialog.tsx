import { useState } from "react";
import type {
  MaintenanceProgram,
  MaintenanceSnapshot,
} from "@bigbud/contracts/server/maintenance.ts";

import { DialogForm } from "../ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "../ui/field";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { callMaintenance } from "./maintenance.client";
import {
  ownCommandForm,
  ownCommandProblems,
  saveCommandInput,
  type OwnCommandForm,
} from "./maintenance.ownCommand.logic";

/** Types an update command for a listed tool, or adds a new tool when `program` is null. */
export function MaintenanceOwnCommandDialog({
  program,
  snapshot,
  onSnapshot,
  onClose,
}: {
  program: MaintenanceProgram | null;
  snapshot: MaintenanceSnapshot;
  onSnapshot: (snapshot: MaintenanceSnapshot) => void;
  onClose: () => void;
}) {
  const [form, setForm] = useState(() => ownCommandForm(program));
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const added = !program || program.addedByUser === true;
  const problems = ownCommandProblems(form);
  const shown = submitted ? problems : null;
  const change = (patch: Partial<OwnCommandForm>) =>
    setForm((current) => ({ ...current, ...patch }));
  const { intervalDays, checks } = snapshot.policy;

  const save = async () => {
    setSubmitted(true);
    setError(null);
    if (Object.values(problems).some(Boolean)) return;
    setBusy(true);
    try {
      const next = await callMaintenance(saveCommandInput(form, program, snapshot.revision));
      if (!next) throw new Error("Unavailable maintenance request");
      onSnapshot(next);
      onClose();
    } catch {
      setError("Could not save this command. If the tool is being updated, wait and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogForm
      title={
        !program ? "Add a tool" : added ? `Edit ${program.name}` : `Command for ${program.name}`
      }
      actionLabel={busy ? "Saving…" : program ? "Save" : "Add tool"}
      busy={busy}
      onCancel={onClose}
      onSubmit={() => void save()}
    >
      {added ? (
        <Field invalid={!!shown?.name}>
          <FieldLabel className="text-sm">Name</FieldLabel>
          <Input
            autoFocus
            maxLength={80}
            placeholder="ripgrep"
            value={form.name}
            disabled={busy}
            onChange={(event) => change({ name: event.target.value })}
          />
          {shown?.name ? <FieldError match>{shown.name}</FieldError> : null}
        </Field>
      ) : null}
      <Field invalid={!!shown?.command}>
        <FieldLabel className="text-sm">Update command</FieldLabel>
        <Input
          autoFocus={!added}
          className="font-mono"
          maxLength={2000}
          placeholder="brew upgrade ripgrep"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={form.command}
          disabled={busy}
          onChange={(event) => change({ command: event.target.value })}
        />
        {shown?.command ? <FieldError match>{shown.command}</FieldError> : null}
        <FieldDescription>
          Any command works: brew, npm, pnpm, curl and so on. bigbud runs it exactly as typed, with
          your account. It can’t answer questions or enter a password, so sudo won’t work.
          {program?.id === "opencodeV2"
            ? " Afterwards bigbud restarts the OpenCode service, which other apps may be using."
            : null}
        </FieldDescription>
      </Field>
      {added ? (
        <>
          <Field>
            <FieldLabel className="text-sm">Program (optional)</FieldLabel>
            <Input
              className="font-mono"
              maxLength={512}
              placeholder="rg"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              value={form.program}
              disabled={busy}
              onChange={(event) => change({ program: event.target.value })}
            />
            <FieldDescription>
              The command that starts the tool. bigbud runs it with --version to show which version
              you have and to check that it still works.
            </FieldDescription>
          </Field>
          <Field invalid={!!shown?.website}>
            <FieldLabel className="text-sm">Website (optional)</FieldLabel>
            <Input
              maxLength={2048}
              placeholder="example.com"
              inputMode="url"
              spellCheck={false}
              value={form.website}
              disabled={busy}
              onChange={(event) => change({ website: event.target.value })}
            />
            {shown?.website ? <FieldError match>{shown.website}</FieldError> : null}
            <FieldDescription>Used only to show the site’s icon beside the tool.</FieldDescription>
          </Field>
        </>
      ) : null}
      <div className="space-y-1">
        <label className="flex items-center justify-between gap-3 text-sm">
          Update automatically
          <Switch
            tone="success"
            aria-label="Update automatically"
            checked={form.automatic}
            disabled={busy}
            onCheckedChange={(automatic) => change({ automatic })}
          />
        </label>
        <p className="text-xs text-muted-foreground">
          {checks
            ? `Runs ${intervalDays === 1 ? "every day" : `every ${intervalDays} days`} during your maintenance window, because bigbud can’t tell when this tool has a new version.`
            : "Paused while automatic checks are off."}
        </p>
      </div>
      {error ? (
        <p className="text-xs text-destructive-foreground" role="alert">
          {error}
        </p>
      ) : null}
    </DialogForm>
  );
}
