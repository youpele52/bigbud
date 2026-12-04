import { useState, type ComponentProps } from "react";

import { cn } from "~/lib/utils";
import { Input } from "../ui/input";
import { FieldError, remoteWorkspaceInputClassName } from "./SidebarRemoteWorkspaceDialog.options";
import { sshConfigOverrideValue } from "./SidebarRemoteWorkspaceDialog.sshConfigInherited";

export const FROM_SSH_CONFIG_NOTE = "From SSH config";

/**
 * A field whose blank draft value means "use the SSH config". The config value is shown in the
 * input, marked as inherited, and only a changed value reaches the draft as an override. Remount
 * (key) per host so the shown value follows the chosen alias.
 */
export function SshConfigInheritedField(props: {
  readonly id: string;
  readonly label: string;
  /** Label while the config value is shown, e.g. naming the config keyword. */
  readonly inheritedLabel?: string;
  readonly value: string;
  readonly inherited: string | undefined;
  readonly inheritedNote?: string;
  /** Hint while the value overrides or no config value exists. */
  readonly ownNote?: string;
  readonly error?: string | undefined;
  readonly className?: string;
  readonly inputMode?: ComponentProps<typeof Input>["inputMode"];
  readonly onChange: (value: string) => void;
}) {
  const { inherited } = props;
  // null until typed: then the input shows the draft value, or the config value when blank.
  const [typed, setTyped] = useState<string | null>(null);
  const shown = typed ?? (props.value || inherited || "");
  const fromConfig = inherited !== undefined && props.value === "" && shown === inherited;
  const overriding = inherited !== undefined && props.value.trim().length > 0;
  const note = fromConfig
    ? (props.inheritedNote ?? FROM_SSH_CONFIG_NOTE)
    : overriding
      ? `Overrides ${inherited} from SSH config.${props.ownNote ? ` ${props.ownNote}` : ""}`
      : props.ownNote;
  return (
    <div>
      {/* Only the title labels the input, so its accessible name is exactly the shown label. */}
      <label htmlFor={props.id} className="block text-xs font-medium text-foreground">
        {fromConfig && props.inheritedLabel ? props.inheritedLabel : props.label}
      </label>
      <Input
        id={props.id}
        aria-invalid={props.error ? true : undefined}
        className={cn(
          remoteWorkspaceInputClassName,
          props.className,
          fromConfig && "[&_input]:text-muted-foreground",
        )}
        data-inherited={fromConfig ? "ssh-config" : undefined}
        inputMode={props.inputMode}
        placeholder={inherited ? `${inherited} (${FROM_SSH_CONFIG_NOTE})` : FROM_SSH_CONFIG_NOTE}
        spellCheck={false}
        value={shown}
        onChange={(event) => {
          setTyped(event.target.value);
          props.onChange(sshConfigOverrideValue(event.target.value, inherited));
        }}
      />
      {note ? <p className="mt-1.5 text-muted-foreground text-xs leading-4">{note}</p> : null}
      <FieldError message={props.error} />
    </div>
  );
}
