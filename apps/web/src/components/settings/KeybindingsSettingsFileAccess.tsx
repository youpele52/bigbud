import { useCallback, useState } from "react";
import { resolveAndPersistPreferredEditor } from "../../models/editor";
import { ensureNativeApi } from "../../rpc/nativeApi";
import { useServerAvailableEditors, useServerKeybindingsConfigPath } from "../../rpc/serverState";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";

export function KeybindingsSettingsFileAccess() {
  const keybindingsConfigPath = useServerKeybindingsConfigPath();
  const availableEditors = useServerAvailableEditors();
  const [isOpening, setIsOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const openFile = useCallback(() => {
    if (!keybindingsConfigPath) return;
    setError(null);
    setIsOpening(true);
    const editor = resolveAndPersistPreferredEditor(availableEditors ?? []);
    if (!editor) {
      setError("No available editors found.");
      setIsOpening(false);
      return;
    }
    void ensureNativeApi()
      .shell.openInEditor(keybindingsConfigPath, editor)
      .catch((cause) => {
        setError(cause instanceof Error ? cause.message : "Unable to open keybindings file.");
      })
      .finally(() => setIsOpening(false));
  }, [availableEditors, keybindingsConfigPath]);

  return (
    <SettingsRow
      title="Advanced configuration"
      description='Open the persisted "keybindings.json" file to edit or inspect advanced bindings directly.'
      status={
        <>
          <span className="block break-all text-sm font-light text-foreground">
            {keybindingsConfigPath ?? "Resolving keybindings path…"}
          </span>
          {error ? (
            <span className="mt-1 block text-destructive">{error}</span>
          ) : (
            <span className="mt-1 block text-xs">Opens in your preferred editor.</span>
          )}
        </>
      }
      control={
        <Button
          size="sm"
          variant="outline"
          disabled={!keybindingsConfigPath || isOpening}
          onClick={openFile}
        >
          {isOpening ? "Opening…" : "Open file"}
        </Button>
      }
    />
  );
}
