import {
  MAX_TERMINAL_HELPER_TARGETS,
  TerminalHelperTarget,
} from "@bigbud/contracts/core/settings.terminalLifecycle.ts";
import * as Schema from "effect/Schema";
import { useLayoutEffect, useRef, useState } from "react";
import { persistServerSettings, useSettings } from "../../hooks/useSettings";
import { resolveWorkspaceExecutionTargetId } from "../../lib/providerExecutionTargets";
import { useStore } from "../../stores/main/main.store";
import { useRemoteAccessStore } from "../../stores/remoteAccess/remoteAccess.store";
import { formatSshDestination } from "../remote/SshTargetLine.logic";
import { parseRemoteExecutionTarget } from "../sidebar/Sidebar.remoteWorkspaces.logic";
import { Button } from "../ui/button";
import { ensureNativeApi as requireApi } from "../../rpc/nativeApi";
import { SettingsRow } from "./settingsLayout";

const isHelperTarget = Schema.is(TerminalHelperTarget);
const description =
  "Install & start installs the signed bigbud binary on the remote Linux host and starts its terminal helper. Cold starts require Python 3 on the host. Nothing is installed automatically. After setup, new default-shell terminals keep running after you quit bigbud until they time out from inactivity. Opening a new default-shell pane may restart the verified helper after an idle shutdown. Recovering a terminal never restarts it. Existing terminals are unchanged. Removing the preference does not uninstall the binary.";

function connected(target: string, access: ReturnType<typeof useRemoteAccessStore.getState>) {
  return (
    access.disconnectedTargetsLoaded &&
    !access.disconnectedExecutionTargetIds[target] &&
    access.verifiedExecutionTargetIds[target] &&
    access.executionTargetChecks[target]?.status === "verified" &&
    isHelperTarget(target)
  );
}

/** Group by exact workspace identity, not the host label or a provider’s execution target. */
export function TerminalHelperSettings() {
  const enabled = useSettings((settings) => settings.terminalHelperTargets);
  const projects = useStore((state) => state.projects);
  const access = useRemoteAccessStore();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef<typeof enabled | undefined>(enabled);
  useLayoutEffect(() => {
    latest.current = enabled;
    return () => {
      latest.current = undefined;
    };
  }, [enabled]);
  if (!enabled) return null;
  const targets = new Map<string, Set<string>>();
  for (const project of projects) {
    if (project.deletingAt) continue;
    const target = resolveWorkspaceExecutionTargetId(project);
    if (!connected(target, access)) continue;
    const names = targets.get(target) ?? new Set<string>();
    names.add(project.name);
    targets.set(target, names);
  }
  // Users must be able to withdraw consent even after disconnecting or deleting a project.
  for (const target of enabled) if (!targets.has(target)) targets.set(target, new Set());
  if (!targets.size) return null;

  const change = async (target: string, action: "start" | "remove") => {
    if (busy) return;
    const current = () => {
      const state = useRemoteAccessStore.getState();
      return (
        connected(target, state) &&
        state.executionTargetChecks[target] === access.executionTargetChecks[target] &&
        state.disconnectedChangeVersions[target] === access.disconnectedChangeVersions[target] &&
        useStore
          .getState()
          .projects.some(
            (project) =>
              !project.deletingAt && resolveWorkspaceExecutionTargetId(project) === target,
          )
      );
    };
    setBusy(target);
    setError(null);
    try {
      if (action === "start") {
        if (!current()) return;
        try {
          const result = await requireApi().server.setupTerminalHelper({
            executionTargetId: target,
          });
          if (result.ready !== true) throw new Error("Helper not ready");
        } catch {
          setError(
            "Could not start the terminal helper. Check the SSH connection and Linux support, then try again.",
          );
          return;
        }
        if (!current()) {
          setError("The connection changed during setup. Reconnect and try again.");
          return;
        }
        if (enabled.includes(target)) return;
      }
      const ids = latest.current;
      if (
        !ids ||
        ids.includes(target) === (action === "start") ||
        (action === "start" && ids.length >= MAX_TERMINAL_HELPER_TARGETS)
      )
        return;
      await persistServerSettings({
        terminalHelperTargets:
          action === "start" ? [...ids, target] : ids.filter((id) => id !== target),
      });
    } catch {
      setError("Could not save your terminal preference. Try again.");
    } finally {
      setBusy(null);
    }
  };
  const atLimit = enabled.length >= MAX_TERMINAL_HELPER_TARGETS;
  const used = new Map<string, number>();
  const rows = [...targets].map(([target, names]) => {
    const parsed = parseRemoteExecutionTarget(target)!;
    const destination = formatSshDestination({
      host: parsed.host,
      user: parsed.username,
      port: parsed.port,
    });
    const auth = parsed.authMode === "password" ? "Password" : "SSH key";
    const label = `${destination} · ${auth} · ${names.size ? [...names].join(", ") : "Not connected"}`;
    const number = (used.get(label) ?? 0) + 1;
    used.set(label, number);
    return {
      target,
      available: names.size > 0,
      label: number > 1 ? `${label} (${number})` : label,
    };
  });
  return (
    <SettingsRow
      title="Persistent Direct SSH terminals (preview)"
      description={description}
      searchTerms={["terminal helper", ...rows.map(({ label }) => label)]}
    >
      <div className="mt-3 space-y-3">
        {rows.map(({ target, label, available }) => {
          const checked = enabled.includes(target);
          return (
            <div key={target} className="flex items-center justify-between gap-3">
              <span className="min-w-0 text-sm wrap-anywhere">{label}</span>
              <div className="flex flex-wrap justify-end gap-2">
                {available && (
                  <Button
                    size="sm"
                    aria-label={`${checked ? "Retry start" : "Install & start"} for ${label}`}
                    disabled={busy !== null || (!checked && atLimit)}
                    onClick={() => void change(target, "start")}
                  >
                    {busy === target ? "Working…" : checked ? "Retry start" : "Install & start"}
                  </Button>
                )}
                {checked && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Remove preference for ${label}`}
                    disabled={busy !== null}
                    onClick={() => void change(target, "remove")}
                  >
                    Remove preference
                  </Button>
                )}
              </div>
            </div>
          );
        })}
        {atLimit && (
          <p className="text-xs text-muted-foreground">Remove a target before enabling another.</p>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive-foreground">
            {error}
          </p>
        )}
      </div>
    </SettingsRow>
  );
}
