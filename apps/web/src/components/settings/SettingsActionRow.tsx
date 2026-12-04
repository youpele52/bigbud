import type { ReactNode } from "react";

import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

/**
 * One described action in a Settings host card (no divider; the card is one block): the description (and any tied control, such as a
 * checkbox) on the left, its button on the right. Built on `SettingsRow`, so it wraps the button
 * under the text on narrow widths like every other settings row.
 */
export function SettingsActionRow(props: {
  readonly description: string;
  readonly label: string;
  readonly busyLabel?: string;
  readonly busy?: boolean;
  readonly disabled: boolean;
  readonly onClick: () => void;
  /** Shown under the description, e.g. the "Start when the server boots" choice for Install. */
  readonly detail?: ReactNode;
}) {
  return (
    <SettingsRow
      dataTestId="settings-action-row"
      embedded
      description={props.description}
      {...(props.detail ? { status: props.detail } : {})}
      control={
        <Button variant="outline" disabled={props.disabled} onClick={props.onClick}>
          {props.busy && props.busyLabel ? props.busyLabel : props.label}
        </Button>
      }
    />
  );
}
