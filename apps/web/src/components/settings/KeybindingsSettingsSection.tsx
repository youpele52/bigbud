import type { KeybindingRule, KeybindingShortcut } from "@bigbud/contracts/server/keybindings.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ensureNativeApi } from "../../rpc/nativeApi";
import {
  useServerConfig,
  useServerKeybindings,
  useServerKeybindingsConfigPath,
} from "../../rpc/serverState";
import { Button } from "../ui/button";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { KeybindingsSettingsFileAccess } from "./KeybindingsSettingsFileAccess";
import { KeybindingsSettingsTable, type KeybindingsTableRow } from "./KeybindingsSettingsTable";
import {
  commandCategory,
  commandLabel,
  editEffectiveRule,
  effectiveRulesForDisplay,
  encodeRecordedShortcut,
  recordedShortcutLabel,
  resetAllRules,
  resetCommand,
  rowsForRules,
  shortcutFromKeyboardEvent,
  type EditableKeybindings,
} from "./KeybindingsSettingsSection.logic";

const RECORD_TIMEOUT_MS = 10_000;

export function KeybindingsSettingsSection() {
  const config = useServerConfig();
  const fallbackKeybindings = useServerKeybindings();
  const keybindingsConfigPath = useServerKeybindingsConfigPath();
  const canEdit = config?.keybindingsEditable === true;
  const configRevision = config?.keybindingsRevision;
  const [snapshot, setSnapshot] = useState<EditableKeybindings | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [staleNotice, setStaleNotice] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [recordingIndex, setRecordingIndex] = useState<number | null>(null);
  const [recording, setRecording] = useState<KeybindingShortcut | null>(null);
  const requestId = useRef(0);
  const configRevisionRef = useRef(configRevision);
  configRevisionRef.current = configRevision;
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recordingRef = useRef(false);
  const savingRef = useRef(false);
  const currentSource = JSON.stringify([canEdit, configRevision, keybindingsConfigPath]);
  const sourceRef = useRef(currentSource);
  const currentSourceRef = useRef(currentSource);
  currentSourceRef.current = currentSource;

  const reload = useCallback(
    async (expectedRevision: number | undefined) => {
      if (!canEdit) return;
      const request = ++requestId.current;
      setSnapshot(null);
      setLoading(true);
      setError(null);
      try {
        const current = await ensureNativeApi().server.getEditableKeybindings();
        if (request === requestId.current && expectedRevision === configRevisionRef.current) {
          setSnapshot(current);
        }
      } catch (cause) {
        if (request === requestId.current) {
          setError(cause instanceof Error ? cause.message : "Unable to load editable keybindings.");
        }
      } finally {
        if (request === requestId.current) setLoading(false);
      }
    },
    [canEdit],
  );

  useEffect(() => {
    void reload(configRevision);
    return () => {
      requestId.current += 1;
    };
  }, [configRevision, keybindingsConfigPath, reload]);

  const stopRecording = useCallback(() => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    timeoutRef.current = null;
    if (recordingRef.current && typeof window !== "undefined") {
      recordingRef.current = false;
      const voice = window.desktopBridge?.voice;
      if (voice) void voice.command({ type: "shortcut-recording", active: false }).catch(() => {});
    }
    setRecordingIndex(null);
    setRecording(null);
  }, []);

  useEffect(() => {
    const previous = sourceRef.current;
    if (previous !== currentSource) {
      sourceRef.current = currentSource;
      const wasRecording = recordingRef.current;
      stopRecording();
      if (wasRecording) {
        setNotice(null);
        setStaleNotice("Keybindings changed. Recording cancelled; review refreshed shortcuts.");
      }
    }
  }, [currentSource, stopRecording]);

  const startRecording = useCallback(
    (index: number) => {
      stopRecording();
      setError(null);
      setNotice(null);
      setStaleNotice(null);
      setRecordingIndex(index);
      recordingRef.current = true;
      const voice = typeof window === "undefined" ? undefined : window.desktopBridge?.voice;
      if (voice) void voice.command({ type: "shortcut-recording", active: true }).catch(() => {});
      timeoutRef.current = setTimeout(stopRecording, RECORD_TIMEOUT_MS);
    },
    [stopRecording],
  );

  const confirmAction = useCallback(async (message: string) => {
    try {
      return await ensureNativeApi().dialogs.confirm(message);
    } catch {
      return typeof window !== "undefined" && window.confirm(message);
    }
  }, []);

  const displayRules = useMemo(
    () => (snapshot ? effectiveRulesForDisplay(snapshot.rules, snapshot.defaults) : []),
    [snapshot],
  );
  const saveRules = useCallback(
    async (rules: readonly KeybindingRule[], successMessage: string) => {
      if (!snapshot || savingRef.current) return;
      savingRef.current = true;
      setSaving(true);
      setError(null);
      setNotice(null);
      const sourceRevision = snapshot.revision;
      const sourceRequest = requestId.current;
      const source = currentSourceRef.current;
      const hasCurrentSource = () => currentSourceRef.current === source;
      const isCurrentRequest = () => requestId.current === sourceRequest && hasCurrentSource();
      try {
        const result = await ensureNativeApi().server.editKeybindings({
          revision: sourceRevision,
          rules,
        });
        if (isCurrentRequest()) {
          setSnapshot((current) => (current?.revision === sourceRevision ? result : current));
          setNotice(successMessage);
        }
      } catch (cause) {
        if (isCurrentRequest()) {
          const message = cause instanceof Error ? cause.message : "Unable to save keybindings.";
          const reloadRequest = reload(configRevision);
          const reloadId = requestId.current;
          await reloadRequest;
          if (requestId.current === reloadId && hasCurrentSource()) setError(message);
        }
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    },
    [configRevision, reload, snapshot],
  );
  const saveRule = useCallback(
    async (index: number, key: string) => {
      if (!snapshot) return;
      const rules = editEffectiveRule(snapshot.rules, snapshot.defaults, displayRules, index, key);
      const displayed = effectiveRulesForDisplay(rules, snapshot.defaults);
      const proposedRows = rowsForRules(
        displayed.map((entry) => entry.rule),
        snapshot.defaults,
        navigator.platform,
      );
      const editedCommand = displayRules[index]?.rule.command;
      const conflicts = new Set(
        proposedRows
          .filter((row) => row.rule.command === editedCommand && row.rule.key === key)
          .flatMap((row) => row.conflicts),
      );
      if (
        conflicts.size > 0 &&
        !(await confirmAction(
          `This shortcut may conflict with ${[...conflicts].join(", ")}. Save it anyway? Cancel keeps the current binding.`,
        ))
      ) {
        return;
      }
      await saveRules(rules, "Shortcut saved.");
    },
    [confirmAction, displayRules, saveRules, snapshot],
  );

  useEffect(() => {
    if (recordingIndex === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        stopRecording();
        setNotice("Shortcut recording cancelled.");
        return;
      }
      if (event.repeat) return;
      const shortcut = shortcutFromKeyboardEvent(event);
      if (shortcut) setRecording(shortcut);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      const releasedKey = event.key === " " ? "space" : event.key.toLowerCase();
      if (!recording || releasedKey !== recording.key.toLowerCase()) return;
      event.preventDefault();
      event.stopPropagation();
      const index = recordingIndex;
      const key = encodeRecordedShortcut(recording);
      stopRecording();
      if (key) void saveRule(index, key);
      else setError("This shortcut cannot be represented in keybindings.json.");
    };
    const onBlur = () => {
      stopRecording();
      setNotice("Shortcut recording ended because focus changed.");
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [recording, recordingIndex, saveRule, stopRecording]);

  useEffect(() => stopRecording, [stopRecording]);

  const rows = useMemo<readonly KeybindingsTableRow[]>(() => {
    if (snapshot) {
      return rowsForRules(
        displayRules.map((entry) => entry.rule),
        snapshot.defaults,
        navigator.platform,
      ).map(({ rule, index, source, shadowed, conflicts }) => ({
        rule,
        index,
        source,
        shadowed,
        conflicts,
        canReset: displayRules[index]?.sourceIndex !== null,
      }));
    }
    return fallbackKeybindings.map((binding, index) => ({
      rule: {
        key: "",
        command: binding.command,
        ...(binding.whenAst ? { when: "Condition" } : {}),
      } as KeybindingRule,
      index,
      source: "custom",
      shadowed: false,
      conflicts: [],
      displayLabel: recordedShortcutLabel(binding.shortcut, navigator.platform),
    }));
  }, [displayRules, fallbackKeybindings, snapshot]);

  const visibleRows = rows.filter((row) => {
    const query = search.trim().toLowerCase();
    if (!query) return true;
    const category = commandCategory(row.rule.command);
    const source = row.source === "default" ? "matches default" : row.source;
    const status = [row.shadowed ? "shadowed" : "available", row.conflicts.length ? "conflict" : ""]
      .filter(Boolean)
      .join(" ");
    return `${commandLabel(row.rule.command)} ${row.rule.command} ${row.rule.key} ${row.rule.when ?? ""} ${category} In bigbud Press ${source} ${status}`
      .toLowerCase()
      .includes(query);
  });

  const resetOne = useCallback(
    async (command: string) => {
      if (!snapshot || saving) return;
      const defaults = snapshot.defaults.filter((rule) => rule.command === command);
      const label = commandLabel(command);
      const accepted = await confirmAction(
        defaults.length
          ? `Reset ${label} to its ${defaults.length} default shortcut${defaults.length === 1 ? "" : "s"}?`
          : `Remove the custom shortcut for ${label}? The command will return to its built-in behavior.`,
      );
      if (!accepted) return;
      await saveRules(resetCommand(snapshot.rules, command), `${label} reset.`);
    },
    [confirmAction, saveRules, saving, snapshot],
  );

  const resetAll = useCallback(async () => {
    if (!snapshot || saving) return;
    const changed = new Set(snapshot.rules.map((rule) => rule.command));
    const affectedCommands = [...changed].map(commandLabel);
    const accepted = await confirmAction(
      `Reset ${changed.size} configured commands? This removes ${snapshot.rules.length} custom rules and restores inherited defaults. Affected: ${affectedCommands.join(", ") || "none"}. Project-script shortcuts will be removed.`,
    );
    if (!accepted) return;
    await saveRules(resetAllRules(), "All keybindings reset to defaults.");
  }, [confirmAction, saveRules, saving, snapshot]);

  const statusText =
    error ??
    staleNotice ??
    notice ??
    (loading
      ? "Loading editable keybindings…"
      : saving
        ? "Saving…"
        : canEdit
          ? "Changes apply immediately."
          : "This server does not support visual editing. Shortcuts are read-only.");
  const statusTone = error
    ? "text-destructive"
    : staleNotice
      ? "text-amber-700 dark:text-amber-400"
      : notice
        ? "text-emerald-600 dark:text-emerald-400"
        : "text-muted-foreground";

  return (
    <SettingsSection title="Keybindings">
      <SettingsRow
        title="Find a shortcut"
        description="Search actions, shortcut keys, and conditions. Voice device shortcuts are managed separately."
        control={
          <input
            aria-label="Search keybindings"
            className="w-full rounded-md border bg-background px-3 py-2 text-sm sm:w-64"
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
            placeholder="Search keybindings"
          />
        }
      />
      <SettingsRow
        title="Shortcut manager"
        description="Edit application shortcuts without changing voice device preferences."
        status={
          <span role="status" className={`text-xs ${statusTone}`}>
            {statusText}
          </span>
        }
        control={
          <div className="flex gap-2">
            {canEdit ? (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={loading || saving}
                  onClick={() => void reload(configRevision)}
                >
                  Reload
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!snapshot || saving}
                  onClick={() => void resetAll()}
                >
                  Reset all
                </Button>
              </>
            ) : null}
          </div>
        }
        statusPlacement="below"
      >
        <KeybindingsSettingsTable
          rows={visibleRows}
          canEdit={canEdit}
          hasSnapshot={snapshot !== null}
          saving={saving}
          loading={loading}
          recordingIndex={recordingIndex}
          recording={recording}
          platform={navigator.platform}
          onRecord={startRecording}
          onCancelRecording={stopRecording}
          onReset={(command) => void resetOne(command)}
        />
      </SettingsRow>
      <KeybindingsSettingsFileAccess />
    </SettingsSection>
  );
}
