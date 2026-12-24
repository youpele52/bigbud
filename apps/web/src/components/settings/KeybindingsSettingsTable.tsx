import type { KeybindingShortcut } from "@bigbud/contracts/server/keybindings.ts";
import { Button } from "../ui/button";
import {
  commandCategory,
  commandLabel,
  recordedShortcutLabel,
  shortcutLabel,
  type KeybindingRow,
} from "./KeybindingsSettingsSection.logic";

export interface KeybindingsTableRow extends KeybindingRow {
  readonly displayLabel?: string;
  readonly canReset?: boolean;
}

export function KeybindingsSettingsTable(props: {
  readonly rows: readonly KeybindingsTableRow[];
  readonly canEdit: boolean;
  readonly saving: boolean;
  readonly loading: boolean;
  readonly hasSnapshot: boolean;
  readonly recordingIndex: number | null;
  readonly recording: KeybindingShortcut | null;
  readonly platform: string;
  readonly onRecord: (index: number) => void;
  readonly onCancelRecording: () => void;
  readonly onReset: (command: string) => void;
}) {
  return (
    <div
      className="mt-3 overflow-x-auto rounded-md border"
      data-keybinding-recorder={props.recordingIndex !== null ? "" : undefined}
    >
      <table className="w-full min-w-[42rem] text-left text-sm">
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-3 py-2 font-medium">
              Action
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Shortcut
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Condition
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              Source and status
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {props.rows.map((row) => {
            const captureActive = props.recordingIndex === row.index;
            const rowLabel = row.displayLabel ?? shortcutLabel(row.rule.key, props.platform);
            return (
              <tr key={`${row.rule.command}-${row.index}`} className="border-t align-top">
                <th scope="row" className="px-3 py-3 font-medium">
                  {commandLabel(row.rule.command)}
                  <span className="mt-1 block text-xs font-normal text-muted-foreground">
                    {commandCategory(row.rule.command)}
                  </span>
                </th>
                <td className="px-3 py-3">
                  <span className="font-mono text-sm">
                    {captureActive
                      ? props.recording
                        ? recordedShortcutLabel(props.recording, props.platform)
                        : "Press a shortcut…"
                      : rowLabel}
                  </span>
                  {row.conflicts.length ? (
                    <span className="mt-1 block text-xs text-amber-700 dark:text-amber-400">
                      Conflicts with {row.conflicts.join(", ")}
                    </span>
                  ) : null}
                </td>
                <td className="px-3 py-3 text-xs text-muted-foreground">
                  <span className="block">In bigbud · Press</span>
                  <span className="mt-1 block">{row.rule.when ?? "Everywhere"}</span>
                </td>
                <td className="px-3 py-3 text-xs">
                  <span className="text-muted-foreground">
                    {row.source === "default" ? "Matches default" : "Custom"}
                  </span>
                  {row.omitted ? (
                    <span className="mt-1 block text-amber-700 dark:text-amber-400">
                      Inactive: rule limit reached
                    </span>
                  ) : null}
                  {row.shadowed ? (
                    <span className="mt-1 block text-amber-700 dark:text-amber-400">
                      Shadowed by a later rule
                    </span>
                  ) : null}
                  {row.conflicts.length ? (
                    <span className="mt-1 block text-amber-700 dark:text-amber-400">
                      Potential conflict
                    </span>
                  ) : null}
                </td>
                <td className="px-3 py-2">
                  {props.canEdit ? (
                    <div className="flex justify-end gap-1">
                      {captureActive ? (
                        <Button size="sm" variant="ghost" onClick={props.onCancelRecording}>
                          Cancel
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={
                            row.omitted || props.saving || props.loading || !props.hasSnapshot
                          }
                          onClick={() => props.onRecord(row.index)}
                        >
                          Record
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={!props.hasSnapshot || props.saving || !row.canReset}
                        onClick={() => props.onReset(row.rule.command)}
                      >
                        Reset
                      </Button>
                    </div>
                  ) : null}
                </td>
              </tr>
            );
          })}
          {props.rows.length === 0 ? (
            <tr>
              <td colSpan={5} className="px-3 py-6 text-center text-xs text-muted-foreground">
                No matching keybindings.
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </div>
  );
}
